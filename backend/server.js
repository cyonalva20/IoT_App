const fs = require("fs");
const http = require("http");
const path = require("path");
const crypto = require("crypto");
const express = require("express");
const { WebSocketServer, WebSocket } = require("ws");

const PORT = process.env.PORT || 3000;
const DEVICES_FILE = path.join(__dirname, "devices.json");

// Usuarios registrados
const USERS = {
  dpto1: { username: "dpto1", pin: "1111", role: "owner", dept: "dpto1", label: "Dueño Dpto 1" },
  dpto2: { username: "dpto2", pin: "2222", role: "owner", dept: "dpto2", label: "Dueño Dpto 2" },
  dpto3: { username: "dpto3", pin: "3333", role: "owner", dept: "dpto3", label: "Dueño Dpto 3" },
  admin: { username: "admin", pin: "0000", role: "admin", dept: "all",   label: "Administrador" }
};

const sessions = new Map();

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

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "..", "frontend")));

app.post("/api/login", (req, res) => {
  const { username, pin } = req.body || {};
  const user = USERS[String(username || "").toLowerCase()];
  if (!user || user.pin !== String(pin || "")) {
    return res.status(401).json({ error: "Usuario o PIN incorrecto" });
  }

  const token = crypto.randomBytes(24).toString("hex");
  const sessionUser = {
    username: user.username,
    role: user.role,
    dept: user.dept,
    label: user.label
  };
  sessions.set(token, sessionUser);

  return res.json({ token, user: sessionUser });
});

app.post("/api/logout", (req, res) => {
  const token = req.headers.authorization?.replace("Bearer ", "");
  if (token) sessions.delete(token);
  res.json({ ok: true });
});

// Endpoints públicos para la pantalla guiada de vinculación ESP32 (no exponen datos privados de dptos)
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

app.get("*", (_req, res) => {
  res.sendFile(path.join(__dirname, "..", "frontend", "index.html"));
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

let esp32Socket = null;
const clientSockets = new Map();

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
  } else if (buildingState.lights[user.dept]) {
    allowedLights[user.dept] = { ...buildingState.lights[user.dept] };
  }

  return {
    type: "state",
    state: {
      lights: allowedLights,
      actuators: { ...buildingState.actuators },
      security: { ...buildingState.security },
      devices: { ...buildingState.devices }
    }
  };
}

function broadcastToClients() {
  syncPendingList();
  for (const [ws, user] of clientSockets.entries()) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(filterStateForUser(user)));
    }
  }
}

function broadcastEventToClients(eventPayload) {
  const msg = JSON.stringify({ type: "event", ...eventPayload });
  for (const [ws] of clientSockets.entries()) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(msg);
    }
  }
}

function sendToEsp32(payload) {
  if (esp32Socket && esp32Socket.readyState === WebSocket.OPEN) {
    esp32Socket.send(JSON.stringify(payload));
    return true;
  }
  return false;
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

  broadcastToClients();
  broadcastEventToClients({
    level: "success",
    message: `ESP32 "${deviceName}" conectado y autorizado`,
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
  const user = sessions.get(token);
  if (!user) {
    ws.close(4001, "Sesión inválida o expirada");
    return;
  }

  clientSockets.set(ws, user);
  syncPendingList();
  ws.send(JSON.stringify(filterStateForUser(user)));

  ws.on("message", (raw) => {
    try {
      const msg = JSON.parse(raw.toString());
      handleClientCommand(ws, user, msg);
    } catch {
      ws.send(JSON.stringify({ type: "error", message: "Comando JSON inválido" }));
    }
  });

  ws.on("close", () => {
    clientSockets.delete(ws);
  });
});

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
        buildingState.security.lastAccessMessage = msg.security.lastAccessMessage;
        buildingState.security.lastAccessTime = new Date().toISOString();
      }
    }
    broadcastToClients();
  } else if (msg.type === "esp32_event") {
    if (msg.message) {
      buildingState.security.lastAccessMessage = msg.message;
      buildingState.security.lastAccessTime = new Date().toISOString();
    }
    if (typeof msg.intruderAlert === "boolean") {
      buildingState.security.intruderAlert = msg.intruderAlert;
    }
    if (typeof msg.doorOpen === "boolean") {
      buildingState.security.doorOpen = msg.doorOpen;
    }
    broadcastToClients();
    broadcastEventToClients({
      level: msg.level || "info",
      message: msg.message || "Evento del edificio",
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

function handleClientCommand(ws, user, msg) {
  if (msg.type !== "command") return;
  const { action } = msg;

  // Aprobar un ESP32 pendiente desde la App
  if (action === "approve_device") {
    const result = approvePendingDevice(msg.deviceId, user.label);
    if (!result.ok) {
      ws.send(JSON.stringify({ type: "error", message: result.error }));
    }
    return;
  }

  // Rechazar un ESP32 pendiente
  if (action === "reject_device") {
    rejectPendingDevice(msg.deviceId);
    return;
  }

  // Revocar permiso de un ESP32 aprobado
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
        message: `Permiso revocado para "${name}"`,
        timestamp: new Date().toISOString()
      });
    }
    return;
  }

  // Control de luces (RBAC estricto)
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

    if (user.role !== "admin" && user.dept !== dept) {
      ws.send(JSON.stringify({
        type: "error",
        message: "Acceso denegado: no tienes permiso para controlar otro departamento"
      }));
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
      message: `${user.label} ${desired ? "abrió" : "cerró"} la cochera`,
      timestamp: new Date().toISOString()
    });
    return;
  }

  if (action === "set_cerrojo") {
    const desired = Boolean(msg.state);
    buildingState.actuators.cerrojoUnlocked = desired;
    sendToEsp32({ type: "cmd", action: "set_cerrojo", state: desired, actor: user.label });
    broadcastToClients();
    broadcastEventToClients({
      level: "info",
      message: `${user.label} ${desired ? "desbloqueó" : "bloqueó"} la puerta principal`,
      timestamp: new Date().toISOString()
    });
    return;
  }

  if (action === "silence_alarm") {
    buildingState.security.intruderAlert = false;
    buildingState.security.lastAccessMessage = `Alarma silenciada por ${user.label}`;
    buildingState.security.lastAccessTime = new Date().toISOString();
    sendToEsp32({ type: "cmd", action: "silence_alarm", actor: user.label });
    broadcastToClients();
    broadcastEventToClients({
      level: "warning",
      message: buildingState.security.lastAccessMessage,
      timestamp: buildingState.security.lastAccessTime
    });
    return;
  }

  if (action === "set_cam_ip") {
    buildingState.devices.camIp = String(msg.camIp || "").trim();
    broadcastToClients();
  }
}

server.listen(PORT, "0.0.0.0", () => {
  console.log(`==================================================`);
  console.log(` SmartTower IoT Server ejecutándose en puerto ${PORT}`);
  console.log(`==================================================`);
});
