// 경로 안전점수.
//   - 경로를 일정 간격(기본 40m)으로 나눈 지점마다 지점 점수와 같은 고정 안전점수 공식을 적용하고 평균을 낸다
//     (지점마다 그 자치구의 범죄 감점 0~5 와 50m 안 범죄주의구간 등급×0.8 도 함께 뺀다)
//   - 가장 낮은 지점은 "취약 지점"으로 따로 알려준다
//   - 보안등(40m)·CCTV(50m) 둘 다 없는 지점의 길이를 "감시 공백 구간"으로 세고, 그 비율만큼 최대 10점 감점
//   - 실시간 감점: 야간·날씨는 경로 가운데 기준 한 번, 인적·조용함은 경로를 따라 200m 마다 가장 가까운
//     S-DoT 센서로 구해 평균 (센서가 닿지 않는 구간은 0)
import { sql } from '@/app/lib/db';
import { RADIUS_M, type SafetySummary } from '@/app/lib/safety';
import { calculateStaticScore } from '@/app/lib/score';
import { realtimeAlong, type Realtime } from '@/app/lib/realtime';
import { polylineLength, samplePolyline, type LatLng } from '@/app/lib/route/geo';
import { crimeGrades, HOTSPOT_PENALTY_PER_GRADE } from '@/app/lib/crime-grid';

const HOTSPOT_HIGH_GRADE = 5; // 이 등급 이상을 "범죄주의구간 통과"로 센다

const MAX_SAMPLES = 80; // 경로가 길면 간격을 넓혀서 지점 수를 제한
const MIN_STEP_M = 40;
const GAP_LIGHT_M = 40;
const GAP_CCTV_M = 50;
const ALONG_M = 50; // "경로 옆" 시설을 셀 때 경로에서의 거리
const GAP_PENALTY_MAX = 10; // 경로 전체가 감시 공백이면 -10
const REALTIME_STEP_M = 200; // 인적·조용함 센서를 찾는 간격

export type RouteScore = {
  staticScore: number; // 지점 점수 평균 (자치구 범죄 감점 포함)
  crimePenalty: number; // 지점별 자치구 범죄 감점 평균 (staticScore 에 이미 반영됨, 화면 표시용)
  districts: string[]; // 지나는 구
  // 범죄주의구간: 감점 평균(staticScore 에 이미 반영됨), 경로 위 최고 등급, 5등급 이상 구간 길이
  hotspot: { penalty: number; maxGrade: number; highMeters: number };
  gapPenalty: number; // 감시 공백 비율 × 10
  score: number; // 최종 = 평균 - 공백 감점 - 실시간 감점
  realtime: Realtime;
  gapMeters: number;
  weakest: LatLng & { score: number };
  along: { cctv: number; securityLight: number; safetyBell: number };
};

type Row = {
  r: number;
  i: number;
  cctv_cnt: string; cctv_near: number | null;
  light_cnt: string; light_near: number | null;
  bell_cnt: string; bell_near: number | null;
  police_cnt: string; police_near: number | null;
  district: string | null; crime_penalty: number | null;
};

const num = (v: number | null) => (v === null ? null : Number(v));

// 경로 여러 개의 샘플 지점을 쿼리 한 번에 계산
async function sampleSummaries(samples: LatLng[][]) {
  const points = samples.flatMap((pts, r) => pts.map((p, i) => [r, i, p.lat, p.lng]));
  const rows = await sql<Row[]>`
    WITH p AS (
      SELECT (e->>0)::int AS r, (e->>1)::int AS i,
             ST_SetSRID(ST_MakePoint((e->>3)::float8, (e->>2)::float8), 4326)::geography AS g
      FROM jsonb_array_elements((${JSON.stringify(points)}::text)::jsonb) AS e
    )
    SELECT p.r, p.i,
           c.cnt AS cctv_cnt, c.near AS cctv_near,
           l.cnt AS light_cnt, l.near AS light_near,
           b.cnt AS bell_cnt, b.near AS bell_near,
           po.cnt AS police_cnt, po.near AS police_near,
           cr.district, cr.penalty AS crime_penalty
    FROM p
    CROSS JOIN LATERAL (SELECT COUNT(*) AS cnt, MIN(ST_Distance(geom::geography, p.g)) AS near
                        FROM cctv_safety WHERE ST_DWithin(geom::geography, p.g, ${RADIUS_M.cctv})) c
    CROSS JOIN LATERAL (SELECT COUNT(*) AS cnt, MIN(ST_Distance(geom::geography, p.g)) AS near
                        FROM security_light WHERE ST_DWithin(geom::geography, p.g, ${RADIUS_M.securityLight})) l
    CROSS JOIN LATERAL (SELECT COUNT(*) AS cnt, MIN(ST_Distance(geom::geography, p.g)) AS near
                        FROM safety_bell WHERE ST_DWithin(geom::geography, p.g, ${RADIUS_M.safetyBell})) b
    CROSS JOIN LATERAL (SELECT COUNT(*) AS cnt, MIN(ST_Distance(geom::geography, p.g)) AS near
                        FROM police_station WHERE ST_DWithin(geom::geography, p.g, ${RADIUS_M.police})) po
    LEFT JOIN LATERAL (SELECT dc.district, dc.penalty
                       FROM (SELECT district FROM security_light WHERE district IS NOT NULL
                             ORDER BY geom <-> p.g::geometry LIMIT 1) s
                       JOIN district_crime dc USING (district)) cr ON true
    ORDER BY p.r, p.i`;
  const byRoute: SafetySummary[][] = samples.map(() => []);
  const crime: { district: string | null; penalty: number }[][] = samples.map(() => []);
  for (const row of rows) {
    crime[row.r][row.i] = { district: row.district, penalty: row.crime_penalty === null ? 0 : Number(row.crime_penalty) };
    byRoute[row.r][row.i] = {
      cctv: { count: Number(row.cctv_cnt), nearestDistance: num(row.cctv_near) },
      securityLight: { count: Number(row.light_cnt), nearestDistance: num(row.light_near) },
      safetyBell: { count: Number(row.bell_cnt), nearestDistance: num(row.bell_near) },
      police: { count: Number(row.police_cnt), nearestDistance: num(row.police_near) },
    };
  }
  return { byRoute, crime };
}

// 경로에서 ALONG_M 안에 있는 시설 수 (경로 하나당)
async function alongCounts(coords: LatLng[]) {
  const line = JSON.stringify({ type: 'LineString', coordinates: coords.map((p) => [p.lng, p.lat]) });
  const [row] = await sql<{ cctv: string; light: string; bell: string }[]>`
    WITH l AS (SELECT ST_SetSRID(ST_GeomFromGeoJSON(${line}::text), 4326)::geography AS g)
    SELECT (SELECT COUNT(*) FROM cctv_safety c, l WHERE ST_DWithin(c.geom::geography, l.g, ${ALONG_M})) AS cctv,
           (SELECT COUNT(*) FROM security_light s, l WHERE ST_DWithin(s.geom::geography, l.g, ${ALONG_M})) AS light,
           (SELECT COUNT(*) FROM safety_bell b, l WHERE ST_DWithin(b.geom::geography, l.g, ${ALONG_M})) AS bell`;
  return { cctv: Number(row.cctv), securityLight: Number(row.light), safetyBell: Number(row.bell) };
}

export async function scoreRoutes(routes: LatLng[][], at: Date): Promise<RouteScore[]> {
  const steps = routes.map((c) => Math.max(MIN_STEP_M, polylineLength(c) / MAX_SAMPLES));
  const samples = routes.map((c, k) => samplePolyline(c, steps[k]));
  const [{ byRoute: summaries, crime }, hotspots, along, realtimes] = await Promise.all([
    sampleSummaries(samples),
    Promise.all(samples.map(crimeGrades)),
    Promise.all(routes.map(alongCounts)),
    // 인적·조용함은 경로를 따라 200m 마다 가장 가까운 센서로 (경로마다 다른 센서를 지나면 감점이 달라짐)
    Promise.all(routes.map((c) => realtimeAlong(samplePolyline(c, REALTIME_STEP_M), at))),
  ]);

  return routes.map((_, k) => {
    const pts = samples[k];
    const grades = hotspots[k];
    const scores = summaries[k].map(
      (s, i) => calculateStaticScore(s, crime[k][i].penalty + grades[i] * HOTSPOT_PENALTY_PER_GRADE).score,
    );
    const crimePenalty = crime[k].reduce((a, c) => a + c.penalty, 0) / crime[k].length;
    const hotspotPenalty = (grades.reduce((a, g) => a + g, 0) / grades.length) * HOTSPOT_PENALTY_PER_GRADE;
    const districts = [...new Set(crime[k].map((c) => c.district).filter((d): d is string => !!d))];
    const staticScore = scores.reduce((a, b) => a + b, 0) / scores.length;
    let w = 0;
    scores.forEach((s, i) => { if (s < scores[w]) w = i; });
    const gapCount = summaries[k].filter((s) =>
      (s.securityLight.nearestDistance === null || s.securityLight.nearestDistance > GAP_LIGHT_M) &&
      (s.cctv.nearestDistance === null || s.cctv.nearestDistance > GAP_CCTV_M),
    ).length;
    const realtime = realtimes[k];
    const gapPenalty = GAP_PENALTY_MAX * (gapCount / scores.length);
    return {
      staticScore: Math.round(staticScore * 10) / 10,
      crimePenalty: Math.round(crimePenalty * 10) / 10,
      districts,
      hotspot: {
        penalty: Math.round(hotspotPenalty * 10) / 10,
        maxGrade: Math.max(...grades),
        highMeters: Math.round(grades.filter((g) => g >= HOTSPOT_HIGH_GRADE).length * steps[k]),
      },
      gapPenalty: Math.round(gapPenalty * 10) / 10,
      score: Math.round(Math.max(0, Math.min(100, staticScore - gapPenalty - realtime.totalPenalty))),
      realtime,
      gapMeters: Math.round(gapCount * steps[k]),
      weakest: { ...pts[w], score: scores[w] },
      along: along[k],
    };
  });
}
