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

/** @returns {PatientRecord[]} */
export function getPatients() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.warn('Failed to read patients from localStorage:', err);
    return [];
  }
}

/** @param {PatientRecord[]} patients */
export function savePatients(patients) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(patients));
  } catch (err) {
    console.warn('Failed to save patients to localStorage:', err);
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

// ─── Bed occupancy helpers ────────────────────────────────────────────────────

/**
 * Mark a bed as Occupied in hospitalStructureService storage.
 * @param {string} bedId
 */
function occupyBed(bedId) {
  if (!bedId) return;
  const structure = getHospitalStructure();
  const idx = structure.beds.findIndex((b) => b.bedId === bedId);
  if (idx !== -1) {
    structure.beds[idx] = { ...structure.beds[idx], status: 'Occupied' };
    saveHospitalStructure(structure);
  }
}

/**
 * Mark a bed as Available in hospitalStructureService storage.
 * @param {string} bedId
 */
function freeBed(bedId) {
  if (!bedId) return;
  const structure = getHospitalStructure();
  const idx = structure.beds.findIndex((b) => b.bedId === bedId);
  if (idx !== -1) {
    structure.beds[idx] = { ...structure.beds[idx], status: 'Available' };
    saveHospitalStructure(structure);
  }
}

/**
 * Validate that a bed exists, is not assigned to another active patient,
 * and is Available when assigning a new bed.
 * @param {string} bedId
 * @param {object} options
 * @param {PatientRecord[]} options.patients
 * @param {string | null} [options.currentPatientId=null]
 * @param {string | null} [options.currentBedId=null]
 */
function validateBedForAssignment(bedId, { patients, currentPatientId = null, currentBedId = null }) {
  if (!bedId) {
    throw new Error('Please select an available bed.');
  }

  const structure = getHospitalStructure();
  const bed = structure.beds.find((b) => b.bedId === bedId);
  if (!bed) {
    throw new Error('The selected bed no longer exists. Please select another available bed.');
  }

  const otherOccupant = patients.find(
    (p) => p.status === 'Active' && p.bedId === bedId && p.patientId !== currentPatientId
  );
  if (otherOccupant) {
    throw new Error(
      `This bed is already assigned to another active patient (${otherOccupant.name}). Please select an available bed.`
    );
  }

  const isRetainingCurrentBed = Boolean(currentBedId && bedId === currentBedId);
  if (!isRetainingCurrentBed && bed.status !== 'Available') {
    throw new Error('The selected bed is no longer available. Please select an available bed.');
  }
}

/**
 * Prevent new or changed assignments to inactive doctors or inactive/maintenance locations.
 * @param {{ assignedDoctorId: string, floorId: string, wardId: string, roomId: string }} data
 * @param {PatientRecord | null} [existing=null]
 */
function validateActiveAssignments(data, existing = null) {
  if (!existing || data.assignedDoctorId !== existing.assignedDoctorId) {
    const doctor = getStaffData().doctors.find((d) => d.doctorId === data.assignedDoctorId);
    if (!doctor || doctor.status !== 'Active') {
      throw new Error('The selected doctor is inactive or unavailable. Please choose an active doctor.');
    }
  }

  const structure = getHospitalStructure();
  if (!existing || data.floorId !== existing.floorId) {
    const floor = structure.floors.find((f) => f.floorId === data.floorId);
    if (!floor || floor.status !== 'Active') {
      throw new Error('The selected floor is inactive or unavailable. Please choose an active floor.');
    }
  }

  if (!existing || data.wardId !== existing.wardId) {
    const ward = structure.wards.find((w) => w.wardId === data.wardId);
    if (!ward || ward.status === 'Inactive') {
      throw new Error('The selected ward is inactive or unavailable. Please choose an active ward.');
    }
  }

  if (!existing || data.roomId !== existing.roomId) {
    const room = structure.rooms.find((r) => r.roomId === data.roomId);
    if (!room || room.status === 'Maintenance') {
      throw new Error('The selected room is under maintenance or unavailable. Please choose another room.');
    }
  }
}

// ─── CRUD ─────────────────────────────────────────────────────────────────────

/**
 * Register a new patient and occupy their bed.
 * @param {{ name, age, gender, assignedDoctorId, floorId, wardId, roomId, bedId }} data
 * @returns {PatientRecord}
 */
export function addPatient(data) {
  const patients = getPatients();
  validateActiveAssignments(data);
  validateBedForAssignment(data.bedId, { patients });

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

  occupyBed(newPatient.bedId);
  patients.push(newPatient);
  savePatients(patients);
  return newPatient;
}

/**
 * Update an existing active patient.
 * If bedId changes, validate the new bed first, then free the old bed and occupy the new one.
 * Doctor assignment can change independently of bed assignment.
 * @param {string} patientId
 * @param {{ name, age, gender, assignedDoctorId, floorId, wardId, roomId, bedId }} data
 * @returns {PatientRecord | null}
 */
export function updatePatient(patientId, data) {
  const patients = getPatients();
  const idx = patients.findIndex((p) => p.patientId === patientId);
  if (idx === -1) return null;

  const existing = patients[idx];
  validateActiveAssignments(data, existing);
  validateBedForAssignment(data.bedId, {
    patients,
    currentPatientId: existing.patientId,
    currentBedId: existing.bedId,
  });

  // Handle bed swap after validation succeeds
  if (data.bedId !== existing.bedId) {
    freeBed(existing.bedId);
    occupyBed(data.bedId);
  }

  patients[idx] = {
    ...existing,
    name: data.name.trim(),
    age: Number(data.age),
    gender: data.gender,
    assignedDoctorId: data.assignedDoctorId,
    floorId: data.floorId,
    wardId: data.wardId,
    roomId: data.roomId,
    bedId: data.bedId,
  };

  savePatients(patients);
  return patients[idx];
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
  const activeRoundIds = getActiveRoundIds();
  if (activeRoundIds.size === 0) {
    return { blocked: false, entryStatus: null, reason: null };
  }

  const activeEntry = getStoredRoundPatients().find(
    (entry) =>
      activeRoundIds.has(entry.roundId) &&
      entry.patientId === patientId &&
      (entry.status === 'CURRENT' || entry.status === 'WAITING')
  );

  if (!activeEntry) {
    return { blocked: false, entryStatus: null, reason: null };
  }

  const patients = existingPatients || getPatients();
  const patient = patients.find((p) => p.patientId === patientId);
  const patientLabel = patient ? patient.name : 'this patient';

  const reason =
    activeEntry.status === 'CURRENT'
      ? `Cannot discharge ${patientLabel}: patient is currently being visited in an active doctor round. Advance or complete the active round first.`
      : `Cannot discharge ${patientLabel}: patient is waiting in an active doctor round queue. Complete the round or advance past them before discharging.`;

  return {
    blocked: true,
    entryStatus: activeEntry.status,
    reason,
  };
}

/**
 * Discharge a patient (soft delete). Frees their bed.
 * Blocked if the patient is CURRENT or WAITING in an ACTIVE doctor round.
 * @param {string} patientId
 * @returns {{ discharged: boolean, patient?: PatientRecord, reason?: string }}
 */
export function dischargePatient(patientId) {
  const patients = getPatients();
  const idx = patients.findIndex((p) => p.patientId === patientId);
  if (idx === -1) {
    return { discharged: false, reason: 'Patient record could not be found.' };
  }

  const blocker = getPatientDischargeBlocker(patientId, patients);
  if (blocker.blocked) {
    return { discharged: false, reason: blocker.reason };
  }

  // Free bed first, then mark discharged
  freeBed(patients[idx].bedId);

  patients[idx] = {
    ...patients[idx],
    status: 'Discharged',
  };

  savePatients(patients);
  return { discharged: true, patient: patients[idx] };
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
