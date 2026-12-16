import express from 'express';
import { body, param } from 'express-validator';
import { getBeds, getBedById, createBed, updateBed, updateBedStatus, deleteBed } from '../controllers/bedController.js';
import { protect } from '../middleware/authMiddleware.js';
import { authorize } from '../middleware/roleMiddleware.js';
import { validateRequest } from '../middleware/validationMiddleware.js';
import { BED_STATUSES, BED_TYPES } from '../models/Bed.js';

const router = express.Router();

router.use(protect);

router.get('/', getBeds);
router.get('/:id', [param('id').isMongoId().withMessage('Invalid bed ID')], validateRequest, getBedById);

router.post(
  '/',
  authorize('ADMIN'),
  [
    body('bedNumber').trim().notEmpty().withMessage('Bed number is required'),
    body('ward').isMongoId().withMessage('Valid ward ID is required'),
    body('bedType').optional().isIn(BED_TYPES).withMessage('Invalid bed type'),
    body('floorNumber').optional().isInt({ min: 0, max: 50 }).withMessage('Invalid floor number'),
    body('status').optional().isIn(BED_STATUSES).withMessage('Invalid bed status'),
  ],
  validateRequest,
  createBed
);

router.put(
  '/:id',
  authorize('ADMIN'),
  [
    param('id').isMongoId().withMessage('Invalid bed ID'),
    body('ward').optional().isMongoId().withMessage('Invalid ward ID'),
    body('bedType').optional().isIn(BED_TYPES).withMessage('Invalid bed type'),
  ],
  validateRequest,
  updateBed
);

router.patch(
  '/:id/status',
  authorize('ADMIN', 'RECEPTIONIST', 'NURSE'),
  [
    param('id').isMongoId().withMessage('Invalid bed ID'),
    body('status').isIn(BED_STATUSES).withMessage('Valid target bed status is required'),
  ],
  validateRequest,
  updateBedStatus
);

router.delete(
  '/:id',
  authorize('ADMIN'),
  [param('id').isMongoId().withMessage('Invalid bed ID')],
  validateRequest,
  deleteBed
);

export default router;
