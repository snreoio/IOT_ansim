// 서울 S-DoT 센서 설치 위치 엑셀(열린데이터광장) → sdot_sensor 테이블. 다시 실행하면 비우고 새로 넣는다.
// 사용: npm run db:sdot-sensors
// - 유동인구: 실시간 API(sDoTPeople)의 SERIAL 은 "방문자 센서코드"를 11자리로 0 채운 값 (예: 3020 → 00000003020)
// - 환경: 실시간 API(sDoTEnv)의 SERIAL 은 "변경 전 시리얼(데이터 상 표기)"가 있으면 그 값, 없으면 "모델 시리얼"
// 엑셀만으로는 어느 시리얼이 API 와 맞는지 확신할 수 없어서, 후보 시리얼을 모두 넣고 API 최신값과 맞춰 본다.
import ExcelJS from 'exceljs';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import postgres from 'postgres';

const RAW = 'data/raw';
const cellText = (v) =>
  v == null ? '' : typeof v === 'object' ? (v.richText ? v.richText.map((t) => t.text).join('') : String(v.text ?? v.result ?? '')) : String(v).trim();

async function readSheet(fileMatch) {
  const file = readdirSync(RAW).find((n) => n.endsWith('.xlsx') && n.includes(fileMatch));
  if (!file) throw new Error(`data/raw 에 '${fileMatch}' 엑셀이 없습니다`);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(join(RAW, file));
  const ws = wb.worksheets[0];
  const header = ws.getRow(1).values.slice(1).map(cellText);
  const rows = [];
  ws.eachRow((row, i) => {
    if (i === 1) return;
    const vals = row.values.slice(1).map(cellText);
    rows.push(Object.fromEntries(header.map((h, idx) => [h, vals[idx] ?? ''])));
  });
  return { file, header, rows };
}

const col = (header, ...words) => header.find((h) => words.every((w) => h.includes(w)));

const sensors = [];
// 유동인구 센서
{
  const { header, rows } = await readSheet('유동인구');
  const code = col(header, '센서코드');
  for (const r of rows) {
    const lat = Number(r['위도']), lng = Number(r['경도']);
    if (!r[code] || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    sensors.push({ serial: String(r[code]).padStart(11, '0'), kind: 'people', address: r['주소'], lat, lng });
  }
}
// 환경 센서
{
  const { header, rows } = await readSheet('환경정보');
  const model = col(header, '모델 시리얼');
  const before = col(header, '데이터 상 표기');
  for (const r of rows) {
    const lat = Number(r['위도']), lng = Number(r['경도']);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    const serials = new Set([r[before], r[model]].filter(Boolean));
    for (const serial of serials) sensors.push({ serial, kind: 'env', address: r['주소'], lat, lng });
  }
}

const district = (addr) => (addr.match(/서울특별시\s+(\S+구)/) || [])[1] ?? null;
const sql = postgres(process.env.POSTGRES_URL, { ssl: 'require', max: 1, onnotice: () => {} });
try {
  await sql.begin(async (tx) => {
    await tx`TRUNCATE sdot_sensor`;
    for (const s of sensors) {
      await tx`
        INSERT INTO sdot_sensor (serial, kind, district, address, geom)
        VALUES (${s.serial}, ${s.kind}, ${district(s.address)}, ${s.address},
                ST_SetSRID(ST_MakePoint(${s.lng}, ${s.lat}), 4326))
        ON CONFLICT (serial) DO NOTHING`;
    }
  });
  const counts = await sql`SELECT kind, COUNT(*)::int AS n FROM sdot_sensor GROUP BY kind ORDER BY kind`;
  console.log('sdot_sensor:', counts.map((c) => `${c.kind} ${c.n}`).join(', '));

  // 실시간 API 최신값의 SERIAL 이 위치 테이블과 얼마나 맞는지 확인
  const key = { people: process.env.SEOUL_OPENAPI_KEY, env: process.env.SEOUL_SDOT_ENV_KEY };
  for (const [kind, service] of [['people', 'sDoTPeople'], ['env', 'sDoTEnv']]) {
    const res = await fetch(`http://openapi.seoul.go.kr:8088/${key[kind]}/json/${service}/1/1000/`);
    const body = await res.json();
    const latest = body[service]?.row ?? [];
    const serials = [...new Set(latest.map((r) => r.SERIAL))];
    const known = new Set((await sql`SELECT serial FROM sdot_sensor WHERE kind = ${kind}`).map((r) => r.serial));
    const hit = serials.filter((s) => known.has(s));
    console.log(`${service}: 최신 ${latest.length}행, 센서 ${serials.length}개 중 위치를 아는 센서 ${hit.length}개` +
      (serials.length > hit.length ? ` (예: 모르는 시리얼 ${serials.filter((s) => !known.has(s)).slice(0, 3).join(', ')})` : ''));
  }
} finally {
  await sql.end();
}
