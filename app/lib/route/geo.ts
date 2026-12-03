// 경로 계산에 쓰는 작은 좌표 도구들 (위경도 ↔ 미터 근사, 일정 간격 샘플링)
export type LatLng = { lat: number; lng: number };

const M_PER_DEG_LAT = 111_320;

// 두 점 사이 거리 (m). 서울 안 몇 km 범위에서는 평면 근사로 충분하다
export function distanceM(a: LatLng, b: LatLng) {
  const kx = M_PER_DEG_LAT * Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180);
  const dx = (b.lng - a.lng) * kx;
  const dy = (b.lat - a.lat) * M_PER_DEG_LAT;
  return Math.hypot(dx, dy);
}

// a 에서 b 쪽으로 t(0~1) 만큼 간 점을, 진행 방향의 왼쪽으로 sideM 미터 밀어낸 점
export function offsetPoint(a: LatLng, b: LatLng, t: number, sideM: number): LatLng {
  const kx = M_PER_DEG_LAT * Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180);
  const dx = (b.lng - a.lng) * kx;
  const dy = (b.lat - a.lat) * M_PER_DEG_LAT;
  const len = Math.hypot(dx, dy) || 1;
  // 왼쪽 법선 (-dy, dx)
  const px = (-dy / len) * sideM;
  const py = (dx / len) * sideM;
  return {
    lat: a.lat + (dy * t + py) / M_PER_DEG_LAT,
    lng: a.lng + (dx * t + px) / kx,
  };
}

// 선(점 목록)을 stepM 간격으로 나눈 점들. 처음과 끝 점을 포함한다
export function samplePolyline(coords: LatLng[], stepM: number): LatLng[] {
  if (coords.length === 0) return [];
  const out: LatLng[] = [coords[0]];
  let carry = 0; // 직전 샘플 이후 지나온 거리
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1];
    const b = coords[i];
    const seg = distanceM(a, b);
    let pos = stepM - carry;
    while (pos <= seg) {
      const t = pos / seg;
      out.push({ lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t });
      pos += stepM;
    }
    carry = seg - (pos - stepM);
  }
  const last = coords[coords.length - 1];
  if (distanceM(out[out.length - 1], last) > stepM / 3) out.push(last);
  return out;
}

export function polylineLength(coords: LatLng[]) {
  let sum = 0;
  for (let i = 1; i < coords.length; i++) sum += distanceM(coords[i - 1], coords[i]);
  return sum;
}
