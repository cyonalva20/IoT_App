#ifndef CONFIG_H
#define CONFIG_H

#include <Arduino.h>

// ============================================================================
// 1. CONFIGURACIÓN WI-FI Y SERVIDOR WEBSOCKET
// ============================================================================
#define WIFI_SSID           "TU_RED_WIFI"
#define WIFI_PASSWORD       "TU_PASSWORD_WIFI"

#define WS_SERVER_HOST      "192.168.1.100"   // IP local de tu PC con el backend Node.js
#define WS_SERVER_PORT      3000
#define WS_SERVER_PATH      "/?client=esp32&token=smartbuilding-esp32-key"

// ============================================================================
// 2. MAPEO DE PINES DEFINITIVO (ESP32 DevKit WROOM - SIN EXPANSORES)
// ============================================================================

// A. Iluminación (10 canales independientes, lógica activa HIGH)
// Departamento 1
#define PIN_D1_SALA         4
#define PIN_D1_DORM         16
#define PIN_D1_BANO         17

// Departamento 2
#define PIN_D2_SALA         26
#define PIN_D2_DORM         27
#define PIN_D2_BANO         32

// Departamento 3 (GPIO 2 y 12 son pines de arranque: iniciar en LOW)
#define PIN_D3_SALA         33
#define PIN_D3_DORM         2
#define PIN_D3_BANO         12

// Áreas Comunes (Transistor NPN 2N2222, GPIO 15 es pin de arranque: iniciar en LOW)
#define PIN_ESCALERAS       15

// B. Lector RFID RC522 (Bus SPI)
#define PIN_RFID_SS         5
#define PIN_RFID_SCK        18
#define PIN_RFID_MOSI       23
#define PIN_RFID_MISO       19
// RST conectado fijo a 3.3V -> MFRC522::UNUSED_PIN (255 / UINT8_MAX)
#define PIN_RFID_RST        255

// C. Pantalla LCD 16x2 (Bus I2C)
#define PIN_I2C_SDA         21
#define PIN_I2C_SCL         22
#define LCD_I2C_ADDR        0x27   // Cambiar a 0x3F si tu módulo I2C usa esa dirección

// D. Sensor Magnético de Puerta (Reed Switch)
// Solo entrada, pull-up externo 10k a 3.3V. LOW = Cerrada, HIGH = Abierta
#define PIN_REED_DOOR       34

// E. Buzzer (Alarma / Feedback)
#define PIN_BUZZER          25

// F. Servomotores (ESP32Servo)
#define PIN_SERVO_COCHERA   13
#define PIN_SERVO_CERROJO   14

// ============================================================================
// 3. PARÁMETROS DE ACTUADORES Y TIEMPOS (ms)
// ============================================================================
#define COCHERA_ANGLE_CLOSED    0
#define COCHERA_ANGLE_OPEN      95

#define CERROJO_ANGLE_LOCKED    0
#define CERROJO_ANGLE_UNLOCKED  90

#define SERVO_DETACH_DELAY_MS   650    // Tiempo para completar giro antes de detach()
#define RFID_UNLOCK_TIME_MS     5000   // 5 segundos puerta abierta tras RFID válido
#define REED_DEBOUNCE_MS        60     // Antirrebote del sensor magnético
#define WIFI_RETRY_INTERVAL_MS  10000  // Reintento Wi-Fi no bloqueante

// ============================================================================
// 4. TARJETAS RFID AUTORIZADAS (UID en mayúsculas separado por espacios)
// ============================================================================
// Nota: Al acercar cualquier tarjeta al lector, su UID se imprimirá en el
// Monitor Serie (115200 baud) para que puedas agregarlo aquí fácilmente.
static const char* AUTHORIZED_UIDS[] = {
    "A1 B2 C3 D4",
    "12 34 56 78",
    "DE AD BE EF"
};
static const size_t AUTHORIZED_UID_COUNT = sizeof(AUTHORIZED_UIDS) / sizeof(AUTHORIZED_UIDS[0]);

#endif // CONFIG_H
