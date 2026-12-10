import { logger } from '../../shared/utils/logger.js';
import { AppError } from '../../shared/utils/app-error.js';
import { parseOrThrow } from '../../shared/utils/validation.js';
import { toId } from '../../shared/utils/format.js';
import { createImageStorage } from '../../shared/utils/image-storage.js';
import { toMediaUrl } from '../../shared/utils/media-url.js';
import { env } from '../../config/env.js';
import { withTransaction } from '../../db/transaction.js';
import { createBaseService } from '../../shared/base.service.js';
import { detectImageMime, cleanFileName } from '../uploads/uploads.validator.js';
import { createServiceCatalogRepository } from './service-catalog.repository.js';
import { buildServiceWorkbook, readServiceWorkbook } from './service-catalog.excel.js';
import { pageMeta } from '../../shared/utils/response.js';
import {
  toAdminService,
  toAdminServiceListItem,
  toPublicService,
  toPublicServiceListItem,
  toServiceDetailExtras,
  toServiceImage,
  toProcedureTemplateStep,
} from './service-catalog.mapper.js';
import {
  serviceIdParamSchema,
  serviceListQuerySchema,
  createServiceSchema,
  updateServiceSchema,
  serviceStatusSchema,
  serviceImageParamSchema,
  updateServiceImageSchema,
  procedureStepsSchema,
} from './service-catalog.validator.js';

const log = logger.child('ServiceCatalog');

// Số ảnh tối đa trong gallery của một dịch vụ.
const MAX_IMAGES_PER_SERVICE = 10;

// Kiểm tra ID dịch vụ trên URL, sai -> 400.
function parseServiceId(serviceId) {
  const parsed = serviceIdParamSchema.safeParse({ id: serviceId });
  if (!parsed.success) throw new AppError(400, 'VALIDATION_ERROR', 'Invalid service ID.');
  return parsed.data.id;
}

// Quản trị dịch vụ (ADMIN, MANAGER): tạo, sửa, bật/tắt, ảnh, import/export Excel; không xóa cứng.
export function createServiceCatalogService({
  transaction = withTransaction,
  repository = createServiceCatalogRepository,
  storage = createImageStorage({ rootDir: env.UPLOAD_DIR }),
} = {}) {
  const base = createBaseService({ transaction, repository });
  // Dịch vụ / ảnh không có -> 404.
  const serviceFound = (row) => base.orNotFound(row, 'SERVICE_NOT_FOUND', 'Service not found.');
  const imageFound = (row) => base.orNotFound(row, 'IMAGE_NOT_FOUND', 'Image not found.');
  // Khóa danh mục; requireActive dùng khi tạo, chuyển danh mục hoặc bật lại dịch vụ.
  async function lockCategory(services, categoryId, { requireActive }) {
    const category = base.orNotFound(await services.findCategoryById(categoryId, { forUpdate: true }), 'CATEGORY_NOT_FOUND', 'Service category not found.');
    if (requireActive && !category.is_active)
      throw new AppError(409, 'CATEGORY_INACTIVE', 'The service category is inactive.');
    return category;
  }

  // Tên dịch vụ không được trùng trong cùng danh mục (409 SERVICE_NAME_CONFLICT).
  async function ensureUniqueName(services, categoryId, serviceName, excludeServiceId) {
    if (await services.existsServiceName(categoryId, serviceName, excludeServiceId))
      throw new AppError(409, 'SERVICE_NAME_CONFLICT', 'A service with this name already exists in this category.');
  }

  // Ràng buộc UNIQUE (category_id, service_name) ở DB là lớp chặn cuối khi kiểm tra ở service bị vượt qua.
  const withNameConflict = (work) => base.onUnique(work,
    () => new AppError(409, 'SERVICE_NAME_CONFLICT', 'A service with this name already exists in this category.'));

  // Khóa dòng dịch vụ (cần transaction); không có -> 404.
  async function lockService(services, id) {
    return serviceFound(await services.findServiceById(id, { forUpdate: true }));
  }

  // Tạo/sửa trong transaction có sẵn: dùng chung cho API tạo/sửa và import Excel.
  async function createInTransaction(services, data) {
    await lockCategory(services, data.category_id, { requireActive: true });
    await ensureUniqueName(services, data.category_id, data.service_name);
    return services.insertService(data);
  }

  // Sửa dịch vụ: danh mục phải đang bật khi chuyển danh mục hoặc bật lại dịch vụ; kiểm tra trùng tên khi đổi tên / danh mục.
  async function updateInTransaction(services, id, data) {
    const current = await lockService(services, id);
    const categoryId = data.category_id ?? String(current.category_id);
    const categoryChanged = categoryId !== String(current.category_id);
    const reactivating = data.is_active === true && !current.is_active;
    await lockCategory(services, categoryId, { requireActive: categoryChanged || reactivating });
    if (data.service_name !== undefined || categoryChanged)
      await ensureUniqueName(services, categoryId, data.service_name ?? current.service_name, id);
    await services.updateService(id, data);
  }

  // Kiểm tra file đúng là ảnh theo byte đầu file (không tin đuôi file/Content-Type), trước khi ghi DB hay đĩa.
  function assertImageFiles(files) {
    if (files.some((file) => !detectImageMime(file.buffer))) {
      throw new AppError(415, 'UNSUPPORTED_FILE_TYPE', 'Only JPEG, PNG or WebP images are accepted.');
    }
  }

  // Nén rồi ghi ảnh (đã qua assertImageFiles) ra đĩa. Mỗi file ghi xong được thêm ngay vào `saved` của người gọi;
  // lỗi ở bước sau thì người gọi xóa chúng (cleanupFiles).
  async function saveImageFiles(serviceId, files, saved) {
    const added = [];
    for (const file of files) {
      const stored = await storage.saveImage(file.buffer, `services/${serviceId}`);
      const image = { ...stored, original_file_name: cleanFileName(file.originalname) };
      saved.push(image);
      added.push(image);
    }
    return added;
  }

  // Xóa file ảnh trên storage; lỗi chỉ ghi log cảnh báo, không ném ra.
  async function cleanupFiles(images) {
    await Promise.all(images.map((image) => storage.remove(image.storage_key).catch((error) => {
      log.warn('Failed to delete image file', { storageKey: image.storage_key, error: error.message });
    })));
  }

  // Thêm ảnh đã lưu vào gallery (dịch vụ đã được khóa): nối vào cuối, chưa có ảnh đại diện thì ảnh đầu làm đại diện.
  async function insertImagesInTransaction(services, serviceId, saved, uploadedBy) {
    const existing = await services.listImages(serviceId);
    if (existing.length + saved.length > MAX_IMAGES_PER_SERVICE) {
      throw new AppError(409, 'IMAGE_LIMIT', `Each service can have at most ${MAX_IMAGES_PER_SERVICE} images (currently ${existing.length}).`);
    }
    const nextOrder = existing.reduce((max, image) => Math.max(max, image.sort_order + 1), 0);
    const hasPrimary = existing.some((image) => image.is_primary);
    return services.insertImages(saved.map((image, index) => ({
      service_id: serviceId,
      storage_key: image.storage_key,
      original_file_name: image.original_file_name,
      mime_type: image.mime_type,
      file_size: image.file_size,
      width: image.width,
      height: image.height,
      sort_order: nextOrder + index,
      is_primary: !hasPrimary && index === 0,
      uploaded_by: uploadedBy,
    })));
  }

  // Lưu file ảnh rồi thêm vào gallery, trong transaction đang khóa dịch vụ; file đã ghi nằm trong `saved`.
  async function attachImages(services, serviceId, files, uploadedBy, saved) {
    const stored = await saveImageFiles(serviceId, files, saved);
    return insertImagesInTransaction(services, serviceId, stored, uploadedBy);
  }

  // Tạo/sửa kèm ảnh: chạy work (tạo/sửa, trả service_id) rồi thêm ảnh trong cùng transaction.
  // Ảnh lưu sau khi có service_id (dịch vụ mới chưa có ID); lỗi ở bất kỳ bước nào thì xóa file đã ghi.
  async function saveWithImages(files, account, work) {
    assertImageFiles(files);
    const saved = [];
    try {
      return await withNameConflict(() => base.inTransaction(async (services) => {
        const serviceId = await work(services);
        if (files.length > 0) await attachImages(services, serviceId, files, account.user_id, saved);
        const [row, images] = await Promise.all([services.findServiceById(serviceId), services.listImages(serviceId)]);
        return { service: { ...toAdminService(row), images: images.map(toServiceImage) } };
      }));
    } catch (error) {
      await cleanupFiles(saved);
      throw error;
    }
  }

  // Gallery + số lượt đặt + đánh giá cho màn chi tiết.
  async function detailExtras(serviceId) {
    const services = repository();
    const [images, stats] = await Promise.all([services.listImages(serviceId), services.getServiceStats(serviceId)]);
    return toServiceDetailExtras(images, stats);
  }

  return {
      // Guest/Customer xem trước khi đặt lịch; tắt danh mục là ẩn toàn bộ dịch vụ của nó.
      async listPublicServices() {
        const services = repository();
        const rows = await services.listPublicServices();
        // Ảnh đại diện cho thẻ dịch vụ của app: 1 truy vấn cho cả danh sách (ảnh đã xếp theo sort_order).
        // Ưu tiên ảnh is_primary; dịch vụ chưa chọn ảnh chính thì lấy ảnh đầu tiên.
        const images = rows.length > 0 ? await services.listImages(rows.map((row) => row.service_id)) : [];
        const primaryKeys = new Map();
        for (const image of images) {
          const key = String(image.service_id);
          if (!primaryKeys.has(key) || image.is_primary) primaryKeys.set(key, image.storage_key);
        }
        return { items: rows.map((row) => toPublicServiceListItem(row, primaryKeys.get(String(row.service_id)) ?? null)) };
      },

      // Dịch vụ bị tắt hoặc thuộc danh mục bị tắt trả 404 như không tồn tại.
      async getPublicServiceDetail(serviceId) {
        const id = parseServiceId(serviceId);
        const row = serviceFound(await repository().findPublicServiceById(id));
        return { service: { ...toPublicService(row), ...(await detailExtras(id)) } };
      },

      // Quy trình thực hiện mẫu của dịch vụ công khai; dịch vụ chưa có quy trình -> steps rỗng.
      async getPublicProcedure(serviceId) {
        const id = parseServiceId(serviceId);
        const services = repository();
        serviceFound(await services.findPublicServiceById(id));
        const steps = await services.listProcedureSteps(id);
        return { service_id: toId(id), steps: steps.map(toProcedureTemplateStep) };
      },

      // Quy trình mẫu cho màn quản trị: xem được cả dịch vụ đang ẩn / thuộc danh mục đã tắt.
      async getProcedure(serviceId) {
        const id = parseServiceId(serviceId);
        const services = repository();
        serviceFound(await services.findServiceById(id));
        const steps = await services.listProcedureSteps(id);
        return { service_id: toId(id), steps: steps.map(toProcedureTemplateStep) };
      },

      // Thay toàn bộ quy trình mẫu của dịch vụ (kể cả dịch vụ đang ẩn); chỉ áp dụng cho đơn đặt sau đó.
      async replaceProcedure(serviceId, input) {
        const id = parseServiceId(serviceId);
        const { steps } = parseOrThrow(procedureStepsSchema, input, 'Invalid procedure data.', 'body');
        const rows = await base.inTransaction(async (services) => {
          await lockService(services, id);
          await services.replaceProcedureSteps(id, steps.map((step, index) => ({ ...step, step_no: index + 1 })));
          return services.listProcedureSteps(id);
        });
        log.operation('UPDATE', 'service_procedure_step', { serviceId: id, steps: rows.length });
        return { service_id: toId(id), steps: rows.map(toProcedureTemplateStep) };
      },

      // Danh sách quản trị (kể cả dịch vụ đã ẩn), có phân trang.
      async listServices(query = {}) {
        const filters = parseOrThrow(serviceListQuerySchema, query, 'Invalid data.', 'query');
        const result = await repository().listServices(filters);
        const total = Number(result.total);
        return {
          items: result.items.map(toAdminServiceListItem),
          pagination: pageMeta(filters, total),
        };
      },

      // Chi tiết quản trị (xem được cả dịch vụ đã ẩn).
      async getServiceDetail(serviceId) {
        const id = parseServiceId(serviceId);
        const row = serviceFound(await repository().findServiceById(id));
        return { service: { ...toAdminService(row), ...(await detailExtras(id)) } };
      },

      // files: ảnh gửi kèm (multipart), được thêm vào gallery trong cùng transaction tạo dịch vụ.
      async createService(input, { files = [], account } = {}) {
        const data = parseOrThrow(createServiceSchema, input, 'Invalid service data.', 'body');
        const result = await saveWithImages(files, account, (services) => createInTransaction(services, data));
        log.operation('CREATE', 'service', {
          serviceId: result.service?.service_id, categoryId: result.service?.category_id, images: files.length,
        });
        return result;
      },

      // Cập nhật một phần; chỉ sửa bảng service nên giá đã chốt trong yêu cầu/báo giá cũ giữ nguyên.
      // Ảnh gửi kèm được thêm vào gallery (không thay ảnh cũ); chỉ gửi ảnh mà không có "data" cũng được.
      async updateService(serviceId, input, { files = [], account } = {}) {
        const id = parseServiceId(serviceId);
        const imagesOnly = files.length > 0 && Object.keys(input ?? {}).length === 0;
        const data = imagesOnly ? null : parseOrThrow(updateServiceSchema, input, 'Invalid service data.', 'body');
        const result = await saveWithImages(files, account, async (services) => {
          if (data) await updateInTransaction(services, id, data);
          else await lockService(services, id);
          return id;
        });
        log.operation('UPDATE', 'service', { serviceId: id, images: files.length });
        return result;
      },

      // Bật / tắt dịch vụ; bật lại thì danh mục phải đang bật (409 CATEGORY_INACTIVE).
      async updateServiceStatus(serviceId, input) {
        const id = parseServiceId(serviceId);
        const { is_active } = parseOrThrow(serviceStatusSchema, input, 'Invalid status.', 'body');
        const result = await base.inTransaction(async (services) => {
          const current = await lockService(services, id);
          if (is_active && !current.is_active)
            await lockCategory(services, String(current.category_id), { requireActive: true });
          await services.updateService(id, { is_active });
          return { service: toAdminService(await services.findServiceById(id)) };
        });
        log.operation('UPDATE', 'service', { action: is_active ? 'activate' : 'deactivate', serviceId: id });
        return result;
      },

      // Tải ảnh lên gallery: nén WebP, lưu thư mục UPLOAD_DIR/services/<id>/, lưu đường dẫn vào service_image.
      async addServiceImages(serviceId, files, account) {
        const id = parseServiceId(serviceId);
        if (!files?.length) {
          throw new AppError(400, 'VALIDATION_ERROR', 'No image selected.', [{ field: 'files', message: 'Send images in the "files" field.' }]);
        }
        serviceFound(await repository().findServiceById(id));
        assertImageFiles(files);
        // Nén ảnh trước transaction để không giữ khóa dịch vụ trong lúc sharp xử lý.
        const saved = [];
        try {
          await saveImageFiles(id, files, saved);
          const rows = await base.inTransaction(async (services) => {
            await lockService(services, id);
            return insertImagesInTransaction(services, id, saved, account.user_id);
          });
          log.operation('CREATE', 'service_image', { serviceId: id, count: rows.length });
          return { images: rows.map(toServiceImage) };
        } catch (error) {
          await cleanupFiles(saved);
          throw error;
        }
      },

      // Đặt ảnh đại diện (bỏ đại diện cũ trước) và/hoặc đổi thứ tự; trả lại cả gallery.
      async updateServiceImage(serviceId, imageId, input) {
        const ids = parseOrThrow(serviceImageParamSchema, { id: serviceId, imageId }, 'Invalid ID.', 'id');
        const data = parseOrThrow(updateServiceImageSchema, input, 'Invalid image data.', 'body');
        const images = await base.inTransaction(async (services) => {
          await lockService(services, ids.id);
          imageFound(await services.findImage(ids.id, ids.imageId));
          if (data.is_primary) await services.clearPrimaryImage(ids.id);
          await services.updateImage(ids.imageId, data);
          return services.listImages(ids.id);
        });
        log.operation('UPDATE', 'service_image', { serviceId: ids.id, imageId: ids.imageId });
        return { images: images.map(toServiceImage) };
      },

      // Xóa dòng DB trong transaction rồi mới xóa file; xóa ảnh đại diện thì ảnh kế tiếp làm đại diện.
      async deleteServiceImage(serviceId, imageId) {
        const ids = parseOrThrow(serviceImageParamSchema, { id: serviceId, imageId }, 'Invalid ID.', 'id');
        const { removed, images } = await base.inTransaction(async (services) => {
          await lockService(services, ids.id);
          const image = imageFound(await services.findImage(ids.id, ids.imageId));
          await services.deleteImage(ids.imageId);
          let rest = await services.listImages(ids.id);
          if (image.is_primary && rest.length > 0) {
            await services.updateImage(rest[0].image_id, { is_primary: true });
            rest = await services.listImages(ids.id);
          }
          return { removed: image, images: rest };
        });
        await cleanupFiles([removed]);
        log.operation('DELETE', 'service_image', { serviceId: ids.id, imageId: ids.imageId });
        return { images: images.map(toServiceImage) };
      },

      // Xuất toàn bộ dịch vụ (kể cả đã ẩn) ra .xlsx; baseUrl để link ảnh trong file mở được từ ngoài hệ thống.
      async exportServices({ baseUrl }) {
        const services = repository();
        const rows = await services.listAllServices();
        const images = rows.length ? await services.listImages(rows.map((row) => row.service_id)) : [];
        const byService = new Map();
        for (const image of images) {
          const key = String(image.service_id);
          if (!byService.has(key)) byService.set(key, []);
          byService.get(key).push(image);
        }
        const buffer = await buildServiceWorkbook(
          rows.map((row) => ({ ...row, images: byService.get(String(row.service_id)) ?? [] })),
          { thumbnail: storage.thumbnail, imageUrl: (storageKey) => baseUrl + toMediaUrl(storageKey) },
        );
        log.operation('EXPORT', 'service', { count: rows.length });
        return buffer;
      },

      // Nhập từ .xlsx: dòng có service_id -> cập nhật, không có -> tạo mới; ảnh dán ở cột new_images được thêm vào gallery.
      // Tất cả hoặc không: một dòng lỗi thì không ghi dòng nào và báo lỗi kèm số dòng.
      async importServices(file, account) {
        if (!file?.buffer?.length) {
          throw new AppError(400, 'VALIDATION_ERROR', 'No file selected.', [{ field: 'file', message: 'Send the .xlsx file in the "file" field.' }]);
        }
        const rows = await readServiceWorkbook(file.buffer);

        const errors = [];
        const plans = rows.map(({ rowNumber, values, images }) => {
          const { service_id: rawId, ...fields } = values;
          const schema = rawId === undefined ? createServiceSchema : updateServiceSchema;
          const input = Object.fromEntries(Object.entries({
            ...fields,
            // Ô mô tả trống: tạo mới để NULL; cập nhật thì xóa mô tả cũ (file Excel là toàn bộ dữ liệu của dòng).
            description: fields.description === undefined ? (rawId === undefined ? undefined : null) : String(fields.description),
            service_name: fields.service_name === undefined ? undefined : String(fields.service_name),
          }).filter(([, value]) => value !== undefined));
          const parsedId = rawId === undefined ? { success: true } : serviceIdParamSchema.safeParse({ id: String(rawId) });
          const parsed = schema.safeParse(input);
          if (!parsedId.success) errors.push({ field: `row ${rowNumber}.service_id`, message: 'Invalid service ID.' });
          if (!parsed.success) {
            for (const issue of parsed.error.issues) {
              errors.push({ field: `row ${rowNumber}.${issue.path.join('.') || 'row'}`, message: issue.message });
            }
          }
          if (images.some((buffer) => !detectImageMime(buffer))) {
            errors.push({ field: `row ${rowNumber}.new_images`, message: 'Only JPEG, PNG or WebP images are accepted.' });
          }
          return { rowNumber, id: parsedId.data?.id, data: parsed.data, images };
        });
        if (errors.length > 0) throw new AppError(400, 'VALIDATION_ERROR', 'The Excel file contains invalid data.', errors.slice(0, 100));

        // Dịch vụ mới chưa có ID nên ảnh được lưu sau khi tạo; ảnh đã ghi được xóa nếu transaction lỗi.
        const saved = [];
        const summary = { created: 0, updated: 0, images: 0 };
        try {
          await withNameConflict(() => base.inTransaction(async (services) => {
            for (const plan of plans) {
              try {
                let serviceId = plan.id;
                if (serviceId) {
                  await updateInTransaction(services, serviceId, plan.data);
                  summary.updated += 1;
                } else {
                  serviceId = await createInTransaction(services, plan.data);
                  summary.created += 1;
                }
                if (plan.images.length > 0) {
                  const files = plan.images.map((buffer) => ({ buffer, originalname: 'excel-import' }));
                  await attachImages(services, serviceId, files, account.user_id, saved);
                  summary.images += files.length;
                }
              } catch (error) {
                if (error instanceof AppError) {
                  throw new AppError(error.status, error.code, `Row ${plan.rowNumber}: ${error.message}`, error.details);
                }
                throw error;
              }
            }
          }));
        } catch (error) {
          await cleanupFiles(saved);
          throw error;
        }
        log.operation('IMPORT', 'service', summary);
        return summary;
      },
    };
}
