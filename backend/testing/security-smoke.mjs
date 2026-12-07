// Kiểm thử bảo mật hộp đen (black-box) cho API HRMSS — chỉ dùng Node 20+ (fetch), không thêm thư viện.
// Chạy: BASE_URL=http://127.0.0.1:5099 SEED_PASSWORD=... node backend/testing/security-smoke.mjs
// Biến môi trường:
//   BASE_URL        gốc server (mặc định http://127.0.0.1:5000), API ở /api/v1
//   SEED_PASSWORD   mật khẩu chung của tài khoản seed_* (npm run seed:local --workspace backend)
//   ALLOWED_ORIGIN  một origin nằm trong CORS_ORIGIN của server (mặc định http://localhost:5173)
//   GRACE_SECONDS   REFRESH_REUSE_GRACE_SECONDS của server (mặc định 30) — script chờ GRACE+2 giây để thử hết ân hạn
//   PG_URL          (tuỳ chọn) chuỗi kết nối DB của server, để chuyển 1 đơn sang COMPLETED cho test upload 409
//   ONLY            (tuỳ chọn) chỉ chạy các nhóm, vd ONLY=refresh,cors
// CHỈ chạy với môi trường test/dev: script cố tình làm khoá đăng nhập (429) và tạo đơn / ca làm việc.
import { randomBytes } from 'node:crypto';

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:5000').replace(/\/$/, '') + '/api/v1';
const PASSWORD = process.env.SEED_PASSWORD || 'Hrmss@2026';
const ORIGIN = process.env.ALLOWED_ORIGIN || 'http://localhost:5173';
const GRACE = Number(process.env.GRACE_SECONDS ?? 30);
const ONLY = (process.env.ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
const RUN = randomBytes(3).toString('hex');
const results = [];

// IP giả theo X-Forwarded-For (app.set('trust proxy', 1) lấy IP ngoài cùng bên phải).
const ip = (n) => `10.${(parseInt(RUN, 16) >> 8) & 255}.${parseInt(RUN, 16) & 255}.${n}`;
// Lấy request_id ở bất kỳ mức nào trong data (POST /customer/requests trả data lồng).
const findId = (o, key = 'request_id') => {
  if (!o || typeof o !== 'object') return undefined;
  if (o[key] !== undefined) return o[key];
  for (const v of Object.values(o)) { const r = findId(v, key); if (r !== undefined) return r; }
  return undefined;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(method, path, { token, body, headers = {}, raw } = {}) {
  const h = { ...headers };
  if (token) h.authorization = `Bearer ${token}`;
  let payload;
  if (raw !== undefined) { payload = raw; h['content-type'] ??= 'application/json'; }
  else if (body !== undefined) { payload = JSON.stringify(body); h['content-type'] = 'application/json'; }
  const res = await fetch(BASE + path, { method, headers: h, body: payload });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: res.status, json, text, headers: res.headers };
}

function record(group, name, ok, detail = '') {
  results.push({ group, test: name, result: ok === null ? 'SKIP' : ok ? 'PASS' : 'FAIL', detail: String(detail).slice(0, 140) });
}
const want = (g) => !ONLY.length || ONLY.includes(g);

async function login(identifier, { password = PASSWORD, xff } = {}) {
  const r = await call('POST', '/auth/mobile/login', { body: { identifier, password }, headers: xff ? { 'x-forwarded-for': xff } : {} });
  return r;
}
async function tokenOf(user, n) {
  const r = await login(user, { xff: ip(200 + n) });
  if (r.status !== 200) throw new Error(`login ${user} -> ${r.status} ${r.text.slice(0, 120)}`);
  return r.json.data;
}

// Giờ hẹn hợp lệ: ngày làm việc (không Chủ nhật) sau hôm nay `days` ngày (luật: trong 7 ngày, 08:00–20:00 VN),
// giờ bắt đầu VN = hourVn (8..17). Trả cả khung ca thợ 07:00–21:00 VN cùng ngày để gán được (luật NO_SHIFT).
function bookingTime(days, hourVn = 9) {
  let vn = new Date(Date.now() + 7 * 3600e3 + days * 86400e3);
  while (vn.getUTCDay() === 0) vn = new Date(vn.getTime() + 86400e3);
  const s = vn.toISOString().slice(0, 10);
  const at = (h) => new Date(`${s}T${String(h).padStart(2, '0')}:00:00.000+07:00`).toISOString();
  return { start: at(hourVn), end: at(hourVn + 2), day: s, shiftStart: at(7), shiftEnd: at(21) };
}

async function main() {
  console.log(`BASE=${BASE} run=${RUN} grace=${GRACE}s`);
  const health = await fetch(BASE + '/').catch((e) => ({ status: 0, e }));
  if (health.status !== 200) throw new Error(`Server not reachable at ${BASE} (${health.status})`);
  // Khách seed chưa xác thực email -> POST /customer/requests trả 403 EMAIL_NOT_VERIFIED. Có PG_URL thì đánh dấu đã xác thực
  // (chỉ DB test); không có thì phải tự chạy câu UPDATE trong README_QA.md.
  if (process.env.PG_URL) {
    const { default: pg } = await import('pg');
    const db = new pg.Client({ connectionString: process.env.PG_URL });
    await db.connect();
    await db.query("UPDATE hrmss.user_account SET email_verified = true WHERE username IN ('seed_customer', 'seed_customer2')");
    await db.end();
  }

  // ---------- 1. Brute force đăng nhập ----------
  if (want('login')) {
    const victim = 'seed_tech2';
    const attacker = ip(11);
    const statuses = [];
    for (let i = 0; i < 10; i++) statuses.push((await login(victim, { password: 'WrongPass#' + i, xff: attacker })).status);
    const eleventh = await login(victim, { password: 'WrongPass#x', xff: attacker });
    record('login', '10 wrong pw (account+IP) -> 401 x10, 11th -> 429',
      statuses.every((s) => s === 401) && eleventh.status === 429, `statuses=${statuses.join(',')} 11th=${eleventh.status} ${eleventh.json?.code}`);
    const correctSameIp = await login(victim, { xff: attacker });
    record('login', 'correct pw from blocked IP -> 429 (checked before verify)', correctSameIp.status === 429, `got ${correctSameIp.status}`);
    const correctOtherIp = await login(victim, { xff: ip(12) });
    record('login', 'correct pw from another IP (X-Forwarded-For) -> 200', correctOtherIp.status === 200, `got ${correctOtherIp.status}`);

    // Không lộ tài khoản: tài khoản không tồn tại trả cùng mã + cùng body.
    const ghost = `ghost_${RUN}`;
    const ghostStatuses = [];
    let ghostFirst; let ghostBlocked;
    for (let i = 0; i < 11; i++) {
      const r = await login(ghost, { password: 'WrongPass#' + i, xff: ip(13) });
      ghostStatuses.push(r.status);
      if (i === 0) ghostFirst = r; if (i === 10) ghostBlocked = r;
    }
    const realFirst = await login('seed_customer2', { password: 'WrongPass#0', xff: ip(14) });
    const shape = (r) => JSON.stringify({ s: r.status, code: r.json?.code, msg: r.json?.message, keys: Object.keys(r.json || {}).sort() });
    record('login', 'unknown user 401 body == wrong-password 401 body', shape(ghostFirst) === shape(realFirst), `${shape(ghostFirst)} vs ${shape(realFirst)}`);
    record('login', 'unknown user also 429 after 10 failures (same shape)',
      ghostBlocked.status === 429 && ghostBlocked.json?.code === eleventh.json?.code && ghostBlocked.json?.message === eleventh.json?.message,
      `statuses=${ghostStatuses.join(',')}`);

    // Giới hạn theo IP: 20 lần sai (nhiều tài khoản khác nhau) cùng 1 IP -> lần 21 bị 429.
    const ipStatuses = [];
    for (let i = 0; i < 21; i++) ipStatuses.push((await login(`nobody_${RUN}_${i}`, { password: 'WrongPass#1', xff: ip(15) })).status);
    record('login', '20 failures (distinct accounts) per IP -> 21st 429', ipStatuses.slice(0, 20).every((s) => s === 401) && ipStatuses[20] === 429,
      `last=${ipStatuses.slice(-3).join(',')}`);
    // Đăng nhập đúng không bị tính: 25 lần đúng liên tiếp cùng IP vẫn 200.
    let okCount = 0;
    for (let i = 0; i < 25; i++) if ((await login('seed_customer2', { xff: ip(16) })).status === 200) okCount++;
    record('login', '25 successful logins same IP are not rate limited', okCount === 25, `${okCount}/25`);
  }

  // Token của các vai trò (mỗi vai trò một IP riêng để không vướng giới hạn).
  const staff = await tokenOf('seed_staff', 1);
  const manager = await tokenOf('seed_manager', 2);
  const tech = await tokenOf('seed_tech1', 3);
  const custA = await tokenOf('seed_customer', 4);
  const custB = await tokenOf('seed_customer2', 5);

  // ---------- 2. Refresh token: ân hạn tái sử dụng ----------
  if (want('refresh')) {
    const s = await tokenOf('seed_customer', 6);
    const r1 = await call('POST', '/auth/mobile/refresh', { body: { refresh_token: s.refresh_token } });
    const r2 = await call('POST', '/auth/mobile/refresh', { body: { refresh_token: s.refresh_token } });
    record('refresh', 'rotate once -> 200', r1.status === 200, `got ${r1.status}`);
    record('refresh', `reuse rotated token within grace (${GRACE}s) -> 200`, GRACE > 0 ? r2.status === 200 : r2.status === 401, `got ${r2.status} ${r2.json?.code ?? ''}`);
    const meA = await call('GET', '/auth/me', { token: r2.json?.data?.access_token });
    record('refresh', 'access token from grace reuse works', r2.status !== 200 || meA.status === 200, `me=${meA.status}`);

    // 5 refresh song song cùng 1 token (nhiều tab / app gửi lại): trong ân hạn tất cả 200, cùng nhóm phiên.
    if (GRACE > 0) {
      const c = await tokenOf('seed_customer', 10);
      const burst = await Promise.all(Array.from({ length: 5 }, () => call('POST', '/auth/mobile/refresh', { body: { refresh_token: c.refresh_token } })));
      const codes = burst.map((r) => r.status);
      const alive = await Promise.all(burst.filter((r) => r.status === 200).map((r) => call('GET', '/auth/me', { token: r.json.data.access_token })));
      record('refresh', '5 concurrent refreshes of one token within grace -> all 200, all access tokens valid',
        codes.every((s) => s === 200) && alive.every((r) => r.status === 200), `codes=${codes} me=${alive.map((r) => r.status)}`);
    }

    // Web: cookie + Origin hợp lệ.
    const web = await call('POST', '/auth/login', { body: { identifier: 'seed_customer', password: PASSWORD }, headers: { origin: ORIGIN, 'x-forwarded-for': ip(7) } });
    const cookie = (web.headers.get('set-cookie') || '').split(';')[0];
    const w1 = await call('POST', '/auth/refresh', { headers: { origin: ORIGIN, cookie } });
    record('refresh', 'web refresh with cookie + allowed Origin -> 200', w1.status === 200, `login=${web.status} refresh=${w1.status}`);
    const wNoOrigin = await call('POST', '/auth/refresh', { headers: { cookie: (w1.headers.get('set-cookie') || '').split(';')[0] } });
    record('refresh', 'web refresh without Origin -> 403', wNoOrigin.status === 403, `got ${wNoOrigin.status}`);

    // Hết ân hạn: chờ GRACE+2 giây rồi dùng lại token cũ -> 401 và cả nhóm bị thu hồi.
    if (GRACE <= 40) {
      const g = await tokenOf('seed_customer', 8);
      const first = await call('POST', '/auth/mobile/refresh', { body: { refresh_token: g.refresh_token } });
      console.log(`  waiting ${GRACE + 2}s for grace window to expire...`);
      await sleep((GRACE + 2) * 1000);
      const late = await call('POST', '/auth/mobile/refresh', { body: { refresh_token: g.refresh_token } });
      record('refresh', 'reuse after grace -> 401', late.status === 401, `got ${late.status} ${late.json?.code ?? ''}`);
      const newer = await call('POST', '/auth/mobile/refresh', { body: { refresh_token: first.json?.data?.refresh_token } });
      record('refresh', 'family revoked: newest refresh token also 401', newer.status === 401, `got ${newer.status}`);
      const access = await call('GET', '/auth/me', { token: first.json?.data?.access_token });
      record('refresh', 'family revoked: newest access token 401', access.status === 401, `got ${access.status}`);
    } else record('refresh', 'reuse after grace', null, 'GRACE_SECONDS > 40, skipped');
  }

  // ---------- 3. Phân quyền ----------
  // Dữ liệu: khách A tạo đơn, quản lý tạo ca cho thợ và gán thợ kèm lý do nội bộ.
  const t = bookingTime(1 + (parseInt(RUN, 16) % 5), 8 + ((parseInt(RUN, 16) >> 4) % 10));
  const created = await call('POST', '/customer/requests', { token: custA.access_token, body: {
    new_address: { address_text: `${RUN} Đường Kiểm Thử, Hà Nội`, contact_name: 'QA Tester', contact_phone: '0912345678' },
    preferred_time: t.start, preferred_time_end: t.end, problem_description: 'QA security smoke',
    items: [{ service_id: 79, quantity: 1 }], preferred_payment_method: 'CASH',
  } });
  const reqId = findId(created.json?.data);
  record('setup', 'customer A creates request', created.status === 201 && reqId, `status=${created.status} id=${reqId} ${created.json?.code ?? ''}`);

  if (want('authz')) {
    const rid = reqId || 1;
    const cases = [
      ['GET', '/office/requests'], ['GET', '/office/requests/all'], ['GET', `/office/requests/${rid}/assignments`],
      ['GET', '/office/receivables'], ['GET', '/users'], ['GET', '/dashboard'],
    ];
    for (const [role, tok] of [['CUSTOMER', custA.access_token], ['TECHNICIAN', tech.access_token]]) {
      for (const [m, p] of cases) {
        if (p === '/dashboard') continue;
        const r = await call(m, p, { token: tok });
        record('authz', `${role} ${m} ${p} -> 403`, r.status === 403, `got ${r.status}`);
      }
      const assign = await call('POST', `/office/requests/${rid}/assign`, { token: tok, body: { technician_id: 6 } });
      record('authz', `${role} POST /office/requests/:id/assign -> 403`, assign.status === 403, `got ${assign.status}`);
    }
    const staffAssign = await call('GET', `/office/requests/${rid}/assignments`, { token: staff.access_token });
    record('authz', 'OFFICE_STAFF (no request.manage) GET /assignments -> 403', staffAssign.status === 403, `got ${staffAssign.status}`);
    for (const [m, p] of cases) {
      const r = await call(m, p);
      record('authz', `no token ${m} ${p} -> 401`, r.status === 401, `got ${r.status}`);
    }
    // JWT bị sửa: đổi payload (role/sub) nhưng giữ chữ ký cũ; alg=none; chữ ký rỗng; token rác.
    const [h, p, sig] = staff.access_token.split('.');
    const payload = JSON.parse(Buffer.from(p, 'base64url').toString());
    const forged = Buffer.from(JSON.stringify({ ...payload, sub: '3', role: 'ADMIN' })).toString('base64url');
    const none = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const tokens = {
      'tampered payload (sub->admin)': `${h}.${forged}.${sig}`,
      'alg=none': `${none}.${forged}.`,
      'alg=none original payload': `${none}.${p}.`,
      'stripped signature': `${h}.${p}.`,
      'garbage': 'abc.def.ghi',
      'signed with other secret': (() => {
        const { createHmac } = globalThis.__crypto;
        const body = `${h}.${forged}`;
        return `${body}.${createHmac('sha256', 'x'.repeat(48)).update(body).digest('base64url')}`;
      })(),
    };
    for (const [name, tok] of Object.entries(tokens)) {
      const r = await call('GET', '/users', { token: tok });
      record('authz', `JWT ${name} -> 401`, r.status === 401, `got ${r.status}`);
    }
    const ok = await call('GET', '/office/requests/all?limit=5', { token: staff.access_token });
    record('authz', 'OFFICE_STAFF GET /office/requests/all -> 200 (control)', ok.status === 200, `got ${ok.status}`);
  }

  // ---------- 4. IDOR ----------
  if (want('idor') && reqId) {
    const own = await call('GET', `/customer/requests/${reqId}`, { token: custA.access_token });
    record('idor', 'customer A reads own request -> 200 (control)', own.status === 200, `got ${own.status}`);
    for (const p of [`/customer/requests/${reqId}`, `/customer/requests/${reqId}/tracking`, `/customer/requests/${reqId}/bill`, `/uploads?request_id=${reqId}`]) {
      const r = await call('GET', p, { token: custB.access_token });
      record('idor', `customer B GET ${p.replace(String(reqId), ':idA')} -> 403/404`, [403, 404].includes(r.status), `got ${r.status} ${r.json?.code ?? ''}`);
    }
    const cancel = await call('PATCH', `/customer/requests/${reqId}/cancel`, { token: custB.access_token, body: { reason: 'IDOR attempt' } });
    record('idor', 'customer B cancels A request -> 403/404', [403, 404].includes(cancel.status), `got ${cancel.status}`);
    const tj = await call('GET', `/technician/jobs/${reqId}`, { token: tech.access_token });
    record('idor', 'unassigned technician GET /technician/jobs/:idA -> 403/404', [403, 404].includes(tj.status), `got ${tj.status}`);
  }

  // ---------- 5. Đầu vào ----------
  if (want('input')) {
    const big = JSON.stringify({ identifier: 'x', password: 'y'.repeat(40 * 1024) });
    const r413 = await call('POST', '/auth/mobile/login', { raw: big, headers: { 'x-forwarded-for': ip(30) } });
    record('input', 'JSON body > 32kb -> 413', r413.status === 413, `got ${r413.status}`);
    const rBad = await call('POST', '/auth/mobile/login', { raw: '{"identifier":', headers: { 'x-forwarded-for': ip(30) } });
    record('input', 'malformed JSON -> 400', rBad.status === 400, `got ${rBad.status}`);
    const unk = await call('POST', '/auth/mobile/login', { body: { identifier: 'seed_staff', password: PASSWORD, role: 'ADMIN' }, headers: { 'x-forwarded-for': ip(30) } });
    record('input', 'login with unknown field (strict) -> 400', unk.status === 400, `got ${unk.status}`);
    const unkQ = await call('GET', '/office/requests/all?is_admin=1', { token: staff.access_token });
    record('input', 'office list unknown query param (strict) -> 400', unkQ.status === 400, `got ${unkQ.status}`);
    if (reqId) {
      const unkA = await call('POST', `/office/requests/${reqId}/assign`, { token: manager.access_token, body: { technician_id: 6, assigned_by: 1 } });
      record('input', 'assign with unknown field -> 400', unkA.status === 400, `got ${unkA.status}`);
      const long = await call('POST', `/office/requests/${reqId}/assign`, { token: manager.access_token, body: { technician_id: 6, reason: 'x'.repeat(501) } });
      record('input', 'assign reason 501 chars -> 400', long.status === 400, `got ${long.status} ${long.json?.code ?? ''}`);
    }
    const sqli = ["' OR '1'='1", "1; DROP TABLE hrmss.user_account;--", "%' UNION SELECT password_hash FROM hrmss.user_account--", '\\', "'; SELECT pg_sleep(5);--"];
    const paths = [
      (q) => [`/office/requests/all?search=${encodeURIComponent(q)}`, staff.access_token],
      (q) => [`/users?search=${encodeURIComponent(q)}`, manager.access_token],
      (q) => [`/customer/requests?search=${encodeURIComponent(q)}`, custA.access_token],
      (q) => [`/office/requests/${encodeURIComponent(q)}`, staff.access_token],
      (q) => [`/office/requests/all?sort=${encodeURIComponent(q)}`, staff.access_token],
    ];
    let worst = []; let slow = 0;
    for (const q of sqli) for (const mk of paths) {
      const [p, tok] = mk(q);
      const t0 = Date.now();
      const r = await call('GET', p, { token: tok });
      if (Date.now() - t0 > 4000) slow++;
      if (r.status >= 500) worst.push(`${p} -> ${r.status}`);
    }
    record('input', `SQLi-looking strings in ${sqli.length * paths.length} search/param calls -> no 5xx, no pg_sleep delay`, worst.length === 0 && slow === 0, worst.join(' | ') || `slow=${slow}`);
    const neg = await call('GET', '/office/requests/all?limit=100000&page=-1', { token: staff.access_token });
    record('input', 'out-of-range pagination -> 400', neg.status === 400, `got ${neg.status}`);
  }

  // ---------- 6. Lý do nội bộ (office_note) không lộ cho khách / thợ ----------
  if (want('office-note') && reqId) officeNote: {
    const marker = `QA-SECRET-${RUN}`;
        // Ca 07:00–21:00 VN cho cả 2 thợ (409 = đã có ca trùng từ lần chạy trước, vẫn phủ giờ hẹn).
    const shifts = [];
    for (const techId of [6, 7]) shifts.push((await call('POST', '/office/shifts', { token: manager.access_token, body: { technician_id: techId, starts_at: t.shiftStart, ends_at: t.shiftEnd } })).status);
    // Bật tự gán thì đơn có thể đã được gán seed_tech1 ngay lúc tạo -> văn phòng ĐỔI sang thợ còn lại (cũng thử luồng đổi thợ).
    const before = await call('GET', `/office/requests/${reqId}/assignments`, { token: manager.access_token });
    const activeLead = before.json?.data?.items?.find((x) => x.assignment_role === 'LEAD' && x.assignment_status === 'ACTIVE');
    // Chọn thợ hợp lệ từ /candidates (khác thợ chính hiện tại); không có thì SKIP (DB đã có nhiều đơn trùng giờ từ lần chạy trước).
    const cand = await call('GET', `/office/requests/${reqId}/candidates`, { token: manager.access_token });
    const pick = (cand.json?.data?.candidates || []).find((c) => c.eligible && String(c.technician_id) !== String(activeLead?.technician_id));
    if (!pick) {
      record('office-note', 'office_note checks', null, `no eligible technician: ${JSON.stringify((cand.json?.data?.candidates || []).map((c) => [c.technician_id, c.reasons]))} — run on a fresh DB`);
      break officeNote;
    }
    const target = Number(pick.technician_id);
    const assign = await call('POST', `/office/requests/${reqId}/assign`, { token: manager.access_token, body: { technician_id: target, reason: `${marker} <script>alert(1)</script> khách hay huỷ` } });
    record('office-note', 'manager assigns with reason -> 200', assign.status === 200, `shifts=${shifts} prevLead=${activeLead?.technician_id ?? '-'} target=${target} assign=${assign.status} ${assign.json?.code ?? ''} ${assign.json?.message ?? ''}`);
    const techTok = target === 6 ? tech.access_token : (await tokenOf('seed_tech2', 9)).access_token;
    const hist = await call('GET', `/office/requests/${reqId}/assignments`, { token: manager.access_token });
    const note = hist.json?.data?.items?.at(-1)?.office_note || '';
    const assignmentId = hist.json?.data?.items?.at(-1)?.assignment_id;
    record('office-note', 'GET /assignments shows office_note', hist.status === 200 && note.includes(marker), `status=${hist.status} note=${note}`);
    record('office-note', 'office_note is sanitized (no <script>)', !/<script/i.test(note), note);
    const leaks = [];
    for (const [who, tok, p] of [
      ['customer', custA.access_token, `/customer/requests/${reqId}`],
      ['customer', custA.access_token, `/customer/requests/${reqId}/tracking`],
      ['customer', custA.access_token, '/customer/requests'],
      ['customer', custA.access_token, '/notifications'],
      ['technician', techTok, '/technician/jobs'],
      ['old technician', tech.access_token, '/technician/jobs'],
      ['old technician', tech.access_token, '/notifications'],
      ['technician', techTok, `/technician/jobs/${assignmentId}`],
      ['technician', techTok, '/notifications'],
      ['staff', staff.access_token, `/office/requests/${reqId}`],
    ]) {
      const r = await call('GET', p, { token: tok });
      if (r.text.includes(marker)) leaks.push(`${who} ${p} (${r.status})`);
      if (p === `/technician/jobs/${assignmentId}`) record('office-note', 'technician can open the assigned job (control)', r.status === 200, `got ${r.status}`);
    }
    record('office-note', 'reason not visible in customer/technician/staff detail, timeline, notifications', leaks.length === 0, leaks.join(' | ') || 'no leak');
  }

  // ---------- 7. CORS ----------
  if (want('cors')) {
    const evil = 'https://evil.example';
    const l = await call('POST', '/auth/login', { body: { identifier: 'seed_staff', password: PASSWORD }, headers: { origin: evil, 'x-forwarded-for': ip(40) } });
    record('cors', 'login with disallowed Origin -> 403, no ACAO', l.status === 403 && !l.headers.get('access-control-allow-origin'), `got ${l.status} acao=${l.headers.get('access-control-allow-origin')}`);
    const r = await call('POST', '/auth/refresh', { headers: { origin: evil, cookie: 'hrmss_refresh=' + 'a'.repeat(64) } });
    record('cors', 'refresh with disallowed Origin -> 403, no ACAO', r.status === 403 && !r.headers.get('access-control-allow-origin'), `got ${r.status}`);
    const pre = await fetch(BASE + '/auth/login', { method: 'OPTIONS', headers: { origin: evil, 'access-control-request-method': 'POST' } });
    record('cors', 'preflight from disallowed Origin -> no ACAO', !pre.headers.get('access-control-allow-origin'), `status=${pre.status}`);
    const good = await fetch(BASE + '/auth/login', { method: 'OPTIONS', headers: { origin: ORIGIN, 'access-control-request-method': 'POST' } });
    record('cors', 'preflight from allowed Origin -> ACAO echoes origin (control)', good.headers.get('access-control-allow-origin') === ORIGIN, `acao=${good.headers.get('access-control-allow-origin')}`);
    const nul = await call('POST', '/auth/login', { body: { identifier: 'seed_staff', password: PASSWORD }, headers: { origin: 'null', 'x-forwarded-for': ip(41) } });
    record('cors', 'Origin: null -> 403', nul.status === 403, `got ${nul.status}`);
  }

  // ---------- 8. Upload vào đơn đã đóng ----------
  if (want('upload')) {
    if (!process.env.PG_URL) record('upload', 'upload to COMPLETED request -> 409 REQUEST_CLOSED', null, 'PG_URL not set');
    else {
      const t2 = bookingTime(1 + ((parseInt(RUN, 16) + 1) % 5), 8 + ((parseInt(RUN, 16) >> 8) % 10));
      const c2 = await call('POST', '/customer/requests', { token: custA.access_token, body: {
        new_address: { address_text: `${RUN} Ngõ Đóng Đơn, Hà Nội`, contact_name: 'QA Tester', contact_phone: '0912345678' },
        preferred_time: t2.start, preferred_time_end: t2.end, items: [{ service_id: 80 }],
      } });
      const id2 = findId(c2.json?.data);
      const { default: sharp } = await import('sharp');
      const png = await sharp({
        create: { width: 32, height: 16, channels: 3, background: 'blue' },
      }).png().toBuffer();
      const upload = async (rid) => {
        const fd = new FormData();
        fd.append('request_id', String(rid));
        fd.append('file', new Blob([png], { type: 'image/png' }), 'a.png');
        const res = await fetch(BASE + '/uploads', { method: 'POST', headers: { authorization: `Bearer ${custA.access_token}` }, body: fd });
        return { status: res.status, json: await res.json().catch(() => ({})) };
      };
      const open = await upload(id2);
      const attachment = open.json?.data?.attachment;
      record('upload', 'upload to open request stores a WebP attachment', open.status === 201 && attachment?.mime_type === 'image/webp',
        `got ${open.status} ${open.json?.code}`);
      if (attachment?.attachment_id) {
        await call('DELETE', `/uploads/${attachment.attachment_id}`, { token: custA.access_token });
      }
      const { default: pg } = await import('pg');
      const db = new pg.Client({ connectionString: process.env.PG_URL });
      await db.connect();
      await db.query("UPDATE hrmss.service_request SET request_status = 'COMPLETED' WHERE request_id = $1", [id2]);
      await db.end();
      const closed = await upload(id2);
      record('upload', 'upload to COMPLETED request -> 409 REQUEST_CLOSED', closed.status === 409 && closed.json?.code === 'REQUEST_CLOSED', `got ${closed.status} ${closed.json?.code}`);
      const other = await (async () => {
        const fd = new FormData(); fd.append('request_id', String(id2));
        fd.append('file', new Blob([png], { type: 'image/png' }), 'a.png');
        const res = await fetch(BASE + '/uploads', { method: 'POST', headers: { authorization: `Bearer ${custB.access_token}` }, body: fd });
        return res.status;
      })();
      record('upload', 'customer B uploads to A request -> 404', other === 404, `got ${other}`);
    }
  }
}

globalThis.__crypto = await import('node:crypto');
try {
  await main();
} catch (error) {
  record('fatal', 'script error', false, error.stack || error.message);
}
console.table(results);
const fail = results.filter((r) => r.result === 'FAIL').length;
const pass = results.filter((r) => r.result === 'PASS').length;
const skip = results.filter((r) => r.result === 'SKIP').length;
console.log(`PASS ${pass}  FAIL ${fail}  SKIP ${skip}`);
process.exitCode = fail ? 1 : 0;
