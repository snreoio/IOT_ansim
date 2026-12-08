// .env 의 API 키를 Vercel 프로젝트 환경변수(production, preview, development)로 등록한다.
// 값은 vercel CLI 의 표준입력으로만 넘기고 화면에는 이름과 결과만 출력한다.
// 사용: node --env-file=.env scripts/push-env-to-vercel.mjs [이름 ...]   (이름을 주면 그 키만)
import { spawnSync } from 'node:child_process';

const ALL = [
  'SEOUL_OPENAPI_KEY',
  'SEOUL_SDOT_ENV_KEY',
  'DATA_GO_KR_SERVICE_KEY',
  'KMA_APIHUB_KEY',
  'NEXT_PUBLIC_KAKAO_MAP_JS_KEY',
  'KAKAO_REST_API_KEY',
  'CRON_SECRET',
  'SAFEMAP_API_KEY',
];
const picked = process.argv.slice(2);
const NAMES = picked.length ? ALL.filter((n) => picked.includes(n)) : ALL;
const TARGETS = ['production', 'preview', 'development'];

for (const name of NAMES) {
  const value = process.env[name];
  if (!value) {
    console.log(`${name}: .env 에 값이 없어 건너뜀`);
    continue;
  }
  for (const target of TARGETS) {
    // 이미 있으면 지우고 다시 넣는다 (키를 바꿨을 때도 같은 스크립트로 갱신)
    spawnSync('npx', ['-y', 'vercel', 'env', 'rm', name, target, '--yes'], { shell: true, stdio: 'ignore' });
    const r = spawnSync('npx', ['-y', 'vercel', 'env', 'add', name, target], {
      shell: true,
      input: value,
      encoding: 'utf8',
    });
    console.log(`${name} [${target}]: ${r.status === 0 ? 'OK' : `FAIL (exit ${r.status})`}`);
  }
}
