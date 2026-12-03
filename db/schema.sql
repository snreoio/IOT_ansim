-- 안심길(ansim-gil) DB 스키마 (Neon Postgres + PostGIS)
-- 실행: npm run db:schema

CREATE EXTENSION IF NOT EXISTS postgis;

-- ── 고정 안전 인프라 (공공데이터 파일을 적재) ──────────────────────────

-- CCTV (전국CCTV표준데이터, 서울만)
CREATE TABLE IF NOT EXISTS cctv (
    id BIGSERIAL PRIMARY KEY,
    address VARCHAR(300),
    purpose VARCHAR(100),             -- 설치목적 (생활방범, 교통단속 등)
    camera_count INT,                 -- 한 지점에 카메라 여러 대일 수 있음
    geom GEOMETRY(Point, 4326) NOT NULL
);

-- 보안등 (전국보안등정보표준데이터, 서울만)
CREATE TABLE IF NOT EXISTS security_light (
    id BIGSERIAL PRIMARY KEY,
    address VARCHAR(300),
    light_count INT,
    geom GEOMETRY(Point, 4326) NOT NULL
);

-- 안전비상벨 (전국안전비상벨위치표준데이터, 서울만)
CREATE TABLE IF NOT EXISTS safety_bell (
    id BIGSERIAL PRIMARY KEY,
    address VARCHAR(300),
    geom GEOMETRY(Point, 4326) NOT NULL
);

-- 지구대·파출소 (경찰청_전국 지구대 파출소 주소 현황 → 카카오 주소 검색으로 좌표 변환)
CREATE TABLE IF NOT EXISTS police_station (
    id BIGSERIAL PRIMARY KEY,
    name VARCHAR(100),
    address VARCHAR(300),
    geom GEOMETRY(Point, 4326) NOT NULL
);

-- ── 실시간 IoT 센서 (서울 S-DoT) ─────────────────────────────────────

-- S-DoT 센서 설치 위치 (열린데이터광장 설치위치 엑셀)
CREATE TABLE IF NOT EXISTS sdot_sensor (
    serial VARCHAR(40) PRIMARY KEY,   -- 센서 시리얼 (API 의 SERIAL)
    kind VARCHAR(10) NOT NULL,        -- 'env'(환경) / 'people'(유동인구)
    district VARCHAR(40),             -- 자치구
    address VARCHAR(300),
    geom GEOMETRY(Point, 4326) NOT NULL
);

-- S-DoT 측정값 기록 (수집기가 주기적으로 쌓음 → 시간대별 분석)
CREATE TABLE IF NOT EXISTS sdot_reading (
    serial VARCHAR(40) NOT NULL,
    sensed_at TIMESTAMP NOT NULL,     -- 센서 측정 시각 (SENSING_TIME, 한국시간)
    avg_noise REAL,                   -- 소음 dB (환경 센서)
    avg_illu REAL,                    -- 조도 (값이 없는 센서가 많음)
    visitor_count INT,                -- 방문자 수 (유동인구 센서)
    PRIMARY KEY (serial, sensed_at)
);

-- 공간 인덱스 (반경·bounds 검색을 빠르게)
CREATE INDEX IF NOT EXISTS idx_cctv_geom ON cctv USING GIST (geom);
CREATE INDEX IF NOT EXISTS idx_light_geom ON security_light USING GIST (geom);
CREATE INDEX IF NOT EXISTS idx_bell_geom ON safety_bell USING GIST (geom);
CREATE INDEX IF NOT EXISTS idx_police_geom ON police_station USING GIST (geom);
CREATE INDEX IF NOT EXISTS idx_sdot_sensor_geom ON sdot_sensor USING GIST (geom);
CREATE INDEX IF NOT EXISTS idx_sdot_reading_time ON sdot_reading (sensed_at);
