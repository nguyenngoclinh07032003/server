// Nội dung thông báo về tài khoản (dùng chung cho /users và /admin/accounts, không lặp chuỗi ở hai nơi).
// Chỉ chứa tên vai trò / chức vụ, không đưa dữ liệu cá nhân vào thông báo.
// Object.freeze: khóa object để không nơi nào vô tình sửa mẫu thông báo khi chạy.
export const accountNotices = Object.freeze({
  // Tài khoản vừa được mở khóa.
  unlocked: () => ({
    // Loại thông báo và biểu tượng ổ khóa mở.
    type: 'ACCOUNT_UNLOCKED', icon: '🔓',
    // Tiêu đề hiển thị.
    title: 'Tài khoản của bạn đã được mở lại',
    // Nội dung hiển thị.
    body: 'Bạn có thể đăng nhập và sử dụng hệ thống như bình thường.',
  }),
  // Vai trò bị đổi; roleName = tên vai trò mới, positionCleared = chức vụ cũ có bị bỏ không.
  roleChanged: (roleName, positionCleared) => ({
    // Loại thông báo và biểu tượng người dùng.
    type: 'ACCOUNT_ROLE_CHANGED', icon: '👤',
    // Tiêu đề kèm tên vai trò mới.
    title: `Vai trò của bạn đã đổi thành ${roleName}`,
    // Nội dung nhắc đăng nhập lại; nếu chức vụ cũ bị bỏ thì nói thêm một câu.
    body: `Quyền truy cập đã thay đổi theo vai trò mới; vui lòng đăng nhập lại.${positionCleared ? ' Chức vụ cũ không thuộc vai trò mới nên đã được bỏ.' : ''}`,
  }),
  // Chức vụ bị đổi; positionName rỗng nghĩa là chức vụ bị bỏ.
  positionChanged: (positionName) => ({
    // Loại thông báo và biểu tượng.
    type: 'ACCOUNT_POSITION_CHANGED', icon: '👤',
    // Có tên chức vụ mới thì báo tên, không thì báo đã bỏ chức vụ.
    title: positionName ? `Chức vụ của bạn đã đổi thành ${positionName}` : 'Chức vụ của bạn đã được bỏ',
    // Nội dung hiển thị.
    body: 'Thông tin nhân sự của bạn vừa được quản trị viên cập nhật.',
  }),
  // Quản trị viên đặt lại mật khẩu.
  passwordReset: () => ({
    // Loại thông báo và biểu tượng chìa khóa.
    type: 'PASSWORD_RESET_BY_ADMIN', icon: '🔑',
    // Tiêu đề hiển thị.
    title: 'Mật khẩu của bạn đã được quản trị viên đặt lại',
    // Nội dung cảnh báo: phiên cũ đã bị đăng xuất, nếu không phải mình yêu cầu thì liên hệ ngay.
    body: 'Mọi phiên đăng nhập cũ đã bị đăng xuất. Nếu bạn không yêu cầu việc này, hãy liên hệ quản trị viên ngay.',
  }),
});
