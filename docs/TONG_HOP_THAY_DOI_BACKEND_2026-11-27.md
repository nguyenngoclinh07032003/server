# Tổng hợp thay đổi backend 26–27/11/2026

Dành cho: cả nhóm G81. Nhật review phần backend, Duy làm web, Linh làm app, người deploy chạy database.

- **So với:** nhánh `main`, commit `2a7e1d4` ("fix bug" của Nhật).
- **Trạng thái:** **chưa commit**.
- **App và web bản hiện tại vẫn chạy được:** chỉ thêm API, thêm trường và thêm cột. Không có API hay trường cũ nào bị xóa hoặc đổi tên.

| # | Nhóm thay đổi | Ai cần làm tiếp |
|---|---|---|
| 1 | Bảo hành 2 giai đoạn (theo tài liệu `HUONG-DAN-TRIEN-KHAI-BAO-HANH-2-GIAI-DOAN-WEB-APP-BE.md`) | Duy (web), Linh (app) |
| 2 | Bảo hành linh kiện: nhập số ngày cho vật tư kho; văn phòng nhập bảo hành linh kiện mua ngoài | Duy (web) |
| 3 | Đơn chưa có thợ: giữ tới giờ hẹn, quá giờ hẹn thì tự hủy; lý do đơn không bắn được | Linh (app), quản lý (tạo ca cho thợ) |
| 4 | Database: thêm 4 cột vào `service_request` | Người deploy (chạy trước khi deploy backend) |

---

## 1. Bảo hành 2 giai đoạn (cập nhật 27/11/2026)

- **Giai đoạn 1 (`FREE_WARRANTY`), Tái khám / Tái sửa chữa miễn phí:**
  - **Cố định 3 ngày — dịch vụ nào cũng có** (kể cả dịch vụ không có bảo hành như vệ sinh, bơm ga...).
  - Khách được kiểm tra và tái sửa chữa lại **miễn phí 100%** cho toàn bộ dịch vụ trong đơn gốc.
  - Khách gửi yêu cầu thì hệ thống tạo đơn `warranty_kind = REWORK_FREE`, giá 0đ.
- **Giai đoạn 2 (`MEMBERSHIP_SUPPORT`), Bảo hành dịch vụ sửa chữa:**
  - **Chỉ đơn có dịch vụ được bảo hành (`warranty_days > 0`) mới có Giai đoạn 2.** Đơn chỉ gồm dịch vụ không bảo hành thì chỉ có 3 ngày Giai đoạn 1 rồi hết hạn.
  - **Thời hạn tính theo số ngày bảo hành của dịch vụ** (`service.warranty_days` chụp vào đơn lúc đặt), đồng thời chụp hạng thành viên lúc nghiệm thu để áp dụng giảm giá linh kiện (Vàng 5%, Kim cương 10%).
  - Khách được **miễn phí kiểm tra tại nhà**. Nếu cần thay linh kiện thì thợ báo giá, linh kiện được giảm theo hạng.
  - Khách gửi yêu cầu (hoặc văn phòng tạo Rework ở Giai đoạn 2) thì hệ thống tạo đơn `warranty_kind = FOLLOW_UP_INSPECTION`, **chỉ sao chép các dịch vụ có bảo hành** từ đơn gốc và tính tiền theo báo giá khách đã duyệt.
- **Mốc thời gian:**
  - Cả 2 giai đoạn đều bắt đầu ngay ngày nghiệm thu PASSED (giờ VN, từ 01/12/2026; trước đó là ngày sau ngày nghiệm thu).
  - Giai đoạn 1 hết sau 3 ngày; Giai đoạn 2 hết hạn vào ngày bắt đầu + max(3 ngày, số ngày bảo hành dịch vụ), nên nối tiếp ngay sau Giai đoạn 1.
- **API thay đổi:**
  - **Thẻ bảo hành** (`warranty`):
    - Thêm các trường `current_phase` (`PENDING` / `FREE_WARRANTY` / `MEMBERSHIP_SUPPORT` / `EXPIRED`), `phase_1`, `phase_2`, `allowed_action`.
    - Chi tiết đơn của khách (`GET /customer/requests/:id`) giờ cũng có thẻ này, trước đây chỉ văn phòng có.
    - Các trường cũ vẫn là thông tin của giai đoạn 1.
  - **Kiểm tra gửi bảo hành** (`GET .../warranty-eligibility`):
    - Trả thêm `warranty_kind`, `current_phase`.
    - Trong giai đoạn 2 khách vẫn gửi được yêu cầu.
  - **API mới `GET /office/warranties`:** sổ thẻ bảo hành cho web, lọc được theo giai đoạn.
  - **Nút [Tạo Rework]** (`POST /office/requests/:id/rework`):
    - Trước đây chỉ dùng được trong 3 ngày.
    - Nay dùng được suốt cả 2 giai đoạn; loại đơn bảo hành tự chọn theo giai đoạn.
- **Khác với tài liệu gốc:**
  - Không tạo bảng `warranties` riêng mà thêm cột vào `service_request`.
  - Giai đoạn hiện tại được tính khi đọc, không lưu sẵn vào DB.
  - Ngày dạng `YYYY-MM-DD`, không phải timestamp.
  - Tên hạng "Thành viên" giữ nguyên, không đổi thành "Đồng".
  - % giảm giá linh kiện theo hạng giữ nguyên.
- **Chi tiết đầy đủ:** `docs/FE_BAO_HANH_2_GIAI_DOAN_2026-11-26.md`.

## 2. Bảo hành linh kiện

**Lỗi cũ:** linh kiện không bao giờ có bảo hành. Code vẫn đúng, nguyên nhân là **thiếu số ngày bảo hành**:
- Danh mục vật tư kho để trống số ngày bảo hành, và không có API nào để nhập.
- Thợ bỏ trống số ngày bảo hành của linh kiện mua ngoài.

**Đã sửa:**

| API mới | Ai dùng | Làm gì |
|---|---|---|
| `GET /office/materials` | Văn phòng / quản lý | Danh sách vật tư kèm `warranty_days` |
| `PATCH /office/materials/:id/warranty` | ADMIN, MANAGER | Đặt số ngày bảo hành cho vật tư (`null` = vật tư tiêu hao) |
| `PUT /office/requests/:id/quotation-items/:itemId/warranty` | Văn phòng | Nhập bảo hành cho linh kiện mua ngoài sau khi thợ gắn ảnh hóa đơn; tự sinh mã `BHLK-<mã đơn>[-n]` |

- Chi tiết đơn có thêm cờ `warranty_entry_required` cho từng dòng báo giá, để web biết dòng nào đang chờ nhân viên nhập bảo hành.
- Danh sách vật tư trả về cho khách và thợ (`/customer/materials`, `/technician/jobs/materials`) có thêm `warranty_days`.
- Số ngày bảo hành của vật tư được **ghi cố định lúc thợ báo giá**. Đơn báo giá trước khi nhập số ngày sẽ không tự có bảo hành.
- **Chi tiết đầy đủ:** `docs/FE_BAO_HANH_LINH_KIEN_NHAN_VIEN_NHAP_2026-11-27.md`.

## 3. Đơn chưa có thợ

**Luật mới:**
- **Trước giờ hẹn:** giữ đơn chờ thợ. Văn phòng được báo `REQUEST_UNASSIGNED` để gán tay.
- **Tới giờ hẹn mà vẫn chưa có thợ:** **tự hủy như bình thường**, trả voucher, báo khách và văn phòng. Bỏ khoảng chờ thêm 1 ngày của bản 26/11.
- Cấu hình ở `scheduler.policy.js`, mục `unassignedCancelAfterHours`: `0` = hủy khi tới giờ hẹn (mặc định); số giờ = chờ thêm ngần ấy giờ; `null` = không tự hủy.

**Vì sao đơn không bắn được cho thợ:** đã chạy thử bằng code bắn đơn thật.

| Tình huống | Kết quả |
|---|---|
| Thợ đúng chuyên môn nhưng **không có ca làm** vào giờ hẹn | Không gán, thợ **không nhận được thông báo** (`NO_SHIFT`) |
| Quản lý tạo ca cho thợ | Gán ngay |
| Đơn có tọa độ nhà khách, thợ chưa gửi vị trí trong 30 phút | Không tự gán (`NO_LOCATION`), thợ vẫn được báo để tự nhận |

- **App đang bật chế độ thử:** `ALLOW_ALL_TIME_SLOTS = true` cho khách đặt giờ hẹn sát giờ hiện tại. Đơn chưa kịp có thợ đã tới giờ hẹn nên bị hủy sau vài chục giây. **Linh cần đặt `false`** để khách phải đặt trước 45 phút.
- **Xem vì sao một đơn chưa có thợ:** gọi `GET /office/requests/:id/candidates`. API trả từng thợ kèm lý do không được gán.

## 4. Database: chạy trên VPS trước khi deploy

Chạy phần **"Bảo hành 2 giai đoạn (26/11/2026)"** ở cuối `database/schema.sql`. Phần này chỉ thêm cột, ràng buộc và index, chạy lại nhiều lần vẫn an toàn:
- Thêm 4 cột vào `service_request`:
  - `membership_tier_code`
  - `membership_support_days`
  - `membership_support_end_date`
  - `warranty_kind`
- Thêm 2 ràng buộc kiểm tra và 1 index.
- Phần bảo hành linh kiện không cần sửa DB: cột `material.warranty_days` đã có từ trước.

## 5. File đã sửa

| Module | File | Chủ module | Loại sửa |
|---|---|---|---|
| Bảo hành đơn | `customer-requests/warranty-policy.js`, `customer-requests.service.js`, `customer-requests.mapper.js`, `customer-requests.repository.js` | Khánh | Luật 2 giai đoạn (chỉ đơn có dịch vụ bảo hành), gửi bảo hành chỉ gồm dịch vụ có bảo hành, thẻ bảo hành trong chi tiết đơn |
| Sổ thẻ bảo hành | `office-warranties/*` (module mới) | Khánh | `GET /office/warranties` |
| Vật tư | `materials/*` | Khánh | API nhập số ngày bảo hành |
| Hạng thành viên | `shared/constants/loyalty.js` | — | Số ngày hạng 30/60/90/120; thêm `tierByCode` |
| Tiền | `shared/pricing/bill.js`, `billing/billing.service.js`, `billing.repository.js` | — | Đơn `FOLLOW_UP_INSPECTION` tính như đơn ngoài bảo hành, miễn phí kiểm tra; payOS tự nghiệm thu mở giai đoạn 2. **Phần tiền là Mức 1 theo AGENTS.md: không thêm công thức mới, nhưng cần người duyệt** |
| Nghiệm thu | `office-records.service.js`, `office-records.repository.js` | **Nhật** | Ghi giai đoạn 2 khi PASSED (chỉ thêm) |
| Văn phòng | `office-requests.service.js` + repository, `office-reviews.service.js` + repository | **Nhật** | Rework theo giai đoạn; duyệt bảo hành xét giai đoạn 2 (chỉ thêm) |
| Bảo hành linh kiện | `material-warranties.*` (validator, repository, service, routes) | **Nhật** | API nhập bảo hành linh kiện mua ngoài (chỉ thêm) |
| Tự hủy đơn | `scheduler.policy.js`, `scheduler.service.js` | **Nhật** | Hủy khi tới giờ hẹn (bỏ chờ 24 giờ) |
| Việc của thợ | `technician-jobs.mapper.js`, `.repository.js`, `.service.js` | — | Thêm `warranty_kind`, `warranty_days` của vật tư |
| Chung | `db/sequelize.models.js`, `routes.js`, `database/schema.sql`, `.gitignore` | — | Cột mới, gắn route, cho phép commit tài liệu mới |

**Test:**
- **Thêm mới:** `dual-phase-warranty.test.js`, `part-warranty-entry.test.js`.
- **Sửa theo luật mới:** `customer-requests`, `repository-contract`, `app-config`, `scheduler`.
- **Giữ nguyên:** 2 test của Nhật là `e-warranty` (dịch vụ không bảo hành thì nghiệm thu không ghi gì) và `material-warranty`. Cả hai vẫn qua.

## 6. Kiểm thử

**Toàn bộ test backend** (27/11/2026, DB thử PostgreSQL 16 + Redis 7): **502 test, 493 qua.** 9 lỗi còn lại đều **không do đợt sửa này**:
- **6 file báo lỗi vì Node bị crash lúc thoát trên Windows** (`libuv`). Mọi ca test bên trong các file đó đều qua.
- **Mức trễ khớp app:** app đã bỏ hàm `slotEndTs`. Lỗi có từ trước.
- **`comboDiscount`:** nhãn "Combo" của backend khác "Gói gộp" của app. Lỗi có từ trước.
- **Test tích hợp tái khám:** test đặt lịch vào "hôm nay + 2 ngày", hôm chạy thì ngày đó rơi vào Chủ nhật (`NON_WORKING_DAY`). Lỗi do ngày chạy test.

Sau khi sửa "giai đoạn 2 chỉ cho đơn có dịch vụ bảo hành", đã chạy lại 7 file test liên quan (bảo hành 2 giai đoạn, bảo hành linh kiện, gửi bảo hành, đơn khách, scheduler): **57/57 qua**.

**Đã chạy thử trên DB thật** (dữ liệu giả, DB dùng một lần):
- Nghiệm thu PASSED ghi đúng cả giai đoạn 1 và giai đoạn 2.
- Sổ thẻ bảo hành lọc đúng theo 5 giai đoạn.
- Luồng báo giá → duyệt → gắn ảnh hóa đơn → văn phòng nhập bảo hành → nghiệm thu sinh đúng mã BHLK và đúng ngày.
- Bắn đơn khi thợ không có ca và khi có ca cho kết quả như bảng ở mục 3.
- Trong lúc chạy thử đã bắt được và sửa 1 lỗi ràng buộc DB (`BETWEEN` với giá trị NULL).

## 7. Việc của từng người

- **Nhật:**
  - Review các file của module mình (bảng mục 5).
  - Xem lại phần tiền của đơn `FOLLOW_UP_INSPECTION` (Mức 1).
- **Duy (web):**
  - Trang sổ thẻ bảo hành (`GET /office/warranties`).
  - Thẻ bảo hành 2 tầng trong chi tiết đơn.
  - Cột "Bảo hành (ngày)" ở trang vật tư.
  - Nút "Nhập bảo hành" cho dòng có `warranty_entry_required = true`.
- **Linh (app):**
  - Thẻ bảo hành 2 tầng, và hộp thoại gửi yêu cầu theo `warranty_kind`.
  - Đổi bảng hạng `TIERS` sang 30/60/90/120.
  - Đặt `ALLOW_ALL_TIME_SLOTS = false`.
  - App thợ: đơn `FOLLOW_UP_INSPECTION` cần sửa thì lập báo giá như đơn thường.
- **Quản lý:**
  - Tạo ca làm cho thợ.
  - Nhập số ngày bảo hành cho các vật tư cần bảo hành.
- **Người deploy:** chạy phần schema ở mục 4, rồi mới deploy backend.

## 8. Lưu ý / chưa làm

- **Linh kiện còn hạn nhưng giai đoạn 2 đã hết** (ví dụ linh kiện 180 ngày, hạng 30 ngày): khách không gửi yêu cầu qua app được nữa. Văn phòng phải tạo đơn thường rồi dùng "đổi linh kiện mới". Chưa sửa.
- **Bắn đơn chỉ chạy 1 lần lúc khách đặt.** Sau đó dù có thợ phù hợp (ví dụ vừa được tạo ca), đơn cũng không tự bắn lại. Đề xuất thêm job bắn lại định kỳ; phần này cần Nhật đồng ý vì là module điều phối.
- **Bản tối ưu tốc độ backend ngày 26/11** đang cất trong `stash@{0}`, chưa nằm trên nhánh nào.
