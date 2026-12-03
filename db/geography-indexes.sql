-- 반경 검색(ST_DWithin(geom::geography, ...))이 인덱스를 쓰도록 geography 표현식 인덱스를 만든다.
-- geometry 용 GIST 인덱스만 있으면 geography 로 형 변환한 비교에는 쓰이지 않아 전체 행을 훑게 된다.
-- 실행: node --env-file=.env.local scripts/run-sql.mjs db/geography-indexes.sql
CREATE INDEX IF NOT EXISTS idx_cctv_geog ON cctv USING GIST ((geom::geography));
CREATE INDEX IF NOT EXISTS idx_light_geog ON security_light USING GIST ((geom::geography));
CREATE INDEX IF NOT EXISTS idx_bell_geog ON safety_bell USING GIST ((geom::geography));
CREATE INDEX IF NOT EXISTS idx_police_geog ON police_station USING GIST ((geom::geography));
CREATE INDEX IF NOT EXISTS idx_sdot_sensor_geog ON sdot_sensor USING GIST ((geom::geography));
ANALYZE cctv;
ANALYZE security_light;
ANALYZE safety_bell;
ANALYZE police_station;
ANALYZE sdot_sensor;
