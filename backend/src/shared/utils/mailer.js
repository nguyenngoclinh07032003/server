import nodemailer from 'nodemailer';
import { env } from '../../config/env.js';
import { logger } from './logger.js';

// log: logger con mang nhãn 'Mailer'.
const log = logger.child('Mailer');

// Escape dữ liệu người dùng trước khi chèn vào HTML email (tên có thể chứa thẻ/link giả mạo).
// Thay 5 ký tự đặc biệt của HTML (& < > " ') bằng dạng an toàn để trình đọc mail hiện như chữ thường.
const escapeHtml = (value) => String(value).replace(/[&<>"']/g,
  (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

// transporter: đối tượng kết nối SMTP, tạo một lần rồi dùng lại (null = chưa tạo).
let transporter = null;

// Tạo SMTP transporter một lần rồi dùng lại; thiếu SMTP_USER/SMTP_PASS hoặc tạo lỗi -> null (không gửi mail).
function getTransporter() {
  if (transporter) return transporter;

  const hasCredentials = Boolean(env.SMTP_USER && env.SMTP_PASS);
  if (!hasCredentials) {
    return null;
  }

  try {
    transporter = nodemailer.createTransport({
      host: env.SMTP_HOST || 'smtp.gmail.com',
      port: Number(env.SMTP_PORT) || 587,
      secure: Boolean(env.SMTP_SECURE),
      // Giữ kiểm tra chứng chỉ TLS mặc định để không lộ mật khẩu SMTP/mã OTP cho kẻ đứng giữa.
      auth: {
        user: env.SMTP_USER,
        pass: env.SMTP_PASS,
      },
      // API gửi OTP chờ kết quả gửi: SMTP treo thì báo lỗi sau vài giây thay vì giữ request
      // tới mặc định của Nodemailer (kết nối 2 phút, socket 10 phút).
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
  } catch (err) {
    log.warn('Failed to create SMTP transporter', err);
    transporter = null;
  }

  return transporter;
}

// Tiêu đề mặc định trong thân email xác thực.
const verificationHeading = 'Xác thực địa chỉ Email';
// Đoạn giới thiệu mặc định (có thẻ <strong> do server viết sẵn, không phải dữ liệu người dùng).
const verificationIntro = 'Bạn vừa yêu cầu mã xác thực địa chỉ Email trên hệ thống <strong>HRMSS</strong>. Vui lòng nhập mã OTP gồm 6 chữ số dưới đây vào ứng dụng để hoàn tất:';

// Dựng HTML email chứa mã OTP (dùng chung cho xác thực email và đặt lại mật khẩu).
// Lưu ý: chỉ fullName được escape; heading/intro/otp chèn nguyên văn nên chỉ truyền chuỗi do server soạn.
export function buildVerificationEmailHtml({
  fullName,
  otp,
  expiresInMinutes = 5,
  heading = verificationHeading,
  intro = verificationIntro,
}) {
  const name = escapeHtml(String(fullName ?? '').trim() || 'Quý khách');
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
  return deliverOtpEmail({
    to,
    subject: `[HRMSS] Mã xác thực OTP của bạn là ${otp}`,
    text: `Mã xác thực OTP của bạn trên hệ thống HRMSS là: ${otp}. Mã này có hiệu lực trong 5 phút. Vui lòng không chia sẻ cho bất kỳ ai.`,
    html: buildVerificationEmailHtml({ fullName, otp }),
  });
}

/**
 * Gửi email chứa mã OTP 6 chữ số để đặt lại mật khẩu (hiệu lực 10 phút).
 */
export async function sendPasswordResetEmail({ to, otp, fullName = 'Quý khách' }) {
  return deliverOtpEmail({
    to,
    subject: '[HRMSS] Mã đặt lại mật khẩu',
    text: `Mã đặt lại mật khẩu HRMSS của bạn là: ${otp}. Mã có hiệu lực trong 10 phút. Nếu bạn không yêu cầu, hãy bỏ qua email này.`,
    html: buildVerificationEmailHtml({
      fullName,
      otp,
      expiresInMinutes: 10,
      heading: 'Đặt lại mật khẩu',
      intro: 'Bạn vừa yêu cầu đặt lại mật khẩu tài khoản trên hệ thống <strong>HRMSS</strong>. Nhập mã OTP gồm 6 chữ số dưới đây để đặt mật khẩu mới:',
    }),
  });
}

// Gửi email OTP qua SMTP tới đúng địa chỉ `to` của tài khoản (Gmail, Outlook hay tên miền bất kỳ);
// không ném lỗi mà trả { sent, reason } để nơi gọi tự quyết định.
// sent: true = máy chủ SMTP đã nhận thư; không bảo đảm hộp thư đích không lọc vào spam / từ chối sau đó.
// Không log email người nhận hay mã OTP; kết quả trả về cũng không chứa mã.
async function deliverOtpEmail({ to, subject, text, html }) {
  const mailTransporter = getTransporter();
  if (!mailTransporter) {
    log.warn('SMTP not configured, skipping OTP email', { reason: 'NO_SMTP_CREDENTIALS' });
    return { sent: false, reason: 'NO_SMTP_CREDENTIALS' };
  }
  try {
    const from = env.SMTP_FROM || `"HRMSS Support" <${env.SMTP_USER}>`;
    await mailTransporter.sendMail({ from, to, subject, text, html });
    log.info('OTP email sent');
    return { sent: true };
  } catch (err) {
    // Chỉ ghi mã lỗi (vd. EAUTH + 535 = sai tài khoản/mật khẩu SMTP; ECONNECTION / ETIMEDOUT = không kết nối được),
    // không ghi nguyên văn phản hồi của máy chủ mail: có nhà cung cấp in kèm tên đăng nhập SMTP trong đó.
    log.error('Failed to send OTP email', {
      reason: 'SEND_FAILED', code: err?.code, responseCode: err?.responseCode, command: err?.command,
    });
    return { sent: false, reason: 'SEND_FAILED' };
  }
}

