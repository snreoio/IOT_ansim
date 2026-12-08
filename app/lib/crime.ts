// 자치구별 범죄 감점 (경찰청_범죄 발생 지역별 통계, scripts/load-district-crime.mjs 로 적재)
//   - 좌표의 구 = 가장 가까운 보안등(서울 16만 곳) 주소의 구
//   - 감점 = 5 × (그 구의 강력+폭력범죄 건수 - 서울 최소) / (서울 최대 - 최소)  → 0~5
import { sql } from '@/app/lib/db';

export type DistrictCrime = {
  district: string;
  year: number;
  violent: number;
  assault: number;
  penalty: number;
};

export async function getDistrictCrime(lat: number, lng: number): Promise<DistrictCrime | null> {
  const point = sql`ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)`;
  const [row] = await sql<DistrictCrime[]>`
    SELECT dc.district, dc.year, dc.violent, dc.assault, dc.penalty
    FROM (SELECT district FROM security_light WHERE district IS NOT NULL ORDER BY geom <-> ${point} LIMIT 1) s
    JOIN district_crime dc USING (district)`;
  return row ? { ...row, penalty: Number(row.penalty) } : null;
}
