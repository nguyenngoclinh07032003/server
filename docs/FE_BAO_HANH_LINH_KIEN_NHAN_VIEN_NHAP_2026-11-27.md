# Bảo hành linh kiện: quản lý nhập số ngày cho vật tư kho, văn phòng nhập cho linh kiện mua ngoài (27/11/2026)

Dành cho: Duy (web văn phòng / quản lý), Linh (app). **App và web cũ vẫn chạy**: chỉ thêm API và trường mới.

## 1. Vì sao trước đây linh kiện không có bảo hành

Bảo hành linh kiện chỉ được tạo khi dòng báo giá **có số ngày bảo hành**:

| Linh kiện | Số ngày lấy từ | Trước 27/11 |
|---|---|---|
| Vật tư kho HRMSS (`material_id`) | Danh mục vật tư `material.warranty_days` | Cả danh mục đều trống, **không có API nào để nhập** → không bao giờ có bảo hành |
| Mua ngoài (`external_purchase`) | Thợ nhập lúc báo giá | Thợ bỏ trống → không có bảo hành, không có mã BHLK |

Đã chạy lại cả luồng trên DB thử (thợ báo giá → khách duyệt → nghiệm thu): khi có số ngày thì bảo hành được tạo, kích hoạt và sinh mã đúng. Lỗi chỉ là thiếu số ngày.

## 2. Quản lý nhập số ngày bảo hành cho vật tư kho (web: trang Vật tư)

| API | Quyền | Ghi chú |
|---|---|---|
| `GET /office/materials?q=` | `service.read` / `service.manage` / việc văn phòng | Danh sách vật tư, có `warranty_days` |
| `PATCH /office/materials/:id/warranty` | `service.manage` (ADMIN, MANAGER) | Body `{ "warranty_days": 180 }`, gửi `null` nghĩa là vật tư tiêu hao, không bảo hành |

- Số ngày hợp lệ: số nguyên từ 1 đến 3650. Sai thì trả 400 `VALIDATION_ERROR`; vật tư không tồn tại thì 404 `MATERIAL_NOT_FOUND`.
- Kết quả: `{ "material": { "material_id", "material_name", "unit_of_measure", "unit_price", "warranty_days" } }`.
- Số ngày được **chụp lúc thợ báo giá**. Đổi số ngày sau đó không làm thay đổi các đơn đã báo giá.
- `GET /customer/materials` và `GET /technician/jobs/materials` cũng trả thêm `warranty_days`. App có thể hiện "BH 180 ngày" khi thợ chọn vật tư; việc này không bắt buộc.

**Web cần làm:** thêm cột "Bảo hành (ngày)" vào trang vật tư, kèm ô sửa gọi `PATCH`.

## 3. Văn phòng nhập bảo hành linh kiện mua ngoài (web: chi tiết đơn)

`PUT /office/requests/:id/quotation-items/:itemId/warranty`. Quyền `request.read.all` hoặc `request.manage`, giống quyền đổi linh kiện hoặc hủy bảo hành.

```json
{ "warranty_days": 180, "external_warranty_code": "HANG-123", "serial_number": "SN-1" }
```

- `warranty_days` bắt buộc, từ 1 đến 3650. Hai ô mã bảo hành hãng và số serial không bắt buộc: không gửi thì giữ nguyên, gửi `null` thì xóa.
- Chỉ nhập được khi dòng báo giá **là linh kiện mua ngoài**, thợ **đã gắn ảnh hóa đơn** và báo giá **khách đã duyệt**. Thiếu điều kiện nào thì trả 409, xem bảng dưới.
- **Dòng chưa có bảo hành** (thợ bỏ trống số ngày): tạo mới và tự sinh mã `BHLK-<mã đơn>[-n]`.
- **Dòng đã có bảo hành** (thợ nhập lúc báo giá): sửa số ngày, mã hãng, serial; chưa có mã BHLK thì sinh thêm.
- **Ngày hiệu lực:**
  - Đơn chưa nghiệm thu: bảo hành ở trạng thái `PENDING`, biên bản nghiệm thu PASSED sẽ kích hoạt như mọi linh kiện khác.
  - Đơn đã nghiệm thu: bảo hành chạy ngay, tính từ ngày nghiệm thu (bắt đầu ngay ngày nghiệm thu từ 01/12/2026).
  - Bảo hành đang chạy mà sửa số ngày: giữ ngày bắt đầu, tính lại ngày hết hạn.
- Kết quả: `{ "material_warranty": { ...giống quotations[].items[].warranties[] }, "created": true | false }`.

| Mã lỗi | Khi nào |
|---|---|
| 404 `QUOTATION_ITEM_NOT_FOUND` | Dòng báo giá không thuộc đơn này |
| 409 `NOT_EXTERNAL_PURCHASE` | Dòng là vật tư kho; số ngày lấy theo danh mục (mục 2) |
| 409 `RECEIPT_REQUIRED` | Thợ chưa gắn ảnh hóa đơn |
| 409 `QUOTATION_NOT_APPROVED` | Khách chưa duyệt báo giá có dòng này |
| 409 `MATERIAL_WARRANTY_REPLACEMENT` | Dòng đã đổi linh kiện mới theo bảo hành; muốn sửa thì hủy dòng đó (`.../void`) |

**Cờ cho web:** trong `GET /office/requests/:id`, mỗi dòng `quotations[].items[]` có thêm `warranty_entry_required`.
- `true` khi dòng là linh kiện mua ngoài, đã có ảnh hóa đơn, báo giá đã duyệt nhưng chưa có bảo hành đang mở.
- Danh sách đơn không tải bảo hành nên trả `null`.

**Web cần làm:** ở chi tiết đơn, những dòng `warranty_entry_required = true` thì hiện nút **"Nhập bảo hành"**:
- Xem ảnh hóa đơn: `GET /uploads/:receipt_attachment_id`.
- Form gồm số ngày, mã bảo hành hãng, serial, rồi gọi `PUT`.
- Dòng đã có bảo hành cũng dùng được nút này để sửa.

## 4. App

- Không bắt buộc sửa gì. Bảo hành nhân viên vừa nhập hiện ngay trong `GET /customer/requests/:id` (`quotations[].items[].warranties[]`).
- Nên làm thêm: hiện `warranty_days` của vật tư khi thợ chọn vật tư kho, để thợ biết món đó có bảo hành.
