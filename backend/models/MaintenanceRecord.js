import mongoose from 'mongoose';

const MAINTENANCE_STATUSES = ['REPORTED', 'IN_PROGRESS', 'COMPLETED'];

const MaintenanceRecordSchema = new mongoose.Schema(
  {
    bed: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Bed',
      required: [true, 'Bed reference is required'],
    },
    ward: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Ward',
      required: [true, 'Ward reference is required'],
    },
    reportedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Reporting user is required'],
    },
    assignedTo: {
      type: String,
      trim: true,
      default: 'Facilities & Biomedical Engineering',
    },
    reason: {
      type: String,
      required: [true, 'Maintenance reason is required'],
      trim: true,
      maxlength: [400, 'Reason cannot exceed 400 characters'],
    },
    status: {
      type: String,
      enum: {
        values: MAINTENANCE_STATUSES,
        message: 'Invalid maintenance status',
      },
      default: 'REPORTED',
    },
    repairNotes: {
      type: String,
      trim: true,
      default: '',
    },
    reportedAt: {
      type: Date,
      default: Date.now,
    },
    startedAt: {
      type: Date,
      default: null,
    },
    completedAt: {
      type: Date,
      default: null,
    },
    verifiedReady: {
      type: Boolean,
      default: false,
    },
    verifiedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    verifiedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

MaintenanceRecordSchema.index({ status: 1, reportedAt: -1 });
MaintenanceRecordSchema.index({ bed: 1, status: 1 });
MaintenanceRecordSchema.index({ ward: 1, reportedAt: -1 });

export default mongoose.model('MaintenanceRecord', MaintenanceRecordSchema);
export { MAINTENANCE_STATUSES };
