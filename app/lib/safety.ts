// 좌표 주변의 고정 안전 인프라 집계.
// PostGIS ST_DWithin 으로 반경 안 개수와 가장 가까운 거리를 구한다.
import { sql } from '@/app/lib/db';

export type InfraSummary = {
  count: number;
  nearestDistance: number | null; // 미터. 반경 안에 없으면 null
};

export type SafetySummary = {
  cctv: InfraSummary;
  securityLight: InfraSummary;
  safetyBell: InfraSummary;
  police: InfraSummary;
};

// 타입별 고정 반경 (m). CCTV 는 촬영 범위를 고려해 150m, 보안등·비상벨은 바로 근처인 100m, 파출소는 도보 5분 정도인 400m
export const RADIUS_M = {
  cctv: 150,
  securityLight: 100,
  safetyBell: 100,
  police: 400,
} as const;

// 테이블 이름은 이 파일 안의 상수에서만 오므로 SQL injection 위험이 없다.
// CCTV 는 보행 안전과 관계있는 목적(생활방범·어린이보호·다목적·차량방범·기타)만 거른 view 를 쓴다
export const TABLE = {
  cctv: 'cctv_safety',
  securityLight: 'security_light',
  safetyBell: 'safety_bell',
  police: 'police_station',
} as const;

async function queryInfra(
  kind: keyof typeof TABLE,
  lat: number,
  lng: number,
): Promise<InfraSummary> {
  const point = sql`ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography`;
  const [row] = await sql<{ cnt: string; nearest: number | null }[]>`
    SELECT COUNT(*) AS cnt,
           MIN(ST_Distance(geom::geography, ${point})) AS nearest
    FROM ${sql(TABLE[kind])}
    WHERE ST_DWithin(geom::geography, ${point}, ${RADIUS_M[kind]})`;
  return {
    count: Number(row.cnt),
    nearestDistance: row.nearest === null ? null : Number(row.nearest),
  };
}

export async function getSafetySummary(lat: number, lng: number): Promise<SafetySummary> {
  // 4개 쿼리를 동시에 실행 (Next.js 3 슬라이드 35 의 Promise.all 과 같은 방식)
  const [cctv, securityLight, safetyBell, police] = await Promise.all([
    queryInfra('cctv', lat, lng),
    queryInfra('securityLight', lat, lng),
    queryInfra('safetyBell', lat, lng),
    queryInfra('police', lat, lng),
  ]);
  return { cctv, securityLight, safetyBell, police };
}
