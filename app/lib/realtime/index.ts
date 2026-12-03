// 실시간 감점: 고정 안전점수에서 "지금 이 시각"의 위험 요소를 뺀다.
//   야간   : 해 진 뒤 -7.2, 심야(23~5시) -12
//   인적   : 가까운 S-DoT 유동인구 센서의 최근 방문자 수가 적을수록 (밤에만, 야간 가중치를 곱함)
//   조용함 : 가까운 S-DoT 환경 센서의 소음이 낮을수록 = 주변에 사람·차가 없음 (밤에만)
//   날씨   : 비·눈이 오면 시야와 노면이 나빠짐 (낮에도 적용)
// 각 항목은 데이터가 없으면(센서가 멀거나, 값이 오래됐거나, API 실패) 감점 0 으로 두고 이유를 남긴다.
import { nearestReading, type NearestSensor } from '@/app/lib/realtime/sdot';
import { nightState, type NightState } from '@/app/lib/realtime/night';
import { currentWeather, type Weather } from '@/app/lib/realtime/weather';

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

const NIGHT_MAX = 12;
const PEOPLE_MAX = 10;
const PEOPLE_RADIUS_M = 500;
const PEOPLE_MAX_AGE_MIN = 90; // 10분 단위 센서 → 1시간 반보다 오래된 값은 버림
const PEOPLE_BUSY = 40; // 10분에 40명 이상이면 "사람 많음"
const QUIET_MAX = 6;
const NOISE_RADIUS_M = 600; // 환경 센서 간격이 평균 700m 정도라 300m 로는 못 찾는 곳이 많음
const NOISE_MAX_AGE_MIN = 150; // 1시간 단위 센서 (+ 적재 지연)
const NOISE_LIVELY_DB = 55; // 55dB 이상이면 주변이 붐빔, 40dB 이하면 매우 조용
const NOISE_QUIET_DB = 40;

export type Factor<T> = {
  penalty: number;
  available: boolean;
  note: string; // 화면에 보여줄 한 줄 설명
  data: T | null;
};

export type Realtime = {
  night: Factor<NightState>;
  people: Factor<NearestSensor>;
  quiet: Factor<NearestSensor>;
  weather: Factor<Weather>;
  totalPenalty: number;
};

export async function realtimePenalties(lat: number, lng: number, now = new Date()): Promise<Realtime> {
  const night = nightState(now, lat, lng);
  // 지금과 1시간 넘게 다른 시각을 물으면(예: "오늘 밤 11:30") 센서 값은 그 시간대의 최근 7일 평균으로 본다
  const simulated = Math.abs(now.getTime() - Date.now()) > 60 * 60_000;
  const atHour = simulated ? new Date(now.getTime() + 9 * 3600_000).getUTCHours() : undefined;
  const [people, noise, weather] = await Promise.all([
    nearestReading('people', lat, lng, PEOPLE_RADIUS_M, PEOPLE_MAX_AGE_MIN, atHour).catch(() => null),
    nearestReading('env', lat, lng, NOISE_RADIUS_M, NOISE_MAX_AGE_MIN, atHour).catch(() => null),
    currentWeather(lat, lng),
  ]);
  const when = (s: NearestSensor) =>
    s.mode === 'hourly' ? `최근 7일 ${s.hour}시대 평균` : `${s.ageMinutes}분 전`;

  const nightFactor: Factor<NightState> = {
    penalty: NIGHT_MAX * night.weight,
    available: true,
    note: `${night.kstTime} · ${night.label} (일몰 ${night.sunset})`,
    data: night,
  };

  // 인적: 그 센서의 하루 평균(최근 7일) 대비 얼마나 한산한지. 기록이 없으면 절대 기준(10분 40명)으로 판단
  let peopleFactor: Factor<NearestSensor>;
  if (!people) {
    peopleFactor = { penalty: 0, available: false, note: `반경 ${PEOPLE_RADIUS_M}m 안 유동인구 센서 없음`, data: null };
  } else {
    const emptiness = people.usualValue
      ? clamp01(1 - people.value / people.usualValue)
      : clamp01((PEOPLE_BUSY - people.value) / PEOPLE_BUSY);
    peopleFactor = {
      penalty: PEOPLE_MAX * emptiness * night.weight,
      available: true,
      note:
        `${Math.round(people.distanceM)}m 센서 · 10분 ${Math.round(people.value)}명` +
        (people.usualValue ? ` (하루 평균 ${Math.round(people.usualValue)}명)` : '') +
        ` · ${when(people)}`,
      data: people,
    };
  }

  let quietFactor: Factor<NearestSensor>;
  if (!noise) {
    quietFactor = { penalty: 0, available: false, note: `반경 ${NOISE_RADIUS_M}m 안 환경 센서 없음`, data: null };
  } else {
    const quietness = clamp01((NOISE_LIVELY_DB - noise.value) / (NOISE_LIVELY_DB - NOISE_QUIET_DB));
    quietFactor = {
      penalty: QUIET_MAX * quietness * night.weight,
      available: true,
      note: `${Math.round(noise.distanceM)}m 센서 · 소음 ${Math.round(noise.value)}dB · ${when(noise)}`,
      data: noise,
    };
  }

  let weatherFactor: Factor<Weather>;
  if (!weather) {
    weatherFactor = { penalty: 0, available: false, note: '기상청 실황을 받지 못함', data: null };
  } else {
    const snowy = weather.precipType.includes('눈');
    const wet = weather.precipType !== '없음';
    const penalty = !wet ? 0 : (snowy ? 6 : 4) + (weather.rain1h >= 10 ? 2 : 0);
    weatherFactor = {
      penalty,
      available: true,
      note: `${weather.precipType === '없음' ? '강수 없음' : weather.precipType}` +
        (weather.rain1h ? ` ${weather.rain1h}mm` : '') +
        (weather.temperature !== null ? ` · ${weather.temperature}℃` : ''),
      data: weather,
    };
  }

  const totalPenalty = nightFactor.penalty + peopleFactor.penalty + quietFactor.penalty + weatherFactor.penalty;
  return { night: nightFactor, people: peopleFactor, quiet: quietFactor, weather: weatherFactor, totalPenalty };
}
