/**
 * Cordinia Hospital Workspace Service (Frontend Local Prototype)
 * Handles local persistence of the hospital registration record.
 * Designed to map naturally to future Firestore hospital documents.
 */

const STORAGE_KEY = 'cordinia_hospital_workspace';

/**
 * @typedef {Object} HospitalRecord
 * @property {string} hospitalId - Temporary local prototype ID
 * @property {string} hospitalName - Legal/facility hospital name
 * @property {string} registrationId - Official registry or accreditation ID
 * @property {string} location - City and location
 * @property {string} contactEmail - Primary contact email
 * @property {string} contactPhone - Primary contact phone number
 * @property {number} floorCount - Total number of floors
 * @property {number} wardCount - Total number of active wards
 * @property {string} createdAt - ISO timestamp of workspace creation
 * @property {'workspace_created' | 'configured' | 'active'} status - Status lifecycle
 */

function readWorkspaceStorage() {
  let raw = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch (err) {
    return { exists: false, valid: false, data: null, readError: err };
  }

  if (raw === null) {
    return { exists: false, valid: true, data: null, readError: null };
  }

  try {
    const parsed = JSON.parse(raw);
    const isValidObject = Boolean(parsed && typeof parsed === 'object' && !Array.isArray(parsed));
    if (!isValidObject) {
      console.warn('Hospital workspace in localStorage has an invalid format.');
      return { exists: true, valid: false, data: null, readError: null };
    }
    return { exists: true, valid: true, data: parsed, readError: null };
  } catch (err) {
    console.warn('Failed to parse hospital workspace from localStorage:', err);
    return { exists: true, valid: false, data: null, readError: err };
  }
}

/**
 * Save or update the hospital workspace in local storage.
 * When a workspace already exists, preserves hospitalId, createdAt, and status
 * and records updatedAt. Refuses to overwrite corrupted existing data.
 * @param {Omit<HospitalRecord, 'hospitalId' | 'createdAt' | 'status'>} inputData
 * @returns {HospitalRecord}
 */
export function saveHospitalWorkspace(inputData) {
  const stored = readWorkspaceStorage();
  if (stored.readError && !stored.exists) {
    throw new Error('Unable to access browser storage. Please verify storage permissions and try again.');
  }
  if (stored.exists && !stored.valid) {
    const err = new Error(
      'Unable to save: existing hospital workspace data in browser storage appears corrupted and was preserved to prevent data loss.'
    );
    err.code = 'STORAGE_CORRUPTED';
    err.field = 'form';
    throw err;
  }

  const existing = stored.data;
  const now = new Date().toISOString();

  const record = existing
    ? {
        ...existing,
        hospitalName: inputData.hospitalName?.trim() || '',
        registrationId: inputData.registrationId?.trim() || '',
        location: inputData.location?.trim() || '',
        contactEmail: inputData.contactEmail?.trim() || '',
        contactPhone: inputData.contactPhone?.trim() || '',
        floorCount: Number(inputData.floorCount) || 1,
        wardCount: Number(inputData.wardCount) || 1,
        updatedAt: now,
      }
    : {
        hospitalId: `proto-hosp-${Date.now().toString(36)}`,
        hospitalName: inputData.hospitalName?.trim() || '',
        registrationId: inputData.registrationId?.trim() || '',
        location: inputData.location?.trim() || '',
        contactEmail: inputData.contactEmail?.trim() || '',
        contactPhone: inputData.contactPhone?.trim() || '',
        floorCount: Number(inputData.floorCount) || 1,
        wardCount: Number(inputData.wardCount) || 1,
        createdAt: now,
        status: 'workspace_created',
      };

  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(record));
  } catch (err) {
    console.warn('Failed to save hospital workspace to localStorage:', err);
    const saveErr = new Error(
      'Unable to save hospital workspace to browser storage. Please ensure storage is enabled and not full.'
    );
    saveErr.code = 'STORAGE_WRITE_FAILED';
    saveErr.field = 'form';
    throw saveErr;
  }

  return record;
}

/**
 * Retrieve current hospital workspace from local storage.
 * @returns {HospitalRecord | null}
 */
export function getHospitalWorkspace() {
  const stored = readWorkspaceStorage();
  return stored.valid ? stored.data : null;
}

/**
 * Clear hospital workspace from local storage.
 */
export function clearHospitalWorkspace() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch (err) {
    console.warn('Failed to clear hospital workspace:', err);
  }
}

/**
 * Default sample workspace for immediate prototype preview if accessed directly.
 * @returns {HospitalRecord}
 */
export function getDefaultWorkspace() {
  return {
    hospitalId: 'proto-hosp-sample',
    hospitalName: 'St. Jude Memorial Hospital',
    registrationId: 'MED-REG-84920-NA',
    location: 'Metropolis Health City',
    contactEmail: 'admin@stjudememorial.org',
    contactPhone: '+1 (555) 349-2041',
    floorCount: 5,
    wardCount: 12,
    createdAt: new Date().toISOString(),
    status: 'workspace_created',
  };
}
