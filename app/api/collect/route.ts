// GET /api/collect  — S-DoT 값을 DB 에 쌓는다. DB 의 마지막 기록 시각까지 거슬러 받아 빈 시간대를 채운다.
// 부르는 곳: GitHub Actions(30분마다 예약, 실제로는 하루 몇 번) + Vercel Cron(하루 한 번, vercel.json)
// 아무나 부르지 못하게 Authorization: Bearer <CRON_SECRET> 헤더가 맞아야 실행한다 (Vercel Cron 은 이 헤더를 자동으로 붙임).
import { collectSdot } from '@/app/lib/realtime/sdot';

// 하루 넘게 빈 경우 수십 페이지를 받아야 해서 넉넉히 (Vercel 무료 요금제 최대 300초)
export const maxDuration = 300;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  try {
    const result = await collectSdot();
    return Response.json({ ok: true, ...result });
  } catch (error) {
    console.error('collect error:', error);
    return Response.json({ ok: false, error: String(error) }, { status: 502 });
  }
}
