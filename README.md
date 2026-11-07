# HRMSS — Home Repair Management Support System (SEP490_G81)

Hệ thống hỗ trợ quản lý dịch vụ sửa chữa tại nhà: khách hàng đặt đơn, điều phối thợ, chẩn đoán – báo giá – nghiệm thu tại hiện trường và quản trị nhân sự/danh mục dịch vụ.

Repo này chứa **Backend API** (Node.js + Express + PostgreSQL + Redis) cùng schema CSDL và cấu hình Docker Compose để triển khai.

> 📌 Quy ước kiến trúc, bảo mật và sử dụng AI của nhóm nằm trong [AGENTS.md](AGENTS.md) — đọc trước khi đóng góp.

---

## Công nghệ

| Thành phần | Công nghệ |
|---|---|
| Runtime | Node.js ≥ 20, ES Modules |
| Web framework | Express 4, Zod validation |
| Database | PostgreSQL 16, schema `hrmss` (pg + Sequelize, không auto-sync) |
| Session | Redis 7 — opaque access token + refresh token xoay vòng (HttpOnly cookie) |
| Email | Nodemailer (OTP xác thực email) |
| Kiểm thử | Node Test Runner (`node --test`) |
| Triển khai | Docker Compose + Caddy 2 trên VPS Ubuntu |

## Cấu trúc thư mục

```
.
├── backend/
│   ├── src/
│   │   ├── app.js, server.js, routes.js   # Khởi tạo Express, mount /api/v1
│   │   ├── config/                        # env (Zod), PostgreSQL, Redis, Sequelize
│   │   ├── db/                            # Models Sequelize, transaction helper
│   │   ├── modules/<feature>/             # routes → controller → service → repository
│   │   └── shared/                        # middlewares (auth, RBAC, lỗi), utils (logger, security, password…)
│   ├── scripts/                           # bootstrap-admin, seed-local, verify-isolated
│   ├── test/                              # Unit + integration tests
│   └── docs/                              # Hướng dẫn chi tiết, Postman/Insomnia collections
├── database/
│   ├── hrmss.sql                          # Baseline v1 (10 bảng) — được Docker nạp khi volume trống
│   ├── hrmss_v2.sql                       # Baseline v2 (34 bảng) cho DB mới
│   ├── hrmss_v2_migration_patch.sql       # Nâng cấp v1 → v2 (ALTER … IF NOT EXISTS)
│   ├── migrations/                        # Migration bổ sung theo ngày (chạy theo thứ tự tên file)
│   └── sync_appmobile_services_seed.sql   # Dữ liệu mẫu khớp appmobile — XÓA & nạp lại dữ liệu
├── docker-compose.yml                     # postgres + redis + backend
└── DEPLOY.md                              # Hướng dẫn triển khai VPS từng bước
```

Kiến trúc phân tầng: **Route & Validator → Middleware (authenticate, authorize RBAC) → Controller → Service → Repository → PostgreSQL/Redis**. SQL chỉ nằm ở tầng repository.

Các module hiện có trong `backend/src/modules/`: `auth`, `users`, `roles`, `admin-accounts`, `service-catalog`, `service-categories`, `technician-specialties`, `customer-requests`, `technician-jobs`.

---

## Chạy local

### 1. Yêu cầu
- Node.js 20+
- PostgreSQL 16 và Redis 7 đang chạy (cài trực tiếp hoặc chạy qua Docker — xem bên dưới)

### 2. Khởi tạo database

Schema hiện tại: **40 bảng** trong schema `hrmss` (PostgreSQL ≥ 15). Gồm 28 thực thể theo RP3 mục 3.2, 6 bảng hỗ trợ
(`permission`, `role_permission`, `position`, `user_information`, `user_location_state`, `customer_review`)
và 6 bảng cho app Khách hàng/Thợ (`open_request_decline`, `technician_reputation`, `technician_reputation_event`,
`repair_progress_update`, `request_message`, `notification`).

**DB mới (trống):**

```bash
psql -U <db_user> -d hrmss -v ON_ERROR_STOP=1 -f database/hrmss_v2.sql
for f in database/migrations/2026*.sql; do psql -U <db_user> -d hrmss -v ON_ERROR_STOP=1 -f "$f"; done
# Tùy chọn: dữ liệu mẫu khớp appmobile (chạy SAU migration)
psql -U <db_user> -d hrmss -v ON_ERROR_STOP=1 -f database/sync_appmobile_services_seed.sql
```

**DB đang có dữ liệu (VPS):** không chạy lại baseline — chỉ sao lưu rồi chạy các migration chưa áp:

```bash
pg_dump -U <db_user> -d hrmss -n hrmss -F c -f hrmss_backup_$(date +%Y%m%d).dump
for f in database/migrations/2026*.sql; do psql -U <db_user> -d hrmss -v ON_ERROR_STOP=1 -f "$f"; done
```

| Migration | Nội dung |
|---|---|
| `20261106_manager_account_permissions.sql` | Cấp `user.create`, `user.role.assign`, `user.update` cho MANAGER |
| `20261106_service_category_type_icon.sql` | Cột `service_category.type_icon` (tên icon FE/app) |
| `20261107_align_schema_with_rp3.sql` | Đồng bộ RP3 3.2/3.3: đổi tên cột (`assigned_at`, `ended_at`, `decided_at`, `paid_at`, `old_start/old_end`…), kế hoạch & hoàn thành riêng từng thợ, đề nghị kéo dài, ca `AVAILABLE/UNAVAILABLE/CANCELLED`, 1 địa chỉ mặc định, 1 báo giá INITIAL, bảo hành trỏ đơn STANDARD cùng khách |
| `20261108_appmobile_customer_technician.sql` | Giao việc 2 chế độ (Manager / thợ tự nhận đơn được mở), uy tín thợ, chat, thông báo, tiến độ, hành trình & check-in, checklist an toàn |

> ⚠️ **Thứ tự deploy:** chạy migration **trước**, rồi build lại backend **ngay** (`docker compose up -d --build backend`).
> Code backend mới đọc cột tên mới; code cũ sẽ lỗi `column does not exist` sau migration `20261107`.
>
> ⚠️ `sync_appmobile_services_seed.sql` **xóa toàn bộ đơn, báo giá, thanh toán, danh mục, dịch vụ** rồi nạp dữ liệu mẫu — chỉ dùng cho DB dev/demo.
>
> Migration idempotent (chạy lại không lỗi), mỗi file nằm trong một transaction. Mọi thay đổi schema mới phải viết thành migration
> trong `database/migrations/` (`ALTER … IF NOT EXISTS`, không `DROP TABLE`).

### 3. Cấu hình môi trường

```bash
cp backend/.env.example backend/.env
```

Sửa `backend/.env` cho phù hợp máy bạn. Các biến chính (được validate bằng Zod tại [backend/src/config/env.js](backend/src/config/env.js)):

| Biến | Mặc định | Ghi chú |
|---|---|---|
| `PORT` | `5000` | Cổng API |
| `CORS_ORIGIN` | `http://localhost:5174` | Origin FE, cho phép nhiều giá trị phân tách bằng dấu phẩy |
| `DB_HOST` / `DB_PORT` / `DB_USER` / `DB_PASSWORD` / `DB_NAME` | `127.0.0.1` / `5432` / `postgres` / – / `hrmss` | PostgreSQL |
| `REDIS_URL` | `redis://127.0.0.1:6379` | Có thể kèm `REDIS_PASSWORD` |
| `REFRESH_COOKIE_SECURE` / `REFRESH_COOKIE_SAME_SITE` | – / `lax` | Production bắt buộc Secure |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` / `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM` | Gmail SMTP | Bỏ trống `SMTP_USER/PASS` thì việc gửi email được mô phỏng (dev) |
| `LOG_LEVEL` | `info` | `debug` để theo dõi service |

> 🔒 Không commit `.env` hay mật khẩu thật.

### 4. Cài đặt & chạy

```bash
npm install          # tại thư mục gốc (npm workspaces)
npm run dev          # chạy backend với --watch
```

Kiểm tra: `GET http://localhost:<PORT>/api/v1/` → `{"message":"Đã kết nối đến server"}`.

### 5. Tạo dữ liệu ban đầu

```bash
# Tạo ADMIN đầu tiên (đặt BOOTSTRAP_USERNAME, BOOTSTRAP_EMAIL, BOOTSTRAP_FULL_NAME, BOOTSTRAP_PASSWORD)
npm run bootstrap:admin --workspace backend

# Hoặc seed bộ tài khoản test (seed_admin, seed_manager, seed_tech1, seed_customer…) — CHỈ dùng cho DB local
npm run seed:local --workspace backend
```

### Chạy bằng Docker Compose

```bash
docker network create web      # chỉ cần một lần
# Tạo file .env ở thư mục gốc với tối thiểu DB_PASSWORD và CORS_ORIGIN
docker compose up -d --build
```

Compose khởi động `hrmss-postgres`, `hrmss-redis`, `hrmss-backend`. Postgres tự nạp `database/hrmss.sql` (v1) khi volume còn trống; patch v2 và các migration cần áp thủ công theo mục 2. Postgres/Redis chỉ bind `127.0.0.1`, backend không mở cổng ra ngoài mà được Caddy gọi qua mạng `web`. Chi tiết triển khai VPS: [DEPLOY.md](DEPLOY.md).

---

## API

Base path: **`/api/v1`**. Response thống nhất:

```json
{ "success": true, "code": "...", "message": "...", "data": { } }
```

Lỗi trả thêm `errors`, `data: null` với mã HTTP 400 / 401 / 403 / 404 / 409 / 413 / 429 / 500 / 503.

| Nhóm | Prefix | Mô tả ngắn |
|---|---|---|
| Xác thực | `/auth` | signup, login, refresh, logout, logout-all, me/profile, đổi mật khẩu, xác thực email OTP |
| Người dùng | `/users` | Hồ sơ của tôi; quản lý nhân sự, vị trí, vai trò (ADMIN/MANAGER) |
| Tài khoản quản trị | `/admin/accounts`, `/settings` | Tạo/khóa/xóa tài khoản nội bộ, danh sách role |
| Vai trò & quyền | `/roles`, `/permissions` | Chỉ đọc |
| Dịch vụ | `/services`, `/admin/services`, `/admin/service-categories` | Danh mục công khai + CRUD quản trị |
| Chuyên môn thợ | `/admin/technicians/:user_id/specialties` | Gán danh mục chuyên môn cho thợ |
| Khách hàng | `/customer/requests`, `/customer/addresses` | Tạo/xem/hủy đơn, duyệt báo giá, đánh giá, sổ địa chỉ |
| Thợ | `/technician/jobs` | Nhận đơn mở, cập nhật GPS, bắt đầu, chẩn đoán, báo giá, vật tư, hoàn thành |

**Xác thực:** `POST /auth/login` với `{"identifier": "<username|email>", "password": "..."}` → dùng `data.access_token` trong header `Authorization: Bearer <token>`. Access token sống 15 phút; refresh qua cookie HttpOnly `hrmss_refresh` (`POST /auth/refresh`, cần header `Origin` hợp lệ).

Tài liệu đầy đủ từng endpoint, quyền hạn và cơ chế phiên Redis: [backend/README.md](backend/README.md) và [backend/docs/BACKEND_COMPREHENSIVE_GUIDE.md](backend/docs/BACKEND_COMPREHENSIVE_GUIDE.md). Collection Postman: [backend/docs/POSTMAN.md](backend/docs/POSTMAN.md).

---

## Kiểm thử

```bash
npm test             # unit + API tests (không cần DB thật)
npm run test:full    # tạo DB test riêng trên PostgreSQL/Redis local, chạy toàn bộ, tự dọn
```

- Integration test PostgreSQL chỉ chạy khi đặt `PG_TEST_DATABASE_URL` trỏ tới **DB test riêng**.
- Test phiên Redis thật: đặt `REDIS_SESSION_TEST=1`.
- ⚠️ Không bao giờ trỏ test vào DB đang làm việc hoặc production.

Theo quy ước nhóm, toàn bộ test phải pass trước khi commit.

---

## Bảo mật (tóm tắt)

- Mật khẩu băm `scrypt` + salt ngẫu nhiên; DTO không bao giờ trả `password_hash`.
- RBAC kiểm tra ở middleware; kiểm tra quyền sở hữu (chống IDOR) ở service.
- 100% truy vấn tham số hóa; body giới hạn 32 KB; rate limit đăng nhập.
- Redis chỉ lưu hash SHA-256 của token; rotation refresh token nguyên tử bằng Lua, phát hiện replay.
- Log JSON có whitelist trường, khử ký tự CRLF/ANSI; không ghi body, token hay mật khẩu.

Chi tiết: mục 12 trong [AGENTS.md](AGENTS.md).

---

## Nhóm phát triển

SEP490_G81 — Đại học FPT: Khánh, Nhật, Duy, Linh, Khương.
