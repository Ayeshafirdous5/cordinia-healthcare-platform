/**
 * Cordinia Clinical Staff Service (Frontend Local Storage Prototype)
 * Handles medical personnel records (Doctors & Nurses) for hospital round coordination.
 * Decoupled storage model designed to map naturally to future Firestore collections.
 */

const STORAGE_KEY = 'cordinia_clinical_staff';
const PATIENTS_STORAGE_KEY = 'cordinia_patients';
const ROUNDS_STORAGE_KEY = 'cordinia_doctor_rounds';

/**
 * @typedef {Object} DoctorRecord
 * @property {string} doctorId - System unique identifier
 * @property {string} name - Doctor full name with title
 * @property {string} employeeId - Unique hospital employee/staff code
 * @property {string} department - Clinical department (e.g. Cardiology)
 * @property {string} specialization - Clinical role (e.g. Attending Cardiologist)
 * @property {string} phone - Contact phone number
 * @property {string} email - Contact email address
 * @property {'Active' | 'Inactive'} status - Active status
 */

/**
 * @typedef {Object} NurseRecord
 * @property {string} nurseId - System unique identifier
 * @property {string} name - Nurse full name
 * @property {string} employeeId - Unique hospital employee/staff code
 * @property {string} departmentOrWard - Primary assigned ward or department
 * @property {string} phone - Contact phone number
 * @property {string} email - Contact email address
 * @property {'Active' | 'Inactive'} status - Active status
 */

/**
 * @typedef {Object} ClinicalStaffData
 * @property {DoctorRecord[]} doctors
 * @property {NurseRecord[]} nurses
 */

const EMPTY_STAFF_DATA = {
  doctors: [],
  nurses: [],
};

/**
 * Read all clinical staff data from local storage.
 * @returns {ClinicalStaffData}
 */
export function getStaffData() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...EMPTY_STAFF_DATA };
    const parsed = JSON.parse(raw);
    return {
      doctors: Array.isArray(parsed.doctors) ? parsed.doctors : [],
      nurses: Array.isArray(parsed.nurses) ? parsed.nurses : [],
    };
  } catch (err) {
    console.warn('Failed to read clinical staff from localStorage:', err);
    return { ...EMPTY_STAFF_DATA };
  }
}

/**
 * Save staff data to local storage.
 * @param {ClinicalStaffData} data
 */
export function saveStaffData(data) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch (err) {
    console.warn('Failed to save clinical staff to localStorage:', err);
  }
}

/**
 * Helper to generate unique local prototype IDs
 * @param {string} prefix
 * @returns {string}
 */
function generateId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).substring(2, 6)}`;
}

/**
 * Read active patients directly from localStorage to avoid circular imports.
 * @returns {Array<{ patientId?: string, assignedDoctorId?: string, status?: string }>}
 */
function getActivePatients() {
  try {
    const raw = localStorage.getItem(PATIENTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((p) => p.status === 'Active') : [];
  } catch (err) {
    console.warn('Failed to read patients while checking doctor safety:', err);
    return [];
  }
}

/**
 * Read active rounds directly from localStorage to avoid circular imports.
 * @returns {Array<{ roundId?: string, doctorId?: string, status?: string }>}
 */
function getActiveRounds() {
  try {
    const raw = localStorage.getItem(ROUNDS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((r) => r.status === 'ACTIVE') : [];
  } catch (err) {
    console.warn('Failed to read rounds while checking doctor safety:', err);
    return [];
  }
}

/**
 * Check whether deleting or deactivating a doctor is blocked by active
 * patient assignments or an active round.
 * @param {string} doctorId
 * @param {'delete' | 'deactivate'} [action='delete']
 * @param {ClinicalStaffData} [existingStaff]
 * @returns {{ blocked: boolean, activePatientCount: number, hasActiveRound: boolean, reason: string | null }}
 */
export function getDoctorActionBlocker(doctorId, action = 'delete', existingStaff = null) {
  const staff = existingStaff || getStaffData();
  const doctor = staff.doctors.find((d) => d.doctorId === doctorId);
  const doctorLabel = doctor ? doctor.name : 'this doctor';

  const activePatientCount = getActivePatients().filter(
    (p) => p.assignedDoctorId === doctorId
  ).length;
  const hasActiveRound = getActiveRounds().some((r) => r.doctorId === doctorId);

  if (activePatientCount === 0 && !hasActiveRound) {
    return {
      blocked: false,
      activePatientCount: 0,
      hasActiveRound: false,
      reason: null,
    };
  }

  const details = [];
  if (activePatientCount > 0) {
    details.push(`${activePatientCount} active assigned patient${activePatientCount === 1 ? '' : 's'}`);
  }
  if (hasActiveRound) {
    details.push('an active round in progress');
  }

  const verb = action === 'deactivate' ? 'deactivate' : 'delete';
  const nextSteps = [];
  if (activePatientCount > 0) nextSteps.push('reassign or discharge patients');
  if (hasActiveRound) nextSteps.push('complete the active round');

  return {
    blocked: true,
    activePatientCount,
    hasActiveRound,
    reason: `Cannot ${verb} ${doctorLabel}: doctor has ${details.join(' and ')}. Please ${nextSteps.join(' and ')} first.`,
  };
}

// ==========================================
// DOCTOR OPERATIONS
// ==========================================

/**
 * Add a new doctor.
 * @param {Omit<DoctorRecord, 'doctorId'>} doctorData
 * @returns {DoctorRecord}
 */
export function addDoctor(doctorData) {
  const staff = getStaffData();
  const newDoctor = {
    doctorId: generateId('doc'),
    name: doctorData.name.trim(),
    employeeId: doctorData.employeeId.trim(),
    department: doctorData.department.trim(),
    specialization: doctorData.specialization.trim(),
    phone: doctorData.phone?.trim() || '',
    email: doctorData.email?.trim() || '',
    status: doctorData.status || 'Active',
  };

  staff.doctors.push(newDoctor);
  saveStaffData(staff);
  return newDoctor;
}

/**
 * Update an existing doctor record.
 * Blocks deactivation if the doctor has active patients or an active round.
 * @param {string} doctorId
 * @param {Omit<DoctorRecord, 'doctorId'>} doctorData
 * @returns {DoctorRecord | null}
 */
export function updateDoctor(doctorId, doctorData) {
  const staff = getStaffData();
  const index = staff.doctors.findIndex((d) => d.doctorId === doctorId);
  if (index === -1) return null;

  const existing = staff.doctors[index];
  const nextStatus = doctorData.status || existing.status;

  if (existing.status === 'Active' && nextStatus === 'Inactive') {
    const blocker = getDoctorActionBlocker(doctorId, 'deactivate', staff);
    if (blocker.blocked) {
      throw new Error(blocker.reason);
    }
  }

  staff.doctors[index] = {
    ...existing,
    name: doctorData.name.trim(),
    employeeId: doctorData.employeeId.trim(),
    department: doctorData.department.trim(),
    specialization: doctorData.specialization.trim(),
    phone: doctorData.phone?.trim() || '',
    email: doctorData.email?.trim() || '',
    status: nextStatus,
  };

  saveStaffData(staff);
  return staff.doctors[index];
}

/**
 * Delete a doctor.
 * Blocked if the doctor has active assigned patients or an active round.
 * @param {string} doctorId
 * @returns {{ deleted: boolean, reason?: string }}
 */
export function deleteDoctor(doctorId) {
  const staff = getStaffData();
  const blocker = getDoctorActionBlocker(doctorId, 'delete', staff);
  if (blocker.blocked) {
    return { deleted: false, reason: blocker.reason };
  }

  staff.doctors = staff.doctors.filter((d) => d.doctorId !== doctorId);
  saveStaffData(staff);
  return { deleted: true };
}

// ==========================================
// NURSE OPERATIONS
// ==========================================

/**
 * Add a new nurse.
 * @param {Omit<NurseRecord, 'nurseId'>} nurseData
 * @returns {NurseRecord}
 */
export function addNurse(nurseData) {
  const staff = getStaffData();
  const newNurse = {
    nurseId: generateId('nur'),
    name: nurseData.name.trim(),
    employeeId: nurseData.employeeId.trim(),
    departmentOrWard: nurseData.departmentOrWard.trim(),
    phone: nurseData.phone?.trim() || '',
    email: nurseData.email?.trim() || '',
    status: nurseData.status || 'Active',
  };

  staff.nurses.push(newNurse);
  saveStaffData(staff);
  return newNurse;
}

/**
 * Update an existing nurse record.
 * @param {string} nurseId
 * @param {Omit<NurseRecord, 'nurseId'>} nurseData
 * @returns {NurseRecord | null}
 */
export function updateNurse(nurseId, nurseData) {
  const staff = getStaffData();
  const index = staff.nurses.findIndex((n) => n.nurseId === nurseId);
  if (index === -1) return null;

  staff.nurses[index] = {
    ...staff.nurses[index],
    name: nurseData.name.trim(),
    employeeId: nurseData.employeeId.trim(),
    departmentOrWard: nurseData.departmentOrWard.trim(),
    phone: nurseData.phone?.trim() || '',
    email: nurseData.email?.trim() || '',
    status: nurseData.status || staff.nurses[index].status,
  };

  saveStaffData(staff);
  return staff.nurses[index];
}

/**
 * Delete a nurse.
 * @param {string} nurseId
 */
export function deleteNurse(nurseId) {
  const staff = getStaffData();
  staff.nurses = staff.nurses.filter((n) => n.nurseId !== nurseId);
  saveStaffData(staff);
}

// ==========================================
// SUMMARY METRICS
// ==========================================

/**
 * Retrieve counts of doctors and nurses.
 * @returns {{ totalDoctors: number, activeDoctors: number, totalNurses: number, activeNurses: number }}
 */
export function getStaffSummary() {
  const staff = getStaffData();
  const totalDoctors = staff.doctors.length;
  const activeDoctors = staff.doctors.filter((d) => d.status === 'Active').length;
  const totalNurses = staff.nurses.length;
  const activeNurses = staff.nurses.filter((n) => n.status === 'Active').length;

  return {
    totalDoctors,
    activeDoctors,
    totalNurses,
    activeNurses,
  };
}
