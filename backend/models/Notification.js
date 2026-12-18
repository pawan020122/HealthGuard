import mongoose from 'mongoose';

const NOTIFICATION_TYPES = [
  'ADMISSION',
  'DISCHARGE',
  'TRANSFER',
  'CLEANING',
  'MAINTENANCE',
  'LOW_AVAILABILITY',
  'WAITING_LIST',
  'BED_STATUS',
  'SYSTEM',
];

const NotificationSchema = new mongoose.Schema(
  {
    recipient: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    recipientRoles: {
      type: [String],
      enum: ['ADMIN', 'RECEPTIONIST', 'DOCTOR', 'NURSE'],
      default: [],
    },
    ward: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Ward',
      default: null,
    },
    type: {
      type: String,
      enum: NOTIFICATION_TYPES,
      required: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: [160, 'Notification title cannot exceed 160 characters'],
    },
    message: {
      type: String,
      required: true,
      trim: true,
      maxlength: [500, 'Notification message cannot exceed 500 characters'],
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    readBy: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
      default: [],
    },
  },
  {
    timestamps: true,
  }
);

NotificationSchema.index({ recipient: 1, createdAt: -1 });
NotificationSchema.index({ recipientRoles: 1, createdAt: -1 });
NotificationSchema.index({ ward: 1, createdAt: -1 });

export default mongoose.model('Notification', NotificationSchema);
export { NOTIFICATION_TYPES };
