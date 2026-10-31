import { z } from "zod";
import { userIdSchema } from "./user-query.validator.js";

// Cho phép mobile app gửi ID dạng chuỗi ("1") hoặc số nguyên dương (1), chuẩn hóa về chuỗi.
const idInputSchema = z.preprocess(
  (val) => (typeof val === "number" && Number.isInteger(val) && val > 0 ? String(val) : val),
  userIdSchema,
);

// Thời điểm ISO 8601 hoặc chuỗi ngày giờ hợp lệ.
const isoDateTime = z
  .string()
  .datetime({ offset: true })
  .or(z.string().regex(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/));

// Dữ liệu tạo yêu cầu sửa chữa: chọn địa chỉ đã lưu hoặc nhập đủ địa chỉ mới.
export const createServiceRequestSchema = z
  .object({
    address_id: idInputSchema.optional(),
    service_address: z.string().trim().min(5).max(1000).optional(),
    contact_name: z.string().trim().min(1).max(200).optional(),
    contact_phone: z.string().trim().min(1).max(30).optional(),
    problem_description: z.string().trim().min(5).max(2000),
    preferred_time: isoDateTime.optional(),
    service_ids: z.array(idInputSchema).min(1, "Phải chọn ít nhất một dịch vụ.").max(20),
  })
  .strict()
  .refine(
    (data) =>
      Boolean(data.address_id) !==
      Boolean(data.service_address || data.contact_name || data.contact_phone),
    "Chọn address_id hoặc nhập địa chỉ mới, không dùng cả hai.",
  )
  .refine(
    (data) => Boolean(data.address_id) || Boolean(data.service_address && data.contact_name && data.contact_phone),
    "Địa chỉ mới cần đủ service_address, contact_name và contact_phone.",
  );

// Query lọc danh sách yêu cầu của khách hàng.
export const listServiceRequestQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(1000000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    status: z.string().trim().min(1).max(40).optional(),
  })
  .strict();

export const requestIdParamSchema = z
  .object({
    id: userIdSchema,
  })
  .strict();
