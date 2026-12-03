// data/clean/*.csv (clean_public_data.py 결과) → Neon 테이블에 적재. 다시 실행하면 비우고 새로 넣는다.
// 사용: npm run db:load
import { readFileSync, existsSync } from 'node:fs';
import postgres from 'postgres';

const sql = postgres(process.env.POSTGRES_URL, { ssl: 'require', max: 1, onnotice: () => {} });
const BATCH = 2000;

// 따옴표·쉼표를 처리하는 간단한 CSV 파서 (clean 파일은 Python csv 모듈로 만든 UTF-8)
function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  const [header, ...data] = rows;
  return data.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]])));
}

// 테이블별: 넣을 열과 CSV 값 변환
const TABLES = {
  cctv: {
    cols: ['address', 'purpose', 'camera_count'],
    map: (r) => [r.address || null, r.purpose || null, Number(r.camera_count) || 1],
  },
  security_light: {
    cols: ['address', 'light_count'],
    map: (r) => [r.address || null, Number(r.light_count) || 1],
  },
  safety_bell: {
    cols: ['address'],
    map: (r) => [r.address || null],
  },
};

try {
  for (const [table, spec] of Object.entries(TABLES)) {
    const file = `data/clean/${table}.csv`;
    if (!existsSync(file)) {
      console.log(`[${table}] ${file} 없음 → 건너뜀`);
      continue;
    }
    const records = parseCsv(readFileSync(file, 'utf8'));
    await sql.begin(async (tx) => {
      // 1) 위도·경도를 숫자 열로 가진 임시 표에 2000행씩 넣고
      const types = { address: 'text', purpose: 'text', camera_count: 'int', light_count: 'int' };
      await tx.unsafe(
        `CREATE TEMP TABLE staging (${spec.cols.map((c) => `${c} ${types[c]}`).join(', ')}, lat float8, lng float8) ON COMMIT DROP`,
      );
      for (let i = 0; i < records.length; i += BATCH) {
        const rows = records.slice(i, i + BATCH).map((r) => {
          const vals = spec.map(r);
          return {
            ...Object.fromEntries(spec.cols.map((c, idx) => [c, vals[idx]])),
            lat: Number(r.lat),
            lng: Number(r.lng),
          };
        });
        await tx`INSERT INTO staging ${tx(rows, [...spec.cols, 'lat', 'lng'])}`;
      }
      // 2) 기존 데이터를 비우고 PostGIS 점(geom)으로 변환해서 옮김
      await tx`TRUNCATE ${tx(table)} RESTART IDENTITY`;
      await tx`
        INSERT INTO ${tx(table)} (${tx(spec.cols)}, geom)
        SELECT ${tx(spec.cols)}, ST_SetSRID(ST_MakePoint(lng, lat), 4326) FROM staging`;
    });
    const [{ count }] = await sql`SELECT COUNT(*)::int AS count FROM ${sql(table)}`;
    console.log(`[${table}] ${records.length.toLocaleString()}행 읽음 → DB ${count.toLocaleString()}행`);
  }
  await sql`ANALYZE cctv; ANALYZE security_light; ANALYZE safety_bell`.simple();
} finally {
  await sql.end();
}
