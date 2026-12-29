/**
 * Cordinia Patient Service (Frontend Local Storage Prototype)
 * Manages inpatient records and keeps bed occupancy in sync with hospitalStructureService.
 * Key: cordinia_patients  →  PatientRecord[]
 */

import {
  getHospitalStructure,
  saveHospitalStructure,
} from './hospitalStructureService';
import { getStaffData } from './clinicalStaffService';

const STORAGE_KEY = 'cordinia_patients';
const ROUNDS_STORAGE_KEY = 'cordinia_doctor_rounds';
const ROUND_PATIENTS_STORAGE_KEY = 'cordinia_round_patients';

/**
 * @typedef {Object} PatientRecord
 * @property {string} patientId       - "pat-<base36ts>-<rand4>"
 * @property {string} name            - Full name
 * @property {number} age             - 1–120
 * @property {string} gender          - 'Male' | 'Female' | 'Other'
 * @property {string} assignedDoctorId
 * @property {string} floorId
 * @property {string} wardId
 * @property {string} roomId
 * @property {string} bedId
 * @property {string} accessCode      - "ACC-XXXXXX" unique per patient
 * @property {'Active'|'Discharged'} status
 * @property {string} createdAt       - ISO 8601
 */

// ─── Storage helpers ─────────────────────────────────────────────────────────

function createFieldError(message, field) {
  const err = new Error(message);
  err.field = field;
  return err;
}

function readPatientsStorage() {
  let raw = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch (err) {
    return { exists: false, valid: false, data: [], raw: null, readError: err };
  }

  if (raw === null) {
    return { exists: false, valid: true, data: [], raw: null, readError: null };
  }

  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      console.warn('Patient data in localStorage has an invalid format.');
      return { exists: true, valid: false, data: [], raw, readError: null };
    }
    return { exists: true, valid: true, data: parsed, raw, readError: null };
  } catch (err) {
    console.warn('Failed to read patients from localStorage:', err);
    return { exists: true, valid: false, data: [], raw, readError: err };
  }
}

function readPatientsForWrite() {
  const stored = readPatientsStorage();
  if (stored.readError && !stored.exists) {
    throw createFieldError(
      'Unable to access browser storage. Please verify storage permissions and try again.',
      'form'
    );
  }
  if (stored.exists && !stored.valid) {
    const err = createFieldError(
      'Unable to save: existing patient data in browser storage appears corrupted and was preserved to prevent data loss.',
      'form'
    );
    err.code = 'STORAGE_CORRUPTED';
    throw err;
  }
  return stored;
}

function restoreRawKey(key, previousRaw) {
  if (previousRaw === undefined) return;
  try {
    if (previousRaw === null) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, previousRaw);
    }
  } catch (err) {
    console.warn(`Failed to roll back ${key} after write error:`, err);
  }
}

/** @returns {PatientRecord[]} */
export function getPatients() {
  const stored = readPatientsStorage();
  return stored.valid ? stored.data : [];
}

/**
 * Save patients to local storage. Refuses to overwrite corrupted existing data.
 * @param {PatientRecord[]} patients
 */
export function savePatients(patients) {
  readPatientsForWrite();

  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(patients));
  } catch (err) {
    console.warn('Failed to save patients to localStorage:', err);
    const saveErr = createFieldError(
      'Unable to save patient data to browser storage. Please ensure storage is enabled and not full.',
      'form'
    );
    saveErr.code = 'STORAGE_WRITE_FAILED';
    throw saveErr;
  }
}

// ─── ID / access-code generation ─────────────────────────────────────────────

function generatePatientId() {
  return `pat-${Date.now().toString(36)}-${Math.random().toString(36).substring(2, 6)}`;
}

/**
 * Generate a unique 6-char alphanumeric access code in "ACC-XXXXXX" format.
 * @param {PatientRecord[]} existing
 * @returns {string}
 */
function generateAccessCode(existing) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // omit O, I, 0, 1 for readability
  const used = new Set(existing.map((p) => p.accessCode));
  let code;
  do {
    code = 'ACC-' + Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  } while (used.has(code));
  return code;
}

/**
 * Validate that a bed exists, belongs to the selected room, is not assigned to
 * another active patient, and is Available when assigning a new bed.
 * @param {string} bedId
 * @param {object} options
 * @param {string} options.roomId
 * @param {PatientRecord[]} options.patients
 * @param {ReturnType<typeof getHospitalStructure>} options.structure
 * @param {string | null} [options.currentPatientId=null]
 * @param {string | null} [options.currentBedId=null]
 */
function validateBedForAssignment(
  bedId,
  { roomId, patients, structure, currentPatientId = null, currentBedId = null }
) {
  if (!bedId) {
    throw createFieldError('Please select an available bed.', 'bedId');
  }

  const bed = structure.beds.find((b) => b.bedId === bedId);
  if (!bed) {
    throw createFieldError(
      'The selected bed no longer exists. Please select another available bed.',
      'bedId'
    );
  }

  if (roomId && bed.roomId !== roomId) {
    throw createFieldError(
      'The selected bed does not belong to the chosen room. Please reselect the room and bed.',
      'bedId'
    );
  }

  const otherOccupant = patients.find(
    (p) => p.status === 'Active' && p.bedId === bedId && p.patientId !== currentPatientId
  );
  if (otherOccupant) {
    throw createFieldError(
      `This bed is already assigned to another active patient (${otherOccupant.name}). Please select an available bed.`,
      'bedId'
    );
  }

  const isRetainingCurrentBed = Boolean(currentBedId && bedId === currentBedId);
  if (!isRetainingCurrentBed && bed.status !== 'Available') {
    throw createFieldError(
      'The selected bed is no longer available. Please select an available bed.',
      'bedId'
    );
  }
}

/**
 * Prevent new or changed assignments to inactive doctors or inactive/maintenance locations,
 * and verify the floor → ward → room hierarchy.
 * @param {{ assignedDoctorId: string, floorId: string, wardId: string, roomId: string }} data
 * @param {ReturnType<typeof getHospitalStructure>} structure
 * @param {PatientRecord | null} [existing=null]
 */
function validateActiveAssignments(data, structure, existing = null) {
  if (!existing || data.assignedDoctorId !== existing.assignedDoctorId) {
    const doctor = getStaffData().doctors.find((d) => d.doctorId === data.assignedDoctorId);
    if (!doctor || doctor.status !== 'Active') {
      throw createFieldError(
        'The selected doctor is inactive or unavailable. Please choose an active doctor.',
        'assignedDoctorId'
      );
    }
  }

  const floor = structure.floors.find((f) => f.floorId === data.floorId);
  if (!existing || data.floorId !== existing.floorId) {
    if (!floor || floor.status !== 'Active') {
      throw createFieldError(
        'The selected floor is inactive or unavailable. Please choose an active floor.',
        'floorId'
      );
    }
  }

  const ward = structure.wards.find((w) => w.wardId === data.wardId);
  if (!existing || data.wardId !== existing.wardId) {
    if (!ward || ward.status === 'Inactive') {
      throw createFieldError(
        'The selected ward is inactive or unavailable. Please choose an active ward.',
        'wardId'
      );
    }
  }
  if (ward && ward.floorId !== data.floorId) {
    throw createFieldError(
      'The selected ward does not belong to the chosen floor. Please reselect the floor and ward.',
      'wardId'
    );
  }

  const room = structure.rooms.find((r) => r.roomId === data.roomId);
  if (!existing || data.roomId !== existing.roomId) {
    if (!room || room.status === 'Maintenance') {
      throw createFieldError(
        'The selected room is under maintenance or unavailable. Please choose another room.',
        'roomId'
      );
    }
  }
  if (room && room.wardId !== data.wardId) {
    throw createFieldError(
      'The selected room does not belong to the chosen ward. Please reselect the ward and room.',
      'roomId'
    );
  }
}

/**
 * Find any active-round queue entry (CURRENT or WAITING) for a patient.
 * @param {string} patientId
 * @returns {{ entryStatus: 'CURRENT' | 'WAITING' } | null}
 */
function getActiveRoundEntry(patientId) {
  const activeRoundIds = getActiveRoundIds();
  if (activeRoundIds.size === 0) return null;

  const activeEntry = getStoredRoundPatients().find(
    (entry) =>
      activeRoundIds.has(entry.roundId) &&
      entry.patientId === patientId &&
      (entry.status === 'CURRENT' || entry.status === 'WAITING')
  );

  return activeEntry ? { entryStatus: activeEntry.status } : null;
}

// ─── CRUD ─────────────────────────────────────────────────────────────────────

/**
 * Register a new patient and occupy their bed.
 * Saves patient first and rolls back on bed-storage write failure.
 * @param {{ name, age, gender, assignedDoctorId, floorId, wardId, roomId, bedId }} data
 * @returns {PatientRecord}
 */
export function addPatient(data) {
  const { data: patients, raw: previousPatientsRaw } = readPatientsForWrite();
  const structure = getHospitalStructure();
  validateActiveAssignments(data, structure);
  validateBedForAssignment(data.bedId, {
    roomId: data.roomId,
    patients,
    structure,
  });

  const newPatient = {
    patientId: generatePatientId(),
    name: data.name.trim(),
    age: Number(data.age),
    gender: data.gender,
    assignedDoctorId: data.assignedDoctorId,
    floorId: data.floorId,
    wardId: data.wardId,
    roomId: data.roomId,
    bedId: data.bedId,
    accessCode: generateAccessCode(patients),
    status: 'Active',
    createdAt: new Date().toISOString(),
  };

  const nextPatients = [...patients, newPatient];
  const nextBeds = structure.beds.map((b) =>
    b.bedId === newPatient.bedId ? { ...b, status: 'Occupied' } : b
  );
  const nextStructure = { ...structure, beds: nextBeds };

  // Save patients first, then occupy the bed; roll back patients if structure write fails
  savePatients(nextPatients);
  try {
    saveHospitalStructure(nextStructure);
  } catch (err) {
    restoreRawKey(STORAGE_KEY, previousPatientsRaw);
    throw err;
  }

  return newPatient;
}

/**
 * Update an existing active patient.
 * Blocks edits on discharged patients and blocks doctor reassignment while the
 * patient is CURRENT or WAITING in an active round.
 * Preserves existing status, patientId, accessCode, and createdAt.
 * If bedId changes, saves patients first and rolls back on bed-storage write failure.
 * @param {string} patientId
 * @param {{ name, age, gender, assignedDoctorId, floorId, wardId, roomId, bedId }} data
 * @returns {PatientRecord | null}
 */
export function updatePatient(patientId, data) {
  const { data: patients, raw: previousPatientsRaw } = readPatientsForWrite();
  const idx = patients.findIndex((p) => p.patientId === patientId);
  if (idx === -1) return null;

  const existing = patients[idx];
  if (existing.status === 'Discharged') {
    throw createFieldError('Cannot edit a discharged patient record.', 'form');
  }

  if (data.assignedDoctorId !== existing.assignedDoctorId) {
    const activeEntry = getActiveRoundEntry(existing.patientId);
    if (activeEntry) {
      const stateLabel =
        activeEntry.entryStatus === 'CURRENT'
          ? 'currently being visited in an active doctor round'
          : 'waiting in an active doctor round queue';
      throw createFieldError(
        `Cannot reassign doctor for ${existing.name}: patient is ${stateLabel}. Advance or complete the active round first.`,
        'assignedDoctorId'
      );
    }
  }

  const structure = getHospitalStructure();
  validateActiveAssignments(data, structure, existing);
  validateBedForAssignment(data.bedId, {
    roomId: data.roomId,
    patients,
    structure,
    currentPatientId: existing.patientId,
    currentBedId: existing.bedId,
  });

  const updatedPatient = {
    ...existing,
    name: data.name.trim(),
    age: Number(data.age),
    gender: data.gender,
    assignedDoctorId: data.assignedDoctorId,
    floorId: data.floorId,
    wardId: data.wardId,
    roomId: data.roomId,
    bedId: data.bedId,
    // Explicitly preserve immutable identity/lifecycle fields
    patientId: existing.patientId,
    accessCode: existing.accessCode,
    status: existing.status,
    createdAt: existing.createdAt,
  };

  const nextPatients = patients.map((p, i) => (i === idx ? updatedPatient : p));
  const bedChanged = data.bedId !== existing.bedId;

  savePatients(nextPatients);

  if (bedChanged) {
    const nextBeds = structure.beds.map((b) => {
      if (b.bedId === existing.bedId) return { ...b, status: 'Available' };
      if (b.bedId === data.bedId) return { ...b, status: 'Occupied' };
      return b;
    });
    const nextStructure = { ...structure, beds: nextBeds };

    try {
      saveHospitalStructure(nextStructure);
    } catch (err) {
      restoreRawKey(STORAGE_KEY, previousPatientsRaw);
      throw err;
    }
  }

  return updatedPatient;
}

/**
 * Read active doctor round IDs directly from localStorage to avoid circular imports.
 * @returns {Set<string>}
 */
function getActiveRoundIds() {
  try {
    const raw = localStorage.getItem(ROUNDS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((r) => r.status === 'ACTIVE').map((r) => r.roundId));
  } catch (err) {
    console.warn('Failed to read active rounds while checking discharge safety:', err);
    return new Set();
  }
}

/**
 * Read round queue entries directly from localStorage to avoid circular imports.
 * @returns {Array<{ roundId?: string, patientId?: string, status?: string }>}
 */
function getStoredRoundPatients() {
  try {
    const raw = localStorage.getItem(ROUND_PATIENTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.warn('Failed to read round queue while checking discharge safety:', err);
    return [];
  }
}

/**
 * Check whether discharging a patient is blocked because they are CURRENT or
 * WAITING in an ACTIVE doctor round.
 * @param {string} patientId
 * @param {PatientRecord[]} [existingPatients]
 * @returns {{ blocked: boolean, entryStatus: 'CURRENT' | 'WAITING' | null, reason: string | null }}
 */
export function getPatientDischargeBlocker(patientId, existingPatients = null) {
  const activeEntry = getActiveRoundEntry(patientId);
  if (!activeEntry) {
    return { blocked: false, entryStatus: null, reason: null };
  }

  const patients = existingPatients || getPatients();
  const patient = patients.find((p) => p.patientId === patientId);
  const patientLabel = patient ? patient.name : 'this patient';

  const reason =
    activeEntry.entryStatus === 'CURRENT'
      ? `Cannot discharge ${patientLabel}: patient is currently being visited in an active doctor round. Advance or complete the active round first.`
      : `Cannot discharge ${patientLabel}: patient is waiting in an active doctor round queue. Complete the round or advance past them before discharging.`;

  return {
    blocked: true,
    entryStatus: activeEntry.entryStatus,
    reason,
  };
}

/**
 * Discharge a patient (soft delete). Frees their bed.
 * Blocked if the patient is CURRENT or WAITING in an ACTIVE doctor round.
 * Saves patient status first and rolls back if freeing the bed fails.
 * @param {string} patientId
 * @returns {{ discharged: boolean, patient?: PatientRecord, reason?: string }}
 */
export function dischargePatient(patientId) {
  let previousPatientsRaw;
  try {
    const { data: patients, raw } = readPatientsForWrite();
    previousPatientsRaw = raw;

    const idx = patients.findIndex((p) => p.patientId === patientId);
    if (idx === -1) {
      return { discharged: false, reason: 'Patient record could not be found.' };
    }

    const blocker = getPatientDischargeBlocker(patientId, patients);
    if (blocker.blocked) {
      return { discharged: false, reason: blocker.reason };
    }

    const targetPatient = patients[idx];
    const updatedPatient = {
      ...targetPatient,
      status: 'Discharged',
    };
    const nextPatients = patients.map((p, i) => (i === idx ? updatedPatient : p));
    const structure = getHospitalStructure();
    const nextBeds = structure.beds.map((b) =>
      b.bedId === targetPatient.bedId ? { ...b, status: 'Available' } : b
    );
    const nextStructure = { ...structure, beds: nextBeds };

    savePatients(nextPatients);
    try {
      saveHospitalStructure(nextStructure);
    } catch (err) {
      restoreRawKey(STORAGE_KEY, previousPatientsRaw);
      return { discharged: false, reason: err?.message || 'Unable to free the patient bed.' };
    }

    return { discharged: true, patient: updatedPatient };
  } catch (err) {
    return { discharged: false, reason: err?.message || 'Unable to discharge patient.' };
  }
}

// ─── Summary ──────────────────────────────────────────────────────────────────

/**
 * @returns {{ total: number, active: number, discharged: number, occupiedBeds: number, availableBeds: number }}
 */
export function getPatientSummary() {
  const patients = getPatients();
  const structure = getHospitalStructure();

  const total = patients.length;
  const active = patients.filter((p) => p.status === 'Active').length;
  const discharged = patients.filter((p) => p.status === 'Discharged').length;
  const occupiedBeds = structure.beds.filter((b) => b.status === 'Occupied').length;
  const availableBeds = structure.beds.filter((b) => b.status === 'Available').length;

  return { total, active, discharged, occupiedBeds, availableBeds };
}
