# Test API nhanh bằng Postman

1. Chạy API bằng Docker theo DEPLOY.md hoặc dùng `npm run dev` khi PostgreSQL/Redis local đã sẵn sàng.
2. Import `HRMSS-Auth.postman_collection.json` và `HRMSS-Local.postman_environment.json` trong thư mục này.
3. Chọn environment, kiểm tra `base_url` và `origin` khớp backend/.env. Điền mật khẩu ADMIN/CUSTOMER đang có; đặt `demo_password` hợp lệ. Điền thủ công `signup_username`, `signup_email` chưa tồn tại, `signup_full_name`, `signup_phone`, `signup_address`; đây là dữ liệu dùng để test Signup.
4. Run collection từ trên xuống, 1 iteration. Token/cookie được lưu tự động trong biến collection; cookie jar bị tắt để kiểm tra từng phiên riêng.

44 request gồm: signup, login/profile, ADMIN tạo 4 role nội bộ, refresh, hai thiết bị, logout/logout-all; lỗi 400/401/403/409 quan trọng và refresh reuse.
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
