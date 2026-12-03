# 안심길 — 실시간 안심 귀갓길

2026학년도 2학기 **지능사물인터넷** 기말 프로젝트.

서울 곳곳의 고정 안전 인프라(CCTV·보안등·안전비상벨·파출소)에 **서울시 IoT 센서 S-DoT의 실시간 측정값**(유동인구·소음)과 시간·날씨를 더해, **지금 이 시각**의 귀갓길 안전점수를 지도에서 보여준다. 같은 길이라도 낮과 심야의 점수가 다르게 나온다.

## 기능

- **안심 길 찾기**: 내 위치(또는 지도에서 고른 곳) → 목적지(장소 검색 또는 지도 클릭)까지 도보 경로를 최대 4개 지도에 선으로 그리고, 경로마다 안전점수를 매겨 비교
  - 후보: OpenStreetMap 도보 길찾기(OSRM)의 대안 경로 + 출발·도착 직선 옆으로 비켜난 경유점을 거치는 경로
  - 최단 경로보다 20%(짧은 길이면 200m) 넘게 돌아가는 길, 왔던 길을 되돌아가는 길, 80% 이상 겹치는 길은 뺌
  - 경로 점수 = 경로를 40m 간격으로 나눈 지점들의 고정 안전점수 평균 − 감시 공백 감점(보안등 40m·CCTV 50m 안에 둘 다 없는 구간 비율 × 10) − 실시간 감점(경로 가운데 지점 기준)
  - 경로 50m 안 CCTV·보안등·비상벨 수, 감시 공백 길이, 가장 취약한 지점(지도에 표시)을 함께 보여줌
- 지도(카카오맵) 위에 CCTV·보안등·비상벨·파출소 표시 (확대 시)
- **지점 점수**: 지도를 클릭한 지점의 안전점수
  - **고정 점수**: 반경 안 CCTV·보안등·비상벨·파출소의 개수와 가장 가까운 거리
  - **실시간 감점**: 야간(일몰·심야), 인적(S-DoT 유동인구), 조용함(S-DoT 소음), 날씨(기상청 초단기실황)
- "지금 / 오늘 밤 11:30" 전환으로 같은 장소·경로의 시간대별 점수 비교 (밤에는 추천 경로가 바뀌기도 함)
- S-DoT 측정값을 30분마다 수집해 DB에 기록 (평소 같은 시간대 대비 인적 판단에 사용)

## 구조

```
브라우저 (Next.js + 카카오맵, 카카오 장소 검색)
   │  /api/route          도보 경로 후보 + 경로별 안전점수
   │  /api/safety/score   지점 안전점수 (고정 + 실시간)
   │  /api/safety/layers  지도 범위 안 인프라 좌표
   ▼
Next.js 서버 (Vercel) ──── OpenStreetMap 도보 길찾기 (OSRM, routing.openstreetmap.de)
   │                  ├── 서울 열린데이터광장 S-DoT API (유동인구 10분, 환경 1시간)
   │                  └── 기상청 초단기실황 API
   ▼
Neon Postgres + PostGIS (CCTV·보안등·비상벨·파출소·S-DoT 센서 위치, S-DoT 측정 기록)
   ▲
GitHub Actions (30분마다 /api/collect 호출 → S-DoT 측정값 적재)
```

## 데이터

| 데이터 | 출처 | 비고 |
| --- | --- | --- |
| CCTV | 공공데이터포털 전국CCTV표준데이터 | 서울 범위만 적재 |
| 보안등 | 공공데이터포털 전국보안등정보표준데이터 (Open API) | 서울 25개 구, 좌표가 없는 건(마포·강남 등)은 카카오 주소 검색으로 좌표 변환. 약 16만 곳 |
| 안전비상벨 | 공공데이터포털 전국안전비상벨위치표준데이터 | 서울 범위만 적재 |
| 지구대·파출소 | 경찰청_전국 지구대 파출소 주소 현황 (API) | 카카오 로컬 API로 주소 → 좌표 |
| S-DoT 센서 위치 | 서울 열린데이터광장 설치 위치정보 엑셀 | 유동인구 134곳, 환경 1,170곳 |
| S-DoT 측정값 | 서울 열린데이터광장 sDoTPeople, sDoTEnv (API) | 실시간 |
| 날씨 | 기상청 단기예보 조회서비스 초단기실황 (API) | 실시간 |

고정 안전점수의 만점 기준은 서울 시가지 무작위 3,001곳의 실제 시설 분포로 정했다 (`scripts/calibrate-score.mjs`).

## 실행

```bash
npm install
npx vercel env pull .env.local   # DB 접속 정보
# .env 에 API 키 (SEOUL_OPENAPI_KEY, SEOUL_SDOT_ENV_KEY, DATA_GO_KR_SERVICE_KEY,
#                NEXT_PUBLIC_KAKAO_MAP_JS_KEY, KAKAO_REST_API_KEY, CRON_SECRET)
npm run dev
```

데이터 적재 (처음 한 번):

```bash
npm run db:schema         # 테이블 만들기 (PostGIS)
python scripts/clean_public_data.py   # data/raw 의 공공데이터 CSV → 서울만 data/clean
npm run db:load           # CCTV·비상벨 (파일)
npm run db:lights         # 보안등 서울 전체 (Open API + 카카오 주소 검색)
npm run db:police         # 파출소 (카카오 주소 검색)
npm run db:sdot-sensors   # S-DoT 센서 위치
npm run collect           # S-DoT 최신 측정값 한 번 수집
```
