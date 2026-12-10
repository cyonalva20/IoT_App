(() => {
  // DOM Elements - Pairing Pre-screen & Login
  const pairingView = document.getElementById("pairing-view");
  const pairingHubBadge = document.getElementById("pairing-hub-badge");
  const pairingLiveBox = document.getElementById("pairing-live-box");
  const cfgHostVal = document.getElementById("cfg-host-val");
  const cfgPortVal = document.getElementById("cfg-port-val");
  const cfgSslVal = document.getElementById("cfg-ssl-val");
  const copyHostBtn = document.getElementById("copy-host-btn");
  const goToLoginBtn = document.getElementById("go-to-login-btn");
  const openPairingBtn = document.getElementById("open-pairing-btn");
  const loginHubBadge = document.getElementById("login-hub-badge");

  const loginView = document.getElementById("login-view");
  const dashboardView = document.getElementById("dashboard-view");
  const unitSelector = document.getElementById("unit-selector");
  const loginUsernameInput = document.getElementById("login-username");
  const loginPinInput = document.getElementById("login-pin-input");
  const pinIndicatorGroup = document.getElementById("pin-indicator-group");
  const loginError = document.getElementById("login-error");
  const signinBtn = document.getElementById("signin-btn");
  const passkeyBtn = document.getElementById("passkey-btn");
  const pinClearBtn = document.getElementById("pin-clear");
  const pinBackspaceBtn = document.getElementById("pin-backspace");

  // DOM Elements - Dashboard
  const wsPill = document.getElementById("ws-pill");
  const welcomeTitle = document.getElementById("welcome-title");
  const floorBadge = document.getElementById("floor-badge");
  const sessionRoleBadge = document.getElementById("session-role-badge");
  const espDotPing = document.getElementById("esp-dot-ping");
  const espStatusText = document.getElementById("esp-status-text");
  const espDeviceName = document.getElementById("esp-device-name");
  const pendingDevicesContainer = document.getElementById("pending-devices-container");
  const logoutBtn = document.getElementById("logout-btn");

  const intruderBanner = document.getElementById("intruder-banner");
  const btnSilenceAlarm = document.getElementById("btn-silence-alarm");
  const departmentsContainer = document.getElementById("departments-container");

  const toggleStairs = document.getElementById("toggle-stairs");
  const btnToggleGarage = document.getElementById("btn-toggle-garage");
  const badgeGarageStatus = document.getElementById("badge-garage-status");
  const labelGarageBtn = document.getElementById("label-garage-btn");

  const btnUnlockDoor = document.getElementById("btn-unlock-door");
  const labelUnlockBtn = document.getElementById("label-unlock-btn");
  const badgeLockStatus = document.getElementById("badge-lock-status");
  const iconLock = document.getElementById("icon-lock");
  const svgCountdownRing = document.getElementById("svg-countdown-ring");
  const labelCountdownVal = document.getElementById("label-countdown-val");

  const camStream = document.getElementById("cam-stream");
  const camPlaceholder = document.getElementById("cam-placeholder");
  const camTimestamp = document.getElementById("cam-timestamp");
  const camIpInput = document.getElementById("cam-ip-input");
  const camSaveBtn = document.getElementById("cam-save-btn");
  const btnRefreshCam = document.getElementById("btn-refresh-cam");
  const camBtnLabel = document.getElementById("cam-btn-label");

  const doorBadge = document.getElementById("door-badge");
  const lastAccessMsg = document.getElementById("last-access-msg");
  const eventLog = document.getElementById("event-log");
  const toastContainer = document.getElementById("toast-container");

  // DOM Elements - Admin Panel (1:1 Usuario <-> Llave RFID)
  const sectionAdmin = document.getElementById("section-admin");
  const navAdminTab = document.getElementById("nav-admin-tab");
  const adminUsersCount = document.getElementById("admin-users-count");
  const adminRfidCount = document.getElementById("admin-rfid-count");

  const adminUserForm = document.getElementById("admin-user-form");
  const userFormTitle = document.getElementById("user-form-title");
  const userFormCancel = document.getElementById("user-form-cancel");
  const userEditId = document.getElementById("user-edit-id");
  const userNameInput = document.getElementById("user-name-input");
  const userUsernameInput = document.getElementById("user-username-input");
  const userPinInput = document.getElementById("user-pin-input");
  const userRoleSelect = document.getElementById("user-role-select");
  const userDeptWrapper = document.getElementById("user-dept-wrapper");
  const userDeptSelect = document.getElementById("user-dept-select");
  const userRfidInput = document.getElementById("user-rfid-input");
  const userActiveCheckbox = document.getElementById("user-active-checkbox");
  const userFormSubmitLabel = document.getElementById("user-form-submit-label");
  const btnSyncRfidNow = document.getElementById("btn-sync-rfid-now");
  const lastUidBanner = document.getElementById("last-uid-banner");
  const btnUseLastUid = document.getElementById("btn-use-last-uid");
  const btnUseLastUidLabel = document.getElementById("btn-use-last-uid-label");
  const adminUsersList = document.getElementById("admin-users-list");

  // State
  let selectedUnit = "dpto1";
  let currentPin = "";
  let authToken = localStorage.getItem("sb_token") || null;
  let currentUser = JSON.parse(localStorage.getItem("sb_user") || "null");
  let ws = null;
  let reconnectTimer = null;
  let camStreaming = false;
  let currentState = null;
  let lockCountdownTimer = null;
  let pairingPollTimer = null;
  let adminUsersCache = [];
  let lastDeniedUid = null;
  let eventLogHydrated = false;

  const DEMO_PINS = { dpto1: "1111", dpto2: "2222", dpto3: "3333", admin: "0000" };
  const UNIT_META = {
    dpto1: { title: "Dpto 1 - Primer Piso", short: "Dpto 1", floor: "PISO 1" },
    dpto2: { title: "Dpto 2 - Segundo Piso", short: "Dpto 2", floor: "PISO 2" },
    dpto3: { title: "Dpto 3 - Tercer Piso", short: "Dpto 3", floor: "PISO 3" }
  };

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  // =========================================================================
  // PANTALLA PREVIA DE VINCULACIÓN ESP32
  // =========================================================================
  function initPairingInfo() {
    const isHttps = location.protocol === "https:";
    const host = location.hostname || "localhost";
    const port = location.port || (isHttps ? "443" : "3000");
    cfgHostVal.textContent = host;
    cfgPortVal.textContent = port;
    cfgSslVal.textContent = isHttps ? "1" : "0";
  }

  copyHostBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(cfgHostVal.textContent);
      copyHostBtn.textContent = "Copiado!";
      setTimeout(() => (copyHostBtn.textContent = "Copiar"), 1500);
    } catch {
      showToast("Copia manualmente: " + cfgHostVal.textContent, "info");
    }
  });

  goToLoginBtn.addEventListener("click", () => {
    pairingView.classList.add("hidden");
    loginView.classList.remove("hidden");
  });

  openPairingBtn.addEventListener("click", () => {
    loginView.classList.add("hidden");
    pairingView.classList.remove("hidden");
    pollPairingStatus();
  });

  async function pollPairingStatus() {
    if (!dashboardView.classList.contains("hidden")) return;
    try {
      const res = await fetch("/api/pairing/status");
      if (!res.ok) return;
      const data = await res.json();
      renderPairingStatus(data);
    } catch {
      // Silencioso si el servidor está reiniciando
    }
  }

  function renderPairingStatus(data) {
    if (data.esp32Online) {
      pairingHubBadge.className = "inline-flex items-center space-x-2 px-3 py-1 rounded-full bg-secondary/15 text-secondary font-label-caps text-label-caps uppercase tracking-wider";
      pairingHubBadge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-secondary animate-pulse"></span><span>ESP32 Conectado: ${escapeHtml(data.activeDeviceName || "Online")}</span>`;
      loginHubBadge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-secondary animate-pulse"></span><span>ESP32 Online: ${escapeHtml(data.activeDeviceName || "Ready")}</span>`;
    } else {
      pairingHubBadge.className = "inline-flex items-center space-x-2 px-3 py-1 rounded-full bg-surface-container-high text-on-surface-variant font-label-caps text-label-caps uppercase tracking-wider";
      pairingHubBadge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-primary animate-pulse"></span><span>Esperando ESP32...</span>`;
      loginHubBadge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-primary"></span><span>Sin ESP32 vinculado</span>`;
    }

    pairingLiveBox.innerHTML = "";

    if (data.pending && data.pending.length > 0) {
      for (const dev of data.pending) {
        const card = document.createElement("div");
        card.className = "rounded-lg bg-surface-container-high p-space-sm border border-primary-container/50 space-y-2";
        card.innerHTML = `
          <div class="flex items-center justify-between gap-2">
            <div class="min-w-0">
              <p class="font-title-md text-title-md text-on-surface truncate">${escapeHtml(dev.deviceName)}</p>
              <p class="font-body-sm text-body-sm text-on-surface-variant truncate">MAC: ${escapeHtml(dev.deviceId)} · IP: ${escapeHtml(dev.ip || "N/A")}</p>
            </div>
            <span class="px-2 py-0.5 rounded-full bg-primary-container/20 text-primary font-label-caps text-[10px] uppercase shrink-0">Nuevo</span>
          </div>
          <div class="flex gap-2">
            <button class="pair-approve flex-1 h-9 rounded-lg bg-secondary-container text-on-secondary-container font-label-interactive text-label-interactive flex items-center justify-center gap-1 hover:brightness-110" type="button">
              <span class="material-symbols-outlined text-[18px]">check_circle</span>
              <span>Permitir Conexión</span>
            </button>
            <button class="pair-reject h-9 px-3 rounded-lg bg-surface-variant text-error font-label-interactive text-label-interactive" type="button">Rechazar</button>
          </div>
        `;
        card.querySelector(".pair-approve").addEventListener("click", async () => {
          await fetch("/api/pairing/approve", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ deviceId: dev.deviceId })
          });
          showToast(`ESP32 "${dev.deviceName}" vinculado correctamente`, "success");
          pollPairingStatus();
        });
        card.querySelector(".pair-reject").addEventListener("click", async () => {
          await fetch("/api/pairing/reject", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ deviceId: dev.deviceId })
          });
          pollPairingStatus();
        });
        pairingLiveBox.appendChild(card);
      }
    } else if (data.esp32Online) {
      pairingLiveBox.innerHTML = `
        <div class="flex items-center gap-2 bg-secondary-container/15 text-secondary px-3 py-2 rounded-lg text-body-sm">
          <span class="material-symbols-outlined text-[18px]">check_circle</span>
          <span><strong>${escapeHtml(data.activeDeviceName)}</strong> ya está vinculado y listo.</span>
        </div>
      `;
    } else {
      pairingLiveBox.innerHTML = `<p class="font-body-sm text-body-sm text-on-surface-variant pl-7">Esperando que tu ESP32 se conecte...</p>`;
    }
  }

  initPairingInfo();
  pollPairingStatus();
  pairingPollTimer = setInterval(pollPairingStatus, 2500);

  // Live clock for CCTV HUD
  setInterval(() => {
    if (camTimestamp) {
      camTimestamp.textContent = new Date().toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit"
      });
    }
  }, 1000);

  // =========================================================================
  // LOGIN INTERACTIONS
  // =========================================================================
  function updatePinDots() {
    if (loginPinInput.value !== currentPin) {
      loginPinInput.value = currentPin;
    }
    for (let i = 0; i < 4; i++) {
      const dot = document.getElementById(`dot-${i}`);
      if (!dot) continue;
      if (i < currentPin.length) {
        dot.className = "w-3.5 h-3.5 rounded-full bg-primary-container scale-110 shadow-sm transition-all duration-150";
      } else {
        dot.className = "w-3.5 h-3.5 rounded-full bg-surface-bright pin-dot transition-all duration-150";
      }
    }
  }

  function appendPin(digit) {
    if (currentPin.length < 32) {
      currentPin += digit;
      updatePinDots();
      loginError.classList.add("hidden");
    }
  }

  function popPin() {
    if (currentPin.length > 0) {
      currentPin = currentPin.slice(0, -1);
      updatePinDots();
    }
  }

  function clearPin() {
    currentPin = "";
    updatePinDots();
  }

  loginPinInput.addEventListener("input", () => {
    currentPin = loginPinInput.value;
    updatePinDots();
    loginError.classList.add("hidden");
  });

  loginPinInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      submitLogin();
    }
  });

  loginUsernameInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      loginPinInput.focus();
    }
  });

  unitSelector.addEventListener("click", (e) => {
    const card = e.target.closest(".unit-card");
    if (!card) return;
    selectedUnit = card.dataset.unit;
    loginUsernameInput.value = selectedUnit;
    loginError.classList.add("hidden");

    unitSelector.querySelectorAll(".unit-card").forEach((c) => {
      const active = c.dataset.unit === selectedUnit;
      const indicator = c.querySelector(".unit-indicator");
      const iconBox = c.querySelector(".unit-icon-box");
      const sub = c.querySelector(".unit-sub");
      const check = c.querySelector(".unit-check");

      c.classList.toggle("bg-surface-container-high", active);
      c.classList.toggle("shadow-sm", active);
      c.classList.toggle("bg-surface-container-low", !active);

      indicator.classList.toggle("bg-primary-container", active);
      indicator.classList.toggle("bg-transparent", !active);

      iconBox.classList.toggle("bg-primary-container/20", active);
      iconBox.classList.toggle("text-primary", active);
      iconBox.classList.toggle("bg-surface-variant", !active);
      iconBox.classList.toggle("text-on-surface-variant", !active);

      sub.classList.toggle("text-primary", active);
      sub.classList.toggle("text-on-surface-variant", !active);

      check.classList.toggle("hidden", !active);
    });
  });

  document.querySelectorAll(".pin-key").forEach((btn) => {
    btn.addEventListener("click", () => appendPin(btn.dataset.key));
  });
  pinClearBtn.addEventListener("click", clearPin);
  pinBackspaceBtn.addEventListener("click", popPin);

  // Keyboard support on login screen (solo cuando no se escribe dentro de un input)
  document.addEventListener("keydown", (e) => {
    if (loginView.classList.contains("hidden")) return;
    const tag = e.target?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

    if (/^[0-9]$/.test(e.key)) appendPin(e.key);
    else if (e.key === "Backspace") popPin();
    else if (e.key === "Escape") clearPin();
    else if (e.key === "Enter") submitLogin();
  });

  async function submitLogin() {
    const username = loginUsernameInput.value.trim();
    const credential = currentPin || loginPinInput.value;

    if (!username) {
      loginError.textContent = "Ingresa un nombre de usuario";
      loginError.classList.remove("hidden");
      loginUsernameInput.focus();
      return;
    }

    if (!credential || credential.length < 4) {
      pinIndicatorGroup.classList.add("translate-x-2");
      setTimeout(() => pinIndicatorGroup.classList.remove("translate-x-2"), 120);
      loginError.textContent = "Ingresa un PIN o contraseña de al menos 4 caracteres";
      loginError.classList.remove("hidden");
      return;
    }

    loginError.classList.add("hidden");
    try {
      const res = await fetch("/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, pin: credential })
      });
      const data = await res.json();
      if (!res.ok) {
        loginError.textContent = data.error || "Credenciales incorrectas";
        loginError.classList.remove("hidden");
        clearPin();
        return;
      }

      authToken = data.token;
      currentUser = data.user;
      localStorage.setItem("sb_token", authToken);
      localStorage.setItem("sb_user", JSON.stringify(currentUser));
      clearPin();
      enterDashboard();
    } catch {
      loginError.textContent = "Error de conexión con el servidor";
      loginError.classList.remove("hidden");
    }
  }

  signinBtn.addEventListener("click", submitLogin);
  passkeyBtn.addEventListener("click", () => {
    loginUsernameInput.value = selectedUnit;
    currentPin = DEMO_PINS[selectedUnit] || "1111";
    updatePinDots();
    submitLogin();
  });

  function clearSessionAndShowLogin() {
    localStorage.removeItem("sb_token");
    localStorage.removeItem("sb_user");
    authToken = null;
    currentUser = null;
    eventLogHydrated = false;
    if (ws) ws.close();
    clearTimeout(reconnectTimer);
    stopCamera();
    dashboardView.classList.add("hidden");
    pairingView.classList.add("hidden");
    loginView.classList.remove("hidden");
    pollPairingStatus();
  }

  logoutBtn.addEventListener("click", () => {
    if (authToken) {
      fetch("/api/logout", {
        method: "POST",
        headers: { Authorization: `Bearer ${authToken}` }
      }).catch(() => {});
    }
    clearSessionAndShowLogin();
  });

  // Bottom Navigation smooth scroll
  document.querySelectorAll(".nav-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".nav-tab").forEach((t) => {
        t.classList.remove("text-primary-container", "font-headline-sm", "drop-shadow-[0_0_8px_rgba(245,158,11,0.45)]");
        t.classList.add("text-on-surface-variant");
      });
      tab.classList.remove("text-on-surface-variant");
      tab.classList.add("text-primary-container", "font-headline-sm", "drop-shadow-[0_0_8px_rgba(245,158,11,0.45)]");

      const target = document.getElementById(tab.dataset.target);
      if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });
  });

  // =========================================================================
  // DASHBOARD & WEBSOCKET
  // =========================================================================
  function applyUserRoleToUI() {
    const isAdmin = currentUser?.role === "admin";

    if (isAdmin) {
      welcomeTitle.textContent = `Hola, ${currentUser.name || "Admin"}`;
      floorBadge.textContent = "ADMIN";
      sessionRoleBadge.textContent = "Control Total";
      sessionRoleBadge.className = "font-label-caps text-[10px] text-secondary bg-secondary-container/20 px-2 py-0.5 rounded uppercase tracking-wider";
    } else {
      const deptKey = currentUser?.department || currentUser?.dept;
      const meta = UNIT_META[deptKey] || { title: "Departamento", floor: "DPTO" };
      welcomeTitle.textContent = `Hola, ${currentUser?.name || currentUser?.username || "Residente"}`;
      floorBadge.textContent = meta.floor;
      sessionRoleBadge.textContent = `Residente · ${meta.title}`;
      sessionRoleBadge.className = "font-label-caps text-[10px] text-primary bg-primary-container/15 px-2 py-0.5 rounded uppercase tracking-wider";
    }

    // Visibilidad exclusiva de Admin
    sectionAdmin.classList.toggle("hidden", !isAdmin);
    navAdminTab.classList.toggle("hidden", !isAdmin);

    // Solo admin edita y guarda la IP global de cámara del sistema
    camIpInput.readOnly = !isAdmin;
    camSaveBtn.classList.toggle("hidden", !isAdmin);
    if (!isAdmin) {
      camIpInput.classList.add("opacity-75");
    } else {
      camIpInput.classList.remove("opacity-75");
    }
  }

  function enterDashboard() {
    pairingView.classList.add("hidden");
    loginView.classList.add("hidden");
    dashboardView.classList.remove("hidden");

    applyUserRoleToUI();
    camIpInput.value = localStorage.getItem("sb_cam_ip") || "";
    connectWebSocket();

    if (currentUser?.role === "admin") {
      loadAdminData();
    }
  }

  function connectWebSocket() {
    if (!authToken) return;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    ws = new WebSocket(`${proto}//${location.host}/?client=web&token=${authToken}`);

    ws.onopen = () => {
      wsPill.className = "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-secondary-container/15 text-secondary shadow-[0_0_12px_rgba(78,222,163,0.15)]";
      wsPill.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-secondary animate-pulse"></span><span class="font-label-caps text-label-caps">ONLINE</span>`;
    };

    ws.onclose = (ev) => {
      wsPill.className = "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-surface-container-high text-error";
      wsPill.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-error"></span><span class="font-label-caps text-label-caps">OFFLINE</span>`;
      if (ev.code === 4001) {
        showToast("Sesión finalizada o usuario desactivado", "warning");
        clearSessionAndShowLogin();
        return;
      }
      reconnectTimer = setTimeout(connectWebSocket, 2500);
    };

    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.type === "state") {
        if (msg.user) {
          currentUser = msg.user;
          localStorage.setItem("sb_user", JSON.stringify(currentUser));
          applyUserRoleToUI();
        }
        currentState = msg.state;
        renderState(currentState);
      } else if (msg.type === "event") {
        addEventLog(msg.message, msg.timestamp, msg.level);
        showToast(msg.message, msg.level || "info");
      } else if (msg.type === "error") {
        showToast(msg.message, "danger");
      }
    };
  }

  function sendCommand(payload) {
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      showToast("Sin conexión con el servidor", "warning");
      return;
    }
    ws.send(JSON.stringify({ type: "command", ...payload }));
  }

  function renderState(state) {
    // ESP32 Online / Offline
    const espOn = Boolean(state.devices?.esp32Online);
    if (espOn) {
      espDotPing.innerHTML = `<span class="animate-ping absolute inline-flex h-full w-full rounded-full bg-secondary opacity-75"></span><span class="relative inline-flex rounded-full h-2 w-2 bg-secondary"></span>`;
      espStatusText.textContent = "ESP32 Online";
      espStatusText.className = "font-label-caps text-label-caps text-secondary tracking-wide uppercase";
      espDeviceName.textContent = state.devices?.activeDeviceName || "Master Node";
    } else {
      espDotPing.innerHTML = `<span class="relative inline-flex rounded-full h-2 w-2 bg-error"></span>`;
      espStatusText.textContent = "ESP32 Offline";
      espStatusText.className = "font-label-caps text-label-caps text-error tracking-wide uppercase";
      espDeviceName.textContent = "Sin dispositivo";
    }

    if (currentUser?.role === "admin") {
      renderPendingDevices(state.devices?.pending || []);
      if (state.adminMeta) {
        lastDeniedUid = state.adminMeta.lastDeniedUid || null;
        renderLastDeniedUidBanner();
      }
    } else {
      pendingDevicesContainer.innerHTML = "";
      pendingDevicesContainer.classList.add("hidden");
    }

    if (state.devices?.camIp) {
      if (currentUser?.role !== "admin" || !camIpInput.value) {
        camIpInput.value = state.devices.camIp;
      }
      localStorage.setItem("sb_cam_ip", state.devices.camIp);
    }

    // Hydrate recent events once on initial connect
    if (!eventLogHydrated && Array.isArray(state.recentEvents) && state.recentEvents.length > 0) {
      eventLogHydrated = true;
      eventLog.innerHTML = "";
      for (let i = state.recentEvents.length - 1; i >= 0; i--) {
        const ev = state.recentEvents[i];
        addEventLog(ev.message, ev.timestamp, ev.level);
      }
    }

    // Intruder Alert
    intruderBanner.classList.toggle("hidden", !state.security?.intruderAlert);

    // Door Sensor
    if (state.security?.doorOpen) {
      doorBadge.className = "px-2.5 py-1 rounded-full bg-primary-container/20 text-primary font-label-caps text-label-caps uppercase flex items-center gap-1";
      doorBadge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-primary animate-ping"></span>Door Open`;
    } else {
      doorBadge.className = "px-2.5 py-1 rounded-full bg-secondary-container/20 text-secondary font-label-caps text-label-caps uppercase flex items-center gap-1";
      doorBadge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-secondary"></span>Closed & Secure`;
    }
    if (state.security?.lastAccessMessage) {
      lastAccessMsg.textContent = state.security.lastAccessMessage;
    }

    // Dynamic Private Departments (RBAC)
    renderDepartments(state.lights || {});

    // Staircase Toggle
    const stairsOn = Boolean(state.lights?.escaleras);
    setSwitchStyle(toggleStairs, stairsOn);

    // Garage Door
    const garageOpen = Boolean(state.actuators?.cocheraOpen);
    if (garageOpen) {
      badgeGarageStatus.textContent = "OPEN";
      badgeGarageStatus.className = "px-2 py-0.5 rounded-full bg-secondary-container/20 text-secondary font-label-caps text-label-caps uppercase";
      labelGarageBtn.textContent = "Close Garage Gate";
    } else {
      badgeGarageStatus.textContent = "CLOSED";
      badgeGarageStatus.className = "px-2 py-0.5 rounded-full bg-surface-variant text-on-surface-variant font-label-caps text-label-caps uppercase";
      labelGarageBtn.textContent = "Open Garage Gate";
    }

    // Main Entrance Lock
    const unlocked = Boolean(state.actuators?.cerrojoUnlocked);
    if (unlocked) {
      badgeLockStatus.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-primary animate-ping"></span> UNLOCKED`;
      badgeLockStatus.className = "px-2 py-0.5 rounded-full bg-primary-container/20 text-primary font-label-caps text-label-caps uppercase flex items-center gap-1";
      iconLock.textContent = "lock_open";
      labelUnlockBtn.textContent = "Lock Door";
    } else {
      badgeLockStatus.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-secondary"></span> LOCKED`;
      badgeLockStatus.className = "px-2 py-0.5 rounded-full bg-secondary-container/20 text-secondary font-label-caps text-label-caps uppercase flex items-center gap-1";
      iconLock.textContent = "lock";
      labelUnlockBtn.textContent = "Unlock Door (5s)";
    }
  }

  function renderPendingDevices(pendingList) {
    pendingDevicesContainer.innerHTML = "";
    if (!pendingList.length) {
      pendingDevicesContainer.classList.add("hidden");
      return;
    }

    pendingDevicesContainer.classList.remove("hidden");
    for (const dev of pendingList) {
      const card = document.createElement("div");
      card.className = "flex flex-col rounded-xl bg-gradient-to-r from-primary-container/20 to-surface-container p-space-md shadow-md gap-space-sm border border-primary-container/40";
      card.innerHTML = `
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-space-sm min-w-0">
            <div class="w-10 h-10 rounded-lg bg-primary-container/25 text-primary flex items-center justify-center shrink-0">
              <span class="material-symbols-outlined text-[22px]">memory</span>
            </div>
            <div class="flex flex-col min-w-0">
              <span class="font-title-md text-title-md text-on-surface truncate">Nuevo ESP32: ${escapeHtml(dev.deviceName)}</span>
              <span class="font-body-sm text-body-sm text-on-surface-variant truncate">ID: ${escapeHtml(dev.deviceId)} • IP: ${escapeHtml(dev.ip || "N/A")}</span>
            </div>
          </div>
          <span class="px-2 py-0.5 rounded-full bg-primary-container/20 text-primary font-label-caps text-[10px] uppercase shrink-0">Pendiente</span>
        </div>
        <div class="flex items-center gap-2">
          <button class="btn-approve flex-1 h-9 rounded-lg bg-secondary-container text-on-secondary-container font-label-interactive text-label-interactive flex items-center justify-center gap-1 hover:brightness-110 transition-all" type="button">
            <span class="material-symbols-outlined text-[18px]">check_circle</span>
            <span>Permitir Conexión</span>
          </button>
          <button class="btn-reject h-9 px-3 rounded-lg bg-surface-variant hover:bg-surface-bright text-error font-label-interactive text-label-interactive flex items-center justify-center gap-1 transition-all" type="button">
            <span class="material-symbols-outlined text-[18px]">cancel</span>
            <span>Rechazar</span>
          </button>
        </div>
      `;

      card.querySelector(".btn-approve").addEventListener("click", () => {
        sendCommand({ action: "approve_device", deviceId: dev.deviceId });
      });
      card.querySelector(".btn-reject").addEventListener("click", () => {
        sendCommand({ action: "reject_device", deviceId: dev.deviceId });
      });

      pendingDevicesContainer.appendChild(card);
    }
  }

  function setSwitchStyle(btn, isOn) {
    btn.setAttribute("aria-checked", String(isOn));
    const thumb = btn.querySelector("span");
    if (isOn) {
      btn.classList.remove("bg-surface-container-lowest");
      btn.classList.add("bg-primary-container");
      thumb.classList.remove("translate-x-0", "bg-on-surface-variant/60");
      thumb.classList.add("translate-x-5", "bg-on-primary");
    } else {
      btn.classList.remove("bg-primary-container");
      btn.classList.add("bg-surface-container-lowest");
      thumb.classList.remove("translate-x-5", "bg-on-primary");
      thumb.classList.add("translate-x-0", "bg-on-surface-variant/60");
    }
  }

  function renderDepartments(lights) {
    departmentsContainer.innerHTML = "";
    const isAdmin = currentUser?.role === "admin";
    const userDept = currentUser?.department || currentUser?.dept;

    for (const deptKey of ["dpto1", "dpto2", "dpto3"]) {
      const meta = UNIT_META[deptKey];
      const d = lights[deptKey];

      // Si es residente y NO corresponde a su departamento, mostrar bloqueado visualmente (sin exponer estado)
      if (!isAdmin && deptKey !== userDept) {
        const lockedCard = document.createElement("section");
        lockedCard.className = "rounded-xl bg-surface-container-low/70 border border-surface-variant/40 p-space-md opacity-75 flex items-center justify-between gap-3";
        lockedCard.innerHTML = `
          <div class="flex items-center gap-space-sm min-w-0">
            <div class="w-10 h-10 rounded-lg bg-surface-variant text-on-surface-variant flex items-center justify-center shrink-0">
              <span class="material-symbols-outlined text-[20px]">lock</span>
            </div>
            <div class="min-w-0">
              <h3 class="font-title-md text-title-md text-on-surface truncate">${meta.title}</h3>
              <p class="font-body-sm text-body-sm text-on-surface-variant truncate">Control bloqueado — Solo accesible para residentes de este departamento</p>
            </div>
          </div>
          <span class="px-2.5 py-1 rounded-full bg-surface-variant text-on-surface-variant font-label-caps text-[10px] uppercase shrink-0">Restringido</span>
        `;
        departmentsContainer.appendChild(lockedCard);
        continue;
      }

      if (!d) continue;

      const salaOn = Boolean(d.sala);
      const dormOn = Boolean(d.dormitorio);
      const banoOn = Boolean(d.bano);

      const section = document.createElement("section");
      section.className = "flex flex-col gap-space-sm";

      section.innerHTML = `
        <div class="flex items-center justify-between px-0.5">
          <div class="flex items-center gap-2 min-w-0">
            <span class="material-symbols-outlined text-primary text-[20px]">lightbulb</span>
            <h2 class="font-headline-sm text-headline-sm text-on-surface truncate">${meta.title}</h2>
            ${!isAdmin ? '<span class="px-2 py-0.5 rounded-full bg-secondary-container/20 text-secondary font-label-caps text-[10px] uppercase shrink-0">Tu Dpto</span>' : ""}
          </div>
          <button class="turn-all-off px-3 py-1.5 rounded-full bg-surface-container-high hover:bg-surface-variant text-on-surface font-label-interactive text-label-interactive transition-all flex items-center gap-1 shadow-sm shrink-0" type="button">
            <span class="material-symbols-outlined text-[16px] text-on-surface-variant">power_settings_new</span>
            <span>Apagar Todo</span>
          </button>
        </div>

        <div class="grid grid-cols-1 gap-space-sm">
          <!-- Living Room Hero Tile -->
          <div class="relative overflow-hidden rounded-xl ${salaOn ? "bg-gradient-to-br from-surface-container-high/90 to-surface-container/70" : "bg-surface-container/70"} p-space-md shadow-lg transition-all duration-300">
            ${salaOn ? '<div class="absolute -right-12 -top-12 w-44 h-44 rounded-full bg-primary/20 blur-2xl pointer-events-none"></div>' : ""}
            <div class="relative z-10 flex items-center justify-between">
              <div class="flex items-center gap-space-sm">
                <div class="w-10 h-10 rounded-lg ${salaOn ? "bg-primary text-on-primary shadow-[0_0_16px_rgba(245,158,11,0.45)]" : "bg-surface-container-highest text-on-surface-variant"} flex items-center justify-center">
                  <span class="material-symbols-outlined text-[22px]" style="font-variation-settings: 'FILL' ${salaOn ? 1 : 0};">lightbulb</span>
                </div>
                <div class="flex flex-col">
                  <span class="font-title-md text-title-md text-on-surface">Living Room</span>
                  <span class="font-body-sm text-body-sm ${salaOn ? "text-primary" : "text-on-surface-variant"}">Sala Principal • ${salaOn ? "ON" : "OFF"}</span>
                </div>
              </div>
              <button data-room="sala" class="room-toggle w-12 h-7 rounded-full ${salaOn ? "bg-primary-container" : "bg-surface-container-lowest"} p-0.5 transition-colors relative flex items-center focus:outline-none" role="switch" type="button">
                <span class="w-6 h-6 rounded-full ${salaOn ? "bg-on-primary translate-x-5" : "bg-on-surface-variant/60 translate-x-0"} transform transition-transform flex items-center justify-center shadow-md"></span>
              </button>
            </div>
          </div>

          <!-- Bedroom & Bathroom Paired Grid -->
          <div class="grid grid-cols-2 gap-space-sm">
            <div class="relative overflow-hidden flex flex-col justify-between rounded-xl ${dormOn ? "bg-gradient-to-br from-surface-container-high/90 to-surface-container/70" : "bg-surface-container/70"} p-space-md transition-all duration-300 shadow-sm min-h-[128px]">
              ${dormOn ? '<div class="absolute -right-8 -top-8 w-28 h-28 rounded-full bg-primary/15 blur-xl pointer-events-none"></div>' : ""}
              <div class="relative z-10 flex items-start justify-between">
                <div class="w-9 h-9 rounded-lg ${dormOn ? "bg-primary text-on-primary shadow-[0_0_12px_rgba(245,158,11,0.4)]" : "bg-surface-container-highest text-on-surface-variant"} flex items-center justify-center">
                  <span class="material-symbols-outlined text-[20px]">bed</span>
                </div>
                <button data-room="dormitorio" class="room-toggle w-11 h-6 rounded-full ${dormOn ? "bg-primary-container" : "bg-surface-container-lowest"} p-0.5 transition-colors relative flex items-center focus:outline-none" role="switch" type="button">
                  <span class="w-5 h-5 rounded-full ${dormOn ? "bg-on-primary translate-x-5" : "bg-on-surface-variant/60 translate-x-0"} transform transition-transform"></span>
                </button>
              </div>
              <div class="relative z-10 flex flex-col mt-3">
                <span class="font-title-md text-title-md text-on-surface truncate">Bedroom</span>
                <span class="font-body-sm text-body-sm ${dormOn ? "text-primary" : "text-on-surface-variant"}">Dormitorio • ${dormOn ? "ON" : "OFF"}</span>
              </div>
            </div>

            <div class="relative overflow-hidden flex flex-col justify-between rounded-xl ${banoOn ? "bg-gradient-to-br from-surface-container-high/90 to-surface-container/70" : "bg-surface-container/70"} p-space-md transition-all duration-300 shadow-sm min-h-[128px]">
              ${banoOn ? '<div class="absolute -right-8 -top-8 w-28 h-28 rounded-full bg-primary/15 blur-xl pointer-events-none"></div>' : ""}
              <div class="relative z-10 flex items-start justify-between">
                <div class="w-9 h-9 rounded-lg ${banoOn ? "bg-primary text-on-primary shadow-[0_0_12px_rgba(245,158,11,0.4)]" : "bg-surface-container-highest text-on-surface-variant"} flex items-center justify-center">
                  <span class="material-symbols-outlined text-[20px]">bathtub</span>
                </div>
                <button data-room="bano" class="room-toggle w-11 h-6 rounded-full ${banoOn ? "bg-primary-container" : "bg-surface-container-lowest"} p-0.5 transition-colors relative flex items-center focus:outline-none" role="switch" type="button">
                  <span class="w-5 h-5 rounded-full ${banoOn ? "bg-on-primary translate-x-5" : "bg-on-surface-variant/60 translate-x-0"} transform transition-transform"></span>
                </button>
              </div>
              <div class="relative z-10 flex flex-col mt-3">
                <span class="font-title-md text-title-md text-on-surface truncate">Bathroom</span>
                <span class="font-body-sm text-body-sm ${banoOn ? "text-primary" : "text-on-surface-variant"}">Baño • ${banoOn ? "ON" : "OFF"}</span>
              </div>
            </div>
          </div>
        </div>
      `;

      section.querySelectorAll(".room-toggle").forEach((btn) => {
        btn.addEventListener("click", () => {
          const room = btn.dataset.room;
          sendCommand({
            action: "set_light",
            dept: deptKey,
            room,
            state: !Boolean(d[room])
          });
        });
      });

      section.querySelector(".turn-all-off").addEventListener("click", () => {
        ["sala", "dormitorio", "bano"].forEach((room) => {
          if (d[room]) {
            sendCommand({ action: "set_light", dept: deptKey, room, state: false });
          }
        });
      });

      departmentsContainer.appendChild(section);
    }
  }

  // =========================================================================
  // ADMIN PANEL: GESTIÓN DE USUARIOS Y LLAVES RFID (1:1 ESTRICTO)
  // =========================================================================
  async function apiRequest(url, options = {}) {
    const res = await fetch(url, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${authToken}`,
        ...(options.headers || {})
      }
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Error HTTP ${res.status}`);
    }
    return data;
  }

  function syncRoleFormFields() {
    const isResident = userRoleSelect.value === "resident";
    userDeptWrapper.classList.toggle("hidden", !isResident);
    userDeptSelect.disabled = !isResident;
    userRfidInput.required = isResident && userActiveCheckbox.checked;
    userRfidInput.placeholder = isResident
      ? "Ej. 5E A2 FC 06 (obligatorio)"
      : "Opcional para admin (dejar vacío)";
  }

  userRoleSelect.addEventListener("change", syncRoleFormFields);
  userActiveCheckbox.addEventListener("change", syncRoleFormFields);

  async function loadAdminData() {
    if (currentUser?.role !== "admin") return;
    try {
      const usersData = await apiRequest("/api/admin/users");
      adminUsersCache = usersData.users || [];
      lastDeniedUid = usersData.lastDeniedUid ?? lastDeniedUid;

      renderAdminUsers();
      renderLastDeniedUidBanner();
    } catch (err) {
      showToast(err.message, "danger");
    }
  }

  function resetUserForm() {
    userEditId.value = "";
    userFormTitle.textContent = "Registrar Nuevo Usuario con Llave RFID";
    userFormSubmitLabel.textContent = "Crear Usuario y Sincronizar RFID";
    userFormCancel.classList.add("hidden");
    userNameInput.value = "";
    userUsernameInput.value = "";
    userPinInput.value = "";
    userPinInput.placeholder = "Mínimo 4 caracteres (ej. 4321)";
    userRoleSelect.value = "resident";
    userDeptSelect.value = "dpto1";
    userRfidInput.value = "";
    userActiveCheckbox.checked = true;
    syncRoleFormFields();
  }

  userFormCancel.addEventListener("click", resetUserForm);

  function renderLastDeniedUidBanner() {
    if (lastDeniedUid) {
      lastUidBanner.classList.remove("hidden");
      btnUseLastUidLabel.textContent = `Asignar último RFID escaneado (${lastDeniedUid})`;
    } else {
      lastUidBanner.classList.add("hidden");
    }
  }

  btnUseLastUid.addEventListener("click", () => {
    if (!lastDeniedUid) return;
    userRfidInput.value = lastDeniedUid;
    userRfidInput.focus();
    showToast(`UID ${lastDeniedUid} cargado en el formulario`, "info");
  });

  adminUserForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const editId = userEditId.value;
    const role = userRoleSelect.value;
    const rfidVal = userRfidInput.value.trim().toUpperCase();

    const payload = {
      name: userNameInput.value.trim(),
      username: userUsernameInput.value.trim(),
      role,
      department: role === "resident" ? userDeptSelect.value : null,
      rfid_uid: rfidVal || null,
      active: userActiveCheckbox.checked
    };
    const pinVal = userPinInput.value.trim();
    if (pinVal || !editId) {
      payload.pin = pinVal;
    }

    try {
      if (editId) {
        await apiRequest(`/api/admin/users/${editId}`, {
          method: "PUT",
          body: JSON.stringify(payload)
        });
        showToast("Usuario y llave RFID actualizados", "success");
      } else {
        await apiRequest("/api/admin/users", {
          method: "POST",
          body: JSON.stringify(payload)
        });
        showToast("Usuario creado y RFID sincronizado al ESP32", "success");
      }
      if (lastDeniedUid && rfidVal === lastDeniedUid) {
        lastDeniedUid = null;
      }
      resetUserForm();
      await loadAdminData();
    } catch (err) {
      showToast(err.message, "danger");
    }
  });

  btnSyncRfidNow.addEventListener("click", async () => {
    try {
      const res = await apiRequest("/api/admin/rfid/sync", { method: "POST" });
      if (res.sentToEsp32) {
        showToast(`Sincronizadas ${res.count} llaves RFID al ESP32`, "success");
      } else {
        showToast(`ESP32 desconectado. ${res.count} llaves listas en BD para sincronizar al conectar.`, "warning");
      }
    } catch (err) {
      showToast(err.message, "danger");
    }
  });

  function renderAdminUsers() {
    adminUsersCount.textContent = String(adminUsersCache.length);
    const activeKeysCount = adminUsersCache.filter((u) => u.active && u.rfid_uid).length;
    adminRfidCount.textContent = String(activeKeysCount);
    adminUsersList.innerHTML = "";

    for (const u of adminUsersCache) {
      const deptText = u.role === "admin"
        ? "Todos (Admin)"
        : (UNIT_META[u.department]?.title || u.department || "Sin dpto");
      const isSelf = currentUser && u.id === currentUser.id;
      const hasRfid = Boolean(u.rfid_uid);

      const card = document.createElement("div");
      card.className = "rounded-xl bg-surface-container p-space-sm border border-surface-variant/30 flex flex-col gap-2";
      card.innerHTML = `
        <div class="flex items-start justify-between gap-2 flex-wrap">
          <div class="min-w-0">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="font-title-md text-title-md text-on-surface">${escapeHtml(u.name)}</span>
              <span class="font-body-sm text-body-sm text-on-surface-variant font-mono">@${escapeHtml(u.username)}</span>
              <span class="px-2 py-0.5 rounded-full text-[10px] font-label-caps uppercase ${u.active ? "bg-secondary-container/20 text-secondary" : "bg-error-container/30 text-error"}">${u.active ? "Activo" : "Inactivo"}</span>
            </div>
            <p class="font-body-sm text-body-sm text-primary mt-0.5">${escapeHtml(deptText)}</p>
            <div class="flex items-center gap-1.5 flex-wrap mt-1">
              <span class="text-[11px] text-on-surface-variant">Llave RFID:</span>
              ${
                hasRfid
                  ? `<span class="px-2 py-0.5 rounded bg-surface-container-lowest font-mono text-[12px] font-semibold text-secondary">${escapeHtml(u.rfid_uid)}</span>`
                  : `<span class="px-2 py-0.5 rounded bg-surface-container-lowest text-[11px] text-on-surface-variant">Sin llave asignada</span>`
              }
            </div>
          </div>
          <div class="flex items-center gap-1 flex-wrap shrink-0">
            <button class="btn-edit-user px-2.5 h-8 rounded-lg bg-surface-variant hover:bg-surface-bright text-on-surface text-body-sm flex items-center gap-1" type="button">
              <span class="material-symbols-outlined text-[16px]">edit</span>
              <span>Editar</span>
            </button>
            ${
              hasRfid
                ? `<button class="btn-release-rfid px-2.5 h-8 rounded-lg bg-surface-container-high hover:bg-primary-container/20 text-primary text-body-sm flex items-center gap-1" type="button" title="Liberar tarjeta RFID para asignarla a otro usuario">
                     <span class="material-symbols-outlined text-[16px]">link_off</span>
                     <span>Liberar RFID</span>
                   </button>`
                : ""
            }
            <button class="btn-toggle-user px-2.5 h-8 rounded-lg bg-surface-container-high hover:bg-surface-variant text-on-surface-variant text-body-sm ${isSelf ? "opacity-40 cursor-not-allowed" : ""}" type="button" ${isSelf ? "disabled" : ""}>
              ${u.active ? "Desactivar" : "Activar"}
            </button>
            <button class="btn-delete-user w-8 h-8 rounded-lg bg-surface-container-high hover:bg-error-container/40 text-error flex items-center justify-center ${isSelf ? "opacity-40 cursor-not-allowed" : ""}" type="button" title="Eliminar usuario" ${isSelf ? "disabled" : ""}>
              <span class="material-symbols-outlined text-[17px]">delete</span>
            </button>
          </div>
        </div>
      `;

      card.querySelector(".btn-edit-user").addEventListener("click", () => {
        userEditId.value = String(u.id);
        userFormTitle.textContent = `Editar Usuario: ${u.name}`;
        userFormSubmitLabel.textContent = "Guardar Cambios y Sincronizar";
        userFormCancel.classList.remove("hidden");
        userNameInput.value = u.name;
        userUsernameInput.value = u.username;
        userPinInput.value = "";
        userPinInput.placeholder = "Dejar vacío para conservar el PIN actual";
        userRoleSelect.value = u.role;
        if (u.department) userDeptSelect.value = u.department;
        userRfidInput.value = u.rfid_uid || "";
        userActiveCheckbox.checked = Boolean(u.active);
        syncRoleFormFields();
        adminUserForm.scrollIntoView({ behavior: "smooth", block: "nearest" });
      });

      const releaseBtn = card.querySelector(".btn-release-rfid");
      if (releaseBtn) {
        releaseBtn.addEventListener("click", async () => {
          if (!confirm(`¿Liberar la tarjeta RFID [${u.rfid_uid}] de ${u.name}?`)) return;
          try {
            await apiRequest(`/api/admin/users/${u.id}/release-rfid`, { method: "POST" });
            showToast(`Tarjeta ${u.rfid_uid} liberada y removida del ESP32`, "info");
            await loadAdminData();
          } catch (err) {
            showToast(err.message, "danger");
          }
        });
      }

      card.querySelector(".btn-toggle-user").addEventListener("click", async () => {
        if (!u.active && u.role === "resident" && !u.rfid_uid) {
          // Para reactivar a un residente cuya tarjeta fue liberada, abrir en modo edición
          card.querySelector(".btn-edit-user").click();
          userActiveCheckbox.checked = true;
          syncRoleFormFields();
          userRfidInput.focus();
          showToast("Asigna una llave RFID para reactivar este residente", "warning");
          return;
        }
        try {
          await apiRequest(`/api/admin/users/${u.id}`, {
            method: "PUT",
            body: JSON.stringify({ active: !u.active })
          });
          showToast(
            u.active
              ? "Usuario desactivado (su llave RFID quedó libre)"
              : "Usuario activado",
            "info"
          );
          await loadAdminData();
        } catch (err) {
          showToast(err.message, "danger");
        }
      });

      card.querySelector(".btn-delete-user").addEventListener("click", async () => {
        if (!confirm(`¿Eliminar al usuario "${u.name}" (@${u.username})? Su tarjeta RFID quedará libre.`)) {
          return;
        }
        try {
          await apiRequest(`/api/admin/users/${u.id}`, { method: "DELETE" });
          showToast("Usuario eliminado y llave RFID liberada", "warning");
          await loadAdminData();
        } catch (err) {
          showToast(err.message, "danger");
        }
      });

      adminUsersList.appendChild(card);
    }
  }

  // Common Area Actions
  toggleStairs.addEventListener("click", () => {
    const next = !Boolean(currentState?.lights?.escaleras);
    sendCommand({ action: "set_light", dept: "common", room: "escaleras", state: next });
  });

  btnToggleGarage.addEventListener("click", () => {
    const next = !Boolean(currentState?.actuators?.cocheraOpen);
    sendCommand({ action: "set_cochera", state: next });
  });

  btnUnlockDoor.addEventListener("click", () => {
    const currentlyUnlocked = Boolean(currentState?.actuators?.cerrojoUnlocked);
    const next = !currentlyUnlocked;
    sendCommand({ action: "set_cerrojo", state: next });

    if (next) {
      startLockCountdown(5);
    } else {
      resetLockCountdown();
    }
  });

  function startLockCountdown(seconds) {
    if (lockCountdownTimer) clearInterval(lockCountdownTimer);
    let remaining = seconds;
    const totalLen = 125.6;
    svgCountdownRing.style.strokeDashoffset = "0";
    labelCountdownVal.textContent = `${remaining}s`;

    lockCountdownTimer = setInterval(() => {
      remaining -= 1;
      if (remaining > 0) {
        labelCountdownVal.textContent = `${remaining}s`;
        svgCountdownRing.style.strokeDashoffset = String(((seconds - remaining) / seconds) * totalLen);
      } else {
        resetLockCountdown();
      }
    }, 1000);
  }

  function resetLockCountdown() {
    if (lockCountdownTimer) {
      clearInterval(lockCountdownTimer);
      lockCountdownTimer = null;
    }
    labelCountdownVal.textContent = "5s";
    svgCountdownRing.style.strokeDashoffset = "125.6";
  }

  btnSilenceAlarm.addEventListener("click", () => {
    sendCommand({ action: "silence_alarm" });
  });

  // ESP32-CAM Controls
  camSaveBtn.addEventListener("click", () => {
    const ip = camIpInput.value.trim();
    localStorage.setItem("sb_cam_ip", ip);
    sendCommand({ action: "set_cam_ip", camIp: ip });
    showToast("IP de cámara guardada", "success");
  });

  btnRefreshCam.addEventListener("click", () => {
    if (camStreaming) stopCamera();
    else startCamera();
  });

  function startCamera() {
    const ip = camIpInput.value.trim();
    if (!ip) {
      showToast("Ingresa la IP de la ESP32-CAM", "warning");
      return;
    }
    camStream.src = `http://${ip}:81/stream`;
    camStream.classList.remove("hidden");
    camPlaceholder.classList.add("hidden");
    camBtnLabel.textContent = "Detener";
    camStreaming = true;
  }

  function stopCamera() {
    camStream.src = "";
    camStream.classList.add("hidden");
    camPlaceholder.classList.remove("hidden");
    camBtnLabel.textContent = "Conectar";
    camStreaming = false;
  }

  // Activity Log
  function addEventLog(message, isoTime, level = "info") {
    const placeholder = eventLog.querySelector("p");
    if (placeholder) placeholder.remove();

    const timeStr = isoTime
      ? new Date(isoTime).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      : new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

    const colorCls =
      level === "danger" ? "bg-error/20 text-error" :
      level === "success" ? "bg-secondary-container/20 text-secondary" :
      "bg-primary-container/20 text-primary";

    const item = document.createElement("div");
    item.className = "flex items-center justify-between";
    item.innerHTML = `
      <div class="flex items-center gap-2.5 min-w-0">
        <div class="w-7 h-7 rounded-full ${colorCls} flex items-center justify-center shrink-0">
          <span class="material-symbols-outlined text-[15px]">notifications</span>
        </div>
        <span class="font-body-md text-body-md text-on-surface truncate">${escapeHtml(message)}</span>
      </div>
      <span class="font-body-sm text-body-sm text-on-surface-variant shrink-0 ml-2">${escapeHtml(timeStr)}</span>
    `;
    eventLog.prepend(item);

    while (eventLog.children.length > 15) {
      eventLog.removeChild(eventLog.lastChild);
    }
  }

  function showToast(message, level = "info") {
    const borderCls =
      level === "danger" ? "border-error" :
      level === "success" ? "border-secondary" :
      level === "warning" ? "border-primary-container" : "border-primary";

    const toast = document.createElement("div");
    toast.className = `bg-surface-container-high text-on-surface border-l-4 ${borderCls} px-4 py-3 rounded-lg text-body-sm shadow-xl`;
    toast.textContent = message;
    toastContainer.appendChild(toast);
    setTimeout(() => toast.remove(), 3500);
  }

  // Validar sesión guardada al iniciar
  (async function restoreSession() {
    if (!authToken) return;
    try {
      const res = await fetch("/api/me", {
        headers: { Authorization: `Bearer ${authToken}` }
      });
      if (!res.ok) {
        clearSessionAndShowLogin();
        return;
      }
      const data = await res.json();
      currentUser = data.user;
      localStorage.setItem("sb_user", JSON.stringify(currentUser));
      enterDashboard();
    } catch {
      if (currentUser) enterDashboard();
    }
  })();
})();
