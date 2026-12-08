-- 1) 보행 안전과 관계있는 CCTV 만 점수에 쓰기
--    교통단속·교통정보수집(도로를 비춤), 쓰레기단속, 재난재해, 시설물관리 카메라는 뺀다.
--    원본 cctv 표는 그대로 두고 view 로 거른다 (공간 인덱스는 원본 표의 것을 그대로 씀).
CREATE OR REPLACE VIEW cctv_safety AS
SELECT * FROM cctv
WHERE purpose IN ('생활방범', '어린이보호', '다목적', '차량방범', '기타');

-- 2) 자치구 판단용: 보안등 주소에서 구 이름을 뽑아 둔다 (16만 곳이라 서울 전역을 촘촘히 덮음)
--    어떤 좌표의 구 = 가장 가까운 보안등의 구
ALTER TABLE security_light ADD COLUMN IF NOT EXISTS district VARCHAR(20);
UPDATE security_light
SET district = substring(address FROM '서울특별시\s+(\S+구)')
WHERE district IS NULL;

-- 3) 자치구별 범죄 통계 (경찰청_범죄 발생 지역별 통계) → scripts/load-district-crime.mjs 가 채움
CREATE TABLE IF NOT EXISTS district_crime (
    district VARCHAR(20) PRIMARY KEY, -- 예: 강남구
    year INT NOT NULL,                -- 통계 기준 연도
    violent INT NOT NULL,             -- 강력범죄 (살인·강도·강간·방화 등)
    assault INT NOT NULL,             -- 폭력범죄 (폭행·상해·협박 등)
    penalty REAL NOT NULL             -- 감점 0~5 (서울 25개 구 중 최소 0, 최대 5)
);

ANALYZE security_light;
