import MaintenanceRecord from '../models/MaintenanceRecord.js';
import Bed from '../models/Bed.js';
import { ApiError, sendSuccess, asyncHandler } from '../utils/response.js';
import { runInTransaction, sessionOpts } from '../utils/transaction.js';
import { logActivity, createAndEmitNotification, emitDashboardAndBedUpdate } from '../utils/auditAndNotify.js';

// GET /api/maintenance
const getMaintenanceRecords = asyncHandler(async (req, res) => {
  const { status, ward } = req.query;
  const filter = {};

  if (req.user.role === 'NURSE' && req.user.assignedWard) {
    filter.ward = req.user.assignedWard._id || req.user.assignedWard;
  } else if (ward) {
    filter.ward = ward;
  }

  if (status) filter.status = status;

  const records = await MaintenanceRecord.find(filter)
    .populate('bed', 'bedNumber bedType status')
    .populate('ward', 'name wardCode wardType floorNumber')
    .populate('reportedBy', 'name role')
    .populate('verifiedBy', 'name role')
    .sort({ reportedAt: -1 });

  return sendSuccess(res, 200, 'Maintenance records retrieved', records);
});

// POST /api/maintenance (ADMIN, NURSE, RECEPTIONIST)
const reportMaintenance = asyncHandler(async (req, res) => {
  const { bedId, reason, assignedTo } = req.body;

  const result = await runInTransaction(async (session) => {
    const opts = sessionOpts(session);
    const bed = await Bed.findById(bedId, null, opts).populate('ward', 'name wardCode');

    if (!bed) {
      throw new ApiError(404, 'Bed not found.');
    }

    if (
      req.user.role === 'NURSE' &&
      req.user.assignedWard &&
      (req.user.assignedWard._id || req.user.assignedWard).toString() !== bed.ward._id.toString()
    ) {
      throw new ApiError(403, 'Nurses can only report maintenance for beds in their assigned ward.');
    }

    if (bed.status === 'OCCUPIED') {
      throw new ApiError(
        409,
        'Cannot place an OCCUPIED bed under maintenance. Transfer or discharge the patient first.'
      );
    }

    bed.status = 'MAINTENANCE';
    await bed.save(opts);

    const [record] = await MaintenanceRecord.create(
      [
        {
          bed: bed._id,
          ward: bed.ward._id,
          reportedBy: req.user._id,
          assignedTo: assignedTo || 'Facilities & Biomedical Engineering',
          reason,
          status: 'REPORTED',
          reportedAt: new Date(),
        },
      ],
      opts
    );

    return { record, bed };
  });

  const populated = await MaintenanceRecord.findById(result.record._id)
    .populate('bed', 'bedNumber bedType status')
    .populate('ward', 'name wardCode wardType floorNumber')
    .populate('reportedBy', 'name role');

  await logActivity({
    user: req.user,
    action: 'REPORT_MAINTENANCE',
    entityType: 'MaintenanceRecord',
    entityId: populated._id,
    description: `Reported maintenance for bed ${result.bed.bedNumber} (${result.bed.ward.name}): ${reason}`,
    ipAddress: req.ip,
  });

  await createAndEmitNotification({
    recipientRoles: ['ADMIN', 'NURSE', 'RECEPTIONIST'],
    ward: result.bed.ward._id,
    type: 'MAINTENANCE',
    title: `Bed Maintenance Reported: ${result.bed.bedNumber}`,
    message: `Bed ${result.bed.bedNumber} in ${result.bed.ward.name} moved to MAINTENANCE: ${reason}`,
    metadata: { bedId: result.bed._id, maintenanceId: populated._id },
  });

  emitDashboardAndBedUpdate('bed:updated', result.bed, result.bed.ward._id);

  return sendSuccess(res, 201, 'Bed maintenance issue reported', populated);
});

// PATCH /api/maintenance/:id (ADMIN, NURSE)
const updateMaintenanceRecord = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { status, repairNotes, assignedTo, verifyBedReady } = req.body;

  const result = await runInTransaction(async (session) => {
    const opts = sessionOpts(session);
    const record = await MaintenanceRecord.findById(id, null, opts)
      .populate('bed', 'bedNumber status ward')
      .populate('ward', 'name wardCode');

    if (!record) {
      throw new ApiError(404, 'Maintenance record not found.');
    }

    if (
      req.user.role === 'NURSE' &&
      req.user.assignedWard &&
      (req.user.assignedWard._id || req.user.assignedWard).toString() !== record.ward._id.toString()
    ) {
      throw new ApiError(403, 'Access denied for maintenance outside your assigned ward.');
    }

    if (assignedTo !== undefined) record.assignedTo = assignedTo;
    if (repairNotes !== undefined) record.repairNotes = repairNotes;

    if (status) {
      record.status = status;
      if (status === 'IN_PROGRESS' && !record.startedAt) {
        record.startedAt = new Date();
      }
      if (status === 'COMPLETED' && !record.completedAt) {
        record.completedAt = new Date();
      }
    }

    let updatedBed = null;
    if (verifyBedReady === true) {
      if (record.status !== 'COMPLETED') {
        throw new ApiError(
          409,
          'Repair must be marked COMPLETED before confirming the bed is ready for use.'
        );
      }

      updatedBed = await Bed.findOneAndUpdate(
        { _id: record.bed._id, status: 'MAINTENANCE' },
        { $set: { status: 'AVAILABLE' } },
        { new: true, ...opts }
      );
      if (!updatedBed) {
        throw new ApiError(
          409,
          'The bed is no longer under maintenance and cannot be verified as ready.'
        );
      }

      record.verifiedReady = true;
      record.verifiedBy = req.user._id;
      record.verifiedAt = new Date();
    }

    await record.save(opts);
    return { record, updatedBed };
  });
  const { record, updatedBed } = result;

  const populated = await MaintenanceRecord.findById(record._id)
    .populate('bed', 'bedNumber bedType status')
    .populate('ward', 'name wardCode wardType floorNumber')
    .populate('reportedBy', 'name role')
    .populate('verifiedBy', 'name role');

  await logActivity({
    user: req.user,
    action: 'UPDATE_MAINTENANCE',
    entityType: 'MaintenanceRecord',
    entityId: record._id,
    description: `Updated maintenance for bed ${record.bed.bedNumber} (${record.status}${verifyBedReady ? ', verified ready' : ''})`,
    ipAddress: req.ip,
  });

  if (updatedBed) {
    await createAndEmitNotification({
      recipientRoles: ['ADMIN', 'RECEPTIONIST'],
      ward: record.ward._id,
      type: 'MAINTENANCE',
      title: `Maintenance Complete: Bed ${updatedBed.bedNumber}`,
      message: `Bed ${updatedBed.bedNumber} in ${record.ward.name} passed maintenance verification and is now AVAILABLE.`,
      metadata: { bedId: updatedBed._id },
    });
    emitDashboardAndBedUpdate('bed:released', updatedBed, record.ward._id);
  }

  return sendSuccess(res, 200, 'Maintenance record updated', populated);
});

export { getMaintenanceRecords, reportMaintenance, updateMaintenanceRecord };
