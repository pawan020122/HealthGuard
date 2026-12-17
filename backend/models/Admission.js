import mongoose from 'mongoose';

const ADMISSION_PRIORITIES = ['NORMAL', 'URGENT', 'EMERGENCY'];
const ADMISSION_STATUSES = ['ADMITTED', 'DISCHARGED', 'TRANSFERRED', 'CANCELLED'];

const AdmissionSchema = new mongoose.Schema(
  {
    admissionId: {
      type: String,
      required: [true, 'Admission ID is required'],
      unique: true,
      uppercase: true,
      trim: true,
    },
    patient: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Patient',
      required: [true, 'Patient reference is required'],
    },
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
    assignedDoctor: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Assigned doctor is required'],
    },
    admittedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Admitting staff reference is required'],
    },
    admissionDate: {
      type: Date,
      default: Date.now,
    },
    admissionReason: {
      type: String,
      required: [true, 'Admission reason is required'],
      trim: true,
      maxlength: [500, 'Admission reason cannot exceed 500 characters'],
    },
    priority: {
      type: String,
      enum: {
        values: ADMISSION_PRIORITIES,
        message: 'Priority must be NORMAL, URGENT, or EMERGENCY',
      },
      default: 'NORMAL',
    },
    status: {
      type: String,
      enum: {
        values: ADMISSION_STATUSES,
        message: 'Invalid admission status',
      },
      default: 'ADMITTED',
    },
    notes: {
      type: String,
      trim: true,
      default: '',
      maxlength: [1000, 'Notes cannot exceed 1000 characters'],
    },
    dischargeRecommended: {
      type: Boolean,
      default: false,
    },
    dischargeRecommendedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    dischargeRecommendedAt: {
      type: Date,
      default: null,
    },
    dischargeDate: {
      type: Date,
      default: null,
    },
    dischargeNotes: {
      type: String,
      trim: true,
      default: '',
    },
    dischargedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    transferCount: {
      type: Number,
      default: 0,
    },
  },
  {
    timestamps: true,
  }
);

// Prevent multiple active admissions for the same patient or same bed
AdmissionSchema.index(
  { patient: 1 },
  { unique: true, partialFilterExpression: { status: 'ADMITTED' } }
);
AdmissionSchema.index(
  { bed: 1 },
  { unique: true, partialFilterExpression: { status: 'ADMITTED' } }
);
AdmissionSchema.index({ status: 1, admissionDate: -1 });
AdmissionSchema.index({ ward: 1, status: 1 });
AdmissionSchema.index({ assignedDoctor: 1, status: 1 });

export default mongoose.model('Admission', AdmissionSchema);
export { ADMISSION_PRIORITIES };
export { ADMISSION_STATUSES };
