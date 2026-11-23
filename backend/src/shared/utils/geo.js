// Tọa độ DECIMAL từ DB (chuỗi) -> { latitude, longitude } số; thiếu một trong hai -> null.
// Dùng khi trả vị trí cho app vẽ bản đồ (vd. vị trí thợ, địa chỉ khách).
export function toGeoPoint(latitude, longitude) {
  if (latitude == null || longitude == null) return null;
  return { latitude: Number(latitude), longitude: Number(longitude) };
}

// EARTH_RADIUS_M: bán kính trung bình của Trái Đất, đơn vị mét.
const EARTH_RADIUS_M = 6371000;
// rad: đổi độ sang radian (các hàm sin/cos của JavaScript dùng radian).
const rad = (deg) => (deg * Math.PI) / 180;

// Khoảng cách đường chim bay (mét) giữa 2 điểm { latitude, longitude } theo công thức haversine.
// Dùng cho chấm công theo vị trí, gợi ý thợ gần khách, kiểm tra thợ đã tới nơi.
export function distanceMeters(a, b) {
  const dLat = rad(b.latitude - a.latitude);
  const dLng = rad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}
