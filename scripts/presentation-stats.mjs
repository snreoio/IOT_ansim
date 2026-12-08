// 발표 그래프용 숫자 뽑기 → ../기말발표/stats.json
// 사용: node --env-file=.env --env-file=.env.local scripts/presentation-stats.mjs [API 주소=http://localhost:3002]
//  1) 서울 S-DoT 유동인구 센서 전체의 시간대별(0~23시) 10분 평균 방문자 수 (최근 7일)
//  2) 서울 S-DoT 환경 센서 전체의 시간대별 평균 소음 dB (최근 3일)
//  3) 대표 장소 3곳의 24시간 안전점수 (/api/safety/score?at= 으로 시간마다 계산)
//  4) 데이터 규모 (테이블별 행 수)
import postgres from 'postgres';
import { writeFileSync } from 'node:fs';

const API = process.argv[2] ?? 'http://localhost:3002';
const sql = postgres(process.env.POSTGRES_URL, { ssl: 'require', max: 1 });

// 유동인구 센서 108개 중 49개는 밤 0~8시에 꺼져 있어서, 전체 평균을 내면 9시에 평균이 갑자기 뛴다.
// → 새벽 3시에도 측정한 센서(24시간 측정 센서)만으로 평균을 낸다.
const people = await sql`
  WITH allday AS (
    SELECT DISTINCT r.serial FROM sdot_reading r JOIN sdot_sensor s USING (serial)
    WHERE s.kind = 'people' AND EXTRACT(HOUR FROM r.sensed_at) = 3
  )
  SELECT EXTRACT(HOUR FROM r.sensed_at)::int AS h, ROUND(AVG(r.visitor_count)::numeric, 1)::float AS v,
         (SELECT COUNT(*) FROM allday)::int AS sensors
  FROM sdot_reading r JOIN allday USING (serial)
  WHERE r.visitor_count IS NOT NULL
    AND r.sensed_at > (now() AT TIME ZONE 'Asia/Seoul') - interval '7 days'
  GROUP BY 1 ORDER BY 1`;
const noise = await sql`
  SELECT EXTRACT(HOUR FROM r.sensed_at)::int AS h, ROUND(AVG(r.avg_noise)::numeric, 1)::float AS v
  FROM sdot_reading r JOIN sdot_sensor s USING (serial)
  WHERE s.kind = 'env' AND r.avg_noise IS NOT NULL
    AND r.sensed_at > (now() AT TIME ZONE 'Asia/Seoul') - interval '3 days'
  GROUP BY 1 ORDER BY 1`;
const [counts] = await sql`
  SELECT (SELECT COUNT(*) FROM cctv)::int AS cctv_all, (SELECT COUNT(*) FROM cctv_safety)::int AS cctv,
         (SELECT COUNT(*) FROM security_light)::int AS light,
         (SELECT COUNT(*) FROM safety_bell)::int AS bell, (SELECT COUNT(*) FROM police_station)::int AS police,
         (SELECT COUNT(*) FROM sdot_sensor)::int AS sensors, (SELECT COUNT(*) FROM sdot_reading)::int AS readings,
         to_char(MIN(sensed_at), 'MM-DD HH24:MI') AS since, to_char(MAX(sensed_at), 'MM-DD HH24:MI') AS until
  FROM sdot_reading`;
await sql.end();

const places = [
  { name: '서울시청', lat: 37.5663, lng: 126.9779 },
  { name: '강남역', lat: 37.4979, lng: 127.0276 },
  { name: '노원 주택가', lat: 37.6542, lng: 127.0568 },
];
const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const curves = [];
for (const p of places) {
  const series = [];
  for (let h = 0; h < 24; h++) {
    const at = `${today}T${String(h).padStart(2, '0')}:30:00+09:00`;
    const j = await (await fetch(`${API}/api/safety/score?lat=${p.lat}&lng=${p.lng}&at=${encodeURIComponent(at)}`)).json();
    series.push({ h, score: j.score, static: j.staticScore, night: j.realtime.night.penalty, people: j.realtime.people.penalty, quiet: j.realtime.quiet.penalty, peopleNote: j.realtime.people.note });
  }
  curves.push({ ...p, series });
  console.log(`${p.name}: ${series.map((s) => s.score).join(' ')}`);
}

const out = { generatedAt: new Date().toISOString(), counts, people, noise, curves };
writeFileSync('../기말발표/stats.json', JSON.stringify(out, null, 2));
console.log('people by hour:', people.map((r) => `${r.h}:${r.v}`).join(' '));
console.log('noise by hour :', noise.map((r) => `${r.h}:${r.v}`).join(' '));
console.log('counts:', JSON.stringify(counts));
