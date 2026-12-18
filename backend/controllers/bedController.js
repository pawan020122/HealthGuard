import Bed from '../models/Bed.js';
import Ward from '../models/Ward.js';
import Admission from '../models/Admission.js';
import MaintenanceRecord from '../models/MaintenanceRecord.js';
import { ApiError, sendSuccess, asyncHandler } from '../utils/response.js';
import { logActivity, createAndEmitNotification, emitDashboardAndBedUpdate } from '../utils/auditAndNotify.js';

// GET /api/beds
const getBeds = asyncHandler(async (req, res) => {
  const { ward, status, bedType, search, isActive, eligibleOnly } = req.query;
  const filter = {};

  // Nurses assigned to a specific ward can only view beds in their assigned ward
  if (req.user.role === 'NURSE' && req.user.assignedWard) {
    const assignedId = (req.user.assignedWard._id || req.user.assignedWard).toString();
    if (ward && ward !== assignedId) {
      throw new ApiError(403, 'Access denied. You can only view beds in your assigned ward.');
    }
    filter.ward = assignedId;
  } else if (ward) {
    filter.ward = ward;
  }

  if (status) filter.status = status;
  if (bedType) filter.bedType = bedType;
  if (isActive !== undefined && isActive !== '') {
    filter.isActive = isActive === 'true';
  }
  if (eligibleOnly === 'true') {
    filter.status = 'AVAILABLE';
    filter.isActive = true;
  }
  if (search) {
    const regex = new RegExp(String(search).trim(), 'i');
    filter.$or = [{ bedNumber: regex }, { description: regex }];
  }

  const beds = await Bed.find(filter)
    .populate('ward', 'name wardCode wardType floorNumber isActive')
    .populate({
      path: 'currentAdmission',
      select: 'admissionId patient assignedDoctor priority admissionDate status',
      populate: [
        { path: 'patient', select: 'patientId fullName phone gender dateOfBirth' },
        { path: 'assignedDoctor', select: 'name specialization' },
      ],
    })
    .populate('lastCleanedBy', 'name role')
    .sort({ bedNumber: 1 });

  return sendSuccess(res, 200, 'Beds retrieved successfully', beds);
});

// GET /api/beds/:id
const getBedById = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const bed = await Bed.findById(id)
    .populate('ward', 'name wardCode wardType floorNumber isActive')
    .populate({
      path: 'currentAdmission',
      populate: [
        { path: 'patient', select: 'patientId medicalRecordNumber fullName gender dateOfBirth phone' },
        { path: 'assignedDoctor', select: 'name specialization department' },
        { path: 'admittedBy', select: 'name role' },
      ],
    })
    .populate('lastCleanedBy', 'name role');

  if (!bed) {
    throw new ApiError(404, 'Bed not found.');
  }

  if (
    req.user.role === 'NURSE' &&
    req.user.assignedWard &&
    (req.user.assignedWard._id || req.user.assignedWard).toString() !== bed.ward._id.toString()
  ) {
    throw new ApiError(403, 'Access denied. You can only view beds in your assigned ward.');
  }

  const maintenanceHistory = await MaintenanceRecord.find({ bed: id })
    .populate('reportedBy', 'name role')
    .populate('verifiedBy', 'name role')
    .sort({ reportedAt: -1 })
    .limit(10);

  return sendSuccess(res, 200, 'Bed details retrieved', {
    bed,
    maintenanceHistory,
  });
});

// POST /api/beds (ADMIN only)
const createBed = asyncHandler(async (req, res) => {
  const { bedNumber, ward: wardId, bedType, floorNumber, description, equipment, status } = req.body;

  const ward = await Ward.findById(wardId);
  if (!ward) {
    throw new ApiError(404, 'Target ward not found.');
  }

  if (status && status === 'OCCUPIED') {
    throw new ApiError(400, 'New beds cannot be created directly with OCCUPIED status.');
  }

  const existing = await Bed.findOne({
    ward: wardId,
    bedNumber: String(bedNumber).toUpperCase().trim(),
  });
  if (existing) {
    throw new ApiError(409, `Bed '${bedNumber}' already exists in ${ward.name}.`);
  }

  const bed = await Bed.create({
    bedNumber,
    ward: wardId,
    bedType: bedType || 'General',
    floorNumber: floorNumber !== undefined ? floorNumber : ward.floorNumber,
    description: description || '',
    equipment: Array.isArray(equipment) ? equipment : [],
    status: status || 'AVAILABLE',
    isActive: true,
  });

  const populated = await Bed.findById(bed._id).populate(
    'ward',
    'name wardCode wardType floorNumber isActive'
  );

  await logActivity({
    user: req.user,
    action: 'CREATE_BED',
    entityType: 'Bed',
    entityId: bed._id,
    description: `Added bed ${bed.bedNumber} to ${ward.name}`,
    ipAddress: req.ip,
  });

  emitDashboardAndBedUpdate('bed:updated', populated, wardId);

  return sendSuccess(res, 201, 'Bed created successfully', populated);
});

// PUT /api/beds/:id (ADMIN only)
const updateBed = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { bedNumber, ward: wardId, bedType, floorNumber, description, equipment, isActive } =
    req.body;

  const bed = await Bed.findById(id);
  if (!bed) {
    throw new ApiError(404, 'Bed not found.');
  }

  if (isActive === false && bed.status === 'OCCUPIED') {
    throw new ApiError(409, 'Cannot deactivate an occupied bed.');
  }

  const targetWardId = wardId || bed.ward.toString();
  if (wardId && wardId !== bed.ward.toString()) {
    if (bed.status === 'OCCUPIED') {
      throw new ApiError(409, 'Cannot move an occupied bed to another ward.');
    }
    const targetWard = await Ward.findById(wardId);
    if (!targetWard) throw new ApiError(404, 'Target ward not found.');
    bed.ward = wardId;
  }

  if (bedNumber) {
    const normalized = String(bedNumber).toUpperCase().trim();
    if (normalized !== bed.bedNumber || wardId) {
      const dup = await Bed.findOne({
        _id: { $ne: id },
        ward: targetWardId,
        bedNumber: normalized,
      });
      if (dup) {
        throw new ApiError(409, `Bed '${normalized}' already exists in this ward.`);
      }
      bed.bedNumber = normalized;
    }
  }

  if (bedType !== undefined) bed.bedType = bedType;
  if (floorNumber !== undefined) bed.floorNumber = floorNumber;
  if (description !== undefined) bed.description = description;
  if (Array.isArray(equipment)) bed.equipment = equipment;
  if (typeof isActive === 'boolean') bed.isActive = isActive;

  await bed.save();

  const updated = await Bed.findById(bed._id).populate(
    'ward',
    'name wardCode wardType floorNumber isActive'
  );

  await logActivity({
    user: req.user,
    action: 'UPDATE_BED',
    entityType: 'Bed',
    entityId: bed._id,
    description: `Updated bed ${bed.bedNumber}`,
    ipAddress: req.ip,
  });

  emitDashboardAndBedUpdate('bed:updated', updated, updated.ward._id);

  return sendSuccess(res, 200, 'Bed updated successfully', updated);
});

// PATCH /api/beds/:id/status
const updateBedStatus = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { status: targetStatus, note } = req.body;

  const bed = await Bed.findById(id).populate('ward', 'name wardCode wardType isActive');
  if (!bed) {
    throw new ApiError(404, 'Bed not found.');
  }

  // Nurse ward restriction
  if (
    req.user.role === 'NURSE' &&
    req.user.assignedWard &&
    (req.user.assignedWard._id || req.user.assignedWard).toString() !== bed.ward._id.toString()
  ) {
    throw new ApiError(403, 'Access denied. Nurses can only update beds in their assigned ward.');
  }

  if (req.user.role === 'DOCTOR') {
    throw new ApiError(403, 'Doctors cannot directly override bed operational statuses.');
  }

  if (!bed.isActive) {
    throw new ApiError(409, 'Cannot change status of a deactivated bed.');
  }

  if (targetStatus === 'OCCUPIED') {
    throw new ApiError(
      400,
      'Beds can only become OCCUPIED through the Patient Admission or Bed Transfer workflow.'
    );
  }

  if (bed.status === 'OCCUPIED') {
    throw new ApiError(
      409,
      'An occupied bed cannot change status manually. Discharge or transfer the patient first.'
    );
  }

  // Role-based workflow rules
  if (req.user.role === 'RECEPTIONIST') {
    const allowedForReceptionist =
      (bed.status === 'AVAILABLE' && targetStatus === 'RESERVED') ||
      (bed.status === 'RESERVED' && targetStatus === 'AVAILABLE');
    if (!allowedForReceptionist) {
      throw new ApiError(
        403,
        'Receptionists can only reserve an AVAILABLE bed or release a RESERVED bed.'
      );
    }
  }

  if (req.user.role === 'NURSE') {
    const allowedForNurse =
      (bed.status === 'CLEANING' && targetStatus === 'AVAILABLE') ||
      (bed.status === 'AVAILABLE' && targetStatus === 'CLEANING') ||
      targetStatus === 'MAINTENANCE';
    if (!allowedForNurse) {
      throw new ApiError(
        403,
        'Nurses can mark beds as CLEANING, mark CLEANING beds as AVAILABLE, or report MAINTENANCE.'
      );
    }
  }

  const previousStatus = bed.status;
  bed.status = targetStatus;

  if (previousStatus === 'CLEANING' && targetStatus === 'AVAILABLE') {
    bed.lastCleanedAt = new Date();
    bed.lastCleanedBy = req.user._id;
  }

  await bed.save();

  if (targetStatus === 'MAINTENANCE' && previousStatus !== 'MAINTENANCE') {
    await MaintenanceRecord.create({
      bed: bed._id,
      ward: bed.ward._id,
      reportedBy: req.user._id,
      reason: note || 'Reported from bed status board',
      status: 'REPORTED',
    });
  }

  await logActivity({
    user: req.user,
    action: 'UPDATE_BED_STATUS',
    entityType: 'Bed',
    entityId: bed._id,
    description: `Changed bed ${bed.bedNumber} status from ${previousStatus} to ${targetStatus}`,
    ipAddress: req.ip,
  });

  if (previousStatus === 'CLEANING' && targetStatus === 'AVAILABLE') {
    await createAndEmitNotification({
      recipientRoles: ['ADMIN', 'RECEPTIONIST'],
      ward: bed.ward._id,
      type: 'CLEANING',
      title: `Bed Ready: ${bed.bedNumber}`,
      message: `Bed ${bed.bedNumber} in ${bed.ward.name} has been cleaned and marked AVAILABLE by ${req.user.name}.`,
      metadata: { bedId: bed._id, wardId: bed.ward._id },
    });
    emitDashboardAndBedUpdate('bed:released', bed, bed.ward._id);
  } else {
    emitDashboardAndBedUpdate('bed:updated', bed, bed.ward._id);
  }

  return sendSuccess(res, 200, `Bed status updated to ${targetStatus}`, bed);
});

// DELETE /api/beds/:id (ADMIN only)
const deleteBed = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const bed = await Bed.findById(id);

  if (!bed) {
    throw new ApiError(404, 'Bed not found.');
  }

  if (bed.status === 'OCCUPIED' || bed.currentAdmission) {
    throw new ApiError(409, 'Cannot delete a bed with an active admission.');
  }

  const activeAdmission = await Admission.countDocuments({ bed: id, status: 'ADMITTED' });
  if (activeAdmission > 0) {
    throw new ApiError(409, 'Cannot delete a bed with an active admission.');
  }

  const historicalAdmissions = await Admission.countDocuments({ bed: id });
  if (historicalAdmissions > 0) {
    throw new ApiError(
      409,
      'This bed has historical admission records. Deactivate the bed instead of deleting it.'
    );
  }

  const wardId = bed.ward;
  await bed.deleteOne();

  await logActivity({
    user: req.user,
    action: 'DELETE_BED',
    entityType: 'Bed',
    entityId: id,
    description: `Deleted bed ${bed.bedNumber}`,
    ipAddress: req.ip,
  });

  emitDashboardAndBedUpdate('bed:updated', { _id: id, ward: wardId }, wardId);

  return sendSuccess(res, 200, 'Bed deleted successfully', null);
});

export { getBeds, getBedById, createBed, updateBed, updateBedStatus, deleteBed };
