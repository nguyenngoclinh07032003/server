# TÀI LIỆU TOÀN DIỆN VỀ BACKEND HRMSS (DÀNH CHO BEGINNER)

> **Dự án**: HRMSS (Home Repair Management Support System)  
> **Mục tiêu**: Giải thích chi tiết, tỉ mỉ từ cơ bản đến nâng cao toàn bộ kiến trúc mã nguồn Backend, các thư viện sử dụng, cơ chế bảo mật xác thực, cơ sở dữ liệu và quy trình triển khai máy chủ VPS với Docker & Caddy.

---

## MỤC LỤC

1. [Tổng quan Kiến trúc Hệ thống (System Architecture)](#1-tổng-quan-kiến-trúc-hệ-thống)
2. [Chi tiết các Thư viện (Dependencies) trong package.json](#2-chi-tiết-các-thư-viện-dependencies)
3. [Giải thích chi tiết Toàn bộ Từng File trong Backend](#3-giải-thích-chi-tiết-từng-file)
   - [3.1. Điểm khởi động (Entrypoint)](#31-điểm-khởi-động-entrypoint)
   - [3.2. Cấu hình hệ thống (Config)](#32-cấu-hình-hệ-thống-config)
   - [3.3. Tầng Điều phối (Controllers)](#33-tầng-điều-phối-controllers)
   - [3.4. Tầng Dịch vụ Nghiệp vụ (Services)](#34-tầng-dịch-vụ-nghiệp-vụ-services)
   - [3.5. Tầng Truy xuất Dữ liệu (Repositories)](#35-tầng-truy-xuất-dữ-liệu-repositories)
   - [3.6. Tầng Chuyển đổi Dữ liệu (Mappers)](#36-tầng-chuyển-đổi-dữ-liệu-mappers)
   - [3.7. Tầng Trạm gác (Middlewares)](#37-tầng-trạm-gác-middlewares)
   - [3.8. Tầng Mô hình (Models - Sequelize ORM)](#38-tầng-mô-hình-models)
   - [3.9. Tuyến đường API (Routes)](#39-tuyến-đường-api-routes)
   - [3.10. Kiểm tra Dữ liệu (Validators - Zod)](#310-kiểm-tra-dữ-liệu-validators)
   - [3.11. Tiện ích dùng chung (Utils)](#311-tiện-ích-dùng-chung-utils)
   - [3.12. Kịch bản chạy (Scripts)](#312-kịch-bản-chạy-scripts)
4. [Cơ chế Xác thực & Quản lý Phiên (Authentication & Session Flow)](#4-cơ-chế-xác-thực--quản-lý-phiên)
5. [Toàn tập về Hạ tầng VPS, Docker & Caddy Reverse Proxy](#5-toàn-tập-về-hạ-tầng-vps-docker--caddy)

---

## 1. TỔNG QUAN KIẾN TRÚC HỆ THỐNG

Backend HRMSS được xây dựng theo **Mô hình Phân tầng (Layered Architecture)** chuẩn doanh nghiệp. Thay vì viết toàn bộ code vào trong file route hoặc controller như các bài tập đơn giản, dự án chia thành các tầng độc lập với trách nhiệm riêng biệt:

```mermaid
flowchart TD
    Client["Client (Web Browser / Mobile App)"] -->|"HTTP Request"| Gateway["Caddy Reverse Proxy (HTTPS / SSL)"]
    Gateway -->|"Reverse Proxy :5000"| ExpressApp["Express Application (app.js)"]

    subgraph Middlewares["Middlewares (Trạm kiểm soát)"]
        Cors["CORS"] --> RequestContext["Request Context & Logging"]
        RequestContext --> AuthOrigin["Check Auth Origin"]
        AuthOrigin --> Authenticate["Authenticate (Bearer Token)"]
        Authenticate --> Authorize["Authorize (Role / RBAC)"]
    end

    ExpressApp --> Middlewares
    Middlewares --> Routes["Routes (Định tuyến API)"]

    Routes --> Controllers["Controllers (Điều phối HTTP)"]
    Controllers --> Services["Services (Logic Nghiệp vụ)"]

    subgraph Persistence["Tầng Dữ liệu (Persistence Layer)"]
        Services --> Repositories["Repositories (Truy vấn)"]
        Repositories -->|"SQL Queries / ORM"| Postgres[("PostgreSQL 16")]
        Repositories -->|"Lua Script / In-Memory"| Redis[("Redis 7 (Sessions)")]
    end

    Services --> Mappers["Mappers (Lọc & Chuẩn hóa DTO)"]
    Controllers -->|"Response JSON"| Client
```

### Tại sao lại chia thành 4 tầng riêng biệt?

1. **Single Responsibility (Đơn nhiệm)**: Mỗi tầng chỉ làm đúng 1 việc:
   - **Route**: Chỉ định nghĩa đường dẫn URL (`/api/v1/auth/login`).
   - **Controller**: Đọc `req.body`, `req.params`, gọi Service và trả về JSON qua `res`.
   - **Service**: Xử lý logic nghiệp vụ (kiểm tra tài khoản có bị khóa không, mật khẩu đúng không, sinh token,...).
   - **Repository**: Chỉ phụ trách viết câu lệnh SQL hoặc thao tác Redis.
2. **Dễ viết Unit Test**: Bạn có thể kiểm thử logic nghiệp vụ trong Service bằng cách giả lập (mock) Repository mà không cần bật cơ sở dữ liệu thật.
3. **Bảo mật cao**: Dữ liệu mật khẩu hoặc thông tin nhạy cảm của Database không bao giờ bị lộ ra ngoài nhờ tầng **Mapper**.

---

## 2. CHI TIẾT CÁC THƯ VIỆN (DEPENDENCIES)

Trong file `package.json`, các thư viện được chọn lọc kỹ càng phục vụ các mục đích cụ thể:

| Tên Package     | Phiên bản | Mục đích sử dụng                                   | Tại sao lại chọn thư viện này?                                                                                                            |
| :-------------- | :-------- | :------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------- |
| **`express`**   | `^4.21.2` | Web Framework chính của Node.js                    | Cực kỳ nhẹ, tốc độ cao, hỗ trợ hệ thống middleware mạnh mẽ, phổ biến nhất thế giới.                                                       |
| **`sequelize`** | `^6.37.8` | Object-Relational Mapping (ORM)                    | Giúp định nghĩa bảng CSDL bằng Javascript Class/Model, tự động ánh xạ quan hệ (1-1, 1-n, n-n), hỗ trợ Transaction an toàn.                |
| **`pg`**        | `^8.16.0` | Driver PostgreSQL cho Node.js                      | Cung cấp Connection Pool kết nối trực tiếp đến PostgreSQL, hỗ trợ cả câu truy vấn thô (raw SQL) khi cần tối ưu hiệu năng.                 |
| **`redis`**     | `^4.7.0`  | Client kết nối cơ sở dữ liệu In-memory Redis       | Dùng để lưu trữ Session Token và Blacklist với tốc độ mili-giây, hỗ trợ chạy các đoạn mã **Lua Script** trực tiếp trong RAM.              |
| **`zod`**       | `^3.24.2` | Thư viện xác thực Schema dữ liệu (Data Validation) | Khác với `joi`, Zod an toàn kiểu dữ liệu (Type-Safe), định nghĩa schema trực quan, tốc độ xử lý nhanh và thông báo lỗi rõ ràng.           |
| **`cors`**      | `^2.8.5`  | Middleware quản lý chính sách Cross-Origin         | Ngăn chặn các website độc hại bên ngoài gọi trộm API của server, chỉ mở quyền cho các origin tin cậy (như `hrmss.cyou` hoặc `localhost`). |
| **`dotenv`**    | `^16.4.7` | Nạp biến môi trường                                | Đọc các cấu hình bí mật từ file `.env` vào biến `process.env` mà không phải hardcode mật khẩu vào mã nguồn.                               |

### Các thư viện có sẵn (Node.js Built-in Modules):

- **`node:crypto`**: Cung cấp hàm băm `createHash('sha256')`, hàm sinh chuỗi ngẫu nhiên an toàn `randomBytes(32)` và thuật toán mã hóa mật khẩu `scrypt`. _(HRMSS chọn `scrypt` vì có khả năng kháng tấn công phần cứng GPU/ASIC vượt trội hơn bcrypt)._
- **`node:async_hooks` (`AsyncLocalStorage`)**: Lưu trữ ngữ cảnh request (`logContext`) xuyên suốt các hàm bất đồng bộ mà không cần phải truyền biến `requestId` thủ công qua từng hàm.
- **`node:test` & `node:assert`**: Bộ công cụ viết và chạy kiểm thử tự động (Unit Test / Integration Test) tích hợp sẵn trong Node 20+, không cần cài thêm Jest hay Mocha nặng nề.

---

## 3. GIẢI THÍCH CHI TIẾT TỪNG FILE

> **Lưu ý cấu trúc thư mục mới:** mã nguồn đã chuyển từ chia theo tầng sang chia theo module tính năng. Nội dung từng file bên dưới vẫn đúng, chỉ đường dẫn thay đổi:
> - `src/routes/index.js` → `src/routes.js`
> - `src/middlewares/`, `src/utils/`, `src/constants/` → `src/shared/...` (riêng `refresh-cookie.js` → `src/modules/auth/`)
> - `src/models/`, `orm-context.js`, `transaction.js`, `read.repository.js` → `src/db/`
> - route/controller/service/repository/validator/mapper của từng nghiệp vụ → `src/modules/<auth|admin-accounts|users|roles|customers|service-requests|technicians>/`

### 3.1. Điểm khởi động (Entrypoint)

- **`src/server.js`**:
  - **Mục đích**: Là file đầu tiên được chạy khi gõ lệnh `npm start`.
  - **Phương thức & Cơ chế**:
    1. Gọi `checkConnections()` để kiểm tra xem PostgreSQL và Redis có kết nối được không trước khi mở server. Nếu DB chết, server dừng ngay lập tức (Fail-Fast).
    2. Gọi `app.listen(PORT)` để lắng nghe các request HTTP.
    3. Thiết lập **Graceful Shutdown** (`SIGTERM`, `SIGINT`): Khi tắt server (ví dụ khi restart Docker), server sẽ đóng các kết nối DB và Redis sạch sẽ trước khi thoát, không làm ngắt ngang request của user.
- **`src/app.js`**:
  - **Mục đích**: Cấu hình và lắp ráp ứng dụng Express.
  - **Phương thức**:
    - `app.disable('x-powered-by')`: Ẩn header lộ thông tin server chạy Express để tránh hacker thăm dò.
    - Gắn `cors` linh hoạt: Cho phép `localhost` phục vụ dev, domain `*.hrmss.cyou`, và các request nội bộ.
    - `express.json({ limit: '32kb' })`: Giới hạn kích thước payload JSON tối đa 32KB để chống tấn công làm tràn bộ nhớ (DoS).
    - Gắn router chính `/api/v1` và hai middleware cuối cùng: `notFound` (bắt 404) và `errorHandler` (bắt lỗi hệ thống).

---

### 3.2. Cấu hình hệ thống (`src/config/`)

- **`connections.js`**: Khởi tạo Connection Pool cho PostgreSQL (`new pg.Pool`) với tối đa 10 kết nối, gán schema mặc định là `hrmss`, cấu hình parser ngày giờ UTC.
- **`database.js`**: File tương thích ngược (shim) xuất lại `pool` và `checkConnections` từ `connections.js`.
- **`env.js`**:
  - Sử dụng Zod để kiểm tra toàn bộ biến môi trường (`PORT`, `DB_HOST`, `DB_USER`, `REDIS_URL`,...).
  - Nếu thiếu bất kỳ biến bắt buộc nào trong file `.env`, chương trình sẽ báo lỗi cụ thể và dừng ngay lập tức, ngăn ngừa lỗi khó debug lúc runtime.
- **`redis.js`**: Khởi tạo kết nối Redis client, quản lý trạng thái kết nối và tự động thử lại khi mất mạng.
- **`sequelize.js`**: Khởi tạo đối tượng `Sequelize` kết nối đến PostgreSQL, ánh xạ toàn bộ model vào schema `hrmss`.

---

### 3.3. Tầng Điều phối (`src/controllers/`)

Controller chỉ làm nhiệm vụ giao tiếp HTTP: nhận dữ liệu từ `req`, gọi `service`, và trả về kết quả bằng `res`.

- **`auth.controller.js`**:
  - `signup`: Nhận thông tin đăng ký của khách hàng, gọi `authService.signup`.
  - `updateProfile`: Nhận thông tin cập nhật tên, số điện thoại, avatar của user đang đăng nhập.
  - `changePassword`: Nhận mật khẩu cũ và mới để đổi mật khẩu.
- **`session.controller.js`**:
  - `login`: Gọi `service.login`. Đặt refresh token vào cookie `HttpOnly` và trả `access_token`, `user_id`, `role`, `permissions` trong JSON.
  - `refresh`: Lấy refresh cookie từ trình duyệt để đổi cặp token mới.
  - `me`: Trả thông tin hồ sơ và danh sách quyền của tài khoản hiện tại.
  - `logout`: Hủy phiên hiện tại trên thiết bị và xóa sạch cookie.
  - `logoutAll`: Hủy mọi phiên trên toàn bộ thiết bị của tài khoản.
- **`admin-account.controller.js`**: Dành cho Quản trị viên (ADMIN) xem danh sách tài khoản, xem chi tiết, tạo tài khoản nội bộ (kỹ thuật viên, nhân viên văn phòng, quản lý), khóa/mở khóa tài khoản.
- **`customer.controller.js`**: Xử lý các thao tác quản lý địa chỉ giao dịch và xem dịch vụ của khách hàng.
- **`service-request.controller.js`**: Xử lý tạo đơn yêu cầu sửa chữa, tra cứu tiến độ đơn, hủy đơn.
- **`technician.controller.js`**: Xử lý luồng làm việc của thợ kỹ thuật: nhận việc, bắt đầu làm việc, báo cáo hoàn thành hoặc gặp sự cố.

---

### 3.4. Tầng Dịch vụ Nghiệp vụ (`src/services/`)

Nơi chứa toàn bộ luật nghiệp vụ (Business Rules). Không phụ thuộc vào Express hay HTTP.

- **`session.service.js`**:
  - `login({ identifier, password }, ip)`:
    1. Kiểm tra rate limit chống spam đăng nhập qua Redis (`allowLogin`).
    2. Tìm tài khoản theo username hoặc email trong DB.
    3. Chạy hàm băm giả (`dummyHash`) ngay cả khi tài khoản không tồn tại để chống tấn công so sánh thời gian (Timing Attack).
    4. So khớp mật khẩu qua `verifyPassword` (`scrypt`).
    5. Kiểm tra trạng thái tài khoản: Nếu không phải `ACTIVE` thì chặn lại.
    6. Sinh ngẫu nhiên cặp token 64 ký tự hex (`accessToken`, `refreshToken`).
    7. Lưu thông tin phiên vào Redis và lấy danh sách quyền RBAC.
  - `refresh(token)`: Kiểm tra tính hợp lệ của refresh token trong Redis, phát hiện nếu token đã từng dùng trước đó (chống Token Reuse).
  - `authenticate(token)`: Kiểm tra access token từ Redis, đảm bảo user vẫn còn `ACTIVE`.
- **`auth.service.js`**: Quản lý đăng ký tài khoản khách hàng, đổi mật khẩu và bọc trong Transaction của DB.
- **`admin-account.service.js`**: Tạo tài khoản cho nhân viên/thợ với các role tương ứng, đổi trạng thái và tự động ngắt phiên đăng nhập nếu tài khoản bị khóa (`SUSPENDED`).
- **`service-request.service.js`**: Quản lý vòng đời trạng thái của đơn sửa chữa (`DRAFT` -> `SUBMITTED` -> `ASSIGNED` -> `IN_PROGRESS` -> `COMPLETED`).
- **`technician.service.js`**: Quản lý công việc và vị trí của kỹ thuật viên.

---

### 3.5. Tầng Truy xuất Dữ liệu (`src/repositories/`)

Chỉ chứa các câu lệnh SQL hoặc thao tác trực tiếp với Redis.

- **`session.repository.js`**:
  - Sử dụng **Lua Script** chạy nguyên tử trực tiếp trong Redis.
  - Quản lý **Token Family**: Mỗi lần login tạo ra một `familyId`. Nếu phát hiện refresh token cũ bị dùng lại (dấu hiệu bị hack), Redis lập tức thu hồi toàn bộ Family đó (hủy toàn bộ token của hacker và nạn nhân).
- **`user.repository.js`**: Tương tác với bảng `user_accounts` và `user_information` thông qua Sequelize ORM và PostgreSQL connection pool.
- **`permission.repository.js`**: Truy vấn danh sách quyền hạn (`permission_code`) gắn với `role_id` của user.
- **`transaction.js`**: Hàm tiện ích `withTransaction(work)` giúp bọc nhiều câu lệnh SQL vào một Transaction. Nếu một câu lệnh gặp lỗi, toàn bộ thao tác được Tự động Rollback để không làm sai lệch dữ liệu.

---

### 3.6. Tầng Chuyển đổi Dữ liệu (`src/mappers/`)

Bảo vệ dữ liệu, chống rò rỉ các trường nhạy cảm:

- **`user.mapper.js`**:
  - `toPublicAccount(row)`: Chỉ trả về `user_id`, `username`, `email`, `account_status`, `role`. Tuyệt đối **không bao giờ trả `password_hash`**.
  - `toPublicProfile(row)`: Chỉ trả về `full_name`, `phone`, `ava_storage_reference`.
- **`session.mapper.js`**:
  - `toSessionResult(...)`: Chuẩn hóa dữ liệu trả về cho client sau khi đăng nhập thành công.

---

### 3.7. Tầng Trạm gác (`src/middlewares/`)

- **`authenticate.js`**: Lấy Bearer token từ header `Authorization`, kiểm tra trong Redis, gắn thông tin tài khoản hợp lệ vào `req.auth`.
- **`authorize.js`**: Chứa `requirePermission` / `requireAnyPermission` (chặn theo mã quyền) và `requireAnyRole` (chỉ dùng cho danh tính, ví dụ app khách cần tài khoản CUSTOMER).
- **`require-permission.js`**: Kiểm tra quyền hạn chi tiết (ví dụ: `SERVICE_REQUEST_CREATE`, `USER_UPDATE`).
- **`validate.js`**: Nhận request body/query và đối chiếu với Zod Schema. Nếu client gửi thiếu hoặc sai trường, trả về mã lỗi `400 VALIDATION_ERROR` ngay tại cửa ngõ.
- **`request-context.js`**: Đo thời gian xử lý của mỗi request (ms) và ghi log có cấu trúc.
- **`error-handler.js`**: Bắt mọi lỗi xảy ra trong ứng dụng (400, 401, 403, 404, 500), định dạng lại thành cấu trúc JSON chuẩn:
  ```json
  {
    "success": false,
    "code": "UNAUTHENTICATED",
    "message": "Thông tin đăng nhập hoặc phiên không hợp lệ.",
    "data": null,
    "errors": []
  }
  ```

---

### 3.8. Tầng Mô hình (`src/models/`)

Khai báo cấu trúc các bảng trong cơ sở dữ liệu qua Sequelize:

- `userAccount.model.js`: Bảng tài khoản người dùng (`hrmss.user_accounts`).
- `userInformation.model.js`: Bảng hồ sơ thông tin cá nhân (`hrmss.user_information`).
- `role.model.js`: Bảng danh mục vai trò (`CUSTOMER`, `TECHNICIAN`, `OFFICE_STAFF`, `MANAGER`, `ADMIN`).
- `permission.model.js`: Bảng danh mục các quyền hạn chi tiết.
- `rolePermission.model.js`: Bảng trung gian liên kết n-n giữa Role và Permission.
- `sequelize.models.js`: Nơi thiết lập mối quan hệ (`UserAccount.hasOne(UserInformation)`).

---

### 3.9. Tuyến đường API (`src/routes/`)

- `routes/index.js`: Điểm gom toàn bộ các nhánh route con vào tiền tố `/api/v1`.
- `auth.routes.js`: Định nghĩa các URL `/api/v1/auth/*`.
- `admin-account.routes.js`: Định nghĩa `/api/v1/admin/accounts/*`.
- `customer.routes.js`: Định nghĩa `/api/v1/customer/*`.
- `technician.routes.js`: Định nghĩa `/api/v1/technician/*`.
- `service-request.routes.js`: Định nghĩa `/api/v1/services/*`.

---

### 3.10. Kiểm tra Dữ liệu (`src/validators/`)

Sử dụng Zod để ràng buộc quy tắc dữ liệu:

- `auth.validator.js`: Kiểm tra định dạng username (từ 3-30 ký tự chữ và số), mật khẩu (tối thiểu 8 ký tự, có chữ hoa, chữ thường, số và ký tự đặc biệt), định dạng email chuẩn.
- `customer.validator.js`, `service-request.validator.js`, `technician.validator.js`: Kiểm tra tính hợp lệ của dữ liệu tạo yêu cầu dịch vụ, số điện thoại, địa chỉ.

---

### 3.11. Tiện ích dùng chung (`src/utils/`)

- **`app-error.js`**: Class kế thừa từ `Error` chuẩn của JS, bổ sung thêm mã lỗi HTTP status (`400, 401, 403, 404, 409, 500`) và mã định danh (`code`).
- **`async-handler.js`**: Hàm bọc (Wrapper) cho các controller async. Giúp tự động bắt các lỗi `Promise rejection` và chuyển tới `next(error)`, tránh việc phải viết khối `try/catch` lặp đi lặp lại ở mọi controller.
- **`password.js`**: Sử dụng `scrypt` của Node.js kết hợp với muối ngẫu nhiên (salt 16 bytes) để mã hóa mật khẩu một chiều an toàn tuyệt đối.
- **`refresh-cookie.js`**: Thiết lập và xóa Cookie `HttpOnly` với các cờ bảo mật `Secure` và `SameSite=None` (phù hợp khi chạy HTTPS).
- **`response.js`**: Chuẩn hóa cấu trúc phản hồi thành công (`success(res, { data })`).
- **`logger.js`**: Ghi log có cấu trúc dạng JSON phục vụ giám sát trên server.

---

## 4. CƠ CHẾ XÁC THỰC & QUẢN LÝ PHIÊN

Hệ thống sử dụng cơ chế **Opaque Bearer Token kết hợp Redis Session Family** thay vì JWT truyền thống:

```mermaid
sequenceDiagram
    autonumber
    actor User as Frontend (Trình duyệt)
    participant Caddy as Caddy Proxy (HTTPS)
    participant Backend as Backend API (Express)
    participant Redis as Redis (In-Memory)
    participant DB as PostgreSQL

    User->>Caddy: POST /api/v1/auth/login {identifier, password}
    Caddy->>Backend: Forward request
    Backend->>DB: Kiểm tra tài khoản & mật khẩu (scrypt)
    DB-->>Backend: Tài khoản hợp lệ (ACTIVE, Role: ADMIN)
    Backend->>Backend: Sinh ngẫu nhiên access_token & refresh_token (32-byte hex)
    Backend->>Redis: Lưu hash(token) -> {userId, familyId, generation} (TTL: 15 phút)
    Backend-->>Caddy: Set-Cookie: refresh_token (HttpOnly, Secure)<br/>JSON: {access_token, user_id, role, permissions}
    Caddy-->>User: 200 OK + Data

    Note over User,Backend: Khi người dùng chuyển trang hoặc gọi API yêu cầu đăng nhập:
    User->>Caddy: GET /api/v1/auth/me (Header: Authorization Bearer access_token)
    Caddy->>Backend: Forward request
    Backend->>Redis: Tìm hash(access_token)
    Redis-->>Backend: Trả về userId = 11 (Token hợp lệ)
    Backend->>DB: Đọc thông tin hồ sơ & quyền mới nhất
    DB-->>Backend: Dữ liệu hồ sơ
    Backend-->>User: 200 OK: {account, profile, permissions}
```

### So sánh Opaque Token + Redis với JWT:

1. **Khả năng thu hồi tức thì (Instant Kill-Switch)**:
   - Với JWT, một khi token đã cấp, server **không thể thu hồi** cho đến khi nó tự hết hạn (trừ khi xây dựng blacklist phức tạp).
   - Với Redis Opaque Token: Khi Admin khóa tài khoản hoặc User bấm Logout, Backend xóa key trên Redis lập tức trong < 1ms. Request tiếp theo của token đó bị chặn 401 ngay lập tức.
2. **Bảo mật tuyệt đối**:
   - Token chỉ là chuỗi hex ngẫu nhiên vô nghĩa (ví dụ `4455b4955bee8416...`). Client hoặc hacker chặn bắt được token cũng **không thể đọc trộm hay giả mạo dữ liệu bên trong** (không giống JWT dùng Base64 ai cũng giải mã được).

---

## 5. TOÀN TẬP VỀ HẠ TẦNG VPS, DOCKER & CADDY

```mermaid
graph TB
    Internet(("Internet / Người dùng")) -->|"Cổng 80 (HTTP) -> Tự động chuyển hướng"| Caddy
    Internet -->|"Cổng 443 (HTTPS / SSL Let's Encrypt)"| Caddy["Caddy Web Server (Reverse Proxy)"]

    subgraph VPS["Máy chủ VPS (103.161.17.241)"]
        subgraph DockerNetworkWeb["Docker Network: web"]
            Caddy -->|"Proxy nội bộ: hrmss-backend:5000"| BackendContainer["Container: hrmss-backend (Node.js 20)"]
        end

        subgraph DockerNetworkDefault["Docker Network: default (Nội bộ cô lập)"]
            BackendContainer -->|"redis://redis:6379"| RedisContainer[("Container: hrmss-redis")]
            BackendContainer -->|"postgres:5432"| PostgresContainer[("Container: hrmss-postgres")]
        end

        SSH["SSH Quản trị (:26266)"] -.-> VPS
    end
```

### 5.1. Máy chủ VPS là gì?

- **VPS (Virtual Private Server)**: Là một máy chủ ảo chạy hệ điều hành Linux (Ubuntu) hoạt động 24/7 trên Internet, có IP công khai tĩnh (`103.161.17.241`).
- Quản trị qua SSH an toàn: Cổng SSH đã được đổi sang cổng riêng biệt `26266` để tránh bị hacker quét cổng 22 mặc định.

### 5.2. Docker & Docker Compose hoạt động như thế nào?

- **Dockerfile**: Bản công thức chỉ dẫn cách đóng gói ứng dụng Node.js:
  - Dùng image cơ sở siêu nhẹ `node:20-alpine` (chỉ khoảng 150MB).
  - Tách bước copy `package*.json` và chạy `npm install` trước để tận dụng **Docker Build Cache** (khi chỉ sửa code mà không cài thêm thư viện, việc build lại chỉ mất 1-2 giây).
- **Docker Compose (`docker-compose.yml`)**: Điều phối 3 container chạy cùng lúc:
  1. `hrmss-backend`: Ứng dụng Node.js API (không mở cổng trực tiếp ra ngoài Internet).
  2. `hrmss-postgres`: Cơ sở dữ liệu PostgreSQL. Khi bật lần đầu, tự động đọc `database/schema.sql` + `database/seed.sql` để tạo sẵn 50 bảng và dữ liệu danh mục. Cổng DB chỉ mở trên `127.0.0.1` của VPS, người ngoài không thể kết nối trực tiếp.
  3. `hrmss-redis`: Bộ nhớ đệm và quản lý session trong RAM, lưu dữ liệu bền vững qua volume `redisdata`.

### 5.3. Cơ chế mạng trong Docker (Docker Networks)

- **Mạng `default`**: Mạng nội bộ kết nối `backend` <-> `postgres` <-> `redis`. Các container nói chuyện với nhau bằng chính tên dịch vụ (`DB_HOST=postgres`, `REDIS_URL=redis://redis:6379`).
- **Mạng `web`**: Mạng chia sẻ giữa Caddy và Backend để Caddy có thể chuyển hướng request vào `hrmss-backend:5000`.

### 5.4. Caddy Reverse Proxy & HTTPS tự động

Thay vì cấu hình Nginx phức tạp và phải cài đặt Certbot thủ công để gia hạn SSL mỗi 90 ngày:

- **Caddy Web Server** tự động liên hệ với tổ chức **Let's Encrypt** để cấp và tự gia hạn chứng chỉ SSL miễn phí cho tên miền `server.hrmss.cyou`.
- **CORS Preflight**: Caddy bắt các request `OPTIONS` từ trình duyệt và trả về ngay mã `204 No Content` kèm đầy đủ các header CORS cho phép (`Access-Control-Allow-Origin: {header.origin}`, `Access-Control-Allow-Credentials: true`). Nhờ vậy, backend Node.js không bị tốn tài nguyên xử lý các request preflight của trình duyệt.

---

## TỔNG KẾT

Kiến trúc Backend HRMSS đã được chuẩn hóa đạt tiêu chuẩn chuyên nghiệp cho đồ án Capstone:

- **Phân tách trách nhiệm sạch sẽ** (Route -> Controller -> Service -> Repository).
- **Bảo mật nhiều lớp**: Mật khẩu mã hóa `scrypt`, Session lưu trữ an toàn trong Redis, Cookie `HttpOnly/Secure/SameSite=None`, chống CSRF và giới hạn Rate-limit.
- **Hạ tầng tự động hóa**: Container hóa hoàn toàn bằng Docker, Gateway Caddy tự động cấp SSL HTTPS, sẵn sàng cho việc mở rộng và tích hợp với Frontend.
