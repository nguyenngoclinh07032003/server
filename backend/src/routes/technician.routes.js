import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { validate } from '../middlewares/validate.js';
import { AppError } from '../utils/app-error.js';
import { createTechnicianController } from '../controllers/technician.controller.js';
import { emptyQuerySchema } from '../validators/auth.validator.js';
import {
  updateTechnicianLocationSchema,
  timeRangeQuerySchema,
  listAssignmentQuerySchema,
  updateAssignmentStatusSchema,
  workResultSchema,
  createDiagnosisSchema,
  materialUsageSchema,
  extensionRequestSchema,
  assignmentIdParamSchema,
} from '../validators/technician.validator.js';

export function createTechnicianRoutes(service, sessionService) {
  const router = Router();
  const controller = createTechnicianController(service);

  router.use(authenticate(sessionService));

  // Kiểm tra vai trò TECHNICIAN hoặc ADMIN
  router.use((req, _res, next) => {
    const role = req.auth?.account?.role?.role_code;
    if (role === 'TECHNICIAN' || role === 'ADMIN') return next();
    return next(new AppError(403, 'FORBIDDEN', 'Chỉ kỹ thuật viên mới có quyền truy cập.'));
  });

  // #20 Technician Dashboard
  router.get('/dashboard', validate({ query: emptyQuerySchema }), controller.getDashboard);

  // #21 GPS Location & Shifts & Assigned Jobs
  router.get('/location', validate({ query: emptyQuerySchema }), controller.getLocation);
  router.post(
    '/location',
    validate({ body: updateTechnicianLocationSchema, query: emptyQuerySchema }),
    controller.updateLocation
  );
  router.get('/shifts', validate({ query: timeRangeQuerySchema }), controller.listMyShifts);
  router.get('/assignments', validate({ query: listAssignmentQuerySchema }), controller.listMyAssignments);

  // #22 Repair Order Detail & Execution
  router.get(
    '/assignments/:id',
    validate({ params: assignmentIdParamSchema, query: emptyQuerySchema }),
    controller.getAssignmentDetail
  );
  router.patch(
    '/assignments/:id/status',
    validate({ params: assignmentIdParamSchema, body: updateAssignmentStatusSchema, query: emptyQuerySchema }),
    controller.updateAssignmentStatus
  );

  // #22 Diagnosis
  router.post(
    '/diagnoses',
    validate({ body: createDiagnosisSchema, query: emptyQuerySchema }),
    controller.recordDiagnosis
  );
  router.post(
    '/visits/:id/diagnoses',
    validate({
      params: assignmentIdParamSchema,
      body: createDiagnosisSchema.omit({ visit_id: true }),
      query: emptyQuerySchema,
    }),
    controller.recordVisitDiagnosis
  );

  // #22 Materials & Material Usage
  router.get('/materials', validate({ query: emptyQuerySchema }), controller.listMaterials);
  router.post(
    '/visits/:id/materials',
    validate({ params: assignmentIdParamSchema, body: materialUsageSchema, query: emptyQuerySchema }),
    controller.recordMaterialUsage
  );

  // #22 Work Performed / Testing / Handover Results
  router.patch(
    '/visits/:id/work-result',
    validate({ params: assignmentIdParamSchema, body: workResultSchema, query: emptyQuerySchema }),
    controller.updateVisitWorkResult
  );

  // #22 Schedule Extension Request
  router.post(
    '/visits/:id/extension',
    validate({ params: assignmentIdParamSchema, body: extensionRequestSchema, query: emptyQuerySchema }),
    controller.requestVisitExtension
  );

  return router;
}
