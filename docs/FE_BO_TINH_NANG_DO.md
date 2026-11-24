# BE gỡ tính năng ghi chỉ số đo — việc FE cần cập nhật

## Thay đổi từ BE

BE bỏ hoàn toàn việc cấu hình và lưu số đo trên checklist thi công. Hai trường `measures` và `measurements` sẽ không còn trong response, request hoặc database sau khi chạy migration `database/DROP_procedure_measurement_fields.sql`.

Checklist vẫn giữ các phần: `items`, trạng thái bước, ghi chú, ảnh minh chứng và tiến độ hoàn thành.

## FE cần cập nhật

1. Xóa ô nhập số đo (ví dụ Điện áp, áp suất gas, nhiệt độ gió, dòng điện) khỏi màn checklist.
2. Xóa dòng trạng thái “có chỉ số đo” nếu đang hiển thị trên thẻ bước.
3. Không đọc `step.measures` / `step.measurements` từ response.
4. Không gửi trường `measurements` khi cập nhật bước: body còn trường này sẽ bị **400 `VALIDATION_ERROR`** (`Unrecognized key(s) in object: 'measurements'`).
5. Bỏ xử lý lỗi `MEASUREMENTS_REQUIRED`; đặt `DONE` chỉ còn các điều kiện: bước bắt buộc không được `SKIPPED`, `checked_items` (nếu gửi) phải nằm trong `items` của bước — không bắt tick đủ, và có ảnh nếu bước `require_photo`.

## API sau khi cập nhật

`GET /api/v1/customer/services/:id/procedure` trả các bước có dạng:

```json
{
  "step_no": 1,
  "title": "Kiểm tra, xác định sự cố",
  "items": ["Ngắt nguồn khu vực cần kiểm tra", "Xác định điểm sự cố"],
  "require_photo": true,
  "is_required": true
}
```

`GET /api/v1/technician/jobs/:id/procedure` và các response `job.procedure` dùng cùng cấu trúc bước, bổ sung các trường trạng thái:

```json
{
  "step_id": 123,
  "step_no": 1,
  "title": "Kiểm tra, xác định sự cố",
  "items": ["Ngắt nguồn khu vực cần kiểm tra", "Xác định điểm sự cố"],
  "require_photo": true,
  "is_required": true,
  "status": "PENDING",
  "checked_items": [],
  "note": null,
  "done_at": null,
  "photo_ids": []
}
```

Cập nhật bước vẫn dùng:

```http
PATCH /api/v1/technician/jobs/:id/procedure/:stepId
```

```json
{
  "status": "DONE",
  "checked_items": ["Ngắt nguồn khu vực cần kiểm tra", "Xác định điểm sự cố"],
  "photo_ids": [456],
  "note": "Đã kiểm tra và ghi nhận hiện trạng."
}
```

`checked_items`, `photo_ids`, `note` vẫn là tùy chọn theo quy tắc bước hiện tại. Không gửi `measurements`; schema request không còn nhận trường này (gửi lên → 400 `VALIDATION_ERROR`). Nếu bước yêu cầu ảnh, vẫn phải gửi ảnh trước khi đặt `status: "DONE"`.

## Triển khai

- Cập nhật FE để bỏ UI và payload đo.
- Deploy BE mới.
- Chạy `database/DROP_procedure_measurement_fields.sql` trên DB. Migration xóa các cột `measures` / `measurements` cùng dữ liệu đo đã lưu; không thể khôi phục dữ liệu đó sau khi commit.
- Sau migration, kiểm tra response procedure không còn `measures` hoặc `measurements`.
