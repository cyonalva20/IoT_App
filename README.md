# 🏢 SmartTower IoT — Edificio Residencial Inteligente

Sistema IoT completo para la automatización, control de acceso, videovigilancia y gestión de iluminación de una maqueta de edificio residencial (**3 departamentos + áreas comunes**), basado en **ESP32 DevKit WROOM**, **ESP32-CAM (AI-Thinker)**, servidor **Node.js + WebSockets** y **PWA** en modo oscuro.

---

## 1. Cumplimiento del Enunciado y Alcance

| Requisito del Proyecto | Estado | Implementación |
| :--- | :---: | :--- |
| **Mínimo 3 departamentos independientes** | ✅ | Dpto 1, Dpto 2 y Dpto 3 con control privado por rol (RBAC estricto). |
| **Iluminación independiente por departamento** | ✅ | 9 canales privados (Sala, Dormitorio, Baño × 3) + 1 canal común (Escaleras). |
| **Control de acceso RFID en puerta principal** | ✅ | Lector `RC522` (SPI). Valida UID, muestra `"Acceso Permitido"` en LCD y desbloquea cerrojo 5 s. |
| **Sensor magnético + Alarma anti-intrusión** | ✅ | Reed Switch en `GPIO 34`. Si se abre sin autorización RFID/App, dispara buzzer (`GPIO 25`), LCD `"ALERTA: INTRUSO!"` y alerta en la App. |
| **Cochera común con servomotor** | ✅ | Servo basculante en `GPIO 13` (`ESP32Servo` con `detach()` automático tras giro). |
| **Puerta principal común con servomotor** | ✅ | Servo cerrojo en `GPIO 14` (apertura por RFID 5 s o remota desde App). |
| **Pantalla LCD 16x2 I2C** | ✅ | Muestra estado de red, puerta, mensajes de acceso RFID y alertas. |
| **Cámara de vigilancia Wi-Fi** | ✅ | `ESP32-CAM` con streaming MJPEG (`/stream` puerto `81`) y captura JPG (`/capture` puerto `80`). |
| **Operación local sin Internet** | ✅ | Bucle 100% no bloqueante (`millis()`). RFID, LCD, servos y alarma operan localmente sin Wi-Fi ni Internet. |
| **Control remoto Wi-Fi + Portal Captivo** | ✅ | `WiFiManager` para configurar Wi-Fi/servidor sin recompilar + aprobación del ESP32 por nombre desde la App. |

---

## 2. Arquitectura de Comunicación

```text
┌─────────────────────────┐      Wi-Fi / WebSocket (ws / wss)      ┌──────────────────────────┐
│   ESP32 Principal       │ ◄────────────────────────────────────► │   Backend Node.js        │
│   (WROOM - 10 Luces,    │    JSON en tiempo real (< 30 ms)       │   Express + ws + RBAC    │
│    RFID, LCD, Reed,     │    + Aprobación por Nombre / MAC       │   Puerto 3000 / 443      │
│    Buzzer, 2 Servos)    │                                        └────────────┬─────────────┘
└─────────────────────────┘                                                     │
                                                                                │ HTTP + WS (con filtro
┌─────────────────────────┐      Wi-Fi / HTTP MJPEG Stream                      ▼ estricto por dpto)
│   ESP32-CAM             │ ─────────────────────────────────────► ┌──────────────────────────┐
│   (AI-Thinker)          │    http://<IP_CAM>:81/stream           │   PWA SmartTower         │
│   Puerto 80 / 81        │    http://<IP_CAM>/capture             │   (Móvil / Desktop)      │
└─────────────────────────┘                                        └──────────────────────────┘
```

---

## 3. Lista de Componentes y Mapeo de Pines (ESP32 WROOM)

### Componentes Utilizados
1. **ESP32 DevKit (WROOM)** (1) — Controlador principal.
2. **ESP32-CAM AI-Thinker** (1) — Videovigilancia Wi-Fi.
3. **Lector RFID RC522** (1) + **3+ Tarjetas/Llaveros RFID**.
4. **Pantalla LCD 16x2 I2C** (1) — Información al usuario (`0x27` / `0x3F`).
5. **Sensor Magnético / Reed Switch** (1) — Detección de apertura de puerta (pull-up 10 kΩ a 3.3V).
6. **Buzzer** (1) — Alarma sonora y feedback.
7. **Servomotores** (2) — Cochera (`GPIO 13`) y Cerrojo puerta principal (`GPIO 14`).
8. **LEDs (15+)** con resistencias + **Transistor NPN 2N2222** para los 4 LEDs de escaleras.
9. Protoboard, cables Dupont, fuente de alimentación 5V, router Wi-Fi y maqueta.

### Pinout Definitivo
| Subsistema | Canal / Señal | GPIO ESP32 | Notas |
| :--- | :--- | :---: | :--- |
| **Dpto 1** | Sala / Dormitorio / Baño | `4` / `16` / `17` | Lógica activa `HIGH` |
| **Dpto 2** | Sala / Dormitorio / Baño | `26` / `27` / `32` | Lógica activa `HIGH` |
| **Dpto 3** | Sala / Dormitorio / Baño | `33` / `2` / `12` | `GPIO 2` y `12` inician en `LOW` |
| **Escaleras** | 4 LEDs (NPN 2N2222) | `15` | `GPIO 15` inicia en `LOW` |
| **RFID RC522** | `SDA` / `SCK` / `MOSI` / `MISO` | `5` / `18` / `23` / `19` | `RST` conectado fijo a `3.3V` (`255`) |
| **LCD 16x2** | `SDA` / `SCL` (I2C) | `21` / `22` | Dirección `0x27` |
| **Seguridad** | Reed Switch / Buzzer | `34` / `25` | `GPIO 34` solo entrada (`HIGH` = Abierta) |
| **Servos** | Cochera / Cerrojo | `13` / `14` | `detach()` automático tras `650 ms` |

---

## 4. Estructura del Proyecto

```text
IOT/
├── README.md
├── backend/
│   ├── package.json
│   └── server.js                      # Express + WebSocket + RBAC + Aprobación de ESP32
├── firmware/
│   ├── esp32_main/                    # Firmware ESP32 DevKit WROOM (PlatformIO)
│   │   ├── platformio.ini
│   │   ├── include/config.h
│   │   └── src/main.cpp               # WiFiManager, millis(), RFID, LCD, alarma, servos
│   └── esp32_cam/                     # Firmware ESP32-CAM AI-Thinker (PlatformIO)
│       ├── platformio.ini
│       ├── include/camera_pins.h
│       ├── include/config.h
│       └── src/main.cpp               # Servidor MJPEG (/stream) + captura (/capture)
└── frontend/                          # PWA SmartTower (Modo Oscuro)
    ├── index.html
    ├── manifest.json
    ├── sw.js
    ├── css/styles.css
    └── js/app.js
```

---

## 5. Puesta en Marcha y Despliegue

### A. Ejecución Local
```bash
cd backend
npm install
npm start
```
Abrir `http://localhost:3000` (o `http://<IP_LOCAL_PC>:3000` desde el celular).

### B. Despliegue en la Nube (Render.com)
1. Subir el repositorio a GitHub.
2. En Render crear un **Web Service** con:
   - **Root Directory:** `backend`
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - Sin variables de entorno obligatorias.

### C. Pasos para Vincular el ESP32 a la App (Sin Recompilar)
1. **Sube el firmware al ESP32 (una sola vez):** abre `firmware/esp32_main` en **PlatformIO** y pulsa **Upload** (o en Arduino IDE instala `MFRC522`, `LiquidCrystal_I2C`, `ESP32Servo`, `WebSockets`, `ArduinoJson` y `WiFiManager`).
2. **Abre la App web (Render o local):** al entrar verás la pantalla previa **Vincular ESP32**, donde aparecen listos tu **Host** (con botón *Copiar*), **Puerto** (`443` nube / `3000` local) y **SSL** (`1` nube / `0` local).
3. **Conecta el ESP32 al Wi-Fi:**
   - Enciende el ESP32 (el LCD mostrará `Portal WiFi: / SmartTower-Setup`).
   - Conéctate desde tu celular a la red **`SmartTower-ESP32-Setup`** (si no abre solo el portal, entra a `192.168.4.1`).
   - Pulsa **Configure WiFi**, elige tu red (hotspot o Wi-Fi), escribe la contraseña y pega los datos que te mostró la App (**Nombre del ESP32**, **Host**, **Puerto** y **SSL**). Pulsa **Save** (el LCD cambiará a `Esperando / Permiso en App`).
4. **Autoriza el ESP32 en la App:** vuelve a la pantalla **Vincular ESP32** con Internet normal; en el **Paso 3** aparecerá tu ESP32 con su nombre → pulsa **`Permitir Conexión`**.
5. **Inicia sesión:** pulsa **`Continuar al Inicio de Sesión`** y entra con tu departamento.

### Credenciales de Acceso (PWA)
| Usuario | PIN | Permisos |
| :--- | :---: | :--- |
| `dpto1` | `1111` | Luces Dpto 1 + Áreas Comunes + Cámara |
| `dpto2` | `2222` | Luces Dpto 2 + Áreas Comunes + Cámara |
| `dpto3` | `3333` | Luces Dpto 3 + Áreas Comunes + Cámara |
| `admin` | `0000` | Los 3 Dptos + Áreas Comunes + Cámara |
