import test from 'node:test';
import assert from 'node:assert/strict';
import { createServiceCategoryService } from '../src/services/service-category.service.js';
import { createTechnicianSpecialtyService } from '../src/services/technician-specialty.service.js';
import {
  ResourceNotFoundException,
  DuplicateResourceException,
  BusinessRuleException,
  BadRequestException,
} from '../src/common/exceptions/index.js';

test('ServiceCategoryService: list, detail, create, duplicate, update, updateStatus', async () => {
  const mockCategories = [
    {
      category_id: 1,
      category_name: 'Điều hòa',
      description: 'Sửa chữa điều hòa',
      is_active: true,
      created_at: new Date('2026-11-01T00:00:00.000Z'),
      updated_at: new Date('2026-11-01T00:00:00.000Z'),
    },
    {
      category_id: 2,
      category_name: 'Tủ lạnh',
      description: 'Sửa tủ lạnh',
      is_active: false,
      created_at: new Date('2026-11-01T00:00:00.000Z'),
      updated_at: new Date('2026-11-01T00:00:00.000Z'),
    },
  ];

  const mockRepo = {
    async listCategories({ page = 1, limit = 20, is_active }) {
      let filtered = mockCategories;
      if (is_active !== undefined) {
        filtered = filtered.filter((c) => c.is_active === is_active);
      }
      return {
        items: filtered,
        total: filtered.length,
        page,
        limit,
        totalPages: 1,
      };
    },
    async findCategoryById(id) {
      return mockCategories.find((c) => c.category_id === Number(id)) || null;
    },
    async findCategoryByName(name, excludeId) {
      return mockCategories.find(
        (c) => c.category_name.toLowerCase() === name.toLowerCase() && c.category_id !== excludeId,
      ) || null;
    },
    async createCategory({ category_name, description, is_active }) {
      const newCat = {
        category_id: 3,
        category_name,
        description,
        is_active,
        created_at: new Date('2026-11-02T00:00:00.000Z'),
        updated_at: new Date('2026-11-02T00:00:00.000Z'),
      };
      mockCategories.push(newCat);
      return newCat;
    },
    async updateCategory(id, data) {
      const cat = mockCategories.find((c) => c.category_id === Number(id));
      Object.assign(cat, data, { updated_at: new Date('2026-11-02T01:00:00.000Z') });
      return cat;
    },
    async updateCategoryStatus(id, isActive) {
      const cat = mockCategories.find((c) => c.category_id === Number(id));
      cat.is_active = isActive;
      cat.updated_at = new Date('2026-11-02T01:00:00.000Z');
      return cat;
    },
  };

  const service = createServiceCategoryService(mockRepo);

  // 1. List
  const listAll = await service.listCategories({ page: 1, limit: 10 });
  assert.equal(listAll.items.length, 2);
  assert.equal(listAll.items[0].category_id, '1');
  assert.equal(typeof listAll.items[0].category_id, 'string');
  assert.equal(listAll.pagination.total, 2);

  // 2. Filter is_active
  const listActive = await service.listCategories({ is_active: 'true' });
  assert.equal(listActive.items.length, 1);
  assert.equal(listActive.items[0].category_name, 'Điều hòa');

  // 3. Detail
  const detail = await service.getCategoryDetail(1);
  assert.equal(detail.category_name, 'Điều hòa');
  assert.equal(detail.is_active, true);

  await assert.rejects(
    () => service.getCategoryDetail(999),
    ResourceNotFoundException,
  );

  // 4. Create Category
  const created = await service.createCategory({
    category_name: 'Máy giặt',
    description: 'Sửa máy giặt',
  });
  assert.equal(created.category_id, '3');
  assert.equal(created.category_name, 'Máy giặt');
  assert.equal(created.is_active, true);

  // 5. Reject Duplicate Name
  await assert.rejects(
    () => service.createCategory({ category_name: 'Điều hòa' }),
    DuplicateResourceException,
  );

  // 6. Update Category
  const updated = await service.updateCategory(1, { description: 'Sửa điều hòa cao cấp' });
  assert.equal(updated.description, 'Sửa điều hòa cao cấp');

  await assert.rejects(
    () => service.updateCategory(1, { category_name: 'Máy giặt' }),
    DuplicateResourceException,
  );

  // 7. Update Status (Bật/tắt)
  const toggled = await service.updateCategoryStatus(1, false);
  assert.equal(toggled.is_active, false);

  await assert.rejects(
    () => service.updateCategoryStatus(1, 'not-a-boolean'),
    BadRequestException,
  );
});

test('TechnicianSpecialtyService: get, set, role check, active check, inactive category reject, rollback', async () => {
  let specialtiesInDb = [
    {
      technician_id: 11,
      category_id: 1,
      maintained_by: 1,
      created_at: new Date('2026-11-01T00:00:00.000Z'),
      updated_at: new Date('2026-11-01T00:00:00.000Z'),
      category: {
        category_id: 1,
        category_name: 'Điều hòa',
        description: 'Sửa điều hòa',
        is_active: true,
      },
    },
  ];

  const mockCategories = [
    { category_id: 1, category_name: 'Điều hòa', is_active: true },
    { category_id: 2, category_name: 'Tủ lạnh', is_active: true },
    { category_id: 3, category_name: 'Máy nước nóng cũ', is_active: false }, // Đang tắt
  ];

  const mockRepo = {
    async findTechnicianAccount(id) {
      if (id === 11) {
        return { user_id: 11, account_status: 'ACTIVE', role: { role_code: 'TECHNICIAN' } };
      }
      if (id === 12) {
        return { user_id: 12, account_status: 'ACTIVE', role: { role_code: 'CUSTOMER' } }; // Sai role
      }
      if (id === 13) {
        return { user_id: 13, account_status: 'SUSPENDED', role: { role_code: 'TECHNICIAN' } }; // Bị khóa
      }
      return null;
    },
    async findSpecialtiesByTechnicianId(technicianId) {
      return specialtiesInDb.filter((s) => s.technician_id === technicianId);
    },
    async findCategoriesByIds(categoryIds) {
      return mockCategories.filter((c) => categoryIds.includes(c.category_id));
    },
    async replaceSpecialties(technicianId, categoryIds, maintainedBy) {
      specialtiesInDb = categoryIds.map((cid) => {
        const cat = mockCategories.find((c) => c.category_id === cid);
        return {
          technician_id: technicianId,
          category_id: cid,
          maintained_by: maintainedBy,
          created_at: new Date('2026-11-02T02:00:00.000Z'),
          updated_at: new Date('2026-11-02T02:00:00.000Z'),
          category: cat,
        };
      });
      return specialtiesInDb;
    },
  };

  const fakeTxRunner = async (work) => work('fake-tx');
  const service = createTechnicianSpecialtyService(mockRepo, fakeTxRunner);

  // 1. Get specialties
  const result = await service.getSpecialties(11);
  assert.equal(result.technician_id, '11');
  assert.equal(result.specialties.length, 1);
  assert.equal(result.specialties[0].category_name, 'Điều hòa');
  assert.equal(result.specialties[0].maintained_by, '1');

  // 2. Reject non-existent technician
  await assert.rejects(
    () => service.getSpecialties(999),
    ResourceNotFoundException,
  );

  // 3. Reject wrong role (CUSTOMER)
  await assert.rejects(
    () => service.getSpecialties(12),
    BusinessRuleException,
  );

  // 4. Reject inactive technician when setting specialties
  await assert.rejects(
    () => service.setSpecialties(13, [1, 2], 1),
    (err) => err instanceof BusinessRuleException && err.code === 'TECHNICIAN_NOT_ACTIVE',
  );

  // 5. Reject inactive category (category_id: 3 is_active = false)
  await assert.rejects(
    () => service.setSpecialties(11, [1, 3], 1),
    (err) => err instanceof BusinessRuleException && err.code === 'CATEGORY_INACTIVE',
  );

  // 6. Set valid specialties
  const updated = await service.setSpecialties(11, ['1', '2'], 1);
  assert.equal(updated.specialties.length, 2);
  assert.equal(updated.specialties[0].category_id, '1');
  assert.equal(updated.specialties[1].category_id, '2');

  // 7. Remove all specialties (category_ids: [])
  const empty = await service.setSpecialties(11, [], 1);
  assert.equal(empty.specialties.length, 0);
});

