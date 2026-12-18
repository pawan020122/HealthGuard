import Patient from '../models/Patient.js';
import Admission from '../models/Admission.js';
import BedTransfer from '../models/BedTransfer.js';
import User from '../models/User.js';
import { ApiError, sendSuccess, asyncHandler } from '../utils/response.js';
import { generatePatientId, generateMedicalRecordNumber } from '../utils/generatePatientId.js';
import { logActivity } from '../utils/auditAndNotify.js';

const buildAuthorizedPatientFilter = async (user) => {
  if (user.role === 'ADMIN' || user.role === 'RECEPTIONIST') {
    return {};
  }

  if (user.role === 'DOCTOR') {
    const admittedPatientIds = await Admission.distinct('patient', {
      assignedDoctor: user._id,
    });
    return {
      $or: [{ assignedDoctor: user._id }, { _id: { $in: admittedPatientIds } }],
    };
  }

  if (user.role === 'NURSE') {
    if (!user.assignedWard) {
      const activeIds = await Admission.distinct('patient', { status: 'ADMITTED' });
      return { _id: { $in: activeIds } };
    }
    const wardId = user.assignedWard._id || user.assignedWard;
    const wardPatientIds = await Admission.distinct('patient', {
      ward: wardId,
      status: 'ADMITTED',
    });
    return { _id: { $in: wardPatientIds } };
  }

  return { _id: null };
};

const ensurePatientAccess = async (user, patient) => {
  if (user.role === 'ADMIN' || user.role === 'RECEPTIONIST') return true;

  if (user.role === 'DOCTOR') {
    if (patient.assignedDoctor && patient.assignedDoctor.toString() === user._id.toString()) {
      return true;
    }
    const doctorAdmission = await Admission.exists({
      patient: patient._id,
      assignedDoctor: user._id,
    });
    if (doctorAdmission) return true;
    throw new ApiError(403, 'Access denied. You can only view patients assigned to you.');
  }

  if (user.role === 'NURSE') {
    if (!user.assignedWard) {
      const anyActive = await Admission.exists({ patient: patient._id, status: 'ADMITTED' });
      if (anyActive) return true;
    } else {
      const wardId = user.assignedWard._id || user.assignedWard;
      const wardActive = await Admission.exists({
        patient: patient._id,
        ward: wardId,
        status: 'ADMITTED',
      });
      if (wardActive) return true;
    }
    throw new ApiError(
      403,
      'Access denied. Nurses can only view patients currently admitted to their assigned ward.'
    );
  }

  throw new ApiError(403, 'Access denied.');
};

// GET /api/patients
const getPatients = asyncHandler(async (req, res) => {
  const { search, gender, bloodGroup, assignedDoctor, page = 1, limit = 15 } = req.query;

  const authFilter = await buildAuthorizedPatientFilter(req.user);
  const conditions = [authFilter];

  if (gender) conditions.push({ gender });
  if (bloodGroup) conditions.push({ bloodGroup });
  if (assignedDoctor) conditions.push({ assignedDoctor });
  if (search) {
    const regex = new RegExp(String(search).trim(), 'i');
    conditions.push({
      $or: [
        { patientId: regex },
        { fullName: regex },
        { phone: regex },
        { medicalRecordNumber: regex },
      ],
    });
  }

  const filter = conditions.length > 1 ? { $and: conditions } : authFilter;
  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 15));
  const skip = (pageNum - 1) * limitNum;

  const [patients, total] = await Promise.all([
    Patient.find(filter)
      .populate('assignedDoctor', 'name specialization department')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum),
    Patient.countDocuments(filter),
  ]);

  // Attach active admission status summary for quick badge rendering
  const patientIds = patients.map((p) => p._id);
  const activeAdmissions = await Admission.find({
    patient: { $in: patientIds },
    status: 'ADMITTED',
  })
    .populate('ward', 'name wardCode')
    .populate('bed', 'bedNumber')
    .lean();

  const admissionMap = new Map(activeAdmissions.map((a) => [a.patient.toString(), a]));

  const enriched = patients.map((p) => {
    const obj = p.toJSON();
    obj.activeAdmission = admissionMap.get(p._id.toString()) || null;
    return obj;
  });

  return sendSuccess(res, 200, 'Patients retrieved successfully', enriched, {
    total,
    page: pageNum,
    limit: limitNum,
    totalPages: Math.ceil(total / limitNum),
  });
});

// GET /api/patients/:id
const getPatientById = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const patient = await Patient.findById(id)
    .populate('assignedDoctor', 'name email specialization department phone')
    .populate('createdBy', 'name role');

  if (!patient) {
    throw new ApiError(404, 'Patient record not found.');
  }

  await ensurePatientAccess(req.user, patient);

  const [admissions, transfers] = await Promise.all([
    Admission.find({ patient: id })
      .populate('ward', 'name wardCode wardType floorNumber')
      .populate('bed', 'bedNumber bedType status')
      .populate('assignedDoctor', 'name specialization')
      .populate('admittedBy', 'name role')
      .populate('dischargedBy', 'name role')
      .sort({ admissionDate: -1 }),
    BedTransfer.find({ patient: id })
      .populate('fromWard', 'name wardCode')
      .populate('fromBed', 'bedNumber')
      .populate('toWard', 'name wardCode')
      .populate('toBed', 'bedNumber')
      .populate('transferredBy', 'name role')
      .sort({ transferDate: -1 }),
  ]);

  return sendSuccess(res, 200, 'Patient profile retrieved', {
    patient,
    admissions,
    transfers,
  });
});

// POST /api/patients (ADMIN, RECEPTIONIST)
const createPatient = asyncHandler(async (req, res) => {
  const {
    fullName,
    dateOfBirth,
    gender,
    phone,
    email,
    address,
    emergencyContact,
    bloodGroup,
    allergies,
    notes,
    assignedDoctor,
  } = req.body;

  if (assignedDoctor) {
    const doctor = await User.findOne({ _id: assignedDoctor, role: 'DOCTOR', isActive: true });
    if (!doctor) {
      throw new ApiError(404, 'Assigned doctor not found or inactive.');
    }
  }

  const [patientId, medicalRecordNumber] = await Promise.all([
    generatePatientId(),
    generateMedicalRecordNumber(),
  ]);

  const patient = await Patient.create({
    patientId,
    medicalRecordNumber,
    fullName,
    dateOfBirth,
    gender,
    phone,
    email: email || '',
    address,
    emergencyContact,
    bloodGroup: bloodGroup || '',
    allergies: allergies || '',
    notes: notes || '',
    assignedDoctor: assignedDoctor || null,
    createdBy: req.user._id,
  });

  const populated = await Patient.findById(patient._id).populate(
    'assignedDoctor',
    'name specialization department'
  );

  await logActivity({
    user: req.user,
    action: 'REGISTER_PATIENT',
    entityType: 'Patient',
    entityId: patient.patientId,
    description: `Registered patient ${patient.fullName} (${patient.patientId})`,
    ipAddress: req.ip,
  });

  return sendSuccess(res, 201, 'Patient registered successfully', populated);
});

// PUT /api/patients/:id (ADMIN, RECEPTIONIST)
const updatePatient = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const patient = await Patient.findById(id);

  if (!patient) {
    throw new ApiError(404, 'Patient record not found.');
  }

  const allowedFields = [
    'fullName',
    'dateOfBirth',
    'gender',
    'phone',
    'email',
    'address',
    'emergencyContact',
    'bloodGroup',
    'allergies',
    'notes',
  ];

  for (const field of allowedFields) {
    if (req.body[field] !== undefined) {
      patient[field] = req.body[field];
    }
  }

  if (req.body.assignedDoctor !== undefined) {
    if (req.body.assignedDoctor) {
      const doctor = await User.findOne({
        _id: req.body.assignedDoctor,
        role: 'DOCTOR',
        isActive: true,
      });
      if (!doctor) {
        throw new ApiError(404, 'Assigned doctor not found or inactive.');
      }
      patient.assignedDoctor = req.body.assignedDoctor;
    } else {
      patient.assignedDoctor = null;
    }
  }

  await patient.save();

  const updated = await Patient.findById(patient._id).populate(
    'assignedDoctor',
    'name specialization department'
  );

  await logActivity({
    user: req.user,
    action: 'UPDATE_PATIENT',
    entityType: 'Patient',
    entityId: patient.patientId,
    description: `Updated patient record ${patient.fullName} (${patient.patientId})`,
    ipAddress: req.ip,
  });

  return sendSuccess(res, 200, 'Patient record updated successfully', updated);
});

// POST /api/patients/:id/documents (ADMIN, RECEPTIONIST)
const uploadPatientDocument = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const patient = await Patient.findById(id);
  if (!patient) {
    throw new ApiError(404, 'Patient not found.');
  }
  if (!req.file) {
    throw new ApiError(400, 'No document file uploaded.');
  }

  patient.documents.push({
    filename: req.file.filename,
    originalName: req.file.originalname,
    mimeType: req.file.mimetype,
    size: req.file.size,
    url: `/api/uploads/${req.file.filename}`,
    uploadedBy: req.user._id,
  });

  await patient.save();

  await logActivity({
    user: req.user,
    action: 'UPLOAD_DOCUMENT',
    entityType: 'Patient',
    entityId: patient.patientId,
    description: `Uploaded document '${req.file.originalname}' for ${patient.patientId}`,
    ipAddress: req.ip,
  });

  return sendSuccess(res, 201, 'Document uploaded successfully', patient.documents);
});

export { getPatients, getPatientById, createPatient, updatePatient, uploadPatientDocument };
