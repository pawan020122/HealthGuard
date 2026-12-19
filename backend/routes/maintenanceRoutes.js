import express from 'express';
import { body, param } from 'express-validator';
import { getMaintenanceRecords, reportMaintenance, updateMaintenanceRecord } from '../controllers/maintenanceController.js';
import { protect } from '../middleware/authMiddleware.js';
import { authorize } from '../middleware/roleMiddleware.js';
import { validateRequest } from '../middleware/validationMiddleware.js';
import { MAINTENANCE_STATUSES } from '../models/MaintenanceRecord.js';

const router = express.Router();

router.use(protect);

router.get('/', getMaintenanceRecords);

router.post(
  '/',
  authorize('ADMIN', 'NURSE', 'RECEPTIONIST'),
  [
    body('bedId').isMongoId().withMessage('Valid bed ID is required'),
    body('reason').trim().notEmpty().withMessage('Maintenance reason is required'),
  ],
  validateRequest,
  reportMaintenance
);

router.patch(
  '/:id',
  authorize('ADMIN', 'NURSE'),
  [
    param('id').isMongoId().withMessage('Invalid maintenance record ID'),
    body('status').optional().isIn(MAINTENANCE_STATUSES).withMessage('Invalid status'),
  ],
  validateRequest,
  updateMaintenanceRecord
);

export default router;
