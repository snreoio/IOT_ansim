// 테이블별로 서울 자치구마다 몇 건이 들어 있는지 확인 (데이터 빠진 구 찾기)
// 사용: node --env-file=.env.local scripts/coverage.mjs
import postgres from 'postgres';

const sql = postgres(process.env.POSTGRES_URL, { ssl: 'require', max: 1 });
try {
  for (const table of ['cctv', 'security_light', 'safety_bell']) {
    const rows = await sql`
      SELECT substring(address from '서울특별시 (\\S+구)') AS gu, COUNT(*)::int AS n
      FROM ${sql(table)}
      GROUP BY 1 ORDER BY 1 NULLS LAST`;
    const seoul = rows.filter((r) => r.gu);
    const other = rows.filter((r) => !r.gu).reduce((s, r) => s + r.n, 0);
    console.log(`[${table}] 서울 ${seoul.length}개 구: ${seoul.map((r) => `${r.gu} ${r.n}`).join(', ')} / 기타(경기 등) ${other}`);
  }
} finally {
  await sql.end();
}
