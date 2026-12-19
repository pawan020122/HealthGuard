import PDFDocument from 'pdfkit';
import Bed from '../models/Bed.js';
import Ward from '../models/Ward.js';
import Admission from '../models/Admission.js';
import MaintenanceRecord from '../models/MaintenanceRecord.js';
import HospitalSettings from '../models/HospitalSettings.js';
import { sendSuccess, asyncHandler } from '../utils/response.js';

const resolveDateRange = ({ range = '30d', startDate, endDate }) => {
  const now = new Date();
  const end = endDate ? new Date(endDate) : new Date(now);
  end.setHours(23, 59, 59, 999);

  let start;
  if (range === 'today') {
    start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  } else if (range === '7d') {
    start = new Date(now);
    start.setDate(start.getDate() - 6);
    start.setHours(0, 0, 0, 0);
  } else if (range === 'custom' && startDate) {
    start = new Date(startDate);
    start.setHours(0, 0, 0, 0);
  } else {
    // default 30d
    start = new Date(now);
    start.setDate(start.getDate() - 29);
    start.setHours(0, 0, 0, 0);
  }

  return { start, end };
};

const buildReportData = async ({ range, startDate, endDate, wardType }) => {
  const { start, end } = resolveDateRange({ range, startDate, endDate });

  const wardFilter = { isActive: true };
  if (wardType) wardFilter.wardType = wardType;

  const wards = await Ward.find(wardFilter).sort({ floorNumber: 1, name: 1 }).lean();
  const wardIds = wards.map((w) => w._id);

  const bedFilter = { isActive: true, ...(wardType ? { ward: { $in: wardIds } } : {}) };
  const admWardFilter = wardType ? { ward: { $in: wardIds } } : {};

  const [
    bedsByWardStatus,
    admissionsInRange,
    dischargesInRange,
    avgStayAgg,
    admissionDailyAgg,
    dischargeDailyAgg,
    maintenanceHistory,
    settings,
  ] = await Promise.all([
    Bed.aggregate([
      { $match: bedFilter },
      {
        $group: {
          _id: { ward: '$ward', status: '$status' },
          count: { $sum: 1 },
        },
      },
    ]),
    Admission.countDocuments({
      ...admWardFilter,
      admissionDate: { $gte: start, $lte: end },
    }),
    Admission.countDocuments({
      ...admWardFilter,
      status: 'DISCHARGED',
      dischargeDate: { $gte: start, $lte: end },
    }),
    Admission.aggregate([
      {
        $match: {
          ...admWardFilter,
          status: 'DISCHARGED',
          dischargeDate: { $gte: start, $lte: end, $ne: null },
        },
      },
      {
        $project: {
          stayDays: {
            $divide: [{ $subtract: ['$dischargeDate', '$admissionDate'] }, 1000 * 60 * 60 * 24],
          },
        },
      },
      {
        $group: {
          _id: null,
          avgStayDays: { $avg: '$stayDays' },
          count: { $sum: 1 },
        },
      },
    ]),
    Admission.aggregate([
      {
        $match: {
          ...admWardFilter,
          admissionDate: { $gte: start, $lte: end },
        },
      },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$admissionDate' } },
          count: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    Admission.aggregate([
      {
        $match: {
          ...admWardFilter,
          status: 'DISCHARGED',
          dischargeDate: { $gte: start, $lte: end },
        },
      },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$dischargeDate' } },
          count: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    MaintenanceRecord.find({
      ...(wardType ? { ward: { $in: wardIds } } : {}),
      reportedAt: { $gte: start, $lte: end },
    })
      .populate('bed', 'bedNumber')
      .populate('ward', 'name wardType')
      .populate('reportedBy', 'name')
      .sort({ reportedAt: -1 })
      .limit(30)
      .lean(),
    HospitalSettings.findOne({ singletonKey: 'DEFAULT' }).lean(),
  ]);

  const wardMap = {};
  for (const row of bedsByWardStatus) {
    const wId = row._id.ward.toString();
    if (!wardMap[wId]) {
      wardMap[wId] = {
        total: 0,
        AVAILABLE: 0,
        OCCUPIED: 0,
        RESERVED: 0,
        CLEANING: 0,
        MAINTENANCE: 0,
      };
    }
    wardMap[wId][row._id.status] = row.count;
    wardMap[wId].total += row.count;
  }

  let totalCapacityBeds = 0;
  let totalOccupied = 0;
  let totalAvailable = 0;
  let totalCleaning = 0;
  let totalMaintenance = 0;
  let totalReserved = 0;

  const wardBreakdown = wards.map((w) => {
    const s = wardMap[w._id.toString()] || {
      total: 0,
      AVAILABLE: 0,
      OCCUPIED: 0,
      RESERVED: 0,
      CLEANING: 0,
      MAINTENANCE: 0,
    };
    totalCapacityBeds += s.total;
    totalOccupied += s.OCCUPIED;
    totalAvailable += s.AVAILABLE;
    totalCleaning += s.CLEANING;
    totalMaintenance += s.MAINTENANCE;
    totalReserved += s.RESERVED;

    return {
      wardId: w._id,
      wardCode: w.wardCode,
      wardName: w.name,
      wardType: w.wardType,
      floorNumber: w.floorNumber,
      totalBeds: s.total,
      availableBeds: s.AVAILABLE,
      occupiedBeds: s.OCCUPIED,
      reservedBeds: s.RESERVED,
      cleaningBeds: s.CLEANING,
      maintenanceBeds: s.MAINTENANCE,
      utilizationRate: s.total > 0 ? Number(((s.OCCUPIED / s.total) * 100).toFixed(1)) : 0,
    };
  });

  // Merge daily admission & discharge series
  const admMap = new Map(admissionDailyAgg.map((a) => [a._id, a.count]));
  const disMap = new Map(dischargeDailyAgg.map((d) => [d._id, d.count]));
  const allDates = Array.from(new Set([...admMap.keys(), ...disMap.keys()])).sort();
  const trends = allDates.map((dateStr) => ({
    date: dateStr,
    admissions: admMap.get(dateStr) || 0,
    discharges: disMap.get(dateStr) || 0,
  }));

  const currentOccupancyRate =
    totalCapacityBeds > 0 ? Number(((totalOccupied / totalCapacityBeds) * 100).toFixed(1)) : 0;

  const avgStayDays =
    avgStayAgg[0]?.avgStayDays !== undefined
      ? Number(avgStayAgg[0].avgStayDays.toFixed(1))
      : 0;

  return {
    hospitalName: settings?.hospitalName || 'HealthGuard General Hospital',
    generatedAt: new Date().toISOString(),
    filters: {
      range: range || '30d',
      startDate: start.toISOString(),
      endDate: end.toISOString(),
      wardType: wardType || 'ALL',
    },
    overview: {
      totalBedCapacity: totalCapacityBeds,
      currentOccupiedBeds: totalOccupied,
      currentAvailableBeds: totalAvailable,
      currentReservedBeds: totalReserved,
      currentCleaningBeds: totalCleaning,
      currentMaintenanceBeds: totalMaintenance,
      currentOccupancyRate,
      admissionsInRange,
      dischargesInRange,
      avgLengthOfStayDays: avgStayDays,
      maintenanceCount: maintenanceHistory.length,
    },
    wardBreakdown,
    trends,
    maintenanceHistory,
  };
};

// GET /api/reports/summary (ADMIN, RECEPTIONIST, DOCTOR)
const getReportSummary = asyncHandler(async (req, res) => {
  const data = await buildReportData(req.query);
  return sendSuccess(res, 200, 'Hospital occupancy report generated', data);
});

const escapeCsv = (val) => {
  const str = String(val ?? '');
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
};

// GET /api/reports/export/csv
const exportReportCsv = asyncHandler(async (req, res) => {
  const data = await buildReportData(req.query);

  const lines = [
    `Hospital,${escapeCsv(data.hospitalName)}`,
    `Generated At,${escapeCsv(data.generatedAt)}`,
    `Date Range,${escapeCsv(data.filters.startDate.slice(0, 10))} to ${escapeCsv(data.filters.endDate.slice(0, 10))}`,
    `Ward Type Filter,${escapeCsv(data.filters.wardType)}`,
    '',
    'OVERVIEW METRICS',
    `Total Bed Capacity,${data.overview.totalBedCapacity}`,
    `Current Occupancy Rate (%),${data.overview.currentOccupancyRate}`,
    `Occupied Beds,${data.overview.currentOccupiedBeds}`,
    `Available Beds,${data.overview.currentAvailableBeds}`,
    `Reserved Beds,${data.overview.currentReservedBeds}`,
    `Cleaning Beds,${data.overview.currentCleaningBeds}`,
    `Maintenance Beds,${data.overview.currentMaintenanceBeds}`,
    `Admissions In Range,${data.overview.admissionsInRange}`,
    `Discharges In Range,${data.overview.dischargesInRange}`,
    `Average Length of Stay (Days),${data.overview.avgLengthOfStayDays}`,
    '',
    'WARD-WISE BED UTILIZATION',
    'Ward Code,Ward Name,Ward Type,Floor,Total Beds,Available,Occupied,Reserved,Cleaning,Maintenance,Utilization (%)',
    ...data.wardBreakdown.map((w) =>
      [
        escapeCsv(w.wardCode),
        escapeCsv(w.wardName),
        escapeCsv(w.wardType),
        w.floorNumber,
        w.totalBeds,
        w.availableBeds,
        w.occupiedBeds,
        w.reservedBeds,
        w.cleaningBeds,
        w.maintenanceBeds,
        w.utilizationRate,
      ].join(',')
    ),
    '',
    'MAINTENANCE HISTORY',
    'Bed Number,Ward,Status,Reason,Reported At',
    ...data.maintenanceHistory.map((m) =>
      [
        escapeCsv(m.bed?.bedNumber || '-'),
        escapeCsv(m.ward?.name || '-'),
        escapeCsv(m.status),
        escapeCsv(m.reason),
        escapeCsv(new Date(m.reportedAt).toISOString()),
      ].join(',')
    ),
  ];

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="hbams-occupancy-report.csv"');
  return res.status(200).send(lines.join('\n'));
});

// GET /api/reports/export/pdf
const exportReportPdf = asyncHandler(async (req, res) => {
  const data = await buildReportData(req.query);

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', 'attachment; filename="hbams-occupancy-report.pdf"');

  const doc = new PDFDocument({ margin: 45, size: 'A4' });
  doc.pipe(res);

  // Header
  doc
    .fontSize(18)
    .fillColor('#0f294a')
    .text(data.hospitalName, { align: 'left' })
    .fontSize(12)
    .fillColor('#334155')
    .text('Hospital Bed Availability & Occupancy Analytics Report')
    .fontSize(9)
    .fillColor('#64748b')
    .text(
      `Generated: ${new Date(data.generatedAt).toLocaleString()}   |   Period: ${data.filters.startDate.slice(0, 10)} to ${data.filters.endDate.slice(0, 10)}   |   Ward Type: ${data.filters.wardType}`
    );

  doc.moveDown(1);
  doc.moveTo(45, doc.y).lineTo(550, doc.y).strokeColor('#cbd5e1').stroke();
  doc.moveDown(0.8);

  // Summary section
  doc.fontSize(13).fillColor('#0f294a').text('Executive Summary');
  doc.moveDown(0.4);
  const ov = data.overview;
  doc
    .fontSize(10)
    .fillColor('#1e293b')
    .text(`Total Bed Capacity: ${ov.totalBedCapacity}    |    Occupancy Rate: ${ov.currentOccupancyRate}%`)
    .text(
      `Occupied: ${ov.currentOccupiedBeds}    |    Available: ${ov.currentAvailableBeds}    |    Reserved: ${ov.currentReservedBeds}    |    Cleaning: ${ov.currentCleaningBeds}    |    Maintenance: ${ov.currentMaintenanceBeds}`
    )
    .text(
      `Admissions (Period): ${ov.admissionsInRange}    |    Discharges (Period): ${ov.dischargesInRange}    |    Avg Length of Stay: ${ov.avgLengthOfStayDays} days`
    );

  doc.moveDown(1.2);
  doc.fontSize(13).fillColor('#0f294a').text('Ward-Wise Bed Availability & Utilization');
  doc.moveDown(0.5);

  data.wardBreakdown.forEach((w) => {
    doc
      .fontSize(10)
      .fillColor('#0f172a')
      .text(`${w.wardName} (${w.wardCode}) — ${w.wardType} | Floor ${w.floorNumber}`, {
        continued: false,
      })
      .fontSize(9)
      .fillColor('#475569')
      .text(
        `   Total: ${w.totalBeds}   Available: ${w.availableBeds}   Occupied: ${w.occupiedBeds}   Reserved: ${w.reservedBeds}   Cleaning: ${w.cleaningBeds}   Maintenance: ${w.maintenanceBeds}   Utilization: ${w.utilizationRate}%`
      );
    doc.moveDown(0.35);
  });

  if (data.maintenanceHistory.length > 0) {
    doc.moveDown(0.8);
    doc.fontSize(13).fillColor('#0f294a').text('Recent Bed Maintenance Records');
    doc.moveDown(0.4);
    data.maintenanceHistory.slice(0, 12).forEach((m) => {
      doc
        .fontSize(9)
        .fillColor('#1e293b')
        .text(
          `• Bed ${m.bed?.bedNumber || '-'} (${m.ward?.name || '-'}) [${m.status}] — ${m.reason} (${new Date(m.reportedAt).toLocaleDateString()})`
        );
    });
  }

  doc.end();
});

export { getReportSummary, exportReportCsv, exportReportPdf };
