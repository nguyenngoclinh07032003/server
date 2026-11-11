# TỆP QUY ƯỚC AI AGENTS & NGUỒN SỰ THẬT DUY NHẤT (SINGLE SOURCE OF TRUTH)

# DỰ ÁN CAPSTONE: HRMSS (HOME REPAIR MANAGEMENT SUPPORT SYSTEM) - MÃ DỰ ÁN: SEP490_G81

> **Áp dụng cho:** Toàn bộ thành viên nhóm G81 (Khánh, Nhật, Duy, Linh, Khương) và tất cả trợ lý AI (Gemini, Claude, ChatGPT, Copilot, Cursor, Antigravity) tham gia hỗ trợ đồ án.  
> **Căn cứ học thuật:** Workshop #06 _"Trách nhiệm, Đạo đức & Liêm chính khi làm việc cùng AI"_ – Giảng viên: Thầy Nguyễn Cường Mạnh (Đại học FPT).  
> **Nguyên tắc vàng xuyên suốt:** **HIỂU – KIỂM CHỨNG – GIẢI TRÌNH**.  
> _"Ai chịu trách nhiệm? Luôn luôn là con người cấp quyền và ký tên. Tự hành kỹ thuật không thay thế được tự trị đạo đức; cỗ máy chỉ tối ưu hóa xác suất chứ không biết đến chân lý."_

---

## 1. MỤC TIÊU CỐT LÕI: CHỐNG BỆNH "BÁO CÁO MỘT ĐẰNG, CODE MỘT NẺO"

Tệp `AGENTS.md` này là **Nguồn sự thật duy nhất (Single Source of Truth - SSOT)** của đồ án HRMSS.  
Mọi thành viên khi mở phiên làm việc mới với AI **bắt buộc nạp tệp này vào ngữ cảnh (prompt / rule / project knowledge)** để đảm bảo AI sinh code, vẽ biểu đồ hoặc viết tài liệu đều đồng nhất 100%, không bị lệch pha giữa các phân hệ:

- Người viết Báo cáo không bị vẽ kiến trúc lệch với Backend.
- Người làm Frontend không bị lệch tên trường và kiểu dữ liệu với Database.
- Người làm Tester có căn cứ nghiệm thu chính xác từng Use Case.

---

## 2. STACK CÔNG NGHỆ CHUẨN ĐƯỢC PHÉP SỬ DỤNG (PERMITTED TECH STACK)

Mọi đoạn mã do AI hỗ trợ sinh ra **chỉ được phép sử dụng** các công nghệ và thư viện đã được Hội đồng và GVHD phê duyệt:

| Thành phần             | Công nghệ chuẩn                         | Ghi chú & Ràng buộc kỹ thuật                                                    |
| :--------------------- | :-------------------------------------- | :------------------------------------------------------------------------------ |
| **Backend Runtime**    | **Node.js v20+ LTS**                    | 100% chuẩn **ES Modules (`import/export`)**, không dùng CommonJS `require()`.   |
| **Web Framework**      | **Express.js v4/v5**                    | Tách router, controller, service, repository, middleware chuẩn mực.             |
| **Database**           | **PostgreSQL 16**                       | Schema `hrmss`, 44 bảng quan hệ, toàn vẹn khóa ngoại (FK) và Check Constraints. |
| **Caching & Session**  | **Redis 7 (Alpine)**                    | Dual-Token Session Family, lưu hash token SHA-256, Lua Script nguyên tử.        |
| **Frontend Web**       | **React 18 + Vite + TypeScript**        | Tailwind CSS + Lucide Icons + Axios Interceptors + TanStack Query.              |
| **Frontend Mobile**    | **Flutter / React Native (Expo)**       | Mobile App dành riêng cho Khách hàng (Customer) và Kỹ thuật viên (Technician).  |
| **Đóng gói & Hạ tầng** | **Docker Compose + Caddy 2**            | Triển khai trên VPS Ubuntu, domain `https://server.hrmss.cyou`, HTTPS tự động.  |
| **Thư viện Kiểm thử**  | **Node Test Runner / Jest / Supertest** | Chạy kiểm thử tự động với `npm test`. Pass 100% trước khi commit.               |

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
    Repositories --> DB[("PostgreSQL 16 (44 Bảng) & Redis 7")]
```

### Quy tắc bất di bất dịch:

1. **Không viết SQL trong Service hoặc Controller**: Mọi truy vấn database bắt buộc nằm tại tầng `repositories/`.
2. **Zero-Leakage DTO**: Không bao giờ trả `password_hash`, secret key hay thông tin nội bộ ra ngoài Client.
3. **Mã hóa một chiều mật khẩu**: Dùng hàm băm **`scrypt`** với salt 16-byte ngẫu nhiên, không dùng plain-text hay MD5/SHA đơn giản.
4. **Quản lý lỗi tập trung**: Sử dụng `AppError` kèm mã lỗi tường minh (`INVALID_CREDENTIALS`, `FORBIDDEN`, `VALIDATION_ERROR`).

---

## 4. LƯỢC ĐỒ CƠ SỞ DỮ LIỆU CHUẨN (DATABASE SOURCE OF TRUTH)

- **Schema duy nhất**: `hrmss` (không dùng schema `public`).
- **Tổng số bảng chuẩn**: **44 bảng**, định nghĩa trong [`database/schema.sql`](database/schema.sql) (nguồn duy nhất; dữ liệu mặc định ở [`database/seed.sql`](database/seed.sql)). Sửa schema: thêm phần idempotent ở cuối `schema.sql`, không tạo file migration riêng.
- **6 Nhóm thực thể** (34 bảng nghiệp vụ gốc + 10 bảng bổ sung cho app/web = 44):
  1. _Định danh & Phân quyền_: `role`, `permission`, `role_permission`, `position`, `user_account`, `user_information`.
  2. _Khách hàng & Sổ địa chỉ_: `customer`, `service_address`.
  3. _Đội thợ & Vận hành_: `user_location_state` (GPS), `technician_specialty`, `technician_shift`, `technician_assignment`, `schedule_change_history`.
  4. _Đơn hàng & Hiện trường_: `service_category`, `service`, `service_request`, `service_request_service`, `repair_visit`, `diagnosis`, `material`, `material_usage`, `request_status_history`.
  5. _Nghiệm thu & Tài chính_: `quotation`, `quotation_item`, `repair_result_review`, `acceptance_record`, `invoice_record`, `payment`, `online_payment_transaction`, `collection_handover`, `collection_handover_item`, `receivable_follow_up`, `customer_review`, `attachment`.
  6. _Bổ sung cho app & web_: `open_request_decline`, `repair_progress_update`, `notification`, `voucher`, `customer_voucher`, `loyalty_point_transaction`, `menu`, `service_image`, `service_procedure_step`, `request_procedure_step`.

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

Dựa trên đề xuất của nhóm tác giả _Perkins, Furze, Roe & MacVaugh (2024)_, nhóm G81 áp dụng thỏa thuận sử dụng AI với 5 mức độ:

|         Mức độ AIAS         | Định nghĩa                                                    | Hạng mục công việc áp dụng trong HRMSS                                                                                                          | Trách nhiệm của thành viên                           |
| :-------------------------: | :------------------------------------------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------- |
|      **Mức 1: No AI**       | Hoàn toàn không dùng AI                                       | • Thuật toán tính tiền công nợ & chiết khấu nhạy cảm<br/>• logic Deadlock Safeguard bảo vệ tài khoản Admin cuối                                 | Con người viết 100%, bảo vệ lý thuyết trước Hội đồng |
|   **Mức 2: AI Planning**    | Dàn ý, gợi ý cấu trúc thư mục, thảo luận ý tưởng              | • Lập kế hoạch phân chia WBS 125 Use Case<br/>• Thiết kế kiến trúc 4 tầng Clean Architecture                                                    | Con người quyết định phạm vi và phân công            |
| **Mức 3: AI Collaboration** | Người và AI cộng tác, AI gợi ý đoạn nhỏ, người đọc hiểu & sửa | • Viết Controller, Service, Repository nghiệp vụ<br/>• Thiết kế UI Components React & Mobile Flutter<br/>• Viết Test Cases và kịch bản kiểm thử | Con người review từng dòng, chạy test tự động        |
|     **Mức 4: Full AI**      | AI sinh toàn bộ phần việc theo yêu cầu chi tiết               | • Sinh dữ liệu Seed Data giả lập (44 bảng PostgreSQL)<br/>• Tạo file cấu hình Docker Compose, Caddyfile                                         | Con người kiểm tra cú pháp, verify dữ liệu           |
|  **Mức 5: AI Exploration**  | Thử nghiệm so sánh công nghệ mới                              | • So sánh Redis Session vs JWT Opaque Token<br/>• Đánh giá thư viện biểu đồ và Leaflet GPS                                                      | Con người phân tích ưu/nhược trước khi chốt          |

---

## 7. BẢN TUYÊN BỐ SỬ DỤNG AI (AI DISCLOSURE STATEMENT) CHO BÁO CÁO TỐT NGHIỆP

> _(Đặt trang trọng ngay sau trang Lời cảm ơn trong cuốn Báo cáo Capstone)_

### BẢN TUYÊN BỐ VỀ VIỆC ỨNG DỤNG TRÍ TUỆ NHÂN TẠO (AI DISCLOSURE)

Nhóm sinh viên thực hiện đề tài **HRMSS (SEP490_G81)** xin tuyên bố minh bạch:

1. **Công cụ AI hỗ trợ**: Dự án có sử dụng các trợ lý AI (Google Gemini, Claude Code, GitHub Copilot) như một **Lập trình viên cộng sự (Pair Programmer)** nhằm tăng tốc độ phát triển và tối ưu hóa chất lượng mã nguồn.
2. **Phạm vi hỗ trợ**:
   - AI hỗ trợ sinh cấu trúc mã nguồn khung (boilerplate), gợi ý các đoạn kiểm tra dữ liệu đầu vào (validation), sinh dữ liệu kiểm thử giả lập (mock seed data) và gợi ý kịch bản kiểm thử tự động.
   - Toàn bộ nghiệp vụ cốt lõi, quy tắc điều phối thợ, cơ chế bảo mật xác thực phiên Redis và mô hình dữ liệu quan hệ 44 bảng đều do các thành viên nhóm nghiên cứu, thiết kế, kiểm tra và chịu trách nhiệm toàn diện.
3. **Quy trình kiểm chứng**: 100% các đoạn mã do AI hỗ trợ đều phải vượt qua bộ kiểm thử tự động (Unit/Integration Test) của dự án, được kiểm duyệt qua Pull Request trên GitHub và vận hành thực tế trên môi trường máy chủ VPS.

---

## 8. BỘ 5 CÂU TỰ VẤN CHỐT CHẶN TRƯỚC KHI BẢO VỆ

Trước ngày nộp báo cáo và bước vào phòng bảo vệ trước Hội đồng, từng thành viên trong nhóm phải tự trả lời **"CÓ"** cho 5 câu hỏi sau:

1. **Câu 1**: _Gập màn hình máy tính lại, mình có tự tin đứng lên giải thích tường tận từng dòng code và từng luận điểm mang tên mình trước Hội đồng hay không?_
2. **Câu 2**: _Mọi số liệu, trích dẫn học thuật trong báo cáo đã được nhóm mở tận mắt tài liệu gốc để đối chiếu chưa?_
3. **Câu 3**: _Đã có các bài kiểm thử độc lập được viết bởi con người để đánh giá đoạn code do AI sinh ra chưa?_
4. **Câu 4**: _Đã chạy công cụ quét bảo mật (SAST), kiểm tra tính chính danh của các package bên ngoài và rà soát bản quyền mã nguồn mở chưa?_
5. **Câu 5**: _Có bất kỳ dữ liệu cá nhân thật hay bí mật nào của doanh nghiệp đối tác bị gửi qua prompt mà chưa được phép hay không?_

---

## 9. BẢNG KIỂM CHỨNG 6 CÔNG ĐOẠN SDLC KHI LÀM VIỆC CÙNG AI

Để đảm bảo chất lượng kỹ thuật, mỗi thành viên trong nhóm đồ án phải đóng vai trò là một **"người gác cổng"** ở từng công đoạn:

| Công đoạn SDLC               | Rủi ro điển hình khi dùng AI                                                                                           | Cách kiểm chứng bắt buộc của nhóm                                                                                                                                         | Bằng chứng để lại cho Hội đồng                                                                              |
| :--------------------------- | :--------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :---------------------------------------------------------------------------------------------------------- |
| **1. Xác định Yêu cầu**      | AI bịa ra các quy trình nghiệp vụ nghe rất hợp lý nhưng xa rời thực tế bài toán.                                       | Phỏng vấn trực tiếp người dùng thật / GVHD; viết tiêu chí nghiệm thu rõ ràng theo dạng _Given–When–Then_.                                                                 | Biên bản làm việc có xác nhận; Ma trận truy vết yêu cầu (RTM 125 SUC).                                      |
| **2. Thiết kế Hệ thống**     | Kiến trúc vẽ theo sách giáo khoa quá cồng kềnh; CSDL phình to với các bảng trùng lặp.                                  | Họp review thiết kế nội bộ; mô hình hóa mối đe dọa (STRIDE); đối chiếu từng bảng dữ liệu với Use Case.                                                                    | Tài liệu quyết định kiến trúc (ADR) ghi rõ lý do lựa chọn và đánh đổi.                                      |
| **3. Cài đặt Mã nguồn**      | Code chạy nhưng không ai hiểu; lỗ hổng OWASP; dính bẫy thư viện ảo _slopsquatting_; dính mã nguồn mở GPL lây nhiễm.    | Đọc hiểu kỹ trước khi commit; bắt buộc review chéo qua Pull Request; chạy quét bảo mật tĩnh (SAST); kiểm tra tính chính danh của package và khóa lockfile.                | Lịch sử Pull Request có comment phản biện thật; tệp `package-lock.json`; báo cáo SAST/SCA sạch.             |
| **4. Kiểm thử Phần mềm**     | Cùng một AI viết code rồi lại nhờ chính AI đó viết test ➔ test chỉ hợp thức hóa lỗi của code (test luôn xanh giả tạo). | Viết test case độc lập dựa trên đặc tả yêu cầu; kiểm tra chất lượng các câu lệnh assertion; chạy kiểm thử đột biến (_mutation testing_).                                  | Bộ Unit Test và Integration Test độc lập (`backend/test/`); lịch sử chạy CI tự động trên GitHub Actions.    |
| **5. Triển khai & Vận hành** | Tác tử AI có quyền ghi đè trực tiếp lên database production (vụ Replit); lộ lọt khóa bí mật API (_API keys_).          | Tách biệt hoàn toàn môi trường dev/staging/prod; áp dụng nguyên tắc đặc quyền tối thiểu (_least privilege_); bắt buộc có chốt duyệt của con người trước thao tác phá hủy. | Cấu hình biến môi trường (`.env` không đưa lên Git); Caddy Reverse Proxy + Docker Compose; xác thực đa lớp. |
| **6. Viết Báo cáo**          | Trích dẫn tài liệu học thuật hoặc điều khoản pháp lý bịa (vụ KPMG, Deloitte bị phạt).                               | Mở trực tiếp từng bài báo khoa học, đối chiếu số DOI, kiểm tra số trang và văn bản gốc.                                                                                   | Sổ kiểm chứng luận điểm (_Claim Ledger_) và thư viện trích dẫn Zotero mở được.                              |

---

## 10. CHUẨN BỊ CHO 3 ĐÒN CHẤT VẤN CỦA HỘI ĐỒNG: CHẤM "SỰ LÀM CHỦ"

Hội đồng tốt nghiệp FPT University **chấm "sự làm chủ", không chấm "có dùng AI hay không"**. Nhóm chuẩn bị sẵn sàng cho 3 đòn chất vấn:

1. **Xoáy sâu vào các quyết định thiết kế kiến trúc (Architectural Decisions)**:
   - _"Tại sao nhóm chọn Layered Architecture thay vì Microservices?"_ ➔ Trả lời: Quy mô đồ án 125 use cases và đội ngũ 5 người, Layered Architecture giúp tập trung tối đa vào tính đúng đắn của Transaction ACID phân hệ tài chính/đơn hàng, tránh độ trễ mạng và độ phức tạp phân tán của Distributed Transactions (Saga pattern).
   - _"Tại sao dùng PostgreSQL quan hệ thay vì MongoDB NoSQL?"_ ➔ Trả lời: Toàn bộ nghiệp vụ sửa chữa tại nhà dựa trên tính toàn vẹn tham chiếu nghiêm ngặt (Khách hàng ➔ Đơn hàng ➔ Phân công thợ ➔ Báo giá ➔ Hóa đơn ➔ Thanh toán), có Check Constraints bảo vệ logic tiền tệ và trạng thái máy móc.
   - _"Sơ đồ kiến trúc trong quyển báo cáo có khớp thực tế với cây thư mục đang chạy hay không?"_ ➔ Khớp 100% nhờ tuân thủ tệp `AGENTS.md`.
2. **Kiểm tra năng lực làm chủ mã nguồn trực tiếp tại bàn bảo vệ**:
   - Thầy cô chỉ định một hàm bất kỳ trong mã nguồn và yêu cầu: _"Em hãy giải thích luồng dữ liệu chạy qua hàm này"_, _"Độ phức tạp thuật toán ở đây là bao nhiêu?"_, _"Bây giờ thầy muốn em sửa trực tiếp điều kiện lọc này từ A sang B, chạy lại xem kết quả thế nào"_. ➔ Mọi thành viên phải tự tay sửa code và giải thích tự tin.
3. **Đối chiếu ngẫu nhiên nguồn trích dẫn và Lịch sử quá trình (Git History)**:
   - Hội đồng mở ngẫu nhiên commit history để kiểm tra tiến độ đều đặn mỗi ngày (không phải dồn cục 1 ngày trước khi nộp), và mở ngẫu nhiên trích dẫn học thuật để kiểm chứng số liệu.

---

## 11. BẢNG PHÂN ĐỊNH RANH GIỚI HỖ TRỢ HỢP LỆ VS. VI PHẠM LIÊM CHÍNH

| Hành vi HỖ TRỢ HỢP LỆ (Khuyến khích)                                                                                                                                                                                                                                                                                                                                                                                                                     | Hành vi VI PHẠM LIÊM CHÍNH (Xử lý nghiêm)                                                                                                                                                                                                                                                                                                                                                                                                                  |
| :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| • Dùng AI để gợi ý ý tưởng, cấu trúc đề cương, giải thích khái niệm khó hoặc tìm lỗi cú pháp.<br/>• Có thỏa thuận trước với Giảng viên hướng dẫn và khai báo minh bạch trong báo cáo.<br/>• Hiểu tường tận từng dòng code và tự tin sửa đổi, giải thích trực tiếp trước Hội đồng.<br/>• Mọi số liệu, trích dẫn học thuật đều được con người mở bản gốc kiểm chứng và lưu vết.<br/>• Dùng dữ liệu giả lập (_synthetic mock data_) để thử nghiệm hệ thống. | • Dùng AI sinh nguyên khối mã nguồn hoặc toàn bộ chương báo cáo rồi nộp và nhận vơ là của mình.<br/>• Giấu giếm việc sử dụng AI, cố tình xóa dấu vết hoặc ngụy tạo quá trình làm việc.<br/>• Không hiểu đoạn mã mình nộp hoạt động ra sao; không giải thích được lý do chọn kiến trúc.<br/>• Dùng các tài liệu trích dẫn hoặc số liệu thực nghiệm bịa do AI tự sinh ra.<br/>• Dán dữ liệu cá nhân thật hoặc thông tin mật của doanh nghiệp đối tác vào AI. |

> _"Dùng AI không phải là lỗi. Không làm chủ, không giải trình được sản phẩm mang tên mình và thiếu trung thực mới là lỗi."_

---

## 12. BỘ NGUYÊN TẮC BẢO MẬT CẤP CAO (SENIOR SECURITY MINDSET & ZERO-TRUST CODING STANDARD)

Áp dụng cho mọi dòng code Backend, Frontend Web và Mobile App từ nay về sau nhằm triệt tiêu các lỗ hổng OWASP Top 10 và ngăn chặn hacker xâm nhập:

### 12.1. Phòng vệ tuyệt đối trước XSS (Cross-Site Scripting)
1. **Input Sanitization & Whitelisting**:
   - Sử dụng Zod schema validation nghiêm ngặt với regex an toàn.
   - Với văn bản tự do (ghi chú đơn hàng, mô tả lỗi thiết bị): loại bỏ hoàn toàn các chuỗi độc hại `<script>`, `<iframe>`, `javascript:`, và event handlers `on\w+=` thông qua hàm `sanitizeRichText()` và `escapeHtml()` tại [`shared/utils/security.js`](file:///c:/Users/xuank/Downloads/Đồ%20án%20SEP490/SEP490_G81/backend/src/shared/utils/security.js).
2. **Output Encoding**:
   - Mọi API trả về bắt buộc định dạng `application/json; charset=utf-8`. Tuyệt đối không sinh HTML động từ chuỗi nối trên server.
   - Phía Frontend Web/Mobile: Không bao giờ dùng `dangerouslySetInnerHTML`, không dùng `eval()`, không dùng URL động có protocol không được kiểm duyệt (`isSafeHttpUrl()`).
3. **Security Headers**:
   - Server tự động gán `X-Content-Type-Options: nosniff` (chống MIME-sniffing), `X-Frame-Options: DENY` (chống Clickjacking), `Referrer-Policy: strict-origin-when-cross-origin`.

### 12.2. Phòng vệ tuyệt đối trước Log Injection & Log Forging (CRLF Injection)
1. **Khử ký tự CRLF và Chuỗi thoát ANSI**:
   - Mọi chuỗi ghi vào log (username, URL, error reason, operation) bắt buộc chạy qua `sanitizeLogValue()`, loại bỏ `\r`, `\n`, các ký tự điều khiển ASCII `\x00-\x1F\x7F-\x9F`, Unicode bidi override và chuỗi màu ANSI `\x1B`.
   - Ngăn chặn hoàn toàn hacker giả mạo dòng log như: `\r\n{"time":"...","level":"info","event":"admin.authenticated"}` để đánh lừa SIEM/Security Audits.
2. **Structured JSON Logging & Whitelist Metadata**:
   - Chỉ ghi các trường thuộc whitelist (`allowed` Set trong `logger.js`).
   - Cấm tuyệt đối ghi `req.body`, `Authorization` header, Cookie, mật khẩu, JWT token, hay CCCD/số thẻ ngân hàng vào file log.

### 12.3. Phòng vệ SQL Injection & Parameter Tampering
1. **100% Parameterized Queries**:
   - Tuyệt đối cấm nối chuỗi trong truy vấn SQL (`WHERE id = ' + id`).
   - Sử dụng prepared statements hoặc ORM Sequelize/pg với query placeholder `$1, $2, ...` hoặc `:paramName`.
2. **Type Casting & ID Validation**:
   - Mọi `id` từ URL params (`req.params.id`) phải được validate kiểu số nguyên dương (`z.coerce.number().int().positive()`) trước khi xuống Repository.

### 12.4. Chống BOLA / IDOR (Broken Object Level Authorization)
1. **Kiểm tra quyền sở hữu tại Service**:
   - Khi Khách hàng truy vấn đơn sửa chữa (`GET /api/v1/customer/requests/:id`), Service bắt buộc đối chiếu `service_request.customer_id === req.user.customer_id`. Không dựa duy nhất vào `id` trên URL.
   - Khi Thợ thao tác trên ca làm (`POST /api/v1/technician/visits/:id/diagnosis`), Service bắt buộc kiểm tra thợ đó có phân công (`technician_assignment`) hợp lệ cho visit đó hay không.

### 12.5. Chống Mass Assignment & Khai thác Payload
1. **Strict DTO Picking**:
   - Không bao giờ truyền trực tiếp `req.body` vào `Model.create()` hoặc `Model.update()`.
   - Bắt buộc trích xuất rõ ràng từng trường được phép (`const { category_id, description } = req.body`).
2. **Giới hạn kích thước Payload & Rate Limiting**:
   - Giới hạn body tối đa `32kb` (`express.json({ limit: "32kb" })`) để chống tấn công DoS làm tràn bộ nhớ.
   - Rate limiting trên Redis cho các endpoints nhạy cảm (đăng nhập, đăng ký, đổi mật khẩu).
