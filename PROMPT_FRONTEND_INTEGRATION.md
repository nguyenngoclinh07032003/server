# PROMPT: DỰNG GIAO DIỆN & TÍCH HỢP API BACKEND (HRMSS - HOME REPAIR MANAGEMENT SYSTEM)

Chào bạn, tôi đang phát triển Frontend cho dự án Hệ thống Quản lý Dịch vụ Sửa chữa Nhà cửa (HRMSS).
Backend của dự án đã được triển khai sẵn trên VPS và sẵn sàng để tích hợp API.

Dưới đây là thông số kỹ thuật, quy chuẩn response và toàn bộ danh sách API endpoint để bạn dựng giao diện & gọi API chính xác nhất:

---

## 1. THÔNG SỐ KẾT NỐI (SERVER CONFIGURATION)

* **Base URL (VPS - Khuyên dùng qua HTTPS có chứng chỉ SSL)**: `https://server.hrmss.cyou/api/v1`
* **Base URL (VPS - Direct IP qua Caddy)**: `http://103.161.17.241/api/v1`
* **Localhost (khi test local backend)**: `http://localhost:5000/api/v1` (hoặc `http://localhost:3000/api/v1`)
* **Header bắt buộc khi gửi dữ liệu JSON**: `Content-Type: application/json`
* **Header chứng thực khi đã đăng nhập**: `Authorization: Bearer <access_token>`
* **Cơ chế xác thực (Authentication)**:
  - Khi login (và refresh) thành công, Backend trả về `access_token` (JWT chuẩn RFC 7519, ký HS256, sống 15 phút), `expires_in` (số giây còn lại, thường là `900`; có thể nhỏ hơn khi phiên 7 ngày sắp hết) và `account` (`user_id`, `username`, `email`, `role.role_code`) cho app. FE tự tính mốc hết hạn bằng `Date.now() + expires_in * 1000`.
  - Payload JWT (decode base64url phần giữa để đọc; client **không** verify vì không có khóa): `{ "sub": "<user_id dạng chuỗi>", "role": "ADMIN", "jti": "...", "iat": <giây>, "exp": <giây> }`. Hồ sơ và `permissions` lấy qua `GET /auth/me`. BE luôn đọc lại role/trạng thái từ DB ở mỗi request.
  - Cookie `hrmss_refresh` (refresh token, sống tối đa 7 ngày) sẽ được trình duyệt tự động lưu (`HttpOnly; Secure; SameSite=None; Path=/api/v1/auth`).
  - Frontend Axios/Fetch client **bắt buộc cấu hình `withCredentials: true`** (hoặc `credentials: 'include'`) để trình duyệt tự động gửi cookie refresh token khi gọi `/auth/refresh` và `/auth/logout`.

---

## 2. QUY CHUẨN FORMAT DỮ LIỆU CỦA BACKEND

Tất cả các API của hệ thống đều tuân thủ chặt chẽ định dạng chuẩn:

### Response thành công (HTTP 200 / 201):
```json
{
  "success": true,
  "code": "REQUEST_LIST",
  "message": "Thành công.",
  "data": { ... }
}
```

### Response lỗi (HTTP 400 / 401 / 403 / 404 / 409 / 429 / 500):
```json
{
  "success": false,
  "code": "VALIDATION_ERROR",
  "message": "Thông tin lỗi hiển thị cho người dùng",
  "data": null,
  "errors": [
    { "field": "phone", "message": "Số điện thoại không hợp lệ" }
  ]
}
```

---

## 3. DANH SÁCH ROUTES & CÁC MÀN HÌNH CẦN DỰNG (THEO USER ROLES)

### 🟢 PHẦN 1: KHÁCH VÃNG LAI & XÁC THỰC (GUEST & AUTHENTICATION)
1. **Trang Danh mục Dịch vụ công khai (Màn hình #1)**:
   - `GET /services` hoặc `GET /customer/services` (Không cần token).
   - Hiển thị danh sách dịch vụ sửa chữa (điện nước, điện lạnh, đồ gỗ...) cho khách xem trước khi đăng ký/đặt lịch.
   - Mỗi item danh sách: `{ service_id, category_id, category_name, category_type_icon, category_icon, category_color_icon, service_name, base_price }` (không có mô tả).
   - `category_icon`: tên icon Lucide của danh mục (kebab-case, vd `"air-vent"`), `category_color_icon`: màu hex `"#rrggbb"`; `category_type_icon`: mã icon riêng của app mobile (vd `"may-lanh"`). Có thể `null` → FE dùng icon mặc định.
   - Chi tiết: `GET /services/:id` hoặc `GET /customer/services/:id` (Không cần token) → 200 `SERVICE_DETAIL_RETRIEVED`, `data: { service }` với `{ service_id, category_id, service_name, description, base_price, is_active, category_name, category_description, category_type_icon, category_icon, category_color_icon, images, booking_count, rating }` (`images`, `booking_count`, `rating` giải thích ở mục 7). ID sai → 400 `VALIDATION_ERROR`; dịch vụ không tồn tại, đang tắt hoặc thuộc danh mục đang tắt → 404 `SERVICE_NOT_FOUND`.
   - Quy trình thực hiện mẫu: `GET /customer/services/:id/procedure` (Không cần token) → 200 `SERVICE_PROCEDURE_RETRIEVED`, `data: { service_id, steps: [{ step_no, title, items, measures: [{ key, label, unit }], require_photo, is_required }] }`; dịch vụ chưa có quy trình → `steps: []`. Chi tiết luồng thợ tick bước: [backend/README.md](backend/README.md) mục "Các bước thực hiện".
2. **Đăng nhập hệ thống (Màn hình #2 / Login chung cho Customer, Technician, Admin)**:
   - `POST /auth/login`
   - Body:
     ```json
     {
       "identifier": "admin", // Hoặc username / email của KTV, Khách hàng
       "password": "Password123!"
     }
     ```
   - Nhận về:
     ```json
     {
       "success": true,
       "code": "LOGIN_SUCCESS",
       "message": "Thành công.",
       "data": {
         "access_token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxIiwicm9sZSI6IkFETUlOIiwi...",
         "expires_in": 900,
         "account": {
           "user_id": 1,
           "username": "admin",
           "email": "admin@hrmss.cyou",
           "role": {
             "role_code": "ADMIN"
           }
         }
       }
     }
     ```
   - *Điều hướng giao diện* theo `account.role.role_code` (hoặc `role` trong payload JWT):
     - `role === "ADMIN"`: Điều hướng vào **Admin Portal** (`/admin/dashboard` hoặc `/admin/accounts`).
     - `role === "CUSTOMER"`: Điều hướng vào **Customer Portal** (`/customer/dashboard`).
     - `role === "TECHNICIAN"`: Điều hướng vào **Technician Portal** (`/technician/dashboard`).
3. **Đăng ký tài khoản Khách hàng (Màn hình #3)**:
   - `POST /auth/signup`
   - Body:
     ```json
     {
       "username": "khachhang01",
       "email": "khachhang@gmail.com",
       "password": "Password123!",
       "confirm_password": "Password123!",
       "full_name": "Nguyễn Văn Khách",
       "phone": "0987654321",
       "address": "Số 10 Phạm Hùng, Cầu Giấy, Hà Nội"
     }
     ```
4. **Lấy thông tin tài khoản hiện tại (Restore Session / Auth Guard)**:
   - `GET /auth/me` (Header: `Authorization: Bearer <access_token>`).
   - Trả về thông tin `account`, `profile`, và `permissions` của user đang đăng nhập.
5. **Làm mới Token & Đăng xuất**:
   - `POST /auth/refresh` (Khi access token hết hạn 15 phút, trình duyệt gửi cookie `hrmss_refresh` để lấy access token mới).
   - `POST /auth/logout` (Đăng xuất xóa session hiện tại).
   - `POST /auth/logout-all` (Đăng xuất khỏi tất cả thiết bị).
   - `POST /auth/forgot-password` (Quên mật khẩu, không cần đăng nhập: `{ "identifier": "username hoặc email" }`). Luôn trả 200 `PASSWORD_RESET_REQUESTED` với cùng thông báo, kể cả khi tài khoản không tồn tại; FE chỉ hiển thị thông báo đó rồi chuyển sang màn nhập mã. Gọi quá nhiều → 429 `PASSWORD_RESET_RATE_LIMIT`.
   - `POST /auth/reset-password` (Đặt mật khẩu mới: `{ "identifier": "...", "otp": "123456", "new_password": "...", "confirm_password": "..." }`). Thành công → 200 `PASSWORD_RESET`, mọi phiên cũ bị thu hồi, FE chuyển về màn đăng nhập. Lỗi: 400 `VALIDATION_ERROR`, 400 `RESET_CODE_INVALID` (mã sai/hết hạn, mã hiệu lực 10 phút), 429 `RESET_CODE_LOCKED` (sai 5 lần, phải gửi lại yêu cầu quên mật khẩu).
---

### 🔵 PHẦN 2: DÀNH CHO KHÁCH HÀNG (CUSTOMER PORTAL / APP)
*(Yêu cầu Header: `Authorization: Bearer <access_token>`)*

1. **Hồ sơ cá nhân & Đổi mật khẩu (Màn hình #26 - UC 6-7)**:
   - `GET /auth/me` (Lấy thông tin tài khoản hiện tại).
   - `PATCH /auth/me/profile` (Cập nhật họ tên, sđt: `{ "full_name": "...", "phone": "..." }`).
   - `POST /auth/change-password` (Đổi mật khẩu: `{ "current_password": "...", "new_password": "...", "confirm_password": "..." }`).
2. **Chưa triển khai**: dashboard, yêu cầu sửa chữa, báo giá, sổ địa chỉ và lịch sử sửa chữa (`/customer/*`). Danh mục dịch vụ công khai xem PHẦN 1.

---

### 🟠 PHẦN 3: DÀNH CHO KỸ THUẬT VIÊN (TECHNICIAN PORTAL / APP)
**Chưa triển khai** (`/technician/*`: dashboard, lịch trực, vị trí GPS, công việc, chẩn đoán, vật tư, nghiệm thu, gia hạn).

---

### 🔴 PHẦN 4: DÀNH CHO QUẢN TRỊ VIÊN HỆ THỐNG (ADMIN PORTAL / DASHBOARD)
*(Yêu cầu Header: `Authorization: Bearer <access_token>`, Role = `ADMIN`, và tài khoản có quyền `user.read` / `user.create` / `user.update`)*

#### 1. Cấu hình xác thực quyền Admin trên Frontend (Admin Auth Guard)
- **Kiểm tra quyền**:
  Sau khi gọi `POST /auth/login` hoặc `GET /auth/me`, Frontend kiểm tra:
  ```typescript
  const roleCode = data.role || data.account?.role?.role_code;
  if (roleCode !== 'ADMIN') {
    throw new Error('Tài khoản không có quyền Quản trị viên (ADMIN).');
  }
  ```
- **Khôi phục phiên khi F5 / Reload trang**:
  Khi người dùng tải lại trang Admin, gọi `POST /auth/refresh` (cookie `hrmss_refresh` được tự động gửi kèm qua `withCredentials: true`), sau đó gọi `GET /auth/me` để lấy lại `access_token`, thông tin tài khoản và danh sách quyền `permissions`.

#### 2. Danh sách tài khoản người dùng & Phân trang / Tìm kiếm / Lọc (Màn hình #16 - UC 12)
* **Endpoint**: `GET /admin/accounts`
* **Quyền**: `account.read` (mặc định ADMIN) xem mọi tài khoản. Chỉ có `customer.read` (mặc định ADMIN, MANAGER, OFFICE_STAFF)
  thì **chỉ thấy khách hàng**: danh sách luôn lọc `role=CUSTOMER`, gửi `role` khác → `403 FORBIDDEN`. Không có quyền nào → 403.
  Trang "Quản lý khách hàng" kiểm tra `customer.read` (mục menu `customers` đã đổi sang quyền này).
* **Query Parameters**:
  | Tham số | Kiểu dữ liệu | Mặc định | Mô tả |
  | :--- | :--- | :--- | :--- |
  | `page` | `number` | `1` | Số trang (bắt đầu từ 1) |
  | `limit` | `number` | `10` | Số lượng bản ghi mỗi trang (tối đa 100) |
  | `search` | `string` | *(Trống)* | Tìm kiếm theo username, email, họ tên (`full_name`) hoặc SĐT |
  | `role` | `string` | *(Tất cả)* | Lọc theo vai trò: `ADMIN`, `MANAGER`, `OFFICE_STAFF`, `TECHNICIAN`, `CUSTOMER` |
  | `status` | `string` | *(Tất cả)* | Lọc theo trạng thái: `ACTIVE`, `INACTIVE`, `LOCKED` |

* **Ví dụ Request**:
  `GET /admin/accounts?page=1&limit=10&role=TECHNICIAN&status=ACTIVE&search=Nguyen`

* **Response Format**:
  ```json
  {
    "success": true,
    "code": "OK",
    "message": "Thành công.",
    "data": {
      "items": [
        {
          "user_id": 2,
          "username": "ktv_tuan",
          "email": "tuan.ktv@hrmss.cyou",
          "account_status": "ACTIVE",
          "role": {
            "role_id": 4,
            "role_code": "TECHNICIAN",
            "role_name": "Kỹ thuật viên"
          },
          "full_name": "Trần Anh Tuấn",
          "phone": "0981234567",
          "last_login_at": "2026-11-05T02:30:00.000Z",
          "created_at": "2026-11-01T08:00:00.000Z",
          "updated_at": "2026-11-01T08:00:00.000Z"
        }
      ],
      "pagination": {
        "page": 1,
        "limit": 10,
        "total": 45,
        "totalPages": 5
      }
    }
  }
  ```

#### 3. Xem chi tiết một tài khoản (Màn hình #16 - UC 13)
* **Endpoint**: `GET /admin/accounts/:id`
* **Quyền**: như danh sách. Chỉ có `customer.read` mà xem tài khoản không phải khách hàng → `404 ACCOUNT_NOT_FOUND`.
* **Response Format**:
  ```json
  {
    "success": true,
    "code": "OK",
    "message": "Thành công.",
    "data": {
      "account": {
        "user_id": 2,
        "username": "ktv_tuan",
        "email": "tuan.ktv@hrmss.cyou",
        "account_status": "ACTIVE",
        "role": {
          "role_id": 4,
          "role_code": "TECHNICIAN",
          "role_name": "Kỹ thuật viên"
        },
        "created_at": "2026-11-01T08:00:00.000Z",
        "last_login_at": "2026-11-05T02:30:00.000Z"
      },
      "profile": {
        "full_name": "Trần Anh Tuấn",
        "phone": "0981234567",
        "ava_storage_reference": null
      },
      "permissions": [
        "service.read",
        "assignment.update"
      ]
    }
  }
  ```

#### 4. Tạo mới tài khoản nội bộ (Màn hình #17 - UC 14)
* **Endpoint**: `POST /admin/accounts`
* **Quyền yêu cầu**: ADMIN có quyền `user.create` (mặc định luôn có) tạo được mọi vai trò nội bộ. MANAGER chỉ tạo được `OFFICE_STAFF` hoặc `TECHNICIAN`; chọn `ADMIN`/`MANAGER` → `403 FORBIDDEN` (FE nên ẩn 2 lựa chọn này với MANAGER).
* **Body Request**:
  ```json
  {
    "username": "ktv_hoangnam",
    "email": "nam.ktv@hrmss.cyou",
    "password": "Password123!",
    "confirm_password": "Password123!",
    "full_name": "Lê Hoàng Nam",
    "phone": "0912345678",
    "address": "Số 45 Cầu Giấy, Hà Nội",
    "role": "TECHNICIAN" // Bắt buộc một trong 4 vai trò nội bộ: "ADMIN" | "MANAGER" | "OFFICE_STAFF" | "TECHNICIAN"
  }
  ```
* **Lưu ý nghiệp vụ**:
  - Endpoint này **chỉ dành cho nhân sự nội bộ**, không chấp nhận `CUSTOMER`. Tạo tài khoản khách hàng dùng mục 4c.
  - Mật khẩu: Tối thiểu 8 ký tự, bao gồm ít nhất 1 chữ hoa, 1 chữ thường, 1 số và 1 ký tự đặc biệt.
  - `confirm_password` bắt buộc phải trùng khớp với `password`.
  - Nếu `username` hoặc `email` đã tồn tại, backend trả lỗi `409 ACCOUNT_ALREADY_EXISTS`.

#### 4c. Tạo tài khoản khách hàng hộ khách (12/11/2026)
* **Endpoint**: `POST /admin/accounts/customers`
* **Quyền**: `customer.create` (mặc định **ADMIN, MANAGER, OFFICE_STAFF**). Thiếu quyền → 403: ẩn nút "Tạo khách hàng" theo `permissions` của `GET /auth/me`. Mục menu "Quản lý khách hàng" giữ `customer.read`.
* **Body** (JSON, không nhận `role`, không có trường nhân sự):
  ```json
  { "username": "khachmoi", "email": "khachmoi@gmail.com", "password": "Matkhau@123", "confirm_password": "Matkhau@123",
    "full_name": "Nguyễn Văn A", "phone": "0912345678", "address": "12 Phố Huế, Hà Nội" }
  ```
  `phone` **bắt buộc** (9–15 chữ số, có thể bắt đầu bằng `+`); `address` tùy chọn.
* **Thành công** 201 `CUSTOMER_ACCOUNT_CREATED`:
  ```json
  { "account": { "user_id": 120, "username": "khachmoi", "email": "khachmoi@gmail.com", "account_status": "ACTIVE", "role": { "role_code": "CUSTOMER" } },
    "profile": { "full_name": "Nguyễn Văn A", "phone": "0912345678", "address": "12 Phố Huế, Hà Nội" },
    "customer": { "customer_id": 70, "linked_existing": true } }
  ```
* **Nghiệp vụ**:
  - Email coi như **đã xác thực** (nhân viên tạo hộ) → khách đăng nhập app và đặt đơn được ngay; gửi khách username + mật khẩu, nhắc đổi mật khẩu.
  - SĐT trùng **khách tổng đài chưa có tài khoản** (nhận cả `0…` và `+84…`) → tài khoản được nối vào hồ sơ khách đó (`linked_existing: true`), giữ nguyên lịch sử đơn và sổ địa chỉ; không tạo hồ sơ trùng. Hiện thông báo "Đã nối với khách hàng có sẵn".
  - Lỗi: `400 VALIDATION_ERROR` (thiếu SĐT, sai mật khẩu xác nhận, trường lạ), `409 ACCOUNT_ALREADY_EXISTS` (trùng username / email), `403` thiếu quyền.

#### 4b. Avatar tài khoản (tải ảnh khi tạo/sửa)
Ba API sau nhận avatar **cùng lúc** với dữ liệu tài khoản:

| Method | Endpoint | Ai dùng |
|---|---|---|
| POST | `/users` | Tạo tài khoản (quyền `user.create`) |
| PATCH | `/users/:id` | Sửa tài khoản (quyền `user.manage`, phạm vi như cũ: MANAGER không sửa ADMIN/MANAGER) |
| PATCH | `/users/me` | Mọi user tự đổi avatar của mình (kể cả CUSTOMER, TECHNICIAN) |

- Không đổi avatar: gửi JSON như cũ. Có avatar: gửi `multipart/form-data` gồm trường **`data`** = chuỗi JSON (đúng body JSON cũ) và **1 ảnh** ở trường **`avatar`** (JPEG/PNG/WebP, ≤ `UPLOAD_MAX_BYTES`, mặc định 5 MB). Chỉ đổi avatar thì có thể bỏ `data`.
  ```js
  const form = new FormData();
  form.append('data', JSON.stringify({ fullName: 'Lê Hoàng Nam', profile: { phone: '0912345678' } }));
  form.append('avatar', file);
  await api.patch(`/users/${id}`, form);
  ```
- Server cắt giữa ảnh thành hình vuông **512×512**, đổi sang WebP, bỏ metadata; lưu `UPLOAD_DIR/avatars/<user_id>/` và ghi key vào `user_information.ava_storage_reference`. Ảnh mới thay ảnh cũ (file cũ bị xóa sau khi lưu thành công). Lỗi ở bất kỳ bước nào thì không ghi gì và không để lại file.
- Response: `profile.avatarUrl` = `/api/v1/media/avatars/<user_id>/<uuid>.webp` (ghép domain API như ảnh dịch vụ, xem không cần token). Chưa có avatar → `null`: FE hiển thị chữ cái đầu của tên. Avatar cũ dạng link `http(s)` vẫn trả nguyên. API hồ sơ dạng snake_case (`/auth/me`, `/admin/accounts/:id`) có thêm `profile.avatar_url` theo cùng quy tắc.
- Xóa avatar: gửi `"profile": { "avatarUrl": null }` (JSON hoặc trong `data`). Gửi lại nguyên `avatarUrl` đang có (`/api/v1/media/...`) thì được bỏ qua, nên FE gửi cả object profile vẫn an toàn.
- Lỗi: `400 INVALID_UPLOAD` (`data` không phải JSON object, quá 1 ảnh, sai tên trường), `413 FILE_TOO_LARGE`, `415 UNSUPPORTED_FILE_TYPE` (không phải ảnh, kiểm tra theo nội dung file), `403 FORBIDDEN` (ngoài phạm vi).
- `POST /admin/accounts` **không** nhận avatar; dùng `POST /users`.

#### 5. Khóa / Mở khóa / Đổi trạng thái tài khoản (Màn hình #16 - UC 15)
* **Endpoint**: `PATCH /admin/accounts/:id/status`
* **Quyền**: ADMIN đặt được mọi trạng thái. MANAGER chỉ xóa mềm: đặt `LOCKED` hoặc `INACTIVE` cho tài khoản `OFFICE_STAFF`, `TECHNICIAN`, `CUSTOMER`; mở khóa (`ACTIVE`) hoặc tác động lên ADMIN/MANAGER (kể cả chính mình) → `403 FORBIDDEN`. Các API khác dưới `/admin/accounts` (danh sách, chi tiết, tạo, xóa cứng) chỉ ADMIN.
* **Body Request**:
  ```json
  {
    "status": "LOCKED" // "ACTIVE" | "INACTIVE" | "LOCKED"
  }
  ```
* **Lưu ý logic & an ninh đặc thù của Backend**:
  - **Thu hồi phiên tức thì (Session Revocation)**: Khi Admin đổi trạng thái tài khoản sang `INACTIVE` hoặc `LOCKED`, Backend tự động thu hồi (revoke) toàn bộ session trong Redis của user đó. Nếu user đó đang đăng nhập, ngay lập tức sẽ bị văng ra ngoài mà không cần đợi hết hạn token.
  - **Không tự khóa (`CANNOT_LOCK_SELF`)**: Đặt `LOCKED`/`INACTIVE` cho chính tài khoản đang đăng nhập → `409 CANNOT_LOCK_SELF`. Áp dụng cả `PATCH /users/:id/status` (`isActive: false`) và `DELETE /users/:id`.
  - **Bảo vệ Admin cuối cùng (`LAST_ADMIN_PROTECTED`)**: Backend luôn giữ ít nhất một ADMIN ACTIVE; thao tác làm mất ADMIN ACTIVE cuối cùng (ví dụ ADMIN tự đổi role của mình khi không còn ADMIN khác) → `409 LAST_ADMIN_PROTECTED`.
  - Thu hồi phiên chạy trong cùng transaction: Redis lỗi → `503` và trạng thái **không** bị đổi, FE có thể thử lại an toàn.

#### 5b. Xóa cứng tài khoản
* **Endpoint**: `DELETE /admin/accounts/:id` (chỉ ADMIN; MANAGER → `403`, dùng khóa ở mục 5)
* **Thành công**: 200 `ACCOUNT_DELETED`, `data: null`. Account và hồ sơ bị xóa vĩnh viễn, mọi phiên của user bị thu hồi.
* **Lỗi**: `409 CANNOT_DELETE_SELF` (tự xóa chính mình), `404 ACCOUNT_NOT_FOUND`, `409 ACCOUNT_IN_USE` (còn dữ liệu nghiệp vụ tham chiếu, ví dụ chuyên môn kỹ thuật viên → dùng khóa `PATCH /admin/accounts/:id/status` thay vì xóa).
* `last_login_at` (danh sách & chi tiết) là thời điểm đăng nhập thành công gần nhất (UTC), `null` nếu chưa từng đăng nhập.

#### 6. Lấy danh mục vai trò & ma trận quyền hạn (Roles & RBAC Settings)
> Vai trò và quyền hạn **cố định**, chỉ có API đọc. Không có API thêm/sửa/xóa vai trò hay gán quyền cho vai trò (FE hiển thị ma trận ở chế độ chỉ xem).

Frontend gọi 1 lần khi load trang Settings hoặc khi khởi tạo ứng dụng:

* **Endpoint lấy danh sách vai trò (Roles)**: `GET /roles` (danh sách rút gọn: `GET /settings/roles`)
  * Trả về danh sách vai trò hệ thống kèm ID, code, name và mảng `permissionIds`:
  ```json
  {
    "success": true,
    "code": "ROLES_LIST",
    "message": "Đã tải danh sách vai trò.",
    "data": [
      {
        "id": "1",
        "role_id": 1,
        "code": "CUSTOMER",
        "role_code": "CUSTOMER",
        "name": "Customer",
        "role_name": "Customer",
        "description": "Khách hàng sử dụng dịch vụ",
        "userCount": 0,
        "permissionIds": ["1", "2", "15", "16"],
        "isSystem": true
      },
      {
        "id": "2",
        "role_id": 2,
        "code": "TECHNICIAN",
        "role_code": "TECHNICIAN",
        "name": "Technician",
        "role_name": "Technician",
        "description": "Kỹ thuật viên",
        "userCount": 0,
        "permissionIds": ["1", "2", "10", "17", "18"],
        "isSystem": true
      },
      {
        "id": "3",
        "role_id": 3,
        "code": "OFFICE_STAFF",
        "role_code": "OFFICE_STAFF",
        "name": "Office Staff",
        "role_name": "Office Staff",
        "description": "Nhân viên văn phòng",
        "userCount": 0,
        "permissionIds": ["1", "2", "19", "20"],
        "isSystem": true
      },
      {
        "id": "4",
        "role_id": 4,
        "code": "MANAGER",
        "role_code": "MANAGER",
        "name": "Manager",
        "role_name": "Manager",
        "description": "Quản lý dịch vụ",
        "userCount": 0,
        "permissionIds": ["1", "2", "3", "11", "13", "14", "19", "20"],
        "isSystem": true
      },
      {
        "id": "5",
        "role_id": 5,
        "code": "ADMIN",
        "role_code": "ADMIN",
        "name": "Admin",
        "role_name": "Admin",
        "description": "Quản trị viên hệ thống",
        "userCount": 1,
        "permissionIds": ["1", "2", "3", "4", "5", "6", "7", "8", "9", "12"],
        "isSystem": true
      }
    ]
  }
  ```

* **Endpoint lấy danh mục quyền hạn (Permissions Catalog)**: `GET /roles/permissions` (hoặc `GET /permissions`)
  * Trả về danh sách toàn bộ các quyền hạn phân theo module nghiệp vụ (`user_management`, `role_permission`, `service_orders`, `technicians`, `system_settings`):
  ```json
  {
    "success": true,
    "code": "ROLE_PERMISSIONS_LIST",
    "message": "Đã tải danh sách quyền hạn vai trò.",
    "data": [
      {
        "id": "1",
        "permission_id": 1,
        "code": "profile.read.own",
        "permission_code": "profile.read.own",
        "name": "Read own profile",
        "description": "Read own profile",
        "module": "user_management"
      },
      {
        "id": "4",
        "permission_id": 4,
        "code": "user.create",
        "permission_code": "user.create",
        "name": "Create staff accounts",
        "description": "Create staff accounts",
        "module": "user_management"
      },
      {
        "id": "7",
        "permission_id": 7,
        "code": "role.read",
        "permission_code": "role.read",
        "name": "Read roles",
        "description": "Read roles",
        "module": "role_permission"
      }
    ]
  }
  ```

#### 7. Quản trị dịch vụ (Service Management)
Dùng chung đường dẫn `/services` cho khách và nội bộ:
- `GET /services`, `GET /services/:id`: **không cần token**. Gửi kèm `Authorization: Bearer <token>` của người có quyền `service.read` (chỉ xem, mặc định mọi nhân viên: **ADMIN**, **MANAGER**, **OFFICE_STAFF**, **TECHNICIAN**) hoặc `service.manage` thì nhận bản quản trị: có phân trang/lọc, **gồm cả dịch vụ đã ẩn** và dịch vụ thuộc danh mục đã tắt. Người khác (khách, CUSTOMER) nhận bản công khai như mục 1. Token hết hạn/sai ở 2 API này không lỗi 401 mà được xem như khách.
- Export Excel (`GET /services/export`) cần `service.read` hoặc `service.manage`. Mọi API ghi (`POST`, `PATCH`, `DELETE`, ảnh, import) cần `service.manage` (mặc định **ADMIN**, **MANAGER**); chỉ có `service.read` → ẩn nút tạo/sửa/bật tắt/import, vẫn hiện nút export. Mục menu `services` đã đổi sang `service.read`: không token → `401 UNAUTHENTICATED`; thiếu quyền → `403 FORBIDDEN`. Không có API xóa cứng dịch vụ; dùng bật/tắt.
> Đường dẫn cũ `/management/services` và `/admin/services` vẫn chạy tạm (deprecated, sẽ xóa), vẫn bắt buộc đăng nhập; GET cần `service.read` hoặc `service.manage`, ghi cần `service.manage`; FE chuyển sang `/services`.

**Item trong danh sách** `GET /services` bản quản trị (không có `description`, `created_at`):
```json
{
  "service_id": 12,
  "service_name": "Vệ sinh điều hòa treo tường",
  "base_price": "180000.00",
  "is_active": true,
  "category": { "category_id": 1, "category_name": "Điện lạnh", "is_active": true },
  "updated_at": "2026-11-03T01:02:03.123Z"
}
```

**Đối tượng dịch vụ đầy đủ** (chi tiết, tạo, sửa, đổi trạng thái) (ID là số tự tăng; ID vượt giới hạn số an toàn của JavaScript trả dạng chuỗi. Giá luôn là chuỗi thập phân, thời gian ISO 8601 UTC):
```json
{
  "service_id": 12,
  "category_id": 1,
  "service_name": "Vệ sinh điều hòa treo tường",
  "description": "Xịt rửa dàn nóng, dàn lạnh",
  "base_price": "180000.00",
  "is_active": true,
  "category": { "category_id": 1, "category_name": "Điện lạnh", "is_active": true },
  "created_at": "2026-11-03T01:02:03.123Z",
  "updated_at": "2026-11-03T01:02:03.123Z"
}
```

| Method | Endpoint | Body / Query | Thành công |
|---|---|---|---|
| GET | `/services` | Query: `page` (mặc định 1), `limit` (1–100, mặc định 20), `search` (tên/mô tả, không phân biệt hoa thường), `category_id`, `is_active` (`true`/`false`) | 200 `SERVICES_RETRIEVED`, `data: { items: [...], pagination: { page, limit, total, totalPages } }`, sắp xếp ID mới nhất trước |
| GET | `/services/:id` | – | 200 `SERVICE_DETAIL_RETRIEVED`, `data: { service }` (đối tượng đầy đủ + `images`, `booking_count`, `rating`) |
| POST | `/services` | JSON `{ "category_id": "1", "service_name": "...", "base_price": "180000", "description": "..." (tùy chọn), "is_active": true (tùy chọn, mặc định true) }`, **hoặc** multipart kèm ảnh (xem dưới) | 201 `SERVICE_CREATED`, `data: { service }` (đối tượng đầy đủ + `images`) |
| PATCH | `/services/:id` | Ít nhất một trong `category_id`, `service_name`, `description` (null để xóa), `base_price`, `is_active`; **hoặc** multipart kèm ảnh | 200 `SERVICE_UPDATED`, `data: { service }` (đối tượng đầy đủ + `images`) |
| PATCH | `/services/:id/status` | `{ "is_active": false }` | 200 `SERVICE_STATUS_UPDATED`, `data: { service }` |
| POST | `/services/:id/images` | `multipart/form-data`, 1–5 ảnh ở trường **`files`** (JPEG/PNG/WebP, mỗi ảnh ≤ `UPLOAD_MAX_BYTES`, mặc định 5 MB) | 201 `SERVICE_IMAGES_UPLOADED`, `data: { images: [ảnh vừa tải] }` |
| PATCH | `/services/:id/images/:imageId` | `{ "is_primary": true }` và/hoặc `{ "sort_order": 0 }` | 200 `SERVICE_IMAGE_UPDATED`, `data: { images: [cả gallery] }` |
| DELETE | `/services/:id/images/:imageId` | – | 200 `SERVICE_IMAGE_DELETED`, `data: { images: [cả gallery] }` |
| GET | `/services/export` | – | 200, file `services-YYYYMMDD.xlsx` (tải về, không phải JSON) |
| POST | `/services/import` | `multipart/form-data`, 1 file `.xlsx` ở trường **`file`** (≤ 10 MB, ≤ 500 dòng) | 200 `SERVICES_IMPORTED`, `data: { created, updated, images }` |

**Màn chi tiết dịch vụ** (`GET /services/:id`, cả bản công khai và quản trị) có thêm:
```json
{
  "images": [
    { "image_id": 5, "image_url": "/api/v1/media/services/12/1b9d6bcd-....webp", "is_primary": true, "sort_order": 0, "width": 1600, "height": 900 }
  ],
  "booking_count": 37,
  "rating": { "average": 4.6, "count": 21 }
}
```
- `image_url` là đường dẫn trên server API: FE ghép với domain API (vd `https://server.hrmss.cyou` + `image_url`). Ảnh xem không cần token.
- `booking_count`: số đơn có dịch vụ này, **không tính đơn đã hủy**. `rating`: điểm trung bình (1 chữ số thập phân, thang 1–5) và số đánh giá của các đơn đó; chưa có đánh giá thì `average = null`, `count = 0`. Đánh giá gắn với cả đơn nên đơn nhiều dịch vụ được tính cho từng dịch vụ.

**Tạo/sửa dịch vụ kèm ảnh trong một lần lưu** (`POST /services`, `PATCH /services/:id`):
- Gửi `multipart/form-data` gồm trường **`data`** = chuỗi JSON (đúng nội dung body JSON ở bảng trên) và 1–5 ảnh ở trường **`files`**. Không có ảnh thì gửi JSON như cũ.
  ```js
  const form = new FormData();
  form.append('data', JSON.stringify({ category_id: 1, service_name: 'Lắp điều hòa', base_price: 350000 }));
  for (const file of selectedFiles) form.append('files', file);
  await api.post('/services', form); // không tự đặt Content-Type, trình duyệt tự thêm boundary
  ```
- Tạo dịch vụ và lưu ảnh trong **cùng transaction**: lỗi (dữ liệu sai, trùng tên, danh mục tắt, ảnh hỏng, quá 10 ảnh...) thì không tạo dịch vụ và không lưu ảnh nào.
- Sửa: ảnh mới được **nối thêm** vào gallery (không thay ảnh cũ, không đổi ảnh đại diện). Chỉ gửi `files` mà không có `data` cũng được (chỉ thêm ảnh).
- Lỗi riêng: `400 INVALID_UPLOAD` khi `data` không phải chuỗi JSON object hoặc gửi trường lạ ngoài `data`/`files`; các lỗi ảnh giống mục dưới.

**Ảnh dịch vụ**:
- Server tự nén: xoay theo EXIF, thu nhỏ trong khung 1600×1600 (không phóng to), đổi sang WebP, bỏ metadata (vị trí GPS...). `width`/`height` là kích thước sau nén.
- Tối đa **10 ảnh** mỗi dịch vụ, tối đa 5 ảnh mỗi lần tải. Dịch vụ chưa có ảnh đại diện thì ảnh đầu tiên tải lên làm đại diện; xóa ảnh đại diện thì ảnh kế tiếp tự làm đại diện. Gallery sắp theo `sort_order` rồi `image_id`.
- Lỗi: `400 VALIDATION_ERROR` (không gửi file), `400 INVALID_UPLOAD` (quá 5 file/sai tên trường), `413 FILE_TOO_LARGE`, `415 UNSUPPORTED_FILE_TYPE` (không phải ảnh; kiểm tra theo nội dung file, không theo đuôi), `415 UNSUPPORTED_MEDIA_TYPE` (không phải multipart), `404 SERVICE_NOT_FOUND`, `404 IMAGE_NOT_FOUND`, `409 IMAGE_LIMIT`.

**Import/Export Excel**:
- File export có sheet `services`, dòng 1 là tên cột: `service_id, category_id, category_name, service_name, description, base_price, is_active, image, image_urls, new_images`. Gồm cả dịch vụ đã ẩn. Cột `image` có ảnh đại diện thu nhỏ, `image_urls` là link đầy đủ của mọi ảnh.
- Import: sửa trực tiếp file export rồi tải lên. Dòng **có** `service_id` → cập nhật dịch vụ đó (ô `description` trống = xóa mô tả); dòng **không có** → tạo mới. Bắt buộc có cột `category_id`, `service_name`, `base_price`. `is_active` nhận `true/false`, `1/0`, `có/không`.
- Muốn thêm ảnh: **dán ảnh vào ô cột `new_images`** ở dòng của dịch vụ (Excel: Insert → Pictures → Place in cell/over cells). Ảnh ở cột `image` (ảnh thu nhỏ khi export) bị bỏ qua, nên export rồi import lại không bị nhân đôi ảnh. Không tải ảnh từ link trong file.
- Tất cả hoặc không: một dòng lỗi thì không dòng nào được ghi. Lỗi dữ liệu → `400 VALIDATION_ERROR`, `errors[].field` dạng `"row 3.base_price"` (số dòng Excel). Lỗi nghiệp vụ (trùng tên, danh mục tắt...) giữ mã lỗi như API tạo/sửa, `message` bắt đầu bằng `"Dòng N: "`. File không phải `.xlsx` → `415 UNSUPPORTED_FILE_TYPE`.

* **Kiểu dữ liệu body**: `category_id` nhận chuỗi số hoặc số nguyên dương; `base_price` nhận số hoặc chuỗi, `>= 0`, tối đa 13 chữ số phần nguyên và 2 chữ số thập phân; `service_name` 1–200 ký tự (tự trim); trường lạ bị từ chối.
* **Mã lỗi**:
  - `400 VALIDATION_ERROR`: query/body/ID sai, giá âm (`errors[].field = "base_price"`, message *"Giá dịch vụ không được âm."*), PATCH body rỗng.
  - `404 SERVICE_NOT_FOUND`: không có dịch vụ. `404 CATEGORY_NOT_FOUND`: `category_id` không tồn tại.
  - `409 CATEGORY_INACTIVE`: danh mục đang tắt khi tạo dịch vụ, chuyển dịch vụ sang danh mục đó, hoặc bật lại dịch vụ thuộc danh mục đó.
  - `409 SERVICE_NAME_CONFLICT`: tên đã có trong cùng danh mục (so sánh không phân biệt hoa thường, bỏ khoảng trắng hai đầu). Cùng tên ở danh mục khác vẫn hợp lệ.
* **Lưu ý nghiệp vụ**:
  - Tắt danh mục sẽ ẩn mọi dịch vụ của nó khỏi `GET /services` và `GET /customer/services`, nhưng **không** đổi `is_active` của từng dịch vụ. Màn admin nên hiển thị cả `service.is_active` và `service.category.is_active`.
  - Dịch vụ thuộc danh mục đang tắt vẫn sửa được tên/mô tả/giá và vẫn tắt được; chỉ không bật lại được.
  - Đổi `base_price` chỉ ảnh hưởng yêu cầu/báo giá tạo sau đó; giá đã lưu trong yêu cầu và báo giá cũ giữ nguyên.

#### 8. Quản trị danh mục dịch vụ (Service Categories)
Đường dẫn `/service-categories`, cùng quy tắc với mục 7:
- `GET /service-categories`, `GET /service-categories/:id`: **không cần token**; chỉ thấy danh mục đang bật (lọc `is_active=false` bị bỏ qua, danh mục đã tắt trả `404 CATEGORY_NOT_FOUND`). Người có quyền `category.read` (chỉ xem, mặc định mọi nhân viên) hoặc `category.manage` gửi token thì thấy cả danh mục đã ẩn.
- `POST`/`PATCH` cần `category.manage` (mặc định **ADMIN**, **MANAGER**; chỉ có `category.read` → ẩn nút tạo/sửa/bật tắt; mục menu `service-categories` đã đổi sang `category.read`) (401 nếu chưa đăng nhập, 403 nếu thiếu quyền). Không có API xóa cứng; "xóa" = xóa mềm bằng `PATCH /:id/status` với `{ "is_active": false }`.
> Đường dẫn cũ `/management/service-categories` và `/admin/service-categories` vẫn chạy tạm (deprecated, sẽ xóa), vẫn bắt buộc đăng nhập; GET cần `category.read` hoặc `category.manage`, ghi cần `category.manage`; FE chuyển sang `/service-categories`.

| Method | Endpoint | Body / Query | Thành công |
|---|---|---|---|
| GET | `/service-categories` | `page` (mặc định 1), `limit` (1–100, mặc định 20), `search` (tên/mô tả), `is_active` (`true`/`false`; bỏ trống = cả hai) | 200 `CATEGORIES_RETRIEVED`, `data: { items, pagination }`. Item: `{ category_id, category_name, type_icon, icon, color_icon, is_active, updated_at }` |
| GET | `/service-categories/:id` | – | 200 `CATEGORY_DETAIL_RETRIEVED`, `data: { category }`; `category` có thêm `services: [{ service_id, service_name, base_price (chuỗi), is_active }]` (sắp theo `service_id`). Khách/người không có `category.read`/`category.manage` chỉ thấy dịch vụ đang bật; người có quyền thấy cả dịch vụ đã tắt. Tạo/sửa/bật tắt **không** trả `services` |
| POST | `/service-categories` | `{ "category_name": "Điều hòa", "description": "..." (tùy chọn), "type_icon": "may-lanh" (tùy chọn), "icon": "air-vent" (tùy chọn), "color_icon": "#1e88e5" (tùy chọn), "is_active": true (tùy chọn) }` | 201 `CATEGORY_CREATED`, `data: { category }` |
| PATCH | `/service-categories/:id` | Ít nhất một trong `category_name`, `description` (null để xóa), `type_icon`, `icon`, `color_icon` (null hoặc `""` để xóa), `is_active` | 200 `CATEGORY_UPDATED`, `data: { category }` |
| PATCH | `/service-categories/:id/status` | `{ "is_active": false }` | 200 `CATEGORY_STATUS_UPDATED`, `data: { category }` |

`category` đầy đủ: `{ category_id, category_name, description, type_icon, icon, color_icon, is_active, created_at, updated_at }`.
`icon` là **tên icon Lucide dạng kebab-case** (đúng tên trên lucide.dev, vd `air-vent`, `washing-machine`); BE kiểm tra tên có trong thư viện `lucide`, tên PascalCase (`AirVent`) hoặc không tồn tại → `400 VALIDATION_ERROR`. FE React: `import { DynamicIcon } from "lucide-react/dynamic"; <DynamicIcon name={icon} color={color_icon} />`. `color_icon` là màu hex `#rrggbb` (BE lưu chữ thường). `null` hoặc `""` = chưa có, FE dùng icon/màu mặc định.
`type_icon` là mã icon riêng của app mobile (không phải URL/ảnh): tối đa 50 ký tự, chỉ gồm chữ, số, `-`, `_`, bắt đầu bằng chữ hoặc số (vd `may-lanh`); BE tự trim.
Lỗi: `400 VALIDATION_ERROR`, `404 CATEGORY_NOT_FOUND`, `409 CATEGORY_NAME_CONFLICT` (trùng tên, không phân biệt hoa thường/khoảng trắng hai đầu).
Tắt danh mục ẩn dịch vụ của nó khỏi API công khai, không đổi `is_active` của từng dịch vụ và giữ nguyên chuyên môn thợ đã gán.

#### 9. Chuyên môn thợ (Technician Specialties)
Chỉ **ADMIN**. Thợ là tài khoản role `TECHNICIAN`; chuyên môn là các danh mục dịch vụ thợ sửa được.

| Method | Endpoint | Body | Thành công |
|---|---|---|---|
| GET | `/admin/technicians/:user_id/specialties` | – | 200 `SPECIALTIES_RETRIEVED` |
| PUT | `/admin/technicians/:user_id/specialties` | `{ "category_ids": ["1", "2"] }` — thay thế **toàn bộ** danh sách; `[]` = bỏ hết | 200 `SPECIALTIES_UPDATED` |

**Gán ngay trong form tạo / sửa thợ** (`POST /users`, `PATCH /users/:id`, JSON hoặc trường `data` của multipart): thêm `"categoryIds": ["1", "2"]` (1 hoặc nhiều loại dịch vụ). BE ghi `technician_specialty` trong **cùng transaction** với tạo/sửa tài khoản; lỗi chuyên môn thì không tạo/sửa gì.
- Tạo: không gửi hoặc `[]` = chưa gán chuyên môn (thợ nhận mọi đơn). Sửa: gửi = thay **toàn bộ**, `[]` = bỏ hết, không gửi = giữ nguyên.
- Chỉ cho tài khoản `TECHNICIAN` (role khác → `400 NOT_TECHNICIAN`) và cần quyền `specialty.manage` (mặc định ADMIN; MANAGER gửi `categoryIds` → `403`, FE ẩn ô chọn chuyên môn khi thiếu quyền).
- Loại dịch vụ không tồn tại → `404 CATEGORY_NOT_FOUND`; đang tắt → `400 CATEGORY_INACTIVE`.
- Response giữ nguyên như cũ (không kèm chuyên môn); form sửa lấy danh sách đang gán bằng `GET /admin/technicians/:user_id/specialties`.

Response:
```json
{
  "technician_id": 11,
  "specialties": [
    { "technician_id": 11, "category_id": 1, "category_name": "Điều hòa", "category_is_active": true,
      "maintained_by": 1, "created_at": "2026-11-06T02:00:00.000Z", "updated_at": "2026-11-06T02:00:00.000Z" }
  ]
}
```
* `maintained_by` là ADMIN đang đăng nhập khi gán; FE **không** gửi trường này (gửi sẽ bị 400). Chuyên môn giữ nguyên trong lần PUT sau thì giữ `maintained_by`/`created_at` cũ.
* Lỗi: `400 VALIDATION_ERROR`, `404 ACCOUNT_NOT_FOUND`, `400 NOT_TECHNICIAN` (tài khoản không phải thợ), `400 TECHNICIAN_INACTIVE` (PUT cho thợ không ACTIVE), `404 CATEGORY_NOT_FOUND`, `400 CATEGORY_INACTIVE` (gán **mới** danh mục đang tắt).
* Danh mục bị tắt sau khi gán: liên kết cũ vẫn giữ (`category_is_active: false`) và vẫn giữ được nếu còn trong `category_ids`.
* PUT chạy trong một transaction: lỗi giữa chừng thì rollback, danh sách cũ còn nguyên.
* Thợ còn chuyên môn thì không xóa cứng được (`409 ACCOUNT_IN_USE`); gỡ hết chuyên môn hoặc khóa tài khoản.

**Thợ phù hợp với dịch vụ** — `GET /services/:id/technicians` (**ADMIN, MANAGER, OFFICE_STAFF**; 401 chưa đăng nhập, 403 role khác) → 200 `SERVICE_TECHNICIANS_RETRIEVED`:
```json
{
  "service_id": 5, "category_id": 1, "category_name": "Máy lạnh",
  "technicians": [
    { "user_id": 11, "username": "tech01", "full_name": "Nguyễn Văn A", "phone": "0901...", "work_area": "Quận 1", "avatar_url": null }
  ]
}
```
* BE lấy `category_id` của dịch vụ rồi tìm thợ được gán danh mục đó trong `technician_specialty`; chỉ trả tài khoản role `TECHNICIAN`, `account_status = ACTIVE`, hồ sơ nhân sự `employment_status = active`. Không suy ra chuyên môn từ tên dịch vụ.
* Danh mục chưa có thợ → `technicians: []`. ID sai → `400 VALIDATION_ERROR`; dịch vụ không tồn tại, đang tắt hoặc thuộc danh mục đang tắt → `404 SERVICE_NOT_FOUND`.

#### Phân công thợ cho đơn (OFFICE_STAFF / MANAGER / ADMIN — quyền `request.manage`)

Khách đặt đơn → hệ thống **tự gán thợ** phù hợp. Không gán được thì đơn chờ ở `RECEIVED` (mở cho thợ tự nhận) — màn hàng chờ văn phòng nên có nút **"Gán thợ"**.
Đơn đã có thợ nhưng thợ **chưa xuất phát** cũng gán lại được (**"Đổi thợ"**).

1. Danh sách thợ phù hợp: `GET /office/requests/:id/candidates` → 200 `CANDIDATES_RETRIEVED`
```json
{
  "request_id": 12, "request_status": "RECEIVED",
  "candidates": [
    { "technician_id": 54, "full_name": "Nguyễn Văn A", "employee_code": "TH01", "eligible": true, "reasons": [],
      "preferred": false, "active_jobs": 1, "distance_m": 1250, "rating_average": 4.8, "score": 0.812 },
    { "technician_id": 55, "full_name": "Trần Văn B", "employee_code": "TH02", "eligible": false, "reasons": ["TIME_CONFLICT"],
      "preferred": false, "active_jobs": 2, "distance_m": null, "rating_average": null, "score": 0.442 }
  ]
}
```
* Đã xếp sẵn: thợ đủ điều kiện trước, thợ khách chỉ định (`preferred`), điểm cao. Hiện thợ `eligible: false` mờ đi kèm lý do.
* `reasons` → nhãn hiển thị: `NOT_ACCEPTING_JOBS` "Đang tắt nhận việc", `SPECIALTY_MISMATCH` "Không đúng chuyên môn", `MAX_ACTIVE_JOBS` "Đang giữ đủ 3 việc", `TIME_CONFLICT` "Trùng giờ hẹn", `DECLINED` "Đã từ chối đơn" (văn phòng vẫn gán được).
* `distance_m: null` = thợ không chia sẻ vị trí hoặc đơn chưa có tọa độ; `rating_average: null` = chưa có đánh giá.

2. Gán / đổi thợ: `POST /office/requests/:id/assign` body `{ "technician_id": 54 }` → 200 `TECHNICIAN_ASSIGNED`
```json
{ "request_id": 12, "request_status": "ASSIGNED", "assignment_id": 31, "technician_id": 54, "assignment_source": "MANAGER", "reassigned": false }
```
* `reassigned: true` = đã đổi từ thợ cũ (thợ cũ nhận thông báo). Thợ mới và khách nhận thông báo.
* Lỗi: `404 REQUEST_NOT_FOUND` / `TECHNICIAN_NOT_FOUND`; `409 TECHNICIAN_NOT_ELIGIBLE` (`errors[].message` là mã lý do như trên); `409 ALREADY_ASSIGNED` (đúng thợ đang giữ đơn); `409 CANNOT_REASSIGN` (thợ đã xuất phát / đang làm); `409 INVALID_REQUEST_STATE` (đơn không ở `RECEIVED` / `ASSIGNED`); `409 REQUEST_NOT_AVAILABLE` (thợ khác vừa nhận); `403` thiếu quyền.

#### Quản lý đơn của văn phòng (quyền `request.manage`, 12/11/2026)

1. **Danh sách mọi đơn**: `GET /office/requests/all?status=&search=&request_type=&source=&page=&limit=` → 200 `OFFICE_REQUESTS_RETRIEVED`, `data { items[], pagination { page, limit, total, totalPages } }`.
   * `status`: `ALL` (mặc định) hoặc nhóm cho tab: `WAITING_TECHNICIAN` (chờ thợ), `IN_SERVICE` (đang phục vụ), `AWAITING_PAYMENT` (sửa xong, chờ khách trả tiền), `AWAITING_ACCEPTANCE` (đã trả, chờ nghiệm thu), `WARRANTY_REVIEW`, `COMPLETED`, `CANCELLED`; hoặc một mã trạng thái cụ thể.
   * `search`: mã đơn, tên hoặc SĐT người liên hệ. `source`: `APP` | `HOTLINE` | `REWORK`. `request_type`: `STANDARD` | `WARRANTY`.
   * Item: `request_id, request_code, request_type, request_source, request_status, status_label, original_request_id, customer { customer_id, customer_name, has_account }, contact_name, contact_phone, address_text, preferred_time, preferred_time_end, estimated_total, created_at, updated_at` (mới nhất trước).
2. **Chi tiết đơn**: `GET /office/requests/:id` → `data { request }` cùng dạng `GET /customer/requests/:id` (SĐT không che, có `timeline`, `visits`, `quotations`, `procedure`).
3. **Đặt hộ khách gọi hotline**: `POST /office/requests` → 201 `REQUEST_CREATED`. Body như `POST /customer/requests` (`service_address_id` hoặc `new_address`, `preferred_time`, `items`, ...) thêm **một trong hai**:
   * `customer_id`: khách đã có;
   * `customer: { name, phone, email? }`: BE tìm theo SĐT (nhận `0…` và `+84…`), chưa có thì tạo hồ sơ khách không tài khoản.
   Response như đặt đơn (`request`, `dispatch`, `pricing_pending`) + `customer { customer_id, customer_name, has_account, created }`. Hệ thống tự gán thợ như đơn app. Lỗi: `404 CUSTOMER_NOT_FOUND`, `400` thiếu khách / trường lạ, `409 DUPLICATE_REQUEST`.
4. **Hủy đơn**: `POST /office/requests/:id/cancel` body `{ "reason": "Khách gọi hotline báo bận" }` (≥ 5 ký tự) → 200 `REQUEST_CANCELLED` `{ request_id, request_status: "CANCELLED_BY_STAFF", voucher_returned }`. Chỉ hủy được đơn chưa bắt đầu sửa (`RECEIVED`, `ASSIGNED`, `IN_PROGRESS`, `DIAGNOSED_PENDING_QUOTATION`, `WARRANTY_PENDING`, `OUT_OF_WARRANTY`); còn lại `409 CANNOT_CANCEL` → ẩn nút hủy.
5. **Đơn khắc phục (khách phản hồi lỗi trong 3 ngày)**: sau khi gọi xác nhận với khách, `POST /office/requests/:id/rework` body `{ "preferred_time": "...", "preferred_time_end": null, "note": "Tivi lại mất hình" }` trên **đơn gốc đã hoàn thành** → 201 `REWORK_CREATED`:
   ```json
   { "request": { "request_code": "KP-...", "request_type": "WARRANTY", "request_source": "REWORK", "request_status": "ASSIGNED" },
     "original_technician": { "technician_id": 54, "assigned": true, "reasons": [] } }
   ```
   * `assigned: true`: đã cử lại đúng thợ làm đơn gốc.
   * `assigned: false`: thợ cũ bận, `reasons` như mục phân công (`TIME_CONFLICT`, `MAX_ACTIVE_JOBS`, `NOT_ACCEPTING_JOBS`, `NOT_AVAILABLE`); đơn ở `RECEIVED`, FE mở luôn màn chọn thợ (`GET /office/requests/:id/candidates` + `POST /office/requests/:id/assign` với `id` = đơn KP).
   * Lỗi `409`: `NOT_COMPLETED`, `NOT_REWORKABLE` (đơn bảo hành), `REWORK_WINDOW_EXPIRED` (quá 3 ngày → hướng khách dùng bảo hành), `WARRANTY_ALREADY_OPEN`.
6. **Nghiệm thu cần khách trả đủ tiền**: luồng mới là thợ sửa xong → `PENDING_PAYMENT` → khách kiểm tra máy và trả tiền → `READY_FOR_ACCEPTANCE` → văn phòng `POST /office/requests/:id/acceptance` → `COMPLETED`. Chưa trả đủ → `409 PAYMENT_REQUIRED` (`errors[0].message` = số tiền còn thiếu). Hàng chờ `GET /office/requests` mặc định gồm `READY_FOR_ACCEPTANCE`, `PENDING_REVIEW` (đơn cũ), `WARRANTY_PENDING`; xem đơn chờ khách trả tiền: `?status=PENDING_PAYMENT` hoặc `PARTIALLY_PAID_RECEIVABLE`. Khách trả tiền mặt tại quầy: `POST /office/requests/:id/payments/confirm` như cũ (đơn tự sang chờ nghiệm thu).
7. **Linh kiện thợ mua ngoài** (chi tiết đơn `GET /office/requests/:id`): trong `request.quotations[].items[]` dòng có `is_external_purchase: true` là linh kiện thợ mua ngoài (khách đã duyệt trong báo giá phát sinh); `receipt_attachment_id` là ảnh biên lai → xem bằng `GET /uploads/:id` (văn phòng có `request.manage` xem được, trả `image_url` có chữ ký). Hóa đơn cộng tiền phát sinh vào tiền dịch vụ.
8. **Thông báo cho văn phòng** (mọi tài khoản có `request.manage`, qua `GET /notifications` + socket): `REQUEST_UNASSIGNED` (đơn chờ thợ ≥ 30 phút hoặc còn ≤ 2 giờ tới giờ hẹn → gán tay), `TECHNICIAN_LATE` (tới giờ hẹn thợ chưa xuất phát → gọi thợ / đổi thợ), `REQUEST_AUTO_CANCELLED` (hệ thống tự hủy đơn quá giờ chưa có thợ, hoặc báo giá quá 24 giờ).

---

## 5. GỢI Ý CẤU TRÚC CLIENT HTTP & CẤU HÌNH ADMIN (AXIOS/FETCH TEMPLATE)

### Cấu hình biến môi trường Frontend (`.env`):
```env
# URL kết nối Backend API
VITE_API_BASE_URL=https://server.hrmss.cyou/api/v1
```

### Axios Client Template chuẩn cho dự án (Hỗ trợ Admin, Customer & KTV):
```typescript
import axios from 'axios';

export const apiClient = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL || 'https://server.hrmss.cyou/api/v1',
  withCredentials: true, // BẮT BUỘC để gửi & nhận cookie HttpOnly hrmss_refresh
  headers: {
    'Content-Type': 'application/json',
  },
});

// Gắn accessToken vào Header của từng request
apiClient.interceptors.request.use((config) => {
  const token = localStorage.getItem('access_token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// Tự động refresh token qua Cookie khi nhận mã 401
apiClient.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;
    // Bỏ qua nếu lỗi xảy ra chính tại tuyến login hoặc refresh
    if (
      error.response?.status === 401 &&
      !originalRequest._retry &&
      !originalRequest.url?.includes('/auth/login') &&
      !originalRequest.url?.includes('/auth/refresh')
    ) {
      originalRequest._retry = true;
      try {
        const { data } = await apiClient.post('/auth/refresh');
        const newToken = data.data.access_token;
        localStorage.setItem('access_token', newToken);
        originalRequest.headers.Authorization = `Bearer ${newToken}`;
        return apiClient(originalRequest);
      } catch (err) {
        localStorage.removeItem('access_token');
        // Nếu đang ở trang Admin thì chuyển về /admin/login, ngược lại về /login
        const isAdminRoute = window.location.pathname.startsWith('/admin');
        window.location.href = isAdminRoute ? '/admin/login' : '/login';
      }
    }
    return Promise.reject(error);
  }
);
```

### Tài khoản Admin mẫu để thử nghiệm trên VPS/Staging:
* **Tài khoản**: Đã được khởi tạo bằng script `bootstrap-admin.js` trong database.
* **Username**: `admin`
* **Mật khẩu mẫu**: `Admin@123456` (hoặc mật khẩu do quản trị viên thiết lập khi bootstrap)
* **Quyền hạn**: Đầy đủ quyền quản trị cao nhất (`user.create`, `user.read`, `user.update`, `system.config`).

---

Hãy giúp tôi thiết kế giao diện Admin Portal sạch đẹp, chuyên nghiệp, tối ưu UI/UX (bảng dữ liệu có phân trang, thanh tìm kiếm debounce, bộ lọc theo Role/Status, modal thêm tài khoản có validate đầy đủ, nút khóa/mở khóa tài khoản có xác nhận confirmation dialog) và tích hợp các endpoint Admin trên nhé!
