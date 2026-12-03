import postgres from 'postgres';

// Neon Postgres 연결 (서버에서만 사용). 접속 정보는 .env.local / Vercel 환경변수의 POSTGRES_URL
export const sql = postgres(process.env.POSTGRES_URL!, { ssl: 'require' });
