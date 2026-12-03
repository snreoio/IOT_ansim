// 서울 S-DoT 과거 측정값을 한 번에 받아 sdot_reading 에 넣는다 (API 는 최근 한 달까지 제공, 최신순).
// 수집기(/api/collect)를 켜기 전 기간을 채워서 "평소 같은 시간대" 비교와 시간대별 그래프에 쓴다.
// 사용: node --env-file=.env --env-file=.env.local scripts/backfill-sdot.mjs [유동인구 일수=7] [환경 일수=3]
import postgres from 'postgres';

const PEOPLE_DAYS = Number(process.argv[2] ?? 7);
const ENV_DAYS = Number(process.argv[3] ?? 3);
const sql = postgres(process.env.POSTGRES_URL, { ssl: 'require', max: 1, onnotice: () => {} });
const num = (v) => (v === undefined || String(v).trim() === '' ? null : Number(v));
// "2026-12-03_11:48:00" → "2026-12-03 11:48:00". 가끔 "2026-12-02_23-08-03" 처럼 시각이 하이픈으로 오는 행도 있음
const toTimestamp = (t) => {
  const m = String(t).match(/^(\d{4}-\d{2}-\d{2})[_ T](\d{2})[:-](\d{2})[:-](\d{2})/);
  return m ? `${m[1]} ${m[2]}:${m[3]}:${m[4]}` : null;
};

async function page(key, service, from) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(`http://openapi.seoul.go.kr:8088/${key}/json/${service}/${from}/${from + 999}/`);
      const body = await res.json();
      if (!body[service]) throw new Error(body.RESULT?.MESSAGE ?? `HTTP ${res.status}`);
      return body[service].row;
    } catch (e) {
      if (attempt === 3) throw e;
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
}

async function backfill(kind, service, key, days) {
  const cutoff = new Date(Date.now() + 9 * 3600e3 - days * 86400e3).toISOString().slice(0, 16).replace('T', '_');
  let from = 1, calls = 0, inserted = 0, oldest = '';
  for (;;) {
    const rows = await page(key, service, from);
    calls++;
    const recs = rows
      .filter((r) => r.SENSING_TIME >= cutoff && toTimestamp(r.SENSING_TIME))
      .map((r) => ({
        serial: r.SERIAL,
        sensed_at: toTimestamp(r.SENSING_TIME),
        avg_noise: kind === 'env' ? num(r.AVG_NOISE) : null,
        avg_illu: kind === 'env' ? num(r.AVG_INTE_ILLU) : null,
        visitor_count: kind === 'people' ? num(r.VISITOR_COUNT) : null,
      }));
    const unique = [...new Map(recs.map((r) => [`${r.serial}|${r.sensed_at}`, r])).values()];
    if (unique.length) {
      const res = await sql`
        INSERT INTO sdot_reading ${sql(unique, 'serial', 'sensed_at', 'avg_noise', 'avg_illu', 'visitor_count')}
        ON CONFLICT (serial, sensed_at) DO NOTHING`;
      inserted += res.count;
      oldest = unique.reduce((m, r) => (r.sensed_at < m || !m ? r.sensed_at : m), oldest);
    }
    if (rows.length < 1000 || rows[rows.length - 1].SENSING_TIME < cutoff) break;
    from += 1000;
    if (calls % 20 === 0) console.log(`  ${service}: ${calls}번 호출, 지금까지 ${inserted.toLocaleString()}행, 가장 오래된 ${oldest}`);
  }
  console.log(`${service}: ${days}일치 → API ${calls}번 호출, 새로 넣은 행 ${inserted.toLocaleString()}, 가장 오래된 ${oldest}`);
}

try {
  await backfill('people', 'sDoTPeople', process.env.SEOUL_OPENAPI_KEY, PEOPLE_DAYS);
  await backfill('env', 'sDoTEnv', process.env.SEOUL_SDOT_ENV_KEY, ENV_DAYS);
  await sql`ANALYZE sdot_reading`;
} finally {
  await sql.end();
}
