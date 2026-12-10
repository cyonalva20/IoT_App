const fs = require("fs");
const path = require("path");
const { createClient } = require("@supabase/supabase-js");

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

let supabase = null;
let usersCache = [];
let approvedDevicesCache = new Map(); // deviceId -> { deviceId, deviceName, approvedBy, approvedAt }
let recentLogsCache = [];             // [{ level, message, timestamp, ... }]
const MAX_RECENT_LOGS = 25;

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

function sanitizeUser(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    name: row.name,
    username: row.username,
    role: row.role,
    department: row.department || null,
    rfid_uid: row.rfid_uid || null,
    active: Boolean(row.active),
    createdAt: row.created_at || row.createdAt || null,
    updatedAt: row.updated_at || row.updatedAt || null
  };
}

function mapDeviceRow(row) {
  return {
    deviceId: row.device_id,
    deviceName: row.device_name,
    approvedBy: row.approved_by,
    approvedAt: row.approved_at
  };
}

function mapLogRow(row) {
  return {
    id: row.id ? Number(row.id) : undefined,
    level: row.level || "info",
    message: row.message,
    eventType: row.event_type || null,
    uid: row.uid || null,
    userId: row.user_id ? Number(row.user_id) : null,
    department: row.department || null,
    timestamp: row.created_at || new Date().toISOString()
  };
}

function formatDepartmentLabel(dept) {
  if (!dept) return "Administración";
  return DEPT_LABELS[dept] || dept;
}

function getSupabase() {
  if (!supabase) {
    throw new Error("Base de datos Supabase no inicializada. Llama a initDatabase() primero.");
  }
  return supabase;
}

async function refreshUsersCache() {
  const { data, error } = await getSupabase()
    .from("users")
    .select("*")
    .order("id", { ascending: true });
  if (error) throw new Error(`[Supabase users] ${error.message}`);
  usersCache = (data || []).map((r) => ({ ...r, id: Number(r.id) }));
  return usersCache;
}

async function refreshDevicesCache() {
  const { data, error } = await getSupabase()
    .from("approved_devices")
    .select("*")
    .order("approved_at", { ascending: true });
  if (error) throw new Error(`[Supabase approved_devices] ${error.message}`);

  approvedDevicesCache = new Map();
  for (const row of data || []) {
    const dev = mapDeviceRow(row);
    approvedDevicesCache.set(dev.deviceId, dev);
  }
  return listApprovedDevices();
}

async function refreshAccessLogsCache() {
  const { data, error } = await getSupabase()
    .from("access_logs")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(MAX_RECENT_LOGS);
  if (error) throw new Error(`[Supabase access_logs] ${error.message}`);

  recentLogsCache = (data || []).map(mapLogRow);
  return recentLogsCache;
}

async function seedInitialUsersIfEmpty() {
  if (usersCache.length > 0) return;

  const seedUids = extractSeedUidsFromConfig();
  const uid1 = seedUids[0] || "60 19 5D 1B";
  const uid2 = seedUids[1] || "45 FA 97 AC";

  const seedRows = [
    {
      name: "Administrador",
      username: "admin",
      pin: "0000",
      role: "admin",
      department: null,
      rfid_uid: null,
      active: true
    },
    {
      name: "Carlos Ruiz",
      username: "dpto1",
      pin: "1111",
      role: "resident",
      department: "dpto1",
      rfid_uid: uid1,
      active: true
    },
    {
      name: "Laura Gómez",
      username: "dpto2",
      pin: "2222",
      role: "resident",
      department: "dpto2",
      rfid_uid: uid2,
      active: true
    }
  ];

  const { error } = await getSupabase().from("users").insert(seedRows);
  if (error) {
    throw new Error(`[Supabase seed] Error insertando usuarios iniciales: ${error.message}`);
  }

  await refreshUsersCache();
  console.log(`[Supabase] Seed inicial creado con ${usersCache.length} usuarios.`);
}

async function initDatabase(customClient = null) {
  if (customClient) {
    supabase = customClient;
  } else {
    const url = (process.env.SUPABASE_URL || "").trim();
    const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
    if (!url || !serviceKey) {
      throw new Error(
        "Faltan variables de entorno SUPABASE_URL y/o SUPABASE_SERVICE_ROLE_KEY. Configúralas en backend/.env o en Render."
      );
    }
    supabase = createClient(url, serviceKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false
      }
    });
  }

  await refreshUsersCache();
  await seedInitialUsersIfEmpty();
  await refreshDevicesCache();
  await refreshAccessLogsCache();

  console.log(
    `[Supabase] Conectado (${usersCache.length} usuarios, ${approvedDevicesCache.size} ESP32 aprobados, ${recentLogsCache.length} logs recientes).`
  );
}

// ============================================================================
// OPERACIONES DE USUARIOS (Relación 1 a 1 estricta Usuario <-> rfid_uid)
// ============================================================================
async function listUsers() {
  await refreshUsersCache();
  return usersCache.map(sanitizeUser);
}

function getCachedUserById(id) {
  const numId = Number(id);
  const row = usersCache.find((u) => u.id === numId);
  return sanitizeUser(row);
}

async function getUserById(id, { fresh = false } = {}) {
  const numId = Number(id);
  if (!fresh) {
    return getCachedUserById(numId);
  }
  const { data, error } = await getSupabase()
    .from("users")
    .select("*")
    .eq("id", numId)
    .maybeSingle();
  if (error) throw new Error(`[Supabase getUserById] ${error.message}`);
  if (!data) {
    usersCache = usersCache.filter((u) => u.id !== numId);
    return null;
  }
  const idx = usersCache.findIndex((u) => u.id === numId);
  const normalizedRow = { ...data, id: Number(data.id) };
  if (idx >= 0) usersCache[idx] = normalizedRow;
  else usersCache.push(normalizedRow);
  return sanitizeUser(normalizedRow);
}

function findActiveUserByRfidUid(rawUid) {
  const uid = normalizeUid(rawUid);
  if (!uid) return null;
  const row = usersCache.find((u) => Boolean(u.active) && u.rfid_uid === uid);
  return sanitizeUser(row);
}

function getActiveAuthorizedUids() {
  const uids = [];
  for (const user of usersCache) {
    if (user.active && user.rfid_uid) {
      uids.push(user.rfid_uid);
    }
  }
  return uids;
}

async function verifyCredentials(username, pin) {
  const normalized = String(username || "").trim().toLowerCase();
  if (!normalized) return { ok: false, reason: "invalid_credentials" };

  const { data, error } = await getSupabase()
    .from("users")
    .select("*")
    .eq("username", normalized)
    .maybeSingle();

  if (error) throw new Error(`[Supabase login] ${error.message}`);
  if (!data || String(data.pin) !== String(pin || "")) {
    return { ok: false, reason: "invalid_credentials" };
  }
  if (!data.active) {
    return { ok: false, reason: "inactive" };
  }

  const normalizedRow = { ...data, id: Number(data.id) };
  const idx = usersCache.findIndex((u) => u.id === normalizedRow.id);
  if (idx >= 0) usersCache[idx] = normalizedRow;
  else usersCache.push(normalizedRow);

  return { ok: true, user: sanitizeUser(normalizedRow) };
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

async function ensureRfidClaimable(normalizedUid, excludeUserId = null) {
  await refreshUsersCache();
  const activeOwner = usersCache.find(
    (u) => u.id !== excludeUserId && Boolean(u.active) && u.rfid_uid === normalizedUid
  );
  if (activeOwner) {
    return {
      ok: false,
      status: 409,
      error: `Esta tarjeta RFID ya está asignada a otro usuario (${activeOwner.name})`
    };
  }

  // Si un usuario inactivo conservaba ese UID, liberarlo en Supabase antes de asignarlo
  const inactiveHolders = usersCache.filter(
    (u) => u.id !== excludeUserId && !u.active && u.rfid_uid === normalizedUid
  );
  for (const holder of inactiveHolders) {
    const { error } = await getSupabase()
      .from("users")
      .update({ rfid_uid: null, updated_at: new Date().toISOString() })
      .eq("id", holder.id);
    if (error) throw new Error(`[Supabase release inactive RFID] ${error.message}`);
  }

  return { ok: true };
}

function mapPgUniqueError(error) {
  const msg = String(error?.message || "");
  if (error?.code === "23505") {
    if (msg.includes("rfid_uid")) {
      return { ok: false, status: 409, error: "Esta tarjeta RFID ya está asignada a otro usuario." };
    }
    if (msg.includes("username")) {
      return { ok: false, status: 409, error: "Ese nombre de usuario ya existe." };
    }
    return { ok: false, status: 409, error: "Conflicto de registro duplicado." };
  }
  return null;
}

async function createUser(payload) {
  const errors = validateUserFields(payload, { isUpdate: false });
  if (errors.length) return { ok: false, status: 400, error: errors[0] };

  const username = String(payload.username).trim().toLowerCase();
  await refreshUsersCache();
  if (usersCache.some((u) => u.username.toLowerCase() === username)) {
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
    const claim = await ensureRfidClaimable(rfidUid, null);
    if (!claim.ok) return claim;
  } else if (!active) {
    rfidUid = null;
  }

  const now = new Date().toISOString();
  const { data, error } = await getSupabase()
    .from("users")
    .insert({
      name: String(payload.name).trim(),
      username,
      pin: String(payload.pin).trim(),
      role,
      department,
      rfid_uid: rfidUid,
      active,
      created_at: now,
      updated_at: now
    })
    .select("*")
    .single();

  if (error) {
    const mapped = mapPgUniqueError(error);
    if (mapped) return mapped;
    throw new Error(`[Supabase createUser] ${error.message}`);
  }

  await refreshUsersCache();
  return { ok: true, user: sanitizeUser(data) };
}

async function updateUser(id, payload, actorUserId = null) {
  const numId = Number(id);
  await refreshUsersCache();
  const current = usersCache.find((u) => u.id === numId);
  if (!current) return { ok: false, status: 404, error: "Usuario no encontrado." };

  const errors = validateUserFields(payload, { isUpdate: true });
  if (errors.length) return { ok: false, status: 400, error: errors[0] };

  const nextRole = payload.role !== undefined ? payload.role : current.role;
  const nextActive = payload.active !== undefined ? Boolean(payload.active) : Boolean(current.active);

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

  const activeAdmins = usersCache.filter((u) => u.role === "admin" && u.active && u.id !== numId);
  if (current.role === "admin" && current.active && (!nextActive || nextRole !== "admin") && activeAdmins.length === 0) {
    return { ok: false, status: 400, error: "Debe existir al menos un administrador activo." };
  }

  let nextUsername = current.username;
  if (payload.username !== undefined) {
    nextUsername = String(payload.username).trim().toLowerCase();
    const conflict = usersCache.some((u) => u.id !== numId && u.username.toLowerCase() === nextUsername);
    if (conflict) {
      return { ok: false, status: 409, error: `El usuario "${nextUsername}" ya está en uso.` };
    }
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
      const claim = await ensureRfidClaimable(nextRfidUid, numId);
      if (!claim.ok) return claim;
    }
  }

  const updateRow = {
    name: payload.name !== undefined ? String(payload.name).trim() : current.name,
    username: nextUsername,
    role: nextRole,
    department: nextDept,
    rfid_uid: nextRfidUid,
    active: nextActive,
    updated_at: new Date().toISOString()
  };

  if (payload.pin !== undefined && String(payload.pin).trim() !== "") {
    updateRow.pin = String(payload.pin).trim();
  }

  const { data, error } = await getSupabase()
    .from("users")
    .update(updateRow)
    .eq("id", numId)
    .select("*")
    .single();

  if (error) {
    const mapped = mapPgUniqueError(error);
    if (mapped) return mapped;
    throw new Error(`[Supabase updateUser] ${error.message}`);
  }

  await refreshUsersCache();
  return { ok: true, user: sanitizeUser(data) };
}

async function releaseUserRfid(id) {
  const numId = Number(id);
  await refreshUsersCache();
  const current = usersCache.find((u) => u.id === numId);
  if (!current) return { ok: false, status: 404, error: "Usuario no encontrado." };

  const releasedUid = current.rfid_uid || null;
  const { data, error } = await getSupabase()
    .from("users")
    .update({ rfid_uid: null, updated_at: new Date().toISOString() })
    .eq("id", numId)
    .select("*")
    .single();

  if (error) throw new Error(`[Supabase releaseUserRfid] ${error.message}`);

  await refreshUsersCache();
  return { ok: true, releasedUid, user: sanitizeUser(data) };
}

async function deleteUser(id, actorUserId = null) {
  const numId = Number(id);
  await refreshUsersCache();
  const target = usersCache.find((u) => u.id === numId);
  if (!target) return { ok: false, status: 404, error: "Usuario no encontrado." };

  if (actorUserId === numId) {
    return { ok: false, status: 400, error: "No puedes eliminar tu propio usuario activo." };
  }

  const activeAdmins = usersCache.filter((u) => u.role === "admin" && u.active && u.id !== numId);
  if (target.role === "admin" && target.active && activeAdmins.length === 0) {
    return { ok: false, status: 400, error: "No se puede eliminar el último administrador activo." };
  }

  const releasedUid = target.rfid_uid || null;
  const { error } = await getSupabase().from("users").delete().eq("id", numId);
  if (error) throw new Error(`[Supabase deleteUser] ${error.message}`);

  await refreshUsersCache();
  return { ok: true, releasedUid };
}

// ============================================================================
// OPERACIONES DE DISPOSITIVOS ESP32 APROBADOS (public.approved_devices)
// ============================================================================
function getApprovedDevice(deviceId) {
  return approvedDevicesCache.get(deviceId) || null;
}

function listApprovedDevices() {
  return Array.from(approvedDevicesCache.values());
}

async function upsertApprovedDevice({ deviceId, deviceName, approvedBy = "App" }) {
  const existing = approvedDevicesCache.get(deviceId);
  const row = {
    device_id: deviceId,
    device_name: deviceName,
    approved_by: existing?.approvedBy || approvedBy,
    approved_at: existing?.approvedAt || new Date().toISOString()
  };

  const { data, error } = await getSupabase()
    .from("approved_devices")
    .upsert(row, { onConflict: "device_id" })
    .select("*")
    .single();

  if (error) throw new Error(`[Supabase upsertApprovedDevice] ${error.message}`);

  const mapped = mapDeviceRow(data);
  approvedDevicesCache.set(mapped.deviceId, mapped);
  return mapped;
}

async function removeApprovedDevice(deviceId) {
  const existing = approvedDevicesCache.get(deviceId);
  if (!existing) return null;

  const { error } = await getSupabase()
    .from("approved_devices")
    .delete()
    .eq("device_id", deviceId);

  if (error) throw new Error(`[Supabase removeApprovedDevice] ${error.message}`);

  approvedDevicesCache.delete(deviceId);
  return existing;
}

// ============================================================================
// OPERACIONES DE HISTORIAL DE ACCESOS (public.access_logs)
// ============================================================================
function getRecentLogs(limit = 15) {
  return recentLogsCache.slice(0, limit);
}

async function addAccessLog({
  level = "info",
  message,
  eventType = null,
  uid = null,
  userId = null,
  department = null,
  timestamp = new Date().toISOString()
}) {
  const normalizedLevel = ["info", "success", "warning", "danger"].includes(level) ? level : "info";
  const localEntry = {
    level: normalizedLevel,
    message: String(message || ""),
    eventType,
    uid,
    userId,
    department,
    timestamp
  };

  recentLogsCache.unshift(localEntry);
  if (recentLogsCache.length > MAX_RECENT_LOGS) {
    recentLogsCache.length = MAX_RECENT_LOGS;
  }

  try {
    const { data, error } = await getSupabase()
      .from("access_logs")
      .insert({
        level: normalizedLevel,
        message: localEntry.message,
        event_type: eventType,
        uid,
        user_id: userId,
        department,
        created_at: timestamp
      })
      .select("*")
      .single();

    if (error) {
      console.error("[Supabase access_logs] Error guardando log:", error.message);
      return localEntry;
    }

    const saved = mapLogRow(data);
    localEntry.id = saved.id;
    return saved;
  } catch (err) {
    console.error("[Supabase access_logs] Excepción guardando log:", err.message);
    return localEntry;
  }
}

module.exports = {
  VALID_ROLES,
  VALID_DEPARTMENTS,
  DEPT_LABELS,
  DEPT_FULL_LABELS,
  normalizeUid,
  formatDepartmentLabel,
  initDatabase,
  listUsers,
  getCachedUserById,
  getUserById,
  findActiveUserByRfidUid,
  getActiveAuthorizedUids,
  verifyCredentials,
  createUser,
  updateUser,
  releaseUserRfid,
  deleteUser,
  getApprovedDevice,
  listApprovedDevices,
  upsertApprovedDevice,
  removeApprovedDevice,
  getRecentLogs,
  addAccessLog
};
