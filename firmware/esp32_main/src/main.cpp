/**
 * Smart Building IoT - Firmware ESP32 Principal (DevKit WROOM)
 * Arquitectura 100% no bloqueante basada en millis().
 * Opera de forma autónoma (RFID + Alarma Magnética + Servos + LCD) incluso sin Wi-Fi.
 */

#include <Arduino.h>
#include <WiFi.h>
#include <Preferences.h>
#include <WiFiManager.h>
#include <SPI.h>
#include <Wire.h>
#include <MFRC522.h>
#include <LiquidCrystal_I2C.h>
#include <ESP32Servo.h>
#include <WebSocketsClient.h>
#include <ArduinoJson.h>
#include "config.h"

// ============================================================================
// OBJETOS DE HARDWARE Y RED
// ============================================================================
MFRC522 mfrc522(PIN_RFID_SS, PIN_RFID_RST);
LiquidCrystal_I2C lcd(LCD_I2C_ADDR, 16, 2);
Servo servoCochera;
Servo servoCerrojo;
WebSocketsClient webSocket;
Preferences prefs;

// Configuración persistente (editable en el portal WiFiManager)
String cfgDeviceName = DEFAULT_DEVICE_NAME;
String cfgWsHost     = DEFAULT_WS_HOST;
uint16_t cfgWsPort   = DEFAULT_WS_PORT;
bool cfgUseSsl       = DEFAULT_USE_SSL;
bool shouldSaveConfig = false;

// ============================================================================
// ESTADO DEL EDIFICIO
// ============================================================================
struct BuildingState {
  // Luces Dpto 1, 2, 3 y Escaleras
  bool d1Sala = false, d1Dorm = false, d1Bano = false;
  bool d2Sala = false, d2Dorm = false, d2Bano = false;
  bool d3Sala = false, d3Dorm = false, d3Bano = false;
  bool escaleras = false;

  // Actuadores
  bool cocheraOpen = false;
  bool cerrojoUnlocked = false;

  // Seguridad
  bool doorOpen = false;
  bool intruderAlert = false;
  String lastAccessMessage = "Sistema listo";
};

BuildingState state;

// ============================================================================
// VARIABLES DE CONTROL NO BLOQUEANTE (millis)
// ============================================================================
// Servos con detach automático
bool cocheraMoving = false;
unsigned long cocheraMoveStart = 0;

bool cerrojoMoving = false;
unsigned long cerrojoMoveStart = 0;

// Auto-cierre de cerrojo por RFID (5s)
bool rfidAutoLockActive = false;
unsigned long rfidUnlockTime = 0;

// Sensor magnético (debounce)
bool lastReedRaw = false;
bool stableDoorOpen = false;
unsigned long lastReedDebounceTime = 0;

// Buzzer no bloqueante
enum BuzzerMode {
  BUZZER_IDLE,
  BUZZER_GRANTED,   // 1 pitido corto
  BUZZER_DENIED,    // 3 pitidos de alerta
  BUZZER_ALARM      // Alarma intermitente continua
};
BuzzerMode buzzerMode = BUZZER_IDLE;
unsigned long buzzerTimer = 0;
uint8_t buzzerStep = 0;
bool buzzerPinState = false;

// LCD mensajes temporales
bool lcdTempActive = false;
unsigned long lcdTempStart = 0;
unsigned long lcdTempDuration = 0;
String lcdCurrentLine1 = "";
String lcdCurrentLine2 = "";

// Caché dinámica de tarjetas RFID autorizadas (sincronizada por WS y persistida en NVS)
constexpr size_t MAX_AUTHORIZED_UIDS = 64;
String authorizedUids[MAX_AUTHORIZED_UIDS];
size_t authorizedUidCount = 0;

// RFID & Red
unsigned long lastRfidPoll = 0;
unsigned long lastWifiCheck = 0;
bool wsConnected = false;

// ============================================================================
// PROTOTIPOS
// ============================================================================
void applyAllLights();
void moveCochera(bool open);
void moveCerrojo(bool unlock);
void startBuzzerPattern(BuzzerMode mode);
void showLcdMessage(const String& line1, const String& line2, unsigned long tempDurationMs = 0);
void refreshIdleLcd();
void sendFullStateToServer();
void sendEventToServer(const char* level, const String& message, const String& uid = "", const char* eventType = "");
void handleServerCommand(const JsonDocument& doc);
void loadRfidCacheFromNvs();
void saveRfidCacheToNvs();

// ============================================================================
// UTILIDADES DE HARDWARE
// ============================================================================
void initPinsSafely() {
  const uint8_t lightPins[] = {
    PIN_D1_SALA, PIN_D1_DORM, PIN_D1_BANO,
    PIN_D2_SALA, PIN_D2_DORM, PIN_D2_BANO,
    PIN_D3_SALA, PIN_D3_DORM, PIN_D3_BANO,
    PIN_ESCALERAS
  };

  for (uint8_t pin : lightPins) {
    pinMode(pin, OUTPUT);
    digitalWrite(pin, LOW); // Crítico para pines de arranque (GPIO 2, 12, 15)
  }

  pinMode(PIN_BUZZER, OUTPUT);
  digitalWrite(PIN_BUZZER, LOW);

  // GPIO 34 es solo entrada; usa resistencia pull-up externa de 10kΩ
  pinMode(PIN_REED_DOOR, INPUT);
}

void applyAllLights() {
  digitalWrite(PIN_D1_SALA, state.d1Sala ? HIGH : LOW);
  digitalWrite(PIN_D1_DORM, state.d1Dorm ? HIGH : LOW);
  digitalWrite(PIN_D1_BANO, state.d1Bano ? HIGH : LOW);

  digitalWrite(PIN_D2_SALA, state.d2Sala ? HIGH : LOW);
  digitalWrite(PIN_D2_DORM, state.d2Dorm ? HIGH : LOW);
  digitalWrite(PIN_D2_BANO, state.d2Bano ? HIGH : LOW);

  digitalWrite(PIN_D3_SALA, state.d3Sala ? HIGH : LOW);
  digitalWrite(PIN_D3_DORM, state.d3Dorm ? HIGH : LOW);
  digitalWrite(PIN_D3_BANO, state.d3Bano ? HIGH : LOW);

  digitalWrite(PIN_ESCALERAS, state.escaleras ? HIGH : LOW);
}

void moveCochera(bool open) {
  state.cocheraOpen = open;
  if (!servoCochera.attached()) {
    servoCochera.attach(PIN_SERVO_COCHERA, 500, 2400);
  }
  servoCochera.write(open ? COCHERA_ANGLE_OPEN : COCHERA_ANGLE_CLOSED);
  cocheraMoving = true;
  cocheraMoveStart = millis();
}

void moveCerrojo(bool unlock) {
  state.cerrojoUnlocked = unlock;
  if (!servoCerrojo.attached()) {
    servoCerrojo.attach(PIN_SERVO_CERROJO, 500, 2400);
  }
  servoCerrojo.write(unlock ? CERROJO_ANGLE_UNLOCKED : CERROJO_ANGLE_LOCKED);
  cerrojoMoving = true;
  cerrojoMoveStart = millis();
}

void updateServos(unsigned long now) {
  // Detach automático tras completar movimiento para evitar zumbidos y caídas de voltaje
  if (cocheraMoving && (now - cocheraMoveStart >= SERVO_DETACH_DELAY_MS)) {
    servoCochera.detach();
    cocheraMoving = false;
  }

  if (cerrojoMoving && (now - cerrojoMoveStart >= SERVO_DETACH_DELAY_MS)) {
    servoCerrojo.detach();
    cerrojoMoving = false;
  }

  // Cierre automático tras 5 segundos de acceso RFID
  if (rfidAutoLockActive && (now - rfidUnlockTime >= RFID_UNLOCK_TIME_MS)) {
    rfidAutoLockActive = false;
    moveCerrojo(false);
    sendFullStateToServer();
    refreshIdleLcd();
  }
}

// ============================================================================
// BUZZER NO BLOQUEANTE
// ============================================================================
void setBuzzer(bool on) {
  buzzerPinState = on;
  digitalWrite(PIN_BUZZER, on ? HIGH : LOW);
}

void startBuzzerPattern(BuzzerMode mode) {
  buzzerMode = mode;
  buzzerStep = 0;
  buzzerTimer = millis();
  if (mode == BUZZER_IDLE) {
    setBuzzer(false);
  } else {
    setBuzzer(true);
  }
}

void updateBuzzer(unsigned long now) {
  switch (buzzerMode) {
    case BUZZER_IDLE:
      if (buzzerPinState) setBuzzer(false);
      break;

    case BUZZER_GRANTED:
      // 1 pitido corto de 160 ms
      if (now - buzzerTimer >= 160) {
        setBuzzer(false);
        buzzerMode = BUZZER_IDLE;
      }
      break;

    case BUZZER_DENIED:
      // 3 pitidos cortos: ON(120) OFF(100) ON(120) OFF(100) ON(120)
      if (buzzerStep % 2 == 0) { // estaba ON
        if (now - buzzerTimer >= 120) {
          setBuzzer(false);
          buzzerTimer = now;
          buzzerStep++;
          if (buzzerStep >= 5) {
            buzzerMode = BUZZER_IDLE;
          }
        }
      } else { // estaba OFF
        if (now - buzzerTimer >= 100) {
          setBuzzer(true);
          buzzerTimer = now;
          buzzerStep++;
        }
      }
      break;

    case BUZZER_ALARM:
      // Alarma intermitente continua (250ms ON / 250ms OFF)
      if (!state.intruderAlert) {
        setBuzzer(false);
        buzzerMode = BUZZER_IDLE;
        break;
      }
      if (now - buzzerTimer >= 250) {
        setBuzzer(!buzzerPinState);
        buzzerTimer = now;
      }
      break;
  }
}

// ============================================================================
// PANTALLA LCD 16x2 NO BLOQUEANTE
// ============================================================================
String pad16(const String& text) {
  String out = text.substring(0, 16);
  while (out.length() < 16) out += ' ';
  return out;
}

void writeLcdLines(const String& line1, const String& line2) {
  String l1 = pad16(line1);
  String l2 = pad16(line2);
  if (l1 != lcdCurrentLine1) {
    lcd.setCursor(0, 0);
    lcd.print(l1);
    lcdCurrentLine1 = l1;
  }
  if (l2 != lcdCurrentLine2) {
    lcd.setCursor(0, 1);
    lcd.print(l2);
    lcdCurrentLine2 = l2;
  }
}

void showLcdMessage(const String& line1, const String& line2, unsigned long tempDurationMs) {
  writeLcdLines(line1, line2);
  if (tempDurationMs > 0) {
    lcdTempActive = true;
    lcdTempStart = millis();
    lcdTempDuration = tempDurationMs;
  } else {
    lcdTempActive = false;
  }
}

void refreshIdleLcd() {
  if (lcdTempActive) return;

  if (state.intruderAlert) {
    writeLcdLines("ALERTA: INTRUSO!", "PUERTA FORZADA!");
    return;
  }

  String l1 = "Smart Building";
  String l2 = String(wsConnected ? "WiFi:OK " : "Local   ") +
              String(state.doorOpen ? "P:Abiert" : "P:Cerrad");
  writeLcdLines(l1, l2);
}

void updateLcd(unsigned long now) {
  if (lcdTempActive && (now - lcdTempStart >= lcdTempDuration)) {
    lcdTempActive = false;
    refreshIdleLcd();
  }
}

// ============================================================================
// LÓGICA DE SEGURIDAD (REED SWITCH + RFID)
// ============================================================================
void updateReedSwitch(unsigned long now) {
  bool rawOpen = (digitalRead(PIN_REED_DOOR) == HIGH); // HIGH = Abierta

  if (rawOpen != lastReedRaw) {
    lastReedDebounceTime = now;
    lastReedRaw = rawOpen;
  }

  if ((now - lastReedDebounceTime) >= REED_DEBOUNCE_MS && rawOpen != stableDoorOpen) {
    stableDoorOpen = rawOpen;
    state.doorOpen = stableDoorOpen;

    if (stableDoorOpen) {
      // Puerta principal se acaba de abrir: verificar si hubo autorización
      bool authorized = state.cerrojoUnlocked || rfidAutoLockActive;

      if (!authorized) {
        state.intruderAlert = true;
        state.lastAccessMessage = "ALERTA: Puerta abierta sin autorizacion!";
        startBuzzerPattern(BUZZER_ALARM);
        showLcdMessage("ALERTA: INTRUSO!", "PUERTA FORZADA!");
        sendEventToServer("danger", state.lastAccessMessage);
      } else {
        state.lastAccessMessage = "Puerta principal abierta (autorizada)";
        sendEventToServer("info", state.lastAccessMessage);
      }
    } else {
      state.lastAccessMessage = "Puerta principal cerrada";
      sendEventToServer("info", state.lastAccessMessage);
    }

    refreshIdleLcd();
    sendFullStateToServer();
  }
}

String normalizeUidString(const String& raw) {
  String out = raw;
  out.trim();
  out.toUpperCase();
  return out;
}

void loadRfidCacheFromNvs() {
  authorizedUidCount = 0;
  prefs.begin("rfid_cache", false);
  bool hasSynced = prefs.getBool("synced", false);

  if (hasSynced) {
    String rawList = prefs.getString("uids", "");
    int start = 0;
    while (start < (int)rawList.length() && authorizedUidCount < MAX_AUTHORIZED_UIDS) {
      int sep = rawList.indexOf('|', start);
      String token = (sep == -1) ? rawList.substring(start) : rawList.substring(start, sep);
      token = normalizeUidString(token);
      if (token.length() > 0) {
        authorizedUids[authorizedUidCount++] = token;
      }
      if (sep == -1) break;
      start = sep + 1;
    }
    Serial.printf("[RFID] Cargadas %u tarjetas autorizadas desde cache NVS.\n", (unsigned)authorizedUidCount);
  } else {
    for (size_t i = 0; i < AUTHORIZED_UID_COUNT && authorizedUidCount < MAX_AUTHORIZED_UIDS; i++) {
      String token = normalizeUidString(String(AUTHORIZED_UIDS[i]));
      if (token.length() > 0) {
        authorizedUids[authorizedUidCount++] = token;
      }
    }
    Serial.printf("[RFID] Sin cache NVS previo. Cargadas %u tarjetas de respaldo (config.h).\n", (unsigned)authorizedUidCount);
  }

  prefs.end();
}

void saveRfidCacheToNvs() {
  String joined = "";
  for (size_t i = 0; i < authorizedUidCount; i++) {
    if (i > 0) joined += "|";
    joined += authorizedUids[i];
  }

  prefs.begin("rfid_cache", false);
  prefs.putBool("synced", true);
  prefs.putString("uids", joined);
  prefs.end();
}

bool isUidAuthorized(const String& uid) {
  for (size_t i = 0; i < authorizedUidCount; i++) {
    if (uid.equalsIgnoreCase(authorizedUids[i])) {
      return true;
    }
  }
  return false;
}

String readRfidUid() {
  String uidStr = "";
  for (byte i = 0; i < mfrc522.uid.size; i++) {
    if (mfrc522.uid.uidByte[i] < 0x10) uidStr += "0";
    uidStr += String(mfrc522.uid.uidByte[i], HEX);
    if (i < mfrc522.uid.size - 1) uidStr += " ";
  }
  uidStr.toUpperCase();
  return uidStr;
}

void updateRfid(unsigned long now) {
  if (now - lastRfidPoll < 150) return;
  lastRfidPoll = now;

  if (!mfrc522.PICC_IsNewCardPresent() || !mfrc522.PICC_ReadCardSerial()) {
    return;
  }

  String uid = readRfidUid();
  Serial.print("[RFID] UID detectado: ");
  Serial.println(uid);

  if (isUidAuthorized(uid)) {
    // Si había alarma activa, una tarjeta válida la silencia
    if (state.intruderAlert) {
      state.intruderAlert = false;
    }

    startBuzzerPattern(BUZZER_GRANTED);
    showLcdMessage("Acceso Permitido", "Bienvenido", 3000);

    moveCerrojo(true);
    rfidAutoLockActive = true;
    rfidUnlockTime = now;

    state.lastAccessMessage = "Acceso RFID concedido (" + uid + ")";
    sendEventToServer("success", state.lastAccessMessage, uid, "rfid_granted");
    sendFullStateToServer();
  } else {
    startBuzzerPattern(BUZZER_DENIED);
    showLcdMessage("Acceso Denegado", "Tarjeta invalida", 2500);

    state.lastAccessMessage = "Intento RFID denegado (" + uid + ")";
    sendEventToServer("warning", state.lastAccessMessage, uid, "rfid_denied");
    sendFullStateToServer();
  }

  mfrc522.PICC_HaltA();
  mfrc522.PCD_StopCrypto1();
}

// ============================================================================
// SINCRONIZACIÓN WEBSOCKET Y WI-FI
// ============================================================================
void sendFullStateToServer() {
  if (!wsConnected) return;

  JsonDocument doc;
  doc["type"] = "esp32_state";

  JsonObject lights = doc["lights"].to<JsonObject>();
  JsonObject d1 = lights["dpto1"].to<JsonObject>();
  d1["sala"] = state.d1Sala;
  d1["dormitorio"] = state.d1Dorm;
  d1["bano"] = state.d1Bano;

  JsonObject d2 = lights["dpto2"].to<JsonObject>();
  d2["sala"] = state.d2Sala;
  d2["dormitorio"] = state.d2Dorm;
  d2["bano"] = state.d2Bano;

  JsonObject d3 = lights["dpto3"].to<JsonObject>();
  d3["sala"] = state.d3Sala;
  d3["dormitorio"] = state.d3Dorm;
  d3["bano"] = state.d3Bano;

  lights["escaleras"] = state.escaleras;

  JsonObject actuators = doc["actuators"].to<JsonObject>();
  actuators["cocheraOpen"] = state.cocheraOpen;
  actuators["cerrojoUnlocked"] = state.cerrojoUnlocked;

  JsonObject sec = doc["security"].to<JsonObject>();
  sec["doorOpen"] = state.doorOpen;
  sec["intruderAlert"] = state.intruderAlert;
  sec["lastAccessMessage"] = state.lastAccessMessage;

  String out;
  serializeJson(doc, out);
  webSocket.sendTXT(out);
}

void sendEventToServer(const char* level, const String& message, const String& uid, const char* eventType) {
  if (!wsConnected) return;

  JsonDocument doc;
  doc["type"] = "esp32_event";
  doc["level"] = level;
  doc["message"] = message;
  doc["doorOpen"] = state.doorOpen;
  doc["intruderAlert"] = state.intruderAlert;
  if (uid.length() > 0) {
    doc["uid"] = uid;
  }
  if (eventType != nullptr && eventType[0] != '\0') {
    doc["eventType"] = eventType;
  }

  String out;
  serializeJson(doc, out);
  webSocket.sendTXT(out);
}

void applyLightChannel(const String& dept, const String& room, bool val) {
  if (dept == "common" && room == "escaleras") {
    state.escaleras = val;
  } else if (dept == "dpto1") {
    if (room == "sala") state.d1Sala = val;
    else if (room == "dormitorio") state.d1Dorm = val;
    else if (room == "bano") state.d1Bano = val;
  } else if (dept == "dpto2") {
    if (room == "sala") state.d2Sala = val;
    else if (room == "dormitorio") state.d2Dorm = val;
    else if (room == "bano") state.d2Bano = val;
  } else if (dept == "dpto3") {
    if (room == "sala") state.d3Sala = val;
    else if (room == "dormitorio") state.d3Dorm = val;
    else if (room == "bano") state.d3Bano = val;
  }
  applyAllLights();
}

void handleServerCommand(const JsonDocument& doc) {
  String type = doc["type"] | "";

  if (type == "pending_approval") {
    showLcdMessage("Esperando", "Permiso en App", 4000);
    return;
  }

  if (type == "sync_rfid") {
    if (!doc["uids"].isNull()) {
      JsonArrayConst uidsArray = doc["uids"].as<JsonArrayConst>();
      authorizedUidCount = 0;
      for (JsonVariantConst item : uidsArray) {
        if (authorizedUidCount >= MAX_AUTHORIZED_UIDS) break;
        String uid = normalizeUidString(item.as<String>());
        if (uid.length() > 0) {
          authorizedUids[authorizedUidCount++] = uid;
        }
      }
      saveRfidCacheToNvs();
      Serial.printf("[RFID] Sincronizadas %u tarjetas desde servidor y guardadas en NVS.\n", (unsigned)authorizedUidCount);
    }
    return;
  }

  if (type == "sync") {
    JsonObjectConst lights = doc["lights"];
    if (!lights.isNull()) {
      state.d1Sala = lights["dpto1"]["sala"] | state.d1Sala;
      state.d1Dorm = lights["dpto1"]["dormitorio"] | state.d1Dorm;
      state.d1Bano = lights["dpto1"]["bano"] | state.d1Bano;

      state.d2Sala = lights["dpto2"]["sala"] | state.d2Sala;
      state.d2Dorm = lights["dpto2"]["dormitorio"] | state.d2Dorm;
      state.d2Bano = lights["dpto2"]["bano"] | state.d2Bano;

      state.d3Sala = lights["dpto3"]["sala"] | state.d3Sala;
      state.d3Dorm = lights["dpto3"]["dormitorio"] | state.d3Dorm;
      state.d3Bano = lights["dpto3"]["bano"] | state.d3Bano;

      state.escaleras = lights["escaleras"] | state.escaleras;
      applyAllLights();
    }
    sendFullStateToServer();
    return;
  }

  if (type == "cmd") {
    String action = doc["action"] | "";

    if (action == "set_light") {
      applyLightChannel(doc["dept"] | "", doc["room"] | "", doc["state"] | false);
      sendFullStateToServer();
    } else if (action == "set_cochera") {
      moveCochera(doc["state"] | false);
      sendFullStateToServer();
    } else if (action == "set_cerrojo") {
      bool unlock = doc["state"] | false;
      rfidAutoLockActive = false; // Control manual desde App anula el auto-cierre RFID
      moveCerrojo(unlock);
      if (unlock) {
        showLcdMessage("Puerta Abierta", "Control App", 2000);
      } else {
        showLcdMessage("Puerta Cerrada", "Control App", 2000);
      }
      sendFullStateToServer();
    } else if (action == "silence_alarm") {
      state.intruderAlert = false;
      startBuzzerPattern(BUZZER_IDLE);
      showLcdMessage("Alarma Silenciada", "Desde App", 2000);
      refreshIdleLcd();
      sendFullStateToServer();
    }
  }
}

void webSocketEvent(WStype_t type, uint8_t* payload, size_t length) {
  switch (type) {
    case WStype_DISCONNECTED:
      wsConnected = false;
      Serial.println("[WS] Desconectado del servidor");
      refreshIdleLcd();
      break;

    case WStype_CONNECTED:
      wsConnected = true;
      Serial.println("[WS] Conectado al servidor!");
      refreshIdleLcd();
      sendFullStateToServer();
      break;

    case WStype_ERROR:
      Serial.println("[WS] Error en conexion SSL/WebSocket");
      break;

    case WStype_TEXT: {
      JsonDocument doc;
      DeserializationError err = deserializeJson(doc, payload, length);
      if (!err) {
        handleServerCommand(doc);
      }
      break;
    }

    default:
      break;
  }
}

void saveConfigCallback() {
  shouldSaveConfig = true;
}

String urlEncodeSimple(const String& s) {
  String out = "";
  for (size_t i = 0; i < s.length(); i++) {
    char c = s.charAt(i);
    if (isalnum(c) || c == '-' || c == '_') out += c;
    else if (c == ' ') out += "%20";
  }
  return out;
}

void setupWifiAndPortal() {
  prefs.begin("smarttower", false);
  cfgDeviceName = prefs.getString("devName", DEFAULT_DEVICE_NAME);
  cfgWsHost     = prefs.getString("wsHost",  DEFAULT_WS_HOST);
  cfgWsPort     = prefs.getUShort("wsPort",  DEFAULT_WS_PORT);
  cfgUseSsl     = prefs.getBool("useSsl",    DEFAULT_USE_SSL);

  WiFiManager wm;
  wm.setSaveConfigCallback(saveConfigCallback);
  wm.setConfigPortalTimeout(AP_SETUP_TIMEOUT_S);

  char portBuf[8];
  snprintf(portBuf, sizeof(portBuf), "%u", cfgWsPort);
  char sslBuf[4];
  snprintf(sslBuf, sizeof(sslBuf), "%s", cfgUseSsl ? "1" : "0");

  WiFiManagerParameter pDevName("devname", "Nombre del ESP32", cfgDeviceName.c_str(), 32);
  WiFiManagerParameter pWsHost("wshost", "Host del Servidor (ej. app.onrender.com)", cfgWsHost.c_str(), 64);
  WiFiManagerParameter pWsPort("wsport", "Puerto (443 nube / 3000 local)", portBuf, 6);
  WiFiManagerParameter pUseSsl("usessl", "Usar SSL wss:// (1=Si, 0=No)", sslBuf, 2);

  wm.addParameter(&pDevName);
  wm.addParameter(&pWsHost);
  wm.addParameter(&pWsPort);
  wm.addParameter(&pUseSsl);

  showLcdMessage("Portal WiFi:", "SmartTower-Setup");
  if (!wm.autoConnect(AP_SETUP_SSID)) {
    Serial.println("[WiFi] Timeout del portal. Operando en modo local autonomo.");
  }

  if (shouldSaveConfig) {
    cfgDeviceName = String(pDevName.getValue());
    cfgWsHost     = String(pWsHost.getValue());
    cfgWsPort     = (uint16_t)String(pWsPort.getValue()).toInt();
    cfgUseSsl     = (String(pUseSsl.getValue()) == "1");

    prefs.putString("devName", cfgDeviceName);
    prefs.putString("wsHost",  cfgWsHost);
    prefs.putUShort("wsPort",  cfgWsPort);
    prefs.putBool("useSsl",    cfgUseSsl);
    Serial.println("[Config] Parametros guardados en NVS.");
  }
  prefs.end();
}

void updateWifiAndWs(unsigned long now) {
  if (WiFi.status() != WL_CONNECTED) {
    if (wsConnected) {
      wsConnected = false;
      refreshIdleLcd();
    }
    if (now - lastWifiCheck >= WIFI_RETRY_INTERVAL_MS) {
      lastWifiCheck = now;
      Serial.println("[WiFi] Reconectando...");
      WiFi.reconnect();
    }
    return;
  }

  webSocket.loop();
}

// ============================================================================
// SETUP Y LOOP PRINCIPAL
// ============================================================================
void setup() {
  // 1. Asegurar pines de arranque y relés/LEDs en LOW inmediatamente
  initPinsSafely();

  Serial.begin(115200);
  Serial.println("\n=== Smart Building ESP32 Iniciando ===");

  // 2. Inicializar I2C y LCD 16x2
  Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL);
  lcd.init();
  lcd.backlight();
  showLcdMessage("Smart Building", "Iniciando...");

  // 3. Inicializar SPI, RC522 y caché local de tarjetas RFID (NVS o respaldo config.h)
  loadRfidCacheFromNvs();
  SPI.begin(PIN_RFID_SCK, PIN_RFID_MISO, PIN_RFID_MOSI, PIN_RFID_SS);
  mfrc522.PCD_Init();
  Serial.println("[RFID] RC522 listo");

  // 4. Posición inicial segura de servos (con detach automático en loop)
  ESP32PWM::allocateTimer(0);
  ESP32PWM::allocateTimer(1);
  servoCochera.setPeriodHertz(50);
  servoCerrojo.setPeriodHertz(50);
  moveCochera(false);
  moveCerrojo(false);

  // 5. Leer estado inicial del Reed Switch
  stableDoorOpen = (digitalRead(PIN_REED_DOOR) == HIGH);
  lastReedRaw = stableDoorOpen;
  state.doorOpen = stableDoorOpen;

  // 6. Iniciar Wi-Fi (con Portal Captivo WiFiManager) y WebSocket
  setupWifiAndPortal();
  lastWifiCheck = millis();

  String macId = WiFi.macAddress();
  macId.replace(":", "");
  String wsPath = "/?client=esp32&deviceId=" + macId + "&deviceName=" + urlEncodeSimple(cfgDeviceName);

  Serial.printf("[DEBUG] Host: '%s' | Puerto: %d | SSL: %d\n", cfgWsHost.c_str(), cfgWsPort, cfgUseSsl);

  if (cfgUseSsl) {
    webSocket.beginSSL(cfgWsHost.c_str(), cfgWsPort, wsPath.c_str());
  } else {
    webSocket.begin(cfgWsHost.c_str(), cfgWsPort, wsPath.c_str());
  }
  webSocket.onEvent(webSocketEvent);
  webSocket.setReconnectInterval(3000);

  refreshIdleLcd();
}

void loop() {
  unsigned long now = millis();

  updateServos(now);
  updateBuzzer(now);
  updateLcd(now);
  updateReedSwitch(now);
  updateRfid(now);
  updateWifiAndWs(now);
}
