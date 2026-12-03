'use client';

// 카카오맵 위에 안전 인프라(CCTV·보안등·비상벨·파출소)를 점으로 그리고,
// 지도를 클릭하면 그 지점의 안전점수를 /api/safety/score 에서 받아 패널에 보여준다.
import { useEffect, useRef, useState } from 'react';

/* eslint-disable @typescript-eslint/no-explicit-any -- 카카오맵 SDK 는 타입 정의가 없음 */
declare global {
  interface Window {
    kakao: any;
  }
}

type InfraSummary = { count: number; nearestDistance: number | null };
type Factor = { penalty: number; available: boolean; note: string };
type ScoreResult = {
  score: number; // 최종 = 고정 - 실시간 감점
  staticScore: number;
  summary: { cctv: InfraSummary; securityLight: InfraSummary; safetyBell: InfraSummary; police: InfraSummary };
  cctvBonus: number;
  lightBonus: number;
  bellBonus: number;
  policeBonus: number;
  crimePenalty: number;
  realtime: { night: Factor; people: Factor; quiet: Factor; weather: Factor; totalPenalty: number };
};

// 시연용 시각 선택: 지금 / 오늘 밤 11시 30분 (한국 시간)
type TimeMode = 'now' | 'tonight';
const tonightIso = () => `${new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10)}T23:30:00+09:00`;

const REALTIME_ROWS = [
  { key: 'night', label: '야간' },
  { key: 'people', label: '인적 (S-DoT 유동인구)' },
  { key: 'quiet', label: '조용함 (S-DoT 소음)' },
  { key: 'weather', label: '날씨 (기상청)' },
] as const;

const LAYER_STYLE = {
  cctv: { label: 'CCTV', color: '#2563eb', radius: 6 },
  securityLight: { label: '보안등', color: '#f59e0b', radius: 5 },
  safetyBell: { label: '비상벨', color: '#dc2626', radius: 6 },
  police: { label: '파출소', color: '#16a34a', radius: 25 },
} as const;
type LayerKey = keyof typeof LAYER_STYLE;

const SEOUL_CITY_HALL = { lat: 37.5663, lng: 126.9779 };
const SHOW_LAYERS_MAX_LEVEL = 4; // 카카오맵 레벨이 작을수록 확대. 4 이하(약 250m 축척)에서만 점을 그림

function loadKakaoSdk(appKey: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (window.kakao?.maps) return window.kakao.maps.load(() => resolve());
    const script = document.createElement('script');
    script.src = `https://dapi.kakao.com/v2/maps/sdk.js?appkey=${appKey}&autoload=false`;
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

export default function SafetyMap() {
  const mapEl = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  const layerShapes = useRef<any[]>([]);
  const pickMarker = useRef<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState('지도를 확대하면 CCTV·보안등·비상벨 위치가 보여요');
  const [picked, setPicked] = useState<{ lat: number; lng: number } | null>(null);
  const [result, setResult] = useState<ScoreResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [timeMode, setTimeMode] = useState<TimeMode>('now');

  // 1) 지도 만들기
  useEffect(() => {
    const appKey = process.env.NEXT_PUBLIC_KAKAO_MAP_JS_KEY;
    if (!appKey) {
      setError('NEXT_PUBLIC_KAKAO_MAP_JS_KEY 가 설정되지 않았습니다');
      return;
    }
    let cancelled = false;
    loadKakaoSdk(appKey)
      .then(() => {
        if (cancelled || !mapEl.current) return;
        const { maps } = window.kakao;
        const map = new maps.Map(mapEl.current, {
          center: new maps.LatLng(SEOUL_CITY_HALL.lat, SEOUL_CITY_HALL.lng),
          level: 3,
        });
        mapRef.current = map;
        maps.event.addListener(map, 'idle', () => drawLayers(map));
        maps.event.addListener(map, 'click', (e: any) =>
          setPicked({ lat: e.latLng.getLat(), lng: e.latLng.getLng() }),
        );
        drawLayers(map);
        setPicked(SEOUL_CITY_HALL);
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

  // 3) 선택한 지점의 안전점수 받기
  useEffect(() => {
    if (!picked || !mapRef.current) return;
    const { maps } = window.kakao;
    const pos = new maps.LatLng(picked.lat, picked.lng);
    if (!pickMarker.current) pickMarker.current = new maps.Marker({ map: mapRef.current });
    pickMarker.current.setPosition(pos);

    let cancelled = false;
    setLoading(true);
    const at = timeMode === 'tonight' ? `&at=${encodeURIComponent(tonightIso())}` : '';
    fetch(`/api/safety/score?lat=${picked.lat}&lng=${picked.lng}${at}`)
      .then((r) => r.json())
      .then((json) => !cancelled && setResult(json))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [picked, timeMode]);

  if (error) {
    return <div className="p-6 text-red-600">지도 오류: {error}</div>;
  }

  return (
    <div className="relative h-dvh w-full">
      <div ref={mapEl} className="h-full w-full" />

      <aside className="absolute left-3 top-3 z-10 w-72 rounded-xl bg-white/95 p-4 text-sm text-gray-900 shadow-lg">
        <h1 className="text-lg font-bold">안심길</h1>
        <p className="mt-1 text-gray-500">지도를 클릭하면 그 지점의 안전점수를 보여줘요</p>

        <div className="mt-3 flex gap-1 rounded-lg bg-gray-100 p-1 text-xs">
          {(['now', 'tonight'] as const).map((m) => (
            <button
              key={m}
              onClick={() => setTimeMode(m)}
              className={`flex-1 rounded-md px-2 py-1 ${timeMode === m ? 'bg-white font-semibold shadow' : 'text-gray-500'}`}
            >
              {m === 'now' ? '지금' : '오늘 밤 11:30'}
            </button>
          ))}
        </div>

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
              </ul>
            </section>

            <section>
              <h2 className="font-semibold">실시간 감점 −{result.realtime.totalPenalty.toFixed(1)}</h2>
              <ul className="mt-1 space-y-1 text-gray-700">
                {REALTIME_ROWS.map(({ key, label }) => {
                  const f = result.realtime[key];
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
            </section>
          </div>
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
