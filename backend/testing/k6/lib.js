// Hàm dùng chung cho các kịch bản k6 (chạy bằng image grafana/k6, không cần cài k6).
// BASE_URL: từ trong container Docker Desktop dùng http://host.docker.internal:<port>.
import http from 'k6/http';

export const BASE = (__ENV.BASE_URL || 'http://host.docker.internal:5099').replace(/\/$/, '') + '/api/v1';
export const PASSWORD = __ENV.SEED_PASSWORD || 'Hrmss@2026';
const JSON_HEADERS = { 'Content-Type': 'application/json' };

// IP giả qua X-Forwarded-For (server đặt trust proxy = 1) để mỗi người dùng ảo có IP riêng như thực tế.
export const fakeIp = (n) => `10.${100 + Math.floor(n / 65536) % 100}.${Math.floor(n / 256) % 256}.${n % 256}`;

export function login(identifier, ipIndex, tags = {}) {
  const res = http.post(`${BASE}/auth/mobile/login`, JSON.stringify({ identifier, password: PASSWORD }), {
    headers: { ...JSON_HEADERS, 'X-Forwarded-For': fakeIp(ipIndex) }, tags: { name: 'POST /auth/mobile/login', ...tags },
  });
  if (res.status !== 200) return { res, token: null };
  return { res, token: res.json('data.access_token') };
}

export const auth = (token, name) => ({ headers: { Authorization: `Bearer ${token}` }, tags: { name } });

// Giờ hẹn hợp lệ: ngày làm việc trong 1..6 ngày tới, 08:00–18:00 giờ VN.
export function bookingSlot(seed) {
  const days = 1 + (seed % 5);
  let vn = new Date(Date.now() + 7 * 3600e3 + days * 86400e3);
  if (vn.getUTCDay() === 0) vn = new Date(vn.getTime() + 86400e3);
  const ymd = vn.toISOString().slice(0, 10);
  const hour = 8 + (seed % 10);
  const at = (h) => new Date(`${ymd}T${String(h).padStart(2, '0')}:00:00.000+07:00`).toISOString();
  return { start: at(hour), end: at(hour + 2) };
}

// Đảm bảo khách có ít nhất 1 đơn (tạo qua API nếu chưa có). Trả request_id.
export function ensureRequest(token, seed) {
  const list = http.get(`${BASE}/customer/requests?limit=1`, auth(token, 'setup list'));
  const existing = list.status === 200 ? list.json('data.items.0.request_id') : null;
  if (existing) return existing;
  const slot = bookingSlot(seed);
  const res = http.post(`${BASE}/customer/requests`, JSON.stringify({
    new_address: { address_text: `${seed} Đường Tải Thử, Hà Nội`, contact_name: 'Khach Tai', contact_phone: '0912345678' },
    preferred_time: slot.start, preferred_time_end: slot.end, items: [{ service_id: 79, quantity: 1 }],
    preferred_payment_method: 'CASH',
  }), { headers: { ...JSON_HEADERS, Authorization: `Bearer ${token}` }, tags: { name: 'setup create request' } });
  if (res.status !== 201) { console.warn(`create request seed=${seed} -> ${res.status} ${res.body && res.body.slice(0, 160)}`); return null; }
  const again = http.get(`${BASE}/customer/requests?limit=1`, auth(token, 'setup list'));
  return again.json('data.items.0.request_id');
}

export const loadUser = (i) => `load_cust_${String(i).padStart(3, '0')}`;
