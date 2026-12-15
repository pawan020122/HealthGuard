import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import { ApiError, sendSuccess, asyncHandler } from '../utils/response.js';
import { logActivity } from '../utils/auditAndNotify.js';

const signToken = (user) =>
  jwt.sign(
    { id: user._id.toString(), role: user.role },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRE || '7d' }
  );

const buildCookieOptions = () => {
  const isProd = process.env.NODE_ENV === 'production';
  return {
    httpOnly: true,
    secure: isProd,
    sameSite: isProd ? 'none' : 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/',
  };
};

const formatUser = (user) => ({
  _id: user._id,
  name: user.name,
  email: user.email,
  role: user.role,
  employeeId: user.employeeId,
  department: user.department,
  specialization: user.specialization,
  assignedWard: user.assignedWard,
  phone: user.phone,
  isActive: user.isActive,
  lastLogin: user.lastLogin,
  createdAt: user.createdAt,
});

// POST /api/auth/login
const login = asyncHandler(async (req, res) => {
  const { email, password } = req.body;

  const user = await User.findOne({ email: String(email).toLowerCase().trim() })
    .select('+password')
    .populate('assignedWard', 'name wardCode wardType floorNumber');

  if (!user) {
    throw new ApiError(401, 'Invalid email or password.');
  }

  if (!user.isActive) {
    throw new ApiError(403, 'Your account has been deactivated. Contact an administrator.');
  }

  const isMatch = await user.comparePassword(password);
  if (!isMatch) {
    throw new ApiError(401, 'Invalid email or password.');
  }

  user.lastLogin = new Date();
  await user.save({ validateBeforeSave: false });

  const token = signToken(user);
  res.cookie('token', token, buildCookieOptions());

  await logActivity({
    user,
    action: 'LOGIN',
    entityType: 'User',
    entityId: user._id,
    description: `${user.name} (${user.role}) logged in`,
    ipAddress: req.ip,
  });

  return sendSuccess(res, 200, 'Login successful', {
    user: formatUser(user),
  });
});

// POST /api/auth/logout
const logout = asyncHandler(async (req, res) => {
  const isProd = process.env.NODE_ENV === 'production';
  res.clearCookie('token', {
    httpOnly: true,
    secure: isProd,
    sameSite: isProd ? 'none' : 'lax',
    path: '/',
  });

  if (req.user) {
    await logActivity({
      user: req.user,
      action: 'LOGOUT',
      entityType: 'User',
      entityId: req.user._id,
      description: `${req.user.name} logged out`,
      ipAddress: req.ip,
    });
  }

  return sendSuccess(res, 200, 'Logged out successfully', null);
});

// GET /api/auth/me
const getMe = asyncHandler(async (req, res) => {
  return sendSuccess(res, 200, 'Profile fetched successfully', {
    user: formatUser(req.user),
  });
});

// PATCH /api/auth/profile
const updateProfile = asyncHandler(async (req, res) => {
  const { name, phone, department, specialization, currentPassword, newPassword } = req.body;

  const user = await User.findById(req.user._id)
    .select('+password')
    .populate('assignedWard', 'name wardCode wardType floorNumber');

  if (!user) {
    throw new ApiError(404, 'User not found.');
  }

  if (name !== undefined) user.name = name;
  if (phone !== undefined) user.phone = phone;
  if (department !== undefined) user.department = department;
  if (specialization !== undefined) user.specialization = specialization;

  if (newPassword) {
    if (!currentPassword) {
      throw new ApiError(400, 'Current password is required to set a new password.');
    }
    const isMatch = await user.comparePassword(currentPassword);
    if (!isMatch) {
      throw new ApiError(401, 'Current password is incorrect.');
    }
    if (String(newPassword).length < 8) {
      throw new ApiError(422, 'New password must be at least 8 characters.');
    }
    user.password = newPassword;
  }

  await user.save();

  await logActivity({
    user,
    action: 'UPDATE_PROFILE',
    entityType: 'User',
    entityId: user._id,
    description: `${user.name} updated their profile`,
    ipAddress: req.ip,
  });

  return sendSuccess(res, 200, 'Profile updated successfully', {
    user: formatUser(user),
  });
});

export { login, logout, getMe, updateProfile };
