// Lệnh cục bộ tạo ADMIN đầu tiên trong Development/Test; không ghi đè tài khoản hiện có.
import { env } from '../src/config/env.js';
import { sequelize } from '../src/config/sequelize.js';
import { getModels } from '../src/db/sequelize.models.js';
import { signupSchema } from '../src/modules/auth/auth.validator.js';
import { createUserRepository } from '../src/modules/users/user.repository.js';
import { withTransaction } from '../src/db/transaction.js';
import { hashPassword } from '../src/shared/utils/password.js';
try {
  if (!['development', 'test'].includes(env.NODE_ENV)) throw new Error('Bootstrap only allowed in Development/Test.');
  // Cùng luật trường tài khoản với đăng ký; role ADMIN gán cố định khi insert bên dưới.
  const input = signupSchema.parse({ username: process.env.BOOTSTRAP_USERNAME,
    email: process.env.BOOTSTRAP_EMAIL, full_name: process.env.BOOTSTRAP_FULL_NAME,
    password: process.env.BOOTSTRAP_PASSWORD, confirm_password: process.env.BOOTSTRAP_PASSWORD });
  const passwordHash = await hashPassword(input.password);
  await withTransaction(async client => {
    // Hai lần bootstrap cùng khóa role ADMIN; lần sau đọc được ADMIN mà lần trước đã tạo.
    const { role: Role, user_account: Account } = getModels();
    const role = await Role.findOne({ where: { role_code: 'ADMIN' }, transaction: client, lock: client.LOCK.UPDATE });
    if (!role) throw new Error('ADMIN role missing; apply database/schema.sql and database/seed.sql first.');
    if (await Account.count({ where: { role_id: role.role_id }, transaction: client })) {
      throw new Error('ADMIN already exists. Use the authenticated account management API.');
    }
    const users = createUserRepository(client);
    const id = await users.insertAccount({username:input.username,email:input.email,passwordHash,roleCode:'ADMIN'});
    if (!id) throw new Error('ADMIN role missing; apply database/schema.sql and database/seed.sql first.');
    await users.insertProfile({userId:id,full_name:input.full_name,phone:null});
  });
  console.log('First ADMIN created. Password is not printed.');
} catch (error) {
  console.error(error.name === 'ZodError' ? 'Invalid BOOTSTRAP_* input.' : (error.code || error.message));
  process.exitCode = 1;
} finally { await sequelize.close(); }
