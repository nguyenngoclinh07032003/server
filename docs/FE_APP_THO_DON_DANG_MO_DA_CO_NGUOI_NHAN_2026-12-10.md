# App thợ: đơn đang mở đã có người nhận (10/12/2026)

**Phạm vi:** chỉ sửa app thợ. Backend không thay đổi.

## Vấn đề

Thợ thấy đơn ở màn **Đơn đang mở** (`GET /technician/jobs/open-requests`). Trong lúc màn đó đang mở, đơn có thể không còn nhận được nữa:

- thợ khác đã bấm nhận trước;
- văn phòng đã gán thợ cho đơn;
- đơn đã bị hủy (văn phòng hủy, hoặc hệ thống tự hủy khi tới giờ hẹn mà chưa có thợ).

Backend không đẩy sự kiện nào khi những việc trên xảy ra, nên danh sách trên máy thợ vẫn còn đơn đó. Thợ bấm **Nhận** thì nhận lỗi.

Dữ liệu vẫn đúng: backend khóa đơn khi nhận nên không bao giờ có hai thợ cùng nhận một đơn. Lỗi chỉ nằm ở hiển thị.

## Phản hồi của backend

`POST /technician/jobs/open-requests/:id/accept`

```json
HTTP 409
{
  "success": false,
  "code": "REQUEST_NOT_AVAILABLE",
  "message": "The request is no longer awaiting acceptance or has already been accepted by a technician.",
  "data": null
}
```

## App cần làm

1. Khi nhận `409` với `code === 'REQUEST_NOT_AVAILABLE'`:
   - hiện toast: **"Đơn đã có thợ khác nhận hoặc đã bị hủy"**;
   - bỏ đơn đó khỏi danh sách đang hiển thị, hoặc gọi lại `GET /technician/jobs/open-requests`;
   - không hiện popup lỗi chung và không chuyển sang màn chi tiết việc.
2. Tải lại danh sách đơn đang mở khi:
   - mở màn **Đơn đang mở**;
   - app quay lại foreground (`AppState` chuyển sang `active`);
   - người dùng kéo để làm mới.

Các mã 409 khác của API này (`TOO_MANY_ACTIVE_JOBS`, `TIME_CONFLICT`, `NO_SHIFT`, `TOO_FAR`, …) giữ nguyên cách xử lý hiện tại.

## Kiểm thử

| # | Bước | Kết quả mong đợi |
|---|---|---|
| 1 | Hai máy thợ cùng mở **Đơn đang mở** và thấy cùng một đơn. Máy A bấm **Nhận**. | Máy A nhận thành công. |
| 2 | Máy B bấm **Nhận** đơn đó. | Hiện toast "Đơn đã có thợ khác nhận hoặc đã bị hủy". Đơn biến mất khỏi danh sách. Không có popup lỗi. |
| 3 | Văn phòng hủy một đơn đang mở. Thợ bấm **Nhận** đơn đó. | Giống bước 2. |
| 4 | Thợ để app chạy nền. Đơn được thợ khác nhận. Thợ mở lại app. | Danh sách đã tải lại và không còn đơn đó. |
