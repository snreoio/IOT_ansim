// 범죄주의구간(생활안전지도, 경찰청 5대 범죄 밀도) 격자 조회.
//   scripts/load-crime-grid.mjs 가 서울을 약 11m 칸으로 나눠 칸마다 등급(0~10)을 crime_grid 에 넣어 둔다.
//   지점의 등급 = 반경 NEAR_M 안 칸들 중 가장 높은 등급 (경로 선과 지도 도로 그림이 몇 m 어긋나도 잡히도록)
import { sql } from '@/app/lib/db';
import type { LatLng } from '@/app/lib/route/geo';

// scripts/load-crime-grid.mjs 와 같은 값이어야 한다
export const GRID = { lat0: 37.42, lng0: 126.76, dLat: 0.0001, dLng: 0.000125, ny: 2900, nx: 3440 };
const NEAR_M = 50;
// 등급당 감점 (9등급이면 -7.2). 서울 시가지 무작위 지점 65%는 0등급, 평균 1.3등급
export const HOTSPOT_PENALTY_PER_GRADE = 0.8;
const M_PER_DEG_LAT = 111_320;

const cellY = (lat: number) => Math.floor((lat - GRID.lat0) / GRID.dLat);
const cellX = (lng: number) => Math.floor((lng - GRID.lng0) / GRID.dLng);

// 여러 지점의 등급을 한 번의 쿼리로 (지점들을 감싸는 범위의 격자 줄만 읽음)
export async function crimeGrades(points: LatLng[]): Promise<number[]> {
  if (points.length === 0) return [];
  const ry = Math.ceil(NEAR_M / (GRID.dLat * M_PER_DEG_LAT));
  const rx = Math.ceil(NEAR_M / (GRID.dLng * M_PER_DEG_LAT * Math.cos((points[0].lat * Math.PI) / 180)));
  const ys = points.map((p) => cellY(p.lat));
  const xs = points.map((p) => cellX(p.lng));
  const y0 = Math.max(0, Math.min(...ys) - ry);
  const y1 = Math.min(GRID.ny - 1, Math.max(...ys) + ry);
  const x0 = Math.max(0, Math.min(...xs) - rx);
  const x1 = Math.min(GRID.nx - 1, Math.max(...xs) + rx);
  if (y0 > y1 || x0 > x1) return points.map(() => 0); // 서울 격자 밖

  const rows = await sql<{ iy: number; g: Buffer }[]>`
    SELECT iy, substring(grades FROM ${x0 + 1} FOR ${x1 - x0 + 1}) AS g
    FROM crime_grid WHERE iy BETWEEN ${y0} AND ${y1}`;
  const byY = new Map(rows.map((r) => [r.iy, r.g]));

  return points.map((_, k) => {
    let best = 0;
    for (let y = ys[k] - ry; y <= ys[k] + ry; y++) {
      const row = byY.get(y);
      if (!row) continue;
      for (let x = xs[k] - rx; x <= xs[k] + rx; x++) {
        // 원 안의 칸만
        const dy = (y - ys[k]) / ry;
        const dx = (x - xs[k]) / rx;
        if (dx * dx + dy * dy > 1) continue;
        const g = row[x - x0] ?? 0;
        if (g > best) best = g;
      }
    }
    return best;
  });
}
