import { z } from "zod";
import { userIdSchema } from "./user-query.validator.js";

// Dùng chung cho mọi ID BIGINT trên URL (giữ dạng chuỗi để không mất độ chính xác).
export const idParamSchema = z.object({ id: userIdSchema }).strict();
export const addressIdParamSchema = idParamSchema;

// Dữ liệu tạo sổ địa chỉ mới cho khách hàng.
export const createServiceAddressSchema = z
  .object({
    address_text: z.string().trim().min(5).max(1000),
    contact_name: z.string().trim().min(1).max(200).optional(),
    contact_phone: z.string().trim().min(1).max(30).optional(),
    is_default: z.boolean().default(false),
  })
  .strict();

// Dữ liệu cập nhật sổ địa chỉ; phải có ít nhất một trường.
export const updateServiceAddressSchema = z
  .object({
    address_text: z.string().trim().min(5).max(1000).optional(),
    contact_name: z.string().trim().min(1).max(200).nullable().optional(),
    contact_phone: z.string().trim().min(1).max(30).nullable().optional(),
    is_default: z.boolean().optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, "Phải cung cấp ít nhất một trường để cập nhật.");

// Khách hàng hủy yêu cầu: bắt buộc nêu lý do để lưu lịch sử trạng thái.
export const cancelRequestSchema = z
  .object({ reason: z.string().trim().min(3).max(1000) })
  .strict();

// Khách hàng chấp nhận/từ chối báo giá; từ chối bắt buộc có lý do.
export const quotationDecisionSchema = z
  .object({
    decision: z.enum(["APPROVED", "REJECTED"]),
    rejection_reason: z.string().trim().min(3).max(1000).optional(),
  })
  .strict()
  .refine((data) => data.decision === "APPROVED" || Boolean(data.rejection_reason), {
    path: ["rejection_reason"],
    message: "Phải nêu lý do khi từ chối báo giá.",
  })
  .refine((data) => data.decision === "REJECTED" || data.rejection_reason === undefined, {
    path: ["rejection_reason"],
    message: "Chỉ gửi lý do khi từ chối báo giá.",
  });

// Phân trang dùng chung cho lịch sử dịch vụ.
export const pageQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(1000000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();
