import mongoose from 'mongoose';

const BED_STATUSES = ['AVAILABLE', 'OCCUPIED', 'RESERVED', 'CLEANING', 'MAINTENANCE'];
const BED_TYPES = [
  'General',
  'ICU',
  'Private',
  'Emergency',
  'Pediatric',
  'Maternity',
  'Isolation',
];

const BedSchema = new mongoose.Schema(
  {
    bedNumber: {
      type: String,
      required: [true, 'Bed number is required'],
      uppercase: true,
      trim: true,
      maxlength: [25, 'Bed number cannot exceed 25 characters'],
    },
    ward: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Ward',
      required: [true, 'Ward reference is required'],
    },
    bedType: {
      type: String,
      enum: {
        values: BED_TYPES,
        message: 'Invalid bed type',
      },
      default: 'General',
    },
    floorNumber: {
      type: Number,
      required: [true, 'Floor number is required'],
      min: [0, 'Floor number cannot be negative'],
    },
    description: {
      type: String,
      trim: true,
      default: '',
      maxlength: [400, 'Description cannot exceed 400 characters'],
    },
    equipment: {
      type: [String],
      default: [],
    },
    status: {
      type: String,
      enum: {
        values: BED_STATUSES,
        message: 'Invalid bed status',
      },
      default: 'AVAILABLE',
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    currentAdmission: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Admission',
      default: null,
    },
    lastCleanedAt: {
      type: Date,
      default: null,
    },
    lastCleanedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// Bed numbers must be unique within a ward
BedSchema.index({ ward: 1, bedNumber: 1 }, { unique: true });
BedSchema.index({ status: 1, isActive: 1 });
BedSchema.index({ ward: 1, status: 1 });

export default mongoose.model('Bed', BedSchema);
export { BED_STATUSES };
export { BED_TYPES };
