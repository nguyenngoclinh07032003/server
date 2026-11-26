# App thợ: không gọi hóa đơn / ảnh của việc đã hủy (26/11/2026)

## Hiện tượng

App thợ (`app.hrmss.cyou`) liên tục báo lỗi 404 trong console, lặp lại mỗi khi nhận sự kiện realtime:

```
GET /api/v1/technician/jobs/1/bill      -> 404 JOB_NOT_FOUND     "Job not found."
GET /api/v1/uploads?request_id=5        -> 404 REQUEST_NOT_FOUND "Request not found."
```

Giao diện không hỏng (app đã `.catch`), nhưng mỗi lần tải lại dữ liệu sinh thêm request thừa.

## Nguyên nhân (phía app)

Thợ từng được giao đơn 5 (phân công `assignment_id = 1`), sau đó **phân công bị hủy** (trả việc / đổi thợ) — nằm ở tab **"Đã huỷ"**.
Đơn 5 vẫn đi tiếp tới bước thanh toán (thợ khác làm), nên app vẫn coi việc 1 là "cần xem hóa đơn" và gọi API cho nó.

Backend cố ý chặn — **không phải lỗi backend**:

| API | Trả 404 khi |
|---|---|
| `GET /technician/jobs/:id/bill` | phân công không thuộc thợ này **hoặc đã `CANCELLED`** |
| `GET /uploads?request_id=` (thợ) | thợ không có phân công `ACTIVE` / `ENDED` trên đơn đó |

## Cách sửa

Khi gom danh sách việc để lấy **hóa đơn** hoặc **ảnh**, bỏ qua việc có `assignment_status === 'CANCELLED'`.

`src/context/AppContext.js` (đoạn lấy hóa đơn, khoảng dòng 976–983):

```js
// Trước
.filter((j) => j.assignment_id && ['PENDING_PAYMENT', 'PARTIALLY_PAID_RECEIVABLE', 'PENDING_REVIEW'].includes(j.request?.request_status))

// Sau
.filter((j) => j.assignment_id && j.assignment_status !== 'CANCELLED'
  && ['PENDING_PAYMENT', 'PARTIALLY_PAID_RECEIVABLE', 'PENDING_REVIEW'].includes(j.request?.request_status))
```

Chỗ gọi `listRequestPhotos(requestId)` (`GET /uploads?request_id=`) cho thợ: thêm cùng điều kiện — chỉ gọi khi phân công của thợ trên đơn còn `ACTIVE` hoặc `ENDED`.
(Chỗ gọi này có trong bản web đang chạy, chưa có trong bản `appmobile` cũ trên máy BE.)

Nếu vẫn gọi trong trường hợp biên, coi `404 JOB_NOT_FOUND` / `REQUEST_NOT_FOUND` là **"không còn quyền xem"**, không ghi lỗi.

## Kiểm tra sau khi sửa

1. Đăng nhập thợ có ít nhất 1 việc ở tab "Đã huỷ" mà đơn đã sang bước thanh toán.
2. Mở DevTools → Console, chờ một sự kiện realtime (hoặc kéo làm mới).
3. Không còn request `/technician/jobs/<id>/bill` hay `/uploads?request_id=` của việc đã hủy.
