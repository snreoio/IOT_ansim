// 고정 안전점수 (0~100).
//   score = clamp(기본 - 범죄 감점 + CCTV 가산 + 보안등 가산 + 비상벨 가산 + 파출소 가산, 0, 100)
//   - 가산은 "가장 가까운 거리"(가까울수록 큼)와 "반경 안 개수"(많을수록 큼) 두 가지로 준다
//   - CCTV 는 보행 안전과 관계있는 목적(생활방범·어린이보호·다목적·차량방범·기타)만 센다 (cctv_safety view)
//   - crimePenalty = 자치구 범죄 감점 0~5 (app/lib/crime.ts, 경찰청 2025 강력·폭력범죄)
//                  + 범죄주의구간 감점 등급×0.8 (app/lib/crime-grid.ts, 생활안전지도 5대 범죄 밀도 1~10등급)
// 가중치는 서울 시가지 무작위 약 3,000곳의 실제 분포로 정했다 (scripts/calibrate-score.mjs)
//   반경 안 개수 분포: CCTV(150m) 중앙값 2·상위10% 11대 / 보안등(100m) 61% 지점이 0개·상위10% 26개
//   범죄 감점 평균: 자치구 1.6, 범죄주의구간 1.0 (65% 지점은 0)
//   → 만점 기준을 상위 10% 수준(CCTV 11대·보안등 25개)으로 두고 기본점수를 61 로 해서
//     낮 기준 하위10% 59 · 중앙값 68 · 상위10% 88 로 고르게 퍼지게 함 (100점에 몰리는 곳 없음)
//   시설 가산 최대 = CCTV 22 + 보안등 14 + 비상벨 3 + 파출소 3 = 42 (100 을 넘으면 100 으로 자름)
// 실시간 감점(야간·인적·조용함·날씨)은 realtime 쪽에서 이 점수에서 뺀다.
import type { SafetySummary } from '@/app/lib/safety';
import { RADIUS_M } from '@/app/lib/safety';

const BASE_SCORE = 61;

const CCTV_NEAREST_MAX_BONUS = 11;
const CCTV_DENSITY_CAP_COUNT = 11; // 시가지 상위 10%
const CCTV_DENSITY_MAX_BONUS = 11;

const LIGHT_NEAREST_MAX_BONUS = 7;
const LIGHT_DENSITY_CAP_COUNT = 25; // 시가지 상위 10% 근처
const LIGHT_DENSITY_MAX_BONUS = 7;

const POLICE_NEAREST_MAX_BONUS = 3;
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
