import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { createApp } from '../src/app.js';
import { createServiceCategoryService } from '../src/services/service-category.service.js';
import { createTechnicianSpecialtyService } from '../src/services/technician-specialty.service.js';
import { env } from '../src/config/env.js';

test('HTTP Routes: /admin/service-categories & /admin/technicians/:user_id/specialties', async (t) => {
  const adminToken = '1111111111111111111111111111111111111111111111111111111111111111';
  const customerToken = '2222222222222222222222222222222222222222222222222222222222222222';

  const mockAdmin = {
    user_id: 1,
    username: 'admin',
    account_status: 'ACTIVE',
    role: { role_code: 'ADMIN', role_name: 'Quản trị viên' },
  };

  const mockCustomer = {
    user_id: 2,
    username: 'customer',
    account_status: 'ACTIVE',
    role: { role_code: 'CUSTOMER', role_name: 'Khách hàng' },
  };

  const fakeSessionService = {
    async authenticate(token) {
      if (token === adminToken) return mockAdmin;
      if (token === customerToken) return mockCustomer;
      throw new Error('Invalid token');
    },
  };

  let categories = [
    {
      category_id: 1,
      category_name: 'Điện lạnh',
      description: 'Dịch vụ điện lạnh',
      is_active: true,
      created_at: new Date('2026-11-01T00:00:00.000Z'),
      updated_at: new Date('2026-11-01T00:00:00.000Z'),
    },
  ];

  const fakeCategoryRepo = {
    async listCategories() {
      return { items: categories, total: categories.length, page: 1, limit: 20, totalPages: 1 };
    },
    async findCategoryById(id) {
      return categories.find((c) => c.category_id === Number(id)) || null;
    },
    async findCategoryByName(name, excludeId) {
      return categories.find(
        (c) => c.category_name.toLowerCase() === name.toLowerCase() && c.category_id !== excludeId,
      ) || null;
    },
    async createCategory({ category_name, description, is_active }) {
      const newCat = {
        category_id: categories.length + 1,
        category_name,
        description,
        is_active,
        created_at: new Date('2026-11-02T00:00:00.000Z'),
        updated_at: new Date('2026-11-02T00:00:00.000Z'),
      };
      categories.push(newCat);
      return newCat;
    },
    async updateCategory(id, data) {
      const cat = categories.find((c) => c.category_id === Number(id));
      Object.assign(cat, data, { updated_at: new Date('2026-11-02T01:00:00.000Z') });
      return cat;
    },
    async updateCategoryStatus(id, isActive) {
      const cat = categories.find((c) => c.category_id === Number(id));
      cat.is_active = isActive;
      cat.updated_at = new Date('2026-11-02T01:00:00.000Z');
      return cat;
    },
  };

  let technicianSpecialties = [];
  const fakeSpecialtyRepo = {
    async findTechnicianAccount(id) {
      if (id === 10) {
        return { user_id: 10, account_status: 'ACTIVE', role: { role_code: 'TECHNICIAN' } };
      }
      return null;
    },
    async findSpecialtiesByTechnicianId(id) {
      return technicianSpecialties.filter((s) => s.technician_id === id);
    },
    async findCategoriesByIds(ids) {
      return categories.filter((c) => ids.includes(c.category_id));
    },
    async replaceSpecialties(technicianId, categoryIds, maintainedBy) {
      technicianSpecialties = categoryIds.map((cid) => {
        const cat = categories.find((c) => c.category_id === cid);
        return {
          technician_id: technicianId,
          category_id: cid,
          maintained_by: maintainedBy,
          created_at: new Date('2026-11-02T02:00:00.000Z'),
          updated_at: new Date('2026-11-02T02:00:00.000Z'),
          category: cat,
        };
      });
      return technicianSpecialties;
    },
  };

  const serviceCategoryService = createServiceCategoryService(fakeCategoryRepo);
  const technicianSpecialtyService = createTechnicianSpecialtyService(fakeSpecialtyRepo, (w) => w());

  const app = createApp({
    sessionService: fakeSessionService,
    serviceCategoryService,
    technicianSpecialtyService,
  });

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;

  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });

  // 1. Chặn 401 khi chưa đăng nhập
  const unauthRes = await fetch(`${base}/admin/service-categories`);
  assert.equal(unauthRes.status, 401);
  const unauthBody = await unauthRes.json();
  assert.equal(unauthBody.code, 'UNAUTHENTICATED');

  // 2. Chặn 403 khi đăng nhập bằng vai trò không phải ADMIN (CUSTOMER)
  const forbiddenRes = await fetch(`${base}/admin/service-categories`, {
    headers: { Authorization: `Bearer ${customerToken}` },
  });
  assert.equal(forbiddenRes.status, 403);
  const forbiddenBody = await forbiddenRes.json();
  assert.equal(forbiddenBody.code, 'FORBIDDEN');

  // 3. GET /admin/service-categories thành công với ADMIN
  const listRes = await fetch(`${base}/admin/service-categories`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  assert.equal(listBody.success, true);
  assert.equal(listBody.code, 'SERVICE_CATEGORIES_RETRIEVED');
  assert.equal(listBody.data.items.length, 1);
  assert.equal(listBody.data.items[0].category_id, '1');

  // 4. POST /admin/service-categories (Tạo mới)
  const createRes = await fetch(`${base}/admin/service-categories`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ category_name: 'Gia dụng', description: 'Đồ gia dụng' }),
  });
  assert.equal(createRes.status, 201);
  const createBody = await createRes.json();
  assert.equal(createBody.code, 'SERVICE_CATEGORY_CREATED');
  assert.equal(createBody.data.category.category_name, 'Gia dụng');
  assert.equal(createBody.data.category.is_active, true);

  // 5. POST /admin/service-categories trùng tên -> 409
  const dupRes = await fetch(`${base}/admin/service-categories`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ category_name: 'Điện lạnh' }),
  });
  assert.equal(dupRes.status, 409);
  const dupBody = await dupRes.json();
  assert.equal(dupBody.code, 'DUPLICATE_RESOURCE');

  // 6. PATCH /admin/service-categories/:id/status (Bật/tắt)
  const statusRes = await fetch(`${base}/admin/service-categories/1/status`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ is_active: false }),
  });
  assert.equal(statusRes.status, 200);
  const statusBody = await statusRes.json();
  assert.equal(statusBody.data.category.is_active, false);

  // 7. GET /admin/technicians/:user_id/specialties
  const specRes = await fetch(`${base}/admin/technicians/10/specialties`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(specRes.status, 200);
  const specBody = await specRes.json();
  assert.equal(specBody.code, 'SPECIALTIES_RETRIEVED');
  assert.equal(specBody.data.technician_id, '10');

  // 8. PUT /admin/technicians/:user_id/specialties (Gán chuyên môn)
  // category 1 đang bị tắt (is_active: false), gán sẽ bị từ chối 400
  const putInactiveRes = await fetch(`${base}/admin/technicians/10/specialties`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ category_ids: ['1'] }),
  });
  assert.equal(putInactiveRes.status, 400);
  const putInactiveBody = await putInactiveRes.json();
  assert.equal(putInactiveBody.code, 'CATEGORY_INACTIVE');

  // Gán category 2 (đang bật)
  const putOkRes = await fetch(`${base}/admin/technicians/10/specialties`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ category_ids: ['2'] }),
  });
  assert.equal(putOkRes.status, 200);
  const putOkBody = await putOkRes.json();
  assert.equal(putOkBody.code, 'SPECIALTIES_UPDATED');
  assert.equal(putOkBody.data.specialties.length, 1);
  assert.equal(putOkBody.data.specialties[0].category_id, '2');
  assert.equal(putOkBody.data.specialties[0].maintained_by, '1');
});

