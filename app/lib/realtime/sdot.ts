// 서울 S-DoT(도시데이터 센서) 실시간 값 수집과 조회.
// - 유동인구 센서(sDoTPeople): 10분마다 방문자 수. 서울 약 100곳
// - 환경 센서(sDoTEnv): 1시간마다 소음·조도 등. 서울 약 1,100곳
// 열린데이터광장 API 는 최신 값부터 내려주므로 앞쪽 몇 페이지만 받으면 "지금" 값이 된다.
import { sql } from '@/app/lib/db';

type PeopleRow = { SERIAL: string; SENSING_TIME: string; VISITOR_COUNT: string };
type EnvRow = { SERIAL: string; SENSING_TIME: string; AVG_NOISE: string; AVG_INTE_ILLU: string };

// "2026-12-03_11:48:00" (한국 시간) → "2026-12-03 11:48:00"
const toTimestamp = (t: string) => t.replace('_', ' ');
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

/** 최신 S-DoT 값을 받아 sdot_reading 에 넣는다 (이미 있는 값은 건너뜀). */
export async function collectSdot() {
  const peopleKey = process.env.SEOUL_OPENAPI_KEY!;
  const envKey = process.env.SEOUL_SDOT_ENV_KEY!;

  const [people, env1, env2] = await Promise.all([
    fetchSeoul<PeopleRow>(peopleKey, 'sDoTPeople', 1, 1000), // 약 100개 센서 × 10분 → 1시간 반 분량
    fetchSeoul<EnvRow>(envKey, 'sDoTEnv', 1, 1000), // 약 1,100개 센서 × 1시간 → 최신 1시간 분량
    fetchSeoul<EnvRow>(envKey, 'sDoTEnv', 1001, 2000),
  ]);

  const rows = [
    ...people.map((r) => ({
      serial: r.SERIAL,
      sensed_at: toTimestamp(r.SENSING_TIME),
      avg_noise: null as number | null,
      avg_illu: null as number | null,
      visitor_count: num(r.VISITOR_COUNT),
    })),
    ...[...env1, ...env2].map((r) => ({
      serial: r.SERIAL,
      sensed_at: toTimestamp(r.SENSING_TIME),
      avg_noise: num(r.AVG_NOISE),
      avg_illu: num(r.AVG_INTE_ILLU),
      visitor_count: null as number | null,
    })),
  ];

  // 같은 (센서, 시각) 이 두 번 오면 하나만
  const unique = [...new Map(rows.map((r) => [`${r.serial}|${r.sensed_at}`, r])).values()];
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
    latestEnv: latest([...env1, ...env2]),
  };
}

export type NearestSensor = {
  serial: string;
  distanceM: number;
  sensedAt: string; // 한국 시간 "YYYY-MM-DD HH:MM:SS"
  ageMinutes: number; // 측정 후 지난 시간
  value: number;
  usualValue: number | null; // 같은 센서의 같은 시간대 평균 (쌓인 기록이 있을 때)
};

/**
 * 좌표 주변 가장 가까운 센서의 최신 값.
 * kind = 'people' 이면 방문자 수, 'env' 면 소음(dB). maxAgeMin 보다 오래된 값은 쓰지 않는다.
 */
export async function nearestReading(
  kind: 'people' | 'env',
  lat: number,
  lng: number,
  radiusM: number,
  maxAgeMin: number,
): Promise<NearestSensor | null> {
  const point = sql`ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography`;
  const valueCol = kind === 'people' ? sql`r.visitor_count` : sql`r.avg_noise`;
  // sensed_at 은 한국 시간 그대로 저장돼 있으므로 "지금"도 한국 시간으로 비교
  const nowKst = sql`(now() AT TIME ZONE 'Asia/Seoul')`;
  const [row] = await sql<
    { serial: string; dist: number; sensed_at: string; age_min: number; value: number; usual: number | null }[]
  >`
    WITH nearby AS (
      SELECT s.serial, ST_Distance(s.geom::geography, ${point}) AS dist
      FROM sdot_sensor s
      WHERE s.kind = ${kind} AND ST_DWithin(s.geom::geography, ${point}, ${radiusM})
    ),
    latest AS (
      SELECT DISTINCT ON (n.serial) n.serial, n.dist, r.sensed_at, ${valueCol} AS value
      FROM nearby n JOIN sdot_reading r ON r.serial = n.serial
      WHERE ${valueCol} IS NOT NULL AND r.sensed_at > ${nowKst} - make_interval(mins => ${maxAgeMin})
      ORDER BY n.serial, r.sensed_at DESC
    )
    SELECT l.serial, l.dist, to_char(l.sensed_at, 'YYYY-MM-DD HH24:MI:SS') AS sensed_at,
           EXTRACT(EPOCH FROM (${nowKst} - l.sensed_at)) / 60 AS age_min,
           l.value,
           (SELECT AVG(${valueCol}) FROM sdot_reading r
             WHERE r.serial = l.serial AND ${valueCol} IS NOT NULL
               AND EXTRACT(HOUR FROM r.sensed_at) = EXTRACT(HOUR FROM l.sensed_at)
               AND r.sensed_at < l.sensed_at - interval '1 day') AS usual
    FROM latest l
    ORDER BY l.dist
    LIMIT 1`;
  if (!row) return null;
  return {
    serial: row.serial,
    distanceM: Number(row.dist),
    sensedAt: row.sensed_at,
    ageMinutes: Math.round(Number(row.age_min)),
    value: Number(row.value),
    usualValue: row.usual === null ? null : Number(row.usual),
  };
}
