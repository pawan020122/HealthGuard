import Admission from '../models/Admission.js';
import Bed from '../models/Bed.js';
import Ward from '../models/Ward.js';
import BedTransfer from '../models/BedTransfer.js';
import { ApiError, sendSuccess, asyncHandler } from '../utils/response.js';
import { runInTransaction, sessionOpts } from '../utils/transaction.js';
import { logActivity, createAndEmitNotification, emitScopedHospitalEvent, emitDashboardAndBedUpdate, checkLowAvailabilityAndNotify } from '../utils/auditAndNotify.js';

// GET /api/transfers
const getTransfers = asyncHandler(async (req, res) => {
  const { admissionId, patientId, page = 1, limit = 20 } = req.query;
  const filter = {};
  if (admissionId) filter.admission = admissionId;
  if (patientId) filter.patient = patientId;

  if (req.user.role === 'NURSE' && req.user.assignedWard) {
    const wardId = req.user.assignedWard._id || req.user.assignedWard;
    filter.$or = [{ fromWard: wardId }, { toWard: wardId }];
  }

  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
  const skip = (pageNum - 1) * limitNum;

  const [transfers, total] = await Promise.all([
    BedTransfer.find(filter)
      .populate('admission', 'admissionId status priority')
      .populate('patient', 'patientId fullName')
      .populate('fromWard', 'name wardCode')
      .populate('fromBed', 'bedNumber')
      .populate('toWard', 'name wardCode')
      .populate('toBed', 'bedNumber')
      .populate('transferredBy', 'name role')
      .sort({ transferDate: -1 })
      .skip(skip)
      .limit(limitNum),
    BedTransfer.countDocuments(filter),
  ]);

  return sendSuccess(res, 200, 'Bed transfer history retrieved', transfers, {
    total,
    page: pageNum,
    limit: limitNum,
    totalPages: Math.ceil(total / limitNum),
  });
});

// POST /api/transfers (ADMIN, RECEPTIONIST, DOCTOR)
const createTransfer = asyncHandler(async (req, res) => {
  const { admissionId, toWardId, toBedId, reason, notes = '' } = req.body;

  const result = await runInTransaction(async (session) => {
    const opts = sessionOpts(session);

    const admission = await Admission.findById(admissionId, null, opts);
    if (!admission) {
      throw new ApiError(404, 'Admission record not found.');
    }
    if (admission.status !== 'ADMITTED') {
      throw new ApiError(409, 'Only currently ADMITTED patients can be transferred.');
    }

    if (
      req.user.role === 'DOCTOR' &&
      admission.assignedDoctor.toString() !== req.user._id.toString()
    ) {
      throw new ApiError(
        403,
        'Doctors can only initiate bed transfers for their assigned patients.'
      );
    }

    if (admission.bed.toString() === toBedId.toString()) {
      throw new ApiError(400, 'Destination bed must be different from the current bed.');
    }

    const toWard = await Ward.findById(toWardId, null, opts);
    if (!toWard) {
      throw new ApiError(404, 'Destination ward not found.');
    }
    if (!toWard.isActive) {
      throw new ApiError(409, 'Cannot transfer a patient into an inactive ward.');
    }

    // Atomically claim the destination bed BEFORE releasing the source bed
    const claimedToBed = await Bed.findOneAndUpdate(
      { _id: toBedId, ward: toWardId, status: 'AVAILABLE', isActive: true },
      {
        $set: {
          status: 'OCCUPIED',
          currentAdmission: admission._id,
        },
      },
      { new: true, ...opts }
    );

    if (!claimedToBed) {
      const inspectBed = await Bed.findById(toBedId, null, opts);
      if (!inspectBed) {
        throw new ApiError(404, 'Destination bed not found.');
      }
      if (inspectBed.ward.toString() !== toWardId.toString()) {
        throw new ApiError(400, 'Destination bed does not belong to the destination ward.');
      }
      if (!inspectBed.isActive) {
        throw new ApiError(409, 'Destination bed is deactivated.');
      }
      throw new ApiError(
        409,
        `Destination bed ${inspectBed.bedNumber} is currently ${inspectBed.status} and unavailable for transfer.`
      );
    }

    const fromBedId = admission.bed;
    const fromWardId = admission.ward;

    // Release previous bed into CLEANING status (never directly AVAILABLE)
    const releasedFromBed = await Bed.findOneAndUpdate(
      { _id: fromBedId },
      {
        $set: {
          status: 'CLEANING',
          currentAdmission: null,
        },
      },
      { new: true, ...opts }
    );

    // Update existing admission (no duplicate active admission created)
    admission.bed = claimedToBed._id;
    admission.ward = toWard._id;
    admission.transferCount = (admission.transferCount || 0) + 1;
    await admission.save(opts);

    const [transfer] = await BedTransfer.create(
      [
        {
          admission: admission._id,
          patient: admission.patient,
          fromBed: fromBedId,
          fromWard: fromWardId,
          toBed: claimedToBed._id,
          toWard: toWard._id,
          reason,
          notes,
          transferredBy: req.user._id,
          transferDate: new Date(),
        },
      ],
      opts
    );

    return {
      transferId: transfer._id,
      admission,
      fromWardId,
      toWard,
      releasedFromBed,
      claimedToBed,
    };
  });

  const populated = await BedTransfer.findById(result.transferId)
    .populate('admission', 'admissionId status priority')
    .populate('patient', 'patientId fullName')
    .populate('fromWard', 'name wardCode')
    .populate('fromBed', 'bedNumber status')
    .populate('toWard', 'name wardCode')
    .populate('toBed', 'bedNumber status')
    .populate('transferredBy', 'name role');

  await logActivity({
    user: req.user,
    action: 'TRANSFER_PATIENT',
    entityType: 'BedTransfer',
    entityId: populated.admission.admissionId,
    description: `Transferred ${populated.patient.fullName} from ${populated.fromBed.bedNumber} (${populated.fromWard.name}) to ${populated.toBed.bedNumber} (${populated.toWard.name})`,
    ipAddress: req.ip,
  });

  await createAndEmitNotification({
    recipientRoles: ['ADMIN', 'RECEPTIONIST', 'NURSE'],
    ward: result.fromWardId,
    type: 'TRANSFER',
    title: `Bed Transfer & Cleaning: ${populated.fromBed.bedNumber}`,
    message: `${populated.patient.fullName} transferred to ${populated.toWard.name} (${populated.toBed.bedNumber}). Previous bed ${populated.fromBed.bedNumber} requires cleaning.`,
    metadata: {
      transferId: populated._id,
      fromBedId: populated.fromBed._id,
      toBedId: populated.toBed._id,
    },
  });

  emitDashboardAndBedUpdate('bed:updated', result.releasedFromBed, result.fromWardId);
  emitDashboardAndBedUpdate('bed:allocated', result.claimedToBed, result.toWard._id);

  emitScopedHospitalEvent(
    'admission:transferred',
    {
      admissionId: populated.admission.admissionId,
      fromBedId: populated.fromBed._id.toString(),
      toBedId: populated.toBed._id.toString(),
      fromWardId: result.fromWardId.toString(),
      toWardId: result.toWard._id.toString(),
    },
    [result.fromWardId, result.toWard._id]
  );

  await checkLowAvailabilityAndNotify(result.toWard._id);

  return sendSuccess(res, 201, 'Patient bed transfer completed successfully', populated);
});

export { getTransfers, createTransfer };
