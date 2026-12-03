// 경찰청_전국 지구대 파출소 주소 현황(공공데이터포털 odcloud API) → 서울만 골라
// 카카오 로컬 주소 검색으로 좌표를 구해 police_station 테이블에 넣는다. 다시 실행하면 비우고 새로 넣는다.
// 사용: npm run db:police   (.env.local 에 DATA_GO_KR_SERVICE_KEY, KAKAO_REST_API_KEY 필요)
import postgres from 'postgres';

const DATASET = 'https://api.odcloud.kr/api/15077036/v1/uddi:6b371c66-09a5-4efd-8445-bfd53672542e';
const { DATA_GO_KR_SERVICE_KEY: serviceKey, KAKAO_REST_API_KEY: kakaoKey } = process.env;
if (!serviceKey || !kakaoKey) {
  console.error('.env.local 에 DATA_GO_KR_SERVICE_KEY, KAKAO_REST_API_KEY 가 필요합니다');
  process.exit(1);
}

async function fetchAllStations() {
  const rows = [];
  for (let page = 1; ; page++) {
    const url = `${DATASET}?page=${page}&perPage=1000&serviceKey=${encodeURIComponent(serviceKey)}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`경찰청 API 오류 ${res.status}`);
    const body = await res.json();
    rows.push(...body.data);
    if (rows.length >= body.totalCount || body.data.length === 0) break;
  }
  return rows;
}

// 카카오 로컬 API: 주소 → 좌표 (실패하면 키워드 검색으로 한 번 더)
async function geocode(address, name) {
  const headers = { Authorization: `KakaoAK ${kakaoKey}` };
  const tryUrl = async (url) => {
    const res = await fetch(url, { headers });
    if (!res.ok) throw new Error(`카카오 API 오류 ${res.status}`);
    const [doc] = (await res.json()).documents;
    return doc ? { lat: Number(doc.y), lng: Number(doc.x) } : null;
  };
  return (
    (await tryUrl(`https://dapi.kakao.com/v2/local/search/address.json?query=${encodeURIComponent(address)}`)) ??
    (await tryUrl(`https://dapi.kakao.com/v2/local/search/keyword.json?query=${encodeURIComponent(name)}`))
  );
}

const all = await fetchAllStations();
const pick = (r, ...keys) => keys.map((k) => r[k]).find((v) => v) ?? '';
const seoul = all
  .map((r) => ({
    sido: pick(r, '시도청', '시도경찰청'),
    name: `${pick(r, '경찰서')} ${pick(r, '관서명')} ${pick(r, '구분')}`.replace(/\s+/g, ' ').trim(),
    address: pick(r, '주소'),
  }))
  .filter((r) => r.sido.includes('서울') || r.address.startsWith('서울'));
console.log(`경찰청 API: 전국 ${all.length}곳 중 서울 ${seoul.length}곳`);
if (all.length && !seoul.length) console.log('열 이름 확인:', Object.keys(all[0]).join(', '));

const located = [];
const failed = [];
for (const s of seoul) {
  const p = await geocode(s.address, s.name);
  if (p) located.push({ ...s, ...p });
  else failed.push(s.name);
}
console.log(`좌표 변환: 성공 ${located.length}곳, 실패 ${failed.length}곳${failed.length ? ` (${failed.slice(0, 5).join(', ')})` : ''}`);

const sql = postgres(process.env.POSTGRES_URL, { ssl: 'require', max: 1, onnotice: () => {} });
try {
  await sql.begin(async (tx) => {
    await tx`TRUNCATE police_station RESTART IDENTITY`;
    for (const s of located) {
      await tx`
        INSERT INTO police_station (name, address, geom)
        VALUES (${s.name}, ${s.address}, ST_SetSRID(ST_MakePoint(${s.lng}, ${s.lat}), 4326))`;
    }
  });
  const [{ n }] = await sql`SELECT COUNT(*)::int AS n FROM police_station`;
  console.log(`police_station: DB ${n}곳`);
} finally {
  await sql.end();
}
