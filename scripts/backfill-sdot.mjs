// S-DoT API 가 보관하는 과거 기록(약 2주)을 모두 받아 sdot_reading 의 빈 시간대를 채운다 (이미 있는 값은 건너뜀).
// 평소에는 /api/collect 가 마지막 기록부터 거슬러 받으므로 한 번만 돌리면 된다.
// 사용: npm run db:sdot-backfill
import postgres from 'postgres';

const sql = postgres(process.env.POSTGRES_URL, { ssl: 'require', max: 4 });
const PAGE = 1000;
const CONCURRENCY = 4;

const toTimestamp = (t) => {
  const m = t?.match(/^(\d{4}-\d{2}-\d{2})[_ T](\d{2})[:-](\d{2})[:-](\d{2})/);
  return m ? `${m[1]} ${m[2]}:${m[3]}:${m[4]}` : null;
};
const num = (v) => (v === undefined || v === null || String(v).trim() === '' ? null : Number(v));

async function fetchPage(key, service, page) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(`http://openapi.seoul.go.kr:8088/${key}/json/${service}/${page * PAGE + 1}/${(page + 1) * PAGE}/`);
      const b = await r.json();
      return b[service]?.row ?? [];
    } catch {
      await new Promise((res) => setTimeout(res, 1000 * (attempt + 1)));
    }
  }
  return [];
}

async function backfill(service, key, toRow) {
  const first = await (await fetch(`http://openapi.seoul.go.kr:8088/${key}/json/${service}/1/1/`)).json();
  const total = first[service]?.list_total_count ?? 0;
  const pages = Math.ceil(total / PAGE);
  let inserted = 0;
  for (let p = 0; p < pages; p += CONCURRENCY) {
    const batch = await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, pages - p) }, (_, k) => fetchPage(key, service, p + k)),
    );
    const rows = batch.flat().map(toRow).filter((r) => r.sensed_at);
    const unique = [...new Map(rows.map((r) => [`${r.serial}|${r.sensed_at}`, r])).values()];
    for (let i = 0; i < unique.length; i += 1000) {
      const res = await sql`
        INSERT INTO sdot_reading ${sql(unique.slice(i, i + 1000), 'serial', 'sensed_at', 'avg_noise', 'avg_illu', 'visitor_count')}
        ON CONFLICT (serial, sensed_at) DO NOTHING`;
      inserted += res.count;
    }
    if ((p / CONCURRENCY) % 10 === 0) console.log(`${service}: ${Math.min(p + CONCURRENCY, pages)}/${pages} 페이지, 새로 넣음 ${inserted.toLocaleString()}`);
  }
  console.log(`${service} 끝: ${total.toLocaleString()}행 중 새로 넣음 ${inserted.toLocaleString()}`);
}

await backfill('sDoTPeople', process.env.SEOUL_OPENAPI_KEY, (r) => ({
  serial: r.SERIAL, sensed_at: toTimestamp(r.SENSING_TIME), avg_noise: null, avg_illu: null, visitor_count: num(r.VISITOR_COUNT),
}));
await backfill('sDoTEnv', process.env.SEOUL_SDOT_ENV_KEY, (r) => ({
  serial: r.SERIAL, sensed_at: toTimestamp(r.SENSING_TIME), avg_noise: num(r.AVG_NOISE), avg_illu: num(r.AVG_INTE_ILLU), visitor_count: null,
}));

// 시간대별로 빈 곳이 남았는지 (최근 14일)
const hours = await sql`
  SELECT EXTRACT(HOUR FROM sensed_at)::int AS h, COUNT(DISTINCT sensed_at::date)::int AS days
  FROM sdot_reading WHERE sensed_at > (now() AT TIME ZONE 'Asia/Seoul') - interval '14 days'
  GROUP BY 1 ORDER BY 1`;
console.log('최근 14일 시간대별 기록이 있는 날 수:', hours.map((x) => `${x.h}시 ${x.days}일`).join(' · '));
await sql.end();
