// 고정 안전점수 (0~100).
// 공식:
//   score = clamp(70 - 범죄 감점 + CCTV 가산 + 보안등 가산, 0, 100)
// 안심길에서 바꾼 점:
//   - 범죄주의구역(점 데이터)이 없어서 crimePenalty 는 자치구 범죄 통계로 나중에 채운다 (지금은 0)
//   - 파출소 접근성 가산
// 실시간 감점(야간·인적·날씨)은 realtime 쪽에서 이 점수에 더한다.
import type { SafetySummary } from '@/app/lib/safety';
import { RADIUS_M } from '@/app/lib/safety';

const BASE_SCORE = 70;

const CCTV_NEAREST_MAX_BONUS = 15;
const CCTV_DENSITY_CAP_COUNT = 6;
const CCTV_DENSITY_MAX_BONUS = 10;

const LIGHT_NEAREST_MAX_BONUS = 10;
const LIGHT_DENSITY_CAP_COUNT = 8;
const LIGHT_DENSITY_MAX_BONUS = 10;

const POLICE_NEAREST_MAX_BONUS = 5;
const BELL_NEAREST_MAX_BONUS = 3;

export type StaticScore = {
  score: number;
  crimePenalty: number;
  cctvBonus: number;
  lightBonus: number;
  policeBonus: number;
  bellBonus: number;
};

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

// 가까울수록 큰 가산 (반경 끝이면 0, 바로 옆이면 maxBonus)
function nearestBonus(nearest: number | null, radius: number, maxBonus: number) {
  if (nearest === null) return 0;
  return clamp((radius - nearest) / radius, 0, 1) * maxBonus;
}

// 반경 안 개수가 많을수록 큰 가산 (capCount 개 이상이면 최대)
function densityBonus(count: number, capCount: number, maxBonus: number) {
  return clamp(count / capCount, 0, 1) * maxBonus;
}

export function calculateStaticScore(s: SafetySummary, crimePenalty = 0): StaticScore {
  const cctvBonus =
    nearestBonus(s.cctv.nearestDistance, RADIUS_M.cctv, CCTV_NEAREST_MAX_BONUS) +
    densityBonus(s.cctv.count, CCTV_DENSITY_CAP_COUNT, CCTV_DENSITY_MAX_BONUS);
  const lightBonus =
    nearestBonus(s.securityLight.nearestDistance, RADIUS_M.securityLight, LIGHT_NEAREST_MAX_BONUS) +
    densityBonus(s.securityLight.count, LIGHT_DENSITY_CAP_COUNT, LIGHT_DENSITY_MAX_BONUS);
  const policeBonus = nearestBonus(s.police.nearestDistance, RADIUS_M.police, POLICE_NEAREST_MAX_BONUS);
  const bellBonus = nearestBonus(s.safetyBell.nearestDistance, RADIUS_M.safetyBell, BELL_NEAREST_MAX_BONUS);

  const raw = BASE_SCORE - crimePenalty + cctvBonus + lightBonus + policeBonus + bellBonus;
  return {
    score: Math.round(clamp(raw, 0, 100)),
    crimePenalty,
    cctvBonus,
    lightBonus,
    policeBonus,
    bellBonus,
  };
}
