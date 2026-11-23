// Tên ngân hàng theo mã BIN NAPAS (VietQR) để app hiện "MB Bank · HRMSS · 0123..." ở màn QR.
// payOS chỉ trả BIN (bin) của tài khoản nhận tiền, không trả tên ngân hàng. Chỉ liệt kê ngân hàng phổ biến;
// BIN không có trong bảng -> null (app tự hiện tên chủ tài khoản + số tài khoản như trước).
// BANK_NAMES: bảng tra "mã BIN -> tên ngân hàng". Object.freeze khóa bảng lại, không đoạn code nào sửa nhầm được.
const BANK_NAMES = Object.freeze({
  970436: 'Vietcombank',
  970415: 'VietinBank',
  970418: 'BIDV',
  970405: 'Agribank',
  970422: 'MB Bank',
  970407: 'Techcombank',
  970416: 'ACB',
  970432: 'VPBank',
  970423: 'TPBank',
  970403: 'Sacombank',
  970437: 'HDBank',
  970441: 'VIB',
  970443: 'SHB',
  970431: 'Eximbank',
  970426: 'MSB',
  970448: 'OCB',
  970440: 'SeABank',
  970449: 'LPBank',
  970428: 'Nam A Bank',
  970412: 'PVcomBank',
  970425: 'ABBANK',
  970454: 'BVBank',
});

/** BIN (chuỗi hoặc số) -> tên ngân hàng, không biết -> null. */
// String(bin ?? '').trim(): đổi BIN (số hay chuỗi, có thể thừa khoảng trắng) thành chuỗi gọn để tra bảng.
// Không có trong bảng -> ?? null trả null; billing.service dùng hàm này để điền bank_name ở màn QR của app.
export const bankNameOf = (bin) => BANK_NAMES[String(bin ?? '').trim()] ?? null;
