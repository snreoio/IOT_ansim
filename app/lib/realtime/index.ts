// 실시간 감점: 고정 안전점수에서 "지금 이 시각"의 위험 요소를 뺀다.
//   야간   : 해 진 뒤 -7.2, 심야(23~5시) -12
//   인적   : 가까운 S-DoT 유동인구 센서의 최근 방문자 수가 적을수록 (밤에만, 야간 가중치를 곱함)
//   조용함 : 가까운 S-DoT 환경 센서의 소음이 낮을수록 = 주변에 사람·차가 없음 (밤에만)
//   어두움 : 가까운 S-DoT 환경 센서의 조도(lux)가 낮을수록 = 길이 어두움 (밤에만)
//   날씨   : 비·눈이 오면 시야와 노면이 나빠짐 (낮에도 적용)
// 각 항목은 데이터가 없으면(센서가 멀거나, 값이 오래됐거나, API 실패) 감점 0 으로 두고 이유를 남긴다.
//
// 지점 점수는 그 지점 하나로, 경로 점수는 경로 위 여러 지점(realtimeAlong)으로 계산한다.
import { ensureFreshSdot, nearestReadings, nearestSensorsByHour, type HourlySensor, type NearestSensor } from '@/app/lib/realtime/sdot';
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
// 조도: 서울 환경 센서 밤 23시 분포가 중앙값 0 · 상위 25% 5 · 상위 10% 22 lux
//   → 15 lux 이상이면 밝은 길(감점 0), 0 lux 에 가까울수록 최대 4점
const DARK_MAX = 4;
const DARK_BRIGHT_LUX = 15;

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
  dark: Factor<NearestSensor>;
  weather: Factor<Weather>;
  totalPenalty: number;
};

// 지금과 1시간 넘게 다른 시각을 물으면(예: "오늘 밤 11:30") 센서 값은 그 시간대의 최근 30일 평균으로 본다
function simulatedHour(now: Date) {
  const simulated = Math.abs(now.getTime() - Date.now()) > 60 * 60_000;
  return simulated ? new Date(now.getTime() + 9 * 3600_000).getUTCHours() : undefined;
}

const when = (s: NearestSensor) => (s.mode === 'hourly' ? `최근 30일 ${s.hour}시대 평균` : `${s.ageMinutes}분 전`);

type Reading = { value: number; usualValue: number | null };

// 인적: 그 센서의 하루 평균(최근 30일) 대비 얼마나 한산한지. 기록이 없으면 절대 기준(10분 40명)으로 판단
function peoplePenalty(s: Reading, nightWeight: number) {
  const emptiness = s.usualValue
    ? clamp01(1 - s.value / s.usualValue)
    : clamp01((PEOPLE_BUSY - s.value) / PEOPLE_BUSY);
  return PEOPLE_MAX * emptiness * nightWeight;
}

function quietPenalty(s: Reading, nightWeight: number) {
  return QUIET_MAX * clamp01((NOISE_LIVELY_DB - s.value) / (NOISE_LIVELY_DB - NOISE_QUIET_DB)) * nightWeight;
}

function darkPenalty(s: Reading, nightWeight: number) {
  return DARK_MAX * clamp01((DARK_BRIGHT_LUX - s.value) / DARK_BRIGHT_LUX) * nightWeight;
}

function nightFactor(night: NightState): Factor<NightState> {
  return {
    penalty: NIGHT_MAX * night.weight,
    available: true,
    note: `${night.kstTime} · ${night.label} (일몰 ${night.sunset})`,
    data: night,
  };
}

function weatherFactor(weather: Weather | null): Factor<Weather> {
  if (!weather) return { penalty: 0, available: false, note: '기상청 실황을 받지 못함', data: null };
  const snowy = weather.precipType.includes('눈');
  const wet = weather.precipType !== '없음';
  return {
    penalty: !wet ? 0 : (snowy ? 6 : 4) + (weather.rain1h >= 10 ? 2 : 0),
    available: true,
    note:
      `${weather.precipType === '없음' ? '강수 없음' : weather.precipType}` +
      (weather.rain1h ? ` ${weather.rain1h}mm` : '') +
      (weather.temperature !== null ? ` · ${weather.temperature}℃` : ''),
    data: weather,
  };
}

const total = (r: Omit<Realtime, 'totalPenalty'>): Realtime => ({
  ...r,
  totalPenalty: r.night.penalty + r.people.penalty + r.quiet.penalty + r.dark.penalty + r.weather.penalty,
});

// 센서 하나로 만든 감점 항목 (지점 점수용)
function sensorFactor(s: NearestSensor | null, penalty: (s: NearestSensor) => number, describe: (s: NearestSensor) => string, none: string): Factor<NearestSensor> {
  return !s
    ? { penalty: 0, available: false, note: none, data: null }
    : { penalty: penalty(s), available: true, note: `${Math.round(s.distanceM)}m 센서 · ${describe(s)} · ${when(s)}`, data: s };
}

/** 지점 하나의 실시간 감점 */
export async function realtimePenalties(lat: number, lng: number, now = new Date()): Promise<Realtime> {
  const night = nightState(now, lat, lng);
  const atHour = simulatedHour(now);
  if (atHour === undefined) await ensureFreshSdot(); // "지금"이면 센서 기록이 오래됐을 때 바로 수집
  const pt = [{ lat, lng }];
  const [[people], [noise], [illu], weather] = await Promise.all([
    nearestReadings('people', pt, PEOPLE_RADIUS_M, PEOPLE_MAX_AGE_MIN, atHour).catch(() => [null]),
    nearestReadings('env', pt, NOISE_RADIUS_M, NOISE_MAX_AGE_MIN, atHour).catch(() => [null]),
    nearestReadings('illu', pt, NOISE_RADIUS_M, NOISE_MAX_AGE_MIN, atHour).catch(() => [null]),
    currentWeather(lat, lng),
  ]);

  return total({
    night: nightFactor(night),
    people: sensorFactor(
      people,
      (s) => peoplePenalty(s, night.weight),
      (s) => `10분 ${Math.round(s.value)}명` + (s.usualValue ? ` (하루 평균 ${Math.round(s.usualValue)}명)` : ''),
      `반경 ${PEOPLE_RADIUS_M}m 안 유동인구 센서 없음`,
    ),
    quiet: sensorFactor(noise, (s) => quietPenalty(s, night.weight), (s) => `소음 ${Math.round(s.value)}dB`, `반경 ${NOISE_RADIUS_M}m 안 환경 센서 없음`),
    dark: sensorFactor(illu, (s) => darkPenalty(s, night.weight), (s) => `밝기 ${Math.round(s.value)}lux`, `반경 ${NOISE_RADIUS_M}m 안 조도 센서 없음`),
    weather: weatherFactor(weather),
  });
}

export type HourPenalty = {
  h: number; // 0~23 (그 시각 30분 기준)
  night: number;
  people: number;
  quiet: number;
  dark: number;
  weather: number;
  total: number;
};

/**
 * 시간 슬라이더용: 경로 위 지점들의 0~23시 실시간 감점을 한 번에 계산한다.
 * - 야간: 그 시각(오늘 날짜, 한국 시간 HH:30)의 일몰·심야 여부
 * - 인적·조용함·어두움: 지점마다 가장 가까운 센서의 "그 시간대 최근 30일 평균" (센서가 없는 지점은 0)
 * - 날씨: 지금 날씨를 모든 시간에 똑같이 적용 (예보가 아니라 실황이라서)
 */
export async function realtimeTimeline(points: { lat: number; lng: number }[], today = new Date()): Promise<HourPenalty[]> {
  const mid = points[Math.floor(points.length / 2)];
  const none = () => points.map(() => null);
  const [people, noise, illu, weather] = await Promise.all([
    nearestSensorsByHour('people', points, PEOPLE_RADIUS_M).catch(none),
    nearestSensorsByHour('env', points, NOISE_RADIUS_M).catch(none),
    nearestSensorsByHour('illu', points, NOISE_RADIUS_M).catch(none),
    currentWeather(mid.lat, mid.lng),
  ]);
  const weatherPenalty = weatherFactor(weather).penalty;
  const ymd = new Date(today.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
  const avgOver = (list: (HourlySensor | null)[], h: number, f: (r: Reading) => number) =>
    list.reduce((a, s) => {
      const v = s?.byHour[h];
      return a + (s && v !== null && v !== undefined ? f({ value: v, usualValue: s.usualValue }) : 0);
    }, 0) / list.length;

  return Array.from({ length: 24 }, (_, h) => {
    const at = new Date(`${ymd}T${String(h).padStart(2, '0')}:30:00+09:00`);
    const w = nightState(at, mid.lat, mid.lng).weight;
    const night = NIGHT_MAX * w;
    const p = avgOver(people, h, (r) => peoplePenalty(r, w));
    const q = avgOver(noise, h, (r) => quietPenalty(r, w));
    const d = avgOver(illu, h, (r) => darkPenalty(r, w));
    const r1 = (v: number) => Math.round(v * 10) / 10;
    return { h, night: r1(night), people: r1(p), quiet: r1(q), dark: r1(d), weather: weatherPenalty, total: r1(night + p + q + d + weatherPenalty) };
  });
}

/**
 * 경로 위 여러 지점(points, 보통 200m 간격)의 실시간 감점.
 * - 야간·날씨는 경로 어디서나 같으므로 가운데 지점 기준 한 번
 * - 인적·조용함·어두움은 지점마다 가장 가까운 센서로 감점을 구해 평균. 센서가 닿지 않는 지점은 0 으로 넣는다
 *   (= 센서가 닿는 구간 비율만큼만 감점 → 조용하고 어두운 골목을 많이 지나는 경로일수록 더 깎임)
 */
export async function realtimeAlong(points: { lat: number; lng: number }[], now = new Date()): Promise<Realtime> {
  const mid = points[Math.floor(points.length / 2)];
  const night = nightState(now, mid.lat, mid.lng);
  const atHour = simulatedHour(now);
  if (atHour === undefined) await ensureFreshSdot(); // "지금"이면 센서 기록이 오래됐을 때 바로 수집
  const none = () => points.map(() => null);
  const [people, noise, illu, weather] = await Promise.all([
    nearestReadings('people', points, PEOPLE_RADIUS_M, PEOPLE_MAX_AGE_MIN, atHour).catch(none),
    nearestReadings('env', points, NOISE_RADIUS_M, NOISE_MAX_AGE_MIN, atHour).catch(none),
    nearestReadings('illu', points, NOISE_RADIUS_M, NOISE_MAX_AGE_MIN, atHour).catch(none),
    currentWeather(mid.lat, mid.lng),
  ]);

  const along = (
    list: (NearestSensor | null)[],
    penaltyOf: (s: NearestSensor) => number,
    describe: (hit: NearestSensor[]) => string,
    noneNote: string,
  ): Factor<NearestSensor> => {
    const hit = list.filter((s): s is NearestSensor => s !== null);
    if (hit.length === 0) return { penalty: 0, available: false, note: noneNote, data: null };
    const penalty = list.reduce((a, s) => a + (s ? penaltyOf(s) : 0), 0) / list.length;
    const sensors = new Set(hit.map((s) => s.serial)).size;
    const coverage = Math.round((100 * hit.length) / list.length);
    return { penalty, available: true, note: `센서 ${sensors}대 · 경로의 ${coverage}% 구간 · ${describe(hit)}`, data: null };
  };
  const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

  const peopleFactor = along(
    people,
    (s) => peoplePenalty(s, night.weight),
    (hit) => {
      const withUsual = hit.filter((s) => s.usualValue);
      return (
        `평균 10분 ${Math.round(avg(hit.map((s) => s.value)))}명` +
        (withUsual.length ? ` (하루 평균의 ${Math.round(100 * avg(withUsual.map((s) => s.value / s.usualValue!)))}%)` : '') +
        ` · ${when(hit[0])}`
      );
    },
    `경로 ${PEOPLE_RADIUS_M}m 안 유동인구 센서 없음`,
  );
  const quietFactor = along(
    noise,
    (s) => quietPenalty(s, night.weight),
    (hit) => `평균 소음 ${Math.round(avg(hit.map((s) => s.value)))}dB · ${when(hit[0])}`,
    `경로 ${NOISE_RADIUS_M}m 안 환경 센서 없음`,
  );
  const darkFactor = along(
    illu,
    (s) => darkPenalty(s, night.weight),
    (hit) => `평균 밝기 ${Math.round(avg(hit.map((s) => s.value)))}lux · ${when(hit[0])}`,
    `경로 ${NOISE_RADIUS_M}m 안 조도 센서 없음`,
  );

  return total({ night: nightFactor(night), people: peopleFactor, quiet: quietFactor, dark: darkFactor, weather: weatherFactor(weather) });
}
