import Ward from '../models/Ward.js';
import Bed from '../models/Bed.js';
import Admission from '../models/Admission.js';
import User from '../models/User.js';
import { ApiError, sendSuccess, asyncHandler } from '../utils/response.js';
import { logActivity, emitScopedHospitalEvent } from '../utils/auditAndNotify.js';

// GET /api/wards
const getWards = asyncHandler(async (req, res) => {
  const { search, wardType, isActive } = req.query;
  const filter = {};

  // Nurses assigned to a specific ward can only view their assigned ward
  if (req.user.role === 'NURSE' && req.user.assignedWard) {
    filter._id = req.user.assignedWard._id || req.user.assignedWard;
  }

  if (wardType) filter.wardType = wardType;
  if (isActive !== undefined && isActive !== '') {
    filter.isActive = isActive === 'true';
  }
  if (search) {
    const regex = new RegExp(String(search).trim(), 'i');
    filter.$or = [{ name: regex }, { wardCode: regex }, { wardType: regex }];
  }

  const wards = await Ward.find(filter)
    .populate('inCharge', 'name email role employeeId phone')
    .sort({ floorNumber: 1, name: 1 })
    .lean();

  const wardIds = wards.map((w) => w._id);
  const bedStats = await Bed.aggregate([
    { $match: { ward: { $in: wardIds }, isActive: true } },
    {
      $group: {
        _id: { ward: '$ward', status: '$status' },
        count: { $sum: 1 },
      },
    },
  ]);

  const statsMap = {};
  for (const row of bedStats) {
    const wId = row._id.ward.toString();
    if (!statsMap[wId]) {
      statsMap[wId] = {
        totalActiveBeds: 0,
        AVAILABLE: 0,
        OCCUPIED: 0,
        RESERVED: 0,
        CLEANING: 0,
        MAINTENANCE: 0,
      };
    }
    statsMap[wId][row._id.status] = row.count;
    statsMap[wId].totalActiveBeds += row.count;
  }

  const enriched = wards.map((ward) => {
    const s = statsMap[ward._id.toString()] || {
      totalActiveBeds: 0,
      AVAILABLE: 0,
      OCCUPIED: 0,
      RESERVED: 0,
      CLEANING: 0,
      MAINTENANCE: 0,
    };
    const occupancyRate =
      s.totalActiveBeds > 0 ? Number(((s.OCCUPIED / s.totalActiveBeds) * 100).toFixed(1)) : 0;

    return {
      ...ward,
      bedSummary: {
        ...s,
        occupancyRate,
      },
    };
  });

  return sendSuccess(res, 200, 'Wards retrieved successfully', enriched);
});

// GET /api/wards/:id
const getWardById = asyncHandler(async (req, res) => {
  const { id } = req.params;

  if (
    req.user.role === 'NURSE' &&
    req.user.assignedWard &&
    (req.user.assignedWard._id || req.user.assignedWard).toString() !== id
  ) {
    throw new ApiError(403, 'Access denied. You can only view your assigned ward.');
  }

  const ward = await Ward.findById(id)
    .populate('inCharge', 'name email role employeeId phone')
    .lean();

  if (!ward) {
    throw new ApiError(404, 'Ward not found.');
  }

  const beds = await Bed.find({ ward: id })
    .populate({
      path: 'currentAdmission',
      select: 'admissionId patient assignedDoctor priority admissionDate',
      populate: [
        { path: 'patient', select: 'patientId fullName gender dateOfBirth' },
        { path: 'assignedDoctor', select: 'name specialization' },
      ],
    })
    .sort({ bedNumber: 1 });

  const activeBeds = beds.filter((b) => b.isActive);
  const occupiedCount = activeBeds.filter((b) => b.status === 'OCCUPIED').length;

  return sendSuccess(res, 200, 'Ward details retrieved', {
    ...ward,
    beds,
    bedSummary: {
      totalActiveBeds: activeBeds.length,
      AVAILABLE: activeBeds.filter((b) => b.status === 'AVAILABLE').length,
      OCCUPIED: occupiedCount,
      RESERVED: activeBeds.filter((b) => b.status === 'RESERVED').length,
      CLEANING: activeBeds.filter((b) => b.status === 'CLEANING').length,
      MAINTENANCE: activeBeds.filter((b) => b.status === 'MAINTENANCE').length,
      occupancyRate:
        activeBeds.length > 0 ? Number(((occupiedCount / activeBeds.length) * 100).toFixed(1)) : 0,
    },
  });
});

// POST /api/wards (ADMIN only)
const createWard = asyncHandler(async (req, res) => {
  const { wardCode, name, wardType, floorNumber, description, totalCapacity, inCharge } = req.body;

  const existingCode = await Ward.findOne({ wardCode: String(wardCode).toUpperCase().trim() });
  if (existingCode) {
    throw new ApiError(409, 'A ward with this ward code already exists.');
  }

  if (inCharge) {
    const staff = await User.findById(inCharge);
    if (!staff) {
      throw new ApiError(404, 'Assigned ward in-charge user not found.');
    }
  }

  const ward = await Ward.create({
    wardCode,
    name,
    wardType,
    floorNumber,
    description: description || '',
    totalCapacity,
    inCharge: inCharge || null,
    isActive: true,
  });

  const populated = await Ward.findById(ward._id).populate(
    'inCharge',
    'name email role employeeId'
  );

  await logActivity({
    user: req.user,
    action: 'CREATE_WARD',
    entityType: 'Ward',
    entityId: ward._id,
    description: `Created ward ${ward.name} (${ward.wardCode})`,
    ipAddress: req.ip,
  });

  emitScopedHospitalEvent('ward:updated', { wardId: ward._id.toString() }, [ward._id]);

  return sendSuccess(res, 201, 'Ward created successfully', populated);
});

// PUT /api/wards/:id (ADMIN only)
const updateWard = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { wardCode, name, wardType, floorNumber, description, totalCapacity, inCharge, isActive } =
    req.body;

  const ward = await Ward.findById(id);
  if (!ward) {
    throw new ApiError(404, 'Ward not found.');
  }

  if (wardCode && String(wardCode).toUpperCase().trim() !== ward.wardCode) {
    const dup = await Ward.findOne({ wardCode: String(wardCode).toUpperCase().trim() });
    if (dup) {
      throw new ApiError(409, 'Ward code is already in use.');
    }
    ward.wardCode = wardCode;
  }

  if (isActive === false && ward.isActive) {
    const activeAdmissions = await Admission.countDocuments({ ward: id, status: 'ADMITTED' });
    if (activeAdmissions > 0) {
      throw new ApiError(
        409,
        'Cannot deactivate a ward that currently has active patient admissions.'
      );
    }
  }

  if (inCharge) {
    const staff = await User.findById(inCharge);
    if (!staff) throw new ApiError(404, 'Assigned ward in-charge user not found.');
    ward.inCharge = inCharge;
  } else if (inCharge === null || inCharge === '') {
    ward.inCharge = null;
  }

  if (name !== undefined) ward.name = name;
  if (wardType !== undefined) ward.wardType = wardType;
  if (floorNumber !== undefined) ward.floorNumber = floorNumber;
  if (description !== undefined) ward.description = description;
  if (totalCapacity !== undefined) ward.totalCapacity = totalCapacity;
  if (typeof isActive === 'boolean') ward.isActive = isActive;

  await ward.save();

  const updated = await Ward.findById(ward._id).populate('inCharge', 'name email role employeeId');

  await logActivity({
    user: req.user,
    action: 'UPDATE_WARD',
    entityType: 'Ward',
    entityId: ward._id,
    description: `Updated ward ${ward.name} (${ward.wardCode})`,
    ipAddress: req.ip,
  });

  emitScopedHospitalEvent('ward:updated', { wardId: ward._id.toString() }, [ward._id]);

  return sendSuccess(res, 200, 'Ward updated successfully', updated);
});

// PATCH /api/wards/:id/status (ADMIN only)
const toggleWardStatus = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const ward = await Ward.findById(id);

  if (!ward) {
    throw new ApiError(404, 'Ward not found.');
  }

  const nextState = typeof req.body.isActive === 'boolean' ? req.body.isActive : !ward.isActive;

  if (!nextState) {
    const activeAdmissions = await Admission.countDocuments({ ward: id, status: 'ADMITTED' });
    if (activeAdmissions > 0) {
      throw new ApiError(
        409,
        'Cannot deactivate a ward with active admissions. Discharge or transfer patients first.'
      );
    }
  }

  ward.isActive = nextState;
  await ward.save();

  await logActivity({
    user: req.user,
    action: ward.isActive ? 'ACTIVATE_WARD' : 'DEACTIVATE_WARD',
    entityType: 'Ward',
    entityId: ward._id,
    description: `${ward.isActive ? 'Activated' : 'Deactivated'} ward ${ward.name}`,
    ipAddress: req.ip,
  });

  emitScopedHospitalEvent('ward:updated', { wardId: ward._id.toString() }, [ward._id]);

  return sendSuccess(
    res,
    200,
    `Ward ${ward.isActive ? 'activated' : 'deactivated'} successfully`,
    ward
  );
});

// DELETE /api/wards/:id (ADMIN only)
const deleteWard = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const ward = await Ward.findById(id);

  if (!ward) {
    throw new ApiError(404, 'Ward not found.');
  }

  const activeAdmissions = await Admission.countDocuments({ ward: id, status: 'ADMITTED' });
  if (activeAdmissions > 0) {
    throw new ApiError(409, 'Cannot delete a ward containing beds with active admissions.');
  }

  const occupiedOrReservedBeds = await Bed.countDocuments({
    ward: id,
    status: { $in: ['OCCUPIED', 'RESERVED'] },
  });
  if (occupiedOrReservedBeds > 0) {
    throw new ApiError(409, 'Cannot delete a ward with occupied or reserved beds.');
  }

  const bedCount = await Bed.countDocuments({ ward: id });
  if (bedCount > 0) {
    throw new ApiError(
      409,
      'Ward still has beds assigned. Remove beds or deactivate the ward instead.'
    );
  }

  await ward.deleteOne();

  await logActivity({
    user: req.user,
    action: 'DELETE_WARD',
    entityType: 'Ward',
    entityId: id,
    description: `Deleted ward ${ward.name} (${ward.wardCode})`,
    ipAddress: req.ip,
  });

  return sendSuccess(res, 200, 'Ward deleted successfully', null);
});

export { getWards, getWardById, createWard, updateWard, toggleWardStatus, deleteWard };
