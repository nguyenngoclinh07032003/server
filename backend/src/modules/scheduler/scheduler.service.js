// withTransaction: chạy một khối việc "làm hết hoặc không làm gì" (lỗi giữa chừng thì DB quay lại như cũ).
import { withTransaction } from '../../db/transaction.js';
// logger: ghi log có cấu trúc (JSON) để theo dõi tác vụ định kỳ chạy ra sao.
import { logger } from '../../shared/utils/logger.js';
// notifier: gửi thông báo trong app (lưu bảng notification + đẩy realtime) tới khách, thợ, văn phòng.
import { notifier as defaultNotifier } from '../notifications/notifications.notifier.js';
// Repository đơn của văn phòng: dùng hàm findRequest để đọc và khóa dòng đơn trước khi hủy.
import { createOfficeRequestsRepository } from '../office-requests/office-requests.repository.js';
// Các thao tác vòng đời đơn dùng chung (cancelByStaff: hủy đơn, trả voucher, báo thợ và khách).
import { createRequestLifecycleOps } from '../office-requests/request-lifecycle.js';
// Các câu truy vấn riêng của tác vụ định kỳ (tìm đơn quá hạn, "giành" quyền gửi cảnh báo...).
import { createSchedulerRepository } from './scheduler.repository.js';
// Các mốc thời gian (30 phút, 24 giờ, D-7/D-3/D-1...) và chu kỳ quét 60 giây.
import { SCHEDULER_POLICY } from './scheduler.policy.js';
// Dịch vụ thanh toán: dùng để hỏi lại payOS các link chuyển khoản còn chờ.
import { createBillingService } from '../billing/billing.service.js';

// log: logger con gắn nhãn 'Scheduler' để lọc log của tác vụ định kỳ.
const log = logger.child('Scheduler');

// Tác vụ định kỳ của luồng đơn: tự hủy đơn quá giờ chưa có thợ, báo văn phòng đơn chưa có thợ,
// nhắc / hết hạn báo giá, cảnh báo thợ chưa xuất phát khi tới giờ hẹn. Hệ thống ghi lịch sử với changed_by = NULL.
// Mọi tham số đều có giá trị mặc định thật; test truyền bản giả để chạy không cần DB.
export function createSchedulerService({
  // transaction: hàm mở transaction (mặc định withTransaction).
  transaction = withTransaction,
  // repository: hàm tạo repository truy vấn của scheduler.
  repository = createSchedulerRepository,
  // requests: hàm tạo repository đơn (để đọc + khóa đơn).
  requests = createOfficeRequestsRepository,
  // lifecycle: hàm tạo bộ thao tác vòng đời đơn trong transaction client.
  lifecycle = (client) => createRequestLifecycleOps(client),
  // notifier: bộ gửi thông báo.
  notifier = defaultNotifier,
  // policy: bộ mốc thời gian (test có thể đổi mốc cho nhanh).
  policy = SCHEDULER_POLICY,
  // Dịch vụ thanh toán (quét link payOS còn chờ); tạo khi cần lần đầu. Test truyền bản giả.
  payments = null,
} = {}) {
  // billing: dịch vụ thanh toán; null nghĩa là chưa tạo, sẽ tạo ở lần chạy reconcilePayos đầu tiên.
  let billing = payments;
  // office: gửi thông báo n cho TẤT CẢ nhân viên điều phối (có quyền request.manage), gắn với đơn requestId.
  const office = async (client, n, requestId) => {
    // Lấy danh sách user_id văn phòng rồi gửi cùng một thông báo cho họ, trong cùng transaction client.
    await notifier(client).users(await repository(client).officeStaffIds(), n, requestId);
  };

  // Mỗi mục một transaction riêng: một đơn lỗi không chặn các đơn khác; lỗi ghi log, lượt sau thử lại.
  // label: tên tác vụ để ghi log; table: bảng bị sửa; rows: danh sách mục cần xử lý; work: hàm xử lý một mục.
  async function each(label, table, rows, work) {
    // done: đếm số mục xử lý thành công (để báo cáo số lượng trong log).
    let done = 0;
    // Xử lý lần lượt từng mục (không chạy song song để tránh tranh khóa dòng trong DB).
    for (const row of rows) {
      // try/catch quanh từng mục: lỗi một mục không làm dừng cả vòng lặp.
      try {
        // work trả true = có làm thật (giành được quyền / hủy được đơn); false = bỏ qua.
        if (await transaction((client) => work(client, row))) {
          // Tăng bộ đếm thành công.
          done += 1;
          // Ghi nhật ký thao tác (Admin xem được): action = label đổi khoảng trắng thành "_", kèm id của mục.
          log.operation('UPDATE', table, { action: label.replace(/ /g, '_'), ...row });
        }
      } catch (error) {
        // Ghi lỗi kèm tên tác vụ; transaction của mục này đã tự rollback.
        log.error(`Scheduler ${label} failed`, error);
      }
    }
    // Trả số mục đã xử lý.
    return done;
  }

  // Hủy đơn (đã khóa dòng, kiểm tra lại trạng thái trong transaction).
  // guard: điều kiện phụ đọc lại SAU khi khóa đơn (ví dụ báo giá vẫn còn chờ duyệt).
  // expect: hàm kiểm tra đơn còn đúng trạng thái cần hủy; reason: lý do lưu lịch sử; customerBody: lời báo khách;
  // officeTitle: tiêu đề thông báo cho văn phòng.
  async function cancel(client, requestId, { expect, guard, reason, customerBody, officeTitle }) {
    // request: đọc đơn và KHÓA dòng (forUpdate) để không ai khác sửa đơn cùng lúc (vd. thợ vừa nhận việc).
    const request = await requests(client).findRequest(requestId, { forUpdate: true });
    // Đơn không còn, hoặc trạng thái đã đổi (đã có thợ / khách đã duyệt) -> không hủy.
    if (!request || !expect(request)) return false;
    // Có điều kiện phụ mà không còn đúng -> không hủy.
    if (guard && !(await guard(client))) return false;
    // Hủy đơn phía hệ thống: by = null nghĩa là "hệ thống tự hủy", không phải nhân viên nào.
    await lifecycle(client).cancelByStaff(request, { by: null, reason, customerBody });
    // Báo văn phòng biết đơn đã bị tự hủy (tiêu đề kèm mã đơn).
    await office(client, { type: 'REQUEST_AUTO_CANCELLED', icon: '⏰', title: `${officeTitle} · ${request.request_code}`, body: reason },
      request.request_id);
    // true = đã hủy thật, để each() đếm và ghi log.
    return true;
  }

  // jobs: danh sách các tác vụ; runOnce chạy lần lượt theo đúng thứ tự khai báo dưới đây.
  const jobs = {
    // Link payOS còn chờ tiền mà webhook chưa tới (trễ / mất): hỏi lại payOS, ghi nhận giao dịch và tự động nghiệm thu
    // nếu đủ điều kiện (billing.reconcilePendingPayos). payOS chưa cấu hình -> 0.
    async reconcilePayos() {
      // ??= : chỉ tạo dịch vụ thanh toán ở lần đầu, các lần sau dùng lại.
      billing ??= createBillingService();
      // Trả số link đã đối soát (con số này hiện trong log của lượt quét).
      return billing.reconcilePendingPayos();
    },
    // Quá giờ hẹn vẫn chưa có thợ -> tự hủy, trả voucher, báo khách và văn phòng.
    async cancelOverdueUnassigned() {
      // rows: tối đa batchSize đơn RECEIVED đã quá giờ hẹn (đọc ngoài transaction).
      const rows = await repository().overdueUnassigned(policy.batchSize);
      // Hủy từng đơn trong transaction riêng; { request_id: id } = lấy request_id của dòng và đặt tên ngắn là id.
      return each('cancel overdue', 'service_request', rows, (client, { request_id: id }) => cancel(client, id, {
        // Kiểm tra lại sau khi khóa: đơn vẫn RECEIVED (chưa có thợ) và giờ hẹn đã qua.
        expect: (r) => r.request_status === 'RECEIVED' && r.preferred_time && new Date(r.preferred_time) <= new Date(),
        // Lý do lưu vào lịch sử trạng thái đơn.
        reason: 'Hệ thống tự hủy: quá giờ hẹn nhưng chưa có thợ nhận',
        // Lời thông báo hiện trên app khách.
        customerBody: 'Rất tiếc HRMSS chưa tìm được thợ trước giờ hẹn. Đơn đã được hủy, voucher (nếu có) đã trả về ví. Bạn có thể đặt lại giờ khác.',
        // Tiêu đề thông báo cho văn phòng.
        officeTitle: 'Tự hủy đơn quá giờ chưa có thợ',
      }));
    },

    // Đơn chờ thợ quá lâu / sắp tới giờ hẹn -> báo văn phòng (một lần) để gán tay hoặc gọi khách.
    async alertUnassigned() {
      // rows: các đơn chưa có thợ cần báo, theo mốc 30 phút chờ / 2 giờ trước giờ hẹn.
      const rows = await repository().unassignedToAlert({ afterMin: policy.unassignedAlertAfterMin,
        beforeAppointmentMin: policy.unassignedAlertBeforeAppointmentMin, limit: policy.batchSize });
      // Xử lý từng đơn; id = request_id của dòng.
      return each('alert unassigned', 'service_request', rows, async (client, { request_id: id }) => {
        // request: "giành" quyền báo (ghi unassigned_alerted_at); trả null nếu đã báo rồi hoặc đơn đã có thợ.
        const request = await repository(client).claimUnassignedAlert(id);
        // Không giành được -> bỏ qua, tránh báo trùng.
        if (!request) return false;
        // Gửi cảnh báo cho văn phòng kèm mã đơn.
        await office(client, { type: 'REQUEST_UNASSIGNED', icon: '⚠️', title: `Đơn ${request.request_code} chưa có thợ nhận`,
          body: 'Đơn chờ thợ đã lâu hoặc sắp tới giờ hẹn. Vui lòng gán thợ hoặc liên hệ khách.' }, id);
        // Đã báo thành công.
        return true;
      });
    },

    // Báo giá quá hạn -> hủy đơn phía hệ thống (cancelByStaff: không thu phí kiểm tra; muốn thu phí thì nhóm tự viết, AIAS Mức 1).
    async expireQuotes() {
      // rows: báo giá SENT đã quá 24 giờ, hoặc báo giá trước khi thợ đi mà đã tới giờ hẹn.
      const rows = await repository().quotesToExpire({ afterHours: policy.quoteExpireAfterHours, limit: policy.batchSize });
      // Mỗi dòng có quotation_id (đặt tên quotationId) và request_id (đặt tên id) -> hủy đơn tương ứng.
      return each('expire quote', 'service_request', rows, (client, { quotation_id: quotationId, request_id: id }) => cancel(client, id, {
        // Đơn vẫn đang ở bước chờ khách duyệt báo giá.
        expect: (r) => ['ASSIGNED', 'DIAGNOSED_PENDING_QUOTATION'].includes(r.request_status),
        // Đọc lại báo giá SAU khi khóa đơn: khách vừa duyệt / yêu cầu sửa thì không hủy nhầm.
        guard: async (c) => Boolean(await repository(c).findSentQuotation(quotationId)),
        // Lý do lưu vào lịch sử trạng thái đơn.
        reason: 'Hệ thống tự hủy: khách không phản hồi báo giá đúng hạn',
        // Lời thông báo cho khách trên app.
        customerBody: 'Báo giá đã hết hạn do chưa được phản hồi nên đơn đã được hủy. Bạn có thể đặt lại khi cần.',
        // Tiêu đề thông báo cho văn phòng.
        officeTitle: 'Tự hủy đơn do báo giá hết hạn',
      }));
    },

    // Báo giá chưa được trả lời -> nhắc khách (một lần).
    async remindQuotes() {
      // rows: báo giá SENT đã gửi quá 30 phút mà chưa nhắc.
      const rows = await repository().quotesToRemind({ afterMin: policy.quoteRemindAfterMin, limit: policy.batchSize });
      // Xử lý từng báo giá; id = quotation_id.
      return each('remind quote', 'quotation', rows, async (client, { quotation_id: id }) => {
        // quotation: "giành" quyền nhắc (ghi reminded_at); null nếu đã nhắc hoặc khách đã trả lời.
        const quotation = await repository(client).claimQuoteReminder(id);
        // Không giành được -> bỏ qua.
        if (!quotation) return false;
        // Gửi lời nhắc cho khách sở hữu đơn, nói rõ sau bao nhiêu giờ đơn sẽ tự hủy.
        await notifier(client).requestCustomer(quotation.request_id, { type: 'QUOTE_REMINDER', icon: '⏳',
          title: 'Báo giá đang chờ bạn duyệt',
          body: `Vui lòng duyệt hoặc từ chối báo giá. Sau ${policy.quoteExpireAfterHours} giờ không phản hồi, đơn sẽ tự hủy.` });
        // Đã nhắc thành công.
        return true;
      });
    },

    // Tới giờ hẹn mà thợ chưa xuất phát -> báo văn phòng, nhắc thợ, báo khách (một lần).
    async alertLateDepartures() {
      // rows: các phân công ACTIVE đã tới giờ hẹn mà thợ chưa bấm xuất phát.
      const rows = await repository().lateDepartures({ afterMin: policy.lateDepartureAfterMin, limit: policy.batchSize });
      // Xử lý từng phân công; id = assignment_id.
      return each('alert late', 'technician_assignment', rows, async (client, { assignment_id: id }) => {
        // late: "giành" quyền cảnh báo; có thì chứa technician_id, request_id, request_code.
        const late = await repository(client).claimLateAlert(id);
        // Không giành được (thợ vừa xuất phát / đã cảnh báo) -> bỏ qua.
        if (!late) return false;
        // notify: bộ gửi thông báo dùng chung transaction client cho 3 lần gửi bên dưới.
        const notify = notifier(client);
        // 1) Báo văn phòng để gọi thợ hoặc đổi thợ.
        await office(client, { type: 'TECHNICIAN_LATE', icon: '🚨', title: `Thợ chưa xuất phát · ${late.request_code}`,
          body: 'Đã tới giờ hẹn mà thợ chưa bấm xuất phát. Vui lòng liên hệ thợ hoặc đổi thợ.' }, late.request_id);
        // 2) Nhắc chính thợ được phân công (app thợ).
        await notify.users([late.technician_id], { type: 'TECHNICIAN_LATE', icon: '🚨', title: `Đã tới giờ hẹn · ${late.request_code}`,
          body: 'Bạn chưa bấm xuất phát. Hãy xuất phát ngay hoặc báo văn phòng nếu không thể đến.' }, late.request_id);
        // 3) Báo khách (app khách) rằng thợ đang đến muộn.
        await notify.requestCustomer(late.request_id, { type: 'TECHNICIAN_DELAYED', icon: '⏰', title: `Thợ đang đến muộn · ${late.request_code}`,
          body: 'HRMSS đang liên hệ thợ và sẽ cập nhật cho bạn sớm nhất.' });
        // Đã cảnh báo thành công.
        return true;
      });
    },

    // Nhắc hạn bảo hành tự động theo mốc D-7, D-3, D-1 (chạy mỗi ngày sau 08:30 giờ VN, mỗi ngày tối đa 1 lần/đơn).
    // now: thời điểm hiện tại (test truyền giờ giả để kiểm tra mốc 08:30).
    async notifyExpiringWarranties(now = new Date()) {
      // vn: cộng 7 tiếng để đổi giờ UTC sang giờ Việt Nam (UTC+7).
      const vn = new Date(now.getTime() + 7 * 60 * 60 * 1000);
      // vnHour: giờ VN dạng số thập phân (vd. 8 giờ 30 = 8.5) để so với mốc trong policy.
      const vnHour = vn.getUTCHours() + vn.getUTCMinutes() / 60;
      // Chưa tới 08:30 sáng giờ VN -> chưa nhắc (không làm phiền khách lúc sớm).
      if (vnHour < policy.warrantyReminderHourVn) return 0;
      // repo: repository đọc ngoài transaction.
      const repo = repository();
      // Repository giả trong test có thể không có hàm này -> bỏ qua an toàn.
      if (typeof repo.expiringWarranties !== 'function') return 0;
      // rows: các đơn đúng mốc còn 7 / 3 / 1 ngày bảo hành mà hôm nay chưa được nhắc.
      const rows = await repo.expiringWarranties({ daysList: policy.warrantyReminderDays, limit: policy.batchSize });
      // Gửi nhắc cho từng đơn trong transaction riêng.
      return each('warranty reminder', 'notification', rows, async (client, row) => {
        // endDate: ngày hết bảo hành dạng YYYY-MM-DD (cắt 10 ký tự đầu).
        const endDate = String(row.warranty_end_date).slice(0, 10);
        // svc: thêm " (tên dịch vụ)" vào lời nhắc nếu có tên dịch vụ; không có thì để trống.
        const svc = row.service_name ? ` (${row.service_name})` : '';
        // d: số ngày bảo hành còn lại (ép về số).
        const d = Number(row.days_left);
        // msg: chọn nội dung theo số ngày còn lại (càng gần hết hạn lời nhắc càng gấp).
        const msg = d === 1
          // Còn 1 ngày: lời nhắc khẩn "cơ hội cuối".
          ? {
              icon: '🚨',
              title: 'Cơ hội cuối: Còn 1 ngày để yêu cầu bảo hành',
              body: `Ngày mai (${endDate}) là ngày cuối bảo hành đơn ${row.request_code}${svc}. Đặt lịch ngay nếu thiết bị cần kiểm tra miễn phí.`,
            }
          // Còn 3 ngày: lời cảnh báo sắp hết.
          : d === 3
            ? {
                icon: '⚠️',
                title: 'Thời hạn bảo hành sắp kết thúc (còn 3 ngày)',
                body: `Quyền lợi bảo hành miễn phí cho đơn ${row.request_code}${svc} chỉ còn 3 ngày (hết hạn ${endDate}).`,
              }
            // Các mốc còn lại (vd. 7 ngày): lời nhắc nhẹ nhàng.
            : {
                icon: '🛡️',
                title: `Thiết bị của bạn còn ${d} ngày bảo hành`,
                body: `Đơn ${row.request_code}${svc} sẽ hết hạn bảo hành vào ${endDate}. Nếu thiết bị hoạt động chưa ưng ý, hãy đặt lịch kiểm tra miễn phí nhé!`,
              };
        // Gửi thông báo cho tài khoản khách; loại WARRANTY_EXPIRING_SOON giúp câu SQL biết hôm nay đã nhắc đơn này.
        await notifier(client).users([row.customer_user_id], { type: 'WARRANTY_EXPIRING_SOON', ...msg }, row.request_id);
        // Đã nhắc thành công.
        return true;
      });
    },
  };

  // Trả về danh sách tác vụ (test gọi riêng từng cái) và hàm chạy một lượt đầy đủ.
  return {
    jobs,
    // Một lượt quét đủ các tác vụ; trả số mục đã xử lý theo từng tác vụ.
    async runOnce() {
      // result: { tênTácVụ: sốMụcĐãXửLý hoặc 'error' }.
      const result = {};
      // Chạy lần lượt từng tác vụ.
      for (const [name, job] of Object.entries(jobs)) {
        // try/catch: một tác vụ lỗi (vd. payOS không phản hồi) không chặn các tác vụ sau.
        try {
          // Ghi số mục tác vụ đã xử lý.
          result[name] = await job();
        } catch (error) {
          // Ghi log lỗi và đánh dấu 'error' cho tác vụ đó.
          log.error(`Scheduler job ${name} failed`, error);
          result[name] = 'error';
        }
      }
      // changed: chỉ giữ tác vụ có làm gì đó (khác 0) để log không bị rác mỗi phút.
      const changed = Object.entries(result).filter(([, n]) => n !== 0);
      // Có thay đổi mới ghi log tóm tắt lượt chạy.
      if (changed.length) log.info('Scheduler run', Object.fromEntries(changed));
      // Trả kết quả (test dùng để kiểm tra).
      return result;
    },
  };
}

// Chạy runOnce theo chu kỳ trong tiến trình API (server.js). Lượt trước chưa xong thì bỏ qua lượt này.
// service: dịch vụ scheduler (mặc định tạo mới); intervalMs: chu kỳ (mặc định 60 giây).
export function startScheduler({ service = createSchedulerService(), intervalMs = SCHEDULER_POLICY.intervalMs } = {}) {
  // running: cờ "đang chạy" để hai lượt không chồng lên nhau khi một lượt chạy lâu hơn 60 giây.
  let running = false;
  // tick: chạy một lượt nếu lượt trước đã xong.
  const tick = async () => {
    // Lượt trước còn chạy -> bỏ qua lượt này.
    if (running) return;
    // Bật cờ đang chạy.
    running = true;
    // Chạy một lượt; finally đảm bảo luôn tắt cờ kể cả khi có lỗi.
    try { await service.runOnce(); } finally { running = false; }
  };
  // first: chạy lượt đầu sau 10 giây kể từ khi khởi động (chờ server ổn định).
  const first = setTimeout(tick, 10_000);
  // timer: sau đó cứ mỗi intervalMs lại chạy một lượt.
  const timer = setInterval(tick, intervalMs);
  // unref: hẹn giờ không giữ tiến trình sống; khi server tắt thì tiến trình thoát được ngay.
  first.unref();
  timer.unref();
  // Ghi log đã bật scheduler kèm chu kỳ.
  log.info('Scheduler started', { intervalMs });
  // Trả stop() để server.js dừng hẹn giờ khi tắt máy chủ, và tick để test gọi tay.
  return { stop() { clearTimeout(first); clearInterval(timer); }, tick };
}
