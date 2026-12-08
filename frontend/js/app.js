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

  const DEMO_PINS = { dpto1: "1111", dpto2: "2222", dpto3: "3333", admin: "0000" };
  const UNIT_META = {
    dpto1: { title: "Apartment 1", short: "Apt 1", floor: "FL 1" },
    dpto2: { title: "Apartment 2", short: "Apt 2", floor: "FL 2" },
    dpto3: { title: "Apartment 3", short: "Apt 3", floor: "FL 3" }
  };

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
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
      pairingHubBadge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-secondary animate-pulse"></span><span>ESP32 Conectado: ${data.activeDeviceName || "Online"}</span>`;
      loginHubBadge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-secondary animate-pulse"></span><span>ESP32 Online: ${data.activeDeviceName || "Ready"}</span>`;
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
              <p class="font-title-md text-title-md text-on-surface truncate">${dev.deviceName}</p>
              <p class="font-body-sm text-body-sm text-on-surface-variant truncate">MAC: ${dev.deviceId} · IP: ${dev.ip || "N/A"}</p>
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
          <span><strong>${data.activeDeviceName}</strong> ya está vinculado y listo.</span>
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
    if (currentPin.length < 4) {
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

  unitSelector.addEventListener("click", (e) => {
    const card = e.target.closest(".unit-card");
    if (!card) return;
    selectedUnit = card.dataset.unit;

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

  // Keyboard support on login screen
  document.addEventListener("keydown", (e) => {
    if (loginView.classList.contains("hidden")) return;
    if (/^[0-9]$/.test(e.key)) appendPin(e.key);
    else if (e.key === "Backspace") popPin();
    else if (e.key === "Escape") clearPin();
    else if (e.key === "Enter") submitLogin();
  });

  async function submitLogin() {
    if (currentPin.length < 4) {
      pinIndicatorGroup.classList.add("translate-x-2");
      setTimeout(() => pinIndicatorGroup.classList.remove("translate-x-2"), 120);
      return;
    }

    loginError.classList.add("hidden");
    try {
      const res = await fetch("/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: selectedUnit, pin: currentPin })
      });
      const data = await res.json();
      if (!res.ok) {
        loginError.textContent = data.error || "PIN incorrecto";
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
    currentPin = DEMO_PINS[selectedUnit] || "1111";
    updatePinDots();
    submitLogin();
  });

  logoutBtn.addEventListener("click", () => {
    if (authToken) {
      fetch("/api/logout", {
        method: "POST",
        headers: { Authorization: `Bearer ${authToken}` }
      }).catch(() => {});
    }
    localStorage.removeItem("sb_token");
    localStorage.removeItem("sb_user");
    authToken = null;
    currentUser = null;
    if (ws) ws.close();
    clearTimeout(reconnectTimer);
    stopCamera();
    dashboardView.classList.add("hidden");
    pairingView.classList.add("hidden");
    loginView.classList.remove("hidden");
    pollPairingStatus();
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
  function enterDashboard() {
    pairingView.classList.add("hidden");
    loginView.classList.add("hidden");
    dashboardView.classList.remove("hidden");

    if (currentUser.role === "admin") {
      welcomeTitle.textContent = "Welcome, Admin";
      floorBadge.textContent = "ALL";
    } else {
      const meta = UNIT_META[currentUser.dept] || { short: currentUser.label, floor: "FL" };
      welcomeTitle.textContent = `Welcome, ${meta.short}`;
      floorBadge.textContent = meta.floor;
    }

    camIpInput.value = localStorage.getItem("sb_cam_ip") || "";
    connectWebSocket();
  }

  function connectWebSocket() {
    if (!authToken) return;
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
        logoutBtn.click();
        return;
      }
      reconnectTimer = setTimeout(connectWebSocket, 2500);
    };

    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.type === "state") {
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

    renderPendingDevices(state.devices?.pending || []);

    if (state.devices?.camIp && !camIpInput.value) {
      camIpInput.value = state.devices.camIp;
      localStorage.setItem("sb_cam_ip", state.devices.camIp);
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
              <span class="font-title-md text-title-md text-on-surface truncate">Nuevo ESP32: ${dev.deviceName}</span>
              <span class="font-body-sm text-body-sm text-on-surface-variant truncate">ID: ${dev.deviceId} • IP: ${dev.ip || "N/A"}</span>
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
    const deptKeys = ["dpto1", "dpto2", "dpto3"].filter((k) => Boolean(lights[k]));

    for (const deptKey of deptKeys) {
      const d = lights[deptKey];
      const meta = UNIT_META[deptKey];
      const salaOn = Boolean(d.sala);
      const dormOn = Boolean(d.dormitorio);
      const banoOn = Boolean(d.bano);

      const section = document.createElement("section");
      section.className = "flex flex-col gap-space-sm";

      section.innerHTML = `
        <div class="flex items-center justify-between px-0.5">
          <div class="flex items-center gap-2">
            <span class="material-symbols-outlined text-primary text-[20px]">lightbulb</span>
            <h2 class="font-headline-sm text-headline-sm text-on-surface">${meta.title} Lights</h2>
          </div>
          <button class="turn-all-off px-3 py-1.5 rounded-full bg-surface-container-high hover:bg-surface-variant text-on-surface font-label-interactive text-label-interactive transition-all flex items-center gap-1 shadow-sm" type="button">
            <span class="material-symbols-outlined text-[16px] text-on-surface-variant">power_settings_new</span>
            <span>Turn All Off</span>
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
        <span class="font-body-md text-body-md text-on-surface truncate">${message}</span>
      </div>
      <span class="font-body-sm text-body-sm text-on-surface-variant shrink-0 ml-2">${timeStr}</span>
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

  if (authToken && currentUser) {
    enterDashboard();
  }
})();
