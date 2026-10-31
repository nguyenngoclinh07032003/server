import { after } from 'node:test';
import { createSequelize, sequelize } from '../src/config/sequelize.js';

// Fixture dùng Sequelize thật; SQL chỉ dành cho chuẩn bị/kiểm chứng dữ liệu test độc lập.
after(() => sequelize.close());
export class TestDatabase {
  constructor({ connectionString }) { this.sequelize = createSequelize(connectionString); }
  connect() { return this.sequelize.authenticate(); }
  async query(sql, bind = []) {
    if (sql === 'BEGIN') { this.transaction = await this.sequelize.transaction(); return { rows: [] }; }
    if (sql === 'COMMIT' || sql === 'ROLLBACK') {
      const current = this.transaction; this.transaction = undefined;
      if (current) await current[sql === 'COMMIT' ? 'commit' : 'rollback']();
      return { rows: [] };
    }
    const [rows, metadata] = await this.sequelize.query(sql, { bind, transaction: this.transaction });
    return { rows, rowCount: metadata?.rowCount };
  }
  async end() {
    if (this.transaction) await this.query('ROLLBACK');
    await this.sequelize.close();
  }
}
