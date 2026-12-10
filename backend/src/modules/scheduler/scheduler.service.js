import { withTransaction } from '../../db/transaction.js';
import { logger } from '../../shared/utils/logger.js';
import { vnParts } from '../../shared/utils/vn-date.js';
import { notifier as defaultNotifier } from '../notifications/notifications.notifier.js';
import { createOfficeRequestsRepository } from '../office-requests/office-requests.repository.js';
import { createRequestLifecycleOps } from '../office-requests/request-lifecycle.js';
import { createSchedulerRepository } from './scheduler.repository.js';
import { createSchedulerLock } from './scheduler-lock.repository.js';
import { SCHEDULER_POLICY } from './scheduler.policy.js';
import { createBillingService } from '../billing/billing.service.js';

// log: logger con gắn nhãn 'Scheduler' để lọc log của tác vụ định kỳ.
const log = logger.child('Scheduler');

// Tác vụ định kỳ của luồng đơn: báo văn phòng đơn chưa có thợ, tự hủy đơn chưa có thợ khi đã quá giờ hẹn (27/11/2026),
// nhắc / hết hạn báo giá, cảnh báo thợ chưa xuất phát khi tới giờ hẹn, đối soát link payOS còn chờ,
// nhắc hạn bảo hành. Hệ thống ghi lịch sử với changed_by = NULL.
export function createSchedulerService({
  transaction = withTransaction,
  repository = createSchedulerRepository,
  requests = createOfficeRequestsRepository,
  lifecycle = (client) => createRequestLifecycleOps(client),
  notifier = defaultNotifier,
  policy = SCHEDULER_POLICY,
  // Dịch vụ thanh toán (quét link payOS còn chờ); tạo khi cần lần đầu. Test truyền bản giả.
  payments = null,
} = {}) {
  let billing = payments;
  // Gửi thông báo cho mọi tài khoản ACTIVE có request.manage (văn phòng), trong cùng transaction.
  const office = async (client, n, requestId) => {
    await notifier(client).users(await repository(client).officeStaffIds(), n, requestId);
  };

  // Mỗi mục một transaction riêng: một đơn lỗi không chặn các đơn khác; lỗi ghi log, lượt sau thử lại.
  // work trả truthy = đã xử lý (đếm + log.operation sau commit); falsy = bỏ qua (đã bị lượt khác nhận / đổi trạng thái).
  async function each(label, table, rows, work) {
    let done = 0;
    for (const row of rows) {
      try {
        if (await transaction((client) => work(client, row))) {
          done += 1;
          log.operation('UPDATE', table, { action: label.replace(/ /g, '_'), ...row });
        }
      } catch (error) {
        log.error(`Scheduler ${label} failed`, error);
      }
    }
    return done;
  }

  // Hủy đơn (đã khóa dòng, kiểm tra lại trạng thái trong transaction).
  // guard: điều kiện phụ đọc lại SAU khi khóa đơn (ví dụ báo giá vẫn còn chờ duyệt).
  async function cancel(client, requestId, { expect, guard, reason, customerBody, officeTitle }) {
    const request = await requests(client).findRequest(requestId, { forUpdate: true });
    if (!request || !expect(request)) return false;
    if (guard && !(await guard(client))) return false;
    await lifecycle(client).cancelByStaff(request, { by: null, reason, customerBody });
    await office(client, { type: 'REQUEST_AUTO_CANCELLED', icon: '⏰', title: `${officeTitle} · ${request.request_code}`, body: reason },
      request.request_id);
    return true;
  }

  const jobs = {
    // Link payOS còn chờ tiền mà webhook chưa tới (trễ / mất): hỏi lại payOS, ghi nhận giao dịch và tự động nghiệm thu
    // nếu đủ điều kiện (billing.reconcilePendingPayos). payOS chưa cấu hình -> 0.
    async reconcilePayos() {
      billing ??= createBillingService();
      return billing.reconcilePendingPayos();
    },
    // Đơn chưa có thợ đã tới / quá giờ hẹn (+ policy.unassignedCancelAfterHours giờ, mặc định 0) -> tự hủy, trả voucher,
    // báo khách và văn phòng. Trước giờ hẹn thì giữ đơn chờ thợ. policy.unassignedCancelAfterHours = null -> tắt hẳn.
    async cancelOverdueUnassigned() {
      if (policy.unassignedCancelAfterHours == null || !(Number(policy.unassignedCancelAfterHours) >= 0)) return 0;
      const afterMs = policy.unassignedCancelAfterHours * 3600e3;
      const rows = await repository().overdueUnassigned({ afterHours: policy.unassignedCancelAfterHours, limit: policy.batchSize });
      return each('cancel overdue', 'service_request', rows, (client, { request_id: id }) => cancel(client, id, {
        expect: (r) => r.request_status === 'RECEIVED' && r.preferred_time
          && new Date(r.preferred_time).getTime() + afterMs <= Date.now(),
        reason: 'Hệ thống tự hủy: quá giờ hẹn nhưng chưa có thợ nhận',
        customerBody: 'Rất tiếc HRMSS chưa tìm được thợ trước giờ hẹn. Đơn đã được hủy, voucher (nếu có) đã trả về ví. Bạn có thể đặt lại giờ khác.',
        officeTitle: 'Tự hủy đơn quá giờ chưa có thợ',
      }));
    },

    // Đơn chờ thợ quá lâu / sắp tới giờ hẹn -> báo văn phòng (một lần) để gán tay hoặc gọi khách.
    async alertUnassigned() {
      const rows = await repository().unassignedToAlert({ afterMin: policy.unassignedAlertAfterMin,
        beforeAppointmentMin: policy.unassignedAlertBeforeAppointmentMin, limit: policy.batchSize });
      return each('alert unassigned', 'service_request', rows, async (client, { request_id: id }) => {
        const request = await repository(client).claimUnassignedAlert(id);
        if (!request) return false;
        await office(client, { type: 'REQUEST_UNASSIGNED', icon: '⚠️', title: `Đơn ${request.request_code} chưa có thợ nhận`,
          body: 'Đơn chờ thợ đã lâu hoặc sắp tới giờ hẹn. Vui lòng gán thợ hoặc liên hệ khách.' }, id);
        return true;
      });
    },

    // Báo giá quá hạn -> hủy đơn phía hệ thống (cancelByStaff: không thu phí kiểm tra; muốn thu phí thì nhóm tự viết, AIAS Mức 1).
    async expireQuotes() {
      const rows = await repository().quotesToExpire({ afterHours: policy.quoteExpireAfterHours, limit: policy.batchSize });
      return each('expire quote', 'service_request', rows, (client, { quotation_id: quotationId, request_id: id }) => cancel(client, id, {
        expect: (r) => ['ASSIGNED', 'DIAGNOSED_PENDING_QUOTATION'].includes(r.request_status),
        // Đọc lại báo giá SAU khi khóa đơn: khách vừa duyệt / yêu cầu sửa thì không hủy nhầm.
        guard: async (c) => Boolean(await repository(c).findSentQuotation(quotationId)),
        reason: 'Hệ thống tự hủy: khách không phản hồi báo giá đúng hạn',
        customerBody: 'Báo giá đã hết hạn do chưa được phản hồi nên đơn đã được hủy. Bạn có thể đặt lại khi cần.',
        officeTitle: 'Tự hủy đơn do báo giá hết hạn',
      }));
    },

    // Báo giá chưa được trả lời -> nhắc khách (một lần).
    async remindQuotes() {
      const rows = await repository().quotesToRemind({ afterMin: policy.quoteRemindAfterMin, limit: policy.batchSize });
      return each('remind quote', 'quotation', rows, async (client, { quotation_id: id }) => {
        const quotation = await repository(client).claimQuoteReminder(id);
        if (!quotation) return false;
        await notifier(client).requestCustomer(quotation.request_id, { type: 'QUOTE_REMINDER', icon: '⏳',
          title: 'Báo giá đang chờ bạn duyệt',
          body: `Vui lòng duyệt hoặc từ chối báo giá. Sau ${policy.quoteExpireAfterHours} giờ không phản hồi, đơn sẽ tự hủy.` });
        return true;
      });
    },

    // Tới giờ hẹn mà thợ chưa xuất phát -> báo văn phòng, nhắc thợ, báo khách (một lần; chỉ với thợ chính).
    async alertLateDepartures() {
      const rows = await repository().lateDepartures({ afterMin: policy.lateDepartureAfterMin, limit: policy.batchSize });
      return each('alert late', 'technician_assignment', rows, async (client, { assignment_id: id }) => {
        const late = await repository(client).claimLateAlert(id);
        if (!late) return false;
        const notify = notifier(client);
        await office(client, { type: 'TECHNICIAN_LATE', icon: '🚨', title: `Thợ chưa xuất phát · ${late.request_code}`,
          body: 'Đã tới giờ hẹn mà thợ chưa bấm xuất phát. Vui lòng liên hệ thợ hoặc đổi thợ.' }, late.request_id);
        await notify.users([late.technician_id], { type: 'TECHNICIAN_LATE', icon: '🚨', title: `Đã tới giờ hẹn · ${late.request_code}`,
          body: 'Bạn chưa bấm xuất phát. Hãy xuất phát ngay hoặc báo văn phòng nếu không thể đến.' }, late.request_id);
        // Khách chỉ được báo theo thợ chính (thợ phụ trễ thì văn phòng xử lý, tránh báo khách nhiều lần).
        if (late.assignment_role !== 'SUPPORT') {
          await notify.requestCustomer(late.request_id, { type: 'TECHNICIAN_DELAYED', icon: '⏰', title: `Thợ đang đến muộn · ${late.request_code}`,
            body: 'HRMSS đang liên hệ thợ và sẽ cập nhật cho bạn sớm nhất.' });
        }
        return true;
      });
    },

    // Nhắc hạn bảo hành tự động theo mốc D-7, D-3, D-1 (chạy mỗi ngày sau 08:30 giờ VN, mỗi ngày tối đa 1 lần/đơn).
    // Lưu ý: trước 08:30 giờ VN, hoặc repository giả trong test không có expiringWarranties, thì trả 0 (không làm gì).
    async notifyExpiringWarranties(now = new Date()) {
      const { hour, minute } = vnParts(now);
      const vnHour = hour + minute / 60;
      if (vnHour < policy.warrantyReminderHourVn) return 0;
      const repo = repository();
      if (typeof repo.expiringWarranties !== 'function') return 0;
      const rows = await repo.expiringWarranties({ daysList: policy.warrantyReminderDays, limit: policy.batchSize });
      return each('warranty reminder', 'notification', rows, async (client, row) => {
        const endDate = String(row.warranty_end_date).slice(0, 10);
        const svc = row.service_name ? ` (${row.service_name})` : '';
        const d = Number(row.days_left);
        // Giai đoạn 2 (hỗ trợ thành viên): kiểm tra tại nhà miễn phí nhưng linh kiện có tính phí, không gọi là "bảo hành miễn phí".
        const support = 'kiểm tra tại nhà miễn phí, linh kiện tính phí theo ưu đãi hạng thành viên';
        const msg = row.membership_support
          ? d === 1
            ? {
                icon: '🚨',
                title: 'Còn 1 ngày hỗ trợ bảo hành',
                body: `Ngày mai (${endDate}) là ngày cuối hỗ trợ bảo hành đơn ${row.request_code}${svc} (${support}). Đặt lịch ngay nếu thiết bị cần kiểm tra.`,
              }
            : d === 3
              ? {
                  icon: '⚠️',
                  title: 'Hỗ trợ bảo hành sắp kết thúc (còn 3 ngày)',
                  body: `Quyền hỗ trợ bảo hành cho đơn ${row.request_code}${svc} chỉ còn 3 ngày (hết hạn ${endDate}): ${support}.`,
                }
              : {
                  icon: '🛡️',
                  title: `Thiết bị của bạn còn ${d} ngày hỗ trợ bảo hành`,
                  body: `Đơn ${row.request_code}${svc} hết hạn hỗ trợ bảo hành vào ${endDate}. Trong thời gian này bạn được ${support}.`,
                }
          : d === 1
          ? {
              icon: '🚨',
              title: 'Cơ hội cuối: Còn 1 ngày để yêu cầu bảo hành',
              body: `Ngày mai (${endDate}) là ngày cuối bảo hành đơn ${row.request_code}${svc}. Đặt lịch ngay nếu thiết bị cần kiểm tra miễn phí.`,
            }
          : d === 3
            ? {
                icon: '⚠️',
                title: 'Thời hạn bảo hành sắp kết thúc (còn 3 ngày)',
                body: `Quyền lợi bảo hành miễn phí cho đơn ${row.request_code}${svc} chỉ còn 3 ngày (hết hạn ${endDate}).`,
              }
            : {
                icon: '🛡️',
                title: `Thiết bị của bạn còn ${d} ngày bảo hành`,
                body: `Đơn ${row.request_code}${svc} sẽ hết hạn bảo hành vào ${endDate}. Nếu thiết bị hoạt động chưa ưng ý, hãy đặt lịch kiểm tra miễn phí nhé!`,
              };
        await notifier(client).users([row.customer_user_id], { type: 'WARRANTY_EXPIRING_SOON', ...msg }, row.request_id);
        return true;
      });
    },
  };

  return {
    jobs,
    // Một lượt quét đủ các tác vụ (tuần tự); trả số mục đã xử lý theo từng tác vụ, tác vụ lỗi ghi 'error'.
    async runOnce() {
      const result = {};
      for (const [name, job] of Object.entries(jobs)) {
        try {
          result[name] = await job();
        } catch (error) {
          log.error(`Scheduler job ${name} failed`, error);
          result[name] = 'error';
        }
      }
      const changed = Object.entries(result).filter(([, n]) => n !== 0);
      if (changed.length) log.info('Scheduler run', Object.fromEntries(changed));
      return result;
    },
  };
}

// Chạy runOnce theo chu kỳ trong tiến trình API (server.js). Lượt trước chưa xong thì bỏ qua lượt này.
// service: dịch vụ scheduler (mặc định tạo mới); intervalMs: chu kỳ (mặc định 60 giây).
// lock: khóa phân tán (Redis) để nhiều bản backend không cùng chạy một lượt; lockTtlMs: thời hạn khóa.
export function startScheduler({
  service = createSchedulerService(),
  intervalMs = SCHEDULER_POLICY.intervalMs,
  lock = createSchedulerLock(),
  lockTtlMs = SCHEDULER_POLICY.lockTtlMs,
} = {}) {
  let running = false;
  // Thời gian giữ khóa sau một lượt chạy xong: gần hết chu kỳ, chừa holdMarginMs nhưng không quá 10% chu kỳ
  // (chu kỳ ngắn vẫn giữ được khóa đủ lâu để bản khác không chạy thêm lượt trong cùng chu kỳ).
  const holdMs = intervalMs - Math.min(SCHEDULER_POLICY.holdMarginMs, intervalMs / 10);
  // Một nhịp chạy; cờ running chặn chạy chồng trong cùng tiến trình, khóa Redis chặn giữa các tiến trình.
  // Không giành được khóa (bản khác đang chạy) hoặc Redis lỗi thì bỏ qua lượt này, lượt sau thử lại.
  // Lượt đầu chạy sau 10 giây; timer unref để không giữ tiến trình sống. Trả true nếu đã chạy runOnce.
  const tick = async () => {
    if (running) return false;
    running = true;
    let token = null;
    let completed = false;
    try {
      try {
        token = await lock.acquire(lockTtlMs);
      } catch (error) {
        log.warn('Scheduler lock unavailable, skipping tick', error);
        return false;
      }
      if (!token) {
        log.debug('Scheduler lock held by another instance, skipping tick');
        return false;
      }
      await service.runOnce();
      completed = true;
      return true;
    } catch (error) {
      // tick chạy trong setInterval: không để lỗi thành unhandled rejection (làm sập cả tiến trình API).
      log.error('Scheduler tick failed', error);
      return false;
    } finally {
      if (token) {
        try {
          // Chạy xong: giữ khóa tới gần hết chu kỳ (trừ holdMarginMs) để bản khác bỏ qua nhịp của nó trong chu kỳ này.
          // Lượt lỗi: nhả ngay để bản khác thử lại sớm.
          if (completed) await lock.hold(token, holdMs);
          else await lock.release(token);
        } catch (error) { log.warn('Scheduler lock hold/release failed', error); }
      }
      running = false;
    }
  };
  const first = setTimeout(tick, 10_000);
  const timer = setInterval(tick, intervalMs);
  first.unref();
  timer.unref();
  log.info('Scheduler started', { intervalMs });
  return { stop() { clearTimeout(first); clearInterval(timer); }, tick };
}
