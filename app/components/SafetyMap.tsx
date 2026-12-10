'use client';

// 카카오맵 위에서 두 가지 기능을 제공한다.
//   길 찾기 : 내 위치 → 목적지(검색 또는 지도 클릭) 도보 경로를 여러 개 그리고 경로별 안전점수로 비교
//   지점 점수 : 지도를 클릭한 지점의 안전점수
// 지도를 확대하면 CCTV·보안등·비상벨·파출소 위치를 점으로 함께 보여준다.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

/* eslint-disable @typescript-eslint/no-explicit-any -- 카카오맵 SDK 는 타입 정의가 없음 */
declare global {
  interface Window {
    kakao: any;
  }
}

type LatLng = { lat: number; lng: number };
type Place = LatLng & { label: string };
type InfraSummary = { count: number; nearestDistance: number | null };
type Factor = { penalty: number; available: boolean; note: string };
type Realtime = { night: Factor; people: Factor; quiet: Factor; dark: Factor; weather: Factor; totalPenalty: number };
type ScoreResult = {
  score: number; // 최종 = 고정 - 실시간 감점
  staticScore: number;
  summary: { cctv: InfraSummary; securityLight: InfraSummary; safetyBell: InfraSummary; police: InfraSummary };
  cctvBonus: number;
  lightBonus: number;
  bellBonus: number;
  policeBonus: number;
  crimePenalty: number;
  crime: { district: string; year: number; violent: number; assault: number; penalty: number } | null;
  hotspot: { grade: number; penalty: number };
  realtime: Realtime;
};
type RouteResult = {
  coords: [number, number][];
  distance: number;
  minutes: number;
  extraDistance: number;
  isShortest: boolean;
  staticScore: number;
  crimePenalty: number;
  districts: string[];
  hotspot: { penalty: number; maxGrade: number; highMeters: number };
  gapPenalty: number;
  score: number;
  realtime: Realtime;
  gapMeters: number;
  weakest: LatLng & { score: number };
  along: { cctv: number; securityLight: number; safetyBell: number };
  segments: [number, number, number][]; // [위도, 경도, 지점 점수(감시 공백 포함, 실시간 감점 전)]
  timeline: HourPenalty[]; // 0~23시 실시간 감점
  climate: RouteClimate;
};
type RouteClimate = {
  shadeRatio: number;
  shelterRatio: number;
  floodRatio: number;
  floodMeters: number;
  heatCost: number;
  rainCost: number;
  shelters: { name: string; lat: number; lng: number; distance: number }[];
  marks: number[]; // segments 와 같은 순서, 1 = 그늘, 2 = 침수 이력
};
// 경로 모드 (팀 FE 방식): 최단·안전·폭염(그늘길)·호우(침수 이력 피하기)
type RouteMode = 'shortest' | 'safe' | 'heat' | 'rain';
const ROUTE_MODES: { key: RouteMode; label: string }[] = [
  { key: 'shortest', label: '최단' },
  { key: 'safe', label: '안전' },
  { key: 'heat', label: '폭염' },
  { key: 'rain', label: '호우' },
];
// 경보 상황: 실제(기상특보 또는 실황) 또는 시연 모드에서 고른 시나리오
type Scenario = 'NONE' | 'HEAT' | 'RAIN';
type AlertInfo = { scenario: Scenario; source: string; title: string };
const SCENARIO_MODE: Record<Scenario, RouteMode> = { NONE: 'safe', HEAT: 'heat', RAIN: 'rain' };
// 시연 구간: 광화문 → 서촌. 폭염이면 그늘 42%→67% 길로, 호우면 침수 이력 240m→160m 길로 추천이 바뀜
const DEMO_FROM = { lat: 37.5714, lng: 126.9768, label: '광화문' };
const DEMO_TO = { lat: 37.579, lng: 126.97, label: '서촌 (시연 도착지)' };
type HourPenalty = { h: number; night: number; people: number; quiet: number; dark: number; weather: number; total: number };
type SearchHit = Place & { address: string };

// 시각 선택: null = 지금(실시간 측정값), 0~23 = 오늘 그 시각 30분 (센서는 최근 30일 같은 시간대 평균)
const kstNowHour = () => new Date(Date.now() + 9 * 3600_000).getUTCHours();
const hourIso = (h: number) =>
  `${new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10)}T${String(h).padStart(2, '0')}:30:00+09:00`;
const hourLabel = (h: number) => `${String(h).padStart(2, '0')}:30`;
// 지금 몇 시인지: 서버에서 미리 그릴 때는 모르므로(null) 브라우저에서만 읽고, 1분마다 갱신
const subscribeMinute = (cb: () => void) => {
  const t = setInterval(cb, 60_000);
  return () => clearInterval(t);
};

// 화면 테마 (팀 FE 방식): 자동·밝게·어둡게. 고른 값은 브라우저에 저장.
// 자동이면 기기 설정이 어둡게이거나 밤 19시~아침 6시(한국 시각)면 어둡게 — app/layout.tsx 의 THEME_INIT 과 같은 규칙
type ThemeMode = 'auto' | 'light' | 'dark';
const THEME_KEY = 'ansim.theme.v1';
const THEME_MODES: { key: ThemeMode; label: string }[] = [
  { key: 'auto', label: '자동' },
  { key: 'light', label: '밝게' },
  { key: 'dark', label: '어둡게' },
];
const readThemeMode = (): ThemeMode => {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === 'light' || v === 'dark' ? v : 'auto';
  } catch {
    return 'auto';
  }
};
const subscribeTheme = (cb: () => void) => {
  window.addEventListener('ansim-theme', cb);
  window.addEventListener('storage', cb);
  return () => {
    window.removeEventListener('ansim-theme', cb);
    window.removeEventListener('storage', cb);
  };
};
const DARK_QUERY = '(prefers-color-scheme: dark)';
const subscribeSystemDark = (cb: () => void) => {
  const m = window.matchMedia(DARK_QUERY);
  m.addEventListener('change', cb);
  return () => m.removeEventListener('change', cb);
};
const readSystemDark = () => window.matchMedia(DARK_QUERY).matches;
function saveThemeMode(m: ThemeMode) {
  try {
    localStorage.setItem(THEME_KEY, m);
  } catch {
    // 저장소가 막혀 있으면 이번 화면에서만 적용
  }
  window.dispatchEvent(new Event('ansim-theme'));
}
const resolveDark = (mode: ThemeMode, systemDark: boolean, hour: number) =>
  mode === 'dark' || (mode === 'auto' && (systemDark || hour >= 19 || hour < 6));

// 경로 모드별 순서: 최단 = 거리, 안전 = 그 시각 점수, 폭염·호우 = 팀 BE 비용식 (작을수록 좋음)
function compareRoutes(a: RouteResult, b: RouteResult, hour: number | null, mode: RouteMode) {
  if (mode === 'shortest') return a.distance - b.distance;
  if (mode === 'heat') return a.climate.heatCost - b.climate.heatCost || a.distance - b.distance;
  if (mode === 'rain') return a.climate.rainCost - b.climate.rainCost || a.distance - b.distance;
  return routeScoreAt(b, hour) - routeScoreAt(a, hour) || a.distance - b.distance;
}
function bestRouteIndex(rs: RouteResult[], hour: number | null, mode: RouteMode) {
  let best = 0;
  rs.forEach((r, i) => {
    if (compareRoutes(r, rs[best], hour, mode) < 0) best = i;
  });
  return best;
}
// 폭염·호우 모드의 구간 색 (안전 모드는 점수 색)
const HEAT_COLORS = { shade: '#0f9f8a', sun: '#ff7a2f' };
const RAIN_COLORS = { flood: '#0ea5e9', dry: '#8a8a8a' };

// 경로 구간 색: 점수 구간별 5단계 (청록 = 안전, 분홍빨강 = 위험) — 팀 FE(Wayvi) 경로 구간 색
const SEG_COLORS = [
  { min: 80, color: '#0f9f8a', label: '80+' },
  { min: 70, color: '#84ad00', label: '70' },
  { min: 60, color: '#d99a00', label: '60' },
  { min: 50, color: '#ff7a2f', label: '50' },
  { min: -Infinity, color: '#e0456b', label: '50 미만' },
];
const segColor = (v: number) => SEG_COLORS.find((c) => v >= c.min)!.color;

// 시각에 따른 경로 점수: 지금이면 서버가 준 값, 아니면 구간 점수 평균 − 그 시간 감점
function routeScoreAt(r: RouteResult, hour: number | null) {
  if (hour === null) return r.score;
  const avg = r.segments.reduce((a, s) => a + s[2], 0) / r.segments.length;
  return Math.round(Math.max(0, Math.min(100, avg - r.timeline[hour].total)));
}

const REALTIME_ROWS = [
  { key: 'night', label: '야간' },
  { key: 'people', label: '인적 (S-DoT 유동인구)' },
  { key: 'quiet', label: '조용함 (S-DoT 소음)' },
  { key: 'dark', label: '어두움 (S-DoT 조도)' },
  { key: 'weather', label: '날씨 (기상청)' },
] as const;

// 시설 점 색 (팀 FE 레이어 색)
const LAYER_STYLE = {
  cctv: { label: 'CCTV', color: '#6e56cf', radius: 6 },
  securityLight: { label: '보안등', color: '#d99a00', radius: 5 },
  safetyBell: { label: '비상벨', color: '#0f9f8a', radius: 6 },
  police: { label: '파출소', color: '#3d6ff5', radius: 25 },
} as const;
type FacilityKey = keyof typeof LAYER_STYLE;
const LAYER_KEYS = Object.keys(LAYER_STYLE) as FacilityKey[];
// 기후 레이어 (팀 FE 기후 그룹)
const CLIMATE_STYLE = {
  shelter: { label: '무더위쉼터', sub: '더위를 피할 수 있는 곳', color: '#ff7a2f' },
  flood: { label: '침수흔적', sub: '2010~2025년에 물에 잠겼던 곳', color: '#0ea5e9' },
} as const;
type ClimateKey = keyof typeof CLIMATE_STYLE;
const CLIMATE_KEYS = Object.keys(CLIMATE_STYLE) as ClimateKey[];
type LayerKey = FacilityKey | ClimateKey;
const DEFAULT_LAYERS: Record<LayerKey, boolean> = {
  cctv: true, securityLight: true, safetyBell: true, police: true, shelter: false, flood: false,
};
// 고른 레이어는 브라우저에 저장 (팀 FE 처럼 다음에 열어도 그대로)
const LAYER_SAVE_KEY = 'ansim.layers.v1';
const CLUSTER_MAX_LEVEL = 8; // 5~8 레벨에서는 점을 숫자 묶음으로
const FLOOD_MAX_LEVEL = 4; // 침수흔적 면은 확대했을 때만

// 경로마다 고정 색 (고른 경로는 구간 점수 색으로 다시 칠함, 나머지는 이 색 점선)
const ROUTE_COLORS = ['#7a7a7a','#6e56cf', '#0ea5e9', '#ff7a2f'];

const KAKAO_KEY = process.env.NEXT_PUBLIC_KAKAO_MAP_JS_KEY;
const SEOUL_CITY_HALL: Place ={ lat: 37.5663, lng: 126.9779, label: '서울시청' };
const SEOUL_BOX = { minLat: 37.41, maxLat: 37.72, minLng: 126.76, maxLng: 127.19 };
const inSeoul = (p: LatLng) =>
  p.lat >= SEOUL_BOX.minLat && p.lat <= SEOUL_BOX.maxLat && p.lng >= SEOUL_BOX.minLng && p.lng <= SEOUL_BOX.maxLng;
const SHOW_LAYERS_MAX_LEVEL = 4; // 카카오맵 레벨이 작을수록 확대. 4 이하(약 250m 축척)에서만 점을 그림
const CRIME_ZONE_MAX_LEVEL = 7; // 범죄주의구간 이미지는 7 이하(약 2km 축척)에서만

function loadKakaoSdk(appKey: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (window.kakao?.maps) return window.kakao.maps.load(() => resolve());
    const script = document.createElement('script');
    script.src = `https://dapi.kakao.com/v2/maps/sdk.js?appkey=${appKey}&autoload=false&libraries=services`;
    script.onload = () => window.kakao.maps.load(() => resolve());
    script.onerror = () => reject(new Error('카카오맵 SDK 를 불러오지 못했습니다'));
    document.head.appendChild(script);
  });
}

// 색 기준은 서울 시가지 낮 점수 분포(중앙값 68, 상위 10% 89)에 맞춤
function scoreColor(score: number) {
  if (score >= 80) return 'text-safe-text';
  if (score >= 60) return 'text-caution-text';
  return 'text-danger-text';
}

const km = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(2)}km` : `${m}m`);

// 공공데이터 이름을 지도 HTML 에 넣을 때 태그로 해석되지 않게
const escHtml = (t: string) =>
  t.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

// 지도 위 출발·도착 표시 (CustomOverlay 에 넣을 HTML) — 팀 FE처럼 동그란 글자 표식
function pinHtml(text: string, bg: string, fg: string) {
  return `<div style="width:30px;height:30px;border-radius:999px;background:${bg};color:${fg};border:2.5px solid #fff;box-shadow:0 4px 12px rgba(26,26,26,.28);display:flex;align-items:center;justify-content:center;font:700 13px/1 'Pretendard Variable',Pretendard,sans-serif">${text}</div>`;
}

export default function SafetyMap() {
  const mapEl = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  const layerShapes = useRef<any[]>([]);
  const routeShapes = useRef<any[]>([]);
  const pickMarker = useRef<any>(null);
  const originPin = useRef<any>(null);
  const destPin = useRef<any>(null);
  const ignoreMapClickUntil = useRef(0);
  const onMapClick = useRef<(p: LatLng) => void>(() => {});

  const [error, setError] = useState<string | null>(KAKAO_KEY ? null : 'NEXT_PUBLIC_KAKAO_MAP_JS_KEY 가 설정되지 않았습니다');
  const [ready, setReady] = useState(false);
  // 길 찾기
  const [origin, setOrigin] = useState<Place | null>(null);
  const [originNote, setOriginNote] = useState<string | null>(null);
  const [dest, setDest] = useState<Place | null>(null);
  const [pickTarget, setPickTarget] = useState<'origin' | 'dest'>('dest');
  const [query, setQuery] = useState('');
  const [originQuery, setOriginQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [hitTarget, setHitTarget] = useState<'origin' | 'dest'>('dest'); // 검색 결과가 출발용인지 도착용인지
  // 내 현재 위치 (파란 점). 위치 권한이 있을 때만
  const [myPos, setMyPos] = useState<(LatLng & { accuracy: number }) | null>(null);
  const myPosPin = useRef<any>(null);
  const [selected, setSelected] = useState(0);
  const [hint, setHint] = useState('지도를 확대하면 CCTV·보안등·비상벨 위치가 보여요');
  // 범죄주의구간 겹쳐 보기: 지도 화면 범위의 이미지를 서버(/api/crime-zone/image)에서 받아 지도 위에 덮음
  const [showCrimeZone, setShowCrimeZone] = useState(false);
  const [crimeImg, setCrimeImg] = useState<string | null>(null);
  const [crimeTooFar, setCrimeTooFar] = useState(false); // 너무 축소해서 범죄주의구간을 못 그리는 상태
  // "이것만 보기": 시설 점·경로·패널을 숨기고 범죄주의구간만 크게 본다
  const [crimeOnly, setCrimeOnly] = useState(false);
  const crimeOnlyRef = useRef(false);
  // 레이어 서랍(팀 FE 방식): 시설 종류별 점 켜기·끄기
  const [layerOpen, setLayerOpen] = useState(false);
  const [layerOn, setLayerOn] = useState<Record<LayerKey, boolean>>(DEFAULT_LAYERS);
  const layerOnRef = useRef(layerOn);
  const crimeSavedRef = useRef(false); // 저장할 때 범죄주의구간 켜짐 여부도 같이
  function saveLayers(layers: Record<LayerKey, boolean>, crime: boolean) {
    try {
      localStorage.setItem(LAYER_SAVE_KEY, JSON.stringify({ layers, crime }));
    } catch {
      // 저장소가 막혀 있으면 이번 화면에서만
    }
  }
  function applyLayers(next: Record<LayerKey, boolean>) {
    layerOnRef.current = next;
    setLayerOn(next);
    saveLayers(next, crimeSavedRef.current);
    // 지도 'idle' 이벤트를 다시 일으켜 점·면을 새로 그림
    if (mapRef.current) window.kakao.maps.event.trigger(mapRef.current, 'idle');
  }
  function toggleLayer(k: LayerKey) {
    applyLayers({ ...layerOnRef.current, [k]: !layerOnRef.current[k] });
  }
  function allLayersOff() {
    applyLayers(Object.fromEntries(Object.keys(DEFAULT_LAYERS).map((k) => [k, false])) as Record<LayerKey, boolean>);
    toggleCrimeZone(false);
  }
  // 패널 접기 (휴대폰에서 지도를 넓게 보려고)
  const [collapsed, setCollapsed] = useState(false);
  const onMapIdle = useRef<() => void>(() => {});
  function updateCrimeImg(show: boolean) {
    const map = mapRef.current;
    if (!show || !map || !mapEl.current) {
      setCrimeTooFar(false);
      return setCrimeImg(null);
    }
    const far = map.getLevel() > CRIME_ZONE_MAX_LEVEL;
    setCrimeTooFar(far);
    if (far) return setCrimeImg(null);
    const b = map.getBounds();
    const sw = b.getSouthWest();
    const ne = b.getNorthEast();
    const { clientWidth: w, clientHeight: h } = mapEl.current;
    setCrimeImg(
      `/api/crime-zone/image?swLat=${sw.getLat().toFixed(5)}&swLng=${sw.getLng().toFixed(5)}` +
        `&neLat=${ne.getLat().toFixed(5)}&neLng=${ne.getLng().toFixed(5)}&w=${Math.min(w, 1600)}&h=${Math.min(h, 1600)}`,
    );
  }
  useEffect(() => {
    onMapIdle.current = () => updateCrimeImg(showCrimeZone);
  });
  // 지도 확대(-1)·축소(+1). 카카오맵 레벨은 작을수록 확대, 1~14
  function zoomBy(delta: number) {
    const map = mapRef.current;
    if (!map) return;
    const next = Math.max(1, Math.min(14, map.getLevel() + delta));
    map.setLevel(next, { animate: { duration: 250 } });
  }
  // 범죄주의구간 켜기·끄기 (끄면 "이것만 보기"도 함께 끔)
  function toggleCrimeZone(on: boolean) {
    setShowCrimeZone(on);
    updateCrimeImg(on);
    if (!on) setCrimeOnlyMode(false);
    crimeSavedRef.current = on;
    saveLayers(layerOnRef.current, on);
  }
  function setCrimeOnlyMode(on: boolean) {
    crimeOnlyRef.current = on;
    setCrimeOnly(on);
    if (mapRef.current) window.kakao.maps.event.trigger(mapRef.current, 'idle'); // 시설 점을 지우거나 다시 그림
  }
  const [mode, setMode] = useState<'route' | 'point'>('route');
  // 시각: 슬라이더는 바로 바뀌고(경로 점수·색은 받아 둔 24시간 감점으로 즉시 계산),
  // 지점 점수는 서버에 다시 물어야 하므로 슬라이더가 0.4초 멈춘 뒤의 값(pointHour)으로만 요청
  const [hour, setHour] = useState<number | null>(null);
  const [pointHour, setPointHour] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const nowHour = useSyncExternalStore(subscribeMinute, kstNowHour, () => null);
  // 화면 테마: 서버에서 그릴 때는 모르므로(첫 화면은 layout 의 THEME_INIT 이 정함) 브라우저에서만 계산해 <html> 에 반영
  const themeMode = useSyncExternalStore(subscribeTheme, readThemeMode, () => 'auto' as ThemeMode);
  const systemDark = useSyncExternalStore(subscribeSystemDark, readSystemDark, () => false);
  const dark = nowHour === null ? null : resolveDark(themeMode, systemDark, nowHour);
  useEffect(() => {
    if (dark === null) return;
    const t = dark ? 'dark' : 'light';
    document.documentElement.dataset.theme = t;
    document.documentElement.style.colorScheme = t;
  }, [dark]);
  useEffect(() => {
    const t = setTimeout(() => setPointHour(hour), 400);
    return () => clearTimeout(t);
  }, [hour]);
  // 시각을 바꾸면 그 시각의 추천 경로를 자동으로 고른다 (재생 중에 추천이 바뀌는 게 지도에서 보이도록)
  const routesRef = useRef<RouteResult[] | null>(null);
  const hourRef = useRef<number | null>(null);
  function changeHour(h: number | null) {
    hourRef.current = h;
    setHour(h);
    if (routesRef.current) setSelected(bestRouteIndex(routesRef.current, h, routeModeRef.current));
  }
  // 경로 모드: 바꾸면 그 모드의 추천 경로를 고르고, 폭염이면 쉼터·호우면 침수흔적 레이어를 켠다
  const [routeMode, setRouteMode] = useState<RouteMode>('safe');
  const routeModeRef = useRef<RouteMode>('safe');
  function changeRouteMode(m: RouteMode) {
    routeModeRef.current = m;
    setRouteMode(m);
    if (routesRef.current) setSelected(bestRouteIndex(routesRef.current, hourRef.current, m));
    const want: LayerKey | null = m === 'heat' ? 'shelter' : m === 'rain' ? 'flood' : null;
    if (want && !layerOnRef.current[want]) applyLayers({ ...layerOnRef.current, [want]: true });
  }
  // 경보: 실제(기상특보·실황)와 시연 모드 시나리오. 시연을 고르면 실제 대신 그 시나리오로 보여준다
  const [realAlert, setRealAlert] = useState<AlertInfo | null>(null);
  const [demoScenario, setDemoScenario] = useState<Scenario | null>(null);
  const [demoOpen, setDemoOpen] = useState(false);
  const [bannerHidden, setBannerHidden] = useState(false);
  const scenario: Scenario = demoScenario ?? realAlert?.scenario ?? 'NONE';
  function pickDemoScenario(s: Scenario) {
    setDemoScenario(s);
    setBannerHidden(false);
    changeRouteMode(SCENARIO_MODE[s]);
  }
  function startDemoRoute() {
    setMode('route');
    setOrigin(DEMO_FROM);
    setOriginQuery(DEMO_FROM.label);
    setOriginNote(null);
    setDest(DEMO_TO);
    setQuery(DEMO_TO.label);
    setHits(null);
  }
  // ▶ 재생: 0.6초마다 한 시간씩, 23시에서 멈춤
  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => {
      const next = Math.min(23, (hourRef.current ?? kstNowHour()) + 1);
      changeHour(next);
      if (next >= 23) setPlaying(false);
    }, 600);
    return () => clearInterval(t);
  }, [playing]);

  // 지점 점수: 응답을 요청 키와 함께 저장 → 키가 다르면 "계산 중"
  const [picked, setPicked] = useState<LatLng>(SEOUL_CITY_HALL);
  const scoreKey = mode === 'point' ? `${picked.lat},${picked.lng}|${pointHour ?? 'now'}` : null;
  const [scoreRes, setScoreRes] = useState<{ key: string; result: ScoreResult | null } | null>(null);
  const result = scoreRes?.key === scoreKey ? scoreRes.result : null;
  const loading = scoreKey !== null && scoreRes?.key !== scoreKey;

  // 경로는 출발·도착이 바뀔 때만 다시 받는다 (시각은 받아 둔 24시간 감점으로 화면에서 계산)
  const routeKey = origin && dest && mode === 'route' ? `${origin.lat},${origin.lng}|${dest.lat},${dest.lng}` : null;
  const [routeRes, setRouteRes] = useState<{ key: string; routes: RouteResult[] | null; error: string | null } | null>(null);
  const routes = routeRes?.key === routeKey ? routeRes.routes : null;
  useEffect(() => {
    routesRef.current = routes;
  }, [routes]);
  const routeError = routeRes?.key === routeKey ? routeRes.error : null;
  const routeLoading = routeKey !== null && routeRes?.key !== routeKey;

  // 지도 클릭은 지금 모드에 따라 다르게 처리 (리스너는 한 번만 등록하므로 ref 로 최신 함수를 부름)
  useEffect(() => {
  onMapClick.current = (p) => {
    if (mode === 'point') return setPicked(p);
    const place = { ...p, label: '지도에서 고른 곳' };
    if (pickTarget === 'origin') {
      setOrigin(place);
      setOriginQuery(place.label);
      setOriginNote(null);
      setPickTarget('dest');
    } else {
      setDest(place);
      setQuery(place.label);
      setHits(null);
    }
  };
  });
  // 출발 ↔ 도착 바꾸기
  function swapEnds() {
    if (!origin || !dest) return;
    setOrigin(dest);
    setDest(origin);
    setQuery(origin.label);
    setOriginQuery(dest.label);
    setOriginNote(null);
  }

  // 2) 화면 범위 안의 인프라를 점으로 그리기
  //    - 레벨 4 이하: 시설 하나하나 점, 무더위쉼터 표식, 침수흔적 면
  //    - 레벨 5~8: 켜 둔 시설·쉼터를 격자로 묶어 숫자 묶음 (누르면 확대)
  //    지도가 연달아 움직이면 늦게 온 응답이 먼저 그린 것을 덮지 않게 순번으로 거른다
  const drawSeq = useRef(0);
  async function drawLayers(map: any) {
    const { maps } = window.kakao;
    const seq = ++drawSeq.current;
    const clear = () => {
      layerShapes.current.forEach((s) => s.setMap(null));
      layerShapes.current = [];
    };
    const on = layerOnRef.current;
    const level = map.getLevel();
    if (crimeOnlyRef.current) return clear(); // 범죄주의구간만 보는 중
    const facilities = LAYER_KEYS.filter((k) => on[k]);
    if (facilities.length === 0 && !on.shelter && !on.flood) {
      clear();
      return setHint('켜 둔 지도 레이어가 없어요');
    }
    if (level > CLUSTER_MAX_LEVEL) {
      clear();
      return setHint('지도를 확대하면 시설 위치가 숫자 묶음으로 보여요');
    }
    const b = map.getBounds();
    const sw = b.getSouthWest();
    const ne = b.getNorthEast();
    const box = `swLat=${sw.getLat()}&swLng=${sw.getLng()}&neLat=${ne.getLat()}&neLng=${ne.getLng()}`;
    const clustered = level > SHOW_LAYERS_MAX_LEVEL;
    // 묶음 크기: 화면 120px 정도가 한 칸 (숫자 동그라미끼리 겹치지 않고 경로가 보이게)
    const grid = clustered
      ? Math.min(0.05, Math.max(0.0005, ((ne.getLng() - sw.getLng()) / (mapEl.current?.clientWidth || 800)) * 120))
      : 0;
    const climateLayers = [on.shelter && 'shelter', on.flood && level <= FLOOD_MAX_LEVEL && 'flood'].filter(Boolean).join(',');
    const [safety, climate] = await Promise.all([
      facilities.length
        ? fetch(`/api/safety/layers?${box}${grid ? `&grid=${grid}` : ''}`).then((r) => (r.ok ? r.json() : null))
        : null,
      climateLayers
        ? fetch(`/api/climate/layers?${box}&layers=${climateLayers}${grid ? `&grid=${grid}` : ''}`).then((r) => (r.ok ? r.json() : null))
        : null,
    ]).catch(() => [null, null]);
    if (seq !== drawSeq.current) return; // 그 사이 지도가 또 움직였음
    clear();
    const add = (shape: any) => {
      shape.setMap(map);
      layerShapes.current.push(shape);
    };

    if (clustered) {
      // 같은 칸의 시설·쉼터 개수를 합쳐 동그란 숫자 묶음 하나로
      const cells = new Map<string, { lat: number; lng: number; n: number }>();
      const put = ([lat, lng, n]: [number, number, number]) => {
        const k = `${Math.round(lat / grid)},${Math.round(lng / grid)}`;
        const c = cells.get(k);
        if (c) {
          c.lat = (c.lat * c.n + lat * n) / (c.n + n);
          c.lng = (c.lng * c.n + lng * n) / (c.n + n);
          c.n += n;
        } else cells.set(k, { lat, lng, n });
      };
      facilities.forEach((k) => (safety?.[k] ?? []).forEach(put));
      if (on.shelter) (climate?.shelter ?? []).forEach(put);
      const fmt = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));
      cells.forEach((c) => {
        const size = Math.round(Math.min(44, 24 + Math.log10(c.n + 1) * 7));
        const el = document.createElement('button');
        el.type = 'button';
        el.setAttribute('aria-label', `시설 ${c.n}곳, 눌러서 확대`);
        el.style.cssText = `width:${size}px;height:${size}px;border-radius:999px;background:rgba(39,39,39,.82);color:#fff;border:2px solid #c6ff00;box-shadow:0 4px 12px rgba(26,26,26,.25);font:700 12px/1 'Pretendard Variable',Pretendard,sans-serif;cursor:pointer`;
        el.textContent = fmt(c.n);
        el.onclick = () => {
          ignoreMapClickUntil.current = Date.now() + 300;
          map.setLevel(Math.max(1, level - 2), { anchor: new maps.LatLng(c.lat, c.lng), animate: { duration: 250 } });
        };
        add(new maps.CustomOverlay({ position: new maps.LatLng(c.lat, c.lng), content: el, zIndex: 1, clickable: true }));
      });
      const total = [...cells.values()].reduce((a, c) => a + c.n, 0);
      return setHint(`지금 화면: 켜 둔 시설 ${total.toLocaleString()}곳 (숫자를 누르면 확대)`);
    }

    // 확대 상태: 하나하나
    facilities.forEach((key) => {
      const style = LAYER_STYLE[key];
      (safety?.[key] ?? []).forEach(([lat, lng]: [number, number]) =>
        add(new maps.Circle({
          center: new maps.LatLng(lat, lng),
          radius: style.radius,
          strokeWeight: 1,
          strokeColor: style.color,
          strokeOpacity: 0.9,
          fillColor: style.color,
          fillOpacity: key === 'police' ? 0.25 : 0.7,
        })),
      );
    });
    // 침수흔적: 하늘색 면 (연도는 겹쳐 보이게 옅게)
    (climate?.flood ?? []).forEach((f: { year: number; rings: [number, number][][] }) =>
      add(new maps.Polygon({
        path: f.rings.map((ring) => ring.map(([lat, lng]) => new maps.LatLng(lat, lng))),
        strokeWeight: 1,
        strokeColor: CLIMATE_STYLE.flood.color,
        strokeOpacity: 0.8,
        fillColor: CLIMATE_STYLE.flood.color,
        fillOpacity: 0.28,
        zIndex: 0,
      })),
    );
    // 무더위쉼터: 주황 "쉼" 표식, 누르면 이름·운영시간
    (climate?.shelter ?? []).forEach((s: { lat: number; lng: number; name: string; type: string; hours: string | null }) => {
      const el = document.createElement('div');
      el.title = `${s.name}${s.type ? ` · ${s.type}` : ''}${s.hours ? ` · ${s.hours}` : ''}`;
      el.style.cssText = `width:22px;height:22px;border-radius:999px;background:${CLIMATE_STYLE.shelter.color};color:#fff;border:2px solid #fff;box-shadow:0 2px 6px rgba(26,26,26,.3);display:flex;align-items:center;justify-content:center;font:700 11px/1 'Pretendard Variable',Pretendard,sans-serif`;
      el.textContent = '쉼';
      add(new maps.CustomOverlay({ position: new maps.LatLng(s.lat, s.lng), content: el, zIndex: 2 }));
    });
    const parts = facilities.map((k) => `${LAYER_STYLE[k].label} ${safety?.[k]?.length ?? 0}`);
    if (on.shelter) parts.push(`쉼터 ${climate?.shelter?.length ?? 0}`);
    if (on.flood) parts.push(`침수흔적 ${climate?.flood?.length ?? 0}`);
    setHint(`지금 화면: ${parts.join(' · ')}`);
  }

  // 3) 내 위치 → 출발지. 권한이 없거나 서울 밖이면 서울시청으로 대신함
  function locateMe() {
    const fallback = (note: string) => {
      setOrigin(SEOUL_CITY_HALL);
      setOriginQuery(SEOUL_CITY_HALL.label);
      setOriginNote(note);
    };
    if (!navigator.geolocation) return fallback('이 브라우저는 위치 정보를 지원하지 않아 서울시청을 출발지로 둘게요');
    setOriginNote('내 위치를 찾는 중…');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const here = { lat: pos.coords.latitude, lng: pos.coords.longitude, label: '내 위치' };
        setMyPos({ lat: here.lat, lng: here.lng, accuracy: pos.coords.accuracy });
        if (!inSeoul(here)) return fallback('현재 위치가 서울 밖이라(안전 데이터는 서울만 있음) 서울시청을 출발지로 둘게요');
        setOrigin(here);
        setOriginQuery(here.label);
        setOriginNote(null);
        mapRef.current?.panTo(new window.kakao.maps.LatLng(here.lat, here.lng));
      },
      () => fallback('위치 권한이 없어 서울시청을 출발지로 둘게요'),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 60_000 },
    );
  }

  // 1) 지도 만들기
  useEffect(() => {
    if (!KAKAO_KEY) return;
    let cancelled = false;
    let watchId: number | null = null;
    let linkScenario = false; // 주소로 경로 모드·시연을 정했으면 실제 경보로 덮어쓰지 않음
    loadKakaoSdk(KAKAO_KEY)
      .then(() => {
        if (cancelled || !mapEl.current) return;
        const { maps } = window.kakao;
        const map = new maps.Map(mapEl.current, {
          center: new maps.LatLng(SEOUL_CITY_HALL.lat, SEOUL_CITY_HALL.lng),
          level: 3,
        });
        mapRef.current = map;
        maps.event.addListener(map, 'idle', () => {
          drawLayers(map);
          onMapIdle.current();
        });
        // 지도를 움직이는 동안 범죄주의구간 이미지는 위치가 안 맞으니 숨겼다가 멈추면 다시 받음
        maps.event.addListener(map, 'dragstart', () => setCrimeImg(null));
        maps.event.addListener(map, 'zoom_start', () => setCrimeImg(null));
        maps.event.addListener(map, 'click', (e: any) => {
          // 경로 선을 누른 클릭이 지도 클릭으로도 들어오는 것을 막음
          if (Date.now() < ignoreMapClickUntil.current) return;
          onMapClick.current({ lat: e.latLng.getLat(), lng: e.latLng.getLng() });
        });
        // 저장해 둔 레이어 설정 불러오기
        try {
          const saved = JSON.parse(localStorage.getItem(LAYER_SAVE_KEY) ?? 'null');
          if (saved?.layers) {
            const next = { ...DEFAULT_LAYERS, ...saved.layers };
            layerOnRef.current = next;
            setLayerOn(next);
          }
          if (saved?.crime) {
            crimeSavedRef.current = true;
            setShowCrimeZone(true);
          }
        } catch {
          // 저장값이 깨졌으면 기본값
        }
        drawLayers(map);
        setReady(true);
        // 지금 폭염·호우 상황인지 (기상특보 또는 실황). 경보면 그 경로 모드로 시작
        fetch('/api/climate/alert')
          .then((r) => (r.ok ? r.json() : null))
          .then((a: AlertInfo | null) => {
            if (!a || cancelled) return;
            setRealAlert(a);
            if (a.scenario !== 'NONE' && !linkScenario) changeRouteMode(SCENARIO_MODE[a.scenario]);
          })
          .catch(() => {});
        // 내 위치 파란 점: 권한이 있으면 움직임을 따라감
        if (navigator.geolocation) {
          watchId = navigator.geolocation.watchPosition(
            (pos) => setMyPos({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy }),
            () => {},
            { enableHighAccuracy: true, maximumAge: 10_000 },
          );
        }
        // 주소로 바로 열기: ?from=위도,경도&to=위도,경도[&fromName=&toName=&time=tonight] (발표·공유용 링크)
        const q = new URLSearchParams(window.location.search);
        const parse = (v: string | null, label: string): Place | null => {
          const [lat, lng] = (v ?? '').split(',').map(Number);
          return Number.isFinite(lat) && Number.isFinite(lng) && v ? { lat, lng, label } : null;
        };
        const qFrom = parse(q.get('from'), q.get('fromName') || '링크로 정한 출발지');
        const qTo = parse(q.get('to'), q.get('toName') || '링크로 정한 목적지');
        if (q.get('time') === 'tonight') changeHour(23);
        else if (/^\d{1,2}$/.test(q.get('time') ?? '') && Number(q.get('time')) < 24) changeHour(Number(q.get('time')));
        // &demo=heat|rain : 시연 모드 경보,  &mode=shortest|safe|heat|rain : 경로 모드 (발표 시연 링크용)
        const qDemo = ({ none: 'NONE', heat: 'HEAT', rain: 'RAIN' } as const)[q.get('demo') as 'none' | 'heat' | 'rain'];
        if (qDemo) {
          linkScenario = true;
          pickDemoScenario(qDemo);
        }
        // &point=위도,경도 : 지점 점수 화면으로 그 지점을 바로 엶
        const qPoint = parse(q.get('point'), '');
        if (qPoint) {
          setMode('point');
          setPicked({ lat: qPoint.lat, lng: qPoint.lng });
          map.setCenter(new maps.LatLng(qPoint.lat, qPoint.lng));
        }
        const qMode = ROUTE_MODES.find((m) => m.key === q.get('mode'))?.key;
        if (qMode) {
          linkScenario = true;
          changeRouteMode(qMode);
        }
        if (qTo) {
          setDest(qTo);
          setQuery(qTo.label);
        }
        if (qFrom) {
          setOrigin(qFrom);
          setOriginQuery(qFrom.label);
        } else locateMe();
      })
      .catch((e) => setError(e.message));
    return () => {
      cancelled = true;
      if (watchId !== null) navigator.geolocation.clearWatch(watchId);
    };
    // 지도는 처음 한 번만 만든다 (안의 함수들은 ref·setState 만 써서 최신 값이 필요 없음)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 내 위치 파란 점 (팀 FE CurrentLocationLayer 모양: 파란 점 + 옅은 정확도 원)
  useEffect(() => {
    if (!ready) return;
    const { maps } = window.kakao;
    if (!myPos) return myPosPin.current?.setMap(null);
    if (!myPosPin.current) {
      myPosPin.current = new maps.CustomOverlay({
        content: `<div style="position:relative;width:18px;height:18px"><div style="position:absolute;inset:-9px;border-radius:999px;background:rgba(61,111,245,.22)"></div><div style="position:absolute;inset:0;border-radius:999px;background:#3d6ff5;border:3px solid #fff;box-shadow:0 2px 6px rgba(26,26,26,.35)"></div></div>`,
        yAnchor: 0.5,
        xAnchor: 0.5,
        zIndex: 9,
      });
    }
    myPosPin.current.setPosition(new maps.LatLng(myPos.lat, myPos.lng));
    myPosPin.current.setMap(mapRef.current);
  }, [ready, myPos]);

  // 4) 출발·도착 표시
  useEffect(() => {
    if (!ready) return;
    const { maps } = window.kakao;
    const map = mapRef.current;
    const place = (ref: { current: any }, p: Place | null, text: string, bg: string, fg: string) => {
      if (!p || mode !== 'route' || crimeOnly) return ref.current?.setMap(null);
      if (!ref.current) ref.current = new maps.CustomOverlay({ content: pinHtml(text, bg, fg), yAnchor: 0.5, zIndex: 10 });
      ref.current.setPosition(new maps.LatLng(p.lat, p.lng));
      ref.current.setMap(map);
    };
    place(originPin, origin, '출', '#272727', '#ffffff');
    place(destPin, dest, '도', '#c6ff00', '#1a1a1a');
    if (mode === 'route' && origin && !dest) map.panTo(new maps.LatLng(origin.lat, origin.lng));
  }, [ready, origin, dest, mode, crimeOnly]);

  // 5) 출발·도착이 정해지면 경로 받기
  useEffect(() => {
    if (!routeKey) return;
    const [from, to] = routeKey.split('|');
    let cancelled = false;
    fetch(`/api/route?from=${from}&to=${to}`)
      .then(async (r) => {
        const json = await r.json();
        if (!r.ok) throw new Error(json.error ?? '경로를 받지 못했어요');
        if (cancelled) return;
        setRouteRes({ key: routeKey, routes: json.routes, error: null });
        setSelected(bestRouteIndex(json.routes, hourRef.current, routeModeRef.current));
      })
      .catch((e) => !cancelled && setRouteRes({ key: routeKey, routes: null, error: e.message }));
    return () => {
      cancelled = true;
    };
  }, [routeKey]);

  // 6) 경로 선 그리기 (고른 경로를 맨 위에 굵게)
  useEffect(() => {
    if (!ready) return;
    const { maps } = window.kakao;
    const map = mapRef.current;
    routeShapes.current.forEach((s) => s.setMap(null));
    routeShapes.current = [];
    if (!routes || mode !== 'route' || crimeOnly) return;

    const order = routes.map((_, i) => i).filter((i) => i !== selected).concat(selected);
    const addLine = (opts: any, i: number) => {
      const line = new maps.Polyline(opts);
      maps.event.addListener(line, 'click', () => {
        ignoreMapClickUntil.current = Date.now() + 300;
        setSelected(i);
      });
      line.setMap(map);
      routeShapes.current.push(line);
    };
    for (const i of order) {
      const r = routes[i];
      const path = r.coords.map(([lat, lng]) => new maps.LatLng(lat, lng));
      if (i !== selected) {
        // 고르지 않은 경로: 경로 색 점선
        addLine({ path, strokeWeight: 5, strokeColor: ROUTE_COLORS[i % ROUTE_COLORS.length], strokeOpacity: 0.55, strokeStyle: 'shortdash', zIndex: 2 }, i);
        continue;
      }
      // 고른 경로: 흰 테두리 + 구간마다 점수 색 (실제 도로 모양을 따라, 가장 가까운 샘플 지점의 점수로)
      addLine({ path, strokeWeight: 12, strokeColor: '#ffffff', strokeOpacity: 0.95, zIndex: 3 }, i);
      const penalty = hour === null ? r.realtime.totalPenalty : r.timeline[hour].total;
      const n = r.segments.length;
      const dist = (a: [number, number], b: [number, number]) => {
        const kx = 111_320 * Math.cos((a[0] * Math.PI) / 180);
        return Math.hypot((b[0] - a[0]) * 111_320, (b[1] - a[1]) * kx);
      };
      const cum = [0];
      for (let k = 1; k < r.coords.length; k++) cum.push(cum[k - 1] + dist(r.coords[k - 1], r.coords[k]));
      const step = cum[cum.length - 1] / Math.max(1, n - 1);
      let run: any[] = [path[0]];
      let runColor = '';
      for (let k = 1; k < r.coords.length; k++) {
        const mid = (cum[k - 1] + cum[k]) / 2;
        const idx = Math.min(n - 1, Math.round(mid / step));
        // 모드별 구간 색: 안전 = 점수 색, 폭염 = 그늘(청록)/땡볕(주황), 호우 = 침수 이력(하늘)/그 외(회색)
        const mark = r.climate.marks[idx] ?? 0;
        const color =
          routeMode === 'heat' ? (mark & 1 ? HEAT_COLORS.shade : HEAT_COLORS.sun)
          : routeMode === 'rain' ? (mark & 2 ? RAIN_COLORS.flood : RAIN_COLORS.dry)
          : segColor(r.segments[idx][2] - penalty);
        if (runColor && color !== runColor) {
          addLine({ path: run, strokeWeight: 8, strokeColor: runColor, strokeOpacity: 1, zIndex: 4 }, i);
          run = [path[k - 1]];
        }
        runColor = color;
        run.push(path[k]);
      }
      if (run.length > 1) addLine({ path: run, strokeWeight: 8, strokeColor: runColor, strokeOpacity: 1, zIndex: 4 }, i);
    }
    // 고른 경로의 가장 취약한 지점
    const w = routes[selected].weakest;
    const weak = new maps.CustomOverlay({
      position: new maps.LatLng(w.lat, w.lng),
      content: `<div style="display:flex;align-items:center;gap:5px;background:#272727;color:#fff;font:600 11px/1 'Pretendard Variable',Pretendard,sans-serif;letter-spacing:-0.025em;padding:6px 9px;border-radius:999px;box-shadow:0 4px 12px rgba(26,26,26,.25);white-space:nowrap"><span style="width:7px;height:7px;border-radius:999px;background:#f37490"></span>가장 취약 · ${w.score}점</div>`,
      yAnchor: 1.4,
      zIndex: 5,
    });
    weak.setMap(map);
    routeShapes.current.push(weak);
    // 폭염 모드: 경로 가까운 무더위쉼터 (가장 가까운 곳은 이름표까지)
    if (routeMode === 'heat') {
      routes[selected].climate.shelters.forEach((s, k) => {
        const label = k === 0
          ? `<span style="background:#272727;color:#fff;font:600 11px/1 'Pretendard Variable',Pretendard,sans-serif;padding:5px 8px;border-radius:999px;white-space:nowrap">${escHtml(s.name)} · 경로에서 ${s.distance}m</span>`
          : '';
        const pin = new maps.CustomOverlay({
          position: new maps.LatLng(s.lat, s.lng),
          content: `<div style="display:flex;align-items:center;gap:4px"><div style="width:26px;height:26px;border-radius:999px;background:#ff7a2f;color:#fff;border:2.5px solid #fff;box-shadow:0 3px 8px rgba(26,26,26,.3);display:flex;align-items:center;justify-content:center;font:700 12px/1 'Pretendard Variable',Pretendard,sans-serif">쉼</div>${label}</div>`,
          xAnchor: 0.1,
          yAnchor: 0.5,
          zIndex: 6,
        });
        pin.setMap(map);
        routeShapes.current.push(pin);
      });
    }
  }, [ready, routes, selected, mode, hour, crimeOnly, routeMode]);

  // 새 경로를 받으면 전체가 보이게 (왼쪽 패널만큼 여백)
  useEffect(() => {
    if (!ready || !routes || !origin || !dest) return;
    const { maps } = window.kakao;
    const bounds = new maps.LatLngBounds();
    routes.forEach((r) => r.coords.forEach(([lat, lng]) => bounds.extend(new maps.LatLng(lat, lng))));
    const wide = window.innerWidth >= 640;
    mapRef.current.setBounds(bounds, 40, 40, wide ? 40 : 260, wide ? 360 : 40);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 경로가 새로 왔을 때만 맞춤
  }, [ready, routes]);

  // 7) 지점 점수 모드: 고른 지점 표시와 점수 받기
  useEffect(() => {
    if (!ready) return;
    const { maps } = window.kakao;
    if (mode !== 'point' || crimeOnly) return pickMarker.current?.setMap(null);
    if (!pickMarker.current) pickMarker.current = new maps.Marker();
    pickMarker.current.setPosition(new maps.LatLng(picked.lat, picked.lng));
    pickMarker.current.setMap(mapRef.current);
  }, [ready, picked, mode, crimeOnly]);

  useEffect(() => {
    if (!scoreKey) return;
    let cancelled = false;
    const at = pointHour === null ? '' : `&at=${encodeURIComponent(hourIso(pointHour))}`;
    fetch(`/api/safety/score?lat=${picked.lat}&lng=${picked.lng}${at}`)
      .then((r) => r.json())
      .then((json) => !cancelled && setScoreRes({ key: scoreKey, result: json }))
      .catch(() => !cancelled && setScoreRes({ key: scoreKey, result: null }));
    return () => {
      cancelled = true;
    };
    // scoreKey 가 picked·pointHour 를 모두 담고 있음
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scoreKey]);

  // 8) 출발지·목적지 검색 (카카오 장소 검색, 출발지는 내 위치·지도 중심 근처, 목적지는 출발지 근처 우선)
  function search(e: React.FormEvent, target: 'origin' | 'dest') {
    e.preventDefault();
    const q = (target === 'origin' ? originQuery : query).trim();
    const current = target === 'origin' ? origin : dest;
    if (!q || !ready || q === current?.label) return;
    const { maps } = window.kakao;
    const places = new maps.services.Places();
    const c = mapRef.current?.getCenter();
    const near = target === 'origin' ? (myPos ?? (c ? { lat: c.getLat(), lng: c.getLng() } : SEOUL_CITY_HALL)) : (origin ?? SEOUL_CITY_HALL);
    setHitTarget(target);
    places.keywordSearch(
      q,
      (data: any[], status: string) => {
        if (status !== maps.services.Status.OK) return setHits([]);
        setHits(
          data.slice(0, 6).map((d) => ({
            lat: Number(d.y),
            lng: Number(d.x),
            label: d.place_name,
            address: d.road_address_name || d.address_name,
          })),
        );
      },
      { location: new maps.LatLng(near.lat, near.lng) },
    );
  }

  if (error) {
    return <div className="p-6 text-danger-text">지도 오류: {error}</div>;
  }

  const route = routes?.[selected];
  // 고른 경로 모드·시각 기준으로 줄 세움 (경로 색은 경로마다 고정)
  const ranked = routes
    ?.map((r, i) => ({ r, i, score: routeScoreAt(r, hour) }))
    .sort((a, b) => compareRoutes(a.r, b.r, hour, routeMode));
  // 한 줄 요약: 고른 경로가 최단 경로보다 얼마나 더 걷고, 그만큼 무엇이 나아지는지 (팀 FE 문구 방식)
  const shortest = routes?.find((r) => r.isShortest);
  const pct = (v: number) => Math.round(v * 100);
  let headline: string | null = null;
  if (route && shortest && routes!.length > 1) {
    const best = ranked![0].r === route;
    const diff = routeScoreAt(route, hour) - routeScoreAt(shortest, hour);
    const shadeUp = pct(route.climate.shadeRatio) - pct(shortest.climate.shadeRatio);
    const floodDown = shortest.climate.floodMeters - route.climate.floodMeters;
    if (route === shortest) {
      headline = !best ? '가장 빠른 길이에요'
        : routeMode === 'heat' ? '최단 경로가 그늘도 가장 많아요'
        : routeMode === 'rain' ? '최단 경로가 침수 이력도 가장 적어요'
        : routeMode === 'shortest' ? '가장 빠른 길이에요'
        : '최단 경로가 가장 안전해요';
    } else if (routeMode === 'heat' && shadeUp > 0) headline = `${route.extraDistance}m 더 걸으면 그늘이 ${shadeUp}%p 늘어요`;
    else if (routeMode === 'rain' && floodDown > 0) headline = `${route.extraDistance}m 더 걸으면 침수 이력 구간 ${floodDown}m를 피해요`;
    else if (routeMode === 'safe' && diff > 0) headline = `${route.extraDistance}m 더 걸으면 안전점수 +${diff}점`;
    else headline = `최단 경로보다 ${route.extraDistance}m 더 걸어요`;
  }
  const layerCount = [...LAYER_KEYS, ...CLIMATE_KEYS].filter((k) => layerOn[k]).length + (showCrimeZone ? 1 : 0);
  const ALERT_TEXT: Record<Exclude<Scenario, 'NONE'>, { title: string; body: string }> = {
    HEAT: { title: '폭염 · 그늘길로 안내해요', body: '그늘(가로수)이 많은 길과 무더위쉼터를 지나는 길을 먼저 보여드려요. 더위가 심하면 쉼터에 들러 쉬어 가세요.' },
    RAIN: { title: '호우 · 침수 이력 구간을 피해요', body: '2010~2025년에 물에 잠겼던 곳 근처를 덜 지나는 길을 먼저 보여드려요. 지하차도·지하보도는 피하세요.' },
  };
  const chip = (on: boolean) =>
    `rounded-full px-3 py-1.5 text-[13px] font-semibold ${
      on ? 'bg-ink text-white' : 'border border-gray-200 bg-white text-gray-700 hover:bg-gray-100'
    }`;

  return (
    <div className="relative h-dvh w-full">
      <div ref={mapEl} className="kakao-map h-full w-full" />
      {crimeImg && (
        // 경로 선·지도 글자가 비쳐 보이도록 곱하기(multiply)로 겹침
        // eslint-disable-next-line @next/next/no-img-element -- 지도 화면에 딱 맞춘 WMS 이미지라 next/image 최적화가 필요 없음
        <img
          src={crimeImg}
          alt=""
          className={`crime-img pointer-events-none absolute inset-0 z-[1] h-full w-full mix-blend-multiply ${crimeOnly ? 'opacity-100' : 'opacity-80'}`}
        />
      )}

      {/* 범죄주의구간만 보는 중: 왼쪽 위에 돌아가기 */}
      {crimeOnly && (
        <button
          onClick={() => setCrimeOnlyMode(false)}
          className="absolute left-3 top-3 z-20 rounded-full bg-ink px-4 py-2.5 text-sm font-semibold text-white shadow-float"
        >
          ← 경로·패널 다시 보기
        </button>
      )}

      {/* 경보 배너 (팀 FE AlertBanner): 폭염·호우일 때 지도 위 가운데 */}
      {scenario !== 'NONE' && !bannerHidden && !crimeOnly && (
        <div
          role="status"
          className={`absolute left-1/2 top-3 z-[15] w-[min(440px,calc(100%-1.5rem))] -translate-x-1/2 rounded-2xl border p-3 shadow-float max-sm:top-16 sm:left-[calc(50%+180px)] sm:w-[min(420px,calc(100%-24rem))] ${
            scenario === 'HEAT' ? 'border-heat-border bg-heat-bg text-heat-text' : 'border-rain-border bg-rain-bg text-rain-text'
          }`}
        >
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-1.5 text-sm font-bold">
                <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${scenario === 'HEAT' ? 'bg-heat-text text-heat-bg' : 'bg-rain-text text-rain-bg'}`}>
                  {demoScenario ? '시뮬레이션' : realAlert?.source ?? '실황'}
                </span>
                {ALERT_TEXT[scenario].title}
              </p>
              <p className="mt-1 text-xs leading-snug opacity-90">
                {!demoScenario && realAlert && `${realAlert.title}. `}
                {ALERT_TEXT[scenario].body}
              </p>
            </div>
            <button onClick={() => setBannerHidden(true)} aria-label="경보 안내 닫기" className="rounded-full px-1.5 text-base leading-none opacity-70 hover:opacity-100">
              ×
            </button>
          </div>
        </div>
      )}

      {/* 지도 오른쪽 위: 레이어 서랍, 그 아래 확대·축소·내 위치 */}
      <div className="absolute right-3 top-3 z-20 flex flex-col items-end gap-2">
        <button
          onClick={() => setLayerOpen(!layerOpen)}
          aria-expanded={layerOpen}
          aria-label={`지도 레이어 선택, ${layerCount}개 켜짐`}
          className="flex items-center gap-2 rounded-full bg-white/95 py-2 pl-3.5 pr-2 text-sm font-semibold text-gray-900 shadow-float backdrop-blur"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden>
            <path d="M12 3 2 8.5 12 14l10-5.5L12 3Z" />
            <path d="m2 13.5 10 5.5 10-5.5" />
          </svg>
          레이어
          <span className="flex h-6 min-w-6 items-center justify-center rounded-full bg-lime-500 px-1.5 text-xs font-bold text-black">
            {layerCount}
          </span>
        </button>

        {layerOpen && (
          <div className="max-h-[calc(100dvh-5rem)] w-72 overflow-y-auto rounded-3xl bg-white/[0.97] p-4 text-sm text-gray-900 shadow-float backdrop-blur">
            <div className="flex items-center justify-between gap-1">
              <h2 className="flex-1 text-[15px] font-bold">지도 레이어</h2>
              <button onClick={allLayersOff} className="rounded-full px-2 py-0.5 text-xs font-semibold text-gray-600 hover:bg-gray-100">
                모두 끄기
              </button>
              <button onClick={() => setLayerOpen(false)} className="rounded-full px-2 py-0.5 text-xs text-gray-500 hover:bg-gray-100">
                닫기
              </button>
            </div>
            <p className="mt-0.5 text-xs text-gray-500">조금 축소하면 숫자 묶음, 확대하면 하나하나 보여요. 고른 설정은 저장돼요</p>

            <h3 className="mt-3 text-xs font-bold text-gray-500">위험</h3>
            <ul className="divide-y divide-gray-200">
              <li className="flex items-center gap-2.5 py-2">
                <span className="h-3 w-3 rounded-full" style={{ background: CLIMATE_STYLE.flood.color }} />
                <span className="flex-1">
                  {CLIMATE_STYLE.flood.label}
                  <span className="block text-[11px] text-gray-500">{CLIMATE_STYLE.flood.sub} · 크게 확대해야 보여요</span>
                </span>
                <Switch on={layerOn.flood} onChange={() => toggleLayer('flood')} label="침수흔적 표시" />
              </li>
              <li className="py-2">
                <div className="flex items-center gap-2.5">
                  <span className="h-3 w-3 rounded-full" style={{ background: 'linear-gradient(135deg,#fd9b43,#bd0026)' }} />
                  <span className="flex-1">범죄주의구간</span>
                  <Switch on={showCrimeZone} onChange={() => toggleCrimeZone(!showCrimeZone)} label="범죄주의구간 지도에 표시" />
                </div>
                {showCrimeZone && (
                  <div className="mt-2 rounded-2xl bg-gray-100 p-3 text-xs">
                    <div className="flex items-center gap-1.5 text-gray-600">
                      <span>1등급</span>
                      <span className="h-2 flex-1 rounded-full" style={{ background: 'linear-gradient(to right, #ffffb2, #fd9b43, #bd0026)' }} />
                      <span>10등급</span>
                    </div>
                    <button onClick={() => setCrimeOnlyMode(!crimeOnly)} className={`mt-2 w-full ${chip(crimeOnly)}`}>
                      {crimeOnly ? '← 돌아가기' : '이것만 보기'}
                    </button>
                    {crimeTooFar && <p className="mt-1.5 font-semibold text-caution-text">지도를 조금 확대하면 보여요</p>}
                    <p className="mt-1.5 leading-snug text-gray-500">
                      경찰청 5대 범죄 밀도(생활안전지도). 등급이 높다고 지금 위험하다는 뜻은 아니에요
                    </p>
                  </div>
                )}
              </li>
            </ul>

            <h3 className="mt-2 text-xs font-bold text-gray-500">안전 시설</h3>
            <ul className="divide-y divide-gray-200">
              {LAYER_KEYS.map((k) => (
                <li key={k} className="flex items-center gap-2.5 py-2">
                  <span className="h-3 w-3 rounded-full" style={{ background: LAYER_STYLE[k].color }} />
                  <span className="flex-1">{LAYER_STYLE[k].label}</span>
                  <Switch on={layerOn[k]} onChange={() => toggleLayer(k)} label={`${LAYER_STYLE[k].label} 표시`} />
                </li>
              ))}
            </ul>

            <h3 className="mt-2 text-xs font-bold text-gray-500">기후</h3>
            <ul>
              <li className="flex items-center gap-2.5 py-2">
                <span className="h-3 w-3 rounded-full" style={{ background: CLIMATE_STYLE.shelter.color }} />
                <span className="flex-1">
                  {CLIMATE_STYLE.shelter.label}
                  <span className="block text-[11px] text-gray-500">{CLIMATE_STYLE.shelter.sub}</span>
                </span>
                <Switch on={layerOn.shelter} onChange={() => toggleLayer('shelter')} label="무더위쉼터 표시" />
              </li>
            </ul>
            <p className="mt-1 text-[11px] text-gray-400">{hint}</p>
            <div className="mt-3 border-t border-gray-200 pt-3">
              <h3 className="text-[13px] font-bold">화면 테마</h3>
              <div className="mt-2 flex gap-1.5">
                {THEME_MODES.map((t) => (
                  <button key={t.key} onClick={() => saveThemeMode(t.key)} aria-pressed={themeMode === t.key} className={chip(themeMode === t.key)}>
                    {t.label}
                  </button>
                ))}
              </div>
              <p className="mt-1.5 text-[11px] leading-snug text-gray-500">
                {themeMode === 'auto' && '기기 설정을 따르고, 밤 19시~아침 6시(한국 시각)에는 어둡게 보여요. '}
                지금은 {dark ? '어둡게' : '밝게'} 보여요
              </p>
            </div>
          </div>
        )}

        {/* 휴대폰에서는 레이어 서랍을 여는 동안 아래 패널과 겹치지 않게 숨김 */}
        <div className={`flex flex-col items-end gap-2 ${layerOpen ? 'max-sm:hidden' : ''}`}>
        <div className="flex flex-col overflow-hidden rounded-full bg-white/95 shadow-float backdrop-blur">
          <button onClick={() => zoomBy(-1)} aria-label="지도 확대" className="h-11 w-11 text-xl font-medium text-gray-800 hover:bg-gray-100 active:bg-gray-200">
            +
          </button>
          <span className="mx-2.5 h-px bg-gray-200" />
          <button onClick={() => zoomBy(1)} aria-label="지도 축소" className="h-11 w-11 text-xl font-medium text-gray-800 hover:bg-gray-100 active:bg-gray-200">
            −
          </button>
        </div>
        <button
          onClick={locateMe}
          aria-label="현재 위치로 이동"
          className="flex h-11 w-11 items-center justify-center rounded-full bg-white/95 text-gray-900 shadow-float backdrop-blur hover:bg-gray-100"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
            <circle cx="12" cy="12" r="7" />
            <circle cx="12" cy="12" r="2.5" fill="currentColor" />
            <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
          </svg>
        </button>
        </div>
      </div>

      <aside
        className={`absolute inset-x-3 bottom-3 z-10 overflow-y-auto rounded-3xl bg-white/[0.97] text-sm text-gray-900 shadow-float backdrop-blur sm:inset-x-auto sm:bottom-auto sm:left-3 sm:top-3 sm:w-[340px] ${
          collapsed ? '' : 'max-h-[52dvh] sm:max-h-[calc(100dvh-1.5rem)]'
        } ${crimeOnly ? 'hidden' : ''}`}
      >
        {/* 머리: 앱 이름 + 화면 제목 + 접기 */}
        <div className="flex items-center gap-2 px-5 pb-3 pt-4">
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-1.5 text-xs font-semibold text-gray-500">
              <span className="h-2 w-2 rounded-full bg-lime-500 ring-2 ring-lime-50" />
              안심길
            </p>
            <h1 className="truncate text-lg font-bold leading-snug">
              {mode === 'route' ? '어디로 귀가하세요?' : '이 지점, 얼마나 안전할까요?'}
            </h1>
          </div>
          <button
            onClick={() => setCollapsed(!collapsed)}
            aria-expanded={!collapsed}
            className="flex items-center gap-1 rounded-full border border-gray-200 px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-100"
          >
            {collapsed ? '펼치기' : '접기'}
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className={collapsed ? 'rotate-180' : ''} aria-hidden>
              <path d="m6 15 6-6 6 6" />
            </svg>
          </button>
        </div>

        {!collapsed && (
          <div className="px-5 pb-5">
            {/* 기능 고르기 */}
            <div className="flex gap-1.5">
              {(['route', 'point'] as const).map((m) => (
                <button key={m} onClick={() => setMode(m)} className={chip(mode === m)}>
                  {m === 'route' ? '길 찾기' : '지점 점수'}
                </button>
              ))}
            </div>

            {/* 시각: 지금 / 밤 11:30 빠른 버튼 + 0~23시 슬라이더 + 재생 */}
            <div className="mt-3 rounded-2xl bg-gray-100 p-3">
              <div className="flex items-center gap-1.5">
                <button onClick={() => { setPlaying(false); changeHour(null); }} className={chip(hour === null)}>
                  지금
                </button>
                <button onClick={() => { setPlaying(false); changeHour(23); }} className={chip(hour === 23)}>
                  밤 11:30
                </button>
                <button
                  onClick={() => {
                    if (playing) return setPlaying(false);
                    if (hour === null || hour >= 23) changeHour(0);
                    setPlaying(true);
                  }}
                  aria-label={playing ? '하루 재생 멈춤' : '하루 재생'}
                  className={chip(playing)}
                >
                  {playing ? '❚❚ 멈춤' : '▶ 재생'}
                </button>
                <span className="ml-auto text-xs font-bold text-gray-900">{hour === null ? '실시간' : `오늘 ${hourLabel(hour)}`}</span>
              </div>
              <input
                type="range"
                min={0}
                max={23}
                step={1}
                value={hour ?? nowHour ?? 0}
                onChange={(e) => { setPlaying(false); changeHour(Number(e.target.value)); }}
                aria-label="시각 선택"
                className="time-range mt-2.5 w-full"
              />
              <div className="flex justify-between text-[10px] text-gray-400">
                <span>0시</span><span>6시</span><span>12시</span><span>18시</span><span>23시</span>
              </div>
              {hour !== null && <p className="mt-1 text-[11px] text-gray-500">센서 값은 최근 30일 같은 시간대 평균</p>}
            </div>

            {mode === 'route' ? (
              <>
                {/* 출발·도착 입력 (팀 FE 방식: 왼쪽 라벨, 가운데 입력칸, 오른쪽 바꾸기) */}
                <div className="mt-4 flex items-center gap-2">
                  <div className="min-w-0 flex-1 space-y-2">
                    <form onSubmit={(e) => search(e, 'origin')} className="flex items-center gap-2.5">
                      <span className="w-7 shrink-0 text-xs font-semibold text-gray-600">출발</span>
                      <div className="flex min-w-0 flex-1 items-center gap-0.5 rounded-xl border border-gray-200 bg-gray-50 py-1 pl-3 pr-1 focus-within:border-gray-900 focus-within:bg-white">
                        <input
                          type="search"
                          value={originQuery}
                          onChange={(e) => setOriginQuery(e.target.value)}
                          onFocus={(e) => e.target.select()}
                          placeholder="출발지 검색 (현재 위치)"
                          aria-label="출발지 검색"
                          className="min-w-0 flex-1 bg-transparent py-1.5 outline-none placeholder:text-gray-400"
                        />
                        <button type="button" onClick={locateMe} className="shrink-0 rounded-full px-2 py-1 text-xs font-semibold text-gray-600 hover:bg-gray-200">
                          내 위치
                        </button>
                        <button
                          type="button"
                          onClick={() => setPickTarget(pickTarget === 'origin' ? 'dest' : 'origin')}
                          className={`shrink-0 rounded-full px-2 py-1 text-xs font-semibold ${pickTarget === 'origin' ? 'bg-ink text-white' : 'text-gray-600 hover:bg-gray-200'}`}
                        >
                          지도
                        </button>
                      </div>
                    </form>
                    <form onSubmit={(e) => search(e, 'dest')} className="flex items-center gap-2.5">
                      <span className="w-7 shrink-0 text-xs font-semibold text-gray-600">도착</span>
                      <input
                        type="search"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        onFocus={(e) => e.target.select()}
                        placeholder="도착지 검색 (또는 지도 클릭)"
                        aria-label="도착지 검색"
                        className="min-w-0 flex-1 rounded-xl border border-gray-200 bg-gray-50 px-3 py-2.5 outline-none placeholder:text-gray-400 focus:border-gray-900 focus:bg-white"
                      />
                    </form>
                  </div>
                  <button
                    onClick={swapEnds}
                    disabled={!origin || !dest}
                    aria-label="출발과 도착 바꾸기"
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-gray-200 text-gray-600 hover:bg-gray-100 disabled:opacity-40"
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
                      <path d="M7 4v16M7 4 3 8M7 4l4 4M17 20V4M17 20l-4-4M17 20l4-4" />
                    </svg>
                  </button>
                </div>
                {originNote && <p className="mt-1.5 pl-[38px] text-xs text-gray-500">{originNote}</p>}
                <p className="mt-1.5 pl-[38px] text-xs text-gray-500">
                  {pickTarget === 'origin' ? '지도를 눌러 출발 지점을 정하세요' : '지도를 누르면 도착 지점이 돼요'}
                </p>
                {hits && (
                  <ul className="mt-2 divide-y divide-gray-200 overflow-hidden rounded-2xl border border-gray-200">
                    <li className="flex items-center justify-between bg-gray-100 px-3 py-1.5 text-[11px] font-semibold text-gray-600">
                      {hitTarget === 'origin' ? '출발지로 고르기' : '도착지로 고르기'}
                      <button onClick={() => setHits(null)} className="font-normal text-gray-500 hover:text-gray-900">닫기</button>
                    </li>
                    {hits.length === 0 && <li className="p-3 text-gray-400">검색 결과가 없어요</li>}
                    {hits.map((h) => (
                      <li key={`${h.lat},${h.lng},${h.label}`}>
                        <button
                          className="w-full px-3 py-2.5 text-left hover:bg-gray-100"
                          onClick={() => {
                            setHits(null);
                            if (hitTarget === 'origin') {
                              setOrigin(h);
                              setOriginQuery(h.label);
                              setOriginNote(null);
                            } else {
                              setDest(h);
                              setQuery(h.label);
                            }
                          }}
                        >
                          <span className="font-semibold">{h.label}</span>
                          <span className="block text-xs text-gray-500">{h.address}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}

                {/* 경로 모드 (팀 FE): 경보 상황에 맞는 모드에 라임 "추천" */}
                <div className="mt-4">
                  <h3 className="flex items-center gap-1.5 text-xs font-bold text-gray-600">
                    경로 모드
                    <span className="flex items-center gap-1 font-normal text-gray-500">
                      <span className="h-2 w-2 rounded-full bg-lime-500" />= 지금 상황에 추천
                    </span>
                  </h3>
                  <div className="mt-1.5 grid grid-cols-4 gap-1.5">
                    {ROUTE_MODES.map((m) => (
                      <button
                        key={m.key}
                        onClick={() => changeRouteMode(m.key)}
                        aria-pressed={routeMode === m.key}
                        aria-label={SCENARIO_MODE[scenario] === m.key ? `${m.label} (지금 상황에 추천)` : m.label}
                        className={`${chip(routeMode === m.key)} relative whitespace-nowrap px-1`}
                      >
                        {m.label}
                        {SCENARIO_MODE[scenario] === m.key && (
                          <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-lime-500 ring-2 ring-white" />
                        )}
                      </button>
                    ))}
                  </div>
                </div>

                {routeLoading && (
                  <p className="mt-4 flex items-center gap-2 text-gray-500">
                    <span className="h-4 w-4 animate-spin rounded-full border-2 border-gray-300 border-t-gray-900" />
                    경로를 찾고 경로마다 안전점수를 계산하는 중…
                  </p>
                )}
                {routeError && <p className="mt-4 rounded-2xl bg-danger-bg p-3 text-danger-text">{routeError}</p>}
                {routes && (
                  <div className="mt-4 space-y-2">
                    {headline && <h2 className="text-[15px] font-bold">{headline}</h2>}
                    <p className="text-xs text-gray-500">
                      {routes.length > 1
                        ? `최단 경로보다 20% 넘게 돌아가는 길은 빼고, ${
                            { shortest: '짧은', safe: '안전점수 높은', heat: '그늘·쉼터가 많은', rain: '침수 이력이 적은' }[routeMode]
                          } 순으로 보여줘요`
                        : '다른 길은 최단 경로보다 20% 넘게 돌아가거나 거의 같은 길이라 하나만 보여줘요'}
                    </p>
                    {ranked!.map(({ r, i, score }, rank) => (
                      <button
                        key={i}
                        onClick={() => setSelected(i)}
                        className={`w-full rounded-2xl border p-3 text-left transition ${
                          i === selected ? 'border-gray-900 bg-white shadow-card' : 'border-gray-200 bg-gray-50 hover:bg-gray-100'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <span className="h-3 w-3 shrink-0 rounded-full ring-2 ring-white" style={{ background: ROUTE_COLORS[i % ROUTE_COLORS.length] }} />
                          <span className={`text-2xl font-bold tabular-nums ${scoreColor(score)}`}>{score}</span>
                          <span className="text-xs text-gray-400">점</span>
                          {rank === 0 && <span className="rounded-full bg-lime-300 px-2 py-0.5 text-[11px] font-bold text-lime-900">추천</span>}
                          {r.isShortest && <span className="rounded-full bg-gray-200 px-2 py-0.5 text-[11px] font-semibold text-gray-700">최단</span>}
                          <span className="ml-auto text-right text-xs font-semibold text-gray-700">
                            {km(r.distance)} · {r.minutes}분
                            {r.extraDistance > 0 && <span className="block font-normal text-gray-400">+{r.extraDistance}m</span>}
                          </span>
                        </div>
                        <p className="mt-1.5 text-xs text-gray-500">
                          경로 50m 안 CCTV {r.along.cctv} · 보안등 {r.along.securityLight} · 비상벨 {r.along.safetyBell}
                        </p>
                        <p className="text-xs text-gray-500">
                          감시 공백 {r.gapMeters}m · 가장 취약한 지점 {r.weakest.score}점
                        </p>
                        {routeMode === 'heat' && (
                          <p className="mt-1 text-xs font-semibold text-heat-text">
                            그늘 {pct(r.climate.shadeRatio)}% · 근처 무더위쉼터 {r.climate.shelters.length}곳
                            {r.climate.shelters[0] && ` (가장 가까운 곳 ${r.climate.shelters[0].distance}m)`}
                          </p>
                        )}
                        {routeMode === 'rain' && (
                          <p className="mt-1 text-xs font-semibold text-rain-text">
                            침수 이력 구간 {r.climate.floodMeters}m ({pct(r.climate.floodRatio)}%)
                          </p>
                        )}
                      </button>
                    ))}

                    {/* 고른 경로의 구간 색 범례 */}
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-1 text-[11px] text-gray-500">
                      <span className="font-semibold text-gray-700">구간 색</span>
                      {(routeMode === 'heat'
                        ? [{ label: '그늘(가로수 12m 안)', color: HEAT_COLORS.shade }, { label: '땡볕', color: HEAT_COLORS.sun }]
                        : routeMode === 'rain'
                          ? [{ label: '침수 이력(10m 안)', color: RAIN_COLORS.flood }, { label: '그 외', color: RAIN_COLORS.dry }]
                          : SEG_COLORS
                      ).map((c) => (
                        <span key={c.label} className="flex items-center gap-1">
                          <span className="inline-block h-1.5 w-4 rounded-full" style={{ background: c.color }} />
                          {c.label}
                        </span>
                      ))}
                    </div>

                    {route && (
                      <section className="rounded-2xl bg-gray-100 p-3 text-xs text-gray-700">
                        <h2 className="text-[13px] font-bold text-gray-900">점수 계산</h2>
                        <div className="mt-1.5 flex justify-between">
                          <span>경로 지점 평균 (CCTV·보안등·비상벨·파출소)</span>
                          <span className="font-semibold tabular-nums">{route.staticScore.toFixed(1)}</span>
                        </div>
                        <p className="text-gray-500">
                          └ 자치구 범죄 감점 평균 −{route.crimePenalty.toFixed(1)} 포함 ({route.districts.join('·') || '구 정보 없음'})
                        </p>
                        <p className="text-gray-500">
                          └ 범죄주의구간 감점 평균 −{route.hotspot.penalty.toFixed(1)} 포함 (최고 {route.hotspot.maxGrade}등급
                          {route.hotspot.highMeters > 0 && ` · 5등급 이상 ${route.hotspot.highMeters}m`})
                        </p>
                        <div className="flex justify-between">
                          <span>감시 공백 ({route.gapMeters}m)</span>
                          <span className={`tabular-nums ${route.gapPenalty > 0 ? 'font-semibold text-danger-text' : 'text-gray-400'}`}>−{route.gapPenalty.toFixed(1)}</span>
                        </div>
                        {hour === null ? <RealtimeList realtime={route.realtime} /> : <HourList p={route.timeline[hour]} hour={hour} />}
                      </section>
                    )}
                  </div>
                )}
              </>
            ) : (
              <>
                <p className="mt-4 text-gray-500">지도를 클릭하면 그 지점의 안전점수를 보여줘요</p>
                {loading && (
                  <p className="mt-4 flex items-center gap-2 text-gray-500">
                    <span className="h-4 w-4 animate-spin rounded-full border-2 border-gray-300 border-t-gray-900" />
                    계산 중…
                  </p>
                )}
                {!loading && result?.realtime && (
                  <div className="mt-3 space-y-3">
                    <p className={`text-5xl font-bold tabular-nums ${scoreColor(result.score)}`}>
                      {result.score}
                      <span className="text-base font-normal text-gray-400"> / 100</span>
                    </p>
                    <section className="rounded-2xl bg-gray-100 p-3">
                      <h2 className="text-[13px] font-bold">고정 인프라 {result.staticScore}점</h2>
                      <ul className="mt-1.5 space-y-0.5 text-[13px] text-gray-700">
                        <li>CCTV {result.summary.cctv.count}곳 (150m) · +{result.cctvBonus.toFixed(1)}</li>
                        <li>보안등 {result.summary.securityLight.count}곳 (100m) · +{result.lightBonus.toFixed(1)}</li>
                        <li>비상벨 {result.summary.safetyBell.count}곳 (100m) · +{result.bellBonus.toFixed(1)}</li>
                        <li>파출소 {result.summary.police.count}곳 (400m) · +{result.policeBonus.toFixed(1)}</li>
                        {result.crime && (
                          <li>
                            {result.crime.district} 범죄 · <span className={result.crime.penalty > 0 ? 'font-semibold text-danger-text' : ''}>−{result.crime.penalty.toFixed(1)}</span>
                            <span className="block text-xs text-gray-500">
                              {result.crime.year}년 강력 {result.crime.violent}건 · 폭력 {result.crime.assault.toLocaleString()}건 (경찰청)
                            </span>
                          </li>
                        )}
                        <li>
                          범죄주의구간 {result.hotspot.grade > 0 ? `${result.hotspot.grade}등급` : '없음'} (50m) ·{' '}
                          <span className={result.hotspot.penalty > 0 ? 'font-semibold text-danger-text' : ''}>−{result.hotspot.penalty.toFixed(1)}</span>
                        </li>
                      </ul>
                    </section>
                    <section className="rounded-2xl bg-gray-100 p-3 text-xs text-gray-700">
                      <RealtimeList realtime={result.realtime} />
                    </section>
                  </div>
                )}
              </>
            )}

            {/* 시연 모드 (팀 FE): 경보를 흉내 내서 폭염·호우 안내를 바로 보여줌 */}
            <div className="mt-4 border-t border-gray-200 pt-3">
              <button onClick={() => setDemoOpen(!demoOpen)} aria-expanded={demoOpen} className="flex w-full items-center justify-between text-[13px] font-bold">
                시연 모드 · 경보 시뮬레이션
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className={demoOpen ? '' : 'rotate-180'} aria-hidden>
                  <path d="m6 15 6-6 6 6" />
                </svg>
              </button>
              {demoOpen && (
                <div className="mt-2 space-y-2">
                  <p className="text-[11px] text-gray-500">
                    지금 실제 상황: {realAlert ? `${realAlert.title} (${realAlert.source})` : '확인 중'}
                  </p>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(['NONE', 'HEAT', 'RAIN'] as const).map((s) => (
                      <button key={s} onClick={() => pickDemoScenario(s)} className={chip(demoScenario === s)}>
                        {{ NONE: '평상시', HEAT: '폭염', RAIN: '호우' }[s]}
                      </button>
                    ))}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button onClick={startDemoRoute} className={chip(false)}>시연 구간 (광화문→서촌)</button>
                    <button
                      onClick={() => {
                        setDemoScenario(null);
                        setBannerHidden(false);
                        changeRouteMode(SCENARIO_MODE[realAlert?.scenario ?? 'NONE']);
                      }}
                      disabled={demoScenario === null}
                      className={`${chip(false)} disabled:opacity-40`}
                    >
                      실제 상황으로
                    </button>
                  </div>
                  <p className="text-[11px] leading-snug text-gray-500">
                    시연 구간은 광화문→서촌이에요. 폭염을 고르면 그늘 많은 길로, 호우를 고르면 침수 이력이 적은 길로 추천이 바뀌어요
                  </p>
                </div>
              )}
            </div>

            <p className="mt-3 border-t border-gray-200 pt-3 text-[11px] text-gray-400">{hint}</p>
          </div>
        )}
      </aside>
    </div>
  );
}

// 켜기·끄기 스위치 (팀 FE 레이어 서랍 모양)
function Switch({ on, onChange, label }: { on: boolean; onChange: () => void; label: string }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={onChange}
      className={`relative h-6 w-10 shrink-0 rounded-full transition ${on ? 'bg-ink' : 'bg-gray-300'}`}
    >
      <span className={`absolute top-0.5 h-5 w-5 rounded-full shadow transition-all ${on ? 'left-[18px] bg-lime-500' : 'left-0.5 bg-white'}`} />
    </button>
  );
}

// 슬라이더로 고른 시각의 경로 실시간 감점 (서버가 미리 계산해 준 24시간 값)
function HourList({ p, hour }: { p: HourPenalty; hour: number }) {
  const rows = [
    { label: '야간', v: p.night, note: `${hourLabel(hour)} 기준 (해 진 뒤 ×0.6, 23~5시 ×1)` },
    { label: '인적 (S-DoT 유동인구)', v: p.people, note: `경로를 따라 200m 마다 가까운 센서의 최근 30일 ${hour}시대 평균` },
    { label: '조용함 (S-DoT 소음)', v: p.quiet, note: `같은 방식, 소음 ${hour}시대 평균` },
    { label: '어두움 (S-DoT 조도)', v: p.dark, note: `같은 방식, 밝기(lux) ${hour}시대 평균 · 15lux 이상이면 0` },
    { label: '날씨 (기상청)', v: p.weather, note: '지금 실황을 그대로 적용' },
  ];
  return (
    <>
      <h3 className="mt-2.5 text-[13px] font-bold text-gray-900">실시간 감점 −{p.total.toFixed(1)} <span className="font-normal text-gray-400">({hourLabel(hour)})</span></h3>
      <ul className="mt-1 space-y-1">
        {rows.map((row) => (
          <li key={row.label}>
            <div className="flex justify-between">
              <span>{row.label}</span>
              <span className={row.v > 0 ? 'font-semibold text-danger-text' : 'text-gray-400'}>−{row.v.toFixed(1)}</span>
            </div>
            <p className="text-[11px] text-gray-500">{row.note}</p>
          </li>
        ))}
      </ul>
    </>
  );
}

function RealtimeList({ realtime }: { realtime: Realtime }) {
  return (
    <>
      <h3 className="mt-2.5 text-[13px] font-bold text-gray-900">실시간 감점 −{realtime.totalPenalty.toFixed(1)}</h3>
      <ul className="mt-1 space-y-1">
        {REALTIME_ROWS.map(({ key, label }) => {
          const f = realtime[key];
          return (
            <li key={key}>
              <div className="flex justify-between">
                <span>{label}</span>
                <span className={f.penalty > 0 ? 'font-semibold text-danger-text' : 'text-gray-400'}>
                  {f.available ? `−${f.penalty.toFixed(1)}` : '자료 없음'}
                </span>
              </div>
              <p className="text-[11px] text-gray-500">{f.note}</p>
            </li>
          );
        })}
      </ul>
    </>
  );
}
