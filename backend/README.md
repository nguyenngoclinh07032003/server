# HRMSS — Development hiện tại

## Kết nối
Cấu hình PostgreSQL/Redis/API qua biến môi trường; không dùng thông tin kết nối cá nhân trong source.
API dùng `/api/v1`. GET `/api/v1/` kiểm tra HTTP; kết nối PostgreSQL/Redis được kiểm tra khi khởi động.
Repository dùng Sequelize và ánh xạ schema `hrmss`; không tự gọi sync/alter trên DB có sẵn.

## Chạy
Tại root dự án (PostgreSQL và Redis đã chạy sẵn): `npm run dev`. Nếu cổng 5000 đang được dùng, dừng API cũ trước khi chạy thêm. Triển khai VPS bằng Docker: xem DEPLOY.md.

## Schema
- `database/schema.sql`: nguồn duy nhất cho cấu trúc DB hrmss (50 bảng, mỗi bảng một model Sequelize). `database/seed.sql`: dữ liệu mặc định (vai trò, quyền, phân quyền, danh mục, dịch vụ); không chứa tài khoản.
- Chạy `schema.sql` rồi `seed.sql`; cả hai idempotent, chạy lại an toàn trên DB đang có dữ liệu. Sửa schema: thêm phần mới ở cuối `schema.sql` (xem README gốc).
- Tạo ADMIN đầu tiên: `npm run bootstrap:admin --workspace backend` với các biến BOOTSTRAP_USERNAME, BOOTSTRAP_EMAIL, BOOTSTRAP_FULL_NAME, BOOTSTRAP_PASSWORD.

## API đã có
| Method | URL sau /api/v1 | Quyền |
|---|---|---|
| GET | / | Công khai |
| POST | /auth/signup | Công khai, luôn CUSTOMER |
| POST | /auth/login | Công khai |
| POST | /auth/refresh | Refresh cookie + Origin hợp lệ, body {} |
| GET | /auth/me | Bearer token hợp lệ; đầy đủ account, profile, permissions của chính mình |
| GET | /auth/profile | Bearer token hợp lệ; chỉ đầy đủ thông tin profile của chính mình |
| POST | /auth/logout | Bearer token hoặc refresh cookie + Origin, body {} |
| POST | /auth/logout-all | Bearer token, body {} |
| POST | /auth/forgot-password | Công khai; body identifier (username/email). Luôn 200 PASSWORD_RESET_REQUESTED dù tài khoản có tồn tại hay không; chỉ tài khoản ACTIVE có email nhận mã OTP 6 số (hiệu lực 10 phút). Giới hạn 5 lần/IP và 3 email/tài khoản trong 15 phút → 429 PASSWORD_RESET_RATE_LIMIT |
| POST | /auth/reset-password | Công khai; body identifier, otp, new_password, confirm_password. Mã dùng một lần, Redis chỉ lưu hash; sai/hết hạn → 400 RESET_CODE_INVALID, sai 5 lần → 429 RESET_CODE_LOCKED (phải xin mã mới). Thành công → 200 PASSWORD_RESET, thu hồi mọi phiên của tài khoản. |
| POST | /admin/accounts | ACTIVE ADMIN + user.create (mọi role nội bộ); ACTIVE MANAGER chỉ tạo OFFICE_STAFF/TECHNICIAN, role khác → 403 |
| POST | /admin/accounts/customers | customer.create (mặc định ADMIN, MANAGER, OFFICE_STAFF): tạo tài khoản KHÁCH HÀNG hộ khách. Body như đăng ký: username, email, password, confirm_password, full_name, **phone (bắt buộc)**, address?; không nhận role. Email coi như đã xác thực (đặt đơn được ngay). SĐT trùng khách tổng đài chưa có tài khoản (0…/+84…) → nối vào hồ sơ đó (giữ đơn, địa chỉ). 201 `CUSTOMER_ACCOUNT_CREATED` → account, profile, customer { customer_id, linked_existing }; trùng username/email → 409 ACCOUNT_ALREADY_EXISTS |
| GET | /admin/accounts | account.read (ADMIN) xem mọi tài khoản; chỉ có customer.read (ADMIN, MANAGER, OFFICE_STAFF) thì luôn lọc role=CUSTOMER, role khác → 403. page, limit, search, role, status. Item chỉ có account + full_name, phone, last_login_at |
| GET | /settings/roles | ADMIN, MANAGER, OFFICE_STAFF, TECHNICIAN; trả data.roles, CUSTOMER nhận 403 |
| GET | /admin/accounts/:id | account.read hoặc customer.read (chỉ tài khoản CUSTOMER, khác → 404); account (kèm last_login_at), profile đầy đủ, permissions |
| PATCH | /admin/accounts/:id/status | ADMIN: body status ACTIVE/INACTIVE/LOCKED. MANAGER: chỉ LOCKED/INACTIVE cho OFFICE_STAFF/TECHNICIAN/CUSTOMER, ngoài phạm vi → 403 |
| DELETE | /admin/accounts/:id | ADMIN; xóa cứng account + hồ sơ, thu hồi phiên. Tự xóa → 409 CANNOT_DELETE_SELF; còn dữ liệu tham chiếu → 409 ACCOUNT_IN_USE |
| GET | /services, /customer/services | Công khai; chỉ dịch vụ đang bật thuộc danh mục đang bật. Item không có mô tả (xem API chi tiết). /services kèm token có service.read (mọi nhân viên, chỉ xem) hoặc service.manage: bản quản trị gồm cả dịch vụ đã ẩn; page, limit, search (tên/mô tả), category_id, is_active (true/false) |
| GET | /services/:id, /customer/services/:id | Công khai; dịch vụ tắt hoặc thuộc danh mục tắt trả 404 SERVICE_NOT_FOUND (/services/:id với service.read/service.manage thấy cả dịch vụ đã ẩn). Có thêm images, booking_count (không tính đơn hủy), rating { average, count } |
| GET | /customer/services/:id/procedure | Công khai; quy trình thực hiện mẫu: data { service_id, steps[{ step_no, title, items[], measures[{ key, label, unit }], require_photo, is_required }] }. Chưa có quy trình → steps []; dịch vụ tắt → 404 SERVICE_NOT_FOUND. Xem mục "Các bước thực hiện" |
| POST | /services | service.manage (ADMIN, MANAGER); body category_id, service_name, base_price, description?, is_active? (mặc định true). Hoặc multipart: trường data (chuỗi JSON body) + 1–5 ảnh ở files, tạo dịch vụ và ảnh trong cùng transaction |
| PATCH | /services/:id | service.manage; cập nhật một phần category_id, service_name, description, base_price, is_active. Hoặc multipart data + files: ảnh nối thêm vào gallery (chỉ gửi files cũng được) |
| PATCH | /services/:id/status | service.manage; body is_active: true/false |
| POST | /services/:id/images | service.manage; multipart trường files, 1–5 ảnh JPEG/PNG/WebP; nén WebP ≤1600px lưu UPLOAD_DIR/services/:id/, tối đa 10 ảnh/dịch vụ (409 IMAGE_LIMIT) |
| PATCH | /services/:id/images/:imageId | service.manage; body is_primary: true và/hoặc sort_order |
| DELETE | /services/:id/images/:imageId | service.manage; xóa ảnh đại diện thì ảnh kế tiếp làm đại diện |
| GET | /services/export | service.read hoặc service.manage; file .xlsx toàn bộ dịch vụ (kể cả đã ẩn), ảnh đại diện thu nhỏ + link ảnh |
| POST | /services/import | service.manage; multipart trường file (.xlsx ≤10 MB, ≤500 dòng); có service_id = sửa, không có = tạo; ảnh dán ở cột new_images được thêm; một dòng lỗi thì không ghi gì |
| GET | /api/v1/media/services/..., /api/v1/media/avatars/... | Công khai; file ảnh dịch vụ (image_url) và avatar (avatarUrl/avatar_url) |
| GET | /service-categories | Công khai; chỉ danh mục đang bật. Kèm token có category.read (mọi nhân viên, chỉ xem) hoặc category.manage: thấy cả danh mục đã ẩn. page, limit, search (tên/mô tả), is_active. Item: category_id, category_name, type_icon, icon, color_icon, is_active, updated_at |
| GET | /service-categories/:id | Công khai; danh mục đã ẩn trả 404 (trừ người có category.read/category.manage). Kèm category.services (service_id, service_name, base_price, is_active); không có category.read/category.manage thì chỉ dịch vụ đang bật |
| POST | /service-categories | category.manage (ADMIN, MANAGER); body category_name, description?, type_icon? (mã icon app, ≤50 ký tự, chữ/số/-/_), icon? (tên icon Lucide kebab-case, phải có trong thư viện lucide), color_icon? (#rrggbb), is_active? (mặc định true); trùng tên → 409 CATEGORY_NAME_CONFLICT |
| PATCH | /service-categories/:id | category.manage; cập nhật một phần category_name, description, type_icon, icon, color_icon (null/"" để xóa), is_active |
| PATCH | /service-categories/:id/status | category.manage; body is_active: true/false. Không xóa cứng (danh mục và dịch vụ chỉ xóa mềm) |
| GET | /admin/technicians/:user_id/specialties | ADMIN; chuyên môn (danh mục) đã gán cho thợ |
| GET | /services/:id/technicians | ADMIN, MANAGER, OFFICE_STAFF; thợ được gán danh mục của dịch vụ (technician_specialty), role TECHNICIAN, account ACTIVE, employment_status active; dịch vụ/danh mục tắt → 404 SERVICE_NOT_FOUND |
| PUT | /admin/technicians/:user_id/specialties | ADMIN; body category_ids (thay thế toàn bộ, [] = bỏ hết) trong transaction; thợ TECHNICIAN ACTIVE, danh mục mới phải đang bật; maintained_by = ADMIN đang đăng nhập |
| GET | /users/me | Bearer hợp lệ; hồ sơ của chủ token, định dạng FE |
| PATCH | /users/me | Chỉ sửa profile.phone, avatarUrl, dateOfBirth, address của chủ token. Đổi avatar: multipart data (JSON, tùy chọn) + 1 ảnh ở avatar |
| POST, PATCH | /users, /users/:id | Tạo/sửa tài khoản; nhận thêm multipart data (JSON body) + 1 ảnh ở avatar: cắt vuông 512×512 WebP, lưu UPLOAD_DIR/avatars/:user_id/, key ghi vào user_information.ava_storage_reference; profile.avatarUrl null để xóa |
| POST | /users/:id/reset-password | ADMIN; password 8–64 ký tự, thu hồi phiên và trả số nhóm phiên đã thu hồi |

`/management/services`, `/admin/services` (alias của `/services`) và `/management/service-categories`, `/admin/service-categories` (alias của `/service-categories`) vẫn chạy tạm (deprecated), bắt buộc đăng nhập; GET cần service.read/category.read hoặc quyền manage tương ứng, ghi cần service.manage/category.manage; sẽ xóa khi FE đã chuyển sang đường dẫn mới.

Ảnh dịch vụ cần bảng `hrmss.service_image` (trong `database/schema.sql`) và thư mục `UPLOAD_DIR` (mặc định `backend/uploads`; Docker gắn volume `uploads` vào `/app/uploads`).

Vai trò và quyền hạn cố định theo dữ liệu tham chiếu trong `database/seed.sql`: `/roles`, `/permissions` chỉ cho đọc, không có API thêm/sửa/xóa. `POST /users` (tạo), `POST /users/:id/roles` (gán vai trò) và `DELETE /users/:id` (xóa mềm → LOCKED) cho ADMIN và MANAGER; MANAGER chỉ tạo/gán/khóa trong OFFICE_STAFF/TECHNICIAN/CUSTOMER (khi gán vai trò, cả role hiện tại lẫn role mới phải thuộc nhóm này), ngoài phạm vi → 403. Không ai tự khóa/vô hiệu hóa chính mình (409 CANNOT_LOCK_SELF). Khóa, xóa mềm và xóa cứng thu hồi phiên Redis trong cùng transaction: Redis lỗi thì rollback và trả 503. Xóa cứng chỉ ADMIN qua `DELETE /admin/accounts/:id`. `GET /users` chỉ trả trường cho bảng (id, username, email, fullName, phone, employeeCode, isActive, lastLoginAt, createdAt, roles); hồ sơ đầy đủ (đã che CCCD/ngân hàng theo vai trò) chỉ có ở `GET /users/:id`. `last_login_at` được ghi khi đăng nhập thành công. Các thao tác tạo nhân sự, khóa/xóa và đổi role trong `/users` dùng transaction. Khóa/xóa/đổi role bảo vệ ADMIN cuối cùng bằng khóa role ADMIN dùng chung với `/admin/accounts`. `employmentStatus` lọc cả danh sách tài khoản và tổng số kết quả theo hồ sơ phù hợp. `POST /users` / `PATCH /users/:id` nhận thêm `categoryIds` (chuyên môn thợ, ghi `technician_specialty` cùng transaction): chỉ TECHNICIAN (khác → 400 NOT_TECHNICIAN), cần specialty.manage; sửa thì thay toàn bộ, `[]` bỏ hết, không gửi giữ nguyên.

Login body: {"identifier":"<username hoặc email>","password":"<password>"}. Lấy data.access_token gửi Authorization: Bearer <token>.
Signup body: username, email, password, confirm_password, full_name, phone (9–15 chữ số) và address (5–500 ký tự). Tạo nội bộ cho phép phone/address tùy chọn. API tạo nội bộ thêm role: ADMIN/MANAGER/OFFICE_STAFF/TECHNICIAN. Signup không nhận role/status. Password 8–64 ký tự, không trim. Account/profile cùng transaction; password async scrypt có salt, mapper không trả hash.

Phiên Redis dùng Bearer access token dạng JWT HS256 (payload sub, role, jti, iat, exp; ký bằng JWT_SECRET, bắt buộc ≥32 ký tự khi production) TTL 15 phút. JWT phải đúng chữ ký, còn hạn VÀ còn hash trong Redis nên logout/BL thu hồi ngay; role trong token chỉ để FE điều hướng, BE vẫn đọc role từ DB và refresh token ngẫu nhiên trong cookie HttpOnly `hrmss_refresh`. Mỗi login tạo nhóm phiên riêng, hết hạn tuyệt đối sau 7 ngày; rotation không gia hạn. Redis chỉ lưu hash token. Role/status lấy lại từ DB mỗi request và khi refresh. Giới hạn login 20/IP/15 phút.

### Hồ sơ của người đang đăng nhập
GET /auth/me dùng Bearer và trả data gồm account, profile, permissions:
- account: user_id, username, email, account_status, role (role_id, role_code, role_name), created_at, updated_at.
- profile: user_id, full_name, phone, address, ava_storage_reference, created_at, updated_at. Nếu chưa có user_information thì profile=null; trường chưa điền giữ null theo DB.
- permissions: mảng mã quyền hiện tại lấy từ DB ở mỗi lần đọc hồ sơ.
GET /auth/profile dùng cùng Bearer và chỉ trả data là object profile gồm user_id, full_name, phone, address, ava_storage_reference, created_at, updated_at; nếu chưa có hồ sơ thì data=null. Không kèm account/role/permissions.
Không trả access_token/expires_in, refresh token, password/password_hash, meta hoặc requestId trong hai response này. Danh tính lấy từ Bearer đã xác thực; không nhận user_id từ query/body.

### Refresh và thu hồi phiên
- Login/refresh giữ envelope success, code, message, data. Data chỉ gồm access_token (JWT), expires_in (giây) và account (user_id, username, email, role.role_code). Không trả permissions, hồ sơ, refresh token hoặc meta/requestId; permissions/hồ sơ lấy qua GET /auth/me. Refresh token chỉ xuất hiện trong Set-Cookie. ID nằm trong giới hạn số nguyên an toàn trả dạng số; BIGINT lớn hơn giữ dạng chuỗi.
- POST /auth/refresh dùng body {}, cookie và Origin đúng CORS_ORIGIN. FE gọi fetch với credentials: 'include'; không cần Bearer. Refresh token chỉ dùng một lần; Lua rotation nguyên tử. FE phải gộp yêu cầu refresh để tránh refresh đồng thời, kể cả giữa nhiều tab.
- Hash refresh đã dùng tồn tại đến hết hạn để phát hiện replay. Dùng lại token cũ thu hồi cả nhóm, bao gồm access token mới. Access token trước rotation vẫn hợp lệ đến hết TTL nếu nhóm chưa bị thu hồi.
- Logout bằng Bearer vẫn tương thích; khi access token hết hạn có thể logout bằng refresh cookie + Origin. Logout thu hồi nhóm hiện tại và xóa cookie. Logout-all thu hồi các nhóm hiện có của user, bao gồm access token kiểu cũ; login sau đó tạo phiên mới bình thường.
- Token access kiểu cũ (Redis value chỉ có user_id) vẫn dùng được đến hết TTL/logout; cần login lại để có refresh cookie.
- Refresh thiếu/sai/hết hạn hoặc tài khoản không ACTIVE: 401 và xóa cookie. Origin sai/thiếu khi dùng cookie: 403. Redis lỗi: 503, không xóa cookie để có thể thử lại.
- Cookie host-only, Path=/api/v1/auth, SameSite=lax mặc định. Local HTTP dùng REFRESH_COOKIE_SECURE=false. Production luôn Secure (không cho cấu hình false), yêu cầu HTTPS. Nếu FE/API khác site, đặt REFRESH_COOKIE_SAME_SITE=none và REFRESH_COOKIE_SECURE=true; CORS_ORIGIN phải là origin FE chính xác. Cookie bên thứ ba vẫn phụ thuộc chính sách trình duyệt.
- Mọi login/logout có Origin đều kiểm tra allowlist; refresh và logout bằng cookie bắt buộc Origin. CORS riêng lẻ không được dùng thay kiểm tra CSRF này.
- Thu hồi nhóm tạo blacklist của family và xóa family key; các token hash còn lại tự hết TTL. Logout-all đổi generation ngẫu nhiên của user; generation được giữ để phiên cũ không thể sống lại. Mất generation key cũng khiến phiên bị từ chối.

### Blacklist trong Redis
- Blacklist là danh sách từ chối token/nhóm phiên bị thu hồi trước khi hết hạn. Token đã hết hạn hoặc không tồn tại bị từ chối trực tiếp, không tạo bản ghi blacklist.
- Key `hrmss:auth:blacklist:access:<sha256>` chặn access token; `hrmss:auth:blacklist:refresh:<sha256>` đánh dấu refresh token đã dùng/thu hồi; `hrmss:auth:blacklist:family:<id>` chặn toàn bộ nhóm. Không lưu token thô.
- Rotation nguyên tử ghi refresh token cũ vào blacklist với lý do `rotated`. Khi token này xuất hiện lại, server vẫn kiểm tra replay và thu hồi nhóm; không chỉ trả 401 rồi bỏ qua việc thu hồi.
- Logout bằng Bearer ghi blacklist access token và nhóm; logout bằng cookie ghi blacklist refresh token và nhóm. Những token khác trong nhóm bị chặn ngay bởi family/generation; khi access token đó được gửi lại, hash của nó cũng được ghi blacklist.
- Logout-all đổi generation trước để chặn ngay các phiên cũ, sau đó SCAN theo đợt và ghi blacklist cho access/refresh token thuộc generation vừa thu hồi, kể cả access token kiểu cũ. Phiên của user khác và phiên login sau mốc đổi generation được giữ nguyên. Nếu thao tác Redis lỗi, API trả 503; việc thu hồi đã thực hiện không bị hoàn tác.
- TTL blacklist bằng TTL còn lại của token/nhóm lúc bị thu hồi, tự xóa khi hết hạn. Thao tác lặp không kéo dài TTL hoặc ghi đè lý do đầu tiên. Không có blacklist vĩnh viễn và không cần job dọn.
- Kiểm tra blacklist nằm trong repository cùng các thao tác Lua; Redis lỗi trả 503, không cho qua bước xác thực. API và định dạng response không thay đổi.

### Xem trước tiền khi đặt lịch
`POST /customer/requests/quote-preview` (request.create.own): body `{ items: [{ service_id, quantity | qty }], voucher_code? }` (không nhận trường khác). Cùng cách tính với `POST /customer/requests` (gộp dòng trùng, combo, voucher; công thức ở `shared/pricing/formulas.js`), không lưu gì, không dùng voucher → 200 `QUOTE_PREVIEW`, `data { lines[{ service_id, service_name, unit_price, quantity, line_total }], goods_amount, product_discount_amount, combo_discount_amount, combo_label, voucher_code, voucher_discount_amount, estimated_total, pricing_pending, tier { tier_code, warranty_days, part_discount_percent } }`. Lỗi giống lúc đặt: 400 INVALID_SERVICE / VALIDATION_ERROR, 404 VOUCHER_NOT_FOUND, 409 VOUCHER_NOT_AVAILABLE / VOUCHER_EXPIRED / VOUCHER_NOT_APPLICABLE. App chỉ hiển thị số này, không tự tính.

### Phân việc: tự động gán thợ, văn phòng gán thợ, thợ bật/tắt nhận việc
- **Tự động gán** (module `dispatch`) chạy khi khách đặt đơn, khi thợ trả việc và khi văn phòng duyệt bảo hành. Lọc thợ: role TECHNICIAN, tài khoản ACTIVE, đang làm (`employment_status = active`), **đang bật nhận việc**, đúng chuyên môn (thợ phải được gán chuyên môn phủ mọi danh mục dịch vụ của đơn; chưa gán chuyên môn = không được bắn đơn), giữ < 3 việc, không có việc khác trùng khung giờ hẹn (không có giờ kết thúc tính 2 giờ), chưa từ chối / trả đơn này. Chấm điểm: 40% ít việc, 35% gần nhà khách (vị trí GPS đang chia sẻ; thiếu tọa độ = 0,5), 25% số sao (chưa có = 0,5). Thợ khách chỉ định (`preferred_technician_code` = `employee_code`) được gán trước nếu đủ điều kiện. Gán thẳng (`assignment_source = SYSTEM`), báo thợ `JOB_ASSIGNED` và khách `TECH_ASSIGNED`.
- **Không gán được** → mở đơn cho thợ tự nhận (`opened_to_technicians_at`) và báo `NEW_OPEN_REQUEST` cho thợ đúng chuyên môn đang bật nhận việc. `GET /technician/jobs/open-requests` chỉ còn hiện đơn đã mở; tự nhận đơn chưa mở → 409 `REQUEST_NOT_AVAILABLE`.
- `POST /customer/requests` trả thêm `dispatch { auto_assigned, opened_to_market }`; đơn có thể đã `ASSIGNED` ngay trong response. Thợ trả việc (`POST /technician/jobs/:id/release`) trả thêm `release.reassigned`.
- **Văn phòng** (quyền `request.manage`):
  - `GET /office/requests/:id/candidates` → `data { request_id, request_status, candidates[{ technician_id, full_name, employee_code, eligible, reasons[], preferred, active_jobs, distance_m, rating_average, score }] }`, xếp: đủ điều kiện trước, thợ khách chỉ định, điểm cao. `reasons`: `NOT_ACCEPTING_JOBS`, `SPECIALTY_MISMATCH`, `MAX_ACTIVE_JOBS`, `TIME_CONFLICT`, `DECLINED`.
  - `POST /office/requests/:id/assign` body `{ technician_id }` → 200 `TECHNICIAN_ASSIGNED`, `data { request_id, request_status: 'ASSIGNED', assignment_id, technician_id, assignment_source: 'MANAGER', reassigned }`. Đơn `RECEIVED` → gán; đơn `ASSIGNED` mà thợ cũ chưa xuất phát → đổi thợ (thợ cũ nhận `JOB_REASSIGNED`). Văn phòng được gán thợ từng từ chối đơn. Lỗi: 404 `REQUEST_NOT_FOUND` / `TECHNICIAN_NOT_FOUND`, 409 `TECHNICIAN_NOT_ELIGIBLE` (`errors[].message` = mã lý do), `ALREADY_ASSIGNED`, `CANNOT_REASSIGN` (thợ đã xuất phát / đang làm), `INVALID_REQUEST_STATE`, `REQUEST_NOT_AVAILABLE`.
- **Hồ sơ làm việc của thợ** `GET /technician/profile` → `{ work_area, is_accepting_jobs, specialties[{ category_id, category_name, is_active }], accepts_all_categories }`. `specialties` = loại dịch vụ ADMIN đã gán (chuyên môn); rỗng thì `accepts_all_categories: true` (nhận mọi loại đơn).
- **Thợ bật / tắt nhận việc**: `GET /technician/profile` trả thêm `is_accepting_jobs`; `PATCH /technician/profile/availability` body `{ is_accepting_jobs: true|false }` → 200 `AVAILABILITY_UPDATED`. Tắt: không được tự gán, không nhận thông báo việc mới, tự nhận đơn → 409 `NOT_ACCEPTING_JOBS`; việc đang giữ không đổi.

### Realtime (Socket.IO)
- Kết nối: cùng host với API, `path: '/api/socket.io'` (đi qua Caddy `/api/*`), `auth: { token: <access token> }` (hoặc header `Authorization: Bearer`). Origin phải thuộc `CORS_ORIGIN` hoặc không có Origin (app native). Token sai/hết hạn/đã thu hồi → `connect_error` với `err.data.code` = `UNAUTHENTICATED`; Redis/DB lỗi → `SERVICE_UNAVAILABLE`. Mỗi 60 giây server xác thực lại token: hết hạn / logout / bị khóa → phát `session:expired { code }` rồi ngắt; app refresh token và kết nối lại với token mới.
- Phòng: mỗi tài khoản tự vào phòng riêng. Mở màn chi tiết đơn thì `emitWithAck('request:subscribe', { request_id })` → `{ ok: true }` hoặc `{ ok: false, code: VALIDATION_ERROR | FORBIDDEN | SERVICE_UNAVAILABLE }`; chỉ khách sở hữu đơn, thợ đang được phân công (ACTIVE), thợ đã nộp biên bản hoàn thành khi đơn còn chờ thanh toán (`PENDING_PAYMENT`, `PARTIALLY_PAID_RECEIVABLE`) hoặc người có `request.manage` mới vào được, mất quyền thì bị đưa ra khỏi phòng ở lần kiểm tra kế tiếp. Rời màn: `request:unsubscribe { request_id }`.
- Phòng `office`: tài khoản có `request.manage` (mặc định ADMIN, MANAGER, OFFICE_STAFF) tự vào khi kết nối, nhận `request:status` và `request:updated` của **mọi** đơn (web điều phối không cần subscribe từng đơn). Mất quyền → rời phòng ở lần xác thực lại kế tiếp.
- Sự kiện server → app (chỉ phát sau khi transaction commit):
  - `notification:new { type, title, body, icon, request_id }` → người nhận; cùng nội dung với `GET /notifications`.
  - `request:status { request_id, previous_status, new_status, changed_at }` → phòng của đơn và phòng `office` mỗi lần đơn đổi trạng thái (mọi luồng: tạo đơn, gán thợ, thợ làm việc, thanh toán, nghiệm thu, hủy, scheduler…; phát từ hook ghi `request_status_history`).
  - `request:updated { request_id, type }` → phòng của đơn (và phòng `office`) mỗi khi đơn có thông báo mới (thợ nhận, đang đến, đến nơi, báo giá, nộp biên bản, hủy...). App gọi lại `GET /customer/requests/:id` hoặc `GET /technician/jobs/:id` để lấy dữ liệu mới, không suy trạng thái từ payload.
  - `technician:location { request_id, latitude, longitude, location_accuracy, location_sharing_enabled, updated_at }` → phòng của đơn khi thợ gửi `PUT /technician/jobs/location` trong lúc đang trên đường tới (đã bấm "đang đến", chưa check-in, đang bật chia sẻ).
- Socket chỉ để cập nhật nhanh khi app đang mở; dữ liệu gốc vẫn là REST. Mất kết nối (khóa màn hình, chuyển app) → khi kết nối lại gọi lại API, có thể polling 15 giây làm dự phòng. Thông báo khi app tắt (push FCM/Expo) chưa làm.

### Tọa độ nhà khách và check-in theo bán kính
- Sổ địa chỉ (`POST/PATCH /customer/addresses`, `new_address` khi đặt đơn) nhận thêm `latitude`, `longitude` (số; gửi đủ cả hai hoặc không gửi; PATCH gửi `null` cả hai để xóa) do app lấy từ ghim bản đồ / GPS máy. Server không tự đổi địa chỉ ra tọa độ. Địa chỉ trả kèm `latitude`, `longitude` (null = chưa có).
- Lúc đặt đơn, tọa độ của địa chỉ được chụp vào đơn (`service_latitude/longitude`; đơn bảo hành chép từ đơn gốc). App Thợ nhận `job.request.service_location { latitude, longitude } | null`; `GET /customer/requests/:id/tracking` trả `destination` cùng dạng.
- `PATCH /technician/jobs/:id/arrive`: khi đơn có tọa độ, thợ phải ở trong `CHECKIN_RADIUS_M` (mặc định 200 m; 0 = tắt kiểm tra cho dev/demo). Sai số `location_accuracy` được trừ tối đa 100 m. Xa quá → 409 `TOO_FAR_FROM_CUSTOMER` (message ghi khoảng cách). Thành công trả thêm `check_in_distance_m` (null = không kiểm tra). Đơn chưa có tọa độ check-in như cũ.

### Phí khi hủy đơn
Khách chỉ tự hủy được khi còn > 1 giờ tới giờ hẹn (trong vòng 1 giờ thợ có thể đang đi → 409 CANCEL_TOO_LATE, gọi hotline) và hủy như vậy không mất phí. Từ chối báo giá trước khi thợ đi cũng miễn phí. Chỉ khi khách từ chối báo giá phát sinh lúc thợ đã đến kiểm tra (báo giá SUPPLEMENTAL bị REJECTED) thì `GET /customer/requests/:id/bill` của đơn hủy mới có `amount_due` = phí kiểm tra (`INSPECTION_FEE_VND`).

### Sửa xong → khách kiểm tra máy và thanh toán → văn phòng nghiệm thu
- `PATCH /technician/jobs/:id/complete` → đơn `PENDING_PAYMENT` (khách kiểm tra thiết bị rồi trả tiền; khách nhận `PAYMENT_DUE`). Thợ thu đủ tiền mặt (`cash_collected: true`) hoặc đơn 0đ (bảo hành, khắc phục) → `READY_FOR_ACCEPTANCE` ngay. `completion.request_status` trả đúng trạng thái sau cùng.
- Mỗi khoản tiền được ghi nhận (khách bấm đã trả tiền mặt, webhook SePay, văn phòng xác nhận) chốt lại trạng thái đơn đã sửa xong: trả đủ → `READY_FOR_ACCEPTANCE`, trả thiếu → `PARTIALLY_PAID_RECEIVABLE`. Response thanh toán trả `request_status` mới.
- `POST /office/requests/:id/acceptance` chỉ khi đã trả đủ: còn thiếu → 409 `PAYMENT_REQUIRED` (`errors[0].message` = số tiền còn thiếu). Đơn cũ đang `PENDING_REVIEW` vẫn nghiệm thu được nếu đã trả đủ. Hàng chờ `GET /office/requests` mặc định: `READY_FOR_ACCEPTANCE`, `PENDING_REVIEW`, `WARRANTY_PENDING`; lọc thêm `?status=PENDING_PAYMENT|PARTIALLY_PAID_RECEIVABLE`.
- Danh sách đơn của khách `status=ACTIVE` gồm cả 2 trạng thái chờ tiền và đơn bảo hành đang xử lý (`WARRANTY_PENDING`, `OUT_OF_WARRANTY`); khách đánh giá được khi đơn đã sửa xong.
- Lịch sử đơn: `GET /customer/requests` nhận `status` (`ALL` | `ACTIVE` | `COMPLETED` | `CANCELLED` | một mã trạng thái), `search` (mã đơn, chứa chuỗi, ≤ 50 ký tự), `from` / `to` (`YYYY-MM-DD`, giờ VN, tính trọn ngày, theo ngày tạo đơn), `page`, `limit` (≤ 50). `GET /technician/jobs` nhận `status` (`ACTIVE` mặc định | `ENDED` đã hoàn thành | `CANCELLED` đã trả việc / bị đổi thợ | `ALL`), `search`, `from` / `to` (theo ngày nhận việc), `page`, `limit` (≤ 50). `from` > `to` hoặc ngày sai dạng → 400.

### Chi phí phát sinh, linh kiện thợ mua ngoài
- Báo giá phát sinh (sau khi check-in) được **cộng thêm** vào giá đã đặt nên chỉ chứa phần phát sinh: dòng trùng dịch vụ đã đặt (theo `request_service_id`, hoặc `SERVICE` trùng tên dịch vụ) → 400 `QUOTATION_DUPLICATES_BOOKED_SERVICE` (`errors[].field = items.<index>`). Loại báo giá do server quyết (trước khi xuất phát = `INITIAL` thay giá đã đặt, sau check-in = `SUPPLEMENTAL` cộng thêm); `quotation_type` không bắt buộc và chỉ để tham khảo: gửi khác loại đó thì server vẫn dùng loại của mình (ghi log cảnh báo). Còn báo giá đang chờ duyệt (`SENT`) hoặc khách đang yêu cầu báo giá lại báo giá trước khi đi (`INITIAL` `REVISION_REQUESTED`) thì không xuất phát / check-in được → 409 `QUOTATION_PENDING` / `QUOTATION_REVISION_PENDING`. Danh sách `quotations` và `items` luôn theo thứ tự tạo (phần tử cuối là báo giá mới nhất).
- Thợ gửi báo giá phát sinh như cũ (`POST /technician/jobs/:id/quotation` sau khi check-in); dòng `MATERIAL` / `OTHER` thêm `external_purchase: true` khi phải mua linh kiện ngoài (dòng khác → 400). Khách duyệt trên app (`quotation-decision`) rồi thợ mới mua.
- Hóa đơn: báo giá ban đầu (INITIAL, trước khi thợ đi) thay tiền đã đặt; báo giá phát sinh (SUPPLEMENTAL) **cộng thêm** vào tiền dịch vụ / báo giá ban đầu. `bill` có thêm `supplemental_total`, `external_purchase_total`.
- Mua xong: tải ảnh biên lai `POST /uploads` (`job_id`, nên dùng `evidence_type: DOCUMENT`) → `PATCH /technician/jobs/:id/quotation-items/:itemId/receipt` body `{ attachment_id }` → 200 `RECEIPT_ATTACHED` (gửi lại = thay ảnh). Lỗi: 404 `QUOTATION_ITEM_NOT_FOUND`, 409 `NOT_EXTERNAL_PURCHASE`, `QUOTATION_NOT_APPROVED`, `INVALID_VISIT_STATE`, 400 `INVALID_PHOTO` (ảnh không phải của việc này).
- Nộp biên bản khi còn dòng mua ngoài đã duyệt mà chưa có biên lai → 409 `RECEIPT_REQUIRED` (`errors[]`: `field: quotation_items.<id>`, `message` = tên linh kiện).
- Dòng báo giá (app Khách, app Thợ, văn phòng) có thêm `quotation_item_id`, `is_external_purchase`, `receipt_attachment_id`; xem ảnh bằng `GET /uploads/:id` (khách của đơn, thợ của việc, và văn phòng có `request.manage`).

### Khách đổi lịch / sửa đơn
`PATCH /customer/requests/:id`: sửa được khi chưa có thợ (`RECEIVED`) hoặc đã có thợ nhưng thợ chưa bấm xuất phát (`ASSIGNED`). Còn ≤ 1 giờ tới giờ hẹn → 409 `EDIT_TOO_LATE`; giờ mới phải cách hiện tại > 1 giờ (400); thợ đã xuất phát / đơn đang làm → 409 `CANNOT_EDIT`; đã có thợ thì không đổi `preferred_technician_code` (gửi lại giá trị cũ thì được). Đổi giờ khi đã có thợ: thợ không trùng lịch ở giờ mới thì giữ (thợ nhận `JOB_RESCHEDULED`), trùng lịch thì đơn về `RECEIVED` và tự gán thợ khác; response có thêm `technician_kept`, `reassigned`.

### Văn phòng: danh sách đơn, đặt hộ hotline, hủy đơn, khắc phục (module `office-requests`, quyền `request.manage`)
- `GET /office/requests/all?status=&search=&request_type=&source=&page=&limit=` → 200 `OFFICE_REQUESTS_RETRIEVED`. `status`: `ALL` (mặc định), nhóm `WAITING_TECHNICIAN`, `IN_SERVICE`, `AWAITING_PAYMENT`, `AWAITING_ACCEPTANCE`, `WARRANTY_REVIEW`, `COMPLETED`, `CANCELLED` hoặc một mã trạng thái; `search` theo mã đơn / tên / SĐT liên hệ; `source` `APP|HOTLINE|REWORK`. Item: `request_id, request_code, request_type, request_source, request_status, status_label, original_request_id, customer { customer_id, customer_name, has_account }, contact_name, contact_phone, address_text, preferred_time, preferred_time_end, estimated_total, created_at, updated_at`; mới nhất trước.
- `GET /office/requests/:id` → chi tiết như `GET /customer/requests/:id` (SĐT không che).
- `POST /office/requests` (hotline) → 201 `REQUEST_CREATED`: body giống `POST /customer/requests` + `customer_id` (khách có sẵn) **hoặc** `customer { name, phone, email? }` (tìm theo SĐT, nhận cả `0…`/`+84…`; chưa có thì tạo hồ sơ khách không tài khoản). Cùng luật đặt đơn (giá, voucher, chặn trùng, tự gán thợ); `request_source = HOTLINE`; khách có app nhận `REQUEST_CREATED_BY_STAFF`. Response như đặt đơn + `customer { customer_id, customer_name, has_account, created }`. 404 `CUSTOMER_NOT_FOUND`.
- `POST /office/requests/:id/cancel` body `{ reason }` (≥ 5 ký tự) → 200 `REQUEST_CANCELLED` `{ request_id, request_status: 'CANCELLED_BY_STAFF', voucher_returned }`. Hủy được khi `RECEIVED, ASSIGNED, IN_PROGRESS, DIAGNOSED_PENDING_QUOTATION, WARRANTY_PENDING, OUT_OF_WARRANTY`; còn lại 409 `CANNOT_CANCEL`. Đóng phân công, hủy lượt đến và báo giá đang chờ, trả voucher, báo thợ (`REQUEST_CANCELLED`) và khách (`REQUEST_CANCELLED_BY_STAFF`).
- `POST /office/requests/:id/rework` body `{ preferred_time, preferred_time_end?, note }` (văn phòng đã gọi xác nhận với khách) → 201 `REWORK_CREATED`: đơn gốc STANDARD đã `COMPLETED` trong vòng **3 ngày** → tạo đơn khắc phục `KP-…` (`request_type = WARRANTY`, `request_source = REWORK`, 0đ, `RECEIVED`) và cử lại thợ đã làm đơn gốc nếu thợ nhận được. Response `{ request, original_technician { technician_id, assigned, reasons[] } }`; `assigned: false` (thợ trùng lịch / đủ việc / tắt nhận việc / nghỉ: `reasons`) → văn phòng chọn thợ bằng `GET :id/candidates` + `POST :id/assign`. Lỗi 409 `NOT_COMPLETED`, `NOT_REWORKABLE` (đơn bảo hành), `REWORK_WINDOW_EXPIRED` (quá 3 ngày → dùng bảo hành), `WARRANTY_ALREADY_OPEN`.

### Tác vụ định kỳ (module `scheduler`)
Chạy trong tiến trình API mỗi 60 giây (`SCHEDULER_ENABLED=false` để tắt; mốc thời gian ở `scheduler.policy.js`). Mỗi mục một transaction, khóa dòng và kiểm tra lại điều kiện; cảnh báo đánh dấu mốc (`unassigned_alerted_at`, `quotation.reminded_at`, `technician_assignment.late_alerted_at`) nên chỉ gửi một lần, chạy nhiều instance không trùng. Hệ thống đổi trạng thái ghi lịch sử với `changed_by = NULL`. "Văn phòng" = mọi tài khoản ACTIVE có quyền `request.manage`; `GET /notifications` mở cho OFFICE_STAFF, MANAGER, ADMIN để xem các cảnh báo này (mỗi người chỉ thấy thông báo của mình).
- Đơn `RECEIVED` đã quá giờ hẹn → tự hủy (`CANCELLED_BY_STAFF`), trả voucher, báo khách và văn phòng (`REQUEST_AUTO_CANCELLED`).
- Đơn `RECEIVED` chờ thợ ≥ 30 phút (từ lúc mở cho thợ tự nhận / tạo) hoặc còn ≤ 2 giờ tới giờ hẹn → báo văn phòng `REQUEST_UNASSIGNED`.
- Báo giá `SENT` quá 24 giờ (báo giá trước khi thợ đi: tới giờ hẹn) → tự hủy đơn như khách từ chối (báo giá phát sinh tại nhà vẫn tính phí kiểm tra theo luật hóa đơn). Chưa trả lời sau 30 phút → nhắc khách `QUOTE_REMINDER`.
- Tới giờ hẹn mà thợ chưa bấm xuất phát → báo văn phòng và thợ `TECHNICIAN_LATE`, báo khách `TECHNICIAN_DELAYED`.

### Các bước thực hiện (checklist thi công)
- Quy trình mẫu theo dịch vụ ở bảng `service_procedure_step` (hiện chỉ seed bằng `database/seed.sql`, chưa có API quản trị). Khi khách đặt đơn thường (`POST /customer/requests`), quy trình của từng dịch vụ được chụp vào `request_procedure_step` theo từng dòng dịch vụ; sửa mẫu sau đó không đổi đơn cũ. Đơn bảo hành và đơn tạo trước tính năng này không có bước → `procedure: null`, không chặn hoàn thành.
- `procedure` có trong `GET /customer/requests/:id` và trong mọi `job` của app Thợ: `{ progress_percent, done_steps, total_steps, current_step { step_id, service_name, step_no, title } | null, services[{ request_service_id, service_id, service_name, steps[{ step_id, step_no, title, items, measures, require_photo, is_required, status, checked_items, measurements, note, done_at, photo_ids? }] }] }`. `progress_percent` = số bước DONE/SKIPPED / tổng số bước. `photo_ids` chỉ có ở app Thợ.
- `GET /technician/jobs/:id/procedure` → `data { procedure }`.
- `PATCH /technician/jobs/:id/procedure/:stepId` (visit.update.assigned, việc ACTIVE của chính thợ, đã check-in): body `{ status: DONE|SKIPPED|PENDING, checked_items?: string[] (phải nằm trong items), measurements?: { key: số } (key phải nằm trong measures, gộp với số đã ghi), photo_ids?: id[] (ảnh của chính thợ cho việc này, tải qua POST /uploads với job_id), note? }` → `data { job }`. Lỗi: chưa check-in 409 INVALID_VISIT_STATE; bước không thuộc đơn 404 PROCEDURE_STEP_NOT_FOUND; bỏ qua bước bắt buộc 409 STEP_REQUIRED; SKIPPED thiếu note, item/key lạ 400 VALIDATION_ERROR; DONE thiếu số đo 400 MEASUREMENTS_REQUIRED; DONE thiếu ảnh khi require_photo 400 PHOTO_REQUIRED; ảnh không thuộc việc 400 INVALID_PHOTO. Mỗi lần đổi trạng thái ghi 1 dòng `repair_progress_update` (% tự tính) nên màn theo dõi cũ vẫn chạy; nút 25/50/75/100% không cần nữa.
- `PATCH /technician/jobs/:id/complete` trả 409 PROCEDURE_INCOMPLETE khi còn bước bắt buộc chưa DONE; `errors[]` liệt kê từng bước (`field: procedure.<step_id>`).

## Cấu trúc
route -> controller -> service -> repository -> database. Body/query/ID nghiệp vụ được validate tại service; route giữ guard xác thực/phân quyền/Origin và kiểm tra query/body rỗng, tránh parse cùng schema hai lần; model chỉ cấu hình bảng/cột/khóa/cột ẩn. SQL có tham số, credentials login tách khỏi dữ liệu công khai. Mọi API bảo vệ cần kiểm tra authentication + permission + ownership phù hợp.
Response thành công: success, code, message, data. Không tạo/trả requestId hoặc header X-Request-Id; logger cũng không chứa requestId. Lỗi thêm errors, data=null. 400 input, 401 auth, 403 quyền, 404 route, 409 trùng, 413 body lớn, 429 rate limit, 500 nội bộ, 503 dependency.

## Kiểm thử
npm test: unit/API tests; integration PostgreSQL chỉ chạy khi có PG_TEST_DATABASE_URL trỏ DB test riêng đã nạp schema. Không dùng DB đang làm việc cho các bài này.

Test vòng đời refresh với Redis thật (namespace ngẫu nhiên, tự dọn): `$env:REDIS_SESSION_TEST='1'; node --test backend/test/refresh-session.test.js` (mã đặt lại mật khẩu: `backend/test/password-reset.test.js`). Dữ liệu user được giả lập; nếu đồng thời đặt PG_TEST_DATABASE_URL tới DB TEST riêng, bài HTTP login/refresh/logout-all dùng cả PostgreSQL và Redis thật. Bỏ biến REDIS_SESSION_TEST sau khi chạy. Không dùng FLUSHDB/FLUSHALL.

## Chưa triển khai
Sửa hồ sơ/đổi mật khẩu, đổi role, audit quản trị, FE và các nghiệp vụ sửa chữa/thanh toán đầy đủ.

.env, .local, node_modules và log đã gitignore. Không commit mật khẩu thực hoặc file report tài khoản Development.

## Nâng cấp và test
- Trùng tên dịch vụ trong cùng danh mục: service chặn không phân biệt hoa thường; DB có thêm UNIQUE (category_id, service_name).
- Khóa/vô hiệu hóa tài khoản thu hồi phiên; mở lại cần login mới. Transaction bảo vệ ADMIN hoạt động cuối cùng kể cả có yêu cầu đồng thời.
- Logger JSON dùng giờ Việt Nam (+07:00), sự kiện phiên; không ghi mật khẩu/token/body. LOG_LEVEL=debug để theo dõi service.
- `npm run test:full`: PostgreSQL/Redis local; tạo DB test riêng từ database/schema.sql + seed.sql và tự dọn. Không chạy với DB production.
- Hướng dẫn Postman: backend/docs/POSTMAN.md; collection 44 request. Không export mật khẩu/token thật.
