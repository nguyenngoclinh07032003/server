import { withTransaction } from '../../db/transaction.js';
import { AppError } from '../../shared/utils/app-error.js';
import { logger } from '../../shared/utils/logger.js';
import { toId } from '../../shared/utils/format.js';
import { parseOrThrow } from '../../shared/utils/validation.js';
import { createMaterialWarrantyRepository } from './material-warranties.repository.js';
import { replacementWindow, toMaterialWarranty } from './material-warranties.policy.js';
import { replaceSchema, voidSchema, warrantyParamsSchema } from './material-warranties.validator.js';

const log = logger.child('MaterialWarranty');

// Văn phòng quản lý vòng đời bảo hành linh kiện: đổi linh kiện mới (REPLACED -> dòng mới ACTIVE) hoặc hủy (VOID).
export function createMaterialWarrantiesService({
  transaction = withTransaction,
  repository = createMaterialWarrantyRepository,
} = {}) {
  // Đọc id đơn + id dòng bảo hành trên URL.
  const parseParams = (rawId, rawWarrantyId) => parseOrThrow(warrantyParamsSchema,
    { id: String(rawId ?? ''), warrantyId: String(rawWarrantyId ?? '') }, 'Invalid ID.', 'id');

  // Khóa dòng bảo hành của đúng đơn, không có thì 404.
  async function lockedOr404(repo, warrantyId, requestId) {
    const row = await repo.findById(warrantyId, requestId, { forUpdate: true });
    if (!row) throw new AppError(404, 'MATERIAL_WARRANTY_NOT_FOUND', 'Material warranty not found for this request.');
    return row;
  }

  return {
    // POST /office/requests/:id/material-warranties/:warrantyId/replace — đổi linh kiện mới trong hạn bảo hành.
    // Dòng cũ -> REPLACED (kèm lý do); dòng mới ACTIVE cùng dòng báo giá, bảo hành phần còn lại (hết hạn giữ nguyên).
    async replace(staffId, rawId, rawWarrantyId, input) {
      const { id, warrantyId } = parseParams(rawId, rawWarrantyId);
      const data = parseOrThrow(replaceSchema, input ?? {}, 'Invalid replacement.', 'body');
      const { old, created } = await transaction(async (client) => {
        const repo = repository(client);
        const current = await lockedOr404(repo, warrantyId, id);
        const window = replacementWindow(current);
        if (!window) {
          throw new AppError(409, 'MATERIAL_WARRANTY_NOT_ACTIVE', 'Only an active, unexpired part warranty can be replaced.');
        }
        const at = new Date();
        const replaced = await repo.update(current.material_warranty_id, {
          warranty_status: 'REPLACED', status_reason: data.reason, status_changed_by: staffId, status_changed_at: at,
        });
        const inserted = await repo.insert({
          request_id: current.request_id, quotation_item_id: current.quotation_item_id, material_id: current.material_id,
          serial_number: data.serial_number ?? null,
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
      const data = parseOrThrow(voidSchema, input ?? {}, 'Invalid void request.', 'body');
      const row = await transaction(async (client) => {
        const repo = repository(client);
        const current = await lockedOr404(repo, warrantyId, id);
        if (!['PENDING', 'ACTIVE'].includes(current.warranty_status)) {
          throw new AppError(409, 'MATERIAL_WARRANTY_CLOSED', 'This part warranty is already replaced or void.');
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
  };
}
