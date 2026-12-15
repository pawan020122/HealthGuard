import User from '../models/User.js';
import Ward from '../models/Ward.js';
import ActivityLog from '../models/ActivityLog.js';
import HospitalSettings from '../models/HospitalSettings.js';
import { ApiError, sendSuccess, asyncHandler } from '../utils/response.js';
import { getNextSequence } from '../utils/counters.js';
import { logActivity } from '../utils/auditAndNotify.js';

// GET /api/users (ADMIN only)
const getUsers = asyncHandler(async (req, res) => {
  const { role, isActive, search, page = 1, limit = 20 } = req.query;
  const filter = {};

  if (role) filter.role = role;
  if (isActive !== undefined && isActive !== '') {
    filter.isActive = isActive === 'true';
  }
  if (search) {
    const regex = new RegExp(String(search).trim(), 'i');
    filter.$or = [{ name: regex }, { email: regex }, { employeeId: regex }, { department: regex }];
  }

  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
  const skip = (pageNum - 1) * limitNum;

  const [users, total] = await Promise.all([
    User.find(filter)
      .populate('assignedWard', 'name wardCode wardType floorNumber')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum),
    User.countDocuments(filter),
  ]);

  return sendSuccess(res, 200, 'Staff list retrieved', users, {
    total,
    page: pageNum,
    limit: limitNum,
    totalPages: Math.ceil(total / limitNum),
  });
});

// GET /api/users/doctors (Accessible by ADMIN, RECEPTIONIST, DOCTOR, NURSE for dropdowns)
const getDoctors = asyncHandler(async (_req, res) => {
  const doctors = await User.find({ role: 'DOCTOR', isActive: true })
    .select('name email employeeId department specialization phone')
    .sort({ name: 1 });

  return sendSuccess(res, 200, 'Active doctors retrieved', doctors);
});

// POST /api/users (ADMIN only)
const createUser = asyncHandler(async (req, res) => {
  const {
    name,
    email,
    password,
    role,
    employeeId,
    department,
    specialization,
    assignedWard,
    phone,
  } = req.body;

  const existing = await User.findOne({ email: String(email).toLowerCase().trim() });
  if (existing) {
    throw new ApiError(409, 'A staff account with this email already exists.');
  }

  if (assignedWard) {
    const ward = await Ward.findById(assignedWard);
    if (!ward) {
      throw new ApiError(404, 'Assigned ward not found.');
    }
  }

  let finalEmployeeId = employeeId ? String(employeeId).toUpperCase().trim() : '';
  if (!finalEmployeeId) {
    const seq = await getNextSequence('employee');
    finalEmployeeId = `EMP-${String(seq).padStart(4, '0')}`;
  }

  const created = await User.create({
    name,
    email,
    password,
    role,
    employeeId: finalEmployeeId,
    department: department || 'General Operations',
    specialization: specialization || '',
    assignedWard: assignedWard || null,
    phone: phone || '',
    isActive: true,
  });

  const user = await User.findById(created._id).populate(
    'assignedWard',
    'name wardCode wardType floorNumber'
  );

  await logActivity({
    user: req.user,
    action: 'CREATE_STAFF',
    entityType: 'User',
    entityId: user._id,
    description: `Created staff account ${user.name} (${user.role})`,
    ipAddress: req.ip,
  });

  return sendSuccess(res, 201, 'Staff account created successfully', user);
});

// PUT /api/users/:id (ADMIN only)
const updateUser = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const {
    name,
    email,
    password,
    role,
    department,
    specialization,
    assignedWard,
    phone,
    isActive,
  } = req.body;

  const user = await User.findById(id);
  if (!user) {
    throw new ApiError(404, 'Staff member not found.');
  }

  if (user._id.toString() === req.user._id.toString() && isActive === false) {
    throw new ApiError(400, 'You cannot deactivate your own administrator account.');
  }

  if (email && String(email).toLowerCase().trim() !== user.email) {
    const dup = await User.findOne({ email: String(email).toLowerCase().trim() });
    if (dup) {
      throw new ApiError(409, 'Email is already in use by another staff member.');
    }
    user.email = email;
  }

  if (assignedWard) {
    const ward = await Ward.findById(assignedWard);
    if (!ward) {
      throw new ApiError(404, 'Assigned ward not found.');
    }
    user.assignedWard = assignedWard;
  } else if (assignedWard === null || assignedWard === '') {
    user.assignedWard = null;
  }

  if (name !== undefined) user.name = name;
  if (role !== undefined) user.role = role;
  if (department !== undefined) user.department = department;
  if (specialization !== undefined) user.specialization = specialization;
  if (phone !== undefined) user.phone = phone;
  if (typeof isActive === 'boolean') user.isActive = isActive;
  if (password) user.password = password;

  await user.save();

  const updated = await User.findById(user._id).populate(
    'assignedWard',
    'name wardCode wardType floorNumber'
  );

  await logActivity({
    user: req.user,
    action: 'UPDATE_STAFF',
    entityType: 'User',
    entityId: updated._id,
    description: `Updated staff account ${updated.name} (${updated.role})`,
    ipAddress: req.ip,
  });

  return sendSuccess(res, 200, 'Staff account updated successfully', updated);
});

// PATCH /api/users/:id/status (ADMIN only)
const toggleUserStatus = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const user = await User.findById(id);

  if (!user) {
    throw new ApiError(404, 'Staff member not found.');
  }

  if (user._id.toString() === req.user._id.toString()) {
    throw new ApiError(400, 'You cannot deactivate your own account.');
  }

  user.isActive = typeof req.body.isActive === 'boolean' ? req.body.isActive : !user.isActive;
  await user.save({ validateBeforeSave: false });

  await logActivity({
    user: req.user,
    action: user.isActive ? 'ACTIVATE_STAFF' : 'DEACTIVATE_STAFF',
    entityType: 'User',
    entityId: user._id,
    description: `${user.isActive ? 'Activated' : 'Deactivated'} staff account ${user.name}`,
    ipAddress: req.ip,
  });

  return sendSuccess(
    res,
    200,
    `Staff account ${user.isActive ? 'activated' : 'deactivated'} successfully`,
    user
  );
});

// GET /api/users/activity-logs (ADMIN only)
const getActivityLogs = asyncHandler(async (req, res) => {
  const { entityType, action, page = 1, limit = 25 } = req.query;
  const filter = {};
  if (entityType) filter.entityType = entityType;
  if (action) filter.action = action;

  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 25));
  const skip = (pageNum - 1) * limitNum;

  const [logs, total] = await Promise.all([
    ActivityLog.find(filter)
      .populate('user', 'name email role employeeId')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum),
    ActivityLog.countDocuments(filter),
  ]);

  return sendSuccess(res, 200, 'Activity logs retrieved', logs, {
    total,
    page: pageNum,
    limit: limitNum,
    totalPages: Math.ceil(total / limitNum),
  });
});

// GET /api/users/hospital-settings
const getHospitalSettings = asyncHandler(async (_req, res) => {
  let settings = await HospitalSettings.findOne({ singletonKey: 'DEFAULT' });
  if (!settings) {
    settings = await HospitalSettings.create({ singletonKey: 'DEFAULT' });
  }
  return sendSuccess(res, 200, 'Hospital settings retrieved', settings);
});

// PUT /api/users/hospital-settings (ADMIN only)
const updateHospitalSettings = asyncHandler(async (req, res) => {
  const { hospitalName, tagline, address, phone, email, lowBedThresholdPercent } = req.body;

  const settings = await HospitalSettings.findOneAndUpdate(
    { singletonKey: 'DEFAULT' },
    {
      $set: {
        ...(hospitalName !== undefined ? { hospitalName } : {}),
        ...(tagline !== undefined ? { tagline } : {}),
        ...(address !== undefined ? { address } : {}),
        ...(phone !== undefined ? { phone } : {}),
        ...(email !== undefined ? { email } : {}),
        ...(lowBedThresholdPercent !== undefined ? { lowBedThresholdPercent } : {}),
        updatedBy: req.user._id,
      },
    },
    { new: true, upsert: true, runValidators: true }
  );

  await logActivity({
    user: req.user,
    action: 'UPDATE_SETTINGS',
    entityType: 'HospitalSettings',
    entityId: settings._id,
    description: 'Updated hospital configuration settings',
    ipAddress: req.ip,
  });

  return sendSuccess(res, 200, 'Hospital settings updated successfully', settings);
});

export { getUsers, getDoctors, createUser, updateUser, toggleUserStatus, getActivityLogs, getHospitalSettings, updateHospitalSettings };
