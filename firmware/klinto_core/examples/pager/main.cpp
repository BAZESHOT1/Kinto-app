/**
 * Пейджер на модуле сети: раз в минуту читает последние чаты через kMesh и пишет в Serial (замените на свой дисплей).
 * Wi-Fi не нужен. Модуль остаётся обычным модулем сети, его можно сделать публичным: гости ключ не получают.
 *
 * 1. Прошейте: pio run -e pager -t upload
 * 2. В приложении: kMesh → ваш модуль → «API-ключ модуля» → выдать.
 *
 * Обычные обновления Kinto такую прошивку не заменяют (KL_CUSTOM_BUILD).
 */
#include <Arduino.h>
#include <ArduinoJson.h>

#include "config.h"
#include "klinto_ota_esp32.h"
#include "klinto_runtime.h"

static void on_chats(void *, int status, const char *body, size_t len) {
  JsonDocument doc;
  if (status != 200 || deserializeJson(doc, body, len)) {
    Serial.printf("[pager] нет данных (код %d)\n", status);
    return;
  }
  for (JsonObject chat : doc.as<JsonArray>()) {
    Serial.printf("[pager] %s: непрочитанных %d\n", (const char *)(chat["title"] | "Чат"), (int)(chat["unread"] | 0));
  }
}

void setup() {
  Serial.begin(115200);
  kl_ota_esp32_early_guard();
  KlintoNode::instance().begin();
}

void loop() {
  static uint32_t next = 20000;
  KlintoNode::instance().loop();
  KlintoMeshApi &api = KlintoNode::instance().api();
  if ((int32_t)(millis() - next) >= 0) {
    next = millis() + 60000;
    if (!api.ready()) Serial.println("[pager] ключ не выдан: откройте страницу модуля в приложении");
    else api.request("GET", "/v1/chats?limit=3", nullptr, on_chats, nullptr);
  }
}
