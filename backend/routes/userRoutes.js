import express from 'express';
import { body, param } from 'express-validator';
import { getUsers, getDoctors, createUser, updateUser, toggleUserStatus, getActivityLogs, getHospitalSettings, updateHospitalSettings } from '../controllers/userController.js';
import { protect } from '../middleware/authMiddleware.js';
import { authorize } from '../middleware/roleMiddleware.js';
import { validateRequest } from '../middleware/validationMiddleware.js';
import { ROLES } from '../models/User.js';

const router = express.Router();

router.use(protect);

// Doctors dropdown for admissions/patient registration
router.get('/doctors', authorize('ADMIN', 'RECEPTIONIST', 'DOCTOR', 'NURSE'), getDoctors);

// Hospital configuration
router.get('/hospital-settings', getHospitalSettings);
router.put(
  '/hospital-settings',
  authorize('ADMIN'),
  [
    body('hospitalName').optional().notEmpty().withMessage('Hospital name cannot be empty'),
    body('lowBedThresholdPercent')
      .optional()
      .isInt({ min: 5, max: 50 })
      .withMessage('Threshold must be between 5 and 50'),
  ],
  validateRequest,
  updateHospitalSettings
);

// Activity logs (ADMIN only)
router.get('/activity-logs', authorize('ADMIN'), getActivityLogs);

// Staff management (ADMIN only)
router.get('/', authorize('ADMIN'), getUsers);

router.post(
  '/',
  authorize('ADMIN'),
  [
    body('name').trim().isLength({ min: 2, max: 100 }).withMessage('Name must be 2-100 characters'),
    body('email').isEmail().withMessage('Valid email is required'),
    body('password').isLength({ min: 8 }).withMessage('Password must be at least 8 characters'),
    body('role').isIn(ROLES).withMessage('Invalid user role'),
  ],
  validateRequest,
  createUser
);

router.put(
  '/:id',
  authorize('ADMIN'),
  [
    param('id').isMongoId().withMessage('Invalid user ID'),
    body('email').optional().isEmail().withMessage('Valid email is required'),
    body('role').optional().isIn(ROLES).withMessage('Invalid user role'),
    body('password')
      .optional({ values: 'falsy' })
      .isLength({ min: 8 })
      .withMessage('Password must be at least 8 characters'),
  ],
  validateRequest,
  updateUser
);

router.patch(
  '/:id/status',
  authorize('ADMIN'),
  [param('id').isMongoId().withMessage('Invalid user ID')],
  validateRequest,
  toggleUserStatus
);

export default router;
