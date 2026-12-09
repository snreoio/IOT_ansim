-- 도보 경로 후보 저장 (app/lib/route/candidates.ts)
-- 공개 경로 서버(OSRM)는 요청이 몰리면 잠시 막히므로, 한 번 받은 출발·도착(약 11m 단위로 반올림)의
-- 경로 후보를 저장해 두고 30일 동안 다시 쓴다. 안전점수는 저장하지 않고 매번 새로 계산한다.
-- 실행: node --env-file=.env.local scripts/run-sql.mjs db/route-cache.sql
CREATE TABLE IF NOT EXISTS route_cache (
    cache_key VARCHAR(60) PRIMARY KEY,   -- "위도,경도|위도,경도" (소수 넷째 자리)
    routes JSONB NOT NULL,               -- [{ coords: [[lat,lng],...], distance, duration }]
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
