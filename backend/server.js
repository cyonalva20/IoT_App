const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });

const http = require("http");
const crypto = require("crypto");
const express = require("express");
const { WebSocketServer, WebSocket } = require("ws");
const db = require("./db");

const PORT = process.env.PORT || 3000;

// Sesiones activas: token -> { userId, createdAt }
const sessions = new Map();

// Último UID denegado escaneado en el lector RFID (asistente de captura rápida)
let lastDeniedRfid = {
  uid: null,
  timestamp: null
};

const pendingEsp32Sockets = new Map(); // deviceId -> { ws, deviceId, deviceName, ip, connectedAt }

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
    approved: []
  }
};

async function getSessionUser(token, { fresh = false } = {}) {
  if (!token) return null;
  const session = sessions.get(token);
  if (!session) return null;
  const user = fresh
    ? await db.getUserById(session.userId, { fresh: true })
    : db.getCachedUserById(session.userId);
  if (!user || !user.active) {
    sessions.delete(token);
    return null;
  }
  return user;
}

function getSessionUserSync(token) {
  if (!token) return null;
  const session = sessions.get(token);
  if (!session) return null;
  const user = db.getCachedUserById(session.userId);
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

async function requireAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization || "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    const user = await getSessionUser(token, { fresh: true });
    if (!user) {
      return res.status(401).json({ error: "Sesión inválida o expirada" });
    }
    req.authToken = token;
    req.user = user;
    next();
  } catch (err) {
    console.error("[Auth] Error validando sesión:", err.message);
    res.status(500).json({ error: "Error verificando sesión en Supabase" });
  }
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
app.post("/api/login", async (req, res) => {
  try {
    const { username, pin, password } = req.body || {};
    const credential = pin !== undefined ? pin : password;
    const check = await db.verifyCredentials(username, credential);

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
  } catch (err) {
    console.error("[Login] Error:", err.message);
    return res.status(500).json({ error: "Error consultando credenciales en Supabase" });
  }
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

app.post("/api/pairing/approve", async (req, res) => {
  try {
    const { deviceId } = req.body || {};
    const result = await approvePendingDevice(deviceId, "Asistente de Vinculación");
    if (!result.ok) {
      return res.status(404).json({ error: result.error });
    }
    return res.json({ ok: true });
  } catch (err) {
    console.error("[Pairing] Error aprobando dispositivo:", err.message);
    return res.status(500).json({ error: "Error guardando dispositivo en Supabase" });
  }
});

app.post("/api/pairing/reject", (req, res) => {
  const { deviceId } = req.body || {};
  rejectPendingDevice(deviceId);
  return res.json({ ok: true });
});

// ============================================================================
// ENDPOINTS REST DE ADMINISTRACIÓN (Solo role === 'admin')
// ============================================================================
app.get("/api/admin/users", requireAuth, requireAdmin, async (_req, res) => {
  try {
    const users = await db.listUsers();
    res.json({
      users,
      lastDeniedUid: lastDeniedRfid.uid,
      lastDeniedAt: lastDeniedRfid.timestamp,
      esp32Online: buildingState.devices.esp32Online
    });
  } catch (err) {
    console.error("[Admin] Error listando usuarios:", err.message);
    res.status(500).json({ error: "Error obteniendo usuarios desde Supabase" });
  }
});

app.post("/api/admin/users", requireAuth, requireAdmin, async (req, res) => {
  try {
    const result = await db.createUser(req.body || {});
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
      eventType: "admin_user_created",
      uid: result.user.rfid_uid,
      userId: result.user.id,
      department: result.user.department,
      timestamp: new Date().toISOString()
    });

    return res.status(201).json({ user: result.user });
  } catch (err) {
    console.error("[Admin] Error creando usuario:", err.message);
    return res.status(500).json({ error: "Error creando usuario en Supabase" });
  }
});

app.put("/api/admin/users/:id", requireAuth, requireAdmin, async (req, res) => {
  try {
    const result = await db.updateUser(req.params.id, req.body || {}, req.user.id);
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
  } catch (err) {
    console.error("[Admin] Error actualizando usuario:", err.message);
    return res.status(500).json({ error: "Error actualizando usuario en Supabase" });
  }
});

app.post("/api/admin/users/:id/release-rfid", requireAuth, requireAdmin, async (req, res) => {
  try {
    const result = await db.releaseUserRfid(req.params.id);
    if (!result.ok) {
      return res.status(result.status || 400).json({ error: result.error });
    }

    syncRfidToEsp32();
    broadcastToClients();

    if (result.releasedUid) {
      broadcastEventToClients({
        level: "info",
        message: `Llave RFID [${result.releasedUid}] liberada de ${result.user.name}`,
        eventType: "rfid_released",
        uid: result.releasedUid,
        userId: result.user.id,
        department: result.user.department,
        timestamp: new Date().toISOString()
      });
    }

    return res.json({ user: result.user, releasedUid: result.releasedUid });
  } catch (err) {
    console.error("[Admin] Error liberando RFID:", err.message);
    return res.status(500).json({ error: "Error liberando RFID en Supabase" });
  }
});

app.delete("/api/admin/users/:id", requireAuth, requireAdmin, async (req, res) => {
  try {
    const targetId = Number(req.params.id);
    const existing = db.getCachedUserById(targetId);
    const result = await db.deleteUser(targetId, req.user.id);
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
        eventType: "admin_user_deleted",
        uid: result.releasedUid,
        timestamp: new Date().toISOString()
      });
    }

    return res.json({ ok: true, releasedUid: result.releasedUid });
  } catch (err) {
    console.error("[Admin] Error eliminando usuario:", err.message);
    return res.status(500).json({ error: "Error eliminando usuario en Supabase" });
  }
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
  buildingState.devices.approved = db.listApprovedDevices();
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
      recentEvents: db.getRecentLogs(15)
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
  const freshUser = db.getCachedUserById(userId);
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
    const user = getSessionUserSync(meta.token);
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

function broadcastEventToClients(
  eventPayload,
  { onlyAdmin = false, persist = true } = {}
) {
  const timestamp = eventPayload.timestamp || new Date().toISOString();
  if (persist) {
    db.addAccessLog({
      level: eventPayload.level || "info",
      message: eventPayload.message || "Evento",
      eventType: eventPayload.eventType || null,
      uid: eventPayload.uid || null,
      userId: eventPayload.userId || null,
      department: eventPayload.department || null,
      timestamp
    }).catch(() => {});
  }

  const msg = JSON.stringify({
    type: "event",
    level: eventPayload.level || "info",
    message: eventPayload.message,
    timestamp
  });

  for (const [ws, meta] of clientSockets.entries()) {
    if (ws.readyState !== WebSocket.OPEN) continue;
    if (onlyAdmin) {
      const user = getSessionUserSync(meta.token);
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

  syncRfidToEsp32();

  broadcastToClients();
  broadcastEventToClients({
    level: "success",
    message: `ESP32 "${deviceName}" conectado y sincronizado`,
    eventType: "esp32_connected",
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

wss.on("connection", async (ws, req) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const clientType = url.searchParams.get("client");
    const token = url.searchParams.get("token");

    if (clientType === "esp32") {
      const deviceId = (url.searchParams.get("deviceId") || "esp32-default").trim();
      const deviceName = (url.searchParams.get("deviceName") || "SmartTower-ESP32").trim();
      const ip = req.headers["x-forwarded-for"] || req.socket.remoteAddress || "";

      const approved = db.getApprovedDevice(deviceId);
      if (approved) {
        if (approved.deviceName !== deviceName) {
          db.upsertApprovedDevice({ deviceId, deviceName, approvedBy: approved.approvedBy }).catch((err) =>
            console.error("[Devices] Error actualizando nombre ESP32:", err.message)
          );
        }
        activateApprovedEsp32(ws, deviceId, deviceName);
        return;
      }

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
        eventType: "esp32_pending",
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

    const user = await getSessionUser(token, { fresh: true });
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
  } catch (err) {
    console.error("[WS] Error en conexión:", err.message);
    ws.close(1011, "Error interno de servidor");
  }
});

function enrichRfidAccessEvent(rawMessage, { eventType = "", explicitUid = "", updateDeniedCache = false } = {}) {
  const msgStr = String(rawMessage || "");
  const deniedMatch = msgStr.match(/Intento RFID denegado\s*\(([0-9A-Fa-f\s:-]+)\)/i);
  const grantedMatch = msgStr.match(/Acceso RFID concedido\s*\(([0-9A-Fa-f\s:-]+)\)/i);

  if (eventType === "rfid_denied" || deniedMatch) {
    const uid = db.normalizeUid(explicitUid || (deniedMatch ? deniedMatch[1] : ""));
    if (uid) {
      if (updateDeniedCache) {
        lastDeniedRfid = { uid, timestamp: new Date().toISOString() };
      }
      return {
        message: `Intento RFID denegado (${uid})`,
        eventType: "rfid_denied",
        uid,
        userId: null,
        department: null
      };
    }
  }

  if (eventType === "rfid_granted" || grantedMatch) {
    const uid = db.normalizeUid(explicitUid || (grantedMatch ? grantedMatch[1] : ""));
    if (uid) {
      const owner = db.findActiveUserByRfidUid(uid);
      if (owner) {
        const deptLabel = db.formatDepartmentLabel(owner.department);
        return {
          message: `Acceso RFID concedido: ${owner.name} (${deptLabel}) [${uid}]`,
          eventType: "rfid_granted",
          uid,
          userId: owner.id,
          department: owner.department
        };
      }
      return {
        message: `Acceso RFID concedido: Tarjeta de respaldo [${uid}]`,
        eventType: "rfid_granted",
        uid,
        userId: null,
        department: null
      };
    }
  }

  return {
    message: msgStr,
    eventType: eventType || null,
    uid: explicitUid || null,
    userId: null,
    department: null
  };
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
        const enriched = enrichRfidAccessEvent(msg.security.lastAccessMessage, {
          updateDeniedCache: false
        });
        buildingState.security.lastAccessMessage = enriched.message;
        buildingState.security.lastAccessTime = new Date().toISOString();
      }
    }
    broadcastToClients();
  } else if (msg.type === "esp32_event") {
    const enriched = enrichRfidAccessEvent(msg.message || "Evento del edificio", {
      eventType: msg.eventType || "",
      explicitUid: msg.uid || "",
      updateDeniedCache: true
    });

    const nowIso = new Date().toISOString();
    buildingState.security.lastAccessMessage = enriched.message;
    buildingState.security.lastAccessTime = nowIso;

    if (typeof msg.intruderAlert === "boolean") {
      buildingState.security.intruderAlert = msg.intruderAlert;
    }
    if (typeof msg.doorOpen === "boolean") {
      buildingState.security.doorOpen = msg.doorOpen;
    }

    broadcastToClients();
    broadcastEventToClients({
      level: msg.level || "info",
      message: enriched.message,
      eventType: enriched.eventType,
      uid: enriched.uid,
      userId: enriched.userId,
      department: enriched.department,
      timestamp: nowIso
    });
  }
}

async function approvePendingDevice(deviceId, actorLabel) {
  const pending = pendingEsp32Sockets.get(deviceId);
  if (!pending) {
    return { ok: false, error: "El dispositivo ya no está conectado" };
  }
  pendingEsp32Sockets.delete(deviceId);
  await db.upsertApprovedDevice({
    deviceId: pending.deviceId,
    deviceName: pending.deviceName,
    approvedBy: actorLabel
  });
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
      eventType: "esp32_rejected",
      timestamp: new Date().toISOString()
    });
  }
}

async function handleClientCommand(ws, meta, msg) {
  if (msg.type !== "command") return;
  const user = getSessionUserSync(meta.token);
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
      try {
        const result = await approvePendingDevice(msg.deviceId, actorLabel);
        if (!result.ok) {
          ws.send(JSON.stringify({ type: "error", message: result.error }));
        }
      } catch (err) {
        ws.send(JSON.stringify({ type: "error", message: "Error aprobando dispositivo en Supabase" }));
        console.error("[Devices]", err.message);
      }
      return;
    }

    if (action === "reject_device") {
      rejectPendingDevice(msg.deviceId);
      return;
    }

    if (action === "revoke_device") {
      try {
        const removed = await db.removeApprovedDevice(msg.deviceId);
        if (removed) {
          if (buildingState.devices.activeDeviceId === msg.deviceId && esp32Socket) {
            esp32Socket.close(4003, "Access revoked");
          }
          broadcastToClients();
          broadcastEventToClients({
            level: "warning",
            message: `Permiso revocado para "${removed.deviceName}" por ${actorLabel}`,
            eventType: "esp32_revoked",
            userId: user.id,
            timestamp: new Date().toISOString()
          });
        }
      } catch (err) {
        ws.send(JSON.stringify({ type: "error", message: "Error revocando dispositivo en Supabase" }));
        console.error("[Devices]", err.message);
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
      broadcastEventToClients(
        {
          level: "danger",
          message: `Intento no autorizado bloqueado: ${user.name} (${db.formatDepartmentLabel(user.department)}) intentó accionar ${db.formatDepartmentLabel(dept)}`,
          eventType: "rbac_blocked",
          userId: user.id,
          department: user.department,
          timestamp: new Date().toISOString()
        },
        { onlyAdmin: true, persist: true }
      );
      return;
    }

    buildingState.lights[dept][room] = desired;
    sendToEsp32({ type: "cmd", action: "set_light", dept, room, state: desired });
    broadcastToClients();
    return;
  }

  if (action === "set_cochera") {
    const desired = Boolean(msg.state);
    buildingState.actuators.cocheraOpen = desired;
    sendToEsp32({ type: "cmd", action: "set_cochera", state: desired });
    broadcastToClients();
    broadcastEventToClients({
      level: "info",
      message: `${actorLabel} ${desired ? "abrió" : "cerró"} la cochera`,
      eventType: "cochera",
      userId: user.id,
      department: user.department,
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
      eventType: "cerrojo",
      userId: user.id,
      department: user.department,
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
      eventType: "alarm_silenced",
      userId: user.id,
      department: user.department,
      timestamp: buildingState.security.lastAccessTime
    });
    return;
  }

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

async function startServer({ port = PORT, customSupabaseClient = null } = {}) {
  await db.initDatabase(customSupabaseClient);
  syncPendingList();

  return new Promise((resolve) => {
    server.listen(port, "0.0.0.0", () => {
      console.log(`==================================================`);
      console.log(` SmartTower IoT Server ejecutándose en puerto ${port}`);
      console.log(` Persistencia: 100% Supabase PostgreSQL`);
      console.log(`==================================================`);
      resolve(server);
    });
  });
}

if (require.main === module) {
  startServer().catch((err) => {
    console.error("[Startup Error]", err.message);
    process.exit(1);
  });
}

module.exports = { app, server, startServer };
