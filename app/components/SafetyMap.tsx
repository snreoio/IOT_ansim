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
};
type HourPenalty = { h: number; night: number; people: number; quiet: number; dark: number; weather: number; total: number };
type SearchHit = Place & { address: string };

// 시각 선택: null = 지금(실시간 측정값), 0~23 = 오늘 그 시각 30분 (센서는 최근 7일 같은 시간대 평균)
const kstNowHour = () => new Date(Date.now() + 9 * 3600_000).getUTCHours();
const hourIso = (h: number) =>
  `${new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10)}T${String(h).padStart(2, '0')}:30:00+09:00`;
const hourLabel = (h: number) => `${String(h).padStart(2, '0')}:30`;
// 지금 몇 시인지: 서버에서 미리 그릴 때는 모르므로(null) 브라우저에서만 읽고, 1분마다 갱신
const subscribeMinute = (cb: () => void) => {
  const t = setInterval(cb, 60_000);
  return () => clearInterval(t);
};

// 고른 시각에 가장 점수가 높은 경로 (같으면 짧은 것)
function bestRouteIndex(rs: RouteResult[], hour: number | null) {
  let best = 0;
  rs.forEach((r, i) => {
    const a = routeScoreAt(r, hour), b = routeScoreAt(rs[best], hour);
    if (a > b || (a === b && r.distance < rs[best].distance)) best = i;
  });
  return best;
}

// 경로 구간 색: 점수 구간별 5단계 (초록 = 안전, 빨강 = 위험)
const SEG_COLORS = [
  { min: 80, color: '#16a34a', label: '80+' },
  { min: 70, color: '#65a30d', label: '70' },
  { min: 60, color: '#ca8a04', label: '60' },
  { min: 50, color: '#ea580c', label: '50' },
  { min: -Infinity, color: '#dc2626', label: '50 미만' },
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

const LAYER_STYLE = {
  cctv: { label: 'CCTV', color: '#2563eb', radius: 6 },
  securityLight: { label: '보안등', color: '#f59e0b', radius: 5 },
  safetyBell: { label: '비상벨', color: '#dc2626', radius: 6 },
  police: { label: '파출소', color: '#16a34a', radius: 25 },
} as const;
type LayerKey = keyof typeof LAYER_STYLE;

// 경로 색: 점수 순위대로 (1등 = 초록)
const ROUTE_COLORS = ['#16a34a', '#2563eb', '#9333ea', '#ea580c'];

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
  if (score >= 80) return 'text-green-600';
  if (score >= 60) return 'text-yellow-600';
  return 'text-red-600';
}

const km = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(2)}km` : `${m}m`);

// 지도 위 출발·도착 표시 (CustomOverlay 에 넣을 HTML)
function pinHtml(text: string, color: string) {
  return `<div style="transform:translateY(-50%);background:${color};color:#fff;font-size:12px;font-weight:700;padding:3px 8px;border-radius:9999px;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.35);white-space:nowrap">${text}</div>`;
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
  const [hint, setHint] = useState('지도를 확대하면 CCTV·보안등·비상벨 위치가 보여요');
  // 범죄주의구간 겹쳐 보기: 지도 화면 범위의 이미지를 서버(/api/crime-zone/image)에서 받아 지도 위에 덮음
  const [showCrimeZone, setShowCrimeZone] = useState(false);
  const [crimeImg, setCrimeImg] = useState<string | null>(null);
  const [crimeTooFar, setCrimeTooFar] = useState(false); // 너무 축소해서 범죄주의구간을 못 그리는 상태
  // "이것만 보기": 시설 점·경로·패널을 숨기고 범죄주의구간만 크게 본다
  const [crimeOnly, setCrimeOnly] = useState(false);
  const crimeOnlyRef = useRef(false);
  const onMapIdle = useRef<() => void>(() => {});
  onMapIdle.current = () => updateCrimeImg(showCrimeZone);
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
  }
  function setCrimeOnlyMode(on: boolean) {
    crimeOnlyRef.current = on;
    setCrimeOnly(on);
    if (mapRef.current) drawLayers(mapRef.current); // 시설 점을 지우거나 다시 그림
  }
  const [mode, setMode] = useState<'route' | 'point'>('route');
  // 시각: 슬라이더는 바로 바뀌고(경로 점수·색은 받아 둔 24시간 감점으로 즉시 계산),
  // 지점 점수는 서버에 다시 물어야 하므로 슬라이더가 0.4초 멈춘 뒤의 값(pointHour)으로만 요청
  const [hour, setHour] = useState<number | null>(null);
  const [pointHour, setPointHour] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const nowHour = useSyncExternalStore(subscribeMinute, kstNowHour, () => null);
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
    if (routesRef.current) setSelected(bestRouteIndex(routesRef.current, h));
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

  // 길 찾기
  const [origin, setOrigin] = useState<Place | null>(null);
  const [originNote, setOriginNote] = useState<string | null>(null);
  const [dest, setDest] = useState<Place | null>(null);
  const [pickTarget, setPickTarget] = useState<'origin' | 'dest'>('dest');
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [selected, setSelected] = useState(0);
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
  onMapClick.current = (p) => {
    if (mode === 'point') return setPicked(p);
    const place = { ...p, label: '지도에서 고른 곳' };
    if (pickTarget === 'origin') {
      setOrigin(place);
      setOriginNote(null);
      setPickTarget('dest');
    } else {
      setDest(place);
    }
  };

  // 1) 지도 만들기
  useEffect(() => {
    if (!KAKAO_KEY) return;
    let cancelled = false;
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
        drawLayers(map);
        setReady(true);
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
        if (qTo) setDest(qTo);
        if (qFrom) setOrigin(qFrom);
        else locateMe();
      })
      .catch((e) => setError(e.message));
    return () => {
      cancelled = true;
    };
  }, []);

  // 2) 화면 범위 안의 인프라를 점으로 그리기
  async function drawLayers(map: any) {
    const { maps } = window.kakao;
    layerShapes.current.forEach((s) => s.setMap(null));
    layerShapes.current = [];
    if (crimeOnlyRef.current) return; // 범죄주의구간만 보는 중
    if (map.getLevel() > SHOW_LAYERS_MAX_LEVEL) {
      setHint('지도를 확대하면 CCTV·보안등·비상벨 위치가 보여요');
      return;
    }
    const b = map.getBounds();
    const sw = b.getSouthWest();
    const ne = b.getNorthEast();
    const res = await fetch(
      `/api/safety/layers?swLat=${sw.getLat()}&swLng=${sw.getLng()}&neLat=${ne.getLat()}&neLng=${ne.getLng()}`,
    );
    if (!res.ok) return;
    const data: Record<LayerKey, [number, number][]> = await res.json();
    (Object.keys(LAYER_STYLE) as LayerKey[]).forEach((key) => {
      const style = LAYER_STYLE[key];
      data[key]?.forEach(([lat, lng]) => {
        const circle = new maps.Circle({
          center: new maps.LatLng(lat, lng),
          radius: style.radius,
          strokeWeight: 1,
          strokeColor: style.color,
          strokeOpacity: 0.9,
          fillColor: style.color,
          fillOpacity: key === 'police' ? 0.25 : 0.7,
        });
        circle.setMap(map);
        layerShapes.current.push(circle);
      });
    });
    setHint(
      (Object.keys(LAYER_STYLE) as LayerKey[])
        .map((k) => `${LAYER_STYLE[k].label} ${data[k]?.length ?? 0}`)
        .join(' · '),
    );
  }

  // 3) 내 위치 → 출발지. 권한이 없거나 서울 밖이면 서울시청으로 대신함
  function locateMe() {
    const fallback = (note: string) => {
      setOrigin(SEOUL_CITY_HALL);
      setOriginNote(note);
    };
    if (!navigator.geolocation) return fallback('이 브라우저는 위치 정보를 지원하지 않아 서울시청을 출발지로 둘게요');
    setOriginNote('내 위치를 찾는 중…');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const here = { lat: pos.coords.latitude, lng: pos.coords.longitude, label: '내 위치' };
        if (!inSeoul(here)) return fallback('현재 위치가 서울 밖이라(안전 데이터는 서울만 있음) 서울시청을 출발지로 둘게요');
        setOrigin(here);
        setOriginNote(null);
      },
      () => fallback('위치 권한이 없어 서울시청을 출발지로 둘게요'),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 60_000 },
    );
  }

  // 4) 출발·도착 표시
  useEffect(() => {
    if (!ready) return;
    const { maps } = window.kakao;
    const map = mapRef.current;
    const place = (ref: { current: any }, p: Place | null, text: string, color: string) => {
      if (!p || mode !== 'route' || crimeOnly) return ref.current?.setMap(null);
      if (!ref.current) ref.current = new maps.CustomOverlay({ content: pinHtml(text, color), yAnchor: 1, zIndex: 10 });
      ref.current.setPosition(new maps.LatLng(p.lat, p.lng));
      ref.current.setMap(map);
    };
    place(originPin, origin, '출발', '#111827');
    place(destPin, dest, '도착', '#dc2626');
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
        setSelected(bestRouteIndex(json.routes, hourRef.current));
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
        const color = segColor(r.segments[idx][2] - penalty);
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
      content: `<div style="transform:translateY(-50%);background:#fff;color:#b91c1c;font-size:11px;font-weight:700;padding:2px 6px;border-radius:6px;border:1.5px solid #b91c1c;white-space:nowrap">취약 ${w.score}점</div>`,
      yAnchor: 1,
      zIndex: 5,
    });
    weak.setMap(map);
    routeShapes.current.push(weak);
  }, [ready, routes, selected, mode, hour, crimeOnly]);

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

  // 8) 목적지 검색 (카카오 장소 검색, 출발지 근처 우선)
  function search(e: React.FormEvent) {
    e.preventDefault();
    const q = query.trim();
    if (!q || !ready) return;
    const { maps } = window.kakao;
    const places = new maps.services.Places();
    const near = origin ?? SEOUL_CITY_HALL;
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
    return <div className="p-6 text-red-600">지도 오류: {error}</div>;
  }

  const route = routes?.[selected];
  // 고른 시각의 점수로 다시 줄 세움 (경로 색은 경로마다 고정)
  const ranked = routes
    ?.map((r, i) => ({ r, i, score: routeScoreAt(r, hour) }))
    .sort((a, b) => b.score - a.score || a.r.distance - b.r.distance);

  return (
    <div className="relative h-dvh w-full">
      <div ref={mapEl} className="h-full w-full" />
      {crimeImg && (
        // 경로 선·지도 글자가 비쳐 보이도록 곱하기(multiply)로 겹침
        // eslint-disable-next-line @next/next/no-img-element -- 지도 화면에 딱 맞춘 WMS 이미지라 next/image 최적화가 필요 없음
        <img
          src={crimeImg}
          alt=""
          className={`pointer-events-none absolute inset-0 z-[1] h-full w-full mix-blend-multiply ${crimeOnly ? 'opacity-100' : 'opacity-80'}`}
        />
      )}

      {/* 지도 오른쪽 위: 범죄주의구간 켜기·끄기·이것만 보기, 그 아래 확대·축소 버튼 */}
      <div className="absolute right-3 top-3 z-20 flex flex-col items-end gap-2">
      <div className="w-56 rounded-xl bg-white/95 p-3 text-xs text-gray-800 shadow-lg">
        <div className="flex items-center gap-2">
          <span className="font-semibold">범죄주의구간</span>
          <button
            role="switch"
            aria-checked={showCrimeZone}
            aria-label="범죄주의구간 지도에 표시"
            onClick={() => toggleCrimeZone(!showCrimeZone)}
            className={`ml-auto relative h-5 w-9 rounded-full transition ${showCrimeZone ? 'bg-red-600' : 'bg-gray-300'}`}
          >
            <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition ${showCrimeZone ? 'left-[18px]' : 'left-0.5'}`} />
          </button>
        </div>
        {showCrimeZone && (
          <>
            <div className="mt-2 flex items-center gap-1 text-[11px] text-gray-500">
              <span>1등급</span>
              <span className="h-2 flex-1 rounded" style={{ background: 'linear-gradient(to right, #ffffb2, #fd9b43, #bd0026)' }} />
              <span>10등급</span>
            </div>
            <button
              onClick={() => setCrimeOnlyMode(!crimeOnly)}
              className={`mt-2 w-full rounded-md border px-2 py-1 ${crimeOnly ? 'border-gray-900 bg-gray-900 text-white' : 'hover:bg-gray-50'}`}
            >
              {crimeOnly ? '← 돌아가기 (경로·패널 다시 보기)' : '이것만 보기'}
            </button>
            {crimeTooFar && <p className="mt-1 text-[11px] text-blue-700">지도를 조금 확대하면 보여요</p>}
            <p className="mt-1 text-[11px] leading-snug text-gray-400">
              경찰청 5대 범죄 밀도(생활안전지도). 등급이 높다고 지금 위험하다는 뜻은 아니에요
            </p>
          </>
        )}
      </div>
      <div className="flex flex-col overflow-hidden rounded-xl bg-white/95 shadow-lg">
        <button
          onClick={() => zoomBy(-1)}
          aria-label="지도 확대"
          className="h-10 w-10 border-b text-xl font-semibold text-gray-800 hover:bg-gray-100 active:bg-gray-200"
        >
          +
        </button>
        <button
          onClick={() => zoomBy(1)}
          aria-label="지도 축소"
          className="h-10 w-10 text-xl font-semibold text-gray-800 hover:bg-gray-100 active:bg-gray-200"
        >
          −
        </button>
      </div>
      </div>

      <aside className={`absolute inset-x-3 bottom-3 z-10 max-h-[55dvh] overflow-y-auto rounded-xl bg-white/95 p-4 text-sm text-gray-900 shadow-lg sm:inset-x-auto sm:bottom-auto sm:left-3 sm:top-3 sm:max-h-[calc(100dvh-1.5rem)] sm:w-80 ${crimeOnly ? 'hidden' : ''}`}>
        <div className="flex items-baseline justify-between">
          <h1 className="text-lg font-bold">안심길</h1>
          <div className="flex gap-1 rounded-lg bg-gray-100 p-1 text-xs">
            {(['route', 'point'] as const).map((m) => (
              <button
                key={m}
                onClick={() => setMode(m)}
                className={`rounded-md px-2 py-1 ${mode === m ? 'bg-white font-semibold shadow' : 'text-gray-500'}`}
              >
                {m === 'route' ? '길 찾기' : '지점 점수'}
              </button>
            ))}
          </div>
        </div>

        {/* 시각: 지금 / 밤 11:30 빠른 버튼 + 0~23시 슬라이더 + 재생 */}
        <div className="mt-3 rounded-lg bg-gray-100 p-2 text-xs">
          <div className="flex items-center gap-1">
            <button
              onClick={() => { setPlaying(false); changeHour(null); }}
              className={`rounded-md px-2 py-1 ${hour === null ? 'bg-white font-semibold shadow' : 'text-gray-500'}`}
            >
              지금
            </button>
            <button
              onClick={() => { setPlaying(false); changeHour(23); }}
              className={`rounded-md px-2 py-1 ${hour === 23 ? 'bg-white font-semibold shadow' : 'text-gray-500'}`}
            >
              밤 11:30
            </button>
            <button
              onClick={() => {
                if (playing) return setPlaying(false);
                if (hour === null || hour >= 23) changeHour(0);
                setPlaying(true);
              }}
              aria-label={playing ? '하루 재생 멈춤' : '하루 재생'}
              className="rounded-md px-2 py-1 text-gray-700 hover:bg-white"
            >
              {playing ? '⏸ 멈춤' : '▶ 하루 재생'}
            </button>
            <span className="ml-auto font-semibold text-gray-900">{hour === null ? '지금 (실시간)' : `오늘 ${hourLabel(hour)}`}</span>
          </div>
          <input
            type="range"
            min={0}
            max={23}
            step={1}
            value={hour ?? nowHour ?? 0}
            onChange={(e) => { setPlaying(false); changeHour(Number(e.target.value)); }}
            aria-label="시각 선택"
            className="mt-2 w-full accent-gray-900"
          />
          <div className="flex justify-between text-[10px] text-gray-400">
            <span>0시</span><span>6시</span><span>12시</span><span>18시</span><span>23시</span>
          </div>
          {hour !== null && <p className="mt-1 text-[11px] text-gray-500">센서 값은 최근 7일 같은 시간대 평균</p>}
        </div>

        {mode === 'route' ? (
          <>
            {/* 출발 */}
            <div className="mt-3 space-y-2">
              <div className="flex items-center gap-2">
                <span className="w-8 shrink-0 text-xs font-semibold text-gray-500">출발</span>
                <span className="flex-1 truncate">{origin?.label ?? '—'}</span>
                <button onClick={locateMe} className="rounded border px-1.5 py-0.5 text-xs hover:bg-gray-50">
                  내 위치
                </button>
                <button
                  onClick={() => setPickTarget(pickTarget === 'origin' ? 'dest' : 'origin')}
                  className={`rounded border px-1.5 py-0.5 text-xs ${pickTarget === 'origin' ? 'border-gray-900 bg-gray-900 text-white' : 'hover:bg-gray-50'}`}
                >
                  지도에서
                </button>
              </div>
              {originNote && <p className="text-xs text-gray-400">{originNote}</p>}
              {pickTarget === 'origin' && <p className="text-xs text-blue-600">지도를 눌러 출발지를 고르세요</p>}

              {/* 도착 */}
              <div className="flex items-center gap-2">
                <span className="w-8 shrink-0 text-xs font-semibold text-gray-500">도착</span>
                <span className="flex-1 truncate">{dest?.label ?? '지도를 누르거나 검색하세요'}</span>
              </div>
              <form onSubmit={search} className="flex gap-1">
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="목적지 검색 (예: 망원역, 우리집 근처 편의점)"
                  className="min-w-0 flex-1 rounded border px-2 py-1 text-sm"
                />
                <button className="rounded bg-gray-900 px-2 py-1 text-xs text-white">검색</button>
              </form>
              {hits && (
                <ul className="divide-y rounded border text-xs">
                  {hits.length === 0 && <li className="p-2 text-gray-400">검색 결과가 없어요</li>}
                  {hits.map((h) => (
                    <li key={`${h.lat},${h.lng},${h.label}`}>
                      <button
                        className="w-full p-2 text-left hover:bg-gray-50"
                        onClick={() => {
                          setDest(h);
                          setHits(null);
                          setQuery('');
                        }}
                      >
                        <span className="font-medium">{h.label}</span>
                        <span className="block text-gray-400">{h.address}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {routeLoading && <p className="mt-4 text-gray-400">경로를 찾고 경로마다 안전점수를 계산하는 중…</p>}
            {routeError && <p className="mt-4 text-red-600">{routeError}</p>}
            {routes && (
              <div className="mt-4 space-y-2">
                <p className="text-xs text-gray-500">
                  {routes.length > 1
                    ? '최단 경로보다 20% 넘게 돌아가는 길은 빼고, 안전점수 높은 순으로 보여줘요'
                    : '다른 길은 최단 경로보다 20% 넘게 돌아가거나 거의 같은 길이라 하나만 보여줘요'}
                </p>
                {ranked!.map(({ r, i, score }, rank) => (
                  <button
                    key={i}
                    onClick={() => setSelected(i)}
                    className={`w-full rounded-lg border p-2 text-left ${i === selected ? 'border-gray-900 bg-gray-50' : 'hover:bg-gray-50'}`}
                  >
                    <div className="flex items-center gap-2">
                      <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: ROUTE_COLORS[i % ROUTE_COLORS.length] }} />
                      <span className={`text-xl font-bold ${scoreColor(score)}`}>{score}</span>
                      <span className="text-xs text-gray-400">점</span>
                      {rank === 0 && <span className="rounded bg-green-100 px-1.5 text-xs font-semibold text-green-700">추천</span>}
                      {r.isShortest && <span className="rounded bg-gray-200 px-1.5 text-xs text-gray-700">최단</span>}
                      <span className="ml-auto text-right text-xs text-gray-600">
                        {km(r.distance)} · {r.minutes}분
                        {r.extraDistance > 0 && <span className="block text-gray-400">+{r.extraDistance}m</span>}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-gray-500">
                      경로 50m 안 CCTV {r.along.cctv} · 보안등 {r.along.securityLight} · 비상벨 {r.along.safetyBell}
                    </p>
                    <p className="text-xs text-gray-500">
                      감시 공백 {r.gapMeters}m · 가장 취약한 지점 {r.weakest.score}점
                    </p>
                  </button>
                ))}

                {/* 고른 경로의 구간 색 범례 */}
                <div className="flex items-center gap-1 text-[11px] text-gray-500">
                  <span>구간 색</span>
                  {SEG_COLORS.map((c) => (
                    <span key={c.label} className="flex items-center gap-0.5">
                      <span className="inline-block h-1.5 w-4 rounded" style={{ background: c.color }} />
                      {c.label}
                    </span>
                  ))}
                </div>

                {route && (
                  <section className="rounded-lg bg-gray-50 p-2 text-xs text-gray-700">
                    <h2 className="font-semibold text-gray-900">점수 계산</h2>
                    <div className="mt-1 flex justify-between">
                      <span>경로 지점 평균 (CCTV·보안등·비상벨·파출소)</span>
                      <span>{route.staticScore.toFixed(1)}</span>
                    </div>
                    <p className="text-gray-400">
                      └ 자치구 범죄 감점 평균 −{route.crimePenalty.toFixed(1)} 포함 ({route.districts.join('·') || '구 정보 없음'})
                    </p>
                    <p className="text-gray-400">
                      └ 범죄주의구간 감점 평균 −{route.hotspot.penalty.toFixed(1)} 포함 (최고 {route.hotspot.maxGrade}등급
                      {route.hotspot.highMeters > 0 && ` · 5등급 이상 ${route.hotspot.highMeters}m`})
                    </p>
                    <div className="flex justify-between">
                      <span>감시 공백 ({route.gapMeters}m)</span>
                      <span className={route.gapPenalty > 0 ? 'text-red-600' : 'text-gray-400'}>−{route.gapPenalty.toFixed(1)}</span>
                    </div>
                    {hour === null ? <RealtimeList realtime={route.realtime} /> : <HourList p={route.timeline[hour]} hour={hour} />}
                  </section>
                )}
              </div>
            )}
          </>
        ) : (
          <>
            <p className="mt-3 text-gray-500">지도를 클릭하면 그 지점의 안전점수를 보여줘요</p>
            {loading && <p className="mt-4 text-gray-400">계산 중…</p>}
            {!loading && result?.realtime && (
              <div className="mt-4 space-y-3">
                <p className={`text-4xl font-bold ${scoreColor(result.score)}`}>
                  {result.score}
                  <span className="text-base font-normal text-gray-400"> / 100</span>
                </p>
                <section>
                  <h2 className="font-semibold">고정 인프라 {result.staticScore}점</h2>
                  <ul className="mt-1 space-y-0.5 text-gray-700">
                    <li>CCTV {result.summary.cctv.count}곳 (150m) · +{result.cctvBonus.toFixed(1)}</li>
                    <li>보안등 {result.summary.securityLight.count}곳 (100m) · +{result.lightBonus.toFixed(1)}</li>
                    <li>비상벨 {result.summary.safetyBell.count}곳 (100m) · +{result.bellBonus.toFixed(1)}</li>
                    <li>파출소 {result.summary.police.count}곳 (400m) · +{result.policeBonus.toFixed(1)}</li>
                    {result.crime && (
                      <li>
                        {result.crime.district} 범죄 · <span className={result.crime.penalty > 0 ? 'text-red-600' : ''}>−{result.crime.penalty.toFixed(1)}</span>
                        <span className="block text-xs text-gray-400">
                          {result.crime.year}년 강력 {result.crime.violent}건 · 폭력 {result.crime.assault.toLocaleString()}건 (경찰청)
                        </span>
                      </li>
                    )}
                    <li>
                      범죄주의구간 {result.hotspot.grade > 0 ? `${result.hotspot.grade}등급` : '없음'} (50m) ·{' '}
                      <span className={result.hotspot.penalty > 0 ? 'text-red-600' : ''}>−{result.hotspot.penalty.toFixed(1)}</span>
                    </li>
                  </ul>
                </section>
                <section className="text-gray-700">
                  <RealtimeList realtime={result.realtime} />
                </section>
              </div>
            )}
          </>
        )}

        <div className="mt-4 flex flex-wrap gap-2 border-t pt-3 text-xs text-gray-600">
          {(Object.keys(LAYER_STYLE) as LayerKey[]).map((k) => (
            <span key={k} className="flex items-center gap-1">
              <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: LAYER_STYLE[k].color }} />
              {LAYER_STYLE[k].label}
            </span>
          ))}
        </div>
        <p className="mt-2 text-xs text-gray-400">{hint}</p>
      </aside>
    </div>
  );
}

// 슬라이더로 고른 시각의 경로 실시간 감점 (서버가 미리 계산해 준 24시간 값)
function HourList({ p, hour }: { p: HourPenalty; hour: number }) {
  const rows = [
    { label: '야간', v: p.night, note: `${hourLabel(hour)} 기준 (해 진 뒤 ×0.6, 23~5시 ×1)` },
    { label: '인적 (S-DoT 유동인구)', v: p.people, note: `경로를 따라 200m 마다 가까운 센서의 최근 7일 ${hour}시대 평균` },
    { label: '조용함 (S-DoT 소음)', v: p.quiet, note: `같은 방식, 소음 ${hour}시대 평균` },
    { label: '어두움 (S-DoT 조도)', v: p.dark, note: `같은 방식, 밝기(lux) ${hour}시대 평균 · 15lux 이상이면 0` },
    { label: '날씨 (기상청)', v: p.weather, note: '지금 실황을 그대로 적용' },
  ];
  return (
    <>
      <h3 className="mt-2 font-semibold text-gray-900">실시간 감점 −{p.total.toFixed(1)} <span className="font-normal text-gray-400">({hourLabel(hour)})</span></h3>
      <ul className="mt-1 space-y-1">
        {rows.map((row) => (
          <li key={row.label}>
            <div className="flex justify-between">
              <span>{row.label}</span>
              <span className={row.v > 0 ? 'text-red-600' : 'text-gray-400'}>−{row.v.toFixed(1)}</span>
            </div>
            <p className="text-xs text-gray-400">{row.note}</p>
          </li>
        ))}
      </ul>
    </>
  );
}

function RealtimeList({ realtime }: { realtime: Realtime }) {
  return (
    <>
      <h3 className="mt-2 font-semibold text-gray-900">실시간 감점 −{realtime.totalPenalty.toFixed(1)}</h3>
      <ul className="mt-1 space-y-1">
        {REALTIME_ROWS.map(({ key, label }) => {
          const f = realtime[key];
          return (
            <li key={key}>
              <div className="flex justify-between">
                <span>{label}</span>
                <span className={f.penalty > 0 ? 'text-red-600' : 'text-gray-400'}>
                  {f.available ? `−${f.penalty.toFixed(1)}` : '자료 없음'}
                </span>
              </div>
              <p className="text-xs text-gray-400">{f.note}</p>
            </li>
          );
        })}
      </ul>
    </>
  );
}
