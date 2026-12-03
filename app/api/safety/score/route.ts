// GET /api/safety/score?lat=37.5665&lng=126.978
// 좌표 주변 고정 안전 인프라 집계 + 고정 안전점수
import { getSafetySummary } from '@/app/lib/safety';
import { calculateStaticScore } from '@/app/lib/score';

function parseCoord(value: string | null, min: number, max: number) {
  if (value === null || value.trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const lat = parseCoord(searchParams.get('lat'), -90, 90);
  const lng = parseCoord(searchParams.get('lng'), -180, 180);
  if (lat === null || lng === null) {
    return Response.json({ error: 'lat(-90~90), lng(-180~180) 가 필요합니다' }, { status: 400 });
  }

  try {
    const summary = await getSafetySummary(lat, lng);
    return Response.json({ summary, ...calculateStaticScore(summary) });
  } catch (error) {
    console.error('safety score error:', error);
    return Response.json({ error: '안전점수를 계산하지 못했습니다' }, { status: 500 });
  }
}
