# TỆP QUY ƯỚC AI AGENTS & NGUỒN SỰ THẬT DUY NHẤT (SINGLE SOURCE OF TRUTH)
# DỰ ÁN CAPSTONE: HRMSS (HOME REPAIR MANAGEMENT SUPPORT SYSTEM) - MÃ DỰ ÁN: SEP490_G81

> **Áp dụng cho:** Toàn bộ thành viên nhóm G81 (Khánh, Nhật, Duy, Linh, Khương) và tất cả trợ lý AI (Gemini, Claude, ChatGPT, Copilot, Cursor, Antigravity) tham gia hỗ trợ đồ án.  
> **Căn cứ học thuật:** Workshop #06 *"Trách nhiệm, Đạo đức & Liêm chính khi làm việc cùng AI"* – Giảng viên: Thầy Nguyễn Cường Mạnh (Đại học FPT).  
> **Nguyên tắc vàng xuyên suốt:** **HIỂU – KIỂM CHỨNG – GIẢI TRÌNH**.  
> *"Ai chịu trách nhiệm? Luôn luôn là con người cấp quyền và ký tên. Tự hành kỹ thuật không thay thế được tự trị đạo đức; cỗ máy chỉ tối ưu hóa xác suất chứ không biết đến chân lý."*

---

## 1. MỤC TIÊU CỐT LÕI: CHỐNG BỆNH "BÁO CÁO MỘT ĐẰNG, CODE MỘT NẺO"

Tệp `AGENTS.md` này là **Nguồn sự thật duy nhất (Single Source of Truth - SSOT)** của đồ án HRMSS.  
Mọi thành viên khi mở phiên làm việc mới với AI **bắt buộc nạp tệp này vào ngữ cảnh (prompt / rule / project knowledge)** để đảm bảo AI sinh code, vẽ biểu đồ hoặc viết tài liệu đều đồng nhất 100%, không bị lệch pha giữa các phân hệ:
* Người viết Báo cáo không bị vẽ kiến trúc lệch với Backend.
* Người làm Frontend không bị lệch tên trường và kiểu dữ liệu với Database.
* Người làm Tester có căn cứ nghiệm thu chính xác từng Use Case.

---

## 2. STACK CÔNG NGHỆ CHUẨN ĐƯỢC PHÉP SỬ DỤNG (PERMITTED TECH STACK)

Mọi đoạn mã do AI hỗ trợ sinh ra **chỉ được phép sử dụng** các công nghệ và thư viện đã được Hội đồng và GVHD phê duyệt:

| Thành phần | Công nghệ chuẩn | Ghi chú & Ràng buộc kỹ thuật |
| :--- | :--- | :--- |
| **Backend Runtime** | **Node.js v20+ LTS** | 100% chuẩn **ES Modules (`import/export`)**, không dùng CommonJS `require()`. |
| **Web Framework** | **Express.js v4/v5** | Tách router, controller, service, repository, middleware chuẩn mực. |
| **Database** | **PostgreSQL 16** | Schema `hrmss`, 34 bảng quan hệ, toàn vẹn khóa ngoại (FK) và Check Constraints. |
| **Caching & Session** | **Redis 7 (Alpine)** | Dual-Token Session Family, lưu hash token SHA-256, Lua Script nguyên tử. |
| **Frontend Web** | **React 18 + Vite + TypeScript** | Tailwind CSS + Lucide Icons + Axios Interceptors + TanStack Query. |
| **Frontend Mobile** | **Flutter / React Native (Expo)** | Mobile App dành riêng cho Khách hàng (Customer) và Kỹ thuật viên (Technician). |
| **Đóng gói & Hạ tầng**| **Docker Compose + Caddy 2** | Triển khai trên VPS Ubuntu, domain `https://server.hrmss.cyou`, HTTPS tự động. |
| **Thư viện Kiểm thử** | **Node Test Runner / Jest / Supertest** | Chạy kiểm thử tự động với `npm test`. Pass 100% trước khi commit. |

---

## 3. KIẾN TRÚC HỆ THỐNG CHUẨN (CANONICAL ARCHITECTURE)

Hệ thống tuân thủ nghiêm ngặt **Layered Architecture chuẩn Clean Architecture** 4 tầng:

```mermaid
flowchart TD
    Client["Client Tier (Mobile App / Web Portal)"] --> Gateway["Gateway Tier (Caddy Reverse Proxy - HTTPS/TLS v1.3)"]
    Gateway --> Routes["Tầng 1: Routes & Validators (Express Router + Zod Validation)"]
    Routes --> Middlewares["Middlewares (Authenticate Bearer + Authorize RBAC + Context Logging)"]
    Middlewares --> Controllers["Tầng 2: Controllers (Nhận HTTP Request, gọi Service, trả Response chuẩn)"]
    Controllers --> Services["Tầng 3: Services (Xử lý Business Logic, Quản lý Transaction ACID)"]
    Services --> Repositories["Tầng 4: Repositories (Truy vấn PostgreSQL schema hrmss, Redis Session)"]
    Repositories --> DB[("PostgreSQL 16 (34 Bảng) & Redis 7")]
```

### Quy tắc bất di bất dịch:
1. **Không viết SQL trong Service hoặc Controller**: Mọi truy vấn database bắt buộc nằm tại tầng `repositories/`.
2. **Zero-Leakage DTO**: Không bao giờ trả `password_hash`, secret key hay thông tin nội bộ ra ngoài Client.
3. **Mã hóa một chiều mật khẩu**: Dùng hàm băm **`scrypt`** với salt 16-byte ngẫu nhiên, không dùng plain-text hay MD5/SHA đơn giản.
4. **Quản lý lỗi tập trung**: Sử dụng `AppError` kèm mã lỗi tường minh (`INVALID_CREDENTIALS`, `FORBIDDEN`, `VALIDATION_ERROR`).

---

## 4. LƯỢC ĐỒ CƠ SỞ DỮ LIỆU CHUẨN (DATABASE SOURCE OF TRUTH)

* **Schema duy nhất**: `hrmss` (không dùng schema `public`).
* **Tổng số bảng chuẩn**: **34 bảng** (đã định nghĩa trong [`database/hrmss_v2.sql`](file:///c:/Users/xuank/Downloads/Đồ%20án%20SEP490/SEP490_G81/database/hrmss_v2.sql) và patch [`database/hrmss_v2_migration_patch.sql`](file:///c:/Users/xuank/Downloads/Đồ%20án%20SEP490/SEP490_G81/database/hrmss_v2_migration_patch.sql)).
* **5 Nhóm thực thể cốt lõi**:
  1. *Định danh & Phân quyền*: `role`, `permission`, `role_permission`, `position`, `user_account`, `user_information`.
  2. *Khách hàng & Sổ địa chỉ*: `customer`, `service_address`.
  3. *Đội thợ & Vận hành*: `user_location_state` (GPS), `technician_specialty`, `technician_shift`, `technician_assignment`, `schedule_change_history`.
  4. *Đơn hàng & Hiện trường*: `service_category`, `service`, `service_request`, `service_request_service`, `repair_visit`, `diagnosis`, `material`, `material_usage`, `request_status_history`.
  5. *Nghiệm thu & Tài chính*: `quotation`, `quotation_item`, `repair_result_review`, `acceptance_record`, `invoice_record`, `payment`, `online_payment_transaction`, `collection_handover`, `collection_handover_item`, `receivable_follow_up`, `customer_review`, `attachment`.

---

## 5. DANH SÁCH HÀNH VI BỊ NGHIÊM CẤM ĐỐI VỚI AI (PROHIBITED BEHAVIORS)

Mọi trợ lý AI khi làm việc trong dự án HRMSS **tuyệt đối không được**:
1. ❌ **Không tự ý đổi kiến trúc**: Không tự tiện chuyển từ Layered Architecture sang kiến trúc khác, không xóa bỏ tầng Service hay Repository.
2. ❌ **Không sinh code vi phạm bảo mật**: Không hardcode mật khẩu, token, connection string localhost; không cấp quyền vượt cấp bỏ qua RBAC.
3. ❌ **Không sửa phá vỡ CSDL**: Không tạo lệnh `DROP TABLE`, `DROP SCHEMA` bừa bãi; mọi sửa đổi CSDL phải tạo dưới dạng `ALTER TABLE ... IF NOT EXISTS` hoặc migration script an toàn.
4. ❌ **Không đưa dữ liệu cá nhân thật (PII) vào Prompt**: Không dùng CCCD, SĐT thật, email thật của giảng viên hay đối tác kinh doanh; luôn dùng dữ liệu mock/seed giả lập (ví dụ: `customer01`, `hieubt@gmail.com`).
5. ❌ **Không "chém gió" (Hallucination) về tính năng**: Nếu chưa có API hoặc bảng tương ứng, AI phải chỉ rõ là chưa có và đề xuất phương án xây dựng, không được bịa ra endpoint không tồn tại.

---

## 6. THỎA THUẬN SỬ DỤNG AI THEO THANG ĐO AIAS (AI ASSESSMENT SCALE)

Dựa trên đề xuất của nhóm tác giả *Perkins, Furze, Roe & MacVaugh (2024)*, nhóm G81 áp dụng thỏa thuận sử dụng AI với 5 mức độ:

| Mức độ AIAS | Định nghĩa | Hạng mục công việc áp dụng trong HRMSS | Trách nhiệm của thành viên |
| :---: | :--- | :--- | :--- |
| **Mức 1: No AI** | Hoàn toàn không dùng AI | • Thuật toán tính tiền công nợ & chiết khấu nhạy cảm<br/>• logic Deadlock Safeguard bảo vệ tài khoản Admin cuối | Con người viết 100%, bảo vệ lý thuyết trước Hội đồng |
| **Mức 2: AI Planning** | Dàn ý, gợi ý cấu trúc thư mục, thảo luận ý tưởng | • Lập kế hoạch phân chia WBS 125 Use Case<br/>• Thiết kế kiến trúc 4 tầng Clean Architecture | Con người quyết định phạm vi và phân công |
| **Mức 3: AI Collaboration** | Người và AI cộng tác, AI gợi ý đoạn nhỏ, người đọc hiểu & sửa | • Viết Controller, Service, Repository nghiệp vụ<br/>• Thiết kế UI Components React & Mobile Flutter<br/>• Viết Test Cases và kịch bản kiểm thử | Con người review từng dòng, chạy test tự động |
| **Mức 4: Full AI** | AI sinh toàn bộ phần việc theo yêu cầu chi tiết | • Sinh dữ liệu Seed Data giả lập (34 bảng PostgreSQL)<br/>• Tạo file cấu hình Docker Compose, Caddyfile | Con người kiểm tra cú pháp, verify dữ liệu |
| **Mức 5: AI Exploration**| Thử nghiệm so sánh công nghệ mới | • So sánh Redis Session vs JWT Opaque Token<br/>• Đánh giá thư viện biểu đồ và Leaflet GPS | Con người phân tích ưu/nhược trước khi chốt |

---

## 7. BẢN TUYÊN BỐ SỬ DỤNG AI (AI DISCLOSURE STATEMENT) CHO BÁO CÁO TỐT NGHIỆP

> *(Đặt trang trọng ngay sau trang Lời cảm ơn trong cuốn Báo cáo Capstone)*

### BẢN TUYÊN BỐ VỀ VIỆC ỨNG DỤNG TRÍ TUỆ NHÂN TẠO (AI DISCLOSURE)
Nhóm sinh viên thực hiện đề tài **HRMSS (SEP490_G81)** xin tuyên bố minh bạch:
1. **Công cụ AI hỗ trợ**: Dự án có sử dụng các trợ lý AI (Google Gemini, Claude Code, GitHub Copilot) như một **Lập trình viên cộng sự (Pair Programmer)** nhằm tăng tốc độ phát triển và tối ưu hóa chất lượng mã nguồn.
2. **Phạm vi hỗ trợ**:
   - AI hỗ trợ sinh cấu trúc mã nguồn khung (boilerplate), gợi ý các đoạn kiểm tra dữ liệu đầu vào (validation), sinh dữ liệu kiểm thử giả lập (mock seed data) và gợi ý kịch bản kiểm thử tự động.
   - Toàn bộ nghiệp vụ cốt lõi, quy tắc điều phối thợ, cơ chế bảo mật xác thực phiên Redis và mô hình dữ liệu quan hệ 34 bảng đều do các thành viên nhóm nghiên cứu, thiết kế, kiểm tra và chịu trách nhiệm toàn diện.
3. **Quy trình kiểm chứng**: 100% các đoạn mã do AI hỗ trợ đều phải vượt qua bộ kiểm thử tự động (Unit/Integration Test) của dự án, được kiểm duyệt qua Pull Request trên GitHub và vận hành thực tế trên môi trường máy chủ VPS.

---

## 8. BỘ 5 CÂU TỰ VẤN CHỐT CHẶN TRƯỚC KHI BẢO VỆ

Trước ngày nộp báo cáo và bước vào phòng bảo vệ trước Hội đồng, từng thành viên trong nhóm phải tự trả lời **"CÓ"** cho 5 câu hỏi sau:

1. **Câu 1**: *Gập màn hình máy tính lại, mình có tự tin đứng lên giải thích tường tận từng dòng code và từng luận điểm mang tên mình trước Hội đồng hay không?*
2. **Câu 2**: *Mọi số liệu, trích dẫn học thuật trong báo cáo đã được nhóm mở tận mắt tài liệu gốc để đối chiếu chưa?*
3. **Câu 3**: *Đã có các bài kiểm thử độc lập được viết bởi con người để đánh giá đoạn code do AI sinh ra chưa?*
4. **Câu 4**: *Đã chạy công cụ quét bảo mật (SAST), kiểm tra tính chính danh của các package bên ngoài và rà soát bản quyền mã nguồn mở chưa?*
5. **Câu 5**: *Có bất kỳ dữ liệu cá nhân thật hay bí mật nào của doanh nghiệp đối tác bị gửi qua prompt mà chưa được phép hay không?*
