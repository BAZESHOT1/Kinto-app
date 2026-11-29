/**
 * Клиент API Kinto для ESP32 с Wi-Fi: доступ к аккаунту по API-ключу (kpk_…), выпущенному в приложении
 * (Настройки → API-ключи). Годится для кастомных модулей: монитор ваших модулей на дисплее, лёгкий клиент чата и т.п.
 *
 * Ключ работает только в рамках выбранных вами прав и отключается/перевыпускается в приложении. Храните его
 * в pio/local.h (в git не попадает) или в NVS, не вшивайте в публичный код.
 *
 *   KlintoApi api;
 *   api.begin("https://hub.kintoapp.xyz", KL_API_KEY);
 *   int status; String json = api.get("/v1/kmesh/v1/modules", &status);
 *   String r = api.postJson("/v1/chats/<id>/messages", "{...}", &status);
 *
 * TLS проверяется по встроенному набору корневых сертификатов Arduino-ESP32.
 */
#ifndef KLINTO_API_CLIENT_H
#define KLINTO_API_CLIENT_H

#include <Arduino.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>

extern const uint8_t kl_ca_bundle_start[] asm("_binary_x509_crt_bundle_start");
extern const uint8_t kl_ca_bundle_end[] asm("_binary_x509_crt_bundle_end");

class KlintoApi {
 public:
  void begin(const char *hub_url, const char *api_key) {
    base_ = hub_url ? hub_url : "";
    while (base_.endsWith("/")) base_.remove(base_.length() - 1);
    key_ = api_key ? api_key : "";
    tls_.setCACertBundle(kl_ca_bundle_start, (size_t)(kl_ca_bundle_end - kl_ca_bundle_start));
  }

  /** GET path (например "/v1/me"). Возвращает тело ответа; *status — HTTP-код (<=0 — ошибка сети). */
  String get(const String &path, int *status = nullptr) { return request("GET", path, nullptr, status); }

  /** POST JSON. */
  String postJson(const String &path, const String &json, int *status = nullptr) {
    return request("POST", path, &json, status);
  }

  /** PATCH JSON (например, профиль). */
  String patchJson(const String &path, const String &json, int *status = nullptr) {
    return request("PATCH", path, &json, status);
  }

 private:
  String request(const char *method, const String &path, const String *body, int *status) {
    String out;
    if (status) *status = -1;
    if (WiFi.status() != WL_CONNECTED || key_.isEmpty() || base_.isEmpty()) return out;
    HTTPClient http;
    http.setTimeout(8000);
    if (!http.begin(tls_, base_ + path)) return out;
    http.addHeader("authorization", String("Bearer ") + key_);
    if (body) http.addHeader("content-type", "application/json");
    const int code = http.sendRequest(method, body ? (uint8_t *)body->c_str() : nullptr, body ? body->length() : 0);
    if (status) *status = code;
    if (code > 0) out = http.getString();
    http.end();
    return out;
  }

  WiFiClientSecure tls_;
  String base_;
  String key_;
};

#endif  // KLINTO_API_CLIENT_H
