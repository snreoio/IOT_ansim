// GET /api/climate/alert
// 지금 서울에 폭염·호우 상황인지. 화면 위 경보 배너와 경로 모드 자동 전환에 쓴다.
//   1) 기상청 API허브 기상특보(wrn_now_data) — 활용신청이 승인된 키면 실제 특보를 쓴다
//   2) 안 되면 기상청 초단기실황(서울시청 격자)으로 판단: 기온 33℃ 이상 = 폭염, 1시간 강수 20mm 이상 = 호우
//      (폭염주의보 일 최고 33℃, 호우주의보 3시간 60mm 기준을 지금 값에 맞춘 근사)
import { currentWeather } from '@/app/lib/realtime/weather';

type AlertScenario = 'NONE' | 'HEAT' | 'RAIN';
const SEOUL = { lat: 37.5663, lng: 126.9779 };
const HEAT_C = 33;
const RAIN_MM = 20;

async function officialWarning(): Promise<{ scenario: AlertScenario; title: string } | null> {
  const key = process.env.KMA_APIHUB_KEY;
  if (!key) return null;
  try {
    const res = await fetch(`https://apihub.kma.go.kr/api/typ01/url/wrn_now_data.php?fe=f&tm=&disp=1&help=0&authKey=${key}`, {
      next: { revalidate: 600 },
    });
    if (!res.ok) return null;
    const text = await res.text();
    if (text.includes('"status"')) return null; // 활용신청 전 등 오류 응답(JSON)
    const seoul = text.split('\n').filter((l) => l.includes('서울'));
    const heat = seoul.find((l) => l.includes('폭염'));
    const rain = seoul.find((l) => l.includes('호우'));
    if (rain) return { scenario: 'RAIN', title: rain.includes('경보') ? '호우경보' : '호우주의보' };
    if (heat) return { scenario: 'HEAT', title: heat.includes('경보') ? '폭염경보' : '폭염주의보' };
    return { scenario: 'NONE', title: '특보 없음' };
  } catch {
    return null;
  }
}

export async function GET() {
  const [official, weather] = await Promise.all([officialWarning(), currentWeather(SEOUL.lat, SEOUL.lng)]);
  const observed = weather && {
    temperature: weather.temperature,
    rain1h: weather.rain1h,
    precipType: weather.precipType,
    baseTime: weather.baseTime,
  };
  if (official) {
    return Response.json({ scenario: official.scenario, source: '기상특보', title: official.title, observed });
  }
  let scenario: AlertScenario = 'NONE';
  let title = '평상시';
  if (weather?.rain1h !== undefined && weather.rain1h >= RAIN_MM) {
    scenario = 'RAIN';
    title = `시간당 ${weather.rain1h}mm 강한 비`;
  } else if (weather?.temperature !== null && weather?.temperature !== undefined && weather.temperature >= HEAT_C) {
    scenario = 'HEAT';
    title = `기온 ${weather.temperature}℃ 폭염`;
  }
  return Response.json({ scenario, source: weather ? '실황' : '없음', title, observed });
}
