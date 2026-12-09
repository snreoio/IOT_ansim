// 출발지 → 목적지 도보 경로 후보 만들기.
//   1) OpenStreetMap 도보 길찾기(OSRM foot)에 대안 경로까지 요청
//   2) 출발·도착을 잇는 직선 옆으로 비켜난 경유점을 몇 개 찍고 그 점을 거쳐 가는 경로도 요청
//   3) 최단 경로보다 너무 긴 것(20% 또는 200m 초과), 왔던 길을 되돌아가는 것, 거의 같은 길은 뺀다
//   4) 결과는 DB(route_cache)에 저장해 두고 같은 출발·도착이면 다시 쓴다 (경로 서버가 막혀도 동작)
import dns from 'node:dns';
import { sql } from '@/app/lib/db';
import { distanceM, offsetPoint, samplePolyline, type LatLng } from '@/app/lib/route/geo';

// 경로 서버가 IPv6 주소도 알려주는데, IPv6 가 안 되는 망에서는 연결이 멈춰 있다가 시간 초과가 난다 → IPv4 먼저
dns.setDefaultResultOrder('ipv4first');

const OSRM_FOOT = 'https://routing.openstreetmap.de/routed-foot/route/v1/foot';
const MAX_EXTRA_RATIO = 1.2; // 최단 경로의 120% 까지
const MAX_EXTRA_MIN_M = 200; // 짧은 길이면 200m 까지는 허용
const MAX_ROUTES = 4;
const SAME_ROUTE_OVERLAP = 0.8; // 80% 이상 겹치면 같은 길로 봄

export type WalkRoute = {
  coords: LatLng[];
  distance: number; // m
  duration: number; // 초
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// 공개 서버라 한꺼번에 많이 보내면 429(요청 과다)를 준다 → 동시에 2개까지만, 429 면 잠깐 쉬고 재시도
async function osrm(points: LatLng[], alternatives: boolean): Promise<WalkRoute[]> {
  const path = points.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
  const url = `${OSRM_FOOT}/${path}?overview=full&geometries=geojson&alternatives=${alternatives ? 3 : 'false'}`;
  let res: Response | null = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    res = await fetch(url, { signal: AbortSignal.timeout(10_000), cache: 'no-store' });
    if (res.status !== 429) break;
    await sleep(700 * (attempt + 1));
  }
  if (!res || !res.ok) throw new Error(`도보 경로 서버 응답 ${res?.status}`);
  const json = await res.json();
  if (json.code !== 'Ok') return [];
  return json.routes.map((r: { geometry: { coordinates: [number, number][] }; distance: number; duration: number }) => ({
    coords: r.geometry.coordinates.map(([lng, lat]) => ({ lat, lng })),
    distance: r.distance,
    duration: r.duration,
  }));
}

// 같은 구간을 갔다가 되돌아오면(막다른 길로 경유점을 찍은 경우) true
function hasBacktrack(coords: LatLng[]) {
  const seen = new Set<string>();
  const key = (p: LatLng) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`;
  for (let i = 1; i < coords.length; i++) {
    const a = key(coords[i - 1]);
    const b = key(coords[i]);
    if (a === b) continue;
    if (seen.has(`${b}|${a}`)) return true;
    seen.add(`${a}|${b}`);
  }
  return false;
}

// a 의 점들 중 b 경로에서 20m 안에 있는 비율
function overlap(a: LatLng[], b: LatLng[]) {
  let near = 0;
  for (const p of a) if (b.some((q) => distanceM(p, q) < 20)) near++;
  return near / a.length;
}

// ── 저장해 둔 후보 다시 쓰기 (db/route-cache.sql) ─────────────────────────
// 출발·도착을 소수 넷째 자리(약 11m)로 반올림한 값이 같으면 같은 요청으로 본다.
const CACHE_DAYS = 30;
const cacheKey = (from: LatLng, to: LatLng) =>
  `${from.lat.toFixed(4)},${from.lng.toFixed(4)}|${to.lat.toFixed(4)},${to.lng.toFixed(4)}`;
type StoredRoute = { coords: [number, number][]; distance: number; duration: number };

async function readCache(key: string): Promise<WalkRoute[] | null> {
  try {
    const [row] = await sql<{ routes: StoredRoute[] }[]>`
      SELECT routes FROM route_cache
      WHERE cache_key = ${key} AND created_at > now() - make_interval(days => ${CACHE_DAYS})`;
    if (!row) return null;
    return row.routes.map((r) => ({ coords: r.coords.map(([lat, lng]) => ({ lat, lng })), distance: r.distance, duration: r.duration }));
  } catch {
    return null; // 저장소가 안 되면 그냥 새로 받음
  }
}

async function writeCache(key: string, routes: WalkRoute[]) {
  const stored: StoredRoute[] = routes.map((r) => ({
    coords: r.coords.map((p) => [Math.round(p.lat * 1e6) / 1e6, Math.round(p.lng * 1e6) / 1e6]),
    distance: r.distance,
    duration: r.duration,
  }));
  await sql`
    INSERT INTO route_cache (cache_key, routes) VALUES (${key}, (${JSON.stringify(stored)}::text)::jsonb)
    ON CONFLICT (cache_key) DO UPDATE SET routes = EXCLUDED.routes, created_at = now()`.catch(() => {});
}

/** 저장해 둔 후보가 있으면 그것을, 없으면 경로 서버에서 새로 받아 저장한다. cached 는 화면 표시용 */
export async function walkingCandidates(from: LatLng, to: LatLng): Promise<{ routes: WalkRoute[]; cached: boolean }> {
  const key = cacheKey(from, to);
  const hit = await readCache(key);
  if (hit && hit.length) return { routes: hit, cached: true };
  const routes = await fetchCandidates(from, to);
  if (routes.length) await writeCache(key, routes);
  return { routes, cached: false };
}

async function fetchCandidates(from: LatLng, to: LatLng): Promise<WalkRoute[]> {
  const straight = distanceM(from, to);
  // 직선 옆으로 비켜난 경유점: 가운데에서 좌우 20%, 1/3·2/3 지점에서 좌우 25%
  const vias = [
    [0.5, 0.2], [0.5, -0.2],
    [0.33, 0.25], [0.33, -0.25], [0.67, 0.25], [0.67, -0.25],
  ].map(([t, side]) => offsetPoint(from, to, t, side * straight));

  const jobs: (() => Promise<WalkRoute[]>)[] = [
    () => osrm([from, to], true),
    ...vias.map((v) => () => osrm([from, v, to], false)),
  ];
  const results: PromiseSettledResult<WalkRoute[]>[] = new Array(jobs.length);
  let next = 0;
  await Promise.all(
    [0, 1].map(async () => {
      while (next < jobs.length) {
        const k = next++;
        results[k] = await jobs[k]().then(
          (value) => ({ status: 'fulfilled', value }) as const,
          (reason) => ({ status: 'rejected', reason }) as const,
        );
      }
    }),
  );
  if (results[0].status === 'rejected') throw results[0].reason;
  const all = results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
  if (all.length === 0) return [];

  const shortest = Math.min(...all.map((r) => r.distance));
  const limit = Math.max(shortest * MAX_EXTRA_RATIO, shortest + MAX_EXTRA_MIN_M);
  const ok = all
    .filter((r) => r.distance <= limit && !hasBacktrack(r.coords))
    .sort((a, b) => a.distance - b.distance);

  // 짧은 것부터 넣되, 이미 고른 길과 거의 같으면 건너뜀
  const picked: { route: WalkRoute; samples: LatLng[] }[] = [];
  for (const route of ok) {
    const samples = samplePolyline(route.coords, 20);
    if (picked.some((p) => overlap(samples, p.samples) >= SAME_ROUTE_OVERLAP && overlap(p.samples, samples) >= SAME_ROUTE_OVERLAP)) continue;
    picked.push({ route, samples });
    if (picked.length >= MAX_ROUTES) break;
  }
  return picked.map((p) => p.route);
}
