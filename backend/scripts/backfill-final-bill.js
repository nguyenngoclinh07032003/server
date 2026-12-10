// Điền service_request.final_bill_amount cho đơn COMPLETED hoàn tất trước khi có cột (10/12/2026), để báo cáo doanh thu đủ.
// Dùng đúng hóa đơn của billing (createBillingOps().bill -> buildBill), không có công thức mới. Chỉ ghi đơn đang NULL,
// mỗi đơn một transaction, chạy lại an toàn. Chạy sau khi đã áp phần schema thêm cột:
//   npm run backfill:final-bill --workspace backend
import { QueryTypes } from 'sequelize';
import { sequelize } from '../src/config/sequelize.js';
import { withTransaction } from '../src/db/transaction.js';
import { createBillingRepository } from '../src/modules/billing/billing.repository.js';
import { createBillingOps } from '../src/modules/billing/billing.service.js';

let done = 0;
let failed = 0;
try {
  const rows = await sequelize.query(`SELECT request_id FROM hrmss.service_request
    WHERE request_status = 'COMPLETED' AND final_bill_amount IS NULL ORDER BY request_id`, { type: QueryTypes.SELECT });
  for (const { request_id: requestId } of rows) {
    try {
      await withTransaction(async (client) => {
        const repo = createBillingRepository(client);
        const request = await repo.findRequest(requestId, { forUpdate: true });
        if (!request) return;
        const bill = await createBillingOps(repo).bill(request);
        await repo.updateRequest(requestId, { final_bill_amount: bill.amount_due });
      });
      done += 1;
    } catch (error) {
      failed += 1;
      console.error(`request ${requestId}: ${error.code || error.message}`);
    }
  }
  console.log(`Backfilled ${done} of ${rows.length} completed requests (${failed} failed).`);
  if (failed) process.exitCode = 1;
} catch (error) {
  console.error(error.code || error.message);
  process.exitCode = 1;
} finally { await sequelize.close(); }
