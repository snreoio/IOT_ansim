// 지금이 낮인지, 해 진 뒤인지, 심야인지 판단한다 (한국 시간 기준).
// 일출·일몰은 NOAA 의 간단한 태양 위치 공식으로 계산한다 (오차 몇 분 수준이라 감점 판단에는 충분).

const KST_OFFSET_MIN = 9 * 60;
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

/** 한국 시간 기준 날짜의 일출·일몰 시각(자정부터의 분). */
export function sunTimesKst(date: Date, lat: number, lng: number) {
  const kst = new Date(date.getTime() + KST_OFFSET_MIN * 60_000);
  const start = Date.UTC(kst.getUTCFullYear(), 0, 0);
  const dayOfYear = Math.floor((Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate()) - start) / 86_400_000);

  const gamma = ((2 * Math.PI) / 365) * (dayOfYear - 1);
  const eqTime =
    229.18 *
    (0.000075 + 0.001868 * Math.cos(gamma) - 0.032077 * Math.sin(gamma) -
      0.014615 * Math.cos(2 * gamma) - 0.040849 * Math.sin(2 * gamma));
  const decl =
    0.006918 - 0.399912 * Math.cos(gamma) + 0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) + 0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) + 0.00148 * Math.sin(3 * gamma);
  // 해가 지평선 아래 0.833도일 때(대기 굴절 보정)를 일출·일몰로 본다
  const ha = deg(Math.acos(Math.cos(rad(90.833)) / (Math.cos(rad(lat)) * Math.cos(decl)) - Math.tan(rad(lat)) * Math.tan(decl)));
  const sunriseUtc = 720 - 4 * (lng + ha) - eqTime;
  const sunsetUtc = 720 - 4 * (lng - ha) - eqTime;
  return { sunriseMin: sunriseUtc + KST_OFFSET_MIN, sunsetMin: sunsetUtc + KST_OFFSET_MIN };
}

export type NightState = {
  phase: 'day' | 'evening' | 'late_night';
  label: string;
  kstTime: string; // "HH:MM"
  sunset: string;
  sunrise: string;
  /** 0(낮) ~ 1(심야). 인적·소음 감점의 크기에도 곱해진다. */
  weight: number;
};

const hhmm = (min: number) => {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

/** 심야: 23시~5시. 저녁: 일몰 후 ~ 23시, 그리고 5시 ~ 일출 */
export function nightState(date: Date, lat: number, lng: number): NightState {
  const { sunriseMin, sunsetMin } = sunTimesKst(date, lat, lng);
  const kst = new Date(date.getTime() + KST_OFFSET_MIN * 60_000);
  const now = kst.getUTCHours() * 60 + kst.getUTCMinutes();
  const base = { kstTime: hhmm(now), sunset: hhmm(sunsetMin), sunrise: hhmm(sunriseMin) };

  if (now >= 23 * 60 || now < 5 * 60) return { ...base, phase: 'late_night', label: '심야', weight: 1 };
  if (now >= sunsetMin || now < sunriseMin) return { ...base, phase: 'evening', label: '해 진 뒤', weight: 0.6 };
  return { ...base, phase: 'day', label: '낮', weight: 0 };
}
