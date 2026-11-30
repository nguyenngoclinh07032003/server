import { withTransaction } from '../../db/transaction.js';
import { createBaseService } from '../../shared/base.service.js';
import { AppError } from '../../shared/utils/app-error.js';
import { logger } from '../../shared/utils/logger.js';
import { toId } from '../../shared/utils/format.js';
import { parseOrThrow } from '../../shared/utils/validation.js';
import { createMaterialWarrantyRepository } from './material-warranties.repository.js';
import { replacementWindow, toMaterialWarranty } from './material-warranties.policy.js';
import { replaceSchema, voidSchema, setWarrantySchema } from './material-warranties.validator.js';
import { warrantyStartYmd } from '../customer-requests/warranty-policy.js';
import { addDaysYmd, ymdOf } from '../../shared/utils/vn-date.js';

const log = logger.child('MaterialWarranty');

// Văn phòng quản lý vòng đời bảo hành linh kiện: đổi linh kiện mới (REPLACED -> dòng mới ACTIVE) hoặc hủy (VOID).
export function createMaterialWarrantiesService({
  transaction = withTransaction,
  repository = createMaterialWarrantyRepository,
} = {}) {
  const base = createBaseService({ transaction, repository });
  // Đọc id đơn + id dòng bảo hành trên URL.
  const parseParams = (rawId, rawWarrantyId) => base.parseIds({ id: rawId, warrantyId: rawWarrantyId }, 'Mã không hợp lệ.');

  // Khóa dòng bảo hành của đúng đơn, không có thì 404.
  const lockedOr404 = async (repo, warrantyId, requestId) => base.orNotFound(
    await repo.findById(warrantyId, requestId, { forUpdate: true }),
    'MATERIAL_WARRANTY_NOT_FOUND', 'Không tìm thấy bảo hành linh kiện của đơn này.');

  return {
    // POST /office/requests/:id/material-warranties/:warrantyId/replace — đổi linh kiện mới trong hạn bảo hành.
    // Dòng cũ -> REPLACED (kèm lý do); dòng mới ACTIVE cùng dòng báo giá, giữ mã bảo hành, bảo hành phần còn lại (hết hạn giữ nguyên).
    async replace(staffId, rawId, rawWarrantyId, input) {
      const { id, warrantyId } = parseParams(rawId, rawWarrantyId);
      const data = parseOrThrow(replaceSchema, input ?? {}, 'Dữ liệu đổi linh kiện không hợp lệ.', 'body');
      const { old, created } = await base.inTransaction(async (repo) => {
        const current = await lockedOr404(repo, warrantyId, id);
        const window = replacementWindow(current);
        if (!window) {
          throw new AppError(409, 'MATERIAL_WARRANTY_NOT_ACTIVE', 'Chỉ có thể đổi linh kiện khi bảo hành linh kiện còn hiệu lực.');
        }
        const at = new Date();
        const replaced = await repo.update(current.material_warranty_id, {
          warranty_status: 'REPLACED', status_reason: data.reason, status_changed_by: staffId, status_changed_at: at,
        });
        const inserted = await repo.insert({
          request_id: current.request_id, quotation_item_id: current.quotation_item_id, material_id: current.material_id,
          serial_number: data.serial_number ?? null, warranty_code: current.warranty_code ?? null,
          external_warranty_code: data.external_warranty_code ?? current.external_warranty_code ?? null,
          warranty_days: current.warranty_days, ...window, warranty_status: 'ACTIVE',
          replaces_id: current.material_warranty_id, status_changed_by: staffId, status_changed_at: at,
        });
        return { old: replaced, created: inserted };
      });
      log.operation('UPDATE', 'material_warranty', {
        action: 'replace', materialWarrantyId: toId(old.material_warranty_id),
        newMaterialWarrantyId: toId(created.material_warranty_id), serviceRequestId: toId(id),
      });
      return { replaced: toMaterialWarranty(old), material_warranty: toMaterialWarranty(created) };
    },

    // POST /office/requests/:id/material-warranties/:warrantyId/void — hủy bảo hành linh kiện (PENDING hoặc ACTIVE).
    async void(staffId, rawId, rawWarrantyId, input) {
      const { id, warrantyId } = parseParams(rawId, rawWarrantyId);
      const data = parseOrThrow(voidSchema, input ?? {}, 'Dữ liệu hủy bảo hành không hợp lệ.', 'body');
      const row = await base.inTransaction(async (repo) => {
        const current = await lockedOr404(repo, warrantyId, id);
        if (!['PENDING', 'ACTIVE'].includes(current.warranty_status)) {
          throw new AppError(409, 'MATERIAL_WARRANTY_CLOSED', 'Bảo hành linh kiện này đã được đổi hoặc đã bị hủy.');
        }
        return repo.update(current.material_warranty_id, {
          warranty_status: 'VOID', status_reason: data.reason, status_changed_by: staffId, status_changed_at: new Date(),
        });
      });
      log.operation('UPDATE', 'material_warranty', {
        action: 'void', materialWarrantyId: toId(row.material_warranty_id), serviceRequestId: toId(id),
      });
      return { material_warranty: toMaterialWarranty(row) };
    },

    // PUT /office/requests/:id/quotation-items/:itemId/warranty — văn phòng nhập bảo hành linh kiện MUA NGOÀI sau khi
    // thợ đã gắn ảnh hóa đơn (yêu cầu 26/11/2026). Chỉ dòng mua ngoài, đã có ảnh hóa đơn, báo giá khách đã duyệt.
    // - Chưa có bảo hành (thợ bỏ trống số ngày): tạo mới, tự sinh mã BHLK-<mã đơn>[-n].
    // - Đã có (thợ nhập lúc báo giá): sửa số ngày / serial / mã hãng; chưa có mã BHLK thì sinh. Dòng thay mới (replaces_id) không sửa.
    // - Đơn đã nghiệm thu PASSED: bảo hành chạy từ ngày sau ngày nghiệm thu (như kích hoạt lúc nghiệm thu); dòng đang ACTIVE
    //   giữ ngày bắt đầu, tính lại ngày hết hạn. Chưa nghiệm thu: PENDING, biên bản PASSED sẽ kích hoạt.
    async setExternalWarranty(staffId, rawId, rawItemId, input) {
      const { id, itemId } = base.parseIds({ id: rawId, itemId: rawItemId }, 'Mã không hợp lệ.');
      const data = parseOrThrow(setWarrantySchema, input ?? {}, 'Dữ liệu bảo hành linh kiện không hợp lệ.', 'body');
      const { row, created } = await base.inTransaction(async (repo) => {
        const item = base.orNotFound(await repo.findQuotationItem(itemId, id, { forUpdate: true }),
          'QUOTATION_ITEM_NOT_FOUND', 'Không tìm thấy dòng báo giá của đơn này.');
        if (!item.is_external_purchase) {
          throw new AppError(409, 'NOT_EXTERNAL_PURCHASE',
            'Chỉ linh kiện mua ngoài mới cần văn phòng nhập bảo hành; linh kiện của HRMSS dùng thời hạn bảo hành trong danh mục vật tư.');
        }
        // Báo giá phải duyệt trước: thợ chỉ đính kèm hóa đơn được sau khi khách duyệt.
        if (item.quotation_status !== 'APPROVED') {
          throw new AppError(409, 'QUOTATION_NOT_APPROVED', 'Khách hàng chưa duyệt báo giá có linh kiện này.');
        }
        if (!item.receipt_attachment_id) {
          throw new AppError(409, 'RECEIPT_REQUIRED', 'Thợ chưa đính kèm hóa đơn mua hàng của linh kiện này.');
        }
        const passedAt = await repo.firstPassedAcceptanceAt(id);
        const start = passedAt ? warrantyStartYmd(passedAt) : null;
        // Serial / mã hãng: không gửi = giữ nguyên.
        const codes = {
          ...(data.serial_number !== undefined ? { serial_number: data.serial_number } : {}),
          ...(data.external_warranty_code !== undefined ? { external_warranty_code: data.external_warranty_code } : {}),
        };
        const at = new Date();
        const open = await repo.findOpenByItem(itemId);
        if (open) {
          if (open.replaces_id) {
            throw new AppError(409, 'MATERIAL_WARRANTY_REPLACEMENT',
              'Linh kiện này đã được đổi theo bảo hành; hãy hủy bảo hành thay vì sửa số ngày bảo hành.');
          }
          const warrantyCode = open.warranty_code ?? (await repo.nextPartCodes(id, 1))[0];
          let dates = {};
          if (open.warranty_status === 'ACTIVE') {
            dates = { warranty_end_date: addDaysYmd(ymdOf(open.warranty_start_date), data.warranty_days) };
          } else if (start) {
            dates = { warranty_status: 'ACTIVE', warranty_start_date: start, warranty_end_date: addDaysYmd(start, data.warranty_days) };
          }
          const updated = await repo.update(open.material_warranty_id, {
            warranty_days: data.warranty_days, warranty_code: warrantyCode, ...codes, ...dates,
            status_changed_by: staffId, status_changed_at: at,
          });
          return { row: updated, created: false };
        }
        const [warrantyCode] = await repo.nextPartCodes(id, 1);
        const inserted = await repo.insert({
          request_id: id, quotation_item_id: itemId, material_id: item.material_id ?? null,
          serial_number: data.serial_number ?? null, external_warranty_code: data.external_warranty_code ?? null,
          warranty_code: warrantyCode, warranty_days: data.warranty_days,
          ...(start
            ? { warranty_status: 'ACTIVE', warranty_start_date: start, warranty_end_date: addDaysYmd(start, data.warranty_days) }
            : { warranty_status: 'PENDING' }),
          status_changed_by: staffId, status_changed_at: at,
        });
        return { row: inserted, created: true };
      });
      log.operation(created ? 'CREATE' : 'UPDATE', 'material_warranty', {
        action: 'office_set', materialWarrantyId: toId(row.material_warranty_id), quotationItemId: toId(itemId),
        serviceRequestId: toId(id),
      });
      return { material_warranty: toMaterialWarranty(row), created };
    },
  };
}
