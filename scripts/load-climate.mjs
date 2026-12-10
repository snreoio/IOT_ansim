// 폭염·호우 기능용 원천 데이터를 DB에 넣는다 (팀 BE db/climate 와 같은 출처).
//   data-raw/shelters.csv  : 서울시 무더위쉼터 OA-21065 (CP949 CSV)
//   data-raw/trees.csv     : 서울시 가로수 위치 OA-22904 (CP949 CSV)
//   data-raw/flood/*.zip   : 서울시 침수흔적도 OA-15636 연도별 SHP (EPSG:5179)
// 원천 파일 받기: 아래 README "폭염·호우 데이터" 절의 curl 명령 (data-raw/ 는 git 에 안 올림)
// 사용: npm run db:climate
import fs from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';
import AdmZip from 'adm-zip';
import * as shapefile from 'shapefile';

const RAW = 'data-raw';
const SEOUL = { minLat: 37.41, maxLat: 37.72, minLng: 126.76, maxLng: 127.19 };
const inSeoul = (lat, lng) => lat >= SEOUL.minLat && lat <= SEOUL.maxLat && lng >= SEOUL.minLng && lng <= SEOUL.maxLng;
const sql = postgres(process.env.POSTGRES_URL, { ssl: 'require', max: 4 });
await sql.file('db/climate.sql');

// CP949 CSV → 객체 배열 (따옴표 안 쉼표 처리)
function readCsv(file) {
  const text = new TextDecoder('euc-kr').decode(fs.readFileSync(file));
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cells = [];
    let cur = '', q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) {
        if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (c === '"') q = false;
        else cur += c;
      } else if (c === '"') q = true;
      else if (c === ',') { cells.push(cur); cur = ''; }
      else cur += c;
    }
    cells.push(cur);
    rows.push(cells.map((s) => s.trim()));
  }
  const [head, ...body] = rows;
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

async function insertBatches(label, rows, size, insert) {
  for (let i = 0; i < rows.length; i += size) await insert(rows.slice(i, i + size));
  console.log(`${label}: ${rows.length.toLocaleString()}건`);
}

// 1) 무더위쉼터 — 위경도가 뒤바뀐 행은 바로잡고, 같은 이름·주소·좌표는 하나만
{
  const seen = new Set();
  const rows = [];
  for (const r of readCsv(path.join(RAW, 'shelters.csv'))) {
    let lng = Number(r['경도']), lat = Number(r['위도']);
    if (lat > 100 && lng < 100) [lat, lng] = [lng, lat];
    if (!inSeoul(lat, lng)) continue;
    const key = `${r['쉼터명칭']}|${r['도로명주소']}|${lat.toFixed(6)},${lng.toFixed(6)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({
      name: r['쉼터명칭'] || '무더위쉼터',
      type: (r['시설구분2'] || '').replaceAll('?', '·'),
      address: (r['도로명주소'] || '').replace(/\s+/g, ' '),
      open: r['기본운영_시작시간'] || null,
      close: r['기본운영_종료시간'] || null,
      lat, lng,
    });
  }
  await sql`TRUNCATE cooling_shelter RESTART IDENTITY`;
  await insertBatches('무더위쉼터', rows, 2000, (b) => sql`
    INSERT INTO cooling_shelter (name, facility_type, address, open_time, close_time, geom)
    SELECT name, type, address, open, close, ST_SetSRID(ST_MakePoint(lng, lat), 4326)
    FROM jsonb_to_recordset(${JSON.stringify(b)}::text::jsonb)
      AS x(name text, type text, address text, open text, close text, lat float8, lng float8)`);
}

// 2) 가로수
{
  const rows = [];
  for (const r of readCsv(path.join(RAW, 'trees.csv'))) {
    const lng = Number(r['좌표(경도)']), lat = Number(r['좌표(위도)']);
    if (inSeoul(lat, lng)) rows.push({ s: r['수종'] || null, lat, lng });
  }
  await sql`TRUNCATE street_tree RESTART IDENTITY`;
  await insertBatches('가로수', rows, 5000, (b) => sql`
    INSERT INTO street_tree (species, geom)
    SELECT s, ST_SetSRID(ST_MakePoint(lng, lat), 4326)
    FROM jsonb_to_recordset(${JSON.stringify(b)}::text::jsonb) AS x(s text, lat float8, lng float8)`);
}

// 3) 침수흔적도 — zip 안 한글 파일명은 깨져 있어서 확장자로만 고른다. 연도는 F_YR, 없으면 파일 연도
{
  await sql`TRUNCATE flood_trace RESTART IDENTITY`;
  let total = 0;
  for (const file of fs.readdirSync(path.join(RAW, 'flood')).filter((f) => f.endsWith('.zip')).sort()) {
    const fileYear = Number(file.slice(0, 4));
    const zip = new AdmZip(path.join(RAW, 'flood', file));
    const pick = (ext) => zip.getEntries().find((e) => e.entryName.toLowerCase().endsWith(ext))?.getData();
    const shp = pick('.shp'), dbf = pick('.dbf');
    if (!shp || !dbf) { console.log(`${file}: shp/dbf 없음, 건너뜀`); continue; }
    const src = await shapefile.open(shp, dbf, { encoding: 'euc-kr' });
    const feats = [];
    for (let r = await src.read(); !r.done; r = await src.read()) {
      const g = r.value.geometry;
      if (!g || (g.type !== 'Polygon' && g.type !== 'MultiPolygon')) continue;
      const y = Number(String(r.value.properties?.F_YR ?? '').slice(0, 4));
      feats.push({ y: y >= 2000 && y <= 2100 ? y : fileYear, gj: JSON.stringify(g) });
    }
    // EPSG:5179 → 4326, 서울 범위만, 잘못된 면은 고쳐서 면만 남김. 같은 연도·같은 모양은 하나만
    for (let i = 0; i < feats.length; i += 1000) {
      await sql`
        INSERT INTO flood_trace (year, geom)
        SELECT DISTINCT ON (x.y, ST_AsBinary(t.shape)) x.y, t.shape
        FROM jsonb_to_recordset(${JSON.stringify(feats.slice(i, i + 1000))}::text::jsonb) AS x(y int, gj text)
        CROSS JOIN LATERAL (
          SELECT ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON(x.gj), 5179), 4326)), 3)) AS shape
        ) t
        WHERE NOT ST_IsEmpty(t.shape)
          AND t.shape && ST_MakeEnvelope(${SEOUL.minLng}, ${SEOUL.minLat}, ${SEOUL.maxLng}, ${SEOUL.maxLat}, 4326)
          AND NOT EXISTS (SELECT 1 FROM flood_trace f WHERE f.year = x.y AND f.geom && t.shape AND ST_Equals(f.geom, t.shape))`;
    }
    total += feats.length;
    console.log(`침수흔적 ${file}: ${feats.length.toLocaleString()}개`);
  }
  const [{ n }] = await sql`SELECT count(*)::int AS n FROM flood_trace`;
  console.log(`침수흔적 합계: 원본 ${total.toLocaleString()}개 → 중복 뺀 뒤 ${n.toLocaleString()}개`);
}

await sql`ANALYZE cooling_shelter`;
await sql`ANALYZE street_tree`;
await sql`ANALYZE flood_trace`;
await sql.end();
