import mongoose from 'mongoose';

const HospitalSettingsSchema = new mongoose.Schema(
  {
    singletonKey: {
      type: String,
      default: 'DEFAULT',
      unique: true,
    },
    hospitalName: {
      type: String,
      default: 'HealthGuard General Hospital',
      trim: true,
      required: true,
    },
    tagline: {
      type: String,
      default: 'Centralized Bed Availability & Allocation Management System',
      trim: true,
    },
    address: {
      type: String,
      default: '100 Medical Center Parkway, Healthcare District',
      trim: true,
    },
    phone: {
      type: String,
      default: '+1 (555) 234-5678',
      trim: true,
    },
    email: {
      type: String,
      default: 'operations@healthguard.local',
      trim: true,
    },
    lowBedThresholdPercent: {
      type: Number,
      default: 20,
      min: 5,
      max: 50,
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

export default mongoose.model('HospitalSettings', HospitalSettingsSchema);
