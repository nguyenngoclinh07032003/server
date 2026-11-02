# TÀI LIỆU TOÀN DIỆN VỀ BACKEND & CẨM NANG BẢO VỆ ĐỒ ÁN CAPSTONE
# DỰ ÁN: HRMSS (HOME REPAIR MANAGEMENT SUPPORT SYSTEM)

> **Mục tiêu**: Hướng dẫn chi tiết, tỉ mỉ từ cơ bản đến chuyên sâu toàn bộ kiến trúc mã nguồn Backend, vai trò từng tầng, sự kết hợp giữa các linh kiện, cơ chế bảo mật cấp doanh nghiệp, cơ sở dữ liệu PostgreSQL + Redis, hạ tầng Docker VPS Caddy, và kịch bản trả lời phản biện trước Mentor.  
> **Phiên bản Node.js**: 20 LTS (Chuẩn ES Modules - ESM)  
> **Địa chỉ API Production 24/7**: `https://server.hrmss.cyou/api/v1`

---

## MỤC LỤC CHI TIẾT

1. [TỔNG QUAN HỆ THỐNG & BÀI THUYẾT TRÌNH 60 GIÂY (ELEVATOR PITCH)](#1-tổng-quan-hệ-thống--bài-thuyết-trình-60-giây-elevator-pitch)
2. [KIẾN TRÚC TỔNG THỂ: TẠI SAO CHỌN LAYERED CLEAN ARCHITECTURE?](#2-kiến-trúc-tổng-thể-tại-sao-chọn-layered-clean-architecture)
3. [DANH SÁCH & VAI TRÒ CỦA TỪNG THƯ VIỆN (DEPENDENCIES)](#3-danh-sách--vai-trò-của-từng-thư-viện-dependencies)
4. [VÒNG ĐỜI CỦA MỘT REQUEST (REQUEST LIFECYCLE WALKTHROUGH)](#4-vòng-đời-của-một-request-request-lifecycle-walkthrough)
5. [GIẢI THÍCH CHI TIẾT TỪNG THƯ MỤC & FILE TRONG MÃ NGUỒN](#5-giải-thích-chi-tiết-từng-thư-mục--file-trong-mã-nguồn)
   - 5.1. Điểm khởi động (`server.js`, `app.js`)
   - 5.2. Cấu hình (`config/`)
   - 5.3. Định tuyến API (`routes/`)
   - 5.4. Trạm kiểm soát an ninh (`middlewares/`)
   - 5.5. Điều phối HTTP (`controllers/`)
   - 5.6. Dịch vụ Nghiệp vụ lõi (`services/`)
   - 5.7. Truy xuất Dữ liệu (`repositories/`)
   - 5.8. Lọc & Chuẩn hóa DTO (`mappers/`)
   - 5.9. Mô hình CSDL ORM (`models/`)
   - 5.10. Ràng buộc dữ liệu đầu vào (`validators/`)
   - 5.11. Tiện ích dùng chung (`utils/`)
6. [CÁC ĐIỂM SÁNG BẢO MẬT & KỸ THUẬT "ĂN ĐIỂM TUYỆT ĐỐI" VỚI MENTOR](#6-các-điểm-sáng-bảo-mật--kỹ-thuật-ăn-điểm-tuyệt-đối-với-mentor)
   - 6.1. Xác thực kép: Opaque Bearer Token + Redis Session Family
   - 6.2. Chống Token Reuse bằng Redis Lua Script nguyên tử
   - 6.3. Mã hóa mật khẩu an toàn với `scrypt` (Memory-Hard Function)
   - 6.4. Phân quyền RBAC 3 lớp + Safeguard chống khóa Admin cuối cùng
   - 6.5. Giao dịch CSDL đảm bảo tính toàn vẹn (Database Transactions - ACID)
   - 6.6. Chống rò rỉ dữ liệu qua tầng Mapper (Zero-Leakage DTO)
   - 6.7. Chống Brute-force & Timing Attack (Sliding Window & Dummy Hash)
   - 6.8. Truy vết request có cấu trúc bằng `AsyncLocalStorage`
7. [CASE STUDY THỰC TẾ: TỐI ƯU TRUY VẤN VÀ FIX LỖI "0 NGƯỜI DÙNG / 0 QUYỀN"](#7-case-study-thực-tế-tối-ưu-truy-vấn-và-fix-lỗi-0-người-dùng--0-quyền)
8. [TOÀN TẬP HẠ TẦNG: DOCKER, VPS, CADDY, WINSCP & DBEAVER](#8-toàn-tập-hạ-tầng-docker-vps-caddy-winscp--dbeaver)
9. [KỊCH BẢN THUYẾT TRÌNH BẢO VỆ TRƯỚC MENTOR (SPEAKING SCRIPT)](#9-kịch-bản-thuyết-trình-bảo-vệ-trước-mentor-speaking-script)
10. [BỘ 12 CÂU HỎI "SÁT THỦ" CỦA MENTOR VÀ CÂU TRẢ LỜI MẪU ĐIỂM A+](#10-bộ-12-câu-hỏi-sát-thủ-của-mentor-và-câu-trả-lời-mẫu-điểm-a)

---

## 1. TỔNG QUAN HỆ THỐNG & BÀI THUYẾT TRÌNH 60 GIÂY (ELEVATOR PITCH)

Khi Mentor yêu cầu: *"Em hãy tóm tắt nhanh kiến trúc và các công nghệ backend của nhóm trong vòng 1 phút"*, bạn hãy tự tin trình bày:

> *"Kính thưa Thầy/Cô, phần Backend của dự án HRMSS được chúng em xây dựng bằng **Node.js (phiên bản 20 LTS, chuẩn ES Modules)** trên nền tảng **Express.js**, kết hợp cơ sở dữ liệu quan hệ **PostgreSQL 16** và cơ sở dữ liệu in-memory **Redis 7**.*  
>  
> *Về mặt kiến trúc, chúng em không viết code dồn cục theo MVC cổ điển mà triển khai theo **Layered Architecture chuẩn Clean Architecture** gồm các tầng tách biệt độc lập: **Routes -> Middlewares -> Controllers -> Services -> Repositories -> Mappers**.*  
>  
> *Điểm nhấn kỹ thuật lớn nhất của hệ thống nằm ở **tính an toàn và bảo mật cấp doanh nghiệp**:*  
> 1. *Hệ thống xác thực không dùng JWT thuần túy (vốn không thể thu hồi tức thì) mà sử dụng **Opaque Bearer Token kết hợp Redis Session Family** và **Lua Script nguyên tử**, có cơ chế tự phát hiện và vô hiệu hóa ngay khi bị đánh cắp token (Anti-Token Reuse).*  
> 2. *Mật khẩu được băm bằng thuật toán **`scrypt`** của Node.js Crypto với muối ngẫu nhiên (salt 16-byte), có khả năng chống tấn công phần cứng GPU/ASIC vượt trội so với bcrypt.*  
> 3. *Hệ thống **Phân quyền RBAC 3 lớp** kết hợp cơ chế bảo vệ Deadlock Safeguard (không cho phép tự khóa hoặc xóa Admin cuối cùng của hệ thống).*  
> 4. *Toàn bộ hệ thống được **container hóa bằng Docker**, vận hành độc lập qua **Docker Compose** trên máy chủ **VPS Ubuntu**, và được bảo vệ đằng sau cổng giao tiếp ngược **Caddy Reverse Proxy** với chứng chỉ bảo mật HTTPS/TLS v1.3 tự động từ Let's Encrypt."*

---

## 2. KIẾN TRÚC TỔNG THỂ: TẠI SAO CHỌN LAYERED CLEAN ARCHITECTURE?

### 2.1. Sơ đồ Kiến trúc Tổng thể (High-Level Architecture)

```mermaid
flowchart TD
    subgraph ClientLayer["1. CLIENT TIER"]
        WebAdmin["Admin Portal (React / Vite)"]
        MobileApp["Customer / Technician Mobile"]
    end

    subgraph GatewayLayer["2. GATEWAY & PROXY (Caddy 2)"]
        Caddy["Caddy Reverse Proxy (:443 HTTPS / :80 HTTP)"]
        SSL["Let's Encrypt Auto-SSL (TLS 1.3)"]
        Preflight["CORS Preflight Handler (OPTIONS -> 204)"]
        Caddy --- SSL
        Caddy --- Preflight
    end

    subgraph AppLayer["3. BACKEND APPLICATION (Docker: hrmss-backend)"]
        ExpressApp["Express.js Server (:5000)"]
        
        subgraph Middlewares["Tầng Trạm Gác (Middlewares)"]
            Ctx["Request Context (AsyncLocalStorage)"]
            RateLimit["Sliding-Window Rate Limiter"]
            AuthMiddle["Authenticate (Redis Session Check)"]
            RbacMiddle["Authorize (RBAC Role & Permission)"]
            ZodValid["Input Validator (Zod Schema)"]
        end

        subgraph CoreApp["Tầng Điều Phối & Nghiệp Vụ"]
            Routers["API Routes (/api/v1/*)"]
            Controllers["Controllers (HTTP Adapters)"]
            Services["Services (Pure Business Logic)"]
            Mappers["Mappers (DTO & Data Protection)"]
        end

        subgraph DataAccess["Tầng Truy Xuất Dữ Liệu"]
            Repositories["Repositories (Sequelize & Raw SQL)"]
            TxHelper["Transaction Manager (ACID withTransaction)"]
        end
    end

    subgraph StorageLayer["4. STORAGE & CACHING TIER (Docker Isolated Network)"]
        Postgres[("PostgreSQL 16 (Relational DB)\nSchema: hrmss\n32 Tables")]
        Redis[("Redis 7 (In-Memory Data Store)\nToken Sessions\nToken Family Rotation\nSliding Rate-Limit")]
    end

    WebAdmin -->|"HTTPS / WSS"| Caddy
    MobileApp -->|"HTTPS"| Caddy
    Caddy -->|"Proxy pass http://hrmss-backend:5000"| ExpressApp
    ExpressApp --> Middlewares
    Middlewares --> Routers
    Routers --> Controllers
    Controllers --> Services
    Services --> Mappers
    Services --> Repositories
    Repositories --> TxHelper
    TxHelper --> Postgres
    Services --> Redis
    Repositories --> Redis
```

### 2.2. Tại sao KHÔNG dùng MVC truyền thống mà dùng Layered Clean Architecture?

| Tiêu chí so sánh | MVC Truyền thống (Model - View - Controller) | Layered Clean Architecture (HRMSS áp dụng) |
| :--- | :--- | :--- |
| **Phân chia trách nhiệm** | Controller vừa nhận HTTP request, vừa viết logic tính toán, vừa gọi Model truy vấn DB (Fat Controller). | **Controller cực mỏng (Skinny Controller)**: Chỉ làm nhiệm vụ chuyển đổi HTTP. Logic dồn vào **Service**, truy vấn dồn vào **Repository**, lọc dữ liệu dồn vào **Mapper**. |
| **Độ phụ thuộc (Coupling)** | Mã nguồn phụ thuộc chặt chẽ vào Framework Express và thư viện ORM. Rất khó thay đổi. | **Khớp nối lỏng (Loose Coupling)**: Tầng Service hoàn toàn là JavaScript thuần túy, không hề dính dáng đến `req`, `res` của Express. |
| **Khả năng kiểm thử (Testability)** | Muốn test 1 hàm controller thì phải khởi tạo cả server Express và kết nối cơ sở dữ liệu thật. | **Dễ dàng viết Unit Test**: Có thể mock `Repository` để kiểm thử toàn bộ các nhánh logic của `Service` chỉ trong vài mili-giây mà không cần bật DB. |
| **Bảo vệ rò rỉ dữ liệu (Information Disclosure)** | Trả trực tiếp đối tượng ORM ra ngoài client, dễ vô tình làm lộ `password_hash`, `salt`, `created_by`. | **Tuyệt đối an toàn**: Dữ liệu bắt buộc phải đi qua tầng **Mapper (DTO)** để gọt giũa và loại bỏ hoàn toàn các trường nhạy cảm trước khi trả về. |

---

## 3. DANH SÁCH & VAI TRÒ CỦA TỪNG THƯ VIỆN (DEPENDENCIES)

Trong file `package.json`, các thư viện được chọn lọc kỹ càng phục vụ các mục đích cụ thể:

| Tên Package | Phiên bản | Mục đích sử dụng | Tại sao lại chọn thư viện này? |
| :--- | :--- | :--- | :--- |
| **`express`** | `^4.21.2` | Web Framework chính của Node.js | Cực kỳ nhẹ, tốc độ cao, hỗ trợ hệ thống middleware mạnh mẽ, phổ biến nhất thế giới. |
| **`sequelize`** | `^6.37.8` | Object-Relational Mapping (ORM) | Giúp định nghĩa bảng CSDL bằng Javascript Model, tự động ánh xạ quan hệ (1-1, 1-n, n-n), hỗ trợ Transaction an toàn. |
| **`pg`** | `^8.16.0` | Driver PostgreSQL cho Node.js | Cung cấp Connection Pool kết nối trực tiếp đến PostgreSQL, hỗ trợ cả câu truy vấn thô (raw SQL) khi cần tối ưu hiệu năng. |
| **`redis`** | `^4.7.0` | Client kết nối cơ sở dữ liệu In-memory Redis | Dùng để lưu trữ Session Token và Blacklist với tốc độ mili-giây, hỗ trợ chạy các đoạn mã **Lua Script** trực tiếp trong RAM. |
| **`zod`** | `^3.24.2` | Thư viện xác thực Schema dữ liệu (Data Validation) | Khác với `joi`, Zod an toàn kiểu dữ liệu (Type-Safe), định nghĩa schema trực quan, tốc độ xử lý nhanh và thông báo lỗi rõ ràng. |
| **`cors`** | `^2.8.5` | Middleware quản lý chính sách Cross-Origin | Ngăn chặn các website độc hại bên ngoài gọi trộm API của server, chỉ mở quyền cho các origin tin cậy (như `hrmss.cyou` hoặc `localhost`). |
| **`dotenv`** | `^16.4.7` | Nạp biến môi trường | Đọc các cấu hình bí mật từ file `.env` vào biến `process.env` mà không phải hardcode mật khẩu vào mã nguồn. |

### Các thư viện tích hợp sẵn (Node.js Built-in Modules):
- **`node:crypto`**: Cung cấp hàm băm `createHash('sha256')`, hàm sinh chuỗi ngẫu nhiên an toàn `randomBytes(32)` và thuật toán mã hóa mật khẩu `scrypt`. _(HRMSS chọn `scrypt` vì có khả năng kháng tấn công phần cứng GPU/ASIC vượt trội hơn bcrypt)._
- **`node:async_hooks` (`AsyncLocalStorage`)**: Lưu trữ ngữ cảnh request (`logContext`) xuyên suốt các hàm bất đồng bộ mà không cần phải truyền biến `requestId` thủ công qua từng hàm.
- **`node:test` & `node:assert`**: Bộ công cụ viết và chạy kiểm thử tự động (Unit Test / Integration Test) tích hợp sẵn trong Node 20+, không cần cài thêm Jest hay Mocha nặng nề.

---

## 4. VÒNG ĐỜI CỦA MỘT REQUEST (REQUEST LIFECYCLE WALKTHROUGH)

Hãy lấy ví dụ luồng thực tế của request: **`GET https://server.hrmss.cyou/api/v1/users`** (Admin xem danh sách nhân sự trên giao diện quản trị):

```mermaid
sequenceDiagram
    autonumber
    actor Admin as Trình duyệt (React Admin)
    participant Caddy as Caddy Reverse Proxy (:443)
    participant Express as Express App & Global Middlewares
    participant AuthMW as Authenticate Middleware
    participant RbacMW as Authorize Middleware
    participant Ctrl as Users Route / Controller
    participant Svc as Admin Account / User Service
    participant Repo as User / Permission Repository
    participant DB as PostgreSQL 16
    participant Redis as Redis 7
    participant Map as User Mapper

    Admin->>Caddy: GET /api/v1/users (Headers: Authorization Bearer <token>)
    Note over Caddy: SSL Termination (TLS 1.3)<br/>Kiểm tra HTTP/2 & HTTP/3
    Caddy->>Express: Chuyển tiếp tới container hrmss-backend:5000

    Note over Express: 1. Gắn requestId & logContext (AsyncLocalStorage)<br/>2. Kiểm tra CORS & Giới hạn JSON 32KB
    Express->>AuthMW: authenticate(sessionService)
    AuthMW->>Redis: Tìm hash(access_token) trong Redis
    Redis-->>AuthMW: Trả về { userId: 11, role: 'ADMIN', status: 'ACTIVE' }
    Note over AuthMW: Gắn thông tin vào req.auth = { userId, role, ... }

    AuthMW->>RbacMW: requireAnyRole('ADMIN', 'MANAGER')
    Note over RbacMW: Kiểm tra req.auth.role === 'ADMIN' -> HỢP LỆ!
    
    RbacMW->>Ctrl: createUsersRoutes handler
    Ctrl->>Svc: Lấy danh sách nhân viên có phân trang, filter, search
    Svc->>Repo: findAll(with UserInformation & Position)
    Repo->>DB: SELECT * FROM hrmss.user_account LEFT JOIN hrmss.user_information ...
    DB-->>Repo: Trả về kết quả Raw Data từ PostgreSQL
    Repo-->>Svc: Trả về danh sách Entity
    Svc->>Map: formatUser / toPublicAccount (loại bỏ password_hash)
    Map-->>Ctrl: DTO sạch sẽ (Clean Response Object)
    Ctrl-->>Express: res.status(200).json(result)
    Express-->>Caddy: 200 OK + Payload JSON + Duration Log
    Caddy-->>Admin: Trả về dữ liệu hiển thị lên giao diện
```

---

## 5. GIẢI THÍCH CHI TIẾT TỪNG THƯ MỤC & FILE TRONG MÃ NGUỒN

### 5.1. Điểm khởi động (`src/server.js`, `src/app.js`)
- **[`server.js`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/backend/src/server.js)**: 
  - Cơ chế **Fail-Fast**: Khi vừa chạy, server gọi `checkConnections()` để ping cả PostgreSQL và Redis. Nếu 1 trong 2 cơ sở dữ liệu chết, server lập tức dừng hoạt động và in log rõ ràng, không chạy ở trạng thái chập chờn.
  - **Graceful Shutdown**: Lắng nghe sự kiện `SIGTERM` và `SIGINT` (khi restart container trên VPS). Server sẽ dừng nhận request mới, đợi các request đang chạy xử lý xong, đóng kết nối DB sạch sẽ rồi mới tắt hẳn tiến trình, tránh gây lỗi "Database connection leak" hoặc làm đứt ngang request của người dùng.
- **[`app.js`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/backend/src/app.js)**:
  - Tắt header `x-powered-by` để giấu thông tin công nghệ chạy Express.
  - Cấu hình parser JSON với dung lượng trần `limit: '32kb'` để chặn triệt để tấn công làm tràn RAM (Memory Exhaustion DoS).
  - Gắn router chính `/api/v1` và hai middleware cuối cùng: `notFound` (bắt 404) và `errorHandler` (bắt lỗi hệ thống).

### 5.2. Cấu hình (`src/config/`)
- **[`connections.js`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/backend/src/config/connections.js)**: Khởi tạo Connection Pool cho PostgreSQL (`new pg.Pool`) với tối đa 10 kết nối, gán schema mặc định là `hrmss`, cấu hình parser ngày giờ UTC.
- **[`env.js`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/backend/src/config/env.js)**: Sử dụng Zod để kiểm tra toàn bộ biến môi trường (`PORT`, `DB_HOST`, `DB_USER`, `REDIS_URL`,...). Nếu thiếu bất kỳ biến bắt buộc nào trong file `.env`, chương trình sẽ báo lỗi cụ thể và dừng ngay lập tức.
- **[`redis.js`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/backend/src/config/redis.js)**: Khởi tạo kết nối Redis client, quản lý trạng thái kết nối và tự động thử lại khi mất mạng.
- **[`sequelize.js`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/backend/src/config/sequelize.js)**: Khởi tạo đối tượng `Sequelize` kết nối đến PostgreSQL, ánh xạ toàn bộ model vào schema `hrmss`.

### 5.3. Định tuyến API (`src/routes/`)
- **[`routes/index.js`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/backend/src/routes/index.js)**: Điểm tập hợp toàn bộ các nhánh route con vào tiền tố `/api/v1`.
- **[`users.routes.js`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/backend/src/routes/users.routes.js)**: Quản lý danh sách nhân sự, chức vụ, bộ lọc vai trò, gợi ý mã nhân viên tự động, đổi trạng thái và đặt lại mật khẩu với cơ chế bảo vệ 3 lớp.
- **[`auth.routes.js`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/backend/src/routes/auth.routes.js)**: Đăng nhập (`/login`), đăng xuất (`/logout`), làm mới token (`/refresh`), xem thông tin cá nhân (`/me`), đổi mật khẩu.
- **[`role.routes.js`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/backend/src/routes/role.routes.js)**: Xem danh sách vai trò (`/roles`), chi tiết vai trò (`/roles/:id`), ma trận quyền hạn (`/roles/permissions`).
- **[`customer.routes.js`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/backend/src/routes/customer.routes.js)**, **[`service-request.routes.js`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/backend/src/routes/service-request.routes.js)**, **[`technician.routes.js`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/backend/src/routes/technician.routes.js)**: Các tuyến nghiệp vụ chuyên biệt cho khách hàng và thợ kỹ thuật.

### 5.4. Trạm kiểm soát an ninh (`src/middlewares/`)
- **[`request-context.js`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/backend/src/middlewares/request-context.js)**: Sử dụng `AsyncLocalStorage` để lưu `requestId` và đo thời gian xử lý của mỗi request (ms).
- **[`validate.js`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/backend/src/middlewares/validate.js)**: Nhận request body/query và đối chiếu với Zod Schema. Nếu client gửi thiếu hoặc sai trường, trả về mã lỗi `400 VALIDATION_ERROR` ngay tại cửa ngõ.
- **[`authenticate.js`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/backend/src/middlewares/authenticate.js)**: Lấy Bearer token từ header `Authorization`, kiểm tra trong Redis, gắn thông tin tài khoản hợp lệ vào `req.auth`.
- **[`authorize.js`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/backend/src/middlewares/authorize.js)**: Chứa hàm `requireRole('ADMIN')` và `requireAnyRole('ADMIN', 'MANAGER')` để chặn ngay các request không đủ thẩm quyền với mã `403 FORBIDDEN`.
- **[`error-handler.js`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/backend/src/middlewares/error-handler.js)**: Bắt mọi lỗi xảy ra trong ứng dụng và định dạng lại thành cấu trúc JSON chuẩn.

### 5.5. Điều phối HTTP (`src/controllers/`)
- Tiếp nhận HTTP request, đọc dữ liệu từ `req`, gọi `service`, và trả về kết quả bằng `res`. Tuyệt đối không chứa logic nghiệp vụ phức tạp.

### 5.6. Dịch vụ Nghiệp vụ lõi (`src/services/`)
- Chứa toàn bộ luật nghiệp vụ (Business Rules). Hoàn toàn độc lập với Express hay HTTP.
- **[`session.service.js`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/backend/src/services/session.service.js)**: Kiểm tra rate limit chống spam đăng nhập qua Redis, tìm tài khoản trong DB, chạy hàm băm giả `dummyHash` chống timing attack, so khớp mật khẩu `scrypt`, sinh cặp token và lưu phiên vào Redis.
- **[`auth.service.js`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/backend/src/services/auth.service.js)**: Quản lý đăng ký tài khoản khách hàng, đổi mật khẩu và bọc trong Transaction của DB.
- **[`admin-account.service.js`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/backend/src/services/admin-account.service.js)**: Tạo tài khoản nhân sự/thợ với các vai trò tương ứng, đổi trạng thái và tự động ngắt phiên đăng nhập nếu tài khoản bị khóa (`SUSPENDED`).

### 5.7. Truy xuất Dữ liệu (`src/repositories/`)
- **[`session.repository.js`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/backend/src/repositories/session.repository.js)**: Sử dụng **Lua Script** chạy nguyên tử trực tiếp trong Redis để quản lý Token Family và Anti-Token Reuse.
- **[`permission.repository.js`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/backend/src/repositories/permission.repository.js)**: Truy vấn danh sách quyền hạn và tính toán số lượng người dùng theo từng vai trò bằng SQL Aggregation.
- **[`transaction.js`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/backend/src/repositories/transaction.js)**: Hàm tiện ích `withTransaction(work)` bọc các câu lệnh SQL vào một Transaction ACID.

### 5.8. Lọc & Chuẩn hóa DTO (`src/mappers/`)
- **[`user.mapper.js`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/backend/src/mappers/user.mapper.js)**: `toPublicAccount(row)` chỉ trả về `user_id`, `username`, `email`, `account_status`, `role`. Tuyệt đối **không bao giờ trả `password_hash`**.

### 5.9. Mô hình CSDL ORM (`src/models/`)
- Khai báo cấu trúc các bảng và mối quan hệ quan trọng:
  - `user_account.hasOne(user_information)`
  - `role.hasMany(user_account)`
  - `role.belongsToMany(permission, { through: role_permission })`
  - `position.hasMany(user_information)`

### 5.10. Ràng buộc dữ liệu đầu vào (`src/validators/`)
- Sử dụng **Zod** để ràng buộc kiểu dữ liệu và format: độ dài username, độ mạnh mật khẩu (chữ hoa, chữ thường, số, ký tự đặc biệt), email, số điện thoại.

### 5.11. Tiện ích dùng chung (`src/utils/`)
- **[`password.js`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/backend/src/utils/password.js)**: Băm và so khớp mật khẩu bằng `scrypt` với muối ngẫu nhiên 16-byte.
- **[`async-handler.js`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/backend/src/utils/async-handler.js)**: Bọc controller async, tự động bắt lỗi chuyển tới `errorHandler`.
- **[`app-error.js`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/backend/src/utils/app-error.js)**: Class định nghĩa lỗi nghiệp vụ tùy biến kèm HTTP status và error code.

---

## 6. CÁC ĐIỂM SÁNG BẢO MẬT & KỸ THUẬT "ĂN ĐIỂM TUYỆT ĐỐI" VỚI MENTOR

### 6.1. Xác thực kép: Opaque Bearer Token + Redis Session Family

Khác biệt hoàn toàn so với JWT Stateless (không thể thu hồi tức thì):

```mermaid
sequenceDiagram
    autonumber
    actor User as Client (Web / App)
    participant Backend as Backend Service
    participant Redis as Redis 7 (In-Memory)
    participant DB as PostgreSQL 16

    User->>Backend: POST /api/v1/auth/login { username, password }
    Backend->>DB: Tìm tài khoản & verifyPassword(scrypt)
    DB-->>Backend: Tài khoản hợp lệ (ACTIVE)
    
    Note over Backend: 1. Sinh accessToken (64-hex) - Sống 15 phút<br/>2. Sinh refreshToken (64-hex) - Sống 7 ngày<br/>3. Gán familyId duy nhất đại diện cho chuỗi phiên
    Backend->>Redis: Lưu hash(accessToken) -> { userId, role, familyId }
    Backend->>Redis: Lưu hash(refreshToken) -> { userId, familyId, generation: 1 }
    
    Backend-->>User: Set-Cookie: refresh_token (HttpOnly, Secure, SameSite=None)<br/>JSON Body: { access_token, user_id, role, permissions }
```

- **Access Token**: Chuỗi ngẫu nhiên 32-byte hex lưu trong RAM của client, gửi qua header `Authorization: Bearer <token>`.
- **Refresh Token**: Lưu trong Cookie với 3 cờ bắt buộc:
  - `HttpOnly`: Chặn JavaScript truy cập -> **Miễn nhiễm với tấn công XSS**.
  - `Secure`: Chỉ gửi qua giao thức bảo mật HTTPS.
  - `SameSite=None`: Cho phép gửi an toàn giữa các domain frontend/backend.

### 6.2. Chống Token Reuse bằng Redis Lua Script nguyên tử (Anti-Token Reuse)
- Khi refresh token được dùng để đổi cặp token mới, nó được tăng thế hệ (`generation`).
- Nếu hacker đánh cắp refresh token cũ và sử dụng lại, **Lua Script** chạy nguyên tử bên trong Redis sẽ phát hiện ngay số `generation` bất thường.
- Ngay lập tức, Redis thu hồi toàn bộ chuỗi phiên (`familyId`) đó. Hacker và cả người dùng đều bị ngắt kết nối lập tức, dập tắt cuộc tấn công.

### 6.3. Mã hóa mật khẩu an toàn với `scrypt` (Memory-Hard Function)
- `scrypt` đòi hỏi một lượng lớn bộ nhớ RAM khi băm mật khẩu, làm cho việc tấn công vét cạn (Brute-force) bằng bo mạch đồ họa (GPU) hoặc chip chuyên dụng (ASIC) trở nên bất khả thi.
- Kết hợp với muối ngẫu nhiên 16-byte (`crypto.randomBytes(16)`), vô hiệu hóa hoàn toàn kỹ thuật tấn công bằng bảng tính sẵn (Rainbow Table).

### 6.4. Phân quyền RBAC 3 Lớp + Safeguard chống khóa Admin cuối cùng
1. **Lớp 1 (Authentication)**: `authenticate` yêu cầu token hợp lệ trong Redis, chặn người chưa đăng nhập bằng mã `401`.
2. **Lớp 2 (Read RBAC)**: `requireAnyRole('ADMIN', 'MANAGER')` chặn khách hàng hoặc kỹ thuật viên xem danh sách nhân sự nội bộ bằng mã `403`.
3. **Lớp 3 (Mutate RBAC)**: `requireRole('ADMIN')` bảo vệ nghiêm ngặt các thao tác tạo mới, đổi trạng thái, reset password, xóa nhân viên.
4. **Deadlock Safeguard**: Không cho phép tự khóa hoặc xóa tài khoản `ADMIN` đang hoạt động cuối cùng của hệ thống.

### 6.5. Giao dịch CSDL đảm bảo tính toàn vẹn (Database Transactions - ACID)
- Mọi thao tác ghi dữ liệu đa bảng đều được bọc bởi helper `withTransaction`. Nếu bất kỳ thao tác nào gặp lỗi, toàn bộ quá trình tự động Rollback, không để lại dữ liệu rác trong database.

### 6.6. Chống rò rỉ dữ liệu qua tầng Mapper (Zero-Leakage DTO)
- Dữ liệu luôn được chuẩn hóa qua các hàm Mapper, đảm bảo các trường nhạy cảm như `password_hash` không bao giờ bị trả về cho client.

### 6.7. Chống Brute-force & Timing Attack (Sliding Window & Dummy Hash)
- **Sliding Window Rate Limiter**: Giới hạn tối đa 5 lần thử đăng nhập/phút theo IP và username trong Redis.
- **Dummy Hash**: Chạy hàm băm giả khi tài khoản không tồn tại, đảm bảo thời gian phản hồi luôn đồng đều, ngăn chặn hacker dò danh sách tài khoản qua việc đo thời gian (Timing Attack).

### 6.8. Truy vết request có cấu trúc bằng `AsyncLocalStorage`
- Gắn `requestId` duy nhất vào mỗi request, tự động xuất hiện trong mọi dòng log mà không cần truyền biến thủ công qua từng hàm.

---

## 7. CASE STUDY THỰC TẾ: TỐI ƯU TRUY VẤN VÀ FIX LỖI "0 NGƯỜI DÙNG / 0 QUYỀN"

### 7.1. Hiện tượng ban đầu
Trên giao diện quản trị *Nhân sự > Vai trò & quyền*, các vai trò hiển thị `0 người dùng` và `0 quyền`.

### 7.2. Nguyên nhân gốc rễ
Hàm `listRolesWithPermissions()` trong [`permission.repository.js`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/backend/src/repositories/permission.repository.js) trước đây gán cứng giá trị `userCount: 0`.

### 7.3. Giải pháp chuẩn kiến trúc
Sử dụng **SQL Aggregation** kết hợp xử lý song song `Promise.all`:
```javascript
const [roles, userCounts] = await Promise.all([
  Role.findAll({
    attributes: ['role_id', 'role_code', 'role_name', 'description'],
    include: [{ model: Permission, as: 'permissions', through: { attributes: [] } }],
    order: [['role_id', 'ASC']],
  }),
  Account.findAll({
    attributes: ['role_id', [database.fn('COUNT', database.col('user_id')), 'count']],
    group: ['role_id'],
    raw: true,
  }),
]);

const countMap = {};
for (const uc of userCounts) {
  countMap[String(uc.role_id)] = parseInt(uc.count, 10) || 0;
}
```
- Tránh lỗi $N+1$ Query, tốc độ phản hồi chỉ mất **22ms**.
- Dữ liệu hiển thị trực tiếp chính xác 100%: ADMIN (6), MANAGER (3), OFFICE_STAFF (1), TECHNICIAN (5), CUSTOMER (7).

---

## 8. TOÀN TẬP HẠ TẦNG: DOCKER, VPS, CADDY, WINSCP & DBEAVER

```mermaid
graph TB
    Internet(("Người dùng / Internet")) -->|"Port 80 -> Chuyển hướng 301"| Caddy
    Internet -->|"Port 443 (HTTPS TLS 1.3)"| Caddy["Caddy Reverse Proxy Gateway"]

    subgraph VPS["Máy chủ VPS Ubuntu (IP: 103.161.17.241)"]
        subgraph DockerNetWeb["Docker Bridge Network: 'web'"]
            Caddy -->|"Proxy nội bộ: http://hrmss-backend:5000"| BackendContainer["Container: hrmss-backend\n(Node.js 20 Alpine)"]
        end

        subgraph DockerNetDefault["Docker Network: 'default' (Cô lập an toàn)"]
            BackendContainer -->|"postgres:5432"| PostgresContainer[("Container: hrmss-postgres\nPostgreSQL 16\n(Không mở port ra Internet)")]
            BackendContainer -->|"redis:6379"| RedisContainer[("Container: hrmss-redis\nRedis 7 In-Memory\n(Không mở port ra Internet)")]
        end

        SSHD["SSH Server (Cổng bảo mật: 26266)"]
    end

    Developer["Lập trình viên / Quản trị viên"]
    Developer -->|"SFTP Quản lý file (Port 26266)"| WinSCP["WinSCP"]
    WinSCP -.-> SSHD

    Developer -->|"Truy vấn CSDL an toàn qua SSH Tunnel"| DBeaver["DBeaver Community"]
    DBeaver -.->|"SSH Tunnel (26266) -> Forward localhost:5432"| SSHD
    SSHD -.-> PostgresContainer
```

### 8.1. Docker & Docker Compose
- **Container `hrmss-backend`**: Chạy Node.js 20 Alpine siêu nhẹ, tự khởi động lại nếu lỗi.
- **Nguyên lý Mạng cô lập (Network Isolation)**: PostgreSQL và Redis **không hề mở cổng ra Internet**. Chúng nằm hoàn toàn trong mạng nội bộ của Docker, chỉ cho phép container backend giao tiếp.

### 8.2. Caddy Reverse Proxy & HTTPS Tự Động
- Caddy tự động liên hệ với **Let's Encrypt** để cấp và tự gia hạn chứng chỉ SSL cho domain `server.hrmss.cyou`.
- Hỗ trợ giao thức **HTTP/2 và HTTP/3 (QUIC)**.
- Xử lý các request CORS Preflight (OPTIONS) trả về `204 No Content` ngay lập tức, tiết kiệm tài nguyên cho ứng dụng Node.js.

### 8.3. Vai trò của WinSCP & DBeaver
- **WinSCP**: Kết nối SFTP qua cổng SSH tùy chỉnh `26266` để upload file, sửa config, xem log trực tiếp trên VPS.
- **DBeaver**: Quản trị PostgreSQL thông qua **SSH Tunnel (Port Forwarding)**: Kết nối qua SSH port 26266 vào VPS trước rồi bắc cầu nội bộ vào cổng 5432 của PostgreSQL, giúp quản trị CSDL an toàn mà không cần mở cổng 5432 ra Internet.

---

## 9. KỊCH BẢN THUYẾT TRÌNH BẢO VỆ TRƯỚC MENTOR (SPEAKING SCRIPT)

### Bước 1: Mở đầu ấn tượng (30 giây)
> *"Chào Thầy/Cô và các bạn! Hôm nay em xin đại diện nhóm trình bày chi tiết về kiến trúc và cách thức vận hành của hệ thống Backend trong dự án HRMSS.  
> Thay vì tiếp cận theo hướng làm việc đơn giản của các bài tập nhỏ, nhóm em đã thiết kế Backend này theo **chuẩn kiến trúc nhiều tầng (Layered Clean Architecture)** của doanh nghiệp, chú trọng đặc biệt vào **tính an toàn bảo mật (Security), khả năng mở rộng (Scalability), và sự ổn định khi triển khai thực tế trên môi trường Production**."*

### Bước 2: Giới thiệu Kiến trúc & Luồng xử lý (1.5 phút)
> *"Thưa Thầy/Cô, toàn bộ mã nguồn Backend được phân bổ rõ ràng thành các tầng độc lập:  
> - Đầu tiên, request từ phía trình duyệt sẽ đi qua cổng **Caddy Reverse Proxy** với mã hóa SSL HTTPS tự động. Caddy sẽ đảm nhiệm việc lọc các request OPTIONS preflight và chuyển tiếp vào ứng dụng Node.js chạy trên cổng 5000.  
> - Tại ứng dụng Express, request sẽ đi qua chuỗi **Middlewares an ninh**: từ việc gắn `requestId` bằng `AsyncLocalStorage` để giám sát, đến kiểm tra giới hạn Rate Limit, xác thực tính hợp lệ của dữ liệu bằng thư viện Zod, và giải mã thông tin phiên từ Redis.  
> - Sau đó, **Controller** chỉ làm nhiệm vụ tiếp nhận tham số và chuyển giao toàn bộ nghiệp vụ cho tầng **Service**.  
> - Tầng Service thực thi quy tắc nghiệp vụ, phối hợp với tầng **Repository** để đọc/ghi dữ liệu vào PostgreSQL và Redis.  
> - Cuối cùng, trước khi trả về dữ liệu cho Client, toàn bộ thông tin phải đi qua tầng **Mapper** để gọt giũa dữ liệu, loại bỏ hoàn toàn các thông tin nhạy cảm như password hash hay salt."*

### Bước 3: Trình bày các Điểm sáng Kỹ thuật & Bảo mật (2.5 phút)
> *"Điểm mà nhóm em tự hào nhất trong hệ thống Backend này là các giải pháp kỹ thuật giải quyết bài toán thực tế:  
> 1. **Về Xác thực:** Chúng em không dùng JWT thuần túy vì JWT không thể thu hồi tức thì khi bị rò rỉ. Thay vào đó, nhóm kết hợp **Opaque Bearer Token với Redis Session Family**. Chúng em viết mã **Lua Script** chạy nguyên tử trực tiếp trong Redis để thực hiện Token Rotation. Nếu hacker cố tình dùng lại refresh token cũ, hệ thống sẽ phát hiện hành vi Token Reuse và lập tức vô hiệu hóa toàn bộ chuỗi phiên của tài khoản đó.  
> 2. **Về Mã hóa mật khẩu:** Thay vì dùng bcrypt thông thường, chúng em dùng hàm **`scrypt`** với muối ngẫu nhiên 16-byte. `scrypt` là thuật toán Memory-Hard, đòi hỏi nhiều bộ nhớ RAM khi tính toán nên có khả năng chống lại các cuộc tấn công dò mật khẩu bằng chip đồ họa GPU hoặc ASIC vượt trội hơn rất nhiều.  
> 3. **Về Phân quyền:** Nhóm thiết lập **mô hình RBAC 3 tầng phòng thủ**: từ bắt buộc đăng nhập (Authenticate), đến phân quyền đọc dữ liệu (Read RBAC), và bảo vệ các thao tác nhạy cảm (Mutate RBAC). Đồng thời, nhóm xây dựng cơ chế **Deadlock Safeguard** để ngăn chặn việc người quản trị vô tình tự khóa hoặc xóa tài khoản ADMIN hoạt động cuối cùng của hệ thống.  
> 4. **Về Tính toàn vẹn CSDL:** Tất cả các luồng tạo tài khoản và hồ sơ nhân sự đều được gói trong **Database Transaction** (`withTransaction`). Nếu có bất kỳ lỗi nào xảy ra giữa chừng, toàn bộ thay đổi sẽ được Rollback tự động, không để lại dữ liệu rác."*

### Bước 4: Demo thực tế & Kết luận (1 phút)
> *"Hiện tại, toàn bộ hệ thống Backend, CSDL PostgreSQL và Redis đã được nhóm container hóa bằng **Docker** và đang chạy ổn định 24/7 trên máy chủ VPS Ubuntu tại domain `https://server.hrmss.cyou`.  
> Sau đây, em xin phép được demo trực tiếp các API trên giao diện quản trị và xin lắng nghe các câu hỏi đóng góp quý báu từ Thầy/Cô ạ!"*

---

## 10. BỘ 12 CÂU HỎI "SÁT THỦ" CỦA MENTOR VÀ CÂU TRẢ LỜI MẪU ĐIỂM A+

### Câu 1: Tại sao không dùng JWT cho nhanh và đơn giản mà lại dùng Opaque Token kết hợp Redis?
- **Trả lời:**  
  *"Thưa Thầy/Cô, JWT có ưu điểm là Stateless không cần tra cứu database, nhưng lại có một **lỗ hổng kiến trúc rất lớn**: Một khi JWT đã được cấp phát ra ngoài, server **hoàn toàn bất lực trong việc thu hồi (revoke)** nó trước khi nó tự hết hạn. Nếu tài khoản của nhân viên bị sa thải, bị đổi vai trò, hoặc bị hacker đánh cắp token, họ vẫn có thể dùng JWT đó để truy cập hệ thống trái phép.  
  Bằng việc sử dụng Opaque Token kết hợp Redis in-memory:  
  1. Token chỉ là chuỗi hex ngẫu nhiên vô nghĩa, hacker bắt được cũng không đọc trộm được payload.  
  2. Tốc độ tra cứu RAM của Redis đạt dưới 1ms, không làm ảnh hưởng hiệu năng.  
  3. Quan trọng nhất là tính năng **Instant Kill-Switch**: Khi Admin khóa tài khoản hoặc User bấm Logout, server chỉ cần xóa key trong Redis là token lập tức vô hiệu hóa ngay tại mili-giây tiếp theo."*

### Câu 2: Em giải thích cơ chế Token Family và Anti-Token Reuse hoạt động thế nào?
- **Trả lời:**  
  *"Thưa Thầy/Cô, mỗi khi người dùng đăng nhập, server sinh ra một định danh `familyId` duy nhất và cấp Refresh Token thế hệ 1 (`generation = 1`).  
  - Khi token hết hạn và client gửi Refresh Token lên để làm mới, server sẽ hủy token cũ và cấp token thế hệ 2 (`generation = 2`).  
  - Nếu hacker đã lén đánh cắp Refresh Token cũ và cố tình gửi lên server sau đó: Nhờ đoạn mã **Lua Script** chạy nguyên tử trong Redis, server phát hiện Refresh Token cũ này đã từng được sử dụng. Hệ thống nhận diện ngay đây là dấu hiệu của việc bị đánh cắp phiên và lập tức thu hồi toàn bộ các token thuộc `familyId` đó. Nhờ vậy, cả hacker lẫn người dùng đều bị đăng xuất ngay lập tức, ngăn chặn kẻ xấu chiếm quyền điều khiển tài khoản."*

### Câu 3: Tại sao lại chọn thuật toán `scrypt` thay vì `bcrypt` hay `argon2`?
- **Trả lời:**  
  *"Thưa Thầy/Cô:  
  - `bcrypt` tuy phổ biến nhưng được thiết kế từ năm 1999 và sử dụng rất ít bộ nhớ RAM. Hiện nay, hacker có thể lắp các dàn máy đào coin chip ASIC hoặc card đồ họa GPU để thử hàng tỷ mật khẩu mỗi giây với chi phí rất rẻ.  
  - `scrypt` là thuật toán chuẩn được thiết kế dạng **Memory-Hard**, đòi hỏi một lượng bộ nhớ RAM cố định cho mỗi lần tính toán băm. Điều này triệt tiêu hoàn toàn ưu thế song song hóa của GPU và ASIC.  
  - Đồng thời, `scrypt` được tích hợp sẵn trong mô-đun chuẩn `node:crypto` của Node.js, giúp nhóm tận dụng mã nguồn C++ native tối ưu tốc độ mà không cần phải cài thêm các thư viện C-binding bên ngoài dễ gây lỗi môi trường khi deploy lên Linux Docker."*

### Câu 4: Phân biệt vai trò của Controller, Service và Repository trong code của em?
- **Trả lời:**  
  *"Dạ thưa Thầy/Cô:  
  - **Controller** là bộ chuyển đổi giao thức HTTP: Chỉ đọc `req.body`, `req.params`, kiểm tra tính hợp lệ cơ bản, gọi hàm Service và trả kết quả qua `res.status().json()`.  
  - **Service** là trái tim chứa toàn bộ logic nghiệp vụ: Quyết định xem tài khoản có đủ điều kiện không, mật khẩu đúng không, trạng thái đơn hàng chuyển như thế nào, và tính toán số liệu. Service không hề dính dáng đến biến `req`, `res` của Express.  
  - **Repository** là tầng chuyên trách truy xuất dữ liệu: Viết các câu lệnh SQL hoặc ORM Sequelize, tương tác trực tiếp với PostgreSQL và Redis, quản lý Transaction CSDL."*

### Câu 5: Hệ thống xử lý bài toán Transaction như thế nào khi tạo tài khoản nhân viên?
- **Trả lời:**  
  *"Thưa Thầy/Cô, khi tạo nhân viên, hệ thống phải ghi vào cả 2 bảng: `user_account` và `user_information`. Nhóm em sử dụng hàm tiện ích `withTransaction` bao bọc lấy toàn bộ quá trình.  
  Nếu bước tạo thông tin cá nhân gặp lỗi (ví dụ số CMND hoặc email bị trùng), cơ chế Transaction của Sequelize sẽ tự động kích hoạt lệnh `ROLLBACK` để hủy bỏ cả bản ghi tài khoản vừa tạo ở bước 1. Nhờ đó, cơ sở dữ liệu luôn đảm bảo trọn vẹn 4 thuộc tính ACID, không bao giờ bị tình trạng 'tài khoản rác'."*

### Câu 6: Làm thế nào để ngăn chặn nhân viên tự khóa tài khoản Admin cuối cùng của hệ thống?
- **Trả lời:**  
  *"Thưa Thầy/Cô, trong file `users.routes.js`, trước khi đổi trạng thái của một tài khoản sang `SUSPENDED` (Khóa), hệ thống sẽ kiểm tra xem tài khoản mục tiêu có mang vai trò `ADMIN` hay không.  
  Nếu là `ADMIN`, server thực hiện đếm số lượng tài khoản Admin đang ở trạng thái `ACTIVE`. Nếu số lượng này nhỏ hơn hoặc bằng 1, server sẽ chặn đứng thao tác và ném lỗi `CANNOT_DISABLE_LAST_ADMIN`. Cơ chế này ngăn chặn tuyệt đối tình trạng hệ thống bị mất hết quyền quản trị tối cao (Deadlock Lockout)."*

### Câu 7: Tầng Mapper có vai trò gì? Tại sao không `res.json(user)` trực tiếp từ CSDL?
- **Trả lời:**  
  *"Thưa Thầy/Cô, nếu trả trực tiếp đối tượng từ CSDL bằng `res.json(user)`, chúng ta sẽ vô tình làm rò rỉ các trường nhạy cảm như `password_hash`, `salt`, `reset_token`, hoặc các metadata nội bộ ra trình duyệt. Hacker có thể lợi dụng thông tin này để tấn công.  
  Tầng Mapper đóng vai trò như một **màng lọc bảo vệ (Data Transfer Object)**: Nó chỉ chọn lọc đúng những trường mà phía giao diện cần hiển thị (như `userId`, `username`, `fullName`, `roleName`), đảm bảo nguyên tắc an toàn thông tin Zero Data Leakage."*

### Câu 8: Tại sao lại giới hạn kích thước JSON payload là 32KB (`express.json({ limit: '32kb' })`)?
- **Trả lời:**  
  *"Dạ thưa Thầy/Cô, mặc định Express cho phép payload lên tới 100KB hoặc 1MB. Nếu kẻ xấu cố tình gửi một request POST với dung lượng JSON lên tới hàng chục MegaByte chứa dữ liệu rác, Node.js sẽ phải tốn rất nhiều bộ nhớ RAM và CPU để giải mã chuỗi JSON đó. Kẻ tấn công chỉ cần gửi vài trăm request như vậy cùng lúc là server sẽ bị cạn kiệt bộ nhớ và sập hoàn toàn (Denial of Service - DoS).  
  Vì các API nhập liệu của dự án chỉ là văn bản thông tin cơ bản, dung lượng tối đa chưa bao giờ vượt quá 10KB, nên nhóm em chủ động đặt trần `32kb` để triệt tiêu nguy cơ tấn công này."*

### Câu 9: Caddy đóng vai trò gì trong hệ sinh thái? Tại sao không để Express chạy trực tiếp trên cổng 80/443?
- **Trả lời:**  
  *"Thưa Thầy/Cô, theo nguyên tắc bảo mật chuẩn DevOps, **không bao giờ cho ứng dụng Node.js chạy trực tiếp với quyền root ở các cổng công khai 80/443**:  
  1. Node.js đơn luồng (Single-Threaded), nếu phải trực tiếp giải mã chứng chỉ SSL/TLS và xử lý hàng ngàn kết nối TCP thô từ Internet, CPU sẽ bị quá tải.  
  2. Caddy đóng vai trò là **Reverse Proxy Gateway**: Caddy nhận kết nối HTTPS từ Internet, tự động cấp và gia hạn chứng chỉ Let's Encrypt SSL/TLS 1.3, xử lý nhanh các request CORS Preflight (OPTIONS), rồi mới chuyển tiếp request sạch vào container Node.js qua cổng 5000 nội bộ."*

### Câu 10: Docker Network trong dự án của em được thiết kế như thế nào để đảm bảo an toàn?
- **Trả lời:**  
  *"Thưa Thầy/Cô, nhóm em chia thành 2 mạng Docker riêng biệt:  
  - Mạng **`web`**: Là mạng cầu nối công khai giữa Caddy và container `hrmss-backend`.  
  - Mạng **`default` (Nội bộ cô lập)**: Chỉ chứa `hrmss-backend`, `hrmss-postgres`, và `hrmss-redis`. Các cổng 5432 của CSDL và 6379 của Redis **không hề được mở ra ngoài VPS**. Người ngoài dù có scan IP của máy chủ cũng không thể nào thấy hoặc kết nối trực tiếp vào CSDL được."*

### Câu 11: Em sử dụng WinSCP và DBeaver như thế nào khi vận hành dự án?
- **Trả lời:**  
  *"Dạ thưa Thầy/Cô:  
  - **WinSCP**: Nhóm dùng giao thức bảo mật SFTP qua cổng SSH tùy chỉnh 26266 để quản lý file cấu hình, đồng bộ file tĩnh, và kiểm tra file log trên VPS.  
  - **DBeaver**: Để quản trị cơ sở dữ liệu PostgreSQL từ máy tính cá nhân mà không cần mở cổng 5432 ra Internet, nhóm cấu hình tính năng **SSH Tunnel (Port Forwarding)** trong DBeaver: Kết nối thông qua đường hầm SSH vào máy chủ VPS trước, sau đó bắc cầu nội bộ vào CSDL. Cách làm này vừa tiện lợi quan sát dữ liệu trực quan, vừa bảo mật tuyệt đối."*

### Câu 12: Gần đây nhóm vừa fix lỗi '0 người dùng / 0 quyền' trên giao diện Admin như thế nào?
- **Trả lời:**  
  *"Thưa Thầy/Cô, ban đầu trên giao diện hiển thị 0 người dùng vì hàm trong tầng `permission.repository.js` đang gán giá trị mặc định là 0.  
  Nhóm em đã giải quyết bằng cách:  
  1. Sử dụng kỹ thuật gom nhóm **SQL Aggregation** `database.fn('COUNT', database.col('user_id')) GROUP BY role_id`.  
  2. Cho chạy song song qua `Promise.all` cùng với câu lệnh lấy danh mục vai trò để tránh lỗi N+1 Query.  
  3. Tạo Hash Map tra cứu trong bộ nhớ với độ phức tạp $O(1)$, gán chính xác số lượng tài khoản theo từng vai trò (ADMIN: 6, MANAGER: 3, TECHNICIAN: 5,...), giúp giao diện cập nhật chính xác tức thì với thời gian phản hồi API chỉ mất 22 mili-giây."*
