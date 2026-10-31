import { pool } from '../config/database.js';
import { EXTENSION_STATUS } from '../constants/workflow.js';

export function createTechnicianRepository(db = pool) {
  return {
    // 20. Technician Dashboard: Tổng hợp số việc đang nhận, đã xong, ca trực và trạng thái vị trí.
    async getDashboardSummary(technicianId) {
      const [countsRes, shiftsRes, location] = await Promise.all([
        db.query(
          `SELECT
             COUNT(*) FILTER (WHERE ended_at IS NULL AND completed_at IS NULL)::int AS active_assignments,
             COUNT(*) FILTER (WHERE completed_at IS NOT NULL)::int AS completed_assignments,
             COUNT(*)::int AS total_assignments
           FROM hrmss.technician_assignment
           WHERE technician_id = $1`,
          [technicianId],
        ),
        db.query(
          `SELECT shift_id::text, starts_at, ends_at, shift_status, status_reason
           FROM hrmss.technician_shift
           WHERE technician_id = $1 AND ends_at >= (statement_timestamp() AT TIME ZONE 'UTC')
           ORDER BY starts_at ASC LIMIT 5`,
          [technicianId],
        ),
        this.getLocation(technicianId),
      ]);

      return {
        counts: countsRes.rows[0] ?? {
          active_assignments: 0,
          completed_assignments: 0,
          total_assignments: 0,
        },
        upcoming_shifts: shiftsRes.rows,
        location,
      };
    },

    // Kiểm tra kỹ thuật viên có đang trong ca trực AVAILABLE hay không.
    async hasActiveAvailableShift(technicianId) {
      const {
        rows: [row],
      } = await db.query(
        `SELECT EXISTS (
           SELECT 1 FROM hrmss.technician_shift
           WHERE technician_id = $1
             AND shift_status = 'AVAILABLE'
             AND starts_at <= (statement_timestamp() AT TIME ZONE 'UTC')
             AND ends_at >= (statement_timestamp() AT TIME ZONE 'UTC')
         ) AS active`,
        [technicianId],
      );
      return Boolean(row?.active);
    },

    // Cập nhật vị trí hiện tại trong user_location_state (tôn trọng ràng buộc chk_user_location_disabled).
    async updateLocation(userId, input) {
      if (!input.location_sharing_enabled) {
        const { rows } = await db.query(
          `INSERT INTO hrmss.user_location_state (
             user_id, location_sharing_enabled, latitude, longitude, location_accuracy,
             location_recorded_at, location_received_at, location_session_expires_at,
             location_state_version, updated_at
           ) VALUES (
             $1, FALSE, NULL, NULL, NULL, NULL, NULL, NULL, 1,
             (statement_timestamp() AT TIME ZONE 'UTC')
           )
           ON CONFLICT (user_id) DO UPDATE SET
             location_sharing_enabled = FALSE,
             latitude = NULL,
             longitude = NULL,
             location_accuracy = NULL,
             location_recorded_at = NULL,
             location_received_at = NULL,
             location_session_expires_at = NULL,
             location_state_version = hrmss.user_location_state.location_state_version + 1,
             updated_at = (statement_timestamp() AT TIME ZONE 'UTC')
           RETURNING user_id::text, location_sharing_enabled, latitude, longitude,
                     location_accuracy, location_recorded_at, location_state_version`,
          [userId],
        );
        return rows[0];
      }

      const { latitude, longitude, accuracy = 0, recorded_at } = input;
      const { rows } = await db.query(
        `INSERT INTO hrmss.user_location_state (
           user_id, location_sharing_enabled, latitude, longitude, location_accuracy,
           location_recorded_at, location_received_at, location_session_expires_at,
           location_state_version, updated_at
         ) VALUES (
           $1, TRUE, $2, $3, $4,
           COALESCE(($5::timestamptz AT TIME ZONE 'UTC'), (statement_timestamp() AT TIME ZONE 'UTC')),
           (statement_timestamp() AT TIME ZONE 'UTC'),
           ((statement_timestamp() AT TIME ZONE 'UTC') + INTERVAL '12 hours'),
           1,
           (statement_timestamp() AT TIME ZONE 'UTC')
         )
         ON CONFLICT (user_id) DO UPDATE SET
           location_sharing_enabled = TRUE,
           latitude = EXCLUDED.latitude,
           longitude = EXCLUDED.longitude,
           location_accuracy = EXCLUDED.location_accuracy,
           location_recorded_at = EXCLUDED.location_recorded_at,
           location_received_at = EXCLUDED.location_received_at,
           location_session_expires_at = EXCLUDED.location_session_expires_at,
           location_state_version = hrmss.user_location_state.location_state_version + 1,
           updated_at = EXCLUDED.updated_at
         RETURNING user_id::text, location_sharing_enabled, latitude, longitude,
                   location_accuracy, location_recorded_at, location_state_version`,
        [userId, latitude, longitude, accuracy, recorded_at ?? null],
      );
      return rows[0];
    },

    // Lấy trạng thái vị trí hiện tại của kỹ thuật viên.
    async getLocation(userId) {
      const { rows } = await db.query(
        `SELECT user_id::text, location_sharing_enabled, latitude, longitude,
                location_accuracy, location_recorded_at, location_state_version
         FROM hrmss.user_location_state WHERE user_id = $1`,
        [userId],
      );
      return rows[0] ?? null;
    },

    // 21. Schedule & Job List: Lấy danh sách ca trực của kỹ thuật viên (UC 37-41).
    async listMyShifts(technicianId, { from, to } = {}) {
      const values = [technicianId];
      const conditions = ['technician_id = $1'];
      if (from) {
        values.push(from);
        conditions.push(`ends_at >= ($${values.length}::timestamptz AT TIME ZONE 'UTC')`);
      }
      if (to) {
        values.push(to);
        conditions.push(`starts_at <= ($${values.length}::timestamptz AT TIME ZONE 'UTC')`);
      }
      const { rows } = await db.query(
        `SELECT shift_id::text, technician_id::text, starts_at, ends_at,
                shift_status, status_reason, created_at, updated_at
         FROM hrmss.technician_shift
         WHERE ${conditions.join(' AND ')}
         ORDER BY starts_at ASC`,
        values,
      );
      return rows;
    },

    // 21. Schedule & Job List: Lấy danh sách công việc được phân công của kỹ thuật viên.
    async listMyAssignments(technicianId, { from, to, scope = 'all' } = {}) {
      const values = [technicianId];
      const conditions = ['a.technician_id = $1'];
      if (scope === 'active') {
        conditions.push('a.ended_at IS NULL AND a.completed_at IS NULL');
      } else if (scope === 'completed') {
        conditions.push('a.completed_at IS NOT NULL');
      }
      if (from) {
        values.push(from);
        conditions.push(`COALESCE(a.planned_end, v.scheduled_end, a.assigned_at) >= ($${values.length}::timestamptz AT TIME ZONE 'UTC')`);
      }
      if (to) {
        values.push(to);
        conditions.push(`COALESCE(a.planned_start, v.scheduled_start, a.assigned_at) <= ($${values.length}::timestamptz AT TIME ZONE 'UTC')`);
      }

      const { rows } = await db.query(
        `SELECT a.assignment_id::text, a.technician_id::text, a.visit_id::text,
                a.assigned_at, a.ended_at, a.assignment_status, a.planned_start, a.planned_end,
                a.started_at, a.completed_at, a.completion_note, a.notes,
                v.visit_number, v.visit_status, v.scheduled_start, v.scheduled_end,
                r.request_id::text, r.request_code, r.request_type, r.problem_description,
                r.service_address_snapshot, r.contact_name_snapshot, r.contact_phone_snapshot,
                r.request_status
         FROM hrmss.technician_assignment a
         JOIN hrmss.repair_visit v ON v.visit_id = a.visit_id
         JOIN hrmss.service_request r ON r.request_id = v.request_id
         WHERE ${conditions.join(' AND ')}
         ORDER BY COALESCE(a.planned_start, a.assigned_at) DESC, a.assignment_id DESC`,
        values,
      );
      return rows;
    },

    // 22. Repair Order Detail: Lấy chi tiết đầy đủ một phân công sửa chữa cho kỹ thuật viên.
    async findAssignmentDetail(assignmentId, technicianId) {
      const {
        rows: [assignment],
      } = await db.query(
        `SELECT a.assignment_id::text, a.technician_id::text, a.visit_id::text,
                a.assigned_at, a.ended_at, a.assignment_status, a.planned_start, a.planned_end,
                a.started_at, a.completed_at, a.completion_note, a.notes,
                v.visit_number, v.visit_status, v.scheduled_start, v.scheduled_end,
                v.work_performed, v.follow_up_reason, v.remaining_work,
                v.testing_result, v.handover_result, v.technical_completed_at,
                v.extension_status, v.extension_reason, v.proposed_end, v.extension_requested_at,
                r.request_id::text, r.request_code, r.request_type, r.problem_description,
                r.service_address_snapshot, r.contact_name_snapshot, r.contact_phone_snapshot,
                r.preferred_time, r.request_status
         FROM hrmss.technician_assignment a
         JOIN hrmss.repair_visit v ON v.visit_id = a.visit_id
         JOIN hrmss.service_request r ON r.request_id = v.request_id
         WHERE a.assignment_id = $1 AND a.technician_id = $2`,
        [assignmentId, technicianId],
      );
      if (!assignment) return null;

      const [servicesRes, diagnosesRes, materialsRes] = await Promise.all([
        db.query(
          `SELECT request_service_id::text, service_id::text, service_name_snapshot, selected_price::text, notes
           FROM hrmss.service_request_service WHERE request_id = $1 ORDER BY request_service_id ASC`,
          [assignment.request_id],
        ),
        db.query(
          `SELECT diagnosis_id::text, recorded_by::text, visit_id::text, symptoms,
                  findings, repair_recommendation, recorded_at
           FROM hrmss.diagnosis WHERE visit_id = $1 ORDER BY diagnosis_id ASC`,
          [assignment.visit_id],
        ),
        db.query(
          `SELECT mu.usage_id::text, mu.material_id::text, m.material_name, m.unit_of_measure,
                  mu.used_quantity::text, mu.recorded_at, mu.notes
           FROM hrmss.material_usage mu
           JOIN hrmss.material m ON m.material_id = mu.material_id
           WHERE mu.visit_id = $1 ORDER BY mu.usage_id ASC`,
          [assignment.visit_id],
        ),
      ]);

      return {
        ...assignment,
        services: servicesRes.rows,
        diagnoses: diagnosesRes.rows,
        material_usages: materialsRes.rows,
      };
    },

    // Cập nhật trạng thái phân công; giữ nguyên completed_at đầu tiên nếu gọi lặp lại (schema line 734).
    async updateAssignmentStatus(assignmentId, technicianId, { status, note }) {
      const now = `(statement_timestamp() AT TIME ZONE 'UTC')`;
      let extraSet = '';
      if (status === 'IN_PROGRESS') {
        extraSet = `, started_at = COALESCE(started_at, ${now})`;
      } else if (status === 'COMPLETED') {
        extraSet = `, completed_at = COALESCE(completed_at, ${now})`;
      } else if (status === 'CANCELLED') {
        extraSet = `, ended_at = COALESCE(ended_at, ${now})`;
      }

      const { rows } = await db.query(
        `UPDATE hrmss.technician_assignment
         SET assignment_status = $3,
             completion_note = COALESCE($4, completion_note),
             updated_at = ${now}
             ${extraSet}
         WHERE assignment_id = $1 AND technician_id = $2
         RETURNING assignment_id::text, technician_id::text, visit_id::text,
                   assignment_status, started_at, completed_at, ended_at, completion_note, updated_at`,
        [assignmentId, technicianId, status, note ?? null],
      );
      return rows[0] ?? null;
    },

    // Kiểm tra kỹ thuật viên có được phân công vào visit_id hay không.
    async isAssignedToVisit(visitId, technicianId) {
      const { rows } = await db.query(
        `SELECT 1 FROM hrmss.technician_assignment
         WHERE visit_id = $1 AND technician_id = $2`,
        [visitId, technicianId],
      );
      return rows.length > 0;
    },

    // Ghi biên bản chẩn đoán sự cố (UC 42-46).
    async insertDiagnosis({ recorded_by, visit_id, symptoms, findings, repair_recommendation }) {
      const { rows } = await db.query(
        `INSERT INTO hrmss.diagnosis (
           recorded_by, visit_id, symptoms, findings, repair_recommendation, recorded_at
         ) VALUES (
           $1, $2, $3, $4, $5, (statement_timestamp() AT TIME ZONE 'UTC')
         )
         RETURNING diagnosis_id::text, recorded_by::text, visit_id::text,
                   symptoms, findings, repair_recommendation, recorded_at, created_at`,
        [recorded_by, visit_id, symptoms ?? null, findings, repair_recommendation ?? null],
      );
      return rows[0];
    },

    // Lấy danh mục vật tư/linh kiện (material).
    async listMaterials() {
      const { rows } = await db.query(
        `SELECT material_id::text, material_name, unit_of_measure, created_at, updated_at
         FROM hrmss.material ORDER BY material_id ASC`,
      );
      return rows;
    },

    // Ghi nhận vật tư sử dụng trong lượt sửa chữa (material_usage).
    async insertMaterialUsage({ recorded_by, visit_id, material_id, used_quantity, notes }) {
      const { rows } = await db.query(
        `INSERT INTO hrmss.material_usage (
           recorded_by, material_id, visit_id, used_quantity, recorded_at, notes
         ) VALUES (
           $1, $2, $3, $4, (statement_timestamp() AT TIME ZONE 'UTC'), $5
         )
         RETURNING usage_id::text, recorded_by::text, material_id::text, visit_id::text,
                   used_quantity::text, recorded_at, notes, created_at`,
        [recorded_by, material_id, visit_id, used_quantity, notes ?? null],
      );
      return rows[0];
    },

    // Cập nhật kết quả công việc trên lượt sửa chữa (work_performed, testing_result, handover_result...).
    async updateVisitWorkResult(visitId, input) {
      const sets = [];
      const values = [visitId];
      for (const col of [
        'work_performed',
        'testing_result',
        'handover_result',
        'remaining_work',
        'follow_up_reason',
      ]) {
        if (input[col] !== undefined) {
          values.push(input[col]);
          sets.push(`${col} = $${values.length}`);
        }
      }
      sets.push(`updated_at = (statement_timestamp() AT TIME ZONE 'UTC')`);
      const { rows } = await db.query(
        `UPDATE hrmss.repair_visit
         SET ${sets.join(', ')}
         WHERE visit_id = $1
         RETURNING visit_id::text, request_id::text, visit_number, visit_status,
                   work_performed, testing_result, handover_result, remaining_work,
                   follow_up_reason, technical_completed_at, updated_at`,
        values,
      );
      return rows[0] ?? null;
    },

    // Đọc và khóa dòng repair_visit để kiểm tra trạng thái đề xuất gia hạn hiện tại.
    async findVisitForUpdate(visitId) {
      const { rows } = await db.query(
        `SELECT visit_id::text, request_id::text, visit_status, extension_status
         FROM hrmss.repair_visit WHERE visit_id = $1 FOR UPDATE`,
        [visitId],
      );
      return rows[0] ?? null;
    },

    // Gửi đề xuất gia hạn thời gian sửa chữa (thay thế trọn vẹn trạng thái extension theo schema line 739).
    async requestVisitExtension(visitId, technicianId, { reason, proposed_end }) {
      const { rows } = await db.query(
        `UPDATE hrmss.repair_visit
         SET extension_status = $2,
             extension_requested_by = $3,
             extension_requested_at = (statement_timestamp() AT TIME ZONE 'UTC'),
             proposed_end = ($4::timestamptz AT TIME ZONE 'UTC'),
             extension_reason = $5,
             extension_decided_by = NULL,
             extension_decided_at = NULL,
             extension_decision_notes = NULL,
             updated_at = (statement_timestamp() AT TIME ZONE 'UTC')
         WHERE visit_id = $1
         RETURNING visit_id::text, request_id::text, extension_status, extension_requested_by::text,
                   extension_requested_at, proposed_end, extension_reason, updated_at`,
        [visitId, EXTENSION_STATUS.PENDING, technicianId, proposed_end ?? null, reason],
      );
      return rows[0] ?? null;
    },
  };
}
