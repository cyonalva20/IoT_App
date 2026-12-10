const fs = require("fs");
const http = require("http");
const path = require("path");
const crypto = require("crypto");
const express = require("express");
const { WebSocketServer, WebSocket } = require("ws");
const db = require("./db");

const PORT = process.env.PORT || 3000;
const DEVICES_FILE = process.env.DATA_DIR
  ? path.join(process.env.DATA_DIR, "devices.json")
  : path.join(__dirname, "devices.json");

// Inicializar base de datos persistente y seed inicial
db.loadDatabase();

// Sesiones activas: token -> { userId, createdAt }
const sessions = new Map();

// Último UID denegado escaneado en el lector RFID (asistente de captura rápida)
let lastDeniedRfid = {
  uid: null,
  timestamp: null
};

// Historial reciente de eventos en memoria
const recentEvents = [];
const MAX_RECENT_EVENTS = 25;

function pushRecentEvent(eventPayload) {
  recentEvents.unshift(eventPayload);
  if (recentEvents.length > MAX_RECENT_EVENTS) {
    recentEvents.length = MAX_RECENT_EVENTS;
  }
}

// Cargar dispositivos aprobados desde disco (persiste entre reinicios)
function loadApprovedDevices() {
  try {
    if (fs.existsSync(DEVICES_FILE)) {
      return JSON.parse(fs.readFileSync(DEVICES_FILE, "utf8"));
    }
  } catch (err) {
    console.error("[Devices] Error leyendo devices.json:", err.message);
  }
  return {};
}

function saveApprovedDevices(data) {
  try {
    const dir = path.dirname(DEVICES_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(DEVICES_FILE, JSON.stringify(data, null, 2));
  } catch (err) {
    console.error("[Devices] Error guardando devices.json:", err.message);
  }
}

const approvedDevices = loadApprovedDevices(); // { deviceId: { deviceId, deviceName, approvedAt } }
const pendingEsp32Sockets = new Map();       // deviceId -> { ws, deviceId, deviceName, ip, connectedAt }

const buildingState = {
  lights: {
    dpto1: { sala: false, dormitorio: false, bano: false },
    dpto2: { sala: false, dormitorio: false, bano: false },
    dpto3: { sala: false, dormitorio: false, bano: false },
    escaleras: false
  },
  actuators: {
    cocheraOpen: false,
    cerrojoUnlocked: false
  },
  security: {
    doorOpen: false,
    intruderAlert: false,
    lastAccessMessage: "Sistema en espera",
    lastAccessTime: null
  },
  devices: {
    esp32Online: false,
    activeDeviceName: null,
    activeDeviceId: null,
    camIp: process.env.ESP32_CAM_IP || "",
    pending: [],
    approved: Object.values(approvedDevices)
  }
};

function getSessionUser(token) {
  if (!token) return null;
  const session = sessions.get(token);
  if (!session) return null;
  const user = db.getUserById(session.userId);
  if (!user || !user.active) {
    sessions.delete(token);
    return null;
  }
  return user;
}

function toClientUser(user) {
  return {
    id: user.id,
    name: user.name,
    username: user.username,
    role: user.role,
    department: user.department,
    dept: user.department || "all",
    label: user.name,
    active: user.active
  };
}

function formatActorLabel(user) {
  if (user.role === "admin") return `${user.name} (Admin)`;
  return `${user.name} (${db.formatDepartmentLabel(user.department)})`;
}

function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const user = getSessionUser(token);
  if (!user) {
    return res.status(401).json({ error: "Sesión inválida o expirada" });
  }
  req.authToken = token;
  req.user = user;
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== "admin") {
    console.warn(`[RBAC] Acceso REST denegado a ruta admin para usuario "${req.user?.username || "desconocido"}"`);
    return res.status(403).json({ error: "Acceso denegado: se requiere rol de administrador" });
  }
  next();
}

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "..", "frontend")));

// ============================================================================
// ENDPOINTS DE AUTENTICACIÓN
// ============================================================================
app.post("/api/login", (req, res) => {
  const { username, pin, password } = req.body || {};
  const credential = pin !== undefined ? pin : password;
  const check = db.verifyCredentials(username, credential);

  if (!check.ok) {
    if (check.reason === "inactive") {
      return res.status(403).json({ error: "Usuario desactivado. Contacta al administrador." });
    }
    return res.status(401).json({ error: "Usuario o PIN/contraseña incorrecto" });
  }

  const token = crypto.randomBytes(24).toString("hex");
  sessions.set(token, {
    userId: check.user.id,
    createdAt: new Date().toISOString()
  });

  return res.json({ token, user: toClientUser(check.user) });
});

app.get("/api/me", requireAuth, (req, res) => {
  res.json({ user: toClientUser(req.user) });
});

app.post("/api/logout", (req, res) => {
  const token = req.headers.authorization?.replace("Bearer ", "").trim();
  if (token) sessions.delete(token);
  res.json({ ok: true });
});

// ============================================================================
// ENDPOINTS PÚBLICOS DE VINCULACIÓN ESP32 (Asistente inicial)
// ============================================================================
app.get("/api/pairing/status", (_req, res) => {
  syncPendingList();
  res.json({
    esp32Online: buildingState.devices.esp32Online,
    activeDeviceName: buildingState.devices.activeDeviceName,
    activeDeviceId: buildingState.devices.activeDeviceId,
    pending: buildingState.devices.pending
  });
});

app.post("/api/pairing/approve", (req, res) => {
  const { deviceId } = req.body || {};
  const result = approvePendingDevice(deviceId, "Asistente de Vinculación");
  if (!result.ok) {
    return res.status(404).json({ error: result.error });
  }
  return res.json({ ok: true });
});

app.post("/api/pairing/reject", (req, res) => {
  const { deviceId } = req.body || {};
  rejectPendingDevice(deviceId);
  return res.json({ ok: true });
});

// ============================================================================
// ENDPOINTS REST DE ADMINISTRACIÓN (Solo role === 'admin')
// ============================================================================
app.get("/api/admin/users", requireAuth, requireAdmin, (_req, res) => {
  res.json({
    users: db.listUsers(),
    lastDeniedUid: lastDeniedRfid.uid,
    lastDeniedAt: lastDeniedRfid.timestamp,
    esp32Online: buildingState.devices.esp32Online
  });
});

app.post("/api/admin/users", requireAuth, requireAdmin, (req, res) => {
  const result = db.createUser(req.body || {});
  if (!result.ok) {
    return res.status(result.status || 400).json({ error: result.error });
  }

  if (lastDeniedRfid.uid && result.user.rfid_uid === lastDeniedRfid.uid) {
    lastDeniedRfid = { uid: null, timestamp: null };
  }

  syncRfidToEsp32();
  broadcastToClients();
  broadcastEventToClients({
    level: "success",
    message: result.user.rfid_uid
      ? `Admin registró a ${result.user.name} (${db.formatDepartmentLabel(result.user.department)}) con RFID [${result.user.rfid_uid}]`
      : `Admin creó usuario: ${result.user.name} (${result.user.username})`,
    timestamp: new Date().toISOString()
  });

  return res.status(201).json({ user: result.user });
});

app.put("/api/admin/users/:id", requireAuth, requireAdmin, (req, res) => {
  const result = db.updateUser(req.params.id, req.body || {}, req.user.id);
  if (!result.ok) {
    return res.status(result.status || 400).json({ error: result.error });
  }

  if (lastDeniedRfid.uid && result.user.rfid_uid === lastDeniedRfid.uid) {
    lastDeniedRfid = { uid: null, timestamp: null };
  }

  enforceSessionsForUser(result.user.id);
  syncRfidToEsp32();
  broadcastToClients();

  return res.json({ user: result.user });
});

app.post("/api/admin/users/:id/release-rfid", requireAuth, requireAdmin, (req, res) => {
  const result = db.releaseUserRfid(req.params.id);
  if (!result.ok) {
    return res.status(result.status || 400).json({ error: result.error });
  }

  syncRfidToEsp32();
  broadcastToClients();

  if (result.releasedUid) {
    broadcastEventToClients({
      level: "info",
      message: `Llave RFID [${result.releasedUid}] liberada de ${result.user.name}`,
      timestamp: new Date().toISOString()
    });
  }

  return res.json({ user: result.user, releasedUid: result.releasedUid });
});

app.delete("/api/admin/users/:id", requireAuth, requireAdmin, (req, res) => {
  const targetId = Number(req.params.id);
  const existing = db.getUserById(targetId);
  const result = db.deleteUser(targetId, req.user.id);
  if (!result.ok) {
    return res.status(result.status || 400).json({ error: result.error });
  }

  enforceSessionsForUser(targetId);
  syncRfidToEsp32();
  broadcastToClients();

  if (existing) {
    broadcastEventToClients({
      level: "warning",
      message: result.releasedUid
        ? `Admin eliminó a "${existing.name}" (RFID [${result.releasedUid}] liberada)`
        : `Admin eliminó usuario "${existing.name}"`,
      timestamp: new Date().toISOString()
    });
  }

  return res.json({ ok: true, releasedUid: result.releasedUid });
});

app.get("/api/admin/rfid/last-scanned", requireAuth, requireAdmin, (_req, res) => {
  res.json({
    lastDeniedUid: lastDeniedRfid.uid,
    lastDeniedAt: lastDeniedRfid.timestamp
  });
});

app.post("/api/admin/rfid/sync", requireAuth, requireAdmin, (_req, res) => {
  const synced = syncRfidToEsp32();
  res.json({
    ok: true,
    sentToEsp32: synced,
    count: db.getActiveAuthorizedUids().length
  });
});

app.get("*", (_req, res) => {
  res.sendFile(path.join(__dirname, "..", "frontend", "index.html"));
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

let esp32Socket = null;
const clientSockets = new Map(); // ws -> { token, userId }

function syncPendingList() {
  buildingState.devices.pending = Array.from(pendingEsp32Sockets.values()).map((d) => ({
    deviceId: d.deviceId,
    deviceName: d.deviceName,
    ip: d.ip,
    connectedAt: d.connectedAt
  }));
  buildingState.devices.approved = Object.values(approvedDevices);
}

function filterStateForUser(user) {
  const allowedLights = {
    escaleras: buildingState.lights.escaleras
  };

  if (user.role === "admin") {
    allowedLights.dpto1 = { ...buildingState.lights.dpto1 };
    allowedLights.dpto2 = { ...buildingState.lights.dpto2 };
    allowedLights.dpto3 = { ...buildingState.lights.dpto3 };
  } else if (user.department && buildingState.lights[user.department]) {
    allowedLights[user.department] = { ...buildingState.lights[user.department] };
  }

  const devicesPayload =
    user.role === "admin"
      ? { ...buildingState.devices }
      : {
          esp32Online: buildingState.devices.esp32Online,
          activeDeviceName: buildingState.devices.activeDeviceName,
          activeDeviceId: null,
          camIp: buildingState.devices.camIp,
          pending: [],
          approved: []
        };

  const payload = {
    type: "state",
    user: toClientUser(user),
    state: {
      lights: allowedLights,
      actuators: { ...buildingState.actuators },
      security: { ...buildingState.security },
      devices: devicesPayload,
      recentEvents: recentEvents.slice(0, 15)
    }
  };

  if (user.role === "admin") {
    payload.state.adminMeta = {
      lastDeniedUid: lastDeniedRfid.uid,
      lastDeniedAt: lastDeniedRfid.timestamp,
      authorizedUidsCount: db.getActiveAuthorizedUids().length
    };
  }

  return payload;
}

function enforceSessionsForUser(userId) {
  const freshUser = db.getUserById(userId);
  if (!freshUser || !freshUser.active) {
    for (const [token, session] of sessions.entries()) {
      if (session.userId === userId) {
        sessions.delete(token);
      }
    }
    for (const [ws, meta] of clientSockets.entries()) {
      if (meta.userId === userId) {
        clientSockets.delete(ws);
        if (ws.readyState === WebSocket.OPEN) {
          ws.close(4001, "Usuario desactivado o eliminado");
        }
      }
    }
  }
}

function broadcastToClients() {
  syncPendingList();
  for (const [ws, meta] of clientSockets.entries()) {
    const user = getSessionUser(meta.token);
    if (!user) {
      clientSockets.delete(ws);
      if (ws.readyState === WebSocket.OPEN) {
        ws.close(4001, "Sesión inválida o usuario desactivado");
      }
      continue;
    }
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(filterStateForUser(user)));
    }
  }
}

function broadcastEventToClients(eventPayload, { onlyAdmin = false } = {}) {
  if (!onlyAdmin) {
    pushRecentEvent(eventPayload);
  }
  const msg = JSON.stringify({ type: "event", ...eventPayload });
  for (const [ws, meta] of clientSockets.entries()) {
    if (ws.readyState !== WebSocket.OPEN) continue;
    if (onlyAdmin) {
      const user = getSessionUser(meta.token);
      if (!user || user.role !== "admin") continue;
    }
    ws.send(msg);
  }
}

function sendToEsp32(payload) {
  if (esp32Socket && esp32Socket.readyState === WebSocket.OPEN) {
    esp32Socket.send(JSON.stringify(payload));
    return true;
  }
  return false;
}

function syncRfidToEsp32() {
  const uids = db.getActiveAuthorizedUids();
  const sent = sendToEsp32({
    type: "sync_rfid",
    uids
  });
  if (sent) {
    console.log(`[RFID] Sincronizadas ${uids.length} tarjetas autorizadas al ESP32`);
  }
  return sent;
}

function activateApprovedEsp32(ws, deviceId, deviceName) {
  if (esp32Socket && esp32Socket !== ws && esp32Socket.readyState === WebSocket.OPEN) {
    esp32Socket.close(4002, "Replaced by newer connection");
  }

  esp32Socket = ws;
  buildingState.devices.esp32Online = true;
  buildingState.devices.activeDeviceId = deviceId;
  buildingState.devices.activeDeviceName = deviceName;

  console.log(`[WS] ESP32 Autorizado conectado: ${deviceName} (${deviceId})`);

  sendToEsp32({
    type: "sync",
    lights: buildingState.lights,
    actuators: buildingState.actuators
  });

  // Sincronizar inmediatamente la lista de UIDs RFID desde la base de datos
  syncRfidToEsp32();

  broadcastToClients();
  broadcastEventToClients({
    level: "success",
    message: `ESP32 "${deviceName}" conectado y sincronizado`,
    timestamp: new Date().toISOString()
  });

  ws.on("message", (raw) => {
    try {
      const msg = JSON.parse(raw.toString());
      handleEsp32Message(msg);
    } catch (err) {
      console.error("[ESP32] JSON inválido:", err.message);
    }
  });

  ws.on("close", () => {
    if (esp32Socket === ws) {
      esp32Socket = null;
      buildingState.devices.esp32Online = false;
      buildingState.devices.activeDeviceId = null;
      buildingState.devices.activeDeviceName = null;
      console.log(`[WS] ESP32 desconectado: ${deviceName}`);
      broadcastToClients();
    }
  });
}

wss.on("connection", (ws, req) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const clientType = url.searchParams.get("client");
  const token = url.searchParams.get("token");

  // Conexión del ESP32 Principal (con flujo de aprobación por nombre)
  if (clientType === "esp32") {
    const deviceId = (url.searchParams.get("deviceId") || "esp32-default").trim();
    const deviceName = (url.searchParams.get("deviceName") || "SmartTower-ESP32").trim();
    const ip = req.headers["x-forwarded-for"] || req.socket.remoteAddress || "";

    // Si ya está aprobado, activar de inmediato
    if (approvedDevices[deviceId]) {
      approvedDevices[deviceId].deviceName = deviceName;
      saveApprovedDevices(approvedDevices);
      activateApprovedEsp32(ws, deviceId, deviceName);
      return;
    }

    // Si es nuevo, ponerlo en espera de aprobación en la app
    console.log(`[WS] Nuevo ESP32 pendiente de aprobación: ${deviceName} (${deviceId})`);
    pendingEsp32Sockets.set(deviceId, {
      ws,
      deviceId,
      deviceName,
      ip: String(ip).replace("::ffff:", ""),
      connectedAt: new Date().toISOString()
    });

    ws.send(JSON.stringify({ type: "pending_approval", message: "Esperando aprobación en la App" }));
    broadcastToClients();
    broadcastEventToClients({
      level: "warning",
      message: `Nuevo ESP32 detectado: "${deviceName}". Esperando permiso en la App.`,
      timestamp: new Date().toISOString()
    });

    ws.on("close", () => {
      if (pendingEsp32Sockets.has(deviceId) && pendingEsp32Sockets.get(deviceId).ws === ws) {
        pendingEsp32Sockets.delete(deviceId);
        broadcastToClients();
      }
    });
    return;
  }

  // Conexión de cliente Web / PWA
  const user = getSessionUser(token);
  if (!user) {
    ws.close(4001, "Sesión inválida o expirada");
    return;
  }

  const meta = { token, userId: user.id };
  clientSockets.set(ws, meta);
  syncPendingList();
  ws.send(JSON.stringify(filterStateForUser(user)));

  ws.on("message", (raw) => {
    try {
      const msg = JSON.parse(raw.toString());
      handleClientCommand(ws, meta, msg);
    } catch {
      ws.send(JSON.stringify({ type: "error", message: "Comando JSON inválido" }));
    }
  });

  ws.on("close", () => {
    clientSockets.delete(ws);
  });
});

function enrichRfidAccessMessage(rawMessage, { eventType = "", explicitUid = "", updateDeniedCache = false } = {}) {
  const msgStr = String(rawMessage || "");
  const deniedMatch = msgStr.match(/Intento RFID denegado\s*\(([0-9A-Fa-f\s:-]+)\)/i);
  const grantedMatch = msgStr.match(/Acceso RFID concedido\s*\(([0-9A-Fa-f\s:-]+)\)/i);

  if (eventType === "rfid_denied" || deniedMatch) {
    const uid = db.normalizeUid(explicitUid || (deniedMatch ? deniedMatch[1] : ""));
    if (uid) {
      if (updateDeniedCache) {
        lastDeniedRfid = { uid, timestamp: new Date().toISOString() };
      }
      return `Intento RFID denegado (${uid})`;
    }
  }

  if (eventType === "rfid_granted" || grantedMatch) {
    const uid = db.normalizeUid(explicitUid || (grantedMatch ? grantedMatch[1] : ""));
    if (uid) {
      const owner = db.findActiveUserByRfidUid(uid);
      if (owner) {
        const deptLabel = db.formatDepartmentLabel(owner.department);
        return `Acceso RFID concedido: ${owner.name} (${deptLabel}) [${uid}]`;
      }
      return `Acceso RFID concedido: Tarjeta de respaldo [${uid}]`;
    }
  }

  return msgStr;
}

function handleEsp32Message(msg) {
  if (msg.type === "esp32_state") {
    if (msg.lights) {
      for (const dpto of ["dpto1", "dpto2", "dpto3"]) {
        if (msg.lights[dpto]) {
          buildingState.lights[dpto] = { ...buildingState.lights[dpto], ...msg.lights[dpto] };
        }
      }
      if (typeof msg.lights.escaleras === "boolean") {
        buildingState.lights.escaleras = msg.lights.escaleras;
      }
    }
    if (msg.actuators) {
      if (typeof msg.actuators.cocheraOpen === "boolean") {
        buildingState.actuators.cocheraOpen = msg.actuators.cocheraOpen;
      }
      if (typeof msg.actuators.cerrojoUnlocked === "boolean") {
        buildingState.actuators.cerrojoUnlocked = msg.actuators.cerrojoUnlocked;
      }
    }
    if (msg.security) {
      if (typeof msg.security.doorOpen === "boolean") {
        buildingState.security.doorOpen = msg.security.doorOpen;
      }
      if (typeof msg.security.intruderAlert === "boolean") {
        buildingState.security.intruderAlert = msg.security.intruderAlert;
      }
      if (msg.security.lastAccessMessage) {
        const enriched = enrichRfidAccessMessage(msg.security.lastAccessMessage, {
          updateDeniedCache: false
        });
        buildingState.security.lastAccessMessage = enriched;
        buildingState.security.lastAccessTime = new Date().toISOString();
      }
    }
    broadcastToClients();
  } else if (msg.type === "esp32_event") {
    const enrichedMessage = enrichRfidAccessMessage(msg.message || "Evento del edificio", {
      eventType: msg.eventType || "",
      explicitUid: msg.uid || "",
      updateDeniedCache: true
    });

    buildingState.security.lastAccessMessage = enrichedMessage;
    buildingState.security.lastAccessTime = new Date().toISOString();

    if (typeof msg.intruderAlert === "boolean") {
      buildingState.security.intruderAlert = msg.intruderAlert;
    }
    if (typeof msg.doorOpen === "boolean") {
      buildingState.security.doorOpen = msg.doorOpen;
    }

    broadcastToClients();
    broadcastEventToClients({
      level: msg.level || "info",
      message: enrichedMessage,
      timestamp: buildingState.security.lastAccessTime
    });
  }
}

function approvePendingDevice(deviceId, actorLabel) {
  const pending = pendingEsp32Sockets.get(deviceId);
  if (!pending) {
    return { ok: false, error: "El dispositivo ya no está conectado" };
  }
  pendingEsp32Sockets.delete(deviceId);
  approvedDevices[deviceId] = {
    deviceId: pending.deviceId,
    deviceName: pending.deviceName,
    approvedBy: actorLabel,
    approvedAt: new Date().toISOString()
  };
  saveApprovedDevices(approvedDevices);
  activateApprovedEsp32(pending.ws, pending.deviceId, pending.deviceName);
  return { ok: true };
}

function rejectPendingDevice(deviceId) {
  const pending = pendingEsp32Sockets.get(deviceId);
  if (pending) {
    pendingEsp32Sockets.delete(deviceId);
    pending.ws.close(4003, "Rejected by user");
    broadcastToClients();
    broadcastEventToClients({
      level: "warning",
      message: `Conexión rechazada para "${pending.deviceName}"`,
      timestamp: new Date().toISOString()
    });
  }
}

function handleClientCommand(ws, meta, msg) {
  if (msg.type !== "command") return;
  const user = getSessionUser(meta.token);
  if (!user) {
    ws.close(4001, "Sesión inválida o expirada");
    return;
  }

  const { action } = msg;
  const actorLabel = formatActorLabel(user);

  // Gestión de dispositivos ESP32 (Solo Admin)
  if (action === "approve_device" || action === "reject_device" || action === "revoke_device") {
    if (user.role !== "admin") {
      console.warn(`[RBAC WARNING] Usuario "${user.username}" intentó ejecutar acción administrativa "${action}"`);
      ws.send(JSON.stringify({
        type: "error",
        message: "Acceso denegado: solo el administrador puede gestionar dispositivos ESP32"
      }));
      return;
    }

    if (action === "approve_device") {
      const result = approvePendingDevice(msg.deviceId, actorLabel);
      if (!result.ok) {
        ws.send(JSON.stringify({ type: "error", message: result.error }));
      }
      return;
    }

    if (action === "reject_device") {
      rejectPendingDevice(msg.deviceId);
      return;
    }

    if (action === "revoke_device") {
      const { deviceId } = msg;
      if (approvedDevices[deviceId]) {
        const name = approvedDevices[deviceId].deviceName;
        delete approvedDevices[deviceId];
        saveApprovedDevices(approvedDevices);
        if (buildingState.devices.activeDeviceId === deviceId && esp32Socket) {
          esp32Socket.close(4003, "Access revoked");
        }
        broadcastToClients();
        broadcastEventToClients({
          level: "warning",
          message: `Permiso revocado para "${name}" por ${actorLabel}`,
          timestamp: new Date().toISOString()
        });
      }
      return;
    }
  }

  // Control de luces (RBAC estricto por departamento)
  if (action === "set_light") {
    const { dept, room, state } = msg;
    const desired = Boolean(state);

    if (dept === "common" && room === "escaleras") {
      buildingState.lights.escaleras = desired;
      sendToEsp32({ type: "cmd", action: "set_light", dept: "common", room: "escaleras", state: desired });
      broadcastToClients();
      return;
    }

    if (!["dpto1", "dpto2", "dpto3"].includes(dept) || !["sala", "dormitorio", "bano"].includes(room)) {
      ws.send(JSON.stringify({ type: "error", message: "Canal de luz inválido" }));
      return;
    }

    if (user.role !== "admin" && user.department !== dept) {
      console.warn(
        `[RBAC WARNING] Bloqueado set_light de "${user.username}" (rol=${user.role}, dpto=${user.department}) hacia "${dept}.${room}"`
      );
      ws.send(JSON.stringify({
        type: "error",
        message: `Acceso denegado: tu sesión (${db.formatDepartmentLabel(user.department)}) no tiene permiso para controlar ${db.formatDepartmentLabel(dept)}`
      }));
      const unauthorizedEvent = {
        level: "danger",
        message: `Intento no autorizado bloqueado: ${user.name} (${db.formatDepartmentLabel(user.department)}) intentó accionar ${db.formatDepartmentLabel(dept)}`,
        timestamp: new Date().toISOString()
      };
      pushRecentEvent(unauthorizedEvent);
      broadcastEventToClients(unauthorizedEvent, { onlyAdmin: true });
      return;
    }

    buildingState.lights[dept][room] = desired;
    sendToEsp32({ type: "cmd", action: "set_light", dept, room, state: desired });
    broadcastToClients();
    return;
  }

  // Áreas comunes permitidas para residentes y admin
  if (action === "set_cochera") {
    const desired = Boolean(msg.state);
    buildingState.actuators.cocheraOpen = desired;
    sendToEsp32({ type: "cmd", action: "set_cochera", state: desired });
    broadcastToClients();
    broadcastEventToClients({
      level: "info",
      message: `${actorLabel} ${desired ? "abrió" : "cerró"} la cochera`,
      timestamp: new Date().toISOString()
    });
    return;
  }

  if (action === "set_cerrojo") {
    const desired = Boolean(msg.state);
    buildingState.actuators.cerrojoUnlocked = desired;
    sendToEsp32({ type: "cmd", action: "set_cerrojo", state: desired, actor: actorLabel });
    broadcastToClients();
    broadcastEventToClients({
      level: "info",
      message: `${actorLabel} ${desired ? "desbloqueó" : "bloqueó"} la puerta principal`,
      timestamp: new Date().toISOString()
    });
    return;
  }

  if (action === "silence_alarm") {
    buildingState.security.intruderAlert = false;
    buildingState.security.lastAccessMessage = `Alarma silenciada por ${actorLabel}`;
    buildingState.security.lastAccessTime = new Date().toISOString();
    sendToEsp32({ type: "cmd", action: "silence_alarm", actor: actorLabel });
    broadcastToClients();
    broadcastEventToClients({
      level: "warning",
      message: buildingState.security.lastAccessMessage,
      timestamp: buildingState.security.lastAccessTime
    });
    return;
  }

  // Configuración de IP de cámara del sistema (Solo Admin)
  if (action === "set_cam_ip") {
    if (user.role !== "admin") {
      console.warn(`[RBAC WARNING] Usuario "${user.username}" intentó cambiar camIp`);
      ws.send(JSON.stringify({
        type: "error",
        message: "Acceso denegado: solo el administrador puede modificar la IP de cámara del sistema"
      }));
      return;
    }
    buildingState.devices.camIp = String(msg.camIp || "").trim();
    broadcastToClients();
  }
}

server.listen(PORT, "0.0.0.0", () => {
  console.log(`==================================================`);
  console.log(` SmartTower IoT Server ejecutándose en puerto ${PORT}`);
  console.log(` Base de datos: ${db.DB_FILE}`);
  console.log(`==================================================`);
});
