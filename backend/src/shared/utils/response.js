import { asyncHandler } from './async-handler.js';

// Trả phản hồi thành công theo hợp đồng API thống nhất.
// Tham số thứ hai có giá trị mặc định: status 200, code 'OK', message 'Thành công.', data null.
export function success(res,{status=200,code='OK',message='Thành công.',data=null}={}) {
  return res.status(status).json({success:true,code,message,data});
}

// Handler route gọn: chạy run(req) rồi trả success với code / message / status cho sẵn.
export const ok = (code, message, run, status = 200) => asyncHandler(async (req, res) =>
  success(res, { status, code, message, data: await run(req) }));

// Phần pagination thống nhất cho mọi danh sách: { page, limit, total, totalPages }; totalPages luôn >= 1 (rỗng vẫn là trang 1).
// query: object đã parse có page / limit (vd. từ pageFields); total: tổng số dòng.
export const pageMeta = ({ page, limit }, total) => ({
  page, limit, total: Number(total), totalPages: Math.max(1, Math.ceil(Number(total) / limit)),
});
