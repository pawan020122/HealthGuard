import Admission from '../models/Admission.js';
import Patient from '../models/Patient.js';
import Bed from '../models/Bed.js';
import Ward from '../models/Ward.js';
import User from '../models/User.js';
import WaitingList from '../models/WaitingList.js';
import { ApiError, sendSuccess, asyncHandler } from '../utils/response.js';
import { runInTransaction, sessionOpts } from '../utils/transaction.js';
import { generateAdmissionId } from '../utils/generateAdmissionId.js';
import { logActivity, createAndEmitNotification, emitScopedHospitalEvent, emitDashboardAndBedUpdate, checkLowAvailabilityAndNotify } from '../utils/auditAndNotify.js';

// GET /api/admissions
const getAdmissions = asyncHandler(async (req, res) => {
  const { status, ward, priority, search, page = 1, limit = 20 } = req.query;
  const filter = {};

  if (req.user.role === 'DOCTOR') {
    filter.assignedDoctor = req.user._id;
  } else if (req.user.role === 'NURSE' && req.user.assignedWard) {
    filter.ward = req.user.assignedWard._id || req.user.assignedWard;
  }

  if (status) filter.status = status;
  if (ward && req.user.role !== 'NURSE') filter.ward = ward;
  if (priority) filter.priority = priority;

  if (search) {
    const regex = new RegExp(String(search).trim(), 'i');
    const matchingPatients = await Patient.distinct('_id', {
      $or: [{ fullName: regex }, { patientId: regex }, { phone: regex }],
    });
    filter.$or = [{ admissionId: regex }, { patient: { $in: matchingPatients } }];
  }

  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
  const skip = (pageNum - 1) * limitNum;

  const [admissions, total] = await Promise.all([
    Admission.find(filter)
      .populate('patient', 'patientId medicalRecordNumber fullName gender dateOfBirth phone bloodGroup')
      .populate('ward', 'name wardCode wardType floorNumber')
      .populate('bed', 'bedNumber bedType status')
      .populate('assignedDoctor', 'name specialization department')
      .populate('admittedBy', 'name role')
      .populate('dischargedBy', 'name role')
      .sort({ admissionDate: -1 })
      .skip(skip)
      .limit(limitNum),
    Admission.countDocuments(filter),
  ]);

  return sendSuccess(res, 200, 'Admissions retrieved successfully', admissions, {
    total,
    page: pageNum,
    limit: limitNum,
    totalPages: Math.ceil(total / limitNum),
  });
});

// GET /api/admissions/:id
const getAdmissionById = asyncHandler(async (req, res) => {
  const admission = await Admission.findById(req.params.id)
    .populate('patient')
    .populate('ward', 'name wardCode wardType floorNumber')
    .populate('bed', 'bedNumber bedType status equipment')
    .populate('assignedDoctor', 'name email specialization department phone')
    .populate('admittedBy', 'name role')
    .populate('dischargedBy', 'name role')
    .populate('dischargeRecommendedBy', 'name role');

  if (!admission) {
    throw new ApiError(404, 'Admission record not found.');
  }

  if (
    req.user.role === 'DOCTOR' &&
    admission.assignedDoctor._id.toString() !== req.user._id.toString()
  ) {
    throw new ApiError(403, 'Access denied. This admission is not assigned to you.');
  }

  if (
    req.user.role === 'NURSE' &&
    req.user.assignedWard &&
    admission.ward._id.toString() !==
      (req.user.assignedWard._id || req.user.assignedWard).toString()
  ) {
    throw new ApiError(403, 'Access denied. You can only view admissions in your assigned ward.');
  }

  return sendSuccess(res, 200, 'Admission details retrieved', admission);
});

// POST /api/admissions (ADMIN, RECEPTIONIST)
const createAdmission = asyncHandler(async (req, res) => {
  const {
    patientId,
    wardId,
    bedId,
    assignedDoctorId,
    admissionReason,
    priority = 'NORMAL',
    notes = '',
    waitingListId = null,
  } = req.body;

  const result = await runInTransaction(async (session) => {
    const opts = sessionOpts(session);

    const patient = await Patient.findById(patientId, null, opts);
    if (!patient) {
      throw new ApiError(404, 'Selected patient does not exist.');
    }

    const existingActiveAdmission = await Admission.findOne(
      { patient: patientId, status: 'ADMITTED' },
      null,
      opts
    );
    if (existingActiveAdmission) {
      throw new ApiError(
        409,
        `Patient ${patient.fullName} already has an active admission (${existingActiveAdmission.admissionId}).`
      );
    }

    const ward = await Ward.findById(wardId, null, opts);
    if (!ward) {
      throw new ApiError(404, 'Selected ward does not exist.');
    }
    if (!ward.isActive) {
      throw new ApiError(409, 'Cannot admit a patient into an inactive ward.');
    }

    const doctor = await User.findOne(
      { _id: assignedDoctorId, role: 'DOCTOR', isActive: true },
      null,
      opts
    );
    if (!doctor) {
      throw new ApiError(404, 'Assigned doctor not found or account is inactive.');
    }

    // Atomic conditional update prevents concurrent double-allocation of the same bed
    const claimedBed = await Bed.findOneAndUpdate(
      { _id: bedId, ward: wardId, status: 'AVAILABLE', isActive: true },
      { $set: { status: 'OCCUPIED' } },
      { new: true, ...opts }
    );

    if (!claimedBed) {
      const inspectBed = await Bed.findById(bedId, null, opts);
      if (!inspectBed) {
        throw new ApiError(404, 'Selected bed does not exist.');
      }
      if (inspectBed.ward.toString() !== wardId.toString()) {
        throw new ApiError(400, 'Selected bed does not belong to the chosen ward.');
      }
      if (!inspectBed.isActive) {
        throw new ApiError(409, 'Selected bed is deactivated and cannot be allocated.');
      }
      throw new ApiError(
        409,
        `Bed ${inspectBed.bedNumber} is currently ${inspectBed.status} and cannot be allocated.`
      );
    }

    const admissionCode = await generateAdmissionId(session);
    const [createdAdmission] = await Admission.create(
      [
        {
          admissionId: admissionCode,
          patient: patient._id,
          bed: claimedBed._id,
          ward: ward._id,
          assignedDoctor: doctor._id,
          admittedBy: req.user._id,
          admissionDate: new Date(),
          admissionReason,
          priority,
          status: 'ADMITTED',
          notes,
        },
      ],
      opts
    );

    claimedBed.currentAdmission = createdAdmission._id;
    await claimedBed.save(opts);

    if (!patient.assignedDoctor) {
      patient.assignedDoctor = doctor._id;
      await patient.save(opts);
    }

    if (waitingListId) {
      await WaitingList.findOneAndUpdate(
        { _id: waitingListId, status: 'WAITING' },
        {
          $set: {
            status: 'ALLOCATED',
            allocatedAdmission: createdAdmission._id,
            resolvedAt: new Date(),
          },
        },
        opts
      );
    }

    return {
      admissionId: createdAdmission._id,
      admissionCode,
      patientName: patient.fullName,
      patientCode: patient.patientId,
      bed: claimedBed,
      ward,
      doctor,
    };
  });

  const populated = await Admission.findById(result.admissionId)
    .populate('patient', 'patientId fullName gender dateOfBirth phone')
    .populate('ward', 'name wardCode wardType floorNumber')
    .populate('bed', 'bedNumber bedType status')
    .populate('assignedDoctor', 'name specialization')
    .populate('admittedBy', 'name role');

  await logActivity({
    user: req.user,
    action: 'ADMIT_PATIENT',
    entityType: 'Admission',
    entityId: result.admissionCode,
    description: `Admitted ${result.patientName} (${result.patientCode}) to bed ${result.bed.bedNumber} in ${result.ward.name}`,
    ipAddress: req.ip,
  });

  await createAndEmitNotification({
    recipient: result.doctor._id,
    recipientRoles: ['ADMIN', 'NURSE'],
    ward: result.ward._id,
    type: 'ADMISSION',
    title: `New Admission: ${result.ward.name}`,
    message: `Patient ${result.patientName} admitted to bed ${result.bed.bedNumber} under Dr. ${result.doctor.name} (${priority}).`,
    metadata: {
      admissionId: result.admissionId,
      bedId: result.bed._id,
      wardId: result.ward._id,
    },
  });

  emitDashboardAndBedUpdate('bed:allocated', result.bed, result.ward._id);
  emitScopedHospitalEvent(
    'admission:created',
    {
      admissionId: populated.admissionId,
      wardId: result.ward._id.toString(),
      bedId: result.bed._id.toString(),
    },
    [result.ward._id]
  );

  await checkLowAvailabilityAndNotify(result.ward._id);

  return sendSuccess(res, 201, 'Bed allocated and patient admitted successfully', populated);
});

// POST /api/admissions/:id/recommend-discharge (DOCTOR, ADMIN)
const recommendDischarge = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { notes } = req.body;

  const admission = await Admission.findById(id)
    .populate('patient', 'fullName patientId')
    .populate('ward', 'name')
    .populate('bed', 'bedNumber');

  if (!admission) {
    throw new ApiError(404, 'Admission record not found.');
  }
  if (admission.status !== 'ADMITTED') {
    throw new ApiError(409, 'Discharge can only be recommended for active admissions.');
  }
  if (
    req.user.role === 'DOCTOR' &&
    admission.assignedDoctor.toString() !== req.user._id.toString()
  ) {
    throw new ApiError(403, 'You can only recommend discharge for patients assigned to you.');
  }

  admission.dischargeRecommended = true;
  admission.dischargeRecommendedBy = req.user._id;
  admission.dischargeRecommendedAt = new Date();
  if (notes) {
    admission.notes = admission.notes
      ? `${admission.notes}\n[Discharge Rec]: ${notes}`
      : `[Discharge Rec]: ${notes}`;
  }

  await admission.save();

  await logActivity({
    user: req.user,
    action: 'RECOMMEND_DISCHARGE',
    entityType: 'Admission',
    entityId: admission.admissionId,
    description: `Dr. ${req.user.name} recommended discharge for ${admission.patient.fullName} (${admission.admissionId})`,
    ipAddress: req.ip,
  });

  await createAndEmitNotification({
    recipientRoles: ['ADMIN', 'RECEPTIONIST', 'NURSE'],
    ward: admission.ward._id,
    type: 'DISCHARGE',
    title: `Discharge Recommended: ${admission.patient.fullName}`,
    message: `Dr. ${req.user.name} recommended discharge for bed ${admission.bed.bedNumber} (${admission.ward.name}).`,
    metadata: { admissionId: admission._id, bedId: admission.bed._id },
  });

  return sendSuccess(res, 200, 'Discharge recommendation recorded', admission);
});

// POST /api/admissions/:id/discharge (ADMIN, RECEPTIONIST)
const dischargePatient = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { dischargeNotes = '', dischargeDate } = req.body;

  const result = await runInTransaction(async (session) => {
    const opts = sessionOpts(session);

    const admission = await Admission.findById(id, null, opts);
    if (!admission) {
      throw new ApiError(404, 'Admission record not found.');
    }
    if (admission.status !== 'ADMITTED') {
      throw new ApiError(
        409,
        `Cannot discharge admission with status '${admission.status}'.`
      );
    }

    const updatedBed = await Bed.findOneAndUpdate(
      {
        _id: admission.bed,
        currentAdmission: admission._id,
        status: 'OCCUPIED',
      },
      {
        $set: {
          status: 'CLEANING',
          currentAdmission: null,
        },
      },
      { new: true, ...opts }
    );
    if (!updatedBed) {
      throw new ApiError(409, 'The bed is not currently occupied by this admission.');
    }

    const updatedAdmission = await Admission.findOneAndUpdate(
      { _id: id, status: 'ADMITTED' },
      {
        $set: {
          status: 'DISCHARGED',
          dischargeDate: dischargeDate ? new Date(dischargeDate) : new Date(),
          dischargeNotes,
          dischargedBy: req.user._id,
        },
      },
      { new: true, ...opts }
    );

    if (!updatedAdmission) {
      if (!session) {
        const restoredBed = await Bed.findOneAndUpdate(
          { _id: admission.bed, status: 'CLEANING', currentAdmission: null },
          {
            $set: {
              status: 'OCCUPIED',
              currentAdmission: admission._id,
            },
          },
          { new: true }
        );
        if (!restoredBed) {
          throw new ApiError(
            500,
            'Discharge failed and the bed state could not be restored. Contact an administrator.'
          );
        }
      }

      const currentAdmission = await Admission.findById(id, null, opts);
      if (!currentAdmission) {
        throw new ApiError(404, 'Admission record not found.');
      }
      throw new ApiError(
        409,
        `Cannot discharge admission with status '${currentAdmission.status}'.`
      );
    }

    return { admission: updatedAdmission, updatedBed };
  });

  const populated = await Admission.findById(result.admission._id)
    .populate('patient', 'patientId fullName')
    .populate('ward', 'name wardCode')
    .populate('bed', 'bedNumber status')
    .populate('dischargedBy', 'name role');

  await logActivity({
    user: req.user,
    action: 'DISCHARGE_PATIENT',
    entityType: 'Admission',
    entityId: populated.admissionId,
    description: `Discharged ${populated.patient.fullName} from bed ${populated.bed.bedNumber}; bed set to CLEANING`,
    ipAddress: req.ip,
  });

  await createAndEmitNotification({
    recipientRoles: ['NURSE', 'ADMIN'],
    ward: populated.ward._id,
    type: 'DISCHARGE',
    title: `Cleaning Required: Bed ${populated.bed.bedNumber}`,
    message: `Patient ${populated.patient.fullName} discharged from ${populated.ward.name} (${populated.bed.bedNumber}). Bed requires sanitization.`,
    metadata: {
      admissionId: populated._id,
      bedId: populated.bed._id,
      wardId: populated.ward._id,
    },
  });

  emitDashboardAndBedUpdate('bed:updated', result.updatedBed, populated.ward._id);
  emitScopedHospitalEvent(
    'admission:discharged',
    {
      admissionId: populated.admissionId,
      bedId: populated.bed._id.toString(),
      wardId: populated.ward._id.toString(),
    },
    [populated.ward._id]
  );

  return sendSuccess(
    res,
    200,
    'Patient discharged successfully. Bed moved to CLEANING status.',
    populated
  );
});

export { getAdmissions, getAdmissionById, createAdmission, recommendDischarge, dischargePatient };
