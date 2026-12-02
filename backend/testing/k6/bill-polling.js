// Kịch bản b: nhiều khách cùng mở màn thanh toán, app hỏi lại hoá đơn mỗi ~5 giây
// (GET /customer/requests/:id/bill — billing.routes.js createCustomerBillingRoutes).
import http from 'k6/http';
import { check, sleep } from 'k6';
import { BASE, login, auth, ensureRequest, loadUser } from './lib.js';

const CUSTOMERS = Number(__ENV.CUSTOMERS || 100);

export const options = {
  summaryTrendStats: ['avg', 'med', 'p(95)', 'p(99)', 'max'],
  setupTimeout: '240s',
  scenarios: {
    polling: { executor: 'constant-vus', vus: CUSTOMERS, duration: __ENV.DURATION || '90s' },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{name:GET /customer/requests/:id/bill}': ['p(95)<300', 'p(99)<800'],
    checks: ['rate>0.99'],
  },
};

export function setup() {
  const users = [];
  for (let i = 1; i <= CUSTOMERS; i++) {
    const { token } = login(loadUser(i), 6000 + i, { name: 'setup login' });
    if (!token) continue;
    const requestId = ensureRequest(token, i);
    if (requestId) users.push({ token, requestId });
  }
  if (users.length < CUSTOMERS * 0.9) throw new Error(`only ${users.length}/${CUSTOMERS} customers ready`);
  return { users };
}

export default function (data) {
  const u = data.users[(__VU - 1) % data.users.length];
  const res = http.get(`${BASE}/customer/requests/${u.requestId}/bill`, auth(u.token, 'GET /customer/requests/:id/bill'));
  check(res, { 'bill 200': (r) => r.status === 200 });
  sleep(4.5 + Math.random()); // ~5 s như app
}
