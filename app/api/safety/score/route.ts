// GET /api/safety/score?lat=37.5665&lng=126.978[&at=2026-12-03T23:30:00+09:00]
// 고정 안전점수(CCTV·보안등·비상벨·파출소 - 자치구 범죄 감점 - 범죄주의구간 감점) - 실시간 감점(야간·인적·조용함·날씨) = 지금 이 시각의 안전점수
// at 을 주면 그 시각 기준으로 야간 여부만 다시 계산한다 (발표 시연용: "같은 길, 밤 11시라면?")
import { getSafetySummary } from '@/app/lib/safety';
import { calculateStaticScore } from '@/app/lib/score';
import { realtimePenalties } from '@/app/lib/realtime';
import { getDistrictCrime } from '@/app/lib/crime';
import { crimeGrades, HOTSPOT_PENALTY_PER_GRADE } from '@/app/lib/crime-grid';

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
  const atParam = searchParams.get('at');
  const at = atParam ? new Date(atParam) : new Date();
  if (Number.isNaN(at.getTime())) {
    return Response.json({ error: 'at 은 ISO 시각이어야 합니다 (예: 2026-12-03T23:30:00+09:00)' }, { status: 400 });
  }

  try {
    const [summary, crime, [hotspotGrade], realtime] = await Promise.all([
      getSafetySummary(lat, lng),
      getDistrictCrime(lat, lng),
      crimeGrades([{ lat, lng }]),
      realtimePenalties(lat, lng, at),
    ]);
    const hotspot = { grade: hotspotGrade, penalty: hotspotGrade * HOTSPOT_PENALTY_PER_GRADE };
    const fixed = calculateStaticScore(summary, (crime?.penalty ?? 0) + hotspot.penalty);
    const score = Math.round(Math.max(0, Math.min(100, fixed.score - realtime.totalPenalty)));
    // fixed 안에도 score(고정 점수)가 있으므로 먼저 펼치고, 최종 score 로 덮어쓴다
    return Response.json({ ...fixed, summary, crime, hotspot, staticScore: fixed.score, score, realtime, evaluatedAt: at.toISOString() });
  } catch (error) {
    console.error('safety score error:', error);
    return Response.json({ error: '안전점수를 계산하지 못했습니다' }, { status: 500 });
  }
}
