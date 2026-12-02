# 🏢 Smart Building IoT — Ecosistema Completo

Sistema integral de domótica, control de acceso y videovigilancia para maqueta de edificio inteligente (**3 departamentos + áreas comunes**), basado en **ESP32 DevKit (WROOM)**, **ESP32-CAM (AI-Thinker)**, servidor **Node.js + WebSockets** y **PWA (Progressive Web App)** en modo oscuro.

---

## 1. Arquitectura de Comunicación Recomendada

```
┌─────────────────────────┐         Wi-Fi / WebSocket (ws://)         ┌──────────────────────────┐
│   ESP32 Principal       │ ◄───────────────────────────────────────► │   Backend Node.js        │
│   (WROOM - 10 Luces,    │    JSON en tiempo real (< 30 ms)          │   Express + ws + RBAC    │
│    RFID, LCD, Reed,     │                                           │   Puerto 3000            │
│    Buzzer, 2 Servos)    │                                           └────────────┬─────────────┘
└─────────────────────────┘                                                        │
                                                                                   │ HTTP + WS (con filtro
                                                                                   │ estricto por rol/dpto)
┌─────────────────────────┐         Wi-Fi / HTTP MJPEG Stream                      ▼
│   ESP32-CAM             │ ────────────────────────────────────────► ┌──────────────────────────┐
│   (AI-Thinker)          │    http://<IP_CAM>:81/stream              │   PWA Smart Home         │
│   Puerto 80 / 81        │    http://<IP_CAM>/capture                │   (Móvil / Desktop)      │
└─────────────────────────┘                                           └──────────────────────────┘
```

### ¿Por qué WebSockets locales + Node.js?
1. **Latencia < 30 ms:** Al pulsar un botón en la app, el cambio se refleja en el LED/servo casi instantáneamente (muy por debajo del límite de 1 segundo).
2. **Operación 100% Autónoma sin Internet:** Si el router/hotspot no tiene salida a Internet, el sistema completo (App + ESP32 + ESP32-CAM) sigue operando en la red local. Además, el ESP32 ejecuta RFID, servos y alarma anti-intrusión de forma local incluso si cae el servidor.
3. **Privacidad Estricta (RBAC en el Servidor):** El servidor Node.js filtra los mensajes salientes y valida los comandos entrantes según el usuario autenticado. El Dueño del Dpto 1 **nunca** recibe el estado ni puede controlar las luces de los Dptos 2 o 3.

---

## 2. Estructura del Proyecto

```text
IOT/
├── README.md                          # Arquitectura, guía de instalación y uso
├── backend/                           # Servidor Node.js (Express + WebSockets + RBAC)
│   ├── package.json
│   └── server.js
├── firmware/
│   ├── esp32_main/                    # Firmware ESP32 DevKit WROOM (PlatformIO + Arduino)
│   │   ├── platformio.ini
│   │   ├── include/
│   │   │   └── config.h               # Pines exactos, credenciales Wi-Fi, UIDs RFID
│   │   └── src/
│   │       └── main.cpp               # Lógica no bloqueante (millis), servos, alarma, WS
│   └── esp32_cam/                     # Firmware ESP32-CAM AI-Thinker
│       ├── platformio.ini
│       ├── include/
│       │   ├── camera_pins.h          # Pinout AI-Thinker OV2640
│       │   └── config.h               # Credenciales Wi-Fi y configuración de stream
│       └── src/
│           └── main.cpp               # Servidor HTTP MJPEG (/stream) + snapshot (/capture)
└── frontend/                          # PWA Responsive (Modo Oscuro Smart Home)
    ├── index.html
    ├── manifest.json
    ├── sw.js
    ├── css/
    │   └── styles.css
    └── js/
        └── app.js
```

---

## 3. Guía Rápida de Puesta en Marcha

### Paso 1: Backend + PWA
```bash
cd backend
npm install
npm start
```
El servidor quedará escuchando en `http://<IP_DE_TU_PC>:3000`.

### Paso 2: Firmware ESP32 Principal
1. Edita `firmware/esp32_main/include/config.h` con tu `WIFI_SSID`, `WIFI_PASSWORD`, `WS_SERVER_HOST` (la IP de tu PC) y los UIDs de tus tarjetas RFID.
2. Compila y sube con **PlatformIO** (o copia `src/main.cpp` y `include/config.h` a Arduino IDE instalando `MFRC522`, `LiquidCrystal_I2C`, `ESP32Servo`, `WebSockets` de Links2004 y `ArduinoJson`).

### Paso 3: Firmware ESP32-CAM
1. Edita `firmware/esp32_cam/include/config.h` con tu `WIFI_SSID` y `WIFI_PASSWORD`.
2. Sube el firmware a la ESP32-CAM y anota la IP que imprime por el Monitor Serie (ej. `192.168.1.55`).
3. En la PWA, ingresa esa IP en el campo de configuración de cámara (se guarda en `localStorage`) o configúrala como valor por defecto en `backend/server.js`.

### Credenciales de Prueba (PWA)
| Usuario | PIN / Contraseña | Permisos |
| :--- | :--- | :--- |
| `dpto1` | `1111` | Luces Dpto 1 + Áreas Comunes + Cámara |
| `dpto2` | `2222` | Luces Dpto 2 + Áreas Comunes + Cámara |
| `dpto3` | `3333` | Luces Dpto 3 + Áreas Comunes + Cámara |
| `admin` | `0000` | Todos los Dptos + Áreas Comunes + Cámara + Reset Alarma |
