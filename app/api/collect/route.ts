// GET /api/collect  — S-DoT 실시간 값을 DB 에 쌓는다. GitHub Actions 가 30분마다 호출한다.
// 아무나 부르지 못하게 Authorization: Bearer <CRON_SECRET> 헤더가 맞아야 실행한다.
import { collectSdot } from '@/app/lib/realtime/sdot';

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
