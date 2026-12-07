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
│   ├── schema.sql                         # Nguồn duy nhất cho cấu trúc DB (42 bảng), chạy lại an toàn
│   ├── seed.sql                           # Dữ liệu mặc định (vai trò, quyền, menu, danh mục, dịch vụ…), chạy sau schema.sql
│   └── seed_demo_data.sql                 # Dữ liệu mẫu giả lập cho DB thử — tự dừng nếu DB đã có tài khoản thật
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

Schema hiện tại: **42 bảng** trong schema `hrmss` (PostgreSQL ≥ 15). Gồm 28 thực thể theo RP3 mục 3.2, 6 bảng hỗ trợ
(`permission`, `role_permission`, `position`, `user_information`, `user_location_state`, `customer_review`)
và 6 bảng cho app Khách hàng/Thợ: `open_request_decline`, `repair_progress_update`, `notification`,
`loyalty_point_transaction`, `voucher`, `customer_voucher`, cộng bảng `menu` (sidebar web theo quyền) và `service_image` (ảnh dịch vụ). Hạng thành viên và tỷ lệ thu nhập thợ là hằng số trong
[backend/src/shared/constants/loyalty.js](backend/src/shared/constants/loyalty.js) (khớp app), không lưu bảng.

Hai file, chạy theo thứ tự, cho cả DB trống lẫn DB đang có dữ liệu (VPS):
[database/schema.sql](database/schema.sql) (cấu trúc) → [database/seed.sql](database/seed.sql) (dữ liệu mặc định).
Docker tự nạp hai file này khi volume postgres còn trống.

- Đã có thì bỏ qua: bảng/cột `IF NOT EXISTS`, dữ liệu `ON CONFLICT DO NOTHING`, không ghi đè dòng nào.
- **Có xóa** 8 bảng và 4 cột app không còn dùng (phần 20261114_drop_unused_app_tables, 20261115_drop_reputation_device trong `schema.sql`): dữ liệu trong đó mất hẳn, **backup trước khi chạy trên VPS**.
- Dữ liệu mặc định: 5 vai trò, quyền + ma trận role → quyền (= `DEFAULT_GRANTS` trong code), 8 dòng menu, 8 chức danh, 8 danh mục + **15 dịch vụ đúng mã app gửi lên
  (`service_id` 79..122)** + 18 vật tư, 9 voucher.
- **Dữ liệu mẫu (tùy chọn, chỉ DB local/test, 100% giả):** [database/seed_demo_data.sql](database/seed_demo_data.sql), chạy sau `seed.sql`.
  8 tài khoản đủ 5 role, mật khẩu chung `Hrmss@2026` —
  `admin`, `manager01`, `staff01`, `tech01`..`tech03`, `customer01`, `customer02`; 3 khách, 6 đơn ở 6 trạng thái
  (chờ thợ, đang đến, chờ duyệt báo giá, đang sửa, đã xong có đánh giá, đã hủy), báo giá, điểm, voucher, thông báo.
  DB đã có tài khoản thật (VPS) thì file này **tự dừng và rollback**, không ghi gì.

```bash
pg_dump -U <db_user> -d hrmss -n hrmss -F c -f hrmss_backup_$(date +%Y%m%d).dump   # DB có dữ liệu: sao lưu trước
psql -U <db_user> -d hrmss -v ON_ERROR_STOP=1 -f database/schema.sql
psql -U <db_user> -d hrmss -v ON_ERROR_STOP=1 -f database/seed.sql
npm run bootstrap:admin --workspace backend   # DB mới: tạo tài khoản ADMIN đầu tiên
```

DBeaver: tạo DB trống → mở lần lượt `database/schema.sql`, `database/seed.sql` → **Alt + X** (Execute SQL Script, không dùng Ctrl+Enter).

Các phần trong `schema.sql` (gộp từ migration cũ, theo thứ tự chạy):

| Phần | Nội dung |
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
| `20261114_rbac_dynamic_menu.sql` | Phân quyền theo mã quyền: bảng `menu` (sidebar web), 11 mã quyền mới + `visit.update.assigned` (thiếu thì thợ bị 403, khách không sửa được địa chỉ, không tải ảnh), ma trận mặc định role → quyền (= `DEFAULT_GRANTS` trong code), 8 dòng menu. Dữ liệu lấy từ bản xuất DB VPS 09/11/2026, gắn theo **mã** không theo id. Chỉ thêm; `seed.sql` chạy lại phần này sau dữ liệu mặc định |
| `20261115_drop_reputation_device.sql` | Theo app mới nhất (43 → 40 bảng): bỏ `technician_reputation`, `technician_reputation_event` (app bỏ điểm uy tín, khóa thợ, nút trực tuyến; % hài lòng tính từ `customer_review`), `customer_device` (app bỏ màn thiết bị) và các cột đi kèm `service_request.device_id`, `technician_assignment.customer_qr_verified_at`, `user_location_state.is_online` / `online_changed_at`. **Có xóa bảng — backup trước khi chạy** |
| `20261115_service_image.sql` | Bảng `service_image` (gallery ảnh dịch vụ, tối đa 1 ảnh đại diện mỗi dịch vụ) |
| `20261116_apology_voucher_20k.sql` | Thêm mẫu voucher `XINLOI20` (xin lỗi 20.000đ khi thợ trả việc sát giờ hẹn, khớp app); chỉ insert, trùng thì bỏ qua |
| `20261117_warranty_review_acceptance.sql` | Theo app 1b7ae52: thêm trạng thái `WARRANTY_PENDING` (văn phòng thẩm định bảo hành) và `OUT_OF_WARRANTY` (thợ xác định ngoài bảo hành), cột `out_of_warranty_at` / `out_of_warranty_reason` (đơn bảo hành ngoài phạm vi tính tiền như đơn thường). Chỉ thêm |
| `20261118_service_address_ward.sql` | Khu vực phục vụ chỉ Hà Nội (126 phường/xã sau sáp nhập): cột `service_address.ward_code`, danh sách hợp lệ ở `backend/src/modules/locations/hanoi-wards.json`. Chỉ thêm cột |

Mỗi bảng có đúng một model Sequelize trong [backend/src/db/sequelize.models.js](backend/src/db/sequelize.models.js) (42 bảng ↔ 42 model).

> ⚠️ **Thứ tự deploy:** chạy `schema.sql` + `seed.sql` **trước**, rồi build lại backend **ngay** (`docker compose up -d --build backend`).
>
> **Sửa schema:** thêm một PHẦN mới ở **cuối** `database/schema.sql`, viết idempotent (`ALTER … IF NOT EXISTS`, không `DROP TABLE`),
> bọc trong `BEGIN; … COMMIT;`, thêm model tương ứng, rồi chạy lại `schema.sql` trên VPS. Không tạo file migration riêng;
> lịch sử thay đổi xem bằng `git log -p database/schema.sql`.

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
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` / `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM` | Gmail SMTP | Nhà cung cấp gửi thư OTP (Gmail, Microsoft 365, dịch vụ gửi mail... đều được). `SMTP_FROM` phải là địa chỉ nhà cung cấp cho phép gửi; để trống thì dùng `SMTP_USER`. Thiếu `SMTP_USER/PASS` hoặc SMTP từ chối (sai mật khẩu, mất kết nối) thì `POST /auth/email-verification/send` trả **503 `EMAIL_DELIVERY_FAILED`** và không giữ mã OTP. Cách cấu hình: [DEPLOY.md](DEPLOY.md#email-gửi-otp-smtp) |
| `LOG_LEVEL` | `info` | `debug` để theo dõi service |
| `INSPECTION_FEE_VND` | `0` | Phí kiểm tra khi khách từ chối báo giá sau khi thợ đã đến |
| `PAYOS_CLIENT_ID` / `PAYOS_API_KEY` / `PAYOS_CHECKSUM_KEY` | trống | Khóa kênh thanh toán payOS (my.payos.vn). Thiếu một khóa → API tạo QR và `POST /payments/payos/webhook` trả 503 `PAYOS_NOT_CONFIGURED` |
| `PAYOS_RETURN_URL` / `PAYOS_CANCEL_URL` | `https://hrmss.cyou/payment/success` / `.../cancel` | Trang payOS chuyển về sau khi khách trả / hủy trên `checkout_url` |
| `PAYOS_LINK_TTL_MINUTES` / `PAYOS_DESCRIPTION_PREFIX` | `0` / `HR` | Hạn link thanh toán (phút, 0 = không đặt); tiền tố nội dung chuyển khoản (payOS giới hạn 9 ký tự với tài khoản không liên kết) |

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

Compose khởi động `hrmss-postgres`, `hrmss-redis`, `hrmss-backend`. Postgres tự nạp `database/schema.sql` + `database/seed.sql` khi volume còn trống; DB đã có dữ liệu thì chạy lại hai file theo mục 2. Postgres/Redis chỉ bind `127.0.0.1`, backend không mở cổng ra ngoài mà được Caddy gọi qua mạng `web`. Chi tiết triển khai VPS: [DEPLOY.md](DEPLOY.md).

---

## API

Base path: **`/api/v1`**. Response thống nhất:

```json
{ "success": true, "code": "...", "message": "...", "data": { } }
```

Lỗi trả thêm `errors`, `data: null` với mã HTTP 400 / 401 / 403 / 404 / 409 / 413 / 429 / 500 / 503.

| Nhóm | Prefix | Mô tả ngắn |
|---|---|---|
| Xác thực | `/auth` | signup, login, refresh, logout, logout-all, me/profile, đổi mật khẩu, xác thực email OTP, khách tự xóa tài khoản (`DELETE /me`) |
| Xác thực app mobile | `/auth/mobile/login`, `/mobile/refresh`, `/mobile/logout` | Như web nhưng refresh token đi trong body (app native không có cookie); xoay vòng token, dùng lại token cũ → thu hồi cả phiên |
| Người dùng | `/users` | Hồ sơ của tôi; quản lý nhân sự, vị trí, vai trò (ADMIN/MANAGER) |
| Tài khoản quản trị | `/admin/accounts`, `/settings` | Tạo/khóa/xóa tài khoản nội bộ, danh sách role |
| Vai trò & quyền | `/roles`, `/permissions` | Chỉ đọc |
| Dịch vụ | `/services`, `/admin/services`, `/admin/service-categories` | Danh mục công khai + CRUD quản trị; quy trình thực hiện mẫu `GET /customer/services/:id/procedure` |
| Chuyên môn thợ | `/admin/technicians/:user_id/specialties` | Gán danh mục chuyên môn cho thợ |
| Khách hàng | `/customer/requests`, `/customer/addresses` | Xem trước tiền (`POST /quote-preview`), tạo đơn (kèm `voucher_code`, tự chụp quy trình thực hiện), xem/sửa/hủy đơn (chi tiết có `procedure`: thợ đang ở bước nào), theo dõi thợ, duyệt báo giá, đánh giá (+20 điểm), bảo hành (`POST /:id/warranty`), sổ địa chỉ |
| Hóa đơn & thanh toán | `/customer/requests/:id/bill`, `/:id/payment-method`, `/:id/payments/vietqr`, `/:id/payments/confirm` | Hóa đơn chi tiết + tình trạng trả tiền; đổi tiền mặt ↔ VietQR; tạo link chuyển khoản payOS (`orderCode` = `payment_id`, tài khoản + nội dung do payOS cấp, ảnh QR SVG từ img.vietqr.io, `checkout_url`); khách chỉ tự xác nhận **tiền mặt** |
| Tiền về (payOS) | `POST /payments/payos/webhook` | payOS gọi khi link thanh toán nhận tiền; xác thực HMAC-SHA256 của `data` (sắp key theo alphabet) bằng `PAYOS_CHECKSUM_KEY`. Khớp `orderCode` + `paymentLinkId` của link hệ thống đã tạo và nội dung chuyển khoản đúng `description` đã lưu (khách sửa nội dung → không tự xác nhận, `DESCRIPTION_MISMATCH`, văn phòng xác nhận tay) → ghi nhận theo số tiền thực nhận (đủ / thiếu / dư); chống xử lý trùng theo mã giao dịch ngân hàng (`reference`). Văn phòng xác nhận tay: `POST /office/requests/:id/payments/confirm` |
| Điểm & voucher | `/customer/loyalty`, `/customer/vouchers` | Điểm, hạng, sổ điểm; ví voucher, danh sách ưu đãi (`/catalog`), đổi điểm (`POST /redeem`) |
| Thợ | `/technician/jobs`, `/technician/profile` | Nhận / từ chối đơn mở (lọc theo chuyên môn), GPS, đi / đến nơi (check-in trong bán kính `CHECKIN_RADIUS_M` quanh nhà khách; tự phát voucher đến muộn), chẩn đoán, báo giá, nhắc duyệt báo giá, vật tư, tiến độ, tick các bước thực hiện (`GET /:id/procedure`, `PATCH /:id/procedure/:stepId`), trả việc, nộp biên bản (`PENDING_REVIEW`, bị chặn khi còn bước bắt buộc; chờ văn phòng nghiệm thu; thu tiền mặt), ngoài bảo hành (`/:id/out-of-warranty`), hẹn tái khám (`/:id/follow-up`), hóa đơn của việc (`/:id/bill`), đánh giá của mình, khu vực làm việc |
| Văn phòng | `/office/requests` (quyền `request.manage`) | Hàng chờ; nghiệm thu biên bản thợ nộp (`POST /:id/acceptance` → `COMPLETED`, bảo hành, cộng điểm); thẩm định bảo hành (`POST /:id/warranty-decision`) |
| Thông báo & ảnh | `/notifications`, `/uploads` | Hộp thông báo trong app; ảnh trước/sau, ảnh chẩn đoán |
| Realtime | Socket.IO `path: /api/socket.io` | Bearer token khi bắt tay; `notification:new`, `request:updated`, `technician:location` (phòng đơn qua `request:subscribe`, chỉ chủ đơn / thợ được giao) |

**Tiền & điểm:** server là nơi tính duy nhất, trong [backend/src/shared/pricing/formulas.js](backend/src/shared/pricing/formulas.js)
(7 hàm chép nguyên văn từ code app của nhóm — combo, voucher, giảm vật tư theo hạng, bồi thường muộn, số tiền phải trả,
điểm 10.000đ = 1). Đổi luật tiền thì đổi cả app và file này; [backend/test/pricing-formulas.test.js](backend/test/pricing-formulas.test.js)
đối chiếu trực tiếp với code app.

**Xác thực:** `POST /auth/login` với `{"identifier": "<username|email>", "password": "..."}` → dùng `data.access_token` trong header `Authorization: Bearer <token>`. Access token sống 15 phút; refresh qua cookie HttpOnly `hrmss_refresh` (`POST /auth/refresh`, cần header `Origin` hợp lệ).

Tài liệu đầy đủ từng endpoint, quyền hạn và cơ chế phiên Redis: [backend/README.md](backend/README.md) và [backend/docs/BACKEND_COMPREHENSIVE_GUIDE.md](backend/docs/BACKEND_COMPREHENSIVE_GUIDE.md). Collection Postman: [backend/docs/POSTMAN.md](backend/docs/POSTMAN.md).

---

## Kiểm thử

```bash
npm test             # unit + API tests (không cần DB thật)
npm run test:full    # tạo DB test riêng trên PostgreSQL/Redis local, chạy toàn bộ, tự dọn
npm run test:perf    # đo 100 lượt đọc danh sách và 20 lượt đăng nhập đồng thời trên PostgreSQL/Redis local
```

- Integration test PostgreSQL chỉ chạy khi đặt `PG_TEST_DATABASE_URL` trỏ tới **DB test riêng**.
- Test phiên Redis thật: đặt `REDIS_SESSION_TEST=1`.
- ⚠️ Không bao giờ trỏ test vào DB đang làm việc hoặc production. Test tích hợp dùng pool kết nối theo `DB_*` trong
  `backend/.env`; nếu `.env` trỏ tunnel VPS (cổng `15432`) thì phải ghi đè `DB_HOST`/`DB_PORT`/`DB_NAME` sang DB test trước khi chạy.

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
