// 로컬에서 /api/collect 를 한 번 호출한다 (S-DoT 최신 값 적재). 비밀값은 출력하지 않는다.
// 사용: npm run collect   (기본 http://localhost:3002, 다른 주소는 COLLECT_URL 로)
const base = process.env.COLLECT_URL ?? 'http://localhost:3002';
const res = await fetch(`${base}/api/collect`, {
  headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` },
});
console.log(res.status, await res.text());
