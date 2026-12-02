// Kịch bản c: "bão" đăng nhập — 200 khách khác nhau (mỗi người 1 IP riêng qua X-Forwarded-For) đăng nhập cùng lúc,
// rồi 60 s tốc độ đều 20 lần/giây. Đo chi phí Argon2id và kiểm tra giới hạn đăng nhập KHÔNG chặn nhầm người dùng hợp lệ.
// Cần: backend/testing/k6/seed-load-users.sql (load_cust_001..200).
import { check } from 'k6';
import { Counter } from 'k6/metrics';
import { login, loadUser } from './lib.js';

const USERS = Number(__ENV.USERS || 200);
const rateLimited = new Counter('login_429');

export const options = {
  summaryTrendStats: ['avg', 'med', 'p(95)', 'p(99)', 'max'],
  scenarios: {
    burst: { executor: 'per-vu-iterations', vus: USERS, iterations: 1, maxDuration: '60s', tags: { phase: 'burst' } },
    steady: { executor: 'constant-arrival-rate', rate: Number(__ENV.RATE || 20), timeUnit: '1s', duration: '60s',
      preAllocatedVUs: 50, maxVUs: 200, startTime: '20s', tags: { phase: 'steady' } },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    login_429: ['count==0'],
    'http_req_duration{phase:burst}': ['p(95)<3000'],
    'http_req_duration{phase:steady}': ['p(95)<500', 'p(99)<1000'],
    checks: ['rate>0.99'],
  },
};

export default function () {
  // burst: VU i -> load_cust_i; steady: xoay vòng tài khoản, IP theo tài khoản (như mỗi người 1 máy).
  const i = 1 + ((__ITER * 37 + __VU) % USERS);
  const { res } = login(loadUser(i), 7000 + i);
  if (res.status === 429) rateLimited.add(1);
  check(res, { 'login 200': (r) => r.status === 200 });
}
