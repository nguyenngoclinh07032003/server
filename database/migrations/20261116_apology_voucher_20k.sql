-- Mẫu voucher xin lỗi 20.000đ khi thợ trả việc sát giờ hẹn (app: techPolicy.js assessCancelAfterAccept,
-- mức "near" -> XINLOI 20.000đ; mức "onway" vẫn dùng mẫu XINLOI 30.000đ có sẵn ở 20261110).
-- Backend phát mã vào ví khách: technician-jobs.service.js releaseJob (RELEASE_VOUCHER_PREFIX).
-- Chỉ thêm 1 dòng, không đổi dòng cũ. Chạy lại nhiều lần không lỗi (ON CONFLICT DO NOTHING trên code_prefix UNIQUE).
BEGIN;

INSERT INTO hrmss.voucher (voucher_source, voucher_code, code_prefix, label, discount_amount, min_order_amount)
VALUES ('APOLOGY', NULL, 'XINLOI20', 'Xin lỗi đổi thợ · giảm 20.000đ', 20000, 0)
ON CONFLICT DO NOTHING;

COMMIT;
