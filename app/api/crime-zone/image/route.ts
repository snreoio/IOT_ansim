// GET /api/crime-zone/image?swLat=&swLng=&neLat=&neLng=&w=&h=
// 생활안전지도 범죄주의구간(전체, 경찰청 5대 범죄 밀도) WMS 이미지를 서버에서 받아 그대로 돌려준다.
// 인증키(SAFEMAP_API_KEY)를 브라우저에 노출하지 않으려고 서버를 거친다.
const MAX_PX = 1600;
const MAX_SPAN_DEG = 0.25; // 화면이 너무 넓으면(대략 20km 이상) 거절

export async function GET(request: Request) {
  const key = process.env.SAFEMAP_API_KEY;
  if (!key) return Response.json({ error: 'SAFEMAP_API_KEY 가 설정되지 않았습니다' }, { status: 503 });

  const p = new URL(request.url).searchParams;
  const [swLat, swLng, neLat, neLng] = ['swLat', 'swLng', 'neLat', 'neLng'].map((k) => Number(p.get(k)));
  const w = Math.round(Number(p.get('w')));
  const h = Math.round(Number(p.get('h')));
  if (
    ![swLat, swLng, neLat, neLng, w, h].every(Number.isFinite) ||
    swLat >= neLat || swLng >= neLng || w < 1 || h < 1 || w > MAX_PX || h > MAX_PX
  ) {
    return Response.json({ error: 'bounds 와 w·h(1~1600) 가 필요합니다' }, { status: 400 });
  }
  if (neLat - swLat > MAX_SPAN_DEG || neLng - swLng > MAX_SPAN_DEG) {
    return Response.json({ error: '범위가 너무 넓습니다. 지도를 확대해 주세요.' }, { status: 400 });
  }

  // 같은 화면은 같은 이미지가 되도록 좌표를 약간 반올림 (CDN 캐시가 잘 맞게)
  const r = (v: number) => v.toFixed(5);
  const params = new URLSearchParams({
    serviceKey: key, layers: 'A2SM_CRMNLHSPOT_TOT', styles: 'A2SM_CrmnlHspot_Tot_Tot', format: 'image/png',
    transparent: 'true', service: 'WMS', version: '1.1.1', request: 'GetMap', srs: 'EPSG:4326',
    bbox: [r(swLng), r(swLat), r(neLng), r(neLat)].join(','), width: String(w), height: String(h),
  });
  try {
    const res = await fetch(`https://www.safemap.go.kr/openapi2/IF_0087_WMS?${params}`, { signal: AbortSignal.timeout(15_000) });
    const type = res.headers.get('content-type') || '';
    if (!res.ok || !type.includes('image')) {
      console.error('crime-zone image error:', res.status, type);
      return Response.json({ error: '범죄주의구간 이미지를 받지 못했습니다' }, { status: 502 });
    }
    return new Response(await res.arrayBuffer(), {
      headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400, s-maxage=86400' },
    });
  } catch (error) {
    console.error('crime-zone image error:', error);
    return Response.json({ error: '범죄주의구간 이미지를 받지 못했습니다' }, { status: 502 });
  }
}
