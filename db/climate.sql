-- 폭염·호우 경로와 지도 레이어용 표 (팀 BE db/climate 와 같은 원천 데이터)
--   cooling_shelter : 서울시 무더위쉼터 (서울 열린데이터광장 OA-21065)
--   street_tree     : 서울시 가로수 위치 (OA-22904) → 경로 그늘 비율 근사
--   flood_trace     : 서울시 침수흔적도 2010~2025 (OA-15636, 2015·2021 없음)
-- 적재: npm run db:climate (scripts/load-climate.mjs 가 이 파일을 먼저 실행)
CREATE TABLE IF NOT EXISTS cooling_shelter (
  id serial PRIMARY KEY,
  name text NOT NULL,
  facility_type text,
  address text,
  open_time text,
  close_time text,
  geom geometry(Point, 4326) NOT NULL
);
CREATE INDEX IF NOT EXISTS cooling_shelter_geom_idx ON cooling_shelter USING gist (geom);

CREATE TABLE IF NOT EXISTS street_tree (
  id serial PRIMARY KEY,
  species text,
  geom geometry(Point, 4326) NOT NULL
);
CREATE INDEX IF NOT EXISTS street_tree_geom_idx ON street_tree USING gist (geom);

CREATE TABLE IF NOT EXISTS flood_trace (
  id serial PRIMARY KEY,
  year int NOT NULL,
  geom geometry(MultiPolygon, 4326) NOT NULL
);
CREATE INDEX IF NOT EXISTS flood_trace_geom_idx ON flood_trace USING gist (geom);
