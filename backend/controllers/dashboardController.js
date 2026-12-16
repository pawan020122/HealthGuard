import Bed from '../models/Bed.js';
import Ward from '../models/Ward.js';
import Patient from '../models/Patient.js';
import Admission from '../models/Admission.js';
import ActivityLog from '../models/ActivityLog.js';
import HospitalSettings from '../models/HospitalSettings.js';
import { sendSuccess, asyncHandler } from '../utils/response.js';

// GET /api/dashboard/stats
const getDashboardStats = asyncHandler(async (req, res) => {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const sevenDaysAgo = new Date(startOfToday);
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6);

  const sixMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 5, 1);

  const isNurseScoped = req.user.role === 'NURSE' && req.user.assignedWard;
  const scopedWardId = isNurseScoped
    ? req.user.assignedWard._id || req.user.assignedWard
    : null;

  const bedMatch = { isActive: true, ...(scopedWardId ? { ward: scopedWardId } : {}) };
  const wardMatch = { isActive: true, ...(scopedWardId ? { _id: scopedWardId } : {}) };
  const admissionScope = scopedWardId ? { ward: scopedWardId } : {};

  const [
    bedCountsByStatus,
    totalPatients,
    activeAdmissions,
    todaysAdmissions,
    todaysDischarges,
    wards,
    recentAdmissions,
    recentDischarges,
    recentlyUpdatedBeds,
    recentActivity,
    dailyAdmissionTrend,
    dailyDischargeTrend,
    monthlyAdmissions,
    settings,
  ] = await Promise.all([
    Bed.aggregate([
      { $match: bedMatch },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]),
    Patient.countDocuments(),
    Admission.countDocuments({ ...admissionScope, status: 'ADMITTED' }),
    Admission.countDocuments({
      ...admissionScope,
      admissionDate: { $gte: startOfToday },
    }),
    Admission.countDocuments({
      ...admissionScope,
      status: 'DISCHARGED',
      dischargeDate: { $gte: startOfToday },
    }),
    Ward.find(wardMatch).sort({ floorNumber: 1, name: 1 }).lean(),
    Admission.find({ ...admissionScope, status: 'ADMITTED' })
      .populate('patient', 'patientId fullName')
      .populate('ward', 'name wardCode')
      .populate('bed', 'bedNumber')
      .populate('assignedDoctor', 'name')
      .sort({ admissionDate: -1 })
      .limit(5)
      .lean(),
    Admission.find({ ...admissionScope, status: 'DISCHARGED' })
      .populate('patient', 'patientId fullName')
      .populate('ward', 'name wardCode')
      .populate('bed', 'bedNumber')
      .sort({ dischargeDate: -1 })
      .limit(5)
      .lean(),
    Bed.find(bedMatch)
      .populate('ward', 'name wardCode')
      .sort({ updatedAt: -1 })
      .limit(6)
      .lean(),
    req.user.role === 'ADMIN'
      ? ActivityLog.find()
          .populate('user', 'name role')
          .sort({ createdAt: -1 })
          .limit(8)
          .lean()
      : Promise.resolve([]),
    Admission.aggregate([
      {
        $match: {
          ...admissionScope,
          admissionDate: { $gte: sevenDaysAgo },
        },
      },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$admissionDate' } },
          count: { $sum: 1 },
        },
      },
    ]),
    Admission.aggregate([
      {
        $match: {
          ...admissionScope,
          status: 'DISCHARGED',
          dischargeDate: { $gte: sevenDaysAgo },
        },
      },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$dischargeDate' } },
          count: { $sum: 1 },
        },
      },
    ]),
    Admission.aggregate([
      {
        $match: {
          ...admissionScope,
          admissionDate: { $gte: sixMonthsAgo },
        },
      },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m', date: '$admissionDate' } },
          count: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    HospitalSettings.findOne({ singletonKey: 'DEFAULT' }).lean(),
  ]);

  const statusTotals = {
    AVAILABLE: 0,
    OCCUPIED: 0,
    RESERVED: 0,
    CLEANING: 0,
    MAINTENANCE: 0,
  };
  let totalBeds = 0;
  for (const item of bedCountsByStatus) {
    statusTotals[item._id] = item.count;
    totalBeds += item.count;
  }

  const occupancyRate =
    totalBeds > 0 ? Number(((statusTotals.OCCUPIED / totalBeds) * 100).toFixed(1)) : 0;

  // Ward-wise breakdown
  const wardBedAgg = await Bed.aggregate([
    { $match: bedMatch },
    {
      $group: {
        _id: { ward: '$ward', status: '$status' },
        count: { $sum: 1 },
      },
    },
  ]);

  const wardStatMap = {};
  for (const row of wardBedAgg) {
    const wId = row._id.ward.toString();
    if (!wardStatMap[wId]) {
      wardStatMap[wId] = {
        total: 0,
        AVAILABLE: 0,
        OCCUPIED: 0,
        RESERVED: 0,
        CLEANING: 0,
        MAINTENANCE: 0,
      };
    }
    wardStatMap[wId][row._id.status] = row.count;
    wardStatMap[wId].total += row.count;
  }

  const lowBedThreshold = settings?.lowBedThresholdPercent ?? 20;
  const wardStats = wards.map((w) => {
    const s = wardStatMap[w._id.toString()] || {
      total: 0,
      AVAILABLE: 0,
      OCCUPIED: 0,
      RESERVED: 0,
      CLEANING: 0,
      MAINTENANCE: 0,
    };
    const utilization = s.total > 0 ? Number(((s.OCCUPIED / s.total) * 100).toFixed(1)) : 0;
    const availablePercent = s.total > 0 ? Number(((s.AVAILABLE / s.total) * 100).toFixed(1)) : 0;
    return {
      _id: w._id,
      name: w.name,
      wardCode: w.wardCode,
      wardType: w.wardType,
      total: s.total,
      available: s.AVAILABLE,
      occupied: s.OCCUPIED,
      reserved: s.RESERVED,
      cleaning: s.CLEANING,
      maintenance: s.MAINTENANCE,
      utilization,
      availablePercent,
      isLowAvailability: s.total > 0 && availablePercent <= lowBedThreshold,
    };
  });

  const lowAvailabilityWarnings = wardStats.filter((w) => w.isLowAvailability);

  // Build continuous 7-day trend array
  const admTrendMap = new Map(dailyAdmissionTrend.map((d) => [d._id, d.count]));
  const disTrendMap = new Map(dailyDischargeTrend.map((d) => [d._id, d.count]));
  const admissionDischargeTrends = [];
  for (let i = 6; i >= 0; i -= 1) {
    const d = new Date(startOfToday);
    d.setDate(d.getDate() - i);
    const key = d.toISOString().slice(0, 10);
    admissionDischargeTrends.push({
      date: key,
      label: d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
      admissions: admTrendMap.get(key) || 0,
      discharges: disTrendMap.get(key) || 0,
    });
  }

  // Build continuous 6-month series
  const monthlyMap = new Map(monthlyAdmissions.map((m) => [m._id, m.count]));
  const monthlyStats = [];
  for (let i = 5; i >= 0; i -= 1) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    monthlyStats.push({
      month: key,
      label: d.toLocaleDateString('en-US', { month: 'short', year: '2-digit' }),
      admissions: monthlyMap.get(key) || 0,
    });
  }

  return sendSuccess(res, 200, 'Dashboard statistics retrieved', {
    summary: {
      totalBeds,
      availableBeds: statusTotals.AVAILABLE,
      occupiedBeds: statusTotals.OCCUPIED,
      reservedBeds: statusTotals.RESERVED,
      cleaningBeds: statusTotals.CLEANING,
      maintenanceBeds: statusTotals.MAINTENANCE,
      totalPatients,
      activeAdmissions,
      todaysAdmissions,
      todaysDischarges,
      occupancyRate,
    },
    wardStats,
    admissionDischargeTrends,
    monthlyStats,
    recentAdmissions,
    recentDischarges,
    recentlyUpdatedBeds,
    lowAvailabilityWarnings,
    recentActivity,
  });
});

export { getDashboardStats };
