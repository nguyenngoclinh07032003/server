import { Transaction } from 'sequelize';
import { sequelize } from '../config/sequelize.js';
import { getModels } from '../models/sequelize.models.js';

// Truyền đúng transaction vào ORM; context test có thể mở/đóng transaction sau khi tạo repository.
export function ormContext(context) {
  const database = context instanceof Transaction ? context.sequelize : context?.sequelize ?? sequelize;
  const options = { get transaction() { return context instanceof Transaction ? context : context?.transaction; } };
  return { models: getModels(database), database, options };
}
