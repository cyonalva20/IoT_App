const fs = require("fs");
const path = require("path");

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const DB_FILE = process.env.DB_FILE || path.join(DATA_DIR, "database.json");
const CONFIG_H_PATH = path.join(__dirname, "..", "firmware", "esp32_main", "include", "config.h");

const VALID_ROLES = ["admin", "resident"];
const VALID_DEPARTMENTS = ["dpto1", "dpto2", "dpto3"];

const DEPT_LABELS = {
  dpto1: "Dpto 1",
  dpto2: "Dpto 2",
  dpto3: "Dpto 3"
};

const DEPT_FULL_LABELS = {
  dpto1: "Dpto 1 - Primer Piso",
  dpto2: "Dpto 2 - Segundo Piso",
  dpto3: "Dpto 3 - Tercer Piso"
};

/**
 * Normaliza un UID RFID ("5ea2fc06", "5E:A2:FC:06", "5e-a2-fc-06")
 * al formato estándar "XX XX XX XX" en mayúsculas. Devuelve null si es inválido.
 */
function normalizeUid(raw) {
  const cleaned = String(raw || "")
    .trim()
    .replace(/[:\-\s]+/g, "")
    .toUpperCase();

  if (!/^[0-9A-F]{8}([0-9A-F]{6})?([0-9A-F]{6})?$/.test(cleaned)) {
    return null;
  }

  return cleaned.match(/.{2}/g).join(" ");
}

/**
 * Extrae las tarjetas semilla desde config.h si existe, con respaldo por defecto.
 */
function extractSeedUidsFromConfig() {
  const fallback = ["60 19 5D 1B", "45 FA 97 AC"];
  try {
    if (!fs.existsSync(CONFIG_H_PATH)) return fallback;
    const content = fs.readFileSync(CONFIG_H_PATH, "utf8");
    const match = content.match(/AUTHORIZED_UIDS\s*\[\s*\]\s*=\s*\{([\s\S]*?)\}/);
    if (!match) return fallback;

    const uids = [];
    const stringRegex = /"([^"]+)"/g;
    let m;
    while ((m = stringRegex.exec(match[1])) !== null) {
      const normalized = normalizeUid(m[1]);
      if (normalized && !uids.includes(normalized)) {
        uids.push(normalized);
      }
    }
    return uids.length > 0 ? uids : fallback;
  } catch (err) {
    console.warn("[DB] No se pudo leer config.h para seed RFID, usando respaldo:", err.message);
    return fallback;
  }
}

function ensureDataDir() {
  const dir = path.dirname(DB_FILE);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function createSeedDatabase() {
  const now = new Date().toISOString();
  const seedUids = extractSeedUidsFromConfig();
  const uid1 = seedUids[0] || "60 19 5D 1B";
  const uid2 = seedUids[1] || "45 FA 97 AC";

  const seedUsers = [
    {
      id: 1,
      name: "Administrador",
      username: "admin",
      pin: "0000",
      role: "admin",
      department: null,
      rfid_uid: null,
      active: true,
      createdAt: now,
      updatedAt: now
    },
    {
      id: 2,
      name: "Carlos Ruiz",
      username: "dpto1",
      pin: "1111",
      role: "resident",
      department: "dpto1",
      rfid_uid: uid1,
      active: true,
      createdAt: now,
      updatedAt: now
    },
    {
      id: 3,
      name: "Laura Gómez",
      username: "dpto2",
      pin: "2222",
      role: "resident",
      department: "dpto2",
      rfid_uid: uid2,
      active: true,
      createdAt: now,
      updatedAt: now
    }
  ];

  return {
    meta: {
      schemaVersion: 2,
      nextUserId: seedUsers.length + 1,
      seededAt: now
    },
    users: seedUsers
  };
}

let dbState = null;

function saveDatabase() {
  ensureDataDir();
  const json = JSON.stringify(dbState, null, 2);
  const tmpFile = `${DB_FILE}.tmp`;
  try {
    fs.writeFileSync(tmpFile, json, "utf8");
    fs.renameSync(tmpFile, DB_FILE);
  } catch {
    fs.writeFileSync(DB_FILE, json, "utf8");
  }
}

function loadDatabase() {
  ensureDataDir();
  if (fs.existsSync(DB_FILE)) {
    try {
      const raw = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
      if (raw && Array.isArray(raw.users) && raw.users.length > 0 && raw.meta?.schemaVersion === 2) {
        dbState = {
          meta: {
            schemaVersion: 2,
            nextUserId: Number(raw.meta?.nextUserId) || (Math.max(0, ...raw.users.map((u) => u.id || 0)) + 1),
            seededAt: raw.meta?.seededAt || new Date().toISOString()
          },
          users: raw.users
        };
        return dbState;
      }
    } catch (err) {
      console.error("[DB] Error leyendo database.json, regenerando seed:", err.message);
    }
  }

  dbState = createSeedDatabase();
  saveDatabase();
  console.log(`[DB] Base de datos inicializada (esquema 1:1 Usuario-RFID) con ${dbState.users.length} usuarios.`);
  return dbState;
}

function getDb() {
  if (!dbState) loadDatabase();
  return dbState;
}

function sanitizeUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    username: user.username,
    role: user.role,
    department: user.department,
    rfid_uid: user.rfid_uid || null,
    active: Boolean(user.active),
    createdAt: user.createdAt,
    updatedAt: user.updatedAt
  };
}

function formatDepartmentLabel(dept) {
  if (!dept) return "Administración";
  return DEPT_LABELS[dept] || dept;
}

// ============================================================================
// OPERACIONES DE USUARIOS (Relación 1 a 1 estricta Usuario <-> rfid_uid)
// ============================================================================
function listUsers() {
  const db = getDb();
  return db.users.map(sanitizeUser);
}

function getUserById(id) {
  const db = getDb();
  const numId = Number(id);
  const user = db.users.find((u) => u.id === numId);
  return sanitizeUser(user);
}

function getUserByUsername(username) {
  const db = getDb();
  const normalized = String(username || "").trim().toLowerCase();
  const user = db.users.find((u) => u.username.toLowerCase() === normalized);
  return sanitizeUser(user);
}

function findActiveUserByRfidUid(rawUid) {
  const db = getDb();
  const uid = normalizeUid(rawUid);
  if (!uid) return null;
  const user = db.users.find((u) => u.active && u.rfid_uid === uid);
  return sanitizeUser(user);
}

function getActiveAuthorizedUids() {
  const db = getDb();
  const uids = [];
  for (const user of db.users) {
    if (user.active && user.rfid_uid) {
      uids.push(user.rfid_uid);
    }
  }
  return uids;
}

function verifyCredentials(username, pin) {
  const db = getDb();
  const normalized = String(username || "").trim().toLowerCase();
  const user = db.users.find((u) => u.username.toLowerCase() === normalized);
  if (!user || String(user.pin) !== String(pin || "")) {
    return { ok: false, reason: "invalid_credentials" };
  }
  if (!user.active) {
    return { ok: false, reason: "inactive" };
  }
  return { ok: true, user: sanitizeUser(user) };
}

function validateUserFields(payload, { isUpdate = false } = {}) {
  const errors = [];

  if (!isUpdate || payload.name !== undefined) {
    const name = String(payload.name || "").trim();
    if (name.length < 2) errors.push("El nombre completo debe tener al menos 2 caracteres.");
  }

  if (!isUpdate || payload.username !== undefined) {
    const username = String(payload.username || "").trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
      errors.push("El usuario debe tener 3-32 caracteres alfanuméricos (., _, -).");
    }
  }

  if (!isUpdate || (payload.pin !== undefined && payload.pin !== "")) {
    const pin = String(payload.pin || "").trim();
    if (pin.length < 4 || pin.length > 32) {
      errors.push("El PIN o contraseña debe tener entre 4 y 32 caracteres.");
    }
  }

  if (!isUpdate || payload.role !== undefined) {
    if (!VALID_ROLES.includes(payload.role)) {
      errors.push("Rol inválido (debe ser 'admin' o 'resident').");
    }
  }

  return errors;
}

function claimUniqueRfidUid(db, normalizedUid, excludeUserId = null) {
  const activeOwner = db.users.find(
    (u) => u.id !== excludeUserId && u.active && u.rfid_uid === normalizedUid
  );
  if (activeOwner) {
    return {
      ok: false,
      status: 409,
      error: `Esta tarjeta RFID ya está asignada a otro usuario (${activeOwner.name})`
    };
  }

  // Si pertenecía a un usuario inactivo, liberarla para mantener unicidad 1:1
  for (const u of db.users) {
    if (u.id !== excludeUserId && !u.active && u.rfid_uid === normalizedUid) {
      u.rfid_uid = null;
      u.updatedAt = new Date().toISOString();
    }
  }
  return { ok: true };
}

function createUser(payload) {
  const db = getDb();
  const errors = validateUserFields(payload, { isUpdate: false });
  if (errors.length) return { ok: false, status: 400, error: errors[0] };

  const username = String(payload.username).trim().toLowerCase();
  if (db.users.some((u) => u.username.toLowerCase() === username)) {
    return { ok: false, status: 409, error: `El usuario "${username}" ya existe.` };
  }

  const role = payload.role;
  const active = payload.active !== undefined ? Boolean(payload.active) : true;

  let department = null;
  if (role === "resident") {
    if (!VALID_DEPARTMENTS.includes(payload.department)) {
      return { ok: false, status: 400, error: "Debes seleccionar un departamento válido (dpto1, dpto2 o dpto3)." };
    }
    department = payload.department;
  }

  let rfidUid = null;
  const rawRfid = String(payload.rfid_uid || "").trim();
  if (role === "resident") {
    if (!rawRfid) {
      return { ok: false, status: 400, error: "El código UID RFID es obligatorio para registrar un residente." };
    }
    rfidUid = normalizeUid(rawRfid);
    if (!rfidUid) {
      return { ok: false, status: 400, error: 'Formato UID RFID inválido. Usa formato "XX XX XX XX" (ej. 5E A2 FC 06).' };
    }
  } else if (rawRfid) {
    rfidUid = normalizeUid(rawRfid);
    if (!rfidUid) {
      return { ok: false, status: 400, error: 'Formato UID RFID inválido. Usa formato "XX XX XX XX".' };
    }
  }

  if (rfidUid && active) {
    const claim = claimUniqueRfidUid(db, rfidUid, null);
    if (!claim.ok) return claim;
  } else if (!active) {
    rfidUid = null;
  }

  const now = new Date().toISOString();
  const user = {
    id: db.meta.nextUserId++,
    name: String(payload.name).trim(),
    username,
    pin: String(payload.pin).trim(),
    role,
    department,
    rfid_uid: rfidUid,
    active,
    createdAt: now,
    updatedAt: now
  };

  db.users.push(user);
  saveDatabase();
  return { ok: true, user: sanitizeUser(user) };
}

function updateUser(id, payload, actorUserId = null) {
  const db = getDb();
  const numId = Number(id);
  const idx = db.users.findIndex((u) => u.id === numId);
  if (idx === -1) return { ok: false, status: 404, error: "Usuario no encontrado." };

  const current = db.users[idx];
  const errors = validateUserFields(payload, { isUpdate: true });
  if (errors.length) return { ok: false, status: 400, error: errors[0] };

  const nextRole = payload.role !== undefined ? payload.role : current.role;
  const nextActive = payload.active !== undefined ? Boolean(payload.active) : current.active;

  let nextDept = current.department;
  if (nextRole === "admin") {
    nextDept = null;
  } else {
    const candidateDept = payload.department !== undefined ? payload.department : current.department;
    if (!VALID_DEPARTMENTS.includes(candidateDept)) {
      return { ok: false, status: 400, error: "Un residente debe tener asignado dpto1, dpto2 o dpto3." };
    }
    nextDept = candidateDept;
  }

  if (actorUserId === numId && (!nextActive || nextRole !== "admin")) {
    return { ok: false, status: 400, error: "No puedes desactivar o quitar el rol admin a tu propia sesión." };
  }

  const activeAdmins = db.users.filter((u) => u.role === "admin" && u.active && u.id !== numId);
  if (current.role === "admin" && current.active && (!nextActive || nextRole !== "admin") && activeAdmins.length === 0) {
    return { ok: false, status: 400, error: "Debe existir al menos un administrador activo." };
  }

  if (payload.username !== undefined) {
    const nextUsername = String(payload.username).trim().toLowerCase();
    const conflict = db.users.some((u) => u.id !== numId && u.username.toLowerCase() === nextUsername);
    if (conflict) {
      return { ok: false, status: 409, error: `El usuario "${nextUsername}" ya está en uso.` };
    }
    current.username = nextUsername;
  }

  let nextRfidUid = current.rfid_uid;
  if (payload.rfid_uid !== undefined) {
    const rawRfid = payload.rfid_uid === null ? "" : String(payload.rfid_uid).trim();
    if (rawRfid === "") {
      nextRfidUid = null;
    } else {
      const normalized = normalizeUid(rawRfid);
      if (!normalized) {
        return { ok: false, status: 400, error: 'Formato UID RFID inválido. Usa formato "XX XX XX XX".' };
      }
      nextRfidUid = normalized;
    }
  }

  // Al desactivar un usuario, su llave RFID queda libre automáticamente
  if (!nextActive) {
    nextRfidUid = null;
  } else {
    if (nextRole === "resident" && !nextRfidUid && !payload.allowEmptyRfid) {
      return {
        ok: false,
        status: 400,
        error: "Un residente activo debe tener un código UID RFID asignado."
      };
    }
    if (nextRfidUid) {
      const claim = claimUniqueRfidUid(db, nextRfidUid, numId);
      if (!claim.ok) return claim;
    }
  }

  if (payload.name !== undefined) current.name = String(payload.name).trim();
  if (payload.pin !== undefined && String(payload.pin).trim() !== "") {
    current.pin = String(payload.pin).trim();
  }
  current.role = nextRole;
  current.department = nextDept;
  current.rfid_uid = nextRfidUid;
  current.active = nextActive;
  current.updatedAt = new Date().toISOString();

  saveDatabase();
  return { ok: true, user: sanitizeUser(current) };
}

function releaseUserRfid(id) {
  const db = getDb();
  const numId = Number(id);
  const idx = db.users.findIndex((u) => u.id === numId);
  if (idx === -1) return { ok: false, status: 404, error: "Usuario no encontrado." };

  const current = db.users[idx];
  const releasedUid = current.rfid_uid;
  current.rfid_uid = null;
  current.updatedAt = new Date().toISOString();
  saveDatabase();
  return { ok: true, releasedUid, user: sanitizeUser(current) };
}

function deleteUser(id, actorUserId = null) {
  const db = getDb();
  const numId = Number(id);
  const idx = db.users.findIndex((u) => u.id === numId);
  if (idx === -1) return { ok: false, status: 404, error: "Usuario no encontrado." };

  if (actorUserId === numId) {
    return { ok: false, status: 400, error: "No puedes eliminar tu propio usuario activo." };
  }

  const target = db.users[idx];
  const activeAdmins = db.users.filter((u) => u.role === "admin" && u.active && u.id !== numId);
  if (target.role === "admin" && target.active && activeAdmins.length === 0) {
    return { ok: false, status: 400, error: "No se puede eliminar el último administrador activo." };
  }

  const releasedUid = target.rfid_uid || null;
  db.users.splice(idx, 1);
  saveDatabase();
  return { ok: true, releasedUid };
}

module.exports = {
  DB_FILE,
  VALID_ROLES,
  VALID_DEPARTMENTS,
  DEPT_LABELS,
  DEPT_FULL_LABELS,
  normalizeUid,
  formatDepartmentLabel,
  loadDatabase,
  listUsers,
  getUserById,
  getUserByUsername,
  findActiveUserByRfidUid,
  getActiveAuthorizedUids,
  verifyCredentials,
  createUser,
  updateUser,
  releaseUserRfid,
  deleteUser
};
