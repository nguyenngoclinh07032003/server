# Kiểm thử QA backend HRMSS (bảo mật + tải)

Thư mục này chứa các script kiểm thử hộp đen chạy trên **môi trường test dùng một lần** — không bao giờ chạy vào DB / Redis thật
hay server production (script cố tình làm khoá đăng nhập 429, tạo đơn, tạo ca, đổi trạng thái đơn bằng SQL).

| File | Nội dung |
|---|---|
| `security-smoke.mjs` | Kiểm thử bảo mật (Node 20+, `fetch`, không thêm thư viện), in bảng PASS/FAIL |
| `socket-storm.mjs` | 200 socket Socket.IO kết nối cùng lúc + khởi động lại Redis, kiểm tra xác thực lại hoãn |
| `k6/lib.js` | Hàm dùng chung cho k6 (đăng nhập, IP giả, tạo đơn mẫu) |
| `k6/office-read.js` | Tải a: văn phòng đọc `/office/requests/all`, `/office/requests`, `/dashboard` (tăng lên 50 VU) |
| `k6/bill-polling.js` | Tải b: 100 khách hỏi `GET /customer/requests/:id/bill` mỗi ~5 s |
| `k6/login-storm.js` | Tải c: 200 khách khác nhau đăng nhập cùng lúc + 20 lần/giây trong 60 s |
| `k6/seed-load-users.sql` | Tạo 200 khách `load_cust_001..200` (cùng mật khẩu `seed_customer`) |
| `database.js` | Fixture Sequelize cho test tích hợp (có sẵn từ trước) |

## 1. Dựng môi trường dùng một lần (Docker)

Dùng tên container `hrmss-qa-*` và cổng khác mặc định để không đụng container/DB thật.

```bash
docker run -d --name hrmss-qa-pg -e POSTGRES_PASSWORD=qa_pg_pw -p 127.0.0.1:55433:5432 postgres:16
docker run -d --name hrmss-qa-redis -p 127.0.0.1:56380:6379 redis:7

docker exec hrmss-qa-pg psql -U postgres -c "CREATE DATABASE hrmss_qa"
cat database/schema.sql database/seed.sql | docker exec -i hrmss-qa-pg psql -U postgres -d hrmss_qa -q -v ON_ERROR_STOP=1
```

`backend/src/config/env.js` luôn đọc `backend/.env` (dotenv **không** ghi đè biến đã có), nên phải đặt **mọi** biến quan trọng
trong shell để không dùng nhầm DB/Redis/SMTP/payOS/Cloudinary thật. Ví dụ (Git Bash):

```bash
export NODE_ENV=development LOG_LEVEL=warn LOG_PRETTY=false PORT=5099
export DB_HOST=127.0.0.1 DB_PORT=55433 DB_USER=postgres DB_PASSWORD=qa_pg_pw DB_NAME=hrmss_qa
export REDIS_URL=redis://127.0.0.1:56380 REDIS_PASSWORD=
export JWT_SECRET=$(node -e "console.log(require('crypto').randomBytes(48).toString('hex'))")
export CORS_ORIGIN=http://localhost:5173 REFRESH_COOKIE_SECURE=false REFRESH_COOKIE_SAME_SITE=lax
export SMTP_HOST=127.0.0.1 SMTP_PORT=1 SMTP_USER= SMTP_PASS= SMTP_FROM=
export PAYOS_CLIENT_ID= PAYOS_API_KEY= PAYOS_CHECKSUM_KEY=
export CLOUDINARY_CLOUD_NAME= CLOUDINARY_API_KEY= CLOUDINARY_API_SECRET=
export UPLOAD_DIR=/tmp/hrmss-qa-uploads CHECKIN_RADIUS_M=0 SCHEDULER_ENABLED=false

SEED_PASSWORD='QaTest#2026pw' npm run seed:local --workspace backend   # tài khoản seed_* theo vai trò
node backend/src/server.js                                               # API ở http://127.0.0.1:5099
```

## 2. Bộ test có sẵn

```bash
npm test                                                     # unit test (repository giả)
REDIS_SESSION_TEST=1 node --test backend/test/refresh-session.test.js backend/test/password-reset.test.js   # Redis thật
npm run test:full                                            # với các biến DB_* / REDIS_URL ở trên: tạo DB hrmss_test_<hex>, chạy hết, xoá DB
```

Lưu ý Windows + Node 24: `test:full` dùng `--test-force-exit`; vài file (vd `logger.test.js`) có thể báo
`not ok ... exitCode: 3221226505` kèm `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\win\async.c` dù mọi subtest đều `ok`.
Đó là lỗi libuv khi ép thoát tiến trình trên Windows, không phải lỗi ứng dụng: chạy lại riêng file đó không có `--test-force-exit`
(`node --test backend/test/logger.test.js`) sẽ qua. CI (Linux) không bị.

## 3. Kiểm thử bảo mật

```bash
BASE_URL=http://127.0.0.1:5099 SEED_PASSWORD='QaTest#2026pw' \
PG_URL=postgresql://postgres:qa_pg_pw@127.0.0.1:55433/hrmss_qa \
node backend/testing/security-smoke.mjs
```

- `PG_URL` (tuỳ chọn): đánh dấu `seed_customer*` đã xác thực email (để đặt đơn) và chuyển 1 đơn sang `COMPLETED` cho test upload 409.
  Không có `PG_URL` thì tự chạy `UPDATE hrmss.user_account SET email_verified = true WHERE username LIKE 'seed_customer%';` và test upload bị SKIP.
- `ONLY=login,refresh,authz,idor,input,office-note,cors,upload` để chạy một số nhóm.
- Hết ân hạn refresh: mặc định script chờ `GRACE_SECONDS + 2` (= 32 s). Muốn nhanh: khởi động server với
  `REFRESH_REUSE_GRACE_SECONDS=2` rồi chạy `GRACE_SECONDS=2 ONLY=refresh ...`. Với `REFRESH_REUSE_GRACE_SECONDS=0` thì `GRACE_SECONDS=0` (tái dùng → 401 ngay).
- Giới hạn đăng nhập tính theo IP lấy từ `X-Forwarded-For` (`app.set('trust proxy', 1)`); script giả IP bằng header này.
  Chạy lại nhiều lần trong 15 phút có thể bị 429 sẵn — xoá Redis **test** (`docker exec hrmss-qa-redis redis-cli FLUSHALL`,
  chỉ với container dùng một lần) hoặc đợi hết cửa sổ.
- Nhóm `office-note` chọn thợ hợp lệ qua `/candidates`; DB đã có nhiều đơn trùng giờ từ các lần chạy trước có thể làm nhóm này SKIP — chạy trên DB mới.

## 4. Kiểm thử tải (k6 qua Docker, không cần cài k6)

```bash
docker exec -i hrmss-qa-pg psql -U postgres -d hrmss_qa < backend/testing/k6/seed-load-users.sql

# Docker Desktop (Windows/macOS): container gọi máy chủ qua host.docker.internal (không dùng --network host).
# Git Bash: thêm MSYS_NO_PATHCONV=1 để đường dẫn -v không bị đổi.
K6="docker run --rm -v <đường dẫn tuyệt đối>/backend/testing/k6:/scripts -e SEED_PASSWORD=QaTest#2026pw -e BASE_URL=http://host.docker.internal:5099 grafana/k6:0.54.0 run"
$K6 /scripts/office-read.js     # a. ~2 phút, 50 VU
$K6 /scripts/bill-polling.js    # b. 100 khách x 90 s  (-e CUSTOMERS=.. -e DURATION=..)
$K6 /scripts/login-storm.js     # c. 200 đăng nhập cùng lúc + 60 s x 20/s  (-e RATE=..)
```

Ngưỡng (thresholds) trong từng script: lỗi HTTP < 1 %, p95 < 500 ms (đọc), p95 < 300 ms (hoá đơn), 0 lần 429 khi đăng nhập hợp lệ.
k6 thoát mã 99 khi có ngưỡng bị vượt.

## 5. Bão kết nối Socket.IO + khởi động lại Redis

```bash
BASE_URL=http://127.0.0.1:5099 SEED_PASSWORD='QaTest#2026pw' REDIS_CONTAINER=hrmss-qa-redis \
node backend/testing/socket-storm.mjs     # ~4 phút; SOCKETS=200 REDIS_STOP_AT=50 REDIS_DOWN_S=15 OBSERVE_S=200 LOGOUT_USERS=5
```

Mong đợi: 200/200 kết nối; Redis tắt đúng lúc xác thực lại (60 s) → lượt đó bị hoãn, **không** ngắt, **không** `session:expired`;
những người đã đăng xuất nhận `session:expired` ở lượt kế tiếp. Script từ chối dừng container không có tiền tố `hrmss-qa-`.

Biến thể "Redis chết lâu" (kiểm tra `REAUTH_MAX_FAILURES` = 5): `SOCKETS=50 REDIS_DOWN_S=320 OBSERVE_S=420 LOGOUT_USERS=0` (~7 phút).
Mong đợi: khoảng 300 s sau khi kết nối mọi socket bị ngắt với lý do `io server disconnect`, **không** có `session:expired`;
script in `RESULT: FAIL` vì tiêu chí PASS của nó dành cho lần tắt ngắn — đây là hành vi đúng thiết kế. Socket.IO client không tự
kết nối lại sau khi server chủ động ngắt; app (`appmobile/src/services/socketService.js`) tự hẹn kết nối lại ở nhánh này.

## 5b. Khoá Redis của scheduler

Chạy 2 bản server cùng DB/Redis với `SCHEDULER_ENABLED=true LOG_LEVEL=debug` (cổng khác nhau) và xem
`docker exec hrmss-qa-redis redis-cli MONITOR | grep scheduler:lock`: mỗi lượt là `SET ... NX PX 300000` rồi EVAL so token + `DEL`.

## 6. Dọn dẹp

```bash
docker rm -f hrmss-qa-pg hrmss-qa-redis
```
