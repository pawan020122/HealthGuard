import mongoose from 'mongoose';

const BedTransferSchema = new mongoose.Schema(
  {
    admission: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Admission',
      required: [true, 'Admission reference is required'],
    },
    patient: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Patient',
      required: [true, 'Patient reference is required'],
    },
    fromBed: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Bed',
      required: [true, 'Source bed is required'],
    },
    fromWard: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Ward',
      required: [true, 'Source ward is required'],
    },
    toBed: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Bed',
      required: [true, 'Destination bed is required'],
    },
    toWard: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Ward',
      required: [true, 'Destination ward is required'],
    },
    reason: {
      type: String,
      required: [true, 'Transfer reason is required'],
      trim: true,
      maxlength: [400, 'Transfer reason cannot exceed 400 characters'],
    },
    notes: {
      type: String,
      trim: true,
      default: '',
    },
    transferredBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Transferred-by user is required'],
    },
    transferDate: {
      type: Date,
      default: Date.now,
    },
  },
  {
    timestamps: true,
  }
);

BedTransferSchema.index({ admission: 1, transferDate: -1 });
BedTransferSchema.index({ patient: 1, transferDate: -1 });

export default mongoose.model('BedTransfer', BedTransferSchema);
