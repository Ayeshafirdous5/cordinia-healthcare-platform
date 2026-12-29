/**
 * Cordinia Hospital Physical Structure Service (Frontend Local Storage Prototype)
 * Handles physical layout: Hospital -> Floors -> Wards -> Rooms -> Beds
 * Cleanly decouples storage logic from React components to enable future Firestore migration.
 */

const STORAGE_KEY = 'cordinia_hospital_structure';
const PATIENTS_STORAGE_KEY = 'cordinia_patients';

/**
 * @typedef {Object} BedRecord
 * @property {string} bedId
 * @property {string} roomId
 * @property {string} bedNumber
 * @property {'Available' | 'Occupied'} status
 */

/**
 * @typedef {Object} RoomRecord
 * @property {string} roomId
 * @property {string} wardId
 * @property {string} roomNumber
 * @property {string} roomType
 * @property {number} bedCount
 * @property {'Available' | 'Maintenance'} status
 */

/**
 * @typedef {Object} WardRecord
 * @property {string} wardId
 * @property {string} floorId
 * @property {string} wardName
 * @property {string} wardType
 * @property {'Active' | 'Inactive'} status
 */

/**
 * @typedef {Object} FloorRecord
 * @property {string} floorId
 * @property {string} floorName
 * @property {number} floorNumber
 * @property {'Active' | 'Inactive'} status
 */

/**
 * @typedef {Object} HospitalStructure
 * @property {FloorRecord[]} floors
 * @property {WardRecord[]} wards
 * @property {RoomRecord[]} rooms
 * @property {BedRecord[]} beds
 */

function createEmptyStructure() {
  return {
    floors: [],
    wards: [],
    rooms: [],
    beds: [],
  };
}

function readStructureStorage() {
  let raw = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch (err) {
    return { exists: false, valid: false, data: createEmptyStructure(), readError: err };
  }

  if (raw === null) {
    return { exists: false, valid: true, data: createEmptyStructure(), readError: null };
  }

  try {
    const parsed = JSON.parse(raw);
    const isValid =
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      Array.isArray(parsed.floors) &&
      Array.isArray(parsed.wards) &&
      Array.isArray(parsed.rooms) &&
      Array.isArray(parsed.beds);
    if (!isValid) {
      console.warn('Hospital structure data in localStorage has an invalid format.');
      return { exists: true, valid: false, data: createEmptyStructure(), readError: null };
    }
    return {
      exists: true,
      valid: true,
      data: {
        floors: parsed.floors,
        wards: parsed.wards,
        rooms: parsed.rooms,
        beds: parsed.beds,
      },
      readError: null,
    };
  } catch (err) {
    console.warn('Failed to read hospital structure from localStorage:', err);
    return { exists: true, valid: false, data: createEmptyStructure(), readError: err };
  }
}

function readStructureForWrite() {
  const stored = readStructureStorage();
  if (stored.readError && !stored.exists) {
    const err = new Error('Unable to access browser storage. Please verify storage permissions and try again.');
    err.field = 'form';
    throw err;
  }
  if (stored.exists && !stored.valid) {
    const err = new Error(
      'Unable to save: existing hospital structure data in browser storage appears corrupted and was preserved to prevent data loss.'
    );
    err.code = 'STORAGE_CORRUPTED';
    err.field = 'form';
    throw err;
  }
  return stored.data;
}

/**
 * Read the entire hospital structure from local storage.
 * @returns {HospitalStructure}
 */
export function getHospitalStructure() {
  const stored = readStructureStorage();
  return stored.valid ? stored.data : createEmptyStructure();
}

/**
 * Save hospital structure to local storage. Refuses to overwrite corrupted existing data.
 * @param {HospitalStructure} structure
 */
export function saveHospitalStructure(structure) {
  readStructureForWrite();

  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(structure));
  } catch (err) {
    console.warn('Failed to save hospital structure to localStorage:', err);
    const saveErr = new Error(
      'Unable to save hospital structure to browser storage. Please ensure storage is enabled and not full.'
    );
    saveErr.code = 'STORAGE_WRITE_FAILED';
    saveErr.field = 'form';
    throw saveErr;
  }
}

/**
 * Generate helper for unique local IDs
 * @param {string} prefix
 * @returns {string}
 */
function generateId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).substring(2, 6)}`;
}

/**
 * Read active patients from localStorage without importing patientService
 * (avoids circular module dependency).
 * @returns {Array<{ patientId?: string, floorId?: string, wardId?: string, roomId?: string, bedId?: string, status?: string }>}
 */
function getActivePatients() {
  try {
    const raw = localStorage.getItem(PATIENTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((p) => p.status === 'Active') : [];
  } catch (err) {
    console.warn('Failed to read patients while checking structure safety:', err);
    return [];
  }
}

/**
 * Build a human-readable reason when occupied beds or active patients block deletion.
 * @param {string} entityLabel
 * @param {number} occupiedBedCount
 * @param {number} activePatientCount
 * @returns {string | null}
 */
function formatDeletionBlockReason(entityLabel, occupiedBedCount, activePatientCount) {
  if (occupiedBedCount === 0 && activePatientCount === 0) return null;

  const details = [];
  if (occupiedBedCount > 0) {
    details.push(`${occupiedBedCount} occupied bed${occupiedBedCount === 1 ? '' : 's'}`);
  }
  if (activePatientCount > 0) {
    details.push(`${activePatientCount} active patient assignment${activePatientCount === 1 ? '' : 's'}`);
  }

  return `Cannot delete ${entityLabel}: it contains ${details.join(' and ')}. Reassign or discharge patients first.`;
}

/**
 * Check whether deleting a floor, ward, or room is blocked by occupied beds
 * or active patient assignments.
 * @param {'floor' | 'ward' | 'room'} type
 * @param {string} id
 * @param {HospitalStructure} [existingStructure]
 * @returns {{ blocked: boolean, occupiedBedCount: number, activePatientCount: number, reason: string | null }}
 */
export function getStructureDeletionBlocker(type, id, existingStructure = null) {
  const structure = existingStructure || getHospitalStructure();
  const activePatients = getActivePatients();

  let entityLabel = type;
  let scopedBeds = [];
  let activePatientCount = 0;

  if (type === 'floor') {
    const floor = structure.floors.find((f) => f.floorId === id);
    entityLabel = floor ? `floor "${floor.floorName}"` : 'this floor';
    const wardIds = structure.wards.filter((w) => w.floorId === id).map((w) => w.wardId);
    const roomIds = structure.rooms.filter((r) => wardIds.includes(r.wardId)).map((r) => r.roomId);
    scopedBeds = structure.beds.filter((b) => roomIds.includes(b.roomId));
    const bedIds = new Set(scopedBeds.map((b) => b.bedId));
    activePatientCount = activePatients.filter(
      (p) => p.floorId === id || wardIds.includes(p.wardId) || roomIds.includes(p.roomId) || bedIds.has(p.bedId)
    ).length;
  } else if (type === 'ward') {
    const ward = structure.wards.find((w) => w.wardId === id);
    entityLabel = ward ? `ward "${ward.wardName}"` : 'this ward';
    const roomIds = structure.rooms.filter((r) => r.wardId === id).map((r) => r.roomId);
    scopedBeds = structure.beds.filter((b) => roomIds.includes(b.roomId));
    const bedIds = new Set(scopedBeds.map((b) => b.bedId));
    activePatientCount = activePatients.filter(
      (p) => p.wardId === id || roomIds.includes(p.roomId) || bedIds.has(p.bedId)
    ).length;
  } else if (type === 'room') {
    const room = structure.rooms.find((r) => r.roomId === id);
    entityLabel = room ? `Room ${room.roomNumber}` : 'this room';
    scopedBeds = structure.beds.filter((b) => b.roomId === id);
    const bedIds = new Set(scopedBeds.map((b) => b.bedId));
    activePatientCount = activePatients.filter(
      (p) => p.roomId === id || bedIds.has(p.bedId)
    ).length;
  }

  const occupiedBedCount = scopedBeds.filter((b) => b.status === 'Occupied').length;
  const reason = formatDeletionBlockReason(entityLabel, occupiedBedCount, activePatientCount);

  return {
    blocked: Boolean(reason),
    occupiedBedCount,
    activePatientCount,
    reason,
  };
}

// ==========================================
// FLOOR OPERATIONS
// ==========================================

/**
 * Add a new floor.
 * @param {{ floorName: string, floorNumber: number, status?: 'Active' | 'Inactive' }} data
 * @returns {FloorRecord}
 */
export function addFloor({ floorName, floorNumber, status = 'Active' }) {
  const structure = readStructureForWrite();
  const newFloor = {
    floorId: generateId('fl'),
    floorName: floorName.trim(),
    floorNumber: Number(floorNumber),
    status,
  };

  structure.floors.push(newFloor);
  // Sort floors ascending by floorNumber
  structure.floors.sort((a, b) => a.floorNumber - b.floorNumber);

  saveHospitalStructure(structure);
  return newFloor;
}

/**
 * Update an existing floor.
 * @param {string} floorId
 * @param {{ floorName: string, floorNumber: number, status?: 'Active' | 'Inactive' }} data
 * @returns {FloorRecord | null}
 */
export function updateFloor(floorId, { floorName, floorNumber, status = 'Active' }) {
  const structure = readStructureForWrite();
  const index = structure.floors.findIndex((f) => f.floorId === floorId);
  if (index === -1) return null;

  structure.floors[index] = {
    ...structure.floors[index],
    floorName: floorName.trim(),
    floorNumber: Number(floorNumber),
    status,
  };

  structure.floors.sort((a, b) => a.floorNumber - b.floorNumber);
  saveHospitalStructure(structure);
  return structure.floors[index];
}

/**
 * Delete a floor with cascade to its wards, rooms, and beds.
 * Blocked if any occupied beds or active patient assignments exist on this floor.
 * @param {string} floorId
 * @returns {{ deleted: boolean, reason?: string }}
 */
export function deleteFloor(floorId) {
  try {
    const structure = readStructureForWrite();
    const blocker = getStructureDeletionBlocker('floor', floorId, structure);
    if (blocker.blocked) {
      return { deleted: false, reason: blocker.reason };
    }

    // Find wards on this floor
    const wardIdsToDelete = structure.wards
      .filter((w) => w.floorId === floorId)
      .map((w) => w.wardId);

    // Find rooms in these wards
    const roomIdsToDelete = structure.rooms
      .filter((r) => wardIdsToDelete.includes(r.wardId))
      .map((r) => r.roomId);

    // Cascade delete
    structure.floors = structure.floors.filter((f) => f.floorId !== floorId);
    structure.wards = structure.wards.filter((w) => w.floorId !== floorId);
    structure.rooms = structure.rooms.filter((r) => !wardIdsToDelete.includes(r.wardId));
    structure.beds = structure.beds.filter((b) => !roomIdsToDelete.includes(b.roomId));

    saveHospitalStructure(structure);
    return { deleted: true };
  } catch (err) {
    return { deleted: false, reason: err?.message || 'Unable to delete floor.' };
  }
}

// ==========================================
// WARD OPERATIONS
// ==========================================

/**
 * Add a new ward to a floor.
 * @param {{ floorId: string, wardName: string, wardType: string, status?: 'Active' | 'Inactive' }} data
 * @returns {WardRecord}
 */
export function addWard({ floorId, wardName, wardType, status = 'Active' }) {
  const structure = readStructureForWrite();
  const newWard = {
    wardId: generateId('wd'),
    floorId,
    wardName: wardName.trim(),
    wardType: wardType || 'General Ward',
    status,
  };

  structure.wards.push(newWard);
  saveHospitalStructure(structure);
  return newWard;
}

/**
 * Update an existing ward.
 * @param {string} wardId
 * @param {{ floorId: string, wardName: string, wardType: string, status?: 'Active' | 'Inactive' }} data
 * @returns {WardRecord | null}
 */
export function updateWard(wardId, { floorId, wardName, wardType, status = 'Active' }) {
  const structure = readStructureForWrite();
  const index = structure.wards.findIndex((w) => w.wardId === wardId);
  if (index === -1) return null;

  structure.wards[index] = {
    ...structure.wards[index],
    floorId,
    wardName: wardName.trim(),
    wardType: wardType || structure.wards[index].wardType,
    status,
  };

  saveHospitalStructure(structure);
  return structure.wards[index];
}

/**
 * Delete a ward with cascade to its rooms and beds.
 * Blocked if any occupied beds or active patient assignments exist in this ward.
 * @param {string} wardId
 * @returns {{ deleted: boolean, reason?: string }}
 */
export function deleteWard(wardId) {
  try {
    const structure = readStructureForWrite();
    const blocker = getStructureDeletionBlocker('ward', wardId, structure);
    if (blocker.blocked) {
      return { deleted: false, reason: blocker.reason };
    }

    const roomIdsToDelete = structure.rooms
      .filter((r) => r.wardId === wardId)
      .map((r) => r.roomId);

    structure.wards = structure.wards.filter((w) => w.wardId !== wardId);
    structure.rooms = structure.rooms.filter((r) => r.wardId !== wardId);
    structure.beds = structure.beds.filter((b) => !roomIdsToDelete.includes(b.roomId));

    saveHospitalStructure(structure);
    return { deleted: true };
  } catch (err) {
    return { deleted: false, reason: err?.message || 'Unable to delete ward.' };
  }
}

// ==========================================
// ROOM & BED OPERATIONS
// ==========================================

/**
 * Generate bed array for a given room.
 * @param {string} roomId
 * @param {number} bedCount
 * @returns {BedRecord[]}
 */
function createBedsForRoom(roomId, bedCount) {
  const beds = [];
  for (let i = 1; i <= bedCount; i++) {
    beds.push({
      bedId: generateId('bd'),
      roomId,
      bedNumber: `Bed ${i}`,
      status: 'Available',
    });
  }
  return beds;
}

/**
 * Add a new room to a ward and automatically generate its beds.
 * @param {{ wardId: string, roomNumber: string, roomType: string, bedCount: number, status?: 'Available' | 'Maintenance' }} data
 * @returns {RoomRecord}
 */
export function addRoom({ wardId, roomNumber, roomType, bedCount, status = 'Available' }) {
  const structure = readStructureForWrite();
  const count = Math.max(1, Number(bedCount) || 1);
  const roomId = generateId('rm');

  const newRoom = {
    roomId,
    wardId,
    roomNumber: roomNumber.trim(),
    roomType: roomType || 'Standard',
    bedCount: count,
    status,
  };

  structure.rooms.push(newRoom);

  // Generate beds for this room
  const newBeds = createBedsForRoom(roomId, count);
  structure.beds.push(...newBeds);

  saveHospitalStructure(structure);
  return newRoom;
}

/**
 * Update an existing room and synchronize its bed count.
 * @param {string} roomId
 * @param {{ wardId: string, roomNumber: string, roomType: string, bedCount: number, status?: 'Available' | 'Maintenance' }} data
 * @returns {RoomRecord | null}
 */
export function updateRoom(roomId, { wardId, roomNumber, roomType, bedCount, status = 'Available' }) {
  const structure = readStructureForWrite();
  const index = structure.rooms.findIndex((r) => r.roomId === roomId);
  if (index === -1) return null;

  const currentCount = structure.rooms[index].bedCount;
  const newCount = Math.max(1, Number(bedCount) || 1);

  structure.rooms[index] = {
    ...structure.rooms[index],
    wardId,
    roomNumber: roomNumber.trim(),
    roomType: roomType || structure.rooms[index].roomType,
    bedCount: newCount,
    status,
  };

  // Adjust beds if bed count changed
  if (newCount !== currentCount) {
    const existingBeds = structure.beds.filter((b) => b.roomId === roomId);
    if (newCount > currentCount) {
      // Add more beds
      for (let i = currentCount + 1; i <= newCount; i++) {
        existingBeds.push({
          bedId: generateId('bd'),
          roomId,
          bedNumber: `Bed ${i}`,
          status: 'Available',
        });
      }
      structure.beds = structure.beds.filter((b) => b.roomId !== roomId).concat(existingBeds);
    } else {
      // Prevent truncating beds that are occupied or assigned to active patients
      const bedsToRemove = existingBeds.slice(newCount);
      const activeBedIds = new Set(getActivePatients().map((p) => p.bedId).filter(Boolean));
      const blockedBeds = bedsToRemove.filter(
        (b) => b.status === 'Occupied' || activeBedIds.has(b.bedId)
      );
      if (blockedBeds.length > 0) {
        const bedLabels = blockedBeds.map((b) => b.bedNumber).join(', ');
        const err = new Error(
          `Cannot reduce bed count to ${newCount}: ${bedLabels} ${blockedBeds.length === 1 ? 'is' : 'are'} currently occupied or assigned to an active patient. Reassign or discharge patients first.`
        );
        err.field = 'bedCount';
        throw err;
      }

      // Truncate beds to newCount
      const keptBeds = existingBeds.slice(0, newCount);
      structure.beds = structure.beds.filter((b) => b.roomId !== roomId).concat(keptBeds);
    }
  }

  saveHospitalStructure(structure);
  return structure.rooms[index];
}

/**
 * Delete a room and its associated beds.
 * Blocked if any occupied beds or active patient assignments exist in this room.
 * @param {string} roomId
 * @returns {{ deleted: boolean, reason?: string }}
 */
export function deleteRoom(roomId) {
  try {
    const structure = readStructureForWrite();
    const blocker = getStructureDeletionBlocker('room', roomId, structure);
    if (blocker.blocked) {
      return { deleted: false, reason: blocker.reason };
    }

    structure.rooms = structure.rooms.filter((r) => r.roomId !== roomId);
    structure.beds = structure.beds.filter((b) => b.roomId !== roomId);
    saveHospitalStructure(structure);
    return { deleted: true };
  } catch (err) {
    return { deleted: false, reason: err?.message || 'Unable to delete room.' };
  }
}

// ==========================================
// SUMMARY METRICS
// ==========================================

/**
 * Retrieve total counts for summary cards.
 * @returns {{ floorCount: number, wardCount: number, roomCount: number, bedCount: number }}
 */
export function getStructureSummary() {
  const structure = getHospitalStructure();
  return {
    floorCount: structure.floors.length,
    wardCount: structure.wards.length,
    roomCount: structure.rooms.length,
    bedCount: structure.beds.length,
  };
}
