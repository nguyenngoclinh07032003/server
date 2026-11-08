import createReadModel from './readModel.js';

// Mô tả bảng danh mục dịch vụ; một danh mục có nhiều dịch vụ.
const ServiceCategoryModel = createReadModel({
  table: 'service_category',
  primaryKey: ["category_id"],
  columns: [
    'category_id',
    'category_name',
    'description',
    'is_active',
    'type_icon',
    'icon',
    'color_icon',
    'created_at',
    'updated_at',
  ],
  generatedColumns: [],
  hiddenColumns: [],
});

export default ServiceCategoryModel;
