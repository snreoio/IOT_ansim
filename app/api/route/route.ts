// GET /api/route?from=37.5663,126.9779&to=37.5700,126.9920[&at=2026-12-03T23:30:00+09:00]
// 출발지 → 목적지 도보 경로를 최대 4개 찾아 경로마다 안전점수를 매기고, 점수 높은 순으로 돌려준다.
// 후보는 최단 경로보다 20%(짧은 길이면 200m) 넘게 길지 않은 것만 남긴다.
import { walkingCandidates } from '@/app/lib/route/candidates';
import { scoreRoutes } from '@/app/lib/route/score';
import { distanceM, type LatLng } from '@/app/lib/route/geo';

const MAX_STRAIGHT_M = 5000; // 직선 5km 넘으면 도보 안내 대상이 아님

function parsePoint(v: string | null): LatLng | null {
  if (!v) return null;
  const [lat, lng] = v.split(',').map(Number);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}

export async function GET(request: Request) {
  const p = new URL(request.url).searchParams;
  const from = parsePoint(p.get('from'));
  const to = parsePoint(p.get('to'));
  if (!from || !to) {
    return Response.json({ error: 'from, to 는 "위도,경도" 형식이어야 합니다' }, { status: 400 });
  }
  const straight = distanceM(from, to);
  if (straight < 30) {
    return Response.json({ error: '출발지와 목적지가 너무 가까워요' }, { status: 400 });
  }
  if (straight > MAX_STRAIGHT_M) {
    return Response.json({ error: '걸어가기엔 너무 멀어요 (직선 5km 이내만 안내)' }, { status: 400 });
  }
  const at = p.get('at') ? new Date(p.get('at')!) : new Date();
  if (Number.isNaN(at.getTime())) {
    return Response.json({ error: 'at 은 ISO 시각이어야 합니다' }, { status: 400 });
  }

  try {
    const { routes: candidates, cached } = await walkingCandidates(from, to);
    if (candidates.length === 0) {
      return Response.json({ error: '도보 경로를 찾지 못했어요' }, { status: 404 });
    }
    const scores = await scoreRoutes(candidates.map((c) => c.coords), at);
    const shortest = Math.min(...candidates.map((c) => c.distance));
    const routes = candidates
      .map((c, k) => ({
        coords: c.coords.map((q) => [Math.round(q.lat * 1e6) / 1e6, Math.round(q.lng * 1e6) / 1e6]),
        distance: Math.round(c.distance),
        minutes: Math.max(1, Math.round(c.distance / 70)), // 분당 70m (시속 4.2km)
        extraDistance: Math.round(c.distance - shortest),
        isShortest: c.distance === shortest,
        ...scores[k],
      }))
      // 점수 높은 순, 같으면 짧은 순
      .sort((a, b) => b.score - a.score || a.distance - b.distance);
    return Response.json({ evaluatedAt: at.toISOString(), cached, routes });
  } catch (error) {
    console.error('route error:', error);
    return Response.json({ error: '경로를 계산하지 못했어요. 잠시 뒤 다시 시도해 주세요.' }, { status: 502 });
  }
}
