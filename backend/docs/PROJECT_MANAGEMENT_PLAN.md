# KẾ HOẠCH QUẢN TRỊ DỰ ÁN TOÀN DIỆN (PROJECT MANAGEMENT PLAN)
# DỰ ÁN CAPSTONE: HRMSS (HOME REPAIR MANAGEMENT SUPPORT SYSTEM)

> **Mã dự án:** SEP490_G81  
> **Chức danh đảm trách:** Senior Project Manager (IT / Software Delivery)  
> **Phương pháp quản trị:** Agile / Scrum kết hợp Waterfall Milestones (Hybrid Model)  
> **Mục tiêu:** Định hướng, kiểm soát tiến độ, quản lý rủi ro và đảm bảo nghiệm thu sản phẩm đạt điểm Xuất sắc (Grade A+) trước Hội đồng Đồ án Tốt nghiệp.

---

## 1. BÁO CÁO ĐÁNH GIÁ HIỆN TRẠNG DỰ ÁN (PROJECT HEALTH ASSESSMENT)

Dưới góc nhìn của một Project Manager chuyên nghiệp (3–5 năm kinh nghiệm quản lý dự án CNTT doanh nghiệp), tôi đưa ra bản chẩn đoán tình trạng dự án HRMSS tại thời điểm hiện tại:

```mermaid
pie title ĐÁNH GIÁ MỨC ĐỘ HOÀN THIỆN CÁC PHÂN HỆ
    "Hạ tầng Docker / VPS / Caddy (100%)" : 15
    "Cơ sở dữ liệu PostgreSQL 33 bảng (100%)" : 15
    "Auth & RBAC 3 lớp (100%)" : 20
    "Danh mục & Chuyên môn thợ - Khánh (100%)" : 15
    "Dịch vụ chi tiết & Nối danh mục - Nhật (40%)" : 10
    "Frontend Admin Portal - Duy (60%)" : 12
    "Điều phối & Luồng sửa chữa / Thanh toán (20%)" : 8
```

### 1.1. Điểm mạnh vượt trội (Strengths & Assets)
1. **Kiến trúc hạ tầng chuẩn Production**: Hệ thống đã được container hóa hoàn toàn bằng Docker Compose trên máy chủ VPS Ubuntu, bảo vệ sau Caddy Reverse Proxy với HTTPS/TLS v1.3 tự động. Đây là lợi thế cạnh tranh cực lớn so với các nhóm chỉ chạy `localhost`.
2. **Thiết kế CSDL đạt chuẩn doanh nghiệp**: Schema 33 bảng trong [`database/hrmss_full.sql`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/database/hrmss_full.sql) xử lý xuất sắc các bài toán khó: Snapshotting giá/địa chỉ, Generated column chống phân công trùng lặp thợ, quản lý biên bản bàn giao tiền mặt (`collection_handover`).
3. **Module Xác thực & Phân quyền vững chắc**: Đã xong Dual-Token Session Family (Redis Lua script chống Token Reuse), mã hóa `scrypt`, RBAC 3 tầng và Deadlock safeguard.
4. **Hệ thống Exception tập trung**: Module [`src/common/exceptions`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/backend/src/common/exceptions) đã được chuẩn hóa với status code rõ ràng, có 32/32 tests tự động pass 100%.

### 1.2. Các điểm nghẽn & Rủi ro tiềm ẩn (Bottlenecks & Key Risks)
1. **Nghẽn tích hợp Front-End ↔ Back-End (Integration Bottleneck)**:
   - Backend đã có API nhưng Front-End chưa kịp nối hoặc chưa đồng bộ tên trường (`camelCase` vs `snake_case`, ID dạng string vs number).
   - *Hậu quả:* Gây ra lỗi "0 người dùng / 0 quyền" hoặc crash màn hình khi demo trước Mentor.
2. **Lệch pha tiến độ giữa các thành viên (Cross-Dependency Risk)**:
   - Khánh đã xong phần Danh mục & Chuyên môn thợ, nhưng Nhật cần hoàn thiện nhanh phần Dịch vụ (`/admin/services`) để ghép nối dữ liệu cho Admin Portal.
3. **Nguy cơ phình to phạm vi (Scope Creep)**:
   - Database có tới 33 bảng bao quát từ khảo sát, báo giá, vật tư, nghiệm thu đến nợ xấu. Nếu không chọn lọc tính năng cốt lõi (Core Flow), nhóm sẽ bị "cháy giáo án" không kịp làm giao diện và kiểm thử.

---

## 2. QUẢN LÝ PHẠM VI DỰ ÁN (SCOPE MANAGEMENT - MA TRẬN MOSCOW)

Để đảm bảo ra mắt sản phẩm đúng hạn (On-time Delivery) và đạt chất lượng cao nhất, PM phân loại phạm vi theo tiêu chuẩn **MoSCoW**:

| Mức độ ưu tiên | Phân hệ / Tính năng cụ thể | Trạng thái hiện tại | Thời hạn cam kết |
|---|---|:---:|:---:|
| **MUST-HAVE** *(Sống còn để tốt nghiệp)* | **1. Đăng nhập, Phiên & Phân quyền RBAC** (Admin, Manager, Technician, Customer).<br/>**2. Quản lý Nhân sự & Thợ** (Danh sách, Chức vụ, Khóa/Mở tài khoản, Gán chuyên môn).<br/>**3. Quản lý Danh mục & Gói Dịch vụ** (CRUD, Bật/Tắt, Lọc, Phân trang).<br/>**4. Luồng Đặt dịch vụ cốt lõi** (Khách đặt đơn ➜ Admin phân công thợ ➜ Thợ nhận việc ➜ Báo hoàn thành).<br/>**5. Nghiệm thu & Thanh toán cơ bản** (Xác nhận hoàn thành, ghi nhận thanh toán tiền mặt/chuyển khoản). | 75% | **Sprint 1 & 2** |
| **SHOULD-HAVE** *(Tạo điểm nhấn A+)* | **1. Chẩn đoán & Báo giá tại chỗ** (Phiếu chẩn đoán, báo giá linh kiện thay thế).<br/>**2. Biên bản bàn giao tiền mặt thợ** (`collection_handover`).<br/>**3. Tích hợp thanh toán online giả lập / Sandbox** (VNPay / SePay).<br/>**4. Tra cứu tiến độ đơn hàng thời gian thực** (Timeline tracking cho khách hàng). | 35% | **Sprint 3** |
| **COULD-HAVE** *(Nếu còn thời gian)* | **1. Chia sẻ vị trí GPS thợ thời gian thực** (`user_location_state`).<br/>**2. Xin gia hạn thời gian sửa chữa** (`extension_request`).<br/>**3. Phúc tra đánh giá chất lượng sửa chữa** (`repair_result_review`). | 15% | **Sprint 4** |
| **WON'T-HAVE** *(Hoãn sau bảo vệ)* | **1. Quản lý kho tổng đa chi nhánh phức tạp**.<br/>**2. Tích hợp AI chatbot chẩn đoán tự động**.<br/>**3. Tự động hóa tính hoa hồng đa cấp cho thợ**. | 0% | *Giai đoạn 2* |

---

## 3. PHÂN RÃ CÔNG VIỆC (WORK BREAKDOWN STRUCTURE - WBS) & MA TRẬN RACI

Ma trận phân định trách nhiệm theo chuẩn quốc tế **RACI**:
- **R (Responsible):** Người trực tiếp làm và bàn giao.
- **A (Accountable):** Người chịu trách nhiệm phê duyệt cuối cùng (Team Lead / PM).
- **C (Consulted):** Người được tham vấn chuyên môn (Architect / Senior Dev).
- **I (Informed):** Người được thông báo kết quả (Các thành viên liên quan / Stakeholder).

```mermaid
flowchart TD
    WBS["DỰ ÁN HRMSS"]
    
    WBS --> Epic1["EPIC 1: AUTH & RBAC (Hoàn thành 100%)"]
    WBS --> Epic2["EPIC 2: MASTER DATA & WORKFORCE (Hoàn thành 85%)"]
    WBS --> Epic3["EPIC 3: SERVICE ORDER & DISPATCHING (Trọng tâm Sprint 2)"]
    WBS --> Epic4["EPIC 4: EXECUTION & BILLING (Trọng tâm Sprint 3)"]
    WBS --> Epic5["EPIC 5: SYSTEM INTEGRATION & DEMO (Sprint 4)"]

    Epic2 --> Task21["2.1. Danh mục & Chuyên môn thợ (Khánh - Done)"]
    Epic2 --> Task22["2.2. Dịch vụ chi tiết & Base Price (Nhật - In Progress)"]
    Epic2 --> Task23["2.3. Frontend Quản lý dịch vụ & Nhân sự (Duy - In Progress)"]

    Epic3 --> Task31["3.1. API Đặt đơn & Snapshot dịch vụ (Backend Team)"]
    Epic3 --> Task32["3.2. Màn hình phân công thợ & Lịch trực (Duy / Frontend)"]
    Epic3 --> Task33["3.3. Mobile / Web App nhận việc cho Thợ"]
```

### Bảng phân công chi tiết (Resource Assignment):

| Mã WBS | Gói công việc (Work Package) | Người thực hiện chính (R) | Kiểm duyệt (A) | Người hỗ trợ (C) | Người nhận bàn giao (I) |
|---|---|:---:|:---:|:---:|:---:|
| **WBS 1.0** | Hạ tầng VPS, Docker, SSL Caddy, CI/CD | PM / DevOps | PM | Backend Team | Toàn nhóm |
| **WBS 2.1** | Danh mục dịch vụ (`/admin/service-categories`) | **Khánh** | PM | Nhật | Duy (FE) |
| **WBS 2.2** | Chuyên môn thợ (`/admin/technicians/:id/specialties`) | **Khánh** | PM | Duy | Frontend Team |
| **WBS 2.3** | Dịch vụ chi tiết (`/admin/services` CRUD, lọc, nối category) | **Nhật** | PM | Khánh | Duy (FE) |
| **WBS 2.4** | UI Quản trị: Nhân sự, Vai trò & Quyền, Chức vụ | **Duy** | PM | Khánh | Mentor |
| **WBS 2.5** | UI Quản trị: Danh mục & Gói Dịch vụ | **Duy** | PM | Nhật, Khánh | Mentor |
| **WBS 3.1** | API Đặt đơn sửa chữa (`service_request`, `repair_visit`) | **Nhật + Khánh** | PM | DB Schema | Frontend Team |
| **WBS 3.2** | UI/UX Đặt dịch vụ Khách hàng & Điều phối thợ | **Frontend Team** | PM | Backend Team | Mentor |
| **WBS 4.1** | Nghiệm thu, Hóa đơn & Bàn giao tiền mặt | **Backend Team** | PM | Kế toán nghiệp vụ | Frontend Team |
| **WBS 5.0** | Kiểm thử End-to-End, Tài liệu bảo vệ, Slide thuyết trình | **Toàn đội** | PM | Mentor | Hội đồng |

---

## 4. KẾ HOẠCH LỘ TRÌNH & TIẾN ĐỘ (MILESTONES & SPRINT SCHEDULE)

Dự án áp dụng chu kỳ Sprint **1 tuần/sprint** để đảm bảo tốc độ phản hồi nhanh và kiểm soát rủi ro chặt chẽ:

```mermaid
gantt
    title LỘ TRÌNH TRIỂN KHAI DỰ ÁN CAPSTONE HRMSS
    dateFormat  YYYY-MM-DD
    section SPRINT 1 (Xong)
    Hạ tầng Docker VPS Caddy          :done, s1_1, 2026-10-25, 2026-10-31
    Auth, RBAC 3 lớp, Session Redis   :done, s1_2, 2026-10-28, 2026-11-01
    Danh mục & Chuyên môn thợ (Khánh) :done, s1_3, 2026-11-01, 2026-11-02
    section SPRINT 2 (Hiện tại)
    Dịch vụ chi tiết & Nối Category (Nhật)  :active, s2_1, 2026-11-03, 2026-11-06
    Nối Frontend Admin Portal (Duy)         :active, s2_2, 2026-11-03, 2026-11-08
    API Đặt đơn & Phân công thợ cơ bản     :s2_3, 2026-11-05, 2026-11-09
    Review tiến độ tuần với Mentor          :milestone, m1, 2026-11-09, 0d
    section SPRINT 3 (Core Business)
    Luồng Thợ nhận việc & Báo cáo kết quả   :s3_1, 2026-11-10, 2026-11-14
    Nghiệm thu & Ghi nhận thanh toán        :s3_2, 2026-11-12, 2026-11-16
    Tích hợp toàn diện FE ↔ BE              :s3_3, 2026-11-14, 2026-11-17
    section SPRINT 4 (Testing & Defense)
    Kiểm thử UAT, Vá lỗi & Tối ưu hiệu năng :s4_1, 2026-11-18, 2026-11-22
    Hoàn thiện Báo cáo Capstone & Slide     :s4_2, 2026-11-20, 2026-11-24
    Tổng duyệt Demo (Mock Defense)          :milestone, m2, 2026-11-24, 0d
    BẢO VỆ CHÍNH THỨC TRƯỚC HỘI ĐỒNG        :milestone, m3, 2026-11-27, 0d
```

### Các Cột Mốc Quyết Định (Major Milestones):
* **Milestone 1 (09/11/2026):** Hoàn tất toàn bộ Master Data (Users, Roles, Categories, Services) trên cả FE và BE. Demo thông suốt trên môi trường Live `https://server.hrmss.cyou`.
* **Milestone 2 (17/11/2026):** Thông luồng End-to-End từ Khách đặt đơn ➜ Điều phối ➜ Thợ nhận việc ➜ Nghiệm thu ➜ Xuất hóa đơn.
* **Milestone 3 (24/11/2026):** Đóng băng mã nguồn (Code Freeze). Chạy tổng duyệt thuyết trình thử (Mock Defense) lần 1.
* **Milestone 4 (27/11/2026):** BẢO VỆ CHÍNH THỨC TRƯỚC HỘI ĐỒNG.

---

## 5. ĐỊNH NGHĨA CHẤT LƯỢNG: DEFINITION OF READY (DoR) & DEFINITION OF DONE (DoD)

Để xóa bỏ hoàn toàn tình trạng *"code chạy trên máy em nhưng lỗi trên máy bạn"* hoặc *"bên em làm xong rồi nhưng FE không gọi được"*, toàn nhóm bắt buộc tuân thủ 2 bộ quy chuẩn:

### 5.1. Definition of Ready (DoR) - Điều kiện để BẮT ĐẦU code một tính năng
1. [ ] Có User Story và tiêu chí chấp nhận (Acceptance Criteria - AC) rõ ràng.
2. [ ] Có hợp đồng API thống nhất (Endpoint URL, HTTP Method, Request Body mẫu, Response Envelope mẫu).
3. [ ] Cấu trúc bảng CSDL đã được chốt (không tự ý đổi kiểu dữ liệu cột làm gãy code người khác).

### 5.2. Definition of Done (DoD) - Điều kiện để XÁC NHẬN HOÀN THÀNH một tính năng
1. [ ] Code chạy thành công, không có console warning / unhandled error.
2. [ ] Có Unit Test hoặc Integration Test chạy qua (`npm test` 100% Pass).
3. [ ] Phân quyền RBAC được kiểm tra đầy đủ (Chặn 401 khi chưa đăng nhập, Chặn 403 khi sai vai trò).
4. [ ] Dữ liệu nhạy cảm (`password_hash`, salt) được lọc sạch qua tầng Mapper trước khi trả về.
5. [ ] Đã triển khai và kiểm thử thành công trên môi trường VPS `https://server.hrmss.cyou`.
6. [ ] Cập nhật tài liệu Postman Collection hoặc Cheat Sheet để phía Front-End tích hợp ngay lập tức.

---

## 6. QUẢN LÝ RỦI RO & PHƯƠNG ÁN ĐỐI PHÓ (RISK & ISSUE MANAGEMENT)

Bảng ma trận rủi ro dự án được PM theo dõi hàng ngày (Risk Register):

| ID | Nguy cơ rủi ro (Risk Description) | Xác suất | Mức ảnh hưởng | Kế hoạch phòng ngừa & Xử lý (Mitigation Plan) |
|:---:|---|:---:|:---:|---|
| **R01** | **Front-End và Back-End bị lệch API Contract** (FE gửi sai tên trường, BE đổi format JSON). | Cao | Rất lớn | **Biện pháp:** Luôn viết file Cheat Sheet / Postman JSON trước khi code. Sử dụng Zod Validator ở BE để trả mã lỗi chi tiết khi FE gửi sai trường. |
| **R02** | **Conflict Git khi nhiều người cùng sửa file router hoặc model**. | Trung bình | Lớn | **Biện pháp:** Chia module độc lập: Mỗi người 1 cặp route/service/controller riêng biệt (Khánh: categories/specialties, Nhật: services). Không sửa chung file khi chưa họp thống nhất. |
| **R03** | **Server VPS bị sập hoặc lỗi kết nối khi đang demo trước Mentor**. | Thấp | Nghiêm trọng | **Biện pháp:** Thiết lập Docker Compose tự động restart (`restart: unless-stopped`), Caddy tự động gia hạn SSL, luôn chuẩn bị sẵn môi trường Localhost dự phòng trên máy của ít nhất 2 thành viên. |
| **R04** | **Phạm vi quá lớn, không kịp làm toàn bộ 33 bảng**. | Cao | Lớn | **Biện pháp:** Áp dụng triệt để ma trận MoSCoW ở Mục 2. Chỉ tập trung làm mượt luồng Must-Have. Các bảng nâng cao (phúc tra, đôn đốc nợ) chỉ giải thích trên slide CSDL, không đưa vào demo trực tiếp nếu chưa hoàn thiện. |
| **R05** | **Thành viên trong nhóm bị ốm hoặc chậm tiến độ đột xuất**. | Trung bình | Trung bình | **Biện pháp:** Code theo chuẩn Clean Architecture rõ ràng, có tài liệu hướng dẫn từng file để thành viên khác có thể tiếp quản (handover) trong vòng 2 giờ. |

---

## 7. QUY CHẾ VẬN HÀNH & KÊNH GIAO TIẾP (COMMUNICATION PLAN)

Để đội nhóm làm việc chuyên nghiệp, loại bỏ sự bị động:

1. **Daily Stand-up (10–15 phút mỗi tối qua Discord/Google Meet)**:
   - Mỗi người trả lời đúng 3 câu:
     1. *Hôm qua tôi đã hoàn thành việc gì?*
     2. *Hôm nay tôi sẽ làm việc gì?*
     3. *Tôi đang gặp khó khăn (blocker) ở đâu cần hỗ trợ?*
2. **Weekly Sprint Review & Demo (Chủ Nhật hàng tuần)**:
   - Trình chiếu sản phẩm thực tế chạy trên domain `https://server.hrmss.cyou` và giao diện React Admin.
   - Kiểm tra checklist hoàn thành theo kế hoạch tuần.
3. **Quy tắc leo thang sự cố (Escalation Rule)**:
   - Nếu một thành viên gặp lỗi kỹ thuật hoặc bị vướng (blocked) quá **3 giờ** mà không giải quyết được ➜ Bắt buộc phải thông báo ngay lên nhóm chat chung để PM và thành viên khác cùng debug, không được im lặng giấu lỗi làm trễ tiến độ toàn đội.

---

## 8. HÀNH ĐỘNG CẦN THỰC HIỆN NGAY HÔM NAY (IMMEDIATE ACTION ITEMS)

Dưới tư cách là Project Manager, tôi yêu cầu 3 hành động cụ thể cần kích hoạt ngay:

1. **Giao cho Nhật (Backend):**
   - Tiếp nhận `category_id` từ module của Khánh để hoàn thiện nhanh nhánh API `/admin/services` (Danh sách, Chi tiết, Thêm mới, Cập nhật thông tin/giá, Bật/Tắt). Hạn chót: **23:59 ngày 05/11/2026**.
2. **Giao cho Duy (Frontend):**
   - Nối ngay 2 cụm API đã live trên VPS:
     - Quản lý Nhân sự & Vị trí: `GET /api/v1/users`, `GET /api/v1/users/positions`, `GET /api/v1/users/roles`.
     - Quản lý Danh mục & Chuyên môn: `GET /api/v1/admin/service-categories`, `PUT /api/v1/admin/technicians/:id/specialties`.
     - Hạn chót: **23:59 ngày 07/11/2026**.
3. **Giao cho Khánh:**
   - Chuẩn bị sẵn kịch bản và dữ liệu mẫu (Seed Data) cho buổi Demo Review với Mentor vào tuần này. Phối hợp với Nhật để kiểm thử luồng gán dịch vụ vào danh mục.

---

> *Bản kế hoạch này đã được lưu vào hệ thống tài liệu đồ án tại: [`backend/docs/PROJECT_MANAGEMENT_PLAN.md`](file:///c:/Users/xuank/Downloads/Đồ án SEP490/SEP490_G81/backend/docs/PROJECT_MANAGEMENT_PLAN.md). Toàn đội lấy đây làm kim chỉ nam thực hiện hàng ngày để tiến thẳng tới mục tiêu Điểm A+ Capstone!*

