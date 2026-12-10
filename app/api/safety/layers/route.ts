// GET /api/safety/layers?swLat=&swLng=&neLat=&neLng=[&grid=0.004]
// 지도 화면(bounds) 안의 CCTV·보안등·비상벨·파출소 좌표 (지도에 점으로 그릴 때 사용).
// - 레이어당 최대 500건 (넘으면 잘림 → 화면에서 확대를 유도)
// - bounds 한 변이 3km 를 넘으면 400 (너무 넓은 범위는 점이 너무 많음)
// - grid(도 단위)를 주면 격자로 묶어 레이어마다 [위도, 경도, 개수] 로 돌려준다 (지도를 축소했을 때 숫자 묶음, 한 변 20km 까지)
import { sql } from '@/app/lib/db';
import { TABLE as LAYERS } from '@/app/lib/safety';

const LIMIT = 500;
const MAX_SIDE_M = 3000;
const MAX_GRID_SIDE_M = 20000;

export async function GET(request: Request) {
  const p = new URL(request.url).searchParams;
  const [swLat, swLng, neLat, neLng] = ['swLat', 'swLng', 'neLat', 'neLng'].map((k) => Number(p.get(k)));
  if (![swLat, swLng, neLat, neLng].every(Number.isFinite) || swLat >= neLat || swLng >= neLng) {
    return Response.json({ error: 'swLat < neLat, swLng < neLng 인 bounds 가 필요합니다' }, { status: 400 });
  }
  const grid = Number(p.get('grid')) || 0;
  if (grid && (grid < 0.0005 || grid > 0.05)) {
    return Response.json({ error: 'grid 는 0.0005~0.05 사이여야 합니다' }, { status: 400 });
  }
  // 위도 1도 ≈ 111,320m, 경도는 위도에 따라 cos 보정
  const heightM = (neLat - swLat) * 111_320;
  const widthM = (neLng - swLng) * 111_320 * Math.cos((((swLat + neLat) / 2) * Math.PI) / 180);
  const maxSide = grid ? MAX_GRID_SIDE_M : MAX_SIDE_M;
  if (heightM > maxSide || widthM > maxSide) {
    return Response.json({ error: '범위가 너무 넓습니다. 지도를 확대해 주세요.' }, { status: 400 });
  }

  const envelope = sql`ST_MakeEnvelope(${swLng}, ${swLat}, ${neLng}, ${neLat}, 4326)`;
  const entries = await Promise.all(
    Object.entries(LAYERS).map(async ([key, table]) => {
      if (grid) {
        const rows = await sql<{ lat: number; lng: number; n: number }[]>`
          SELECT AVG(ST_Y(geom)) AS lat, AVG(ST_X(geom)) AS lng, COUNT(*)::int AS n
          FROM ${sql(table)}
          WHERE geom && ${envelope}
          GROUP BY ST_SnapToGrid(geom, ${grid})`;
        return [key, rows.map((r) => [Number(r.lat), Number(r.lng), r.n])] as const;
      }
      const rows = await sql<{ lat: number; lng: number }[]>`
        SELECT ST_Y(geom) AS lat, ST_X(geom) AS lng
        FROM ${sql(table)}
        WHERE geom && ${envelope}
        LIMIT ${LIMIT}`;
      return [key, rows.map((r) => [Number(r.lat), Number(r.lng)])] as const;
    }),
  );
  return Response.json(Object.fromEntries(entries));
}
