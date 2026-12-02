# Test API nhanh bằng Postman

1. Chạy API bằng Docker theo DEPLOY.md hoặc dùng `npm run dev` khi PostgreSQL/Redis local đã sẵn sàng.
2. Import `HRMSS-Auth.postman_collection.json` và `HRMSS-Local.postman_environment.json` trong thư mục này.
3. Chọn environment, kiểm tra `base_url` và `origin` khớp backend/.env. Điền mật khẩu ADMIN/CUSTOMER đang có; đặt `demo_password` hợp lệ. Điền thủ công `signup_username`, `signup_email` chưa tồn tại, `signup_full_name`, `signup_phone`, `signup_address`; đây là dữ liệu dùng để test Signup.
4. Run collection từ trên xuống, 1 iteration. Token/cookie được lưu tự động trong biến collection; cookie jar bị tắt để kiểm tra từng phiên riêng.

44 request gồm: signup, login/profile, ADMIN tạo 4 role nội bộ, refresh, hai thiết bị, logout/logout-all; lỗi 400/401/403/409 quan trọng và refresh reuse.
Refresh reuse (folder refresh, bước 05–06): server có ân hạn `REFRESH_REUSE_GRACE_SECONDS` (mặc định 30 giây), nên khi Runner chạy liền mạch bước 05 nhận **200** (cặp token mới, không thu hồi) và bước 06 nhận 200; quá ân hạn hoặc server chạy với `REFRESH_REUSE_GRACE_SECONDS=0` thì bước 05 nhận **401** (thu hồi cả nhóm) và bước 06 nhận 401 — cả hai đều PASS. Muốn demo phát hiện replay: chạy server với `REFRESH_REUSE_GRACE_SECONDS=0` (chỉ môi trường demo/test). Biến collection `refresh_reuse_grace_seconds` (mặc định 30) phải khớp cấu hình server.
Khóa tài khoản, hết hạn token, 429 và Redis lỗi kiểm tra bằng `npm run test:full`, không cần sửa DB/Redis thủ công để demo.

Collection tạo 1 CUSTOMER theo các biến signup_* bạn nhập và 4 tài khoản nội bộ có tên `demo_<run_id>_*`; chạy thủ công sẽ giữ chúng trong DB vì chưa có API xóa. Dùng DB demo hoặc dọn đúng các tài khoản này sau buổi test. Logout-all ADMIN sẽ đăng xuất các phiên ADMIN đang dùng khác.
Chạy lại sớm nhiều lần có thể bị rate limit 429. Không export collection/environment sau khi chạy nếu còn token/mật khẩu; xóa biến runtime trước khi chia sẻ.

Log hiện trong terminal: tìm theo `sessionRef`. `LOG_LEVEL=debug` hiển thị thêm các hàm service được gọi.

Login/refresh chỉ trả data gồm access_token (JWT), expires_in (giây) và account (user_id, username, email, role.role_code). Không trả permissions/hồ sơ hoặc meta/requestId. Refresh token chỉ nằm trong cookie HttpOnly. GET /auth/me trả account + profile + permissions. GET /auth/profile chỉ trả object profile đầy đủ qua mapper. Cả hai dùng Bearer của chính user.
Để thử hai khách hàng: tự đăng ký hai tài khoản với username/email khác nhau, login từng tài khoản rồi gọi profile bằng token tương ứng. Không có dữ liệu hay mật khẩu demo từ máy cũ được sao chép sang.
Logger hiển thị giờ Việt Nam (+07:00). Body Signup dùng biến để bạn tự nhập; riêng request kiểm tra 409 cố ý gửi lại dữ liệu vừa đăng ký.

Quản trị dịch vụ có collection riêng `HRMSS-Services.postman_collection.json` (20 request), dùng chung environment trên; cần DB tạo từ `database/schema.sql` + `database/seed.sql` và ít nhất một dịch vụ công khai. Collection kiểm tra 401/403, lọc/phân trang/tìm kiếm, tạo, trùng tên 409, giá âm 400, danh mục không tồn tại 404, cập nhật và bật/tắt. Mỗi lần chạy tạo 1 dịch vụ `Dịch vụ demo <run_id>`; không có API xóa cứng nên hãy tắt hoặc dọn thủ công sau buổi test.

Folder 03b kiểm tra danh sách/lọc, vai trò, chi tiết và khóa/mở TECHNICIAN demo vừa tạo; không thay đổi trạng thái ADMIN hoặc CUSTOMER có sẵn.

GET /auth/me trả đầy đủ account và profile theo public mapper, kèm permissions hiện tại. Account có email, username, trạng thái, role đầy đủ và timestamps; profile có họ tên, điện thoại, địa chỉ, avatar và timestamps. Dữ liệu hồ sơ chưa có giữ null. Không trả token hoặc requestId ở /me.

GET /auth/profile trả data trực tiếp là profile: user_id, full_name, phone, address, ava_storage_reference, created_at, updated_at. Không có account/role/permissions. Nếu chưa có user_information thì data=null. Collection có hai request Profile riêng cho ADMIN và CUSTOMER.

## Insomnia E2E App trên VPS (2026-11-11)

Collection `HRMSS-App-2026-11-11.insomnia.json` dành cho VPS `https://server.hrmss.cyou/api/v1`; không đổi sang localhost. Trước khi chạy Collection Runner, xác nhận đủ các điều kiện:

- [ ] Module dispatch đã deploy và DB `hrmss` đã chạy `APPLY_PHAN_22_dispatch.sql` (PHẦN 23 trong `schema.sql`). Xác nhận bằng `GET /technician/profile` có `data.is_accepting_jobs`.
- [ ] Bản 12/11 (thanh toán trước nghiệm thu, văn phòng, tác vụ định kỳ): DB đã chạy PHẦN 24 (`APPLY_PHAN_24_request_lifecycle.sql`) TRƯỚC khi deploy. Nộp biên bản đơn A giờ trả `completion.request_status = PENDING_PAYMENT` (đơn 0đ: `READY_FOR_ACCEPTANCE`), không còn `PENDING_REVIEW`. Tác vụ định kỳ có thể tự hủy đơn test đã quá giờ hẹn mà chưa có thợ: đặt giờ hẹn trong tương lai.
- [ ] Tài khoản `tech01` có `employee_code` đã cấu hình qua web admin. Gán biến Base `technician_code` đúng giá trị đó (ví dụ `TECH01`), để đơn A/C ưu tiên đúng thợ test.
- [ ] Private environment `Credentials - điền trên máy` có `staff_identifier` và `staff_password` của tài khoản OFFICE_STAFF hoặc MANAGER có quyền `request.manage`.
- [ ] CUSTOMER, CUSTOMER thứ hai và TECHNICIAN dùng được trên VPS; thợ `tech01` chuyên môn Điện tử, dịch vụ 122 còn hoạt động; `inspection_fee` bằng cấu hình VPS.
- [ ] Collection đang dùng Base URL VPS, `checkin_radius_m` đúng cấu hình, và chạy ngay sau login để token không hết hạn.

Nếu thiếu bất kỳ điều kiện deploy, mã nhân viên hoặc tài khoản staff nào ở trên, dừng trước khi tạo đơn. Thiếu `employee_code` có thể khiến hệ thống giao đơn A/C cho thợ thật. Nhập thông tin đăng nhập chỉ trong private environment; không đưa mật khẩu vào file export hay chat.

### Luồng dispatch

Folder 00 đăng nhập CUSTOMER, CUSTOMER thứ hai, TECHNICIAN và STAFF; lưu token, kiểm tra `GET /technician/profile`, rồi bật nhận việc cho tech01. Đơn A và C gửi `preferred_technician_code`, xác nhận auto-assignment, lấy job từ `GET /technician/jobs?status=ACTIVE` và không gọi API nhận đơn trong chợ việc. Folder 05 kiểm tra đơn A không nằm trong chợ, STAFF xem candidates, TECHNICIAN bị từ chối 403, gán lại cùng thợ báo `ALREADY_ASSIGNED`, và sau khi tech01 bắt đầu di chuyển thì đổi thợ báo `CANNOT_REASSIGN`. Folder 07 tắt nhận việc, tạo đơn D ở khung giờ khác, kiểm tra tech01 không nhận đơn; nếu đơn mở ra chợ thì thử nhận và mong `NOT_ACCEPTING_JOBS`, sau đó khách hủy ngay. Availability được bật lại ngay trong folder 07 và có bước bật lại dự phòng đầu folder 08.

Mọi đơn test mang nhãn `[TEST {{run_id}}]`. Lưu `run_id` và request IDs A/B/C/D từ request cuối để đối chiếu. Folder 08 xóa địa chỉ test qua API. Agent không chạy SQL cleanup trên `hrmss`; người dùng tự chạy `DON_DU_LIEU_TEST_INSOMNIA.sql` sau khi kiểm tra. Không `DELETE` trực tiếp các bảng nhật ký `repair_progress_update` hoặc `loyalty_point_transaction`: trigger chặn thao tác; xử lý theo khóa ngoại/`SET NULL` như cleanup script quy định.

Ảnh upload trong các bước quy trình cần chọn fixture trong Insomnia nếu đường dẫn file không còn hợp lệ; agent không đọc/chọn ảnh thay bạn. Nếu có lỗi, lưu response cùng header `X-Request-Id`.

## Insomnia luồng đơn 12/11 (thanh toán trước nghiệm thu, linh kiện mua ngoài, văn phòng)

Collection `HRMSS-Order-Lifecycle-2026-11-12.insomnia.json` (58 request, 102 test), base URL VPS. Chỉ chạy **sau khi** deploy bản 12/11 và DB `hrmss` đã có schema PHẦN 24 + 25.

Điều kiện: environment private `Credentials - điền trên máy` có CUSTOMER, CUSTOMER thứ hai, TECHNICIAN, STAFF (`request.manage`); biến Base `technician_code` = `employee_code` của thợ test (mặc định `TECH01`) để mọi đơn test được gán cho thợ test; thợ test không có việc khác trong khoảng +3h đến +2 ngày (trùng giờ thì không tự gán được). Ảnh mẫu `insomnia-fixtures/photo.jpg` dùng chung với collection 11/11.

| Folder | Kiểm tra |
|---|---|
| 00 | run_id, giờ hẹn tương đối, đăng nhập 4 vai trò, bật nhận việc, địa chỉ test |
| 01 | Đặt đơn A (dịch vụ 122) tự gán; đổi giờ khi thợ chưa xuất phát giữ thợ; `CANNOT_EDIT` khi đổi thợ chỉ định; giờ mới < 1 giờ → 400; gửi lại form không đổi thợ vẫn sửa được |
| 02 | Thợ xuất phát → khách đổi lịch `CANNOT_EDIT`; check-in; dòng `LABOR` mua ngoài → 400; báo giá phát sinh linh kiện mua ngoài 150.000; gắn biên lai trước khi duyệt → `QUOTATION_NOT_APPROVED`; khách thấy dòng mua ngoài và duyệt |
| 03 | 3 bước quy trình; nộp biên bản thiếu biên lai → `RECEIPT_REQUIRED`; gắn biên lai; văn phòng xem ảnh, khách khác → 404; nộp biên bản → `PENDING_PAYMENT` |
| 04 | Hóa đơn = tiền dịch vụ + 150.000; nghiệm thu khi chưa trả → `PAYMENT_REQUIRED`; khách trả tiền mặt → `READY_FOR_ACCEPTANCE`; nghiệm thu → `COMPLETED` |
| 05 | Đơn khắc phục `KP-…` cử lại thợ cũ; tạo trùng → `WARRANTY_ALREADY_OPEN`; khách thấy đơn KP; văn phòng hủy KP; hủy đơn đã xong → `CANNOT_CANCEL` |
| 06 | Đơn tổng đài: khách mới (tạo hồ sơ không tài khoản), gọi lần 2 bằng SĐT `+84` dùng lại hồ sơ; thiếu khách → 400; thợ gọi API văn phòng → 403; lọc HOTLINE + tìm SĐT; hủy 2 đơn |
| 07 | Tìm đơn A theo mã ở tab COMPLETED; tab CANCELLED + REWORK; tab sai → 400; chi tiết có biên lai; văn phòng xem `/notifications` |
| 08 | Bật lại nhận việc, xóa địa chỉ test, ghi `run_id` |

Điều kiện riêng trên VPS: tech01 phải có `employee_code` (đặt ở web admin) và khớp `technician_code`, nếu không đơn test có thể được giao cho thợ thật. Collection 11/11 cũng đã chạy lại xanh 191/191 trên DB tạm (thêm biến `step_ids_json` bị thiếu). Đã chạy xanh 102/102 trước khi deploy trên BE chạy ở máy (DB tạm `hrmss_test_<hex>` trên Postgres VPS, Redis cục bộ, ảnh lưu giả). Dọn dữ liệu sau khi chạy trên VPS: `DON_DU_LIEU_TEST_INSOMNIA_12-11.sql` (thư mục `HRMSS_2026-11-12` trên Desktop), dọn được cả đơn của collection 11/11; người dùng tự chạy trên `hrmss`. Tác vụ định kỳ (tự hủy, nhắc, cảnh báo trễ) phụ thuộc thời gian thật nên không nằm trong collection; đã kiểm bằng unit test và E2E.

## Insomnia: toàn bộ endpoint (2026-11-17)

`HRMSS-All-Endpoints-2026-11-17.insomnia.json`: 183 request trong 24 thư mục theo phân hệ, phủ đủ 178 endpoint `/api/v1` đang có trong router (không gồm alias cũ `/customer-requests`, `/management/*`, `/admin/services*`). File được sinh từ router Express thật; body JSON đã kiểm tra bằng đúng schema Zod của server.

1. Import file vào Insomnia (cần bản có script, v9 trở lên), chọn sub environment `VPS` hoặc `Local`.
2. Điền `*_identifier` / `*_password` của 5 vai trò trong Base Environment, chạy thư mục `00 - Đăng nhập & phiên`: token lưu vào `token_ADMIN`, `token_MANAGER`, `token_STAFF`, `token_TECH`, `token_CUSTOMER`.
3. ID (`request_id`, `job_id`, `service_id`, `address_id`...) lấy từ request tạo / danh sách rồi điền vào môi trường; một số request tạo mới tự lưu ID. Giờ hẹn khi đặt đơn tự đặt là 9:00 sáng mai (giờ VN).
4. `/auth/refresh`, `/auth/logout*` cần biến `origin` thuộc `CORS_ORIGIN` của server. Webhook payOS gửi tay luôn 401 (thiếu chữ ký HMAC của `data`) — chỉ để kiểm tra chặn chữ ký sai.

Request có ghi "CẨN THẬN" sẽ xóa dữ liệu thật. Không export lại file sau khi đã điền mật khẩu / token.
