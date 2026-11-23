// Tọa độ DECIMAL từ DB (chuỗi) -> { latitude, longitude } số; thiếu một trong hai -> null.
// Dùng khi trả vị trí cho app vẽ bản đồ (vd. vị trí thợ, địa chỉ khách).
export function toGeoPoint(latitude, longitude) {
  // "== null" bắt cả null lẫn undefined: thiếu vĩ độ hoặc kinh độ thì không có điểm.
  if (latitude == null || longitude == null) return null;
  // Đổi chuỗi sang số để app dùng trực tiếp.
  return { latitude: Number(latitude), longitude: Number(longitude) };
}

// EARTH_RADIUS_M: bán kính trung bình của Trái Đất, đơn vị mét.
const EARTH_RADIUS_M = 6371000;
// rad: đổi độ sang radian (các hàm sin/cos của JavaScript dùng radian).
const rad = (deg) => (deg * Math.PI) / 180;

// Khoảng cách đường chim bay (mét) giữa 2 điểm { latitude, longitude } theo công thức haversine.
// Dùng cho chấm công theo vị trí, gợi ý thợ gần khách, kiểm tra thợ đã tới nơi.
export function distanceMeters(a, b) {
  // dLat: chênh lệch vĩ độ giữa hai điểm (radian).
  const dLat = rad(b.latitude - a.latitude);
  // dLng: chênh lệch kinh độ giữa hai điểm (radian).
  const dLng = rad(b.longitude - a.longitude);
  // h: phần trung gian của công thức haversine (tính trên mặt cầu).
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  // Khoảng cách = 2 * R * arcsin(căn h), ra đơn vị mét.
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}
