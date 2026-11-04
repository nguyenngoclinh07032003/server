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
  - Khi login thành công, Backend trả về `access_token` (32-byte hex ngẫu nhiên, sống 15 phút, `expires_in: 900`).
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
   - Chi tiết: `GET /services/:id` hoặc `GET /customer/services/:id` (Không cần token) → 200 `SERVICE_DETAIL_RETRIEVED`, `data: { service }` (cùng dạng một item của danh sách). ID sai → 400 `VALIDATION_ERROR`; dịch vụ không tồn tại, đang tắt hoặc thuộc danh mục đang tắt → 404 `SERVICE_NOT_FOUND`.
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
         "access_token": "9a7f3e...",
         "expires_in": 900,
         "user_id": 1,
         "role": "ADMIN",
         "permissions": ["user.create", "user.read"],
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
   - *Điều hướng giao diện*:
     - `role === "ADMIN"` (hoặc `account.role.role_code === "ADMIN"`): Điều hướng vào **Admin Portal** (`/admin/dashboard` hoặc `/admin/accounts`).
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
        "created_at": "2026-11-01T08:00:00.000Z"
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
* **Quyền yêu cầu**: Tài khoản Admin phải có quyền `user.create` (mặc định Admin luôn có).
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
  - Endpoint này **chỉ dành cho nhân sự nội bộ**, không chấp nhận `CUSTOMER` (khách hàng tự đăng ký qua `/auth/signup`).
  - Mật khẩu: Tối thiểu 8 ký tự, bao gồm ít nhất 1 chữ hoa, 1 chữ thường, 1 số và 1 ký tự đặc biệt.
  - `confirm_password` bắt buộc phải trùng khớp với `password`.
  - Nếu `username` hoặc `email` đã tồn tại, backend trả lỗi `409 ACCOUNT_ALREADY_EXISTS`.

#### 5. Khóa / Mở khóa / Đổi trạng thái tài khoản (Màn hình #16 - UC 15)
* **Endpoint**: `PATCH /admin/accounts/:id/status`
* **Body Request**:
  ```json
  {
    "status": "LOCKED" // "ACTIVE" | "INACTIVE" | "LOCKED"
  }
  ```
* **Lưu ý logic & an ninh đặc thù của Backend**:
  - **Thu hồi phiên tức thì (Session Revocation)**: Khi Admin đổi trạng thái tài khoản sang `INACTIVE` hoặc `LOCKED`, Backend tự động thu hồi (revoke) toàn bộ session trong Redis của user đó. Nếu user đó đang đăng nhập, ngay lập tức sẽ bị văng ra ngoài mà không cần đợi hết hạn token.
  - **Bảo vệ Admin cuối cùng (`LAST_ADMIN_PROTECTED`)**: Backend ngăn chặn hành vi vô hiệu hóa hoặc khóa tài khoản Admin hoạt động duy nhất còn lại trong hệ thống. Nếu Admin cố tình khóa chính mình hoặc Admin cuối cùng, API trả về lỗi `409 LAST_ADMIN_PROTECTED` với thông báo: *"Không thể khóa hoặc vô hiệu hóa ADMIN hoạt động cuối cùng."*

#### 6. Lấy danh mục vai trò & ma trận quyền hạn (Roles & RBAC Settings)
Frontend gọi 1 lần khi load trang Settings hoặc khi khởi tạo ứng dụng:

* **Endpoint lấy danh sách vai trò (Roles)**: `GET /roles` (hoặc `GET /admin/accounts/roles`)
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
Mọi endpoint dưới `/admin/services` cần `Authorization: Bearer <token>` của **ADMIN**. Không token → `401 UNAUTHENTICATED`; role khác → `403 FORBIDDEN`. Không có API xóa cứng; dùng bật/tắt.

**Đối tượng dịch vụ trả về** (ID là số tự tăng; ID vượt giới hạn số an toàn của JavaScript trả dạng chuỗi. Giá luôn là chuỗi thập phân, thời gian ISO 8601 UTC):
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
| GET | `/admin/services` | Query: `page` (mặc định 1), `limit` (1–100, mặc định 20), `search` (tên/mô tả, không phân biệt hoa thường), `category_id`, `is_active` (`true`/`false`) | 200 `SERVICES_RETRIEVED`, `data: { items: [...], pagination: { page, limit, total, totalPages } }`, sắp xếp ID mới nhất trước |
| GET | `/admin/services/:id` | – | 200 `SERVICE_DETAIL_RETRIEVED`, `data: { service }` |
| POST | `/admin/services` | `{ "category_id": "1", "service_name": "...", "base_price": "180000", "description": "..." (tùy chọn), "is_active": true (tùy chọn, mặc định true) }` | 201 `SERVICE_CREATED`, `data: { service }` |
| PATCH | `/admin/services/:id` | Ít nhất một trong `category_id`, `service_name`, `description` (null để xóa), `base_price`, `is_active` | 200 `SERVICE_UPDATED`, `data: { service }` |
| PATCH | `/admin/services/:id/status` | `{ "is_active": false }` | 200 `SERVICE_STATUS_UPDATED`, `data: { service }` |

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
