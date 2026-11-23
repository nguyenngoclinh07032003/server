import { createBillingOps } from '../billing/billing.service.js';
import { createBillingRepository } from '../billing/billing.repository.js';
import { notifier as defaultNotifier } from '../notifications/notifications.notifier.js';
import { createOfficeRequestsRepository } from './office-requests.repository.js';

// Đơn văn phòng còn hủy được: chưa bắt đầu sửa theo báo giá đã duyệt (thợ có thể đang tới / đang kiểm tra).
export const STAFF_CANCELLABLE_STATUSES = Object.freeze([
  'RECEIVED', 'ASSIGNED', 'IN_PROGRESS', 'DIAGNOSED_PENDING_QUOTATION', 'WARRANTY_PENDING', 'OUT_OF_WARRANTY',
]);

// Hủy đơn phía nhà cung cấp (văn phòng bấm hủy hoặc tác vụ định kỳ), chạy trong transaction của nơi gọi:
// báo thợ (trước khi đóng phân công), hủy đơn, trả voucher về ví, báo khách.
export function createRequestLifecycleOps(client, {
  repository = createOfficeRequestsRepository,
  billing = (c) => createBillingOps(createBillingRepository(c)),
  notifier = defaultNotifier,
} = {}) {
  const repo = repository(client);
  const notify = notifier(client);
  return {
    // Hủy một đơn đã khóa sẵn. by = null nghĩa là hệ thống hủy; customerBody thay nội dung báo khách (mặc định "Lý do: ...").
    // Lưu ý: nơi gọi phải khóa đơn và kiểm tra trạng thái được hủy trước; trả { voucher_returned }.
    async cancelByStaff(request, { by = null, reason, customerBody = null }) {
      const code = request.request_code;
      await notify.requestTechnicians(request.request_id, {
        type: 'REQUEST_CANCELLED', icon: '✖️', title: `Đơn ${code} đã bị hủy`, body: reason.slice(0, 200),
      });
      await repo.cancelByStaff({ requestId: request.request_id, from: request.request_status, changedBy: by, reason });
      const voucherReturned = await billing(client).releaseWalletVoucher(request.request_id);
      await notify.requestCustomer(request.request_id, {
        type: 'REQUEST_CANCELLED_BY_STAFF', icon: '✖️', title: `Đơn ${code} đã bị hủy`,
        body: (customerBody ?? `Lý do: ${reason}`).slice(0, 500),
      });
      return { voucher_returned: voucherReturned };
    },
  };
}
