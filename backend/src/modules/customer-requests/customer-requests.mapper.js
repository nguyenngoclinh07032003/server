/**
 * MAPPER ZERO-LEAKAGE DTO CHO PHÂN HỆ YÊU CẦU SỬA CHỮA KHÁCH HÀNG (CUSTOMER REQUESTS)
 */

export const STATUS_DISPLAY_MAP = {
  RECEIVED: 'Chờ tiếp nhận',
  ASSIGNED: 'Đã phân công thợ',
  IN_PROGRESS: 'Đang thực hiện',
  DIAGNOSED_PENDING_QUOTATION: 'Chờ duyệt báo giá',
  READY_FOR_REPAIR: 'Đang sửa chữa',
  PENDING_REVIEW: 'Chờ phúc tra',
  READY_FOR_ACCEPTANCE: 'Chờ nghiệm thu',
  PENDING_PAYMENT: 'Chờ thanh toán',
  PARTIALLY_PAID_RECEIVABLE: 'Chờ thu nợ bổ sung',
  COMPLETED: 'Hoàn thành',
  CANCELLED_BY_CUSTOMER: 'Khách hàng đã hủy',
  CANCELLED_BY_STAFF: 'Tổng đài đã hủy',
};

const safeId = (val) => {
  if (val == null) return null;
  const num = Number(val);
  return Number.isSafeInteger(num) ? num : String(val);
};

const toIso = (date) => (date ? new Date(date).toISOString() : null);

export function toCustomerRequestSummary(row) {
  if (!row) return null;
  const items = row.items || [];
  const totalEstimatedPrice = items.reduce(
    (sum, it) => sum + (Number(it.selected_price) || 0),
    0
  );

  return {
    request_id: safeId(row.request_id),
    request_code: row.request_code,
    request_status: row.request_status,
    status_label: STATUS_DISPLAY_MAP[row.request_status] || row.request_status,
    problem_description: row.problem_description,
    address: {
      address_text: row.service_address_snapshot,
      contact_name: row.contact_name_snapshot,
      contact_phone: row.contact_phone_snapshot,
    },
    preferred_time: toIso(row.preferred_time),
    item_count: items.length,
    services_summary: items.map((it) => it.service_name_snapshot),
    total_estimated_price: totalEstimatedPrice.toFixed(2),
    created_at: toIso(row.created_at),
    updated_at: toIso(row.updated_at),
  };
}

export function toCustomerRequestDetail(row) {
  if (!row) return null;
  const summary = toCustomerRequestSummary(row);

  return {
    ...summary,
    items: (row.items || []).map((it) => ({
      request_service_id: safeId(it.request_service_id),
      service_id: safeId(it.service_id),
      service_name: it.service_name_snapshot,
      selected_price: Number(it.selected_price).toFixed(2),
      notes: it.notes,
    })),
    visits: (row.visits || []).map((v) => ({
      visit_id: safeId(v.visit_id),
      visit_number: safeId(v.visit_number),
      visit_status: v.visit_status,
      scheduled_start: toIso(v.scheduled_start),
      scheduled_end: toIso(v.scheduled_end),
      work_performed: v.work_performed,
    })),
    timeline: (row.status_history || []).map((h) => ({
      history_id: safeId(h.history_id),
      previous_status: h.previous_status,
      new_status: h.new_status,
      status_label: STATUS_DISPLAY_MAP[h.new_status] || h.new_status,
      reason: h.reason,
      changed_at: toIso(h.changed_at || h.created_at),
    })),
  };
}
