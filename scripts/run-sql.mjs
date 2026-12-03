// SQL 파일을 Neon DB 에 실행한다. 사용: node --env-file=.env.local scripts/run-sql.mjs db/schema.sql
import { readFileSync } from 'node:fs';
import postgres from 'postgres';

const file = process.argv[2];
if (!file) {
  console.error('사용법: node --env-file=.env.local scripts/run-sql.mjs <sql 파일>');
  process.exit(1);
}

const sql = postgres(process.env.POSTGRES_URL, { ssl: 'require', max: 1, onnotice: () => {} });
try {
  await sql.unsafe(readFileSync(file, 'utf8'));
  const tables = await sql`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> 'spatial_ref_sys'
    ORDER BY table_name`;
  const [{ postgis_version }] = await sql`SELECT postgis_version()`;
  console.log(`실행 완료: ${file}`);
  console.log(`PostGIS ${postgis_version}`);
  console.log(`테이블: ${tables.map((t) => t.table_name).join(', ')}`);
} finally {
  await sql.end();
}
