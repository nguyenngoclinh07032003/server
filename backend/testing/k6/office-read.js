// Kịch bản a: nhân viên văn phòng đọc danh sách đơn (phân trang) + dashboard. Tăng dần lên 50 VU trong ~2 phút.
// docker run --rm -v "<repo>/backend/testing/k6:/scripts" -e SEED_PASSWORD=... grafana/k6:0.54.0 run /scripts/office-read.js
import http from 'k6/http';
import { check, sleep } from 'k6';
import { BASE, login, auth, ensureRequest, loadUser } from './lib.js';

const DATA_REQUESTS = Number(__ENV.DATA_REQUESTS || 60);

export const options = {
  summaryTrendStats: ['avg', 'med', 'p(95)', 'p(99)', 'max'],
  setupTimeout: '180s',
  scenarios: {
    office: {
      executor: 'ramping-vus', startVUs: 0,
      stages: [{ duration: '30s', target: 50 }, { duration: '60s', target: 50 }, { duration: '20s', target: 0 }],
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{name:GET /office/requests/all}': ['p(95)<500', 'p(99)<1000'],
    'http_req_duration{name:GET /office/requests}': ['p(95)<500', 'p(99)<1000'],
    'http_req_duration{name:GET /dashboard}': ['p(95)<500', 'p(99)<1000'],
    checks: ['rate>0.99'],
  },
};

export function setup() {
  // Dữ liệu: DATA_REQUESTS khách tải mỗi người 1 đơn để danh sách có nhiều trang.
  for (let i = 1; i <= DATA_REQUESTS; i++) {
    const { token } = login(loadUser(i), 5000 + i, { name: 'setup login' });
    if (token) ensureRequest(token, i);
  }
  const staff = login('seed_staff', 1, { name: 'setup login' }).token;
  const manager = login('seed_manager', 2, { name: 'setup login' }).token;
  if (!staff || !manager) throw new Error('setup login failed');
  // ADMIN không có quyền làm việc văn phòng (request.read.all) theo ma trận quyền mặc định -> 403, nên không dùng.
  return { tokens: [staff, manager], manager };
}

export default function (data) {
  const token = data.tokens[__VU % data.tokens.length];
  const page = 1 + (__ITER % 3);
  const list = http.get(`${BASE}/office/requests/all?page=${page}&limit=20&sort=created_at&order=desc`, auth(token, 'GET /office/requests/all'));
  check(list, { 'list 200': (r) => r.status === 200 });
  const dash = http.get(`${BASE}/dashboard`, auth(token, 'GET /dashboard'));
  check(dash, { 'dashboard 200': (r) => r.status === 200 });
  // Danh sách duyệt của quản lý (request.manage).
  const review = http.get(`${BASE}/office/requests?page=1&limit=20`, auth(data.manager, 'GET /office/requests'));
  check(review, { 'review list 200': (r) => r.status === 200 });
  sleep(1);
}
