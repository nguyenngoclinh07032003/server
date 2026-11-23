// nodemailer: thư viện gửi email qua máy chủ SMTP (vd. Gmail).
import nodemailer from 'nodemailer';
// env: cấu hình từ .env (SMTP_HOST, SMTP_USER, SMTP_PASS...); không ghi cứng mật khẩu trong code.
import { env } from '../../config/env.js';
// Logger chung để ghi kết quả gửi mail (không ghi email người nhận hay mã OTP).
import { logger } from './logger.js';

// log: logger con mang nhãn 'Mailer'.
const log = logger.child('Mailer');

// Escape dữ liệu người dùng trước khi chèn vào HTML email (tên có thể chứa thẻ/link giả mạo).
// Thay 5 ký tự đặc biệt của HTML (& < > " ') bằng dạng an toàn để trình đọc mail hiện như chữ thường.
const escapeHtml = (value) => String(value).replace(/[&<>"']/g,
  (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

// transporter: đối tượng kết nối SMTP, tạo một lần rồi dùng lại (null = chưa tạo).
let transporter = null;

// Lấy (hoặc tạo lần đầu) kết nối SMTP; trả null nếu chưa cấu hình tài khoản gửi mail.
function getTransporter() {
  // Đã tạo trước đó -> dùng lại.
  if (transporter) return transporter;

  // hasCredentials: true khi .env có đủ tài khoản và mật khẩu SMTP.
  const hasCredentials = Boolean(env.SMTP_USER && env.SMTP_PASS);
  // Thiếu thông tin -> không gửi được mail.
  if (!hasCredentials) {
    // Trả null để nơi gọi bỏ qua việc gửi.
    return null;
  }

  // Tạo kết nối có thể lỗi (cấu hình sai) -> bắt ở catch.
  try {
    // Tạo kết nối SMTP với các thông số dưới đây.
    transporter = nodemailer.createTransport({
      // host: máy chủ SMTP; không cấu hình thì mặc định Gmail.
      host: env.SMTP_HOST || 'smtp.gmail.com',
      // port: cổng SMTP; mặc định 587 (cổng gửi mail có STARTTLS).
      port: Number(env.SMTP_PORT) || 587,
      // secure: true = dùng TLS ngay từ đầu (thường đi với cổng 465).
      secure: Boolean(env.SMTP_SECURE),
      // Giữ kiểm tra chứng chỉ TLS mặc định để không lộ mật khẩu SMTP/mã OTP cho kẻ đứng giữa.
      // auth: tài khoản đăng nhập SMTP.
      auth: {
        // Tên đăng nhập (địa chỉ email gửi).
        user: env.SMTP_USER,
        // Mật khẩu (hoặc mật khẩu ứng dụng) của tài khoản gửi.
        pass: env.SMTP_PASS,
      },
    });
  } catch (err) {
    // Ghi cảnh báo (lỗi đã được logger che dữ liệu nhạy cảm).
    log.warn('Failed to create SMTP transporter', err);
    // Đặt lại null để lần sau thử tạo lại.
    transporter = null;
  }

  // Trả kết nối (hoặc null nếu tạo lỗi).
  return transporter;
}

// Tiêu đề mặc định trong thân email xác thực.
const verificationHeading = 'Xác thực địa chỉ Email';
// Đoạn giới thiệu mặc định (có thẻ <strong> do server viết sẵn, không phải dữ liệu người dùng).
const verificationIntro = 'Bạn vừa yêu cầu mã xác thực địa chỉ Email trên hệ thống <strong>HRMSS</strong>. Vui lòng nhập mã OTP gồm 6 chữ số dưới đây vào ứng dụng để hoàn tất:';

// Dựng nội dung HTML của email chứa mã OTP (dùng chung cho xác thực email và đặt lại mật khẩu).
export function buildVerificationEmailHtml({
  // Tên người nhận, để chào "Xin chào ...".
  fullName,
  // Mã OTP 6 chữ số hiển thị trong khung.
  otp,
  // Số phút mã còn hiệu lực (mặc định 5).
  expiresInMinutes = 5,
  // Tiêu đề trong thân email (mặc định "Xác thực địa chỉ Email").
  heading = verificationHeading,
  // Đoạn giới thiệu (mặc định của email xác thực).
  intro = verificationIntro,
}) {
  // name: tên đã bỏ khoảng trắng và escape HTML; rỗng thì gọi "Quý khách".
  const name = escapeHtml(String(fullName ?? '').trim() || 'Quý khách');
  // Trả chuỗi HTML: dấu ` ` cho phép viết chuỗi nhiều dòng, ${...} chèn giá trị vào; .trim() cuối cùng bỏ khoảng trắng thừa 2 đầu.
  // heading/intro là chữ do server tự viết; tên khách đã escape ở trên, OTP do server sinh.
  return `
<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Mã xác thực Email HRMSS</title>
</head>
<body style="margin: 0; padding: 0; background-color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #1e293b;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #f8fafc; padding: 32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" style="max-width: 560px; background-color: #ffffff; border-radius: 16px; border: 1px solid #e2e8f0; overflow: hidden; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.05);">
          <!-- Header -->
          <tr>
            <td style="background: linear-gradient(135deg, #1e3a8a 0%, #2563eb 100%); padding: 28px 32px; text-align: center;">
              <h1 style="margin: 0; color: #ffffff; font-size: 22px; font-weight: 800; letter-spacing: 0.5px;">HRMSS SYSTEM</h1>
              <p style="margin: 6px 0 0 0; color: #dbeafe; font-size: 13px;">Hệ thống Quản lý Dịch vụ Sửa chữa Thiết bị Tại nhà</p>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="padding: 32px 32px 24px 32px;">
              <h2 style="margin: 0 0 12px 0; color: #0f172a; font-size: 18px; font-weight: 700;">${heading}</h2>
              <p style="margin: 0 0 16px 0; font-size: 14.5px; line-height: 1.6; color: #334155;">
                Xin chào <strong>${name}</strong>,
              </p>
              <p style="margin: 0 0 24px 0; font-size: 14px; line-height: 1.6; color: #475569;">
                ${intro}
              </p>

              <!-- OTP Box -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-bottom: 24px;">
                <tr>
                  <td align="center" style="background: #fffbeb; border: 2px dashed #f59e0b; border-radius: 12px; padding: 20px 16px;">
                    <div style="font-size: 12px; font-weight: 700; color: #b45309; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 6px;">MÃ XÁC THỰC OTP</div>
                    <div style="font-family: 'Courier New', Courier, monospace; font-size: 34px; font-weight: 900; color: #d97706; letter-spacing: 10px; margin-left: 10px;">
                      ${otp}
                    </div>
                    <div style="font-size: 12.5px; color: #92400e; margin-top: 8px;">
                      ⏱ Hiệu lực trong <strong>${expiresInMinutes} phút</strong> (tối đa 5 lần thử)
                    </div>
                  </td>
                </tr>
              </table>

              <!-- Safety Alert -->
              <div style="background-color: #f1f5f9; border-left: 4px solid #3b82f6; border-radius: 6px; padding: 12px 16px; margin-bottom: 24px;">
                <p style="margin: 0; font-size: 12.5px; line-height: 1.5; color: #475569;">
                  🔒 <strong>Lưu ý bảo mật:</strong> Tuyệt đối không chia sẻ mã này cho bất kỳ ai, kể cả kỹ thuật viên hay nhân viên tổng đài HRMSS.
                </p>
              </div>

              <p style="margin: 0; font-size: 13px; color: #64748b; line-height: 1.5;">
                Nếu bạn không thực hiện yêu cầu này, vui lòng bỏ qua email hoặc thông báo ngay cho ban quản trị để bảo vệ an toàn tài khoản.
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 20px 32px; text-align: center;">
              <p style="margin: 0; font-size: 12px; color: #94a3b8; line-height: 1.6;">
                HRMSS &bull; Hệ thống Quản lý Dịch vụ Sửa chữa Thiết bị Tại nhà &bull; <a href="https://hrmss.cyou" style="color: #2563eb; text-decoration: none;">hrmss.cyou</a>
              </p>
              <p style="margin: 4px 0 0 0; font-size: 11px; color: #cbd5e1;">
                Email được gửi tự động, vui lòng không phản hồi trực tiếp.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
  `.trim();
}

/**
 * Gửi email xác thực chứa mã OTP 6 chữ số
 * @param {Object} params
 * @param {string} params.to - Địa chỉ email người nhận
 * @param {string} params.otp - Mã OTP 6 chữ số
 * @param {string} [params.fullName] - Tên người nhận
 */
export async function sendVerificationEmail({ to, otp, fullName = 'Quý khách' }) {
  // Giao cho hàm gửi chung; trả { sent, reason } để nơi gọi biết đã gửi được chưa.
  return deliverOtpEmail({
    // to: địa chỉ email người nhận.
    to,
    // subject: tiêu đề email, có sẵn mã OTP để người dùng nhìn thấy ngay ở thông báo.
    subject: `[HRMSS] Mã xác thực OTP của bạn là ${otp}`,
    // text: bản chữ thuần cho ứng dụng mail không hiển thị HTML.
    text: `Mã xác thực OTP của bạn trên hệ thống HRMSS là: ${otp}. Mã này có hiệu lực trong 5 phút. Vui lòng không chia sẻ cho bất kỳ ai.`,
    // html: bản HTML có trình bày đẹp (hiệu lực mặc định 5 phút).
    html: buildVerificationEmailHtml({ fullName, otp }),
  });
}

/**
 * Gửi email chứa mã OTP 6 chữ số để đặt lại mật khẩu (hiệu lực 10 phút).
 */
export async function sendPasswordResetEmail({ to, otp, fullName = 'Quý khách' }) {
  // Giao cho hàm gửi chung, trả { sent, reason }.
  return deliverOtpEmail({
    // Email người nhận.
    to,
    // Tiêu đề email (không đưa mã vào tiêu đề).
    subject: '[HRMSS] Mã đặt lại mật khẩu',
    // Bản chữ thuần, ghi rõ hiệu lực 10 phút.
    text: `Mã đặt lại mật khẩu HRMSS của bạn là: ${otp}. Mã có hiệu lực trong 10 phút. Nếu bạn không yêu cầu, hãy bỏ qua email này.`,
    // Bản HTML: dùng chung mẫu email OTP nhưng đổi thời hạn, tiêu đề và lời giới thiệu.
    html: buildVerificationEmailHtml({
      // Tên người nhận.
      fullName,
      // Mã OTP.
      otp,
      // Hiệu lực 10 phút (khác email xác thực là 5 phút).
      expiresInMinutes: 10,
      // Tiêu đề trong thân email.
      heading: 'Đặt lại mật khẩu',
      // Lời giới thiệu riêng cho đặt lại mật khẩu.
      intro: 'Bạn vừa yêu cầu đặt lại mật khẩu tài khoản trên hệ thống <strong>HRMSS</strong>. Nhập mã OTP gồm 6 chữ số dưới đây để đặt mật khẩu mới:',
    }),
  });
}

// Gửi email OTP qua SMTP; không ném lỗi mà trả { sent, reason } để nơi gọi tự quyết định.
// Không log email người nhận hay mã OTP; kết quả trả về cũng không chứa mã.
async function deliverOtpEmail({ to, subject, text, html }) {
  // mailTransporter: kết nối SMTP (null nếu chưa cấu hình).
  const mailTransporter = getTransporter();
  // Chưa cấu hình SMTP -> không gửi, chỉ ghi cảnh báo.
  if (!mailTransporter) {
    // Ghi log lý do (không kèm email/OTP).
    log.warn('SMTP not configured, skipping OTP email', { reason: 'NO_SMTP_CREDENTIALS' });
    // Báo cho nơi gọi biết chưa gửi được và vì sao.
    return { sent: false, reason: 'NO_SMTP_CREDENTIALS' };
  }
  // Gửi mail có thể lỗi (mạng, sai mật khẩu SMTP) -> bắt ở catch.
  try {
    // from: người gửi; ưu tiên SMTP_FROM trong .env, không có thì "HRMSS Support <email gửi>".
    const from = env.SMTP_FROM || `"HRMSS Support" <${env.SMTP_USER}>`;
    // Gửi email (chờ máy chủ SMTP nhận xong).
    await mailTransporter.sendMail({ from, to, subject, text, html });
    // Ghi log thành công (không kèm thông tin cá nhân).
    log.info('OTP email sent');
    // Báo đã gửi.
    return { sent: true };
  } catch (err) {
    // Ghi lỗi (logger tự che email/bí mật trong thông báo lỗi).
    log.error('Failed to send OTP email', err);
    // Báo gửi thất bại, không ném lỗi để luồng chính vẫn chạy tiếp.
    return { sent: false, reason: 'SEND_FAILED' };
  }
}

