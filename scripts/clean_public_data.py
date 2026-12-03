"""공공데이터 원본 CSV(전국, CP949) → 서울 좌표만 남긴 UTF-8 CSV (data/clean/).

사용: python scripts/clean_public_data.py
- 원본: data/raw/ (공공데이터포털 표준데이터에서 직접 받은 파일, 커밋하지 않음)
- 결과: data/clean/{cctv,security_light,safety_bell}.csv  (lat,lng,address,...)
열 이름으로 찾기 때문에 파일 이름이 달라도 된다.
"""
import csv
import glob
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "data", "raw")
CLEAN = os.path.join(ROOT, "data", "clean")

# 서울 행정구역을 감싸는 사각형 (WGS84)
SEOUL_BBOX = (37.41, 37.72, 126.76, 127.19)  # lat_min, lat_max, lng_min, lng_max


def open_csv(path):
    for enc in ("utf-8-sig", "cp949"):
        try:
            with open(path, encoding=enc) as f:
                f.read(500_000)
            return open(path, encoding=enc, newline="")
        except UnicodeDecodeError:
            continue
    raise ValueError(f"인코딩을 알 수 없음: {path}")


def in_seoul(lat, lng):
    return SEOUL_BBOX[0] <= lat <= SEOUL_BBOX[1] and SEOUL_BBOX[2] <= lng <= SEOUL_BBOX[3]


def to_float(v):
    try:
        return float(v.strip())
    except (ValueError, AttributeError):
        return None


def to_int(v, default=1):
    try:
        return int(float(v.strip()))
    except (ValueError, AttributeError):
        return default


# 데이터 종류별: 파일을 알아보는 열, 위도/경도 열, 주소 열, 추가 열
SPECS = {
    "cctv": {
        "detect": "카메라대수",
        "lat": "WGS84위도", "lng": "WGS84경도",
        "extra": lambda r: {"purpose": r.get("설치목적구분", "").strip(),
                            "camera_count": to_int(r.get("카메라대수"))},
    },
    "safety_bell": {
        "detect": "안전비상벨관리번호",
        "lat": "WGS84위도", "lng": "WGS84경도",
        "extra": lambda r: {},
    },
    "security_light": {
        "detect": "보안등위치명",
        "lat": "위도", "lng": "경도",
        "extra": lambda r: {"light_count": to_int(r.get("설치개수"))},
    },
}


def address(r):
    return (r.get("소재지도로명주소") or "").strip() or (r.get("소재지지번주소") or "").strip()


def main():
    os.makedirs(CLEAN, exist_ok=True)
    files = sorted(glob.glob(os.path.join(RAW, "*.csv")))
    for kind, spec in SPECS.items():
        src = None
        for path in files:
            with open_csv(path) as f:
                header = next(csv.reader(f))
            if spec["detect"] in header:
                src = path
                break
        if not src:
            print(f"[{kind}] 원본 파일 없음 (열 '{spec['detect']}' 을 가진 CSV 를 data/raw 에 넣기)")
            continue

        total = kept = 0
        seen = set()
        out_path = os.path.join(CLEAN, f"{kind}.csv")
        with open_csv(src) as f, open(out_path, "w", encoding="utf-8", newline="") as out:
            reader = csv.DictReader(f)
            writer = None
            for r in reader:
                total += 1
                lat, lng = to_float(r.get(spec["lat"])), to_float(r.get(spec["lng"]))
                if lat is None or lng is None or not in_seoul(lat, lng):
                    continue
                key = (round(lat, 6), round(lng, 6), address(r))
                if key in seen:  # 같은 지점이 중복으로 들어 있는 경우 제거
                    continue
                seen.add(key)
                row = {"lat": lat, "lng": lng, "address": address(r)[:300], **spec["extra"](r)}
                if writer is None:
                    writer = csv.DictWriter(out, fieldnames=list(row))
                    writer.writeheader()
                writer.writerow(row)
                kept += 1
        print(f"[{kind}] {os.path.basename(src)}: 전체 {total:,}행 → 서울 {kept:,}행 → data/clean/{kind}.csv")


if __name__ == "__main__":
    main()
