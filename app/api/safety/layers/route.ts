// GET /api/safety/layers?swLat=&swLng=&neLat=&neLng=
// 지도 화면(bounds) 안의 CCTV·보안등·비상벨·파출소 좌표 (지도에 점으로 그릴 때 사용).
// - 레이어당 최대 500건 (넘으면 잘림 → 화면에서 확대를 유도)
// - bounds 한 변이 3km 를 넘으면 400 (너무 넓은 범위는 점이 너무 많음)
import { sql } from '@/app/lib/db';

const LIMIT = 500;
const MAX_SIDE_M = 3000;

const LAYERS = {
  cctv: 'cctv',
  securityLight: 'security_light',
  safetyBell: 'safety_bell',
  police: 'police_station',
} as const;

export async function GET(request: Request) {
  const p = new URL(request.url).searchParams;
  const [swLat, swLng, neLat, neLng] = ['swLat', 'swLng', 'neLat', 'neLng'].map((k) => Number(p.get(k)));
  if (![swLat, swLng, neLat, neLng].every(Number.isFinite) || swLat >= neLat || swLng >= neLng) {
    return Response.json({ error: 'swLat < neLat, swLng < neLng 인 bounds 가 필요합니다' }, { status: 400 });
  }
  // 위도 1도 ≈ 111,320m, 경도는 위도에 따라 cos 보정
  const heightM = (neLat - swLat) * 111_320;
  const widthM = (neLng - swLng) * 111_320 * Math.cos((((swLat + neLat) / 2) * Math.PI) / 180);
  if (heightM > MAX_SIDE_M || widthM > MAX_SIDE_M) {
    return Response.json({ error: '범위가 너무 넓습니다. 지도를 확대해 주세요.' }, { status: 400 });
  }

  const envelope = sql`ST_MakeEnvelope(${swLng}, ${swLat}, ${neLng}, ${neLat}, 4326)`;
  const entries = await Promise.all(
    Object.entries(LAYERS).map(async ([key, table]) => {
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
