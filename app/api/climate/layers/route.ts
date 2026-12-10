// GET /api/climate/layers?swLat=&swLng=&neLat=&neLng=&layers=shelter,flood[&grid=0.004]
// 지도 화면 안의 무더위쉼터(점)·침수흔적(면).
//   - grid 를 주면 쉼터를 격자로 묶어 [위도, 경도, 개수] 로 (지도를 축소했을 때 숫자 묶음)
//   - 침수흔적은 한 변 3km 이하 화면에서만, 화면 크기에 맞춰 단순화해서 [[위도,경도]...] 고리 목록으로
import { sql } from '@/app/lib/db';

const MAX_SIDE_M = 3000;
const MAX_GRID_SIDE_M = 20000;
const SHELTER_LIMIT = 500;
const FLOOD_LIMIT = 800;

export async function GET(request: Request) {
  const p = new URL(request.url).searchParams;
  const [swLat, swLng, neLat, neLng] = ['swLat', 'swLng', 'neLat', 'neLng'].map((k) => Number(p.get(k)));
  if (![swLat, swLng, neLat, neLng].every(Number.isFinite) || swLat >= neLat || swLng >= neLng) {
    return Response.json({ error: 'swLat < neLat, swLng < neLng 인 bounds 가 필요합니다' }, { status: 400 });
  }
  const layers = new Set((p.get('layers') ?? 'shelter,flood').split(','));
  const grid = Number(p.get('grid')) || 0;
  const heightM = (neLat - swLat) * 111_320;
  const widthM = (neLng - swLng) * 111_320 * Math.cos((((swLat + neLat) / 2) * Math.PI) / 180);
  const side = Math.max(heightM, widthM);
  if (side > (grid ? MAX_GRID_SIDE_M : MAX_SIDE_M)) {
    return Response.json({ error: '범위가 너무 넓습니다. 지도를 확대해 주세요.' }, { status: 400 });
  }
  const env = sql`ST_MakeEnvelope(${swLng}, ${swLat}, ${neLng}, ${neLat}, 4326)`;
  const out: Record<string, unknown> = {};

  if (layers.has('shelter')) {
    if (grid) {
      const rows = await sql<{ lat: number; lng: number; n: number }[]>`
        SELECT AVG(ST_Y(geom)) AS lat, AVG(ST_X(geom)) AS lng, COUNT(*)::int AS n
        FROM cooling_shelter WHERE geom && ${env}
        GROUP BY ST_SnapToGrid(geom, ${grid})`;
      out.shelter = rows.map((r) => [Number(r.lat), Number(r.lng), r.n]);
    } else {
      const rows = await sql<{ lat: number; lng: number; name: string; type: string; open: string | null; close: string | null }[]>`
        SELECT ST_Y(geom) AS lat, ST_X(geom) AS lng, name, facility_type AS type, open_time AS open, close_time AS close
        FROM cooling_shelter WHERE geom && ${env} LIMIT ${SHELTER_LIMIT}`;
      out.shelter = rows.map((r) => ({ lat: Number(r.lat), lng: Number(r.lng), name: r.name, type: r.type, hours: r.open && r.close ? `${r.open}~${r.close}` : null }));
    }
  }

  if (layers.has('flood') && side <= MAX_SIDE_M) {
    // 화면 폭의 1/800 정도로 단순화 (작은 필지 모양은 유지)
    const tol = Math.max(0.000005, (neLng - swLng) / 800);
    const rows = await sql<{ year: number; gj: string }[]>`
      SELECT year, ST_AsGeoJSON(ST_SimplifyPreserveTopology(geom, ${tol}), 6) AS gj
      FROM flood_trace WHERE geom && ${env}
      ORDER BY year DESC LIMIT ${FLOOD_LIMIT}`;
    out.flood = rows.map((r) => {
      // 단순화하면 Polygon 으로 바뀌기도 해서 둘 다 받는다. 바깥 고리만 [위도, 경도] 로 (구멍은 화면에서 생략)
      const g = JSON.parse(r.gj) as { type: string; coordinates: number[][][] | number[][][][] };
      const polys = (g.type === 'Polygon' ? [g.coordinates] : g.coordinates) as number[][][][];
      return { year: r.year, rings: polys.map((poly) => poly[0].map(([x, y]) => [y, x])) };
    });
  }
  return Response.json(out);
}
