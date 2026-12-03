// 기상청 초단기실황(지금 비·눈이 오는지). 공공데이터포털 "기상청_단기예보 조회서비스".
// 위경도 → 기상청 격자(nx, ny) 변환은 기상청이 공개한 Lambert Conformal Conic 공식 그대로.

export type Weather = {
  precipType: '없음' | '비' | '비/눈' | '눈' | '빗방울' | '빗방울눈날림' | '눈날림';
  rain1h: number; // 1시간 강수량 (mm)
  temperature: number | null;
  baseTime: string; // 관측 기준 시각 "YYYYMMDD HHMM"
};

/** 위경도 → 기상청 동네예보 격자 좌표 */
export function toKmaGrid(lat: number, lng: number) {
  const RE = 6371.00877, GRID = 5.0, SLAT1 = 30.0, SLAT2 = 60.0, OLON = 126.0, OLAT = 38.0, XO = 43, YO = 136;
  const D = Math.PI / 180;
  const re = RE / GRID;
  const slat1 = SLAT1 * D, slat2 = SLAT2 * D, olon = OLON * D, olat = OLAT * D;
  let sn = Math.tan(Math.PI * 0.25 + slat2 * 0.5) / Math.tan(Math.PI * 0.25 + slat1 * 0.5);
  sn = Math.log(Math.cos(slat1) / Math.cos(slat2)) / Math.log(sn);
  let sf = Math.tan(Math.PI * 0.25 + slat1 * 0.5);
  sf = (Math.pow(sf, sn) * Math.cos(slat1)) / sn;
  let ro = Math.tan(Math.PI * 0.25 + olat * 0.5);
  ro = (re * sf) / Math.pow(ro, sn);
  let ra = Math.tan(Math.PI * 0.25 + lat * D * 0.5);
  ra = (re * sf) / Math.pow(ra, sn);
  let theta = lng * D - olon;
  if (theta > Math.PI) theta -= 2 * Math.PI;
  if (theta < -Math.PI) theta += 2 * Math.PI;
  theta *= sn;
  return { nx: Math.floor(ra * Math.sin(theta) + XO + 0.5), ny: Math.floor(ro - ra * Math.cos(theta) + YO + 0.5) };
}

const PTY: Record<string, Weather['precipType']> = {
  '0': '없음', '1': '비', '2': '비/눈', '3': '눈', '5': '빗방울', '6': '빗방울눈날림', '7': '눈날림',
};

/**
 * 지금 날씨. 실패하면 null (활용신청 승인 전이거나 API 장애) → 날씨 감점 없이 계산한다.
 * 같은 초단기실황 API 를 두 곳에서 받을 수 있다:
 *   1) 기상청 API허브 (KMA_APIHUB_KEY, authKey)   ← 있으면 먼저 사용
 *   2) 공공데이터포털 (DATA_GO_KR_SERVICE_KEY, serviceKey)
 * 매시 정시 자료가 40분쯤 올라오므로 50분 전 시각의 정시를 기준으로 요청한다.
 */
export async function currentWeather(lat: number, lng: number): Promise<Weather | null> {
  const kst = new Date(Date.now() + 9 * 3600_000 - 50 * 60_000);
  const baseDate = kst.toISOString().slice(0, 10).replaceAll('-', '');
  const baseTime = `${kst.toISOString().slice(11, 13)}00`;
  const { nx, ny } = toKmaGrid(lat, lng);
  const common = {
    pageNo: '1', numOfRows: '10', dataType: 'JSON',
    base_date: baseDate, base_time: baseTime, nx: String(nx), ny: String(ny),
  };
  const sources = [
    process.env.KMA_APIHUB_KEY && {
      url: 'https://apihub.kma.go.kr/api/typ02/openApi/VilageFcstInfoService_2.0/getUltraSrtNcst',
      params: { ...common, authKey: process.env.KMA_APIHUB_KEY },
    },
    process.env.DATA_GO_KR_SERVICE_KEY && {
      url: 'https://apis.data.go.kr/1360000/VilageFcstInfoService_2.0/getUltraSrtNcst',
      params: { ...common, serviceKey: process.env.DATA_GO_KR_SERVICE_KEY },
    },
  ].filter(Boolean) as { url: string; params: Record<string, string> }[];

  for (const src of sources) {
    const weather = await fetchObservation(src.url, src.params, baseDate, baseTime);
    if (weather) return weather;
  }
  return null;
}

async function fetchObservation(
  url: string,
  params: Record<string, string>,
  baseDate: string,
  baseTime: string,
): Promise<Weather | null> {
  try {
    const res = await fetch(`${url}?${new URLSearchParams(params)}`, {
      next: { revalidate: 600 }, // 같은 격자는 10분 동안 캐시
    });
    if (!res.ok) return null;
    const body = await res.json();
    const items: { category: string; obsrValue: string }[] = body?.response?.body?.items?.item ?? [];
    if (!items.length) return null;
    const v = Object.fromEntries(items.map((i) => [i.category, i.obsrValue]));
    return {
      precipType: PTY[v.PTY] ?? '없음',
      rain1h: Number(v.RN1) || 0,
      temperature: v.T1H === undefined ? null : Number(v.T1H),
      baseTime: `${baseDate} ${baseTime}`,
    };
  } catch {
    return null;
  }
}
