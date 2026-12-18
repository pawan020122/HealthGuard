import Notification from '../models/Notification.js';
import { ApiError, sendSuccess, asyncHandler } from '../utils/response.js';

const buildNotificationAccessFilter = (user) => {
  const orConditions = [
    { recipient: user._id },
    { recipientRoles: user.role },
  ];
  if (user.assignedWard) {
    const wardId = user.assignedWard._id || user.assignedWard;
    orConditions.push({ ward: wardId, recipient: null, recipientRoles: { $size: 0 } });
  }
  return { $or: orConditions };
};

// GET /api/notifications
const getNotifications = asyncHandler(async (req, res) => {
  const { limit = 30 } = req.query;
  const filter = buildNotificationAccessFilter(req.user);

  const notifications = await Notification.find(filter)
    .populate('ward', 'name wardCode')
    .sort({ createdAt: -1 })
    .limit(Math.min(100, parseInt(limit, 10) || 30))
    .lean();

  const userIdStr = req.user._id.toString();
  const mapped = notifications.map((n) => ({
    ...n,
    isRead: (n.readBy || []).some((id) => id.toString() === userIdStr),
  }));

  const unreadCount = mapped.filter((n) => !n.isRead).length;

  return sendSuccess(res, 200, 'Notifications retrieved', {
    notifications: mapped,
    unreadCount,
  });
});

// PATCH /api/notifications/:id/read
const markAsRead = asyncHandler(async (req, res) => {
  const accessFilter = buildNotificationAccessFilter(req.user);
  const notification = await Notification.findOne({
    _id: req.params.id,
    ...accessFilter,
  });
  if (!notification) {
    throw new ApiError(404, 'Notification not found.');
  }

  await Notification.updateOne(
    { _id: notification._id },
    { $addToSet: { readBy: req.user._id } }
  );

  return sendSuccess(res, 200, 'Notification marked as read', null);
});

// PATCH /api/notifications/read-all
const markAllAsRead = asyncHandler(async (req, res) => {
  const filter = buildNotificationAccessFilter(req.user);
  await Notification.updateMany(filter, { $addToSet: { readBy: req.user._id } });

  return sendSuccess(res, 200, 'All notifications marked as read', null);
});

export { getNotifications, markAsRead, markAllAsRead };
