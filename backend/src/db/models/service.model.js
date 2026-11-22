import createReadModel from './readModel.js';

// Mô tả bảng dịch vụ; mỗi dịch vụ thuộc một danh mục.
const ServiceModel = createReadModel({
  table: 'service',
  primaryKey: ["service_id"],
  columns: [
    'service_id',
    'category_id',
    'service_name',
    'description',
    'base_price',
    'is_active',
    'warranty_days',
    'created_at',
    'updated_at',
  ],
  generatedColumns: [],
  hiddenColumns: [],
});

export default ServiceModel;
