# App Thợ và App Khách — Xác nhận thợ đến nơi khi lỗi GPS

Các đường dẫn bên dưới dùng prefix `/api/v1` và header `Authorization: Bearer <access_token>`. Giữ nguyên kiểu ID API trả về, có thể là số hoặc chuỗi. Các timestamp dùng ISO 8601.

## App Thợ

1. Thợ bấm **Đang đến** qua `PATCH /technician/jobs/{assignmentId}/travel` như hiện tại. `assignmentId` là mã phân công lấy từ `job.assignment_id`.
2. Khi bấm **Đã đến nhà khách**, nếu lấy được vị trí hợp lệ, tiếp tục gọi `PATCH /technician/jobs/{assignmentId}/arrive` với `latitude`, `longitude` và `location_accuracy` nếu có. Nếu API trả `TOO_FAR_FROM_CUSTOMER`, hiển thị lỗi khoảng cách và cho thử lại khi đã đến địa chỉ.
3. Khi thiết bị báo không lấy được vị trí (GPS tắt, mất quyền vị trí hoặc hết thời gian chờ), hiện nút **Báo khách đã đến nơi**. Nút gọi `POST /technician/jobs/{assignmentId}/arrival-confirmation` với body rỗng.
4. Phản hồi HTTP 200, `code: ARRIVAL_CONFIRMATION_REQUESTED`, trả về `data.job`. Khi `arrival_confirmation_requested_at` có giá trị và `arrived_at` là `null`, hiện **Chờ khách xác nhận** và khóa nút gửi. Backend trả cùng yêu cầu nếu app gửi lại trong lúc chờ. Nếu lấy được GPS trở lại, thợ có thể hoàn tất qua nút **Đã đến nhà khách**.
5. Khi khách xác nhận, tải lại `GET /technician/jobs/{assignmentId}`. `data.job.arrived_at` có giá trị, `arrival_confirmation_requested_at` trở về `null`, `arrival_method` là `CUSTOMER_CONFIRMATION` và `check_in` là `null`. GPS check-in trả `arrival_method: "GPS"`. App dựa vào `arrived_at` và `visit.visit_status` để mở thao tác tiếp theo.

Việc gửi yêu cầu giữ nguyên trạng thái đơn và lượt đến. Khi xác nhận thợ chính, backend tự bắt đầu lượt đang `SCHEDULED` và chuyển đơn `ASSIGNED` hoặc `READY_FOR_REPAIR` sang `IN_PROGRESS`. Với thợ phụ, xác nhận chỉ ghi nhận thợ phụ đã đến. Nếu lượt vẫn `SCHEDULED`, thợ phụ chờ thợ chính bắt đầu lượt. Thời điểm backend ghi nhận khách xác nhận cũng là mốc áp dụng quy tắc trễ giờ hiện hành cho thợ chính.

## App Khách

Khi mở đơn hoặc bấm vào thông báo `TECH_ARRIVAL_CONFIRMATION_REQUESTED`, gọi `GET /customer/requests/{requestId}/tracking`. Dùng mảng `data.arrival_confirmation_requests` để hiện nút **Xác nhận thợ đã đến** cho từng phân công đang chờ. Có thể ghép `technician_id` với `data.technician` hoặc `data.support_technicians` để hiển thị đúng tên thợ.

```json
{
  "arrival_confirmation_requests": [
    {
      "assignment_id": 500,
      "technician_id": 30,
      "requested_at": "2026-12-07T02:30:00.000Z"
    }
  ]
}
```

Hiển thị lời nhắc **Chỉ xác nhận khi thợ đã có mặt**. Khi khách bấm xác nhận, gọi `PATCH /customer/requests/{requestId}/arrival-confirmation/{assignmentId}` với body rỗng. Lấy `assignmentId` từ đúng mục khách chọn trong mảng. Phản hồi HTTP 200 có dạng:

```json
{
  "success": true,
  "code": "ARRIVAL_CONFIRMED",
  "message": "Technician arrival confirmed.",
  "data": {
    "assignment_id": 500,
    "arrived_at": "2026-12-07T02:31:00.000Z"
  }
}
```

Tải lại tracking và chi tiết đơn sau khi xác nhận. Mảng rỗng nghĩa là hiện không có nút xác nhận. Với thợ chính, `data.journey.arrived_at` là mốc đến nơi. App có thể gửi lại cùng lệnh xác nhận khi mất phản hồi HTTP. Nếu xác nhận đã được lưu, backend trả lại cùng `arrived_at`.

## Đồng bộ và lỗi

- **Realtime:** App Khách nghe `notification:new` loại `TECH_ARRIVAL_CONFIRMATION_REQUESTED`. App Thợ nghe `notification:new` loại `TECH_ARRIVAL_CONFIRMED`. Mở màn hình đơn có thể đăng ký `request:subscribe` với `{ request_id }` và tải lại dữ liệu khi nhận `request:updated`. Dùng `request_id` trong thông báo để mở đúng đơn và tải lại API khi quay lại app hoặc kết nối lại.
- **409 `ALREADY_ARRIVED`, `ARRIVAL_CONFIRMATION_NOT_PENDING`, `JOB_NOT_ACTIVE` hoặc `INVALID_VISIT_STATE`:** Tải lại dữ liệu để cập nhật nút và trạng thái. Thông báo cũ có thể trỏ đến một yêu cầu đã hết hiệu lực vì GPS đã check-in, thợ đã trả việc hoặc đơn đã bị hủy.
- **409 `TRAVEL_NOT_STARTED`, `QUOTATION_PENDING` hoặc `QUOTATION_REVISION_PENDING`:** Hiển thị bước cần hoàn tất trước khi tiếp tục.
- **409 `CUSTOMER_ACCOUNT_REQUIRED`:** Báo cho thợ biết khách cần tài khoản app để xác nhận.
- **404 `JOB_NOT_FOUND` hoặc `REQUEST_NOT_FOUND`:** Tải lại danh sách công việc hoặc đơn. Chỉ thợ được giao mới gửi được và chỉ khách đứng tên đơn mới xác nhận được.

Backend cần áp dụng phần bổ sung cột `arrival_confirmation_requested_at` trong `database/schema.sql` trước khi bật hai màn hình.
