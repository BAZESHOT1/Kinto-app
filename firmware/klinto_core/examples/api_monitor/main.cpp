/**
 * Пример кастомного модуля: раз в минуту читает список ваших модулей Kinto по API-ключу и пишет сводку в Serial
 * (вместо Serial можно рисовать на дисплее). Нужны права ключа «modules.read».
 *
 * pio/local.h (в git не попадает):
 *   #define KL_WIFI_SSID "..."
 *   #define KL_WIFI_PASS "..."
 *   #define KL_API_KEY   "kpk_..."
 * Сборка: pio run -e api_monitor -t upload
 */
#include <Arduino.h>
#include <WiFi.h>
#include <ArduinoJson.h>
#include "klinto_api_client.h"
#if __has_include("local.h")
#include "local.h"
#endif
#ifndef KL_API_KEY
#error "Задайте KL_WIFI_SSID, KL_WIFI_PASS и KL_API_KEY в pio/local.h (см. комментарий в начале файла)"
#endif

static KlintoApi api;

void setup() {
  Serial.begin(115200);
  WiFi.mode(WIFI_STA);
  WiFi.begin(KL_WIFI_SSID, KL_WIFI_PASS);
  api.begin("https://hub.kintoapp.xyz", KL_API_KEY);
}

void loop() {
  if (WiFi.status() == WL_CONNECTED) {
    int status = 0;
    const String body = api.get("/v1/kmesh/v1/modules", &status);
    if (status == 200) {
      JsonDocument doc;
      if (!deserializeJson(doc, body)) {
        JsonArray mods = doc["modules"].as<JsonArray>();
        int online = 0;
        for (JsonObject m : mods) {
          if (m["online"] | false) online++;
          Serial.printf("%s  %s\n", (m["online"] | false) ? "●" : "○", (const char *)(m["customName"] | m["moduleMac"] | "?"));
        }
        Serial.printf("Модулей: %u, на связи: %d\n", (unsigned)mods.size(), online);
      }
    } else {
      Serial.printf("API: HTTP %d\n", status);
    }
  }
  delay(60000);
}
