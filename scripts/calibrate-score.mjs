// 안전점수 가중치 보정용: 서울 안 무작위 지점의 인프라 분포와 점수 분포를 본다.
// 사용: node --env-file=.env.local scripts/calibrate-score.mjs
// - 서울 범위에서 무작위 지점 4000개를 뽑고, 반경 300m 안에 CCTV·보안등이 하나도 없는 곳(산·강)은 뺀다
// - 지점마다 반경 안 개수와 가장 가까운 거리를 구한다 (app/lib/safety.ts 와 같은 반경, CCTV 는 보행 안전 목적만 = cctv_safety)
// - 지점이 속한 자치구의 범죄 감점도 같이 저장한다
import postgres from 'postgres';
import { writeFileSync } from 'node:fs';

const sql = postgres(process.env.POSTGRES_URL, { ssl: 'require', max: 1 });
const N = 4000;
const R = { cctv: 150, light: 100, bell: 100, police: 400 };

const rows = await sql`
  WITH pts AS (
    SELECT ST_SetSRID(ST_MakePoint(126.80 + random() * 0.37, 37.43 + random() * 0.27), 4326) AS g
    FROM generate_series(1, ${N})
  ),
  urban AS (
    SELECT g FROM pts p
    WHERE EXISTS (SELECT 1 FROM cctv c WHERE ST_DWithin(c.geom::geography, p.g::geography, 300))
       OR EXISTS (SELECT 1 FROM security_light l WHERE ST_DWithin(l.geom::geography, p.g::geography, 300))
  )
  SELECT
    ST_Y(u.g) AS lat, ST_X(u.g) AS lng,
    c.n AS cctv_n, c.d AS cctv_d, cr.penalty AS crime, l.n AS light_n, l.d AS light_d,
    b.n AS bell_n, b.d AS bell_d, p.n AS police_n, p.d AS police_d
  FROM urban u
  CROSS JOIN LATERAL (SELECT COUNT(*)::int n, MIN(ST_Distance(geom::geography, u.g::geography)) d
                      FROM cctv_safety WHERE ST_DWithin(geom::geography, u.g::geography, ${R.cctv})) c
  CROSS JOIN LATERAL (SELECT COUNT(*)::int n, MIN(ST_Distance(geom::geography, u.g::geography)) d
                      FROM security_light WHERE ST_DWithin(geom::geography, u.g::geography, ${R.light})) l
  CROSS JOIN LATERAL (SELECT COUNT(*)::int n, MIN(ST_Distance(geom::geography, u.g::geography)) d
                      FROM safety_bell WHERE ST_DWithin(geom::geography, u.g::geography, ${R.bell})) b
  CROSS JOIN LATERAL (SELECT COUNT(*)::int n, MIN(ST_Distance(geom::geography, u.g::geography)) d
                      FROM police_station WHERE ST_DWithin(geom::geography, u.g::geography, ${R.police})) p
  LEFT JOIN LATERAL (SELECT dc.penalty FROM (SELECT district FROM security_light WHERE district IS NOT NULL
                     ORDER BY geom <-> u.g LIMIT 1) s JOIN district_crime dc USING (district)) cr ON true`;
await sql.end();

const pct = (arr, q) => {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};
const show = (name, arr) =>
  console.log(`${name.padEnd(14)} p10 ${pct(arr, 0.1)}  p25 ${pct(arr, 0.25)}  p50 ${pct(arr, 0.5)}  p75 ${pct(arr, 0.75)}  p90 ${pct(arr, 0.9)}  p97 ${pct(arr, 0.97)}`);

console.log(`도시 지점 ${rows.length}개 (무작위 ${N}개 중)`);
show('CCTV 개수', rows.map((r) => r.cctv_n));
show('보안등 개수', rows.map((r) => r.light_n));
show('비상벨 개수', rows.map((r) => r.bell_n));
show('파출소 개수', rows.map((r) => r.police_n));
const has = (k) => `${Math.round((100 * rows.filter((r) => r[k] > 0).length) / rows.length)}%`;
console.log(`반경 안에 하나라도 있는 비율: CCTV ${has('cctv_n')}, 보안등 ${has('light_n')}, 비상벨 ${has('bell_n')}, 파출소 ${has('police_n')}`);

writeFileSync('data/clean/calibration-points.json', JSON.stringify(rows.map((r) => ({
  cctv: { count: r.cctv_n, nearestDistance: r.cctv_d === null ? null : Number(r.cctv_d) },
  securityLight: { count: r.light_n, nearestDistance: r.light_d === null ? null : Number(r.light_d) },
  safetyBell: { count: r.bell_n, nearestDistance: r.bell_d === null ? null : Number(r.bell_d) },
  police: { count: r.police_n, nearestDistance: r.police_d === null ? null : Number(r.police_d) },
  crimePenalty: r.crime === null ? 0 : Number(r.crime),
}))));
console.log('저장: data/clean/calibration-points.json');
