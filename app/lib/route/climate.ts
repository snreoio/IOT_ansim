// 폭염·호우 경로 지표 (팀 BE db/climate 의 비용식을 경로 후보 비교용으로 옮김).
//   그늘   : 경로 지점에서 12m 안에 가로수가 있으면 그늘로 본다 (서울시 가로수 위치, 수관·보도 폭 근사)
//   쉼터   : 경로 지점에서 50m 안 무더위쉼터 → 폭염 비용 15% 할인 (팀 BE near_shelter 와 같은 거리)
//   침수   : 경로 지점에서 10m 안에 침수흔적(2010~2025)이 있으면 침수 이력 구간 (팀 BE FLOOD_NEAR_M 와 같은 거리)
// 비용 (작을수록 추천):
//   폭염 = 거리 × (1 + 1.5 × (1 − 그늘 비율)) × (1 − 0.15 × 쉼터 근처 비율)
//   호우 = 거리 × (1 + 7 × 침수 이력 비율)          ← 팀 BE 는 침수 간선 ×8 → 평균하면 같은 식
// 한계: 건물 그림자·공원은 넣지 않았고(가로수만), 지하차도·지하보도 정보가 없어 호우 시 지하 통과는 못 거른다.
import { sql } from '@/app/lib/db';
import type { LatLng } from '@/app/lib/route/geo';

const SHADE_M = 12;
const SHELTER_NEAR_M = 50;
const FLOOD_NEAR_M = 10;
const SHELTER_LIST_M = 150; // 화면에 "경로 근처 쉼터"로 보여줄 거리

export type RouteClimate = {
  shadeRatio: number; // 0~1
  shelterRatio: number; // 쉼터 50m 안 지점 비율
  floodRatio: number; // 침수 이력 지점 비율
  floodMeters: number;
  heatCost: number;
  rainCost: number;
  shelters: { name: string; lat: number; lng: number; distance: number }[]; // 경로 150m 안, 가까운 순 최대 5곳
  marks: number[]; // 경로 지점마다 비트: 1 = 그늘, 2 = 침수 이력 (segments 와 같은 순서)
};

export async function climateAlong(samples: LatLng[][], steps: number[], coords: LatLng[][], distances: number[]): Promise<RouteClimate[]> {
  const points = samples.flatMap((pts, r) => pts.map((p, i) => [r, i, p.lat, p.lng]));
  const rows = await sql<{ r: number; i: number; shade: boolean; shelter: boolean; flood: boolean }[]>`
    WITH p AS (
      SELECT (e->>0)::int AS r, (e->>1)::int AS i,
             ST_SetSRID(ST_MakePoint((e->>3)::float8, (e->>2)::float8), 4326) AS g
      FROM jsonb_array_elements((${JSON.stringify(points)}::text)::jsonb) AS e
    )
    SELECT p.r, p.i,
      EXISTS (SELECT 1 FROM street_tree t WHERE t.geom && ST_Expand(p.g, 0.0002)
              AND ST_DWithin(t.geom::geography, p.g::geography, ${SHADE_M})) AS shade,
      EXISTS (SELECT 1 FROM cooling_shelter s WHERE s.geom && ST_Expand(p.g, 0.0007)
              AND ST_DWithin(s.geom::geography, p.g::geography, ${SHELTER_NEAR_M})) AS shelter,
      EXISTS (SELECT 1 FROM flood_trace f WHERE f.geom && ST_Expand(p.g, 0.0002)
              AND ST_DWithin(f.geom::geography, p.g::geography, ${FLOOD_NEAR_M})) AS flood
    FROM p ORDER BY p.r, p.i`;

  const shelterLists = await Promise.all(
    coords.map((c) => {
      const line = JSON.stringify({ type: 'LineString', coordinates: c.map((p) => [p.lng, p.lat]) });
      return sql<{ name: string; lat: number; lng: number; d: number }[]>`
        WITH l AS (SELECT ST_SetSRID(ST_GeomFromGeoJSON(${line}::text), 4326) AS g)
        SELECT s.name, ST_Y(s.geom) AS lat, ST_X(s.geom) AS lng, ST_Distance(s.geom::geography, l.g::geography) AS d
        FROM cooling_shelter s, l
        WHERE s.geom && ST_Expand(l.g, 0.002) AND ST_DWithin(s.geom::geography, l.g::geography, ${SHELTER_LIST_M})
        ORDER BY d LIMIT 5`;
    }),
  );

  return samples.map((pts, r) => {
    const mine = rows.filter((x) => x.r === r);
    const n = Math.max(1, mine.length);
    const shadeRatio = mine.filter((x) => x.shade).length / n;
    const shelterRatio = mine.filter((x) => x.shelter).length / n;
    const floodCount = mine.filter((x) => x.flood).length;
    const floodRatio = floodCount / n;
    const d = distances[r];
    const round = (v: number, k = 100) => Math.round(v * k) / k;
    return {
      shadeRatio: round(shadeRatio),
      shelterRatio: round(shelterRatio),
      floodRatio: round(floodRatio),
      floodMeters: Math.round(floodCount * steps[r]),
      heatCost: Math.round(d * (1 + 1.5 * (1 - shadeRatio)) * (1 - 0.15 * shelterRatio)),
      rainCost: Math.round(d * (1 + 7 * floodRatio)),
      shelters: shelterLists[r].map((s) => ({ name: s.name, lat: Number(s.lat), lng: Number(s.lng), distance: Math.round(Number(s.d)) })),
      marks: mine.map((x) => (x.shade ? 1 : 0) | (x.flood ? 2 : 0)),
    };
  });
}
