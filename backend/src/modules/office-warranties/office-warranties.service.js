import { parseQuery } from '../../shared/utils/validation.js';
import { pageMeta } from '../../shared/utils/response.js';
import { toId } from '../../shared/utils/format.js';
import { vnYmd } from '../../shared/utils/vn-date.js';
import { warrantyInfo } from '../customer-requests/warranty-policy.js';
import { createOfficeWarrantiesRepository } from './office-warranties.repository.js';
import { warrantyListQuerySchema } from './office-warranties.validator.js';

// Một dòng sổ thẻ bảo hành: thông tin đơn + thẻ 2 giai đoạn (cùng dạng warranty trong GET /office/requests/:id).
export const toWarrantyListItem = (row, now = new Date()) => ({
  request_id: toId(row.request_id),
  request_code: row.request_code,
  request_status: row.request_status,
  customer_id: toId(row.customer_id),
  contact_name: row.contact_name_snapshot ?? null,
  contact_phone: row.contact_phone_snapshot ?? null,
  warranty: warrantyInfo(row, now),
});

// Sổ thẻ bảo hành điện tử cho văn phòng (tài liệu bảo hành 2 giai đoạn, mục 4.1): lọc theo giai đoạn, tìm theo mã / tên / SĐT.
// now: giờ hiện tại (test truyền giờ cố định); giai đoạn tính theo ngày VN.
export function createOfficeWarrantiesService({ repository = createOfficeWarrantiesRepository, now = () => new Date() } = {}) {
  return {
    async list(rawQuery) {
      const q = parseQuery(warrantyListQuerySchema, rawQuery);
      const at = now();
      const { rows, total } = await repository().list({ ...q, today: vnYmd(at) });
      return { items: rows.map((r) => toWarrantyListItem(r, at)), pagination: pageMeta(q, total) };
    },
  };
}
