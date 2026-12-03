// 전국보안등정보표준데이터 Open API 에서 서울 25개 구 보안등을 모두 받아 security_light 테이블을 새로 채운다.
// (파일 다운로드는 5만 건에서 잘려서 송파·용산·중구만 있었음)
// 사용: npm run db:lights   (.env 에 DATA_GO_KR_SERVICE_KEY, 공공데이터포털에서 보안등 Open API 활용신청 필요)
import postgres from 'postgres';

const API = 'https://api.data.go.kr/openapi/tn_pubr_public_scrty_lmp_api';
const KEY = process.env.DATA_GO_KR_SERVICE_KEY;
const PAGE = 1000;
// 서울 자치구 관리기관 코드 (행정표준코드)
const SEOUL_GU = {
  3000000: '종로구', 3010000: '중구', 3020000: '용산구', 3030000: '성동구', 3040000: '광진구',
  3050000: '동대문구', 3060000: '중랑구', 3070000: '성북구', 3080000: '강북구', 3090000: '도봉구',
  3100000: '노원구', 3110000: '은평구', 3120000: '서대문구', 3130000: '마포구', 3140000: '양천구',
  3150000: '강서구', 3160000: '구로구', 3170000: '금천구', 3180000: '영등포구', 3190000: '동작구',
  3200000: '관악구', 3210000: '서초구', 3220000: '강남구', 3230000: '송파구', 3240000: '강동구',
};
const SEOUL_BBOX = { latMin: 37.41, latMax: 37.72, lngMin: 126.76, lngMax: 127.19 };

async function fetchPage(code, page) {
  const q = new URLSearchParams({ serviceKey: KEY, pageNo: String(page), numOfRows: String(PAGE), type: 'json', insttCode: String(code) });
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(`${API}?${q}`);
      const json = await res.json();
      // 표준데이터 API 는 {header, body} 로 바로 오고, 다른 공공데이터 API 는 {response: {header, body}} 로 감싸서 온다
      const root = json.response ?? json;
      const code = root.header?.resultCode;
      if (code === '03') return { total: 0, items: [] }; // NODATA
      if (code !== '00') throw new Error(root.header?.resultMsg ?? `HTTP ${res.status}`);
      const b = root.body;
      const raw = b.items?.item ?? b.items ?? [];
      return { total: Number(b.totalCount), items: Array.isArray(raw) ? raw : [raw] };
    } catch (e) {
      if (attempt === 3) throw new Error(`${SEOUL_GU[code]} ${page}쪽: ${e.message}`);
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
}

const inSeoul = (lat, lng) =>
  lat >= SEOUL_BBOX.latMin && lat <= SEOUL_BBOX.latMax && lng >= SEOUL_BBOX.lngMin && lng <= SEOUL_BBOX.lngMax;

// 카카오 로컬 API 로 주소 → 좌표 (마포구·강남구 등은 API 에 좌표 없이 주소만 있음). 같은 주소는 한 번만 검색.
const geoCache = new Map();
async function geocode(address) {
  if (geoCache.has(address)) return geoCache.get(address);
  const res = await fetch(`https://dapi.kakao.com/v2/local/search/address.json?query=${encodeURIComponent(address)}`, {
    headers: { Authorization: `KakaoAK ${process.env.KAKAO_REST_API_KEY}` },
  });
  if (!res.ok) throw new Error(`카카오 주소 검색 HTTP ${res.status}`);
  const [doc] = (await res.json()).documents;
  const p = doc ? { lat: Number(doc.y), lng: Number(doc.x) } : null;
  geoCache.set(address, p);
  return p;
}
// 동시에 8개씩 검색
async function geocodeAll(addresses) {
  const queue = [...new Set(addresses)];
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (queue.length) await geocode(queue.pop());
  }));
}

const lights = [];
const seen = new Set();
let calls = 0;
const add = (address, count, lat, lng) => {
  const k = `${lat.toFixed(6)},${lng.toFixed(6)}`;
  if (seen.has(k)) return false; // 같은 좌표 중복 제거
  seen.add(k);
  lights.push({ address, light_count: count, lat, lng });
  return true;
};
for (const [code, gu] of Object.entries(SEOUL_GU)) {
  let page = 1, total = 0, kept = 0;
  const noCoord = [];
  do {
    const { total: t, items } = await fetchPage(code, page);
    calls++;
    total = t;
    for (const it of items) {
      const lat = Number(it.latitude), lng = Number(it.longitude);
      const address = (it.rdnmadr || it.lnmadr || '').trim().slice(0, 300);
      const count = Number(it.installationCo) || 1;
      if (it.latitude && it.longitude && inSeoul(lat, lng)) {
        if (add(address, count, lat, lng)) kept++;
      } else if (address.startsWith('서울')) {
        noCoord.push({ address, count });
      }
    }
    page++;
  } while ((page - 1) * PAGE < total);

  let geocoded = 0;
  if (noCoord.length) {
    await geocodeAll(noCoord.map((n) => n.address));
    for (const n of noCoord) {
      const p = geoCache.get(n.address);
      if (p && inSeoul(p.lat, p.lng) && add(n.address, n.count, p.lat, p.lng)) geocoded++;
    }
  }
  console.log(`${gu}: API ${total.toLocaleString()}건 → 좌표 그대로 ${kept.toLocaleString()} + 주소로 찾은 ${geocoded.toLocaleString()}건`);
}
console.log(`API 호출 ${calls}번, 카카오 주소 검색 ${geoCache.size.toLocaleString()}번, 서울 보안등 ${lights.length.toLocaleString()}곳`);

const sql = postgres(process.env.POSTGRES_URL, { ssl: 'require', max: 1, onnotice: () => {} });
try {
  await sql.begin(async (tx) => {
    await tx`CREATE TEMP TABLE staging (address text, light_count int, lat float8, lng float8) ON COMMIT DROP`;
    for (let i = 0; i < lights.length; i += 2000) {
      await tx`INSERT INTO staging ${tx(lights.slice(i, i + 2000), 'address', 'light_count', 'lat', 'lng')}`;
    }
    await tx`TRUNCATE security_light RESTART IDENTITY`;
    await tx`
      INSERT INTO security_light (address, light_count, geom)
      SELECT address, light_count, ST_SetSRID(ST_MakePoint(lng, lat), 4326) FROM staging`;
  });
  await sql`ANALYZE security_light`;
  const [{ n }] = await sql`SELECT COUNT(*)::int AS n FROM security_light`;
  console.log(`security_light: DB ${n.toLocaleString()}곳`);
} finally {
  await sql.end();
}
