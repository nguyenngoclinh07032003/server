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
và 6 bảng cho app Khách hàng/Thợ: `open_request_decline`, `repair_progress_update`, `notification` (20261108) và
`loyalty_point_transaction`, `voucher`, `customer_voucher` (20261110). Hạng thành viên và tỷ lệ thu nhập thợ là hằng số trong
[backend/src/shared/constants/loyalty.js](backend/src/shared/constants/loyalty.js) (khớp app), không lưu bảng.

Chạy **một file** [database/hrmss_full_setup_final.sql](database/hrmss_full_setup_final.sql) cho cả DB trống lẫn DB đang có
dữ liệu (VPS). File gồm: cấu trúc baseline v2 → mọi migration → dữ liệu mặc định
([database/seed_master_data_final.sql](database/seed_master_data_final.sql)).

- Đã có thì bỏ qua: bảng/cột `IF NOT EXISTS`, dữ liệu `ON CONFLICT DO NOTHING`, không ghi đè dòng nào.
- **Có xóa** 8 bảng và 4 cột app không còn dùng (migration 20261114, 20261115): dữ liệu trong đó mất hẳn, **backup trước khi chạy trên VPS**.
- Dữ liệu mặc định: 5 vai trò, 20 quyền, phân quyền, 8 chức danh, 7 danh mục + 28 dịch vụ + 18 vật tư (khớp appmobile),
  8 voucher.
- **Không** nạp dữ liệu nghiệp vụ (tài khoản, khách hàng, địa chỉ, đơn, báo giá, thanh toán…): các bảng này
  sinh ra khi dùng chức năng (đăng ký, ADMIN tạo nhân viên, đặt đơn…).

```bash
pg_dump -U <db_user> -d hrmss -n hrmss -F c -f hrmss_backup_$(date +%Y%m%d).dump   # DB có dữ liệu: sao lưu trước
psql -U <db_user> -d hrmss -v ON_ERROR_STOP=1 -f database/hrmss_full_setup_final.sql
npm run bootstrap:admin --workspace backend   # DB mới: tạo tài khoản ADMIN đầu tiên
```

Dữ liệu demo (tài khoản `customer01`, `tech01`… và đơn mẫu) nằm riêng ở
`database/sync_appmobile_services_seed.sql` — **file này XÓA toàn bộ đơn/báo giá/thanh toán**, chỉ dùng cho DB demo.

| Migration | Nội dung |
|---|---|
| `20261106_manager_account_permissions.sql` | Cấp `user.create`, `user.role.assign`, `user.update` cho MANAGER |
| `20261106_service_category_type_icon.sql` | Cột `service_category.type_icon` (tên icon FE/app) |
| `20261107_align_schema_with_rp3.sql` | Đồng bộ RP3 3.2/3.3: đổi tên cột (`assigned_at`, `ended_at`, `decided_at`, `paid_at`, `old_start/old_end`…), kế hoạch & hoàn thành riêng từng thợ, đề nghị kéo dài, ca `AVAILABLE/UNAVAILABLE/CANCELLED`, 1 địa chỉ mặc định, 1 báo giá INITIAL, bảo hành trỏ đơn STANDARD cùng khách |
| `20261108_appmobile_customer_technician.sql` | Giao việc 2 chế độ (Manager / thợ tự nhận đơn được mở), từ chối đơn, thông báo, tiến độ, hành trình & check-in, checklist an toàn |
| `20261109_backend_columns_for_v2_baseline.sql` | Bổ sung cột backend đang dùng mà baseline v2 thiếu (`employee_code`, `email_verified`, hồ sơ nhân sự `department`, `hire_date`, `id_card_number`, `bank_account`…) |
| `20261110_appmobile_loyalty_voucher_device.sql` | Phần còn lại của appmobile: sổ điểm, voucher & ví voucher, dữ liệu màn đặt lịch (khung giờ, loại nhà, số lượng, giảm giá, voucher), hạng & số ngày bảo hành chụp vào đơn, bồi thường đến muộn, khu vực của thợ, báo giá "yêu cầu sửa", phương thức thanh toán của app |
| `20261109_merge_user_identity_columns.sql` | Gộp `national_id` → `id_card_number`, `birth_date` → `date_of_birth` rồi **xoá 2 cột trùng** (ngoại lệ duy nhất của quy tắc "không xóa"); dừng và rollback nếu 2 cột có giá trị khác nhau |
| `20261111_append_only_logs.sql` | Chặn UPDATE/DELETE trực tiếp trên `repair_progress_update`, `loyalty_point_transaction` (bảng nhật ký cộng dồn); vẫn cho FK cascade |
| `20261112_service_category_lucide_icon.sql` | Đổi tên cột `type_icon` cũ thành `icon` (tên icon Lucide kebab-case, giữ giá trị), thêm `type_icon` mới (mã icon app, NULL) và `color_icon` (màu hex); DB đã có cột `icon` thì bỏ qua bước đổi tên |
| `20261113_backfill_category_icon.sql` | DB có `icon` là mã app (`may-lanh`…) sau khi đổi tên: chuyển mã app về `type_icon`, đổi `icon` sang tên Lucide tương ứng; `icon` đã là tên Lucide thì giữ nguyên |
| `20261114_drop_unused_app_tables.sql` | Tối ưu theo app mới nhất (48 → 43 bảng): bỏ `request_message` (app bỏ chat), `customer_favorite_service`, `user_device_token`, `loyalty_tier`, `commission_policy` (2 bảng cuối thành hằng số); `service_request.customer_tier_code` đổi khóa ngoại thành CHECK mã hạng. **Có xóa bảng — backup trước khi chạy** |
| `20261115_drop_reputation_device.sql` | Theo app mới nhất (43 → 40 bảng): bỏ `technician_reputation`, `technician_reputation_event` (app bỏ điểm uy tín, khóa thợ, nút trực tuyến; % hài lòng tính từ `customer_review`), `customer_device` (app bỏ màn thiết bị) và các cột đi kèm `service_request.device_id`, `technician_assignment.customer_qr_verified_at`, `user_location_state.is_online` / `online_changed_at`. **Có xóa bảng — backup trước khi chạy** |
| `20261116_apology_voucher_20k.sql` | Thêm mẫu voucher `XINLOI20` (xin lỗi 20.000đ khi thợ trả việc sát giờ hẹn, khớp app); chỉ insert, trùng thì bỏ qua |

Sau khi thêm/sửa migration hoặc seed, ghép lại file setup: `node database/build_full_setup.mjs`.
Mỗi bảng có đúng một model Sequelize trong [backend/src/db/sequelize.models.js](backend/src/db/sequelize.models.js) (40 bảng ↔ 40 model).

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
| Khách hàng | `/customer/requests`, `/customer/addresses` | Tạo/xem/hủy đơn, theo dõi thợ, duyệt báo giá, đánh giá (+20 điểm), sổ địa chỉ |
| Điểm & voucher | `/customer/loyalty`, `/customer/vouchers` | Điểm, hạng, sổ điểm; ví voucher, danh sách ưu đãi (`/catalog`), đổi điểm (`POST /redeem`) |
| Thợ | `/technician/jobs` | Nhận / từ chối đơn mở, cập nhật GPS, đi / đến nơi, chẩn đoán, báo giá, vật tư, tiến độ, trả việc, hoàn thành |
| Thông báo & ảnh | `/notifications`, `/uploads` | Hộp thông báo trong app; ảnh trước/sau, ảnh chẩn đoán |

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
