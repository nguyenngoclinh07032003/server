import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { AppError } from '../utils/app-error.js';
import { createTechnicianController } from '../controllers/technician.controller.js';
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
  router.get('/dashboard', controller.getDashboard);

  // #21 GPS Location & Shifts & Assigned Jobs
  router.get('/location', controller.getLocation);
  router.post(
    '/location',
    controller.updateLocation
  );
  router.get('/shifts', controller.listMyShifts);
  router.get('/assignments', controller.listMyAssignments);

  // #22 Repair Order Detail & Execution
  router.get(
    '/assignments/:id',
    controller.getAssignmentDetail
  );
  router.patch(
    '/assignments/:id/status',
    controller.updateAssignmentStatus
  );

  // #22 Diagnosis
  router.post(
    '/diagnoses',
    controller.recordDiagnosis
  );
  router.post(
    '/visits/:id/diagnoses',
    controller.recordVisitDiagnosis
  );

  // #22 Materials & Material Usage
  router.get('/materials', controller.listMaterials);
  router.post(
    '/visits/:id/materials',
    controller.recordMaterialUsage
  );

  // #22 Work Performed / Testing / Handover Results
  router.patch(
    '/visits/:id/work-result',
    controller.updateVisitWorkResult
  );

  // #22 Schedule Extension Request
  router.post(
    '/visits/:id/extension',
    controller.requestVisitExtension
  );

  return router;
}
