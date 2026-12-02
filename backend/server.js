const http = require("http");
const path = require("path");
const crypto = require("crypto");
const express = require("express");
const { WebSocketServer, WebSocket } = require("ws");

const PORT = process.env.PORT || 3000;
const ESP32_SHARED_SECRET = process.env.ESP32_SECRET || "smartbuilding-esp32-key";

// Usuarios registrados (en producción usar hash + DB)
const USERS = {
  dpto1: { username: "dpto1", pin: "1111", role: "owner", dept: "dpto1", label: "Dueño Dpto 1" },
  dpto2: { username: "dpto2", pin: "2222", role: "owner", dept: "dpto2", label: "Dueño Dpto 2" },
  dpto3: { username: "dpto3", pin: "3333", role: "owner", dept: "dpto3", label: "Dueño Dpto 3" },
  admin: { username: "admin", pin: "0000", role: "admin", dept: "all",   label: "Administrador" }
};

// Sesiones activas: token -> user
const sessions = new Map();

// Estado canónico del edificio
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
    camIp: process.env.ESP32_CAM_IP || ""
  }
};

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "..", "frontend")));

// Endpoint de autenticación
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

// Fallback SPA
app.get("*", (_req, res) => {
  res.sendFile(path.join(__dirname, "..", "frontend", "index.html"));
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

let esp32Socket = null;
const clientSockets = new Map(); // ws -> sessionUser

/**
 * Filtra el estado del edificio según el rol del usuario.
 * Garantiza privacidad estricta entre departamentos.
 */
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

wss.on("connection", (ws, req) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const clientType = url.searchParams.get("client");
  const token = url.searchParams.get("token");

  // Conexión del ESP32 Principal
  if (clientType === "esp32") {
    if (token !== ESP32_SHARED_SECRET) {
      ws.close(4001, "Unauthorized ESP32");
      return;
    }

    esp32Socket = ws;
    buildingState.devices.esp32Online = true;
    console.log("[WS] ESP32 Principal conectado");
    broadcastToClients();

    // Enviar estado actual de luces/actuadores para sincronización inicial
    sendToEsp32({
      type: "sync",
      lights: buildingState.lights,
      actuators: buildingState.actuators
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
        console.log("[WS] ESP32 Principal desconectado");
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
  console.log(`[WS] Cliente conectado: ${user.username} (${user.label})`);
  ws.send(JSON.stringify(filterStateForUser(user)));

  ws.on("message", (raw) => {
    try {
      const msg = JSON.parse(raw.toString());
      handleClientCommand(ws, user, msg);
    } catch (err) {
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

function handleClientCommand(ws, user, msg) {
  if (msg.type !== "command") return;

  const { action } = msg;

  // 1. Control de luces (con RBAC estricto)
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

  // 2. Control de cochera (área común)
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

  // 3. Control de cerrojo puerta principal (área común)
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

  // 4. Silenciar / Restablecer alarma de intrusión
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

  // 5. Configurar IP de ESP32-CAM
  if (action === "set_cam_ip") {
    const ip = String(msg.camIp || "").trim();
    buildingState.devices.camIp = ip;
    broadcastToClients();
  }
}

server.listen(PORT, "0.0.0.0", () => {
  console.log(`==================================================`);
  console.log(` Smart Building IoT Server ejecutándose en:`);
  console.log(` http://localhost:${PORT}`);
  console.log(` WebSocket ESP32: ws://<TU_IP>:${PORT}/?client=esp32&token=${ESP32_SHARED_SECRET}`);
  console.log(`==================================================`);
});
