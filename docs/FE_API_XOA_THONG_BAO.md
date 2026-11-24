# API xóa thông báo — hướng dẫn cho FE Web và Mobile

Base URL: `/api/v1`

Các endpoint bên dưới yêu cầu người dùng đăng nhập bằng Bearer token. Server lấy chủ sở hữu thông báo từ token; FE không gửi `user_id` hay `recipient_id`.

## Envelope response

Phản hồi thành công theo dạng chung:

```json
{
  "success": true,
  "code": "NOTIFICATION_DELETED",
  "message": "Notification deleted.",
  "data": {}
}
```

Lỗi có dạng `{ success: false, code, message, errors?, data: null }`.

## Xóa một thông báo

```http
DELETE /api/v1/notifications/:id
Authorization: Bearer <access_token>
```

Ví dụ:

```http
DELETE /api/v1/notifications/123
```

Response `200 NOTIFICATION_DELETED`:

```json
{
  "success": true,
  "code": "NOTIFICATION_DELETED",
  "message": "Notification deleted.",
  "data": {
    "notification_id": 123,
    "deleted": true,
    "unread_count": 2
  }
}
```

`unread_count` là tổng số thông báo chưa đọc còn lại của người dùng sau khi xóa.

## Xóa các thông báo đã đọc

> Dùng cho nút **“Xóa đã đọc”** ở hộp thông báo web. Thao tác chỉ xóa thông báo đã đọc của người đang đăng nhập; thông báo chưa đọc được giữ nguyên.

```http
DELETE /api/v1/notifications/read
Authorization: Bearer <access_token>
```

Response `200 NOTIFICATIONS_READ_DELETED`:

```json
{
  "success": true,
  "code": "NOTIFICATIONS_READ_DELETED",
  "message": "Read notifications deleted.",
  "data": {
    "deleted": 5,
    "unread_count": 2
  }
}
```

`deleted` là số dòng đã xóa; nếu không có thông báo đã đọc, giá trị là `0`.

## Xóa toàn bộ thông báo của tôi

> Dùng cho thao tác **“Dọn sạch”** trên app. Endpoint chỉ xóa thông báo thuộc tài khoản đang đăng nhập.

```http
DELETE /api/v1/notifications
Authorization: Bearer <access_token>
```

Response `200 NOTIFICATIONS_DELETED`:

```json
{
  "success": true,
  "code": "NOTIFICATIONS_DELETED",
  "message": "Notifications deleted.",
  "data": {
    "deleted": 7,
    "unread_count": 0
  }
}
```

## Mã lỗi

| HTTP | `code` | Ý nghĩa / cách xử lý |
|---|---|---|
| `400` | `VALIDATION_ERROR` | ID không phải số nguyên dương hợp lệ. |
| `401` | `UNAUTHENTICATED` | Token thiếu, sai hoặc hết hạn; xử lý phiên đăng nhập theo luồng hiện tại. |
| `404` | `NOTIFICATION_NOT_FOUND` | Thông báo không tồn tại hoặc thuộc tài khoản khác. Xóa khỏi danh sách local nếu item đã được làm mới và không còn tồn tại. |

Server cố ý trả cùng `404` cho ID không tồn tại và ID của người khác để không tiết lộ thông báo của tài khoản khác.

## Gợi ý cập nhật giao diện

- Khi xóa một thông báo thành công, bỏ item tương ứng khỏi danh sách; cập nhật badge chưa đọc bằng `data.unread_count`.
- Khi xóa thông báo đã đọc, bỏ các item đã đọc khỏi danh sách đang hiển thị và giữ nguyên item chưa đọc.
- Khi xóa toàn bộ, làm rỗng danh sách thông báo và đặt badge chưa đọc về `0`.
- Chỉ cập nhật giao diện sau phản hồi thành công (hoặc hoàn tác nếu dùng optimistic update). Khi lỗi mạng/server, giữ item để người dùng có thể thử lại.
- Danh sách có phân trang: sau khi xóa, có thể gọi lại `GET /notifications` để đồng bộ `items`, `pagination.total` và `unread_count`.
- Nếu một thẻ mobile đang gộp nhiều thông báo của cùng đơn, xóa từng thông báo bằng `notification_id` tương ứng; không dùng ID local của thẻ gộp làm `:id`.

API đọc và đánh dấu đã đọc hiện có:

- `GET /api/v1/notifications?unread_only=false&page=1&limit=20`
- `PATCH /api/v1/notifications/:id/read`
- `PATCH /api/v1/notifications/read-all`
