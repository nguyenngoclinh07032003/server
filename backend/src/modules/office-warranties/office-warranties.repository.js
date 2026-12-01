import { QueryTypes } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';
import { likePattern } from '../../shared/utils/sql-like.js';

// Ngày bắt đầu thẻ bảo hành: của giai đoạn 1; dịch vụ không bảo hành thì suy từ giai đoạn 2 (hết hạn − số ngày hạng),
// cùng quy tắc với warranty-policy.warrantyPhases. Đoạn SQL cố định, không ghép dữ liệu người dùng.
const START = 'COALESCE(r.warranty_start_date, r.membership_support_end_date - r.membership_support_days)';
const LAST_END = 'GREATEST(r.warranty_end_date, r.membership_support_end_date)';

// Điều kiện lọc theo giai đoạn hiện tại (:today = ngày VN 'YYYY-MM-DD'); khớp warranty-policy.warrantyPhases.
const PHASE_WHERE = Object.freeze({
  ALL: 'TRUE',
  PENDING: `${START} > CAST(:today AS date)`,
  FREE_WARRANTY: `r.warranty_start_date <= CAST(:today AS date) AND r.warranty_end_date >= CAST(:today AS date)`,
  MEMBERSHIP_SUPPORT: `${START} <= CAST(:today AS date)
    AND (r.warranty_end_date IS NULL OR r.warranty_end_date < CAST(:today AS date))
    AND r.membership_support_end_date >= CAST(:today AS date)`,
  EXPIRED: `${LAST_END} < CAST(:today AS date)`,
});

// Sổ thẻ bảo hành cho văn phòng: các đơn thường đã có hạn bảo hành (giai đoạn 1 hoặc 2). Chỉ SQL, không nghiệp vụ.
export function createOfficeWarrantiesRepository(context) {
  const { options, database } = ormContext(context);
  const select = (sql, replacements) => database.query(sql, { ...options, replacements, type: QueryTypes.SELECT });

  return {
    // Một trang thẻ bảo hành, mới nghiệm thu trước; trả { rows, total }.
    async list({ phase = 'ALL', search, today, page, limit }) {
      const rows = await select(`
        SELECT r.request_id, r.request_code, r.request_type, r.request_status, r.customer_id,
               r.contact_name_snapshot, r.contact_phone_snapshot,
               r.warranty_days, r.warranty_start_date, r.warranty_end_date,
               r.membership_tier_code, r.membership_support_days, r.membership_support_end_date,
               COUNT(*) OVER () AS total_count
        FROM hrmss.service_request r
        WHERE r.request_type = 'STANDARD'
          -- Chỉ đơn có dịch vụ bảo hành (đặc tả 01/12/2026): đơn vệ sinh / bơm ga không vào sổ, kể cả đơn cũ đã lỡ ghi ngày.
          AND r.warranty_days > 0
          AND (r.warranty_end_date IS NOT NULL OR r.membership_support_end_date IS NOT NULL)
          AND (${PHASE_WHERE[phase] ?? PHASE_WHERE.ALL})
          AND (CAST(:like AS text) IS NULL OR r.request_code ILIKE :like
               OR r.contact_name_snapshot ILIKE :like OR r.contact_phone_snapshot ILIKE :like)
        ORDER BY ${START} DESC, r.request_id DESC
        LIMIT :limit OFFSET :offset`, {
        today, like: search ? likePattern(search) : null, limit, offset: (page - 1) * limit,
      });
      return { rows, total: rows.length ? Number(rows[0].total_count) : 0 };
    },
  };
}
