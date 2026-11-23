// Nội dung thông báo về tài khoản (dùng chung cho /users và /admin/accounts, không lặp chuỗi ở hai nơi).
// Chỉ chứa tên vai trò / chức vụ, không đưa dữ liệu cá nhân vào thông báo.
// Object.freeze: khóa object để không nơi nào vô tình sửa mẫu thông báo khi chạy.
export const accountNotices = Object.freeze({
  unlocked: () => ({
    type: 'ACCOUNT_UNLOCKED', icon: '🔓',
    title: 'Tài khoản của bạn đã được mở lại',
    body: 'Bạn có thể đăng nhập và sử dụng hệ thống như bình thường.',
  }),
  // positionCleared = true: chức vụ cũ bị bỏ vì không thuộc vai trò mới.
  roleChanged: (roleName, positionCleared) => ({
    type: 'ACCOUNT_ROLE_CHANGED', icon: '👤',
    title: `Vai trò của bạn đã đổi thành ${roleName}`,
    body: `Quyền truy cập đã thay đổi theo vai trò mới; vui lòng đăng nhập lại.${positionCleared ? ' Chức vụ cũ không thuộc vai trò mới nên đã được bỏ.' : ''}`,
  }),
  // positionName rỗng = chức vụ đã bị bỏ.
  positionChanged: (positionName) => ({
    type: 'ACCOUNT_POSITION_CHANGED', icon: '👤',
    title: positionName ? `Chức vụ của bạn đã đổi thành ${positionName}` : 'Chức vụ của bạn đã được bỏ',
    body: 'Thông tin nhân sự của bạn vừa được quản trị viên cập nhật.',
  }),
  passwordReset: () => ({
    type: 'PASSWORD_RESET_BY_ADMIN', icon: '🔑',
    title: 'Mật khẩu của bạn đã được quản trị viên đặt lại',
    body: 'Mọi phiên đăng nhập cũ đã bị đăng xuất. Nếu bạn không yêu cầu việc này, hãy liên hệ quản trị viên ngay.',
  }),
});
