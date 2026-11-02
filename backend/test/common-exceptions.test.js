import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HttpStatus,
  AppException,
  ResourceNotFoundException,
  DuplicateResourceException,
  ForeignKeyException,
  BusinessRuleException,
  BadRequestException,
  ValidationException,
  UnauthorizedException,
  ForbiddenException,
  ConflictException,
} from '../src/common/exceptions/index.js';
import { AppError } from '../src/utils/app-error.js';

test('Common Exceptions: status codes, codes, messages, and inheritance', () => {
  // 1. HttpStatus codes
  assert.equal(HttpStatus.OK, 200);
  assert.equal(HttpStatus.CREATED, 201);
  assert.equal(HttpStatus.BAD_REQUEST, 400);
  assert.equal(HttpStatus.UNAUTHORIZED, 401);
  assert.equal(HttpStatus.FORBIDDEN, 403);
  assert.equal(HttpStatus.NOT_FOUND, 404);
  assert.equal(HttpStatus.CONFLICT, 409);
  assert.equal(HttpStatus.UNPROCESSABLE_ENTITY, 422);

  // 2. ResourceNotFoundException
  const notFound = new ResourceNotFoundException('Danh mục dịch vụ', 99);
  assert.ok(notFound instanceof AppError);
  assert.ok(notFound instanceof AppException);
  assert.equal(notFound.status, 404);
  assert.equal(notFound.code, 'RESOURCE_NOT_FOUND');
  assert.ok(notFound.message.includes("Danh mục dịch vụ '99' không tồn tại"));

  // 3. DuplicateResourceException
  const duplicate = new DuplicateResourceException('Danh mục dịch vụ', ['category_name']);
  assert.ok(duplicate instanceof AppError);
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.code, 'DUPLICATE_RESOURCE');
  assert.ok(duplicate.message.includes('category_name'));

  // 4. ForeignKeyException
  const fk = new ForeignKeyException('technician_specialty', 'category_id');
  assert.ok(fk instanceof AppError);
  assert.equal(fk.status, 409);
  assert.equal(fk.code, 'FOREIGN_KEY_VIOLATION');

  // 5. BusinessRuleException
  const biz = new BusinessRuleException('Thợ phải có trạng thái ACTIVE.', 'TECHNICIAN_NOT_ACTIVE');
  assert.ok(biz instanceof AppError);
  assert.equal(biz.status, 400);
  assert.equal(biz.code, 'TECHNICIAN_NOT_ACTIVE');
  assert.equal(biz.message, 'Thợ phải có trạng thái ACTIVE.');

  // 6. BadRequestException & ValidationException
  const badReq = new BadRequestException('ID không hợp lệ');
  assert.equal(badReq.status, 400);
  assert.equal(badReq.code, 'BAD_REQUEST');

  const val = new ValidationException('Sai định dạng', [{ field: 'name' }]);
  assert.equal(val.status, 400);
  assert.equal(val.code, 'VALIDATION_ERROR');
  assert.deepEqual(val.details, [{ field: 'name' }]);

  // 7. UnauthorizedException & ForbiddenException
  const unauth = new UnauthorizedException();
  assert.equal(unauth.status, 401);
  assert.equal(unauth.code, 'UNAUTHENTICATED');

  const forbidden = new ForbiddenException();
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.code, 'FORBIDDEN');

  // 8. ConflictException
  const conflict = new ConflictException('Dữ liệu xung đột');
  assert.equal(conflict.status, 409);
  assert.equal(conflict.code, 'CONFLICT');
});

