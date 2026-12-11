// 서울 S-DoT(도시데이터 센서) 실시간 값 수집과 조회.
// - 유동인구 센서(sDoTPeople): 10분마다 방문자 수. 서울 약 100곳
// - 환경 센서(sDoTEnv): 1시간마다 소음·조도 등. 서울 약 1,100곳
// 열린데이터광장 API 는 최신 값부터 내려주므로 앞쪽 몇 페이지만 받으면 "지금" 값이 된다.
import { sql } from '@/app/lib/db';

type PeopleRow = { SERIAL: string; SENSING_TIME: string; VISITOR_COUNT: string };
type EnvRow = { SERIAL: string; SENSING_TIME: string; AVG_NOISE: string; AVG_INTE_ILLU: string };

// "2026-12-03_11:48:00" (한국 시간) → "2026-12-03 11:48:00"
// 가끔 "2026-12-02_23-08-03" 처럼 시각이 하이픈으로 오는 행이 있어서 둘 다 받고, 형식이 다르면 null (버림)
const toTimestamp = (t: string) => {
  const m = t.match(/^(\d{4}-\d{2}-\d{2})[_ T](\d{2})[:-](\d{2})[:-](\d{2})/);
  return m ? `${m[1]} ${m[2]}:${m[3]}:${m[4]}` : null;
};
const num = (v: string | undefined) => (v === undefined || v.trim() === '' ? null : Number(v));

async function fetchSeoul<T>(key: string, service: string, from: number, to: number): Promise<T[]> {
  const res = await fetch(`http://openapi.seoul.go.kr:8088/${key}/json/${service}/${from}/${to}/`, {
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`${service} HTTP ${res.status}`);
  const body = await res.json();
  const result = body[service];
  if (!result) throw new Error(`${service}: ${body.RESULT?.MESSAGE ?? '응답 형식 오류'}`);
  return result.row as T[];
}

// API 는 최신 값부터 1,000행씩 내려주고 약 2주치를 보관한다.
// 수집할 때 DB 에 있는 마지막 시각까지 거슬러 올라가며 받으므로, 예약 실행이 몇 시간 건너뛰어도 빈 시간대가 생기지 않는다.
//   유동인구: 1,000행 ≈ 1.5시간 분량,  환경: 1,000행 ≈ 1시간 분량
const PAGE = 1000;
const OVERLAP_MIN = 30; // 마지막 기록보다 조금 더 거슬러 받음 (늦게 올라온 값 대비)

async function fetchSince<T extends { SENSING_TIME: string }>(
  key: string,
  service: string,
  since: string | null,
  maxPages: number,
): Promise<T[]> {
  const all: T[] = [];
  for (let p = 0; p < maxPages; p += 3) {
    // 3페이지씩 동시에
    const pages = await Promise.all(
      [0, 1, 2]
        .filter((k) => p + k < maxPages)
        .map((k) => fetchSeoul<T>(key, service, (p + k) * PAGE + 1, (p + k + 1) * PAGE).catch(() => [] as T[])),
    );
    const rows = pages.flat();
    all.push(...rows);
    if (rows.length === 0) break; // 보관 기간 끝
    const oldest = rows.reduce((m, r) => (r.SENSING_TIME < m ? r.SENSING_TIME : m), rows[0].SENSING_TIME);
    if (since && (toTimestamp(oldest) ?? '') <= since) break; // DB 에 있는 시각까지 닿음
  }
  return all;
}

/**
 * S-DoT 값을 받아 sdot_reading 에 넣는다 (이미 있는 값은 건너뜀).
 * maxPages: 서비스마다 최대 몇 페이지까지 거슬러 갈지. 예약 실행은 넉넉히, 화면 요청 중 수집은 조금만.
 */
export async function collectSdot({ peoplePages = 40, envPages = 80 } = {}) {
  const peopleKey = process.env.SEOUL_OPENAPI_KEY!;
  const envKey = process.env.SEOUL_SDOT_ENV_KEY!;

  // DB 에 있는 마지막 시각 (종류별) − 여유 30분
  const [last] = await sql<{ people: string | null; env: string | null }[]>`
    SELECT
      to_char(MAX(sensed_at) FILTER (WHERE visitor_count IS NOT NULL) - make_interval(mins => ${OVERLAP_MIN}), 'YYYY-MM-DD HH24:MI:SS') AS people,
      to_char(MAX(sensed_at) FILTER (WHERE avg_noise IS NOT NULL OR avg_illu IS NOT NULL) - make_interval(mins => ${OVERLAP_MIN}), 'YYYY-MM-DD HH24:MI:SS') AS env
    FROM sdot_reading
    WHERE sensed_at > (now() AT TIME ZONE 'Asia/Seoul') - interval '20 days'`;

  const [people, env] = await Promise.all([
    fetchSince<PeopleRow>(peopleKey, 'sDoTPeople', last?.people ?? null, peoplePages),
    fetchSince<EnvRow>(envKey, 'sDoTEnv', last?.env ?? null, envPages),
  ]);

  const rows = [
    ...people.map((r) => ({
      serial: r.SERIAL,
      sensed_at: toTimestamp(r.SENSING_TIME),
      avg_noise: null as number | null,
      avg_illu: null as number | null,
      visitor_count: num(r.VISITOR_COUNT),
    })),
    ...env.map((r) => ({
      serial: r.SERIAL,
      sensed_at: toTimestamp(r.SENSING_TIME),
      avg_noise: num(r.AVG_NOISE),
      avg_illu: num(r.AVG_INTE_ILLU),
      visitor_count: null as number | null,
    })),
  ];

  // 시각 형식이 이상한 행은 버리고, 같은 (센서, 시각) 이 두 번 오면 하나만
  const valid = rows.filter((r): r is typeof r & { sensed_at: string } => r.sensed_at !== null);
  const unique = [...new Map(valid.map((r) => [`${r.serial}|${r.sensed_at}`, r])).values()];
  let inserted = 0;
  for (let i = 0; i < unique.length; i += 1000) {
    const chunk = unique.slice(i, i + 1000);
    const result = await sql`
      INSERT INTO sdot_reading ${sql(chunk, 'serial', 'sensed_at', 'avg_noise', 'avg_illu', 'visitor_count')}
      ON CONFLICT (serial, sensed_at) DO NOTHING`;
    inserted += result.count;
  }
  const latest = (list: { SENSING_TIME: string }[]) =>
    list.reduce((m, r) => (r.SENSING_TIME > m ? r.SENSING_TIME : m), '');
  return {
    received: unique.length,
    inserted,
    latestPeople: latest(people),
    latestEnv: latest(env),
  };
}

// ── 필요할 때 바로 수집 ─────────────────────────────────────────────────
// GitHub Actions 예약 실행(30분마다)은 실제로는 하루 2~3번밖에 안 돌 때가 많다.
// 그래서 "지금" 점수를 계산할 때 DB 의 최신 기록이 FRESH_MIN 분보다 오래됐으면 그 자리에서 수집한다.
// (같은 서버 인스턴스에서 1분에 한 번만 확인, 수집 중이면 그 수집을 같이 기다림, 최대 6초)
const FRESH_MIN = 20;
let lastCheckAt = 0;
let refreshing: Promise<void> | null = null;

export async function ensureFreshSdot(): Promise<void> {
  if (refreshing) return waitAtMost(refreshing, 6000);
  if (Date.now() - lastCheckAt < 60_000) return;
  lastCheckAt = Date.now();
  try {
    const [row] = await sql<{ age: number | null }[]>`
      SELECT EXTRACT(EPOCH FROM ((now() AT TIME ZONE 'Asia/Seoul') - MAX(sensed_at))) / 60 AS age
      FROM sdot_reading WHERE sensed_at > (now() AT TIME ZONE 'Asia/Seoul') - interval '1 day'`;
    if (row?.age !== null && row?.age !== undefined && Number(row.age) < FRESH_MIN) return;
  } catch {
    return;
  }
  // 화면 요청 중에는 최근 몇 시간만 (빈 시간대 채우기는 예약 실행이 맡음)
  refreshing = collectSdot({ peoplePages: 3, envPages: 3 })
    .then(() => undefined)
    .catch((e) => console.error('on-demand collect error:', e))
    .finally(() => {
      refreshing = null;
    });
  return waitAtMost(refreshing, 6000);
}

const waitAtMost = (p: Promise<void>, ms: number) =>
  Promise.race([p, new Promise<void>((r) => setTimeout(r, ms))]);

export type NearestSensor = {
  serial: string;
  distanceM: number;
  /** 'live' = 최신 측정값, 'hourly' = 지정한 시각과 같은 시간대의 최근 30일 평균 */
  mode: 'live' | 'hourly';
  sensedAt: string | null; // live: 측정 시각 (한국 시간)
  ageMinutes: number | null; // live: 측정 후 지난 분
  hour: number | null; // hourly: 몇 시대 평균인지 (0~23)
  value: number;
  /** 같은 센서의 최근 30일 전체 평균 (하루 평균). 기록이 없으면 null */
  usualValue: number | null;
};

// 수집이 몇 시간씩 비는 날이 있어 7일로는 빈 시간대(예: 23시)가 생김 → 30일 평균으로 넉넉하게
const HISTORY_DAYS = 30;

// 어떤 값을 볼지: people = 유동인구 센서의 방문자 수, env = 환경 센서의 소음(dB), illu = 환경 센서의 조도(lux)
export type SensorValue = 'people' | 'env' | 'illu';
const sensorKind = (k: SensorValue) => (k === 'people' ? 'people' : 'env');
const valueColumn = (k: SensorValue) =>
  k === 'people' ? sql`r.visitor_count` : k === 'illu' ? sql`r.avg_illu` : sql`r.avg_noise`;

export type HourlySensor = {
  serial: string;
  distanceM: number;
  usualValue: number | null; // 최근 30일 전체 평균
  byHour: (number | null)[]; // 0~23시 각 시간대의 최근 30일 평균
};

/**
 * 시간 슬라이더용: 좌표마다 가장 가까운 센서(최근 30일 기록이 있는 것)와 그 센서의 0~23시 시간대별 평균.
 * 센서 찾기 1번 + 시간대 평균 1번, 쿼리 두 번으로 끝난다.
 */
export async function nearestSensorsByHour(
  kind: SensorValue,
  points: { lat: number; lng: number }[],
  radiusM: number,
): Promise<(HourlySensor | null)[]> {
  if (points.length === 0) return [];
  const pts = JSON.stringify(points.map((p, i) => [i, p.lat, p.lng]));
  const valueCol = valueColumn(kind);
  const since = sql`(now() AT TIME ZONE 'Asia/Seoul') - make_interval(days => ${HISTORY_DAYS})`;

  const nearest = await sql<{ i: number; serial: string | null; dist: number | null }[]>`
    WITH p AS (
      SELECT (e->>0)::int AS i, ST_SetSRID(ST_MakePoint((e->>2)::float8, (e->>1)::float8), 4326)::geography AS g
      FROM jsonb_array_elements((${pts}::text)::jsonb) AS e
    ),
    cand AS (
      SELECT s.serial, s.geom FROM sdot_sensor s
      WHERE s.kind = ${sensorKind(kind)}
        AND EXISTS (SELECT 1 FROM p WHERE ST_DWithin(s.geom::geography, p.g, ${radiusM}))
        AND EXISTS (SELECT 1 FROM sdot_reading r WHERE r.serial = s.serial AND ${valueCol} IS NOT NULL AND r.sensed_at > ${since})
    )
    SELECT p.i, n.serial, n.dist FROM p
    LEFT JOIN LATERAL (
      SELECT c.serial, ST_Distance(c.geom::geography, p.g) AS dist FROM cand c
      WHERE ST_DWithin(c.geom::geography, p.g, ${radiusM}) ORDER BY dist LIMIT 1
    ) n ON true
    ORDER BY p.i`;

  const serials = [...new Set(nearest.map((n) => n.serial).filter((s): s is string => !!s))];
  const stats = new Map<string, { usual: number | null; byHour: (number | null)[] }>();
  if (serials.length) {
    const rows = await sql<{ serial: string; h: number | null; v: number }[]>`
      SELECT r.serial, EXTRACT(HOUR FROM r.sensed_at)::int AS h, AVG(${valueCol})::float AS v
      FROM sdot_reading r
      WHERE r.serial IN ${sql(serials)} AND ${valueCol} IS NOT NULL AND r.sensed_at > ${since}
      GROUP BY GROUPING SETS ((r.serial, EXTRACT(HOUR FROM r.sensed_at)), (r.serial))`;
    for (const s of serials) stats.set(s, { usual: null, byHour: new Array(24).fill(null) });
    for (const row of rows) {
      const st = stats.get(row.serial)!;
      if (row.h === null) st.usual = Number(row.v);
      else st.byHour[row.h] = Number(row.v);
    }
  }
  return nearest.map((n) =>
    n.serial === null
      ? null
      : { serial: n.serial, distanceM: Number(n.dist), usualValue: stats.get(n.serial)?.usual ?? null, byHour: stats.get(n.serial)?.byHour ?? [] },
  );
}

/**
 * 여러 좌표 각각의 "값이 있는 가장 가까운 센서"를 쿼리 한 번에 찾는다. kind = 'people' 이면 방문자 수, 'env' 면 소음(dB).
 * - atHour 가 없으면: 최신 측정값 (maxAgeMin 보다 오래된 값은 쓰지 않음)
 * - atHour(0~23, 한국 시간)가 있으면: 그 시간대의 최근 30일 평균 ("오늘 밤 11시 반이라면?" 시뮬레이션)
 * usualValue 는 그 센서의 최근 30일 하루 평균 → 지금(또는 그 시간대)이 평소보다 한산한지 비교에 쓴다.
 * 반경 안에 값 있는 센서가 없으면 그 좌표는 null.
 */
export async function nearestReadings(
  kind: SensorValue,
  points: { lat: number; lng: number }[],
  radiusM: number,
  maxAgeMin: number,
  atHour?: number,
): Promise<(NearestSensor | null)[]> {
  if (points.length === 0) return [];
  const pts = JSON.stringify(points.map((p, i) => [i, p.lat, p.lng]));
  const valueCol = valueColumn(kind);
  // sensed_at 은 한국 시간 그대로 저장돼 있으므로 "지금"도 한국 시간으로 비교
  const nowKst = sql`(now() AT TIME ZONE 'Asia/Seoul')`;
  const since = sql`${nowKst} - make_interval(days => ${HISTORY_DAYS})`;

  // 센서별 값: 최신값 또는 그 시간대 평균
  const values =
    atHour === undefined
      ? sql`
          SELECT DISTINCT ON (c.serial) c.serial, c.geom, r.sensed_at, ${valueCol} AS value
          FROM cand c JOIN sdot_reading r ON r.serial = c.serial
          WHERE ${valueCol} IS NOT NULL AND r.sensed_at > ${nowKst} - make_interval(mins => ${maxAgeMin})
          ORDER BY c.serial, r.sensed_at DESC`
      : sql`
          SELECT c.serial, c.geom, NULL::timestamp AS sensed_at, AVG(${valueCol}) AS value
          FROM cand c JOIN sdot_reading r ON r.serial = c.serial
          WHERE ${valueCol} IS NOT NULL AND r.sensed_at > ${since} AND EXTRACT(HOUR FROM r.sensed_at) = ${atHour}
          GROUP BY c.serial, c.geom`;

  type Row = { i: number; serial: string | null; dist: number | null; sensed_at: string | null; age_min: number | null; value: number | null; usual: number | null };
  const rows = await sql<Row[]>`
    WITH p AS (
      SELECT (e->>0)::int AS i, ST_SetSRID(ST_MakePoint((e->>2)::float8, (e->>1)::float8), 4326)::geography AS g
      FROM jsonb_array_elements((${pts}::text)::jsonb) AS e
    ),
    cand AS (
      SELECT s.serial, s.geom FROM sdot_sensor s
      WHERE s.kind = ${sensorKind(kind)} AND EXISTS (SELECT 1 FROM p WHERE ST_DWithin(s.geom::geography, p.g, ${radiusM}))
    ),
    v AS (${values}),
    u AS (
      SELECT v.*, (SELECT AVG(${valueCol}) FROM sdot_reading r
                   WHERE r.serial = v.serial AND ${valueCol} IS NOT NULL AND r.sensed_at > ${since}) AS usual
      FROM v
    )
    SELECT p.i, n.serial, n.dist, to_char(n.sensed_at, 'YYYY-MM-DD HH24:MI:SS') AS sensed_at,
           EXTRACT(EPOCH FROM (${nowKst} - n.sensed_at)) / 60 AS age_min, n.value, n.usual
    FROM p
    LEFT JOIN LATERAL (
      SELECT u.serial, ST_Distance(u.geom::geography, p.g) AS dist, u.sensed_at, u.value, u.usual
      FROM u WHERE ST_DWithin(u.geom::geography, p.g, ${radiusM})
      ORDER BY dist LIMIT 1
    ) n ON true
    ORDER BY p.i`;

  return rows.map((row) =>
    row.serial === null
      ? null
      : {
          serial: row.serial,
          distanceM: Number(row.dist),
          mode: atHour === undefined ? 'live' : 'hourly',
          sensedAt: row.sensed_at,
          ageMinutes: row.age_min === null ? null : Math.round(Number(row.age_min)),
          hour: atHour ?? null,
          value: Number(row.value),
          usualValue: row.usual === null ? null : Number(row.usual),
        },
  );
}
