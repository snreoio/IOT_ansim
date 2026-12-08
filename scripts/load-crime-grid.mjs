// 생활안전지도 범죄주의구간(전체, 경찰청) WMS 이미지를 서울 전체에 대해 받아,
// 약 11m 격자 칸마다 색 → 등급(0~10)으로 바꿔 Neon 의 crime_grid 표에 넣는다.
//   - 이 데이터는 이미지(WMS)로만 제공된다 (격자 숫자 데이터는 "준비 중")
//   - 칸 하나 = 위도 0.0001° × 경도 0.000125° (서울에서 약 11m × 11m)
//   - 격자 한 줄(같은 위도)을 bytea 한 행으로 저장: 바이트 i = 그 줄 i번째 칸의 등급 (0 = 표시 없음)
// 사용: npm run db:crime-grid   (.env 의 SAFEMAP_API_KEY 필요)
import postgres from 'postgres';
import { PNG } from 'pngjs';

// app/lib/crime-grid.ts 와 같은 값이어야 한다
const GRID = { lat0: 37.42, lng0: 126.76, dLat: 0.0001, dLng: 0.000125, ny: 2900, nx: 3440 };
const TILE = 1000; // 한 번에 받는 이미지 크기(px) = 격자 1000칸
const LEGEND = ['ffffb2', 'fee88b', 'fed165', 'fdb751', 'fd9b43', 'fa7a35', 'f45629', 'ea3420', 'd31a23', 'bd0026']
  .map((h) => [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]);
const MIN_ALPHA = 0x80; // 경계의 흐린(안티에일리어싱) 픽셀은 버림

const key = process.env.SAFEMAP_API_KEY;
if (!key) throw new Error('SAFEMAP_API_KEY 가 없습니다 (.env)');

function gradeOf(r, g, b) {
  let best = 0;
  let bestD = Infinity;
  LEGEND.forEach(([lr, lg, lb], i) => {
    const d = (r - lr) ** 2 + (g - lg) ** 2 + (b - lb) ** 2;
    if (d < bestD) { bestD = d; best = i + 1; }
  });
  return best;
}

async function fetchTile(bbox, w, h) {
  const params = new URLSearchParams({
    serviceKey: key, layers: 'A2SM_CRMNLHSPOT_TOT', styles: 'A2SM_CrmnlHspot_Tot_Tot', format: 'image/png',
    transparent: 'true', service: 'WMS', version: '1.1.1', request: 'GetMap', srs: 'EPSG:4326',
    bbox: bbox.join(','), width: String(w), height: String(h),
  });
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(`https://www.safemap.go.kr/openapi2/IF_0087_WMS?${params}`, { signal: AbortSignal.timeout(60_000) });
      const type = res.headers.get('content-type') || '';
      if (!type.includes('image')) throw new Error(`이미지가 아님: ${res.status} ${(await res.text()).slice(0, 120)}`);
      return PNG.sync.read(Buffer.from(await res.arrayBuffer()));
    } catch (e) {
      if (attempt >= 3) throw e;
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
}

const rows = Array.from({ length: GRID.ny }, () => Buffer.alloc(GRID.nx));
const counts = new Array(11).fill(0);
for (let ty = 0; ty < GRID.ny; ty += TILE) {
  for (let tx = 0; tx < GRID.nx; tx += TILE) {
    const h = Math.min(TILE, GRID.ny - ty);
    const w = Math.min(TILE, GRID.nx - tx);
    // 이 타일이 덮는 범위 (격자 칸 경계에 정확히 맞춤)
    const south = GRID.lat0 + ty * GRID.dLat;
    const west = GRID.lng0 + tx * GRID.dLng;
    const bbox = [west, south, west + w * GRID.dLng, south + h * GRID.dLat];
    const png = await fetchTile(bbox, w, h);
    for (let py = 0; py < h; py++) {
      const iy = ty + (h - 1 - py); // 이미지 위쪽이 북쪽
      for (let px = 0; px < w; px++) {
        const o = (py * png.width + px) * 4;
        if (png.data[o + 3] < MIN_ALPHA) continue;
        const g = gradeOf(png.data[o], png.data[o + 1], png.data[o + 2]);
        rows[iy][tx + px] = g;
        counts[g]++;
      }
    }
    console.log(`타일 (${ty / TILE}, ${tx / TILE}) 완료`);
  }
}

const sql = postgres(process.env.POSTGRES_URL, { ssl: 'require', max: 1 });
await sql`CREATE TABLE IF NOT EXISTS crime_grid (iy INT PRIMARY KEY, grades BYTEA NOT NULL)`;
await sql.begin(async (tx) => {
  await tx`TRUNCATE crime_grid`;
  for (let i = 0; i < GRID.ny; i += 100) {
    const batch = rows.slice(i, i + 100).map((buf, k) => ({ iy: i + k, grades: buf }));
    await tx`INSERT INTO crime_grid ${tx(batch, 'iy', 'grades')}`;
  }
});
const [size] = await sql`SELECT pg_size_pretty(pg_total_relation_size('crime_grid')) s`;
await sql.end();

const total = counts.slice(1).reduce((a, b) => a + b, 0);
console.log(`등급 있는 칸 ${total.toLocaleString()}개 / 전체 ${(GRID.nx * GRID.ny).toLocaleString()}개, 표 크기 ${size.s}`);
console.log(counts.slice(1).map((n, i) => `${i + 1}등급 ${(100 * n / total).toFixed(1)}%`).join(', '));
