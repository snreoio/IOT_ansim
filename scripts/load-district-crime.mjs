// 경찰청_범죄 발생 지역별 통계(공공데이터포털 Open API)에서 가장 최근 연도의 서울 25개 구 강력·폭력범죄 건수를 받아
// district_crime 표에 넣는다. 감점 = 5 × (구의 강력+폭력 건수 - 최소) / (최대 - 최소)
// 사용: npm run db:crime
import postgres from 'postgres';

const NAMESPACE = '3074462/v1';
const CRIME_MAX = 5;
const key = process.env.DATA_GO_KR_SERVICE_KEY;
if (!key) throw new Error('DATA_GO_KR_SERVICE_KEY 가 없습니다 (.env)');

// API 명세 페이지에서 연도별 데이터 경로와 이름(…_20251231)을 읽음
const html = await (await fetch(`https://infuser.odcloud.kr/oas/docs?namespace=${NAMESPACE}`)).text();
const paths = [...new Set(html.match(/\/3074462\/v1\/uddi:[0-9a-f-]+/g))];
const named = paths
  .map((p) => {
    const i = html.indexOf(p);
    const ymd = html.slice(i, i + 400).match(/지역별 통계_(\d{8})/)?.[1];
    return { p, ymd };
  })
  .filter((x) => x.ymd)
  .sort((a, b) => b.ymd.localeCompare(a.ymd));

let picked = null;
for (const { p, ymd } of named) {
  const res = await fetch(`https://api.odcloud.kr/api${p}?page=1&perPage=200&serviceKey=${encodeURIComponent(key)}`);
  if (!res.ok) continue;
  const json = await res.json();
  const seoulCols = Object.keys(json.data?.[0] ?? {}).filter((k) => k.startsWith('서울'));
  if (seoulCols.length === 25) {
    picked = { year: Number(ymd.slice(0, 4)), rows: json.data, seoulCols };
    break;
  }
}
if (!picked) throw new Error('서울 25개 구가 나뉜 연도 자료를 찾지 못했습니다');

const sumBy = (big, col) =>
  picked.rows.filter((r) => r['범죄대분류'] === big).reduce((a, r) => a + Number(r[col] || 0), 0);
const stats = picked.seoulCols.map((col) => ({
  district: col.replace(/^서울\s*/, ''),
  violent: sumBy('강력범죄', col),
  assault: sumBy('폭력범죄', col),
}));
const totals = stats.map((s) => s.violent + s.assault);
const min = Math.min(...totals);
const max = Math.max(...totals);
for (const s of stats) s.penalty = Math.round((CRIME_MAX * (s.violent + s.assault - min) / (max - min)) * 10) / 10;

const sql = postgres(process.env.POSTGRES_URL, { ssl: 'require', max: 1 });
await sql.begin(async (tx) => {
  await tx`DELETE FROM district_crime`;
  await tx`INSERT INTO district_crime ${tx(stats.map((s) => ({ ...s, year: picked.year })), 'district', 'year', 'violent', 'assault', 'penalty')}`;
});
const unmatched = await sql`
  SELECT DISTINCT district FROM security_light
  WHERE district IS NOT NULL AND district NOT IN (SELECT district FROM district_crime)`;
await sql.end();

console.log(`${picked.year}년 자료, 서울 ${stats.length}개 구 적재`);
stats.sort((a, b) => b.penalty - a.penalty).forEach((s) =>
  console.log(`${s.district.padEnd(5)} 강력 ${s.violent} · 폭력 ${s.assault} → 감점 ${s.penalty}`));
if (unmatched.length) console.log('보안등 주소의 구 중 통계에 없는 이름:', unmatched.map((u) => u.district).join(', '));
