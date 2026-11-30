import { z } from 'zod';
import { withTransaction } from '../../db/transaction.js';
import { logger } from '../../shared/utils/logger.js';
import { toId, toIsoTimestamp } from '../../shared/utils/format.js';
import { parseOrThrow } from '../../shared/utils/validation.js';
import { createSystemSettingsRepository } from './system-settings.repository.js';
import { notifier as defaultNotifier } from '../notifications/notifications.notifier.js';
import { workNotices } from '../notifications/work-notices.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';

const log = logger.child('SystemSettings');

/** Khóa cấu hình tự động bắn đơn. Chưa có dòng trong DB = BẬT (giữ hành vi cũ). */
export const AUTO_ASSIGN_KEY = 'dispatch.auto_assign_enabled';

/** Đọc cờ tự động bắn đơn (dùng trong transaction của nơi gọi). Giá trị lạ -> coi như bật. */
export async function isAutoAssignEnabled(repo) {
  const row = await repo.get(AUTO_ASSIGN_KEY);
  return row ? row.setting_value !== false : true;
}

const dispatchSettingsSchema = z.object({ auto_assign_enabled: z.boolean() }).strict();

// Dòng cấu hình -> response; chưa có dòng thì auto_assign_enabled = true, updated_by/updated_at = null.
const toDispatchSettings = (row) => ({
  auto_assign_enabled: row ? row.setting_value !== false : true,
  updated_by: row?.updated_by == null ? null : toId(row.updated_by),
  updated_at: toIsoTimestamp(row?.updated_at ?? null),
});

/**
 * Cấu hình điều phối đổi được trên web: GET / PUT /office/dispatch/settings.
 * Đổi cờ ghi log.auth (hiện trong nhật ký thao tác của ADMIN): ai tắt / bật lúc nào.
 */
export function createSystemSettingsService({
  transaction = withTransaction,
  repository = createSystemSettingsRepository,
  notifier = defaultNotifier,
} = {}) {
  return {
    // Đọc cấu hình điều phối hiện tại.
    async getDispatchSettings() {
      return toDispatchSettings(await repository().get(AUTO_ASSIGN_KEY));
    },

    // Bật/tắt tự động phân công trong một transaction; luôn ghi DB (kể cả cùng giá trị) nhưng chỉ thông báo + log khi cờ thật sự đổi.
    async updateDispatchSettings(actorId, input) {
      const data = parseOrThrow(dispatchSettingsSchema, input ?? {}, 'Cấu hình điều phối không hợp lệ.');
      const { before, after } = await transaction(async (client) => {
        const repo = repository(client);
        const previous = await isAutoAssignEnabled(repo);
        const row = await repo.set(AUTO_ASSIGN_KEY, data.auto_assign_enabled, actorId);
        // Chỉ báo văn phòng khi cờ thật sự đổi (lưu lại cùng giá trị thì không làm phiền).
        if (previous !== data.auto_assign_enabled)
          await notifier(client).permission(PERMISSIONS.REQUEST_MANAGE,
            workNotices.autoDispatchToggled(data.auto_assign_enabled), { except: actorId });
        return { before: previous, after: row };
      });
      if (before !== data.auto_assign_enabled) {
        log.auth('SYSTEM_SETTING_CHANGED', actorId,
          `${AUTO_ASSIGN_KEY}: ${before} -> ${data.auto_assign_enabled}`,
          { meta: { key: AUTO_ASSIGN_KEY, from: before, to: data.auto_assign_enabled } });
      }
      return toDispatchSettings(after);
    },
  };
}
