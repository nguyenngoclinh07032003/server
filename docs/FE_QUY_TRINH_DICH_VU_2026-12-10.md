# Quy trình mẫu (checklist) của dịch vụ — API cho web admin (10/12/2026)

Trước đây chỉ có API **xem** quy trình mẫu; không có cách nào để quản lý tạo các bước cho dịch vụ mới (UAT SC-75). Nay có thêm API **ghi**.

## Ghi: `PUT /api/v1/services/:id/procedure`

Cũng mount ở `/management/services/:id/procedure` và `/admin/services/:id/procedure`. Cần quyền `service.manage`, cùng quyền với tạo/sửa dịch vụ. Dịch vụ đang ẩn cũng ghi được.

API **thay toàn bộ** quy trình: gửi cả danh sách bước theo đúng thứ tự muốn lưu. `step_no` do server tự đánh số 1, 2, 3… theo thứ tự trong mảng. Gửi `steps: []` để xóa quy trình.

```json
{
  "steps": [
    { "title": "Kiểm tra máy", "items": ["Hỏi tình trạng", "Chụp tem máy"], "require_photo": true },
    { "title": "Vệ sinh dàn lạnh", "is_required": false },
    { "title": "Chạy thử" }
  ]
}
```

| Trường | Kiểu | Ràng buộc | Mặc định |
|---|---|---|---|
| `steps` | mảng | 0–30 bước | bắt buộc |
| `title` | chuỗi | 1–200 ký tự (đã cắt khoảng trắng) | bắt buộc |
| `items` | mảng chuỗi | 0–30 mục, mỗi mục 1–200 ký tự | `[]` |
| `require_photo` | boolean | bắt buộc có ảnh khi thợ hoàn thành bước | `false` |
| `is_required` | boolean | `false` = thợ được bỏ qua (SKIPPED) | `true` |

Không nhận trường lạ.

Kết quả 200, code `SERVICE_PROCEDURE_UPDATED`, có cùng dạng với API xem:

```json
{ "service_id": 1, "steps": [ { "step_no": 1, "title": "Kiểm tra máy", "items": ["Hỏi tình trạng", "Chụp tem máy"], "require_photo": true, "is_required": true } ] }
```

Lỗi:
- 400 `VALIDATION_ERROR`: ID hoặc dữ liệu sai.
- 401: chưa đăng nhập.
- 403: thiếu `service.manage`.
- 404 `SERVICE_NOT_FOUND`.

## Xem

- Màn quản trị: `GET /api/v1/services/:id/procedure` (cũng có ở `/management/...`, `/admin/...`), cần `service.read` hoặc `service.manage`. Trả `{ service_id, steps }`, code `SERVICE_PROCEDURE_RETRIEVED`, xem được cả dịch vụ đang ẩn. Lỗi: 401, 403, 404 `SERVICE_NOT_FOUND`.
- Khách: `GET /api/v1/customer/services/:id/procedure` (công khai), chỉ trả dịch vụ đang bật; dịch vụ ẩn trả 404.

## Ảnh hưởng tới đơn

Khi khách đặt đơn, server chụp lại quy trình vào đơn (bảng `request_procedure_step`). Vì vậy sửa quy trình mẫu chỉ áp dụng cho **đơn đặt sau đó**. Đơn cũ giữ nguyên các bước đã chụp.
