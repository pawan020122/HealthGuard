import express from 'express';
import { body, param } from 'express-validator';
import { getAdmissions, getAdmissionById, createAdmission, recommendDischarge, dischargePatient } from '../controllers/admissionController.js';
import { protect } from '../middleware/authMiddleware.js';
import { authorize } from '../middleware/roleMiddleware.js';
import { validateRequest } from '../middleware/validationMiddleware.js';
import { ADMISSION_PRIORITIES } from '../models/Admission.js';

const router = express.Router();

router.use(protect);

router.get('/', getAdmissions);
router.get(
  '/:id',
  [param('id').isMongoId().withMessage('Invalid admission ID')],
  validateRequest,
  getAdmissionById
);

router.post(
  '/',
  authorize('ADMIN', 'RECEPTIONIST'),
  [
    body('patientId').isMongoId().withMessage('Valid patient ID is required'),
    body('wardId').isMongoId().withMessage('Valid ward ID is required'),
    body('bedId').isMongoId().withMessage('Valid bed ID is required'),
    body('assignedDoctorId').isMongoId().withMessage('Valid assigned doctor ID is required'),
    body('admissionReason').trim().notEmpty().withMessage('Admission reason is required'),
    body('priority').optional().isIn(ADMISSION_PRIORITIES).withMessage('Invalid priority'),
  ],
  validateRequest,
  createAdmission
);

router.post(
  '/:id/recommend-discharge',
  authorize('DOCTOR', 'ADMIN'),
  [param('id').isMongoId().withMessage('Invalid admission ID')],
  validateRequest,
  recommendDischarge
);

router.post(
  '/:id/discharge',
  authorize('ADMIN', 'RECEPTIONIST'),
  [param('id').isMongoId().withMessage('Invalid admission ID')],
  validateRequest,
  dischargePatient
);

export default router;
