// Kết quả nội bộ: controller chuyển refresh token sang cookie; JSON công khai gồm access_token, expires_in và account.
// pair: cặp token vừa tạo { accessToken, refreshToken }; user: dòng tài khoản đọc từ DB;
// remaining: số giây nhóm phiên còn sống; accessSeconds: tuổi thọ access token (900 giây = 15 phút).
export function toSessionResult(pair, user, remaining, accessSeconds) {
  // ID thông thường trả Number; BIGINT vượt giới hạn an toàn giữ chuỗi để không mất chính xác.
  // numericId: thử đổi user_id (DB có thể trả chuỗi) sang số.
  const numericId = Number(user.user_id);
  // userId: số nếu an toàn, ngược lại giữ dạng chuỗi gốc để app nhận đúng id.
  const userId = Number.isSafeInteger(numericId) ? numericId : String(user.user_id);
  // Trả object kết quả; controller lấy ra phần nào gửi cho web/app.
  return {
    // access_token: JWT app gắn vào header "Authorization: Bearer ..." cho mọi API cần đăng nhập.
    access_token: pair.accessToken,
    // expires_in: số giây access token còn dùng được; không vượt quá thời gian còn lại của nhóm phiên.
    expires_in: Math.min(accessSeconds, remaining),
    // account: thông tin tối thiểu về người vừa đăng nhập để app hiển thị và chọn màn theo vai trò.
    account: {
      // user_id: id tài khoản (số hoặc chuỗi như đã xử lý ở trên).
      user_id: userId,
      // username: tên đăng nhập; thiếu thì trả chuỗi rỗng thay vì null.
      username: user.username || '',
      // email: email tài khoản; thiếu thì trả chuỗi rỗng.
      email: user.email || '',
      // role.role_code: mã vai trò (CUSTOMER, TECHNICIAN...); lấy từ chỗ nào có trong dữ liệu user.
      role: { role_code: user.role_code || user.role?.role_code || user.role },
    },
    // refreshToken: token dùng để xin access token mới; web cất vào cookie, app nhận trong body.
    refreshToken: pair.refreshToken,
    // refreshExpiresIn: số giây refresh token còn sống (thời gian còn lại của nhóm phiên).
    refreshExpiresIn: remaining,
  };
}
