// Op, Transaction: toán tử truy vấn và mức khóa dòng UPDATE của Sequelize; ormContext: lấy models và transaction options.
import { Op, Transaction } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';

// Ca làm việc của thợ (technician_shift) và việc đã hẹn theo ngày. Chỉ SQL qua ORM.
export function createTechnicianShiftsRepository(context) {
  const { models, options } = ormContext(context);
  // Các model liên quan: ca thợ, tài khoản/hồ sơ/vai trò thợ, phân công, lượt sửa và đơn hàng.
  const {
    technician_shift: Shift, user_account: UserAccount, user_information: UserInformation, role: Role,
    technician_assignment: Assignment, repair_visit: Visit, service_request: Request,
  } = models;

  // technicianInclude: cấu hình JOIN lấy mã nhân viên và họ tên thợ kèm theo mỗi ca/việc.
  const technicianInclude = {
    model: UserAccount, as: 'technician', required: false, attributes: ['user_id', 'username', 'employee_code'],
    include: [{ model: UserInformation, as: 'profile', required: false, attributes: ['full_name'] }],
  };
  // Khoảng [start, end) giao nhau với ca.
  const overlaps = (start, end) => ({ starts_at: { [Op.lt]: end }, ends_at: { [Op.gt]: start } });

  return {
    // Khóa tài khoản thợ: tạo / sửa ca của cùng một thợ chạy tuần tự, không lọt ca chồng nhau.
    async lockTechnician(technicianId) {
      const row = await UserAccount.findOne({
        ...options, where: { user_id: technicianId }, attributes: ['user_id', 'account_status'],
        include: [{ model: Role, as: 'role', required: true, attributes: ['role_code'], where: { role_code: 'TECHNICIAN' } }],
        ...(options.transaction ? { lock: { level: Transaction.LOCK.UPDATE, of: UserAccount } } : {}),
      });
      return row ? row.get({ plain: true }) : null;
    },

    async findShift(shiftId, { forUpdate = false } = {}) {
      return Shift.findOne({ ...options, where: { shift_id: shiftId }, raw: true,
        ...(forUpdate && options.transaction ? { lock: { level: Transaction.LOCK.UPDATE, of: Shift } } : {}) });
    },

    // Ca chưa hủy của thợ giao với [start, end), trừ ca đang sửa.
    async findOverlap(technicianId, start, end, exceptShiftId = null) {
      return Shift.findOne({
        ...options, raw: true, attributes: ['shift_id', 'starts_at', 'ends_at'],
        where: {
          technician_id: technicianId, shift_status: { [Op.ne]: 'CANCELLED' }, ...overlaps(start, end),
          ...(exceptShiftId ? { shift_id: { [Op.ne]: exceptShiftId } } : {}),
        },
      });
    },

    async insertShift(fields) {
      const created = await Shift.create(fields, { ...options });
      return created.get({ plain: true });
    },

    async updateShift(shiftId, fields) {
      await Shift.update({ ...fields, updated_at: new Date() }, { ...options, where: { shift_id: shiftId } });
    },

    async getShift(shiftId) {
      const row = await Shift.findOne({ ...options, where: { shift_id: shiftId }, include: [technicianInclude] });
      return row ? row.get({ plain: true }) : null;
    },

    // Ca giao với [start, end), cũ trước.
    async listShifts({ start, end, technicianIds = null, includeCancelled = false }) {
      const rows = await Shift.findAll({
        ...options,
        where: {
          ...overlaps(start, end),
          ...(technicianIds ? { technician_id: { [Op.in]: technicianIds } } : {}),
          ...(includeCancelled ? {} : { shift_status: { [Op.ne]: 'CANCELLED' } }),
        },
        include: [technicianInclude],
        order: [['starts_at', 'ASC'], ['shift_id', 'ASC']],
      });
      return rows.map((r) => r.get({ plain: true }));
    },

    // Việc đã hẹn trong [start, end): phân công chưa hủy, lượt đến chưa hủy, theo giờ hẹn của lượt đến.
    async listJobs({ start, end, technicianIds = null }) {
      const rows = await Assignment.findAll({
        ...options,
        where: {
          assignment_status: { [Op.ne]: 'CANCELLED' },
          ...(technicianIds ? { technician_id: { [Op.in]: technicianIds } } : {}),
        },
        attributes: ['assignment_id', 'technician_id', 'assignment_status'],
        include: [
          {
            model: Visit, as: 'visit', required: true,
            attributes: ['visit_id', 'visit_number', 'visit_status', 'scheduled_start', 'scheduled_end'],
            where: { visit_status: { [Op.ne]: 'CANCELLED' }, scheduled_start: { [Op.gte]: start, [Op.lt]: end } },
            include: [{ model: Request, as: 'request', required: true, attributes: ['request_id', 'request_code', 'request_status'] }],
          },
          technicianInclude,
        ],
        order: [[{ model: Visit, as: 'visit' }, 'scheduled_start', 'ASC'], ['assignment_id', 'ASC']],
      });
      return rows.map((r) => r.get({ plain: true }));
    },
  };
}
