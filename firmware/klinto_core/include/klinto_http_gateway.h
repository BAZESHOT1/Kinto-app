/**
 * HTTP/HTTPS-транспорт шлюза KMesh_v1.
 *
 * Зачем: MQTT-брокер не является обязательной частью Hub. Если брокера нет,
 * шлюз обязан доставлять пакеты обычным REST-транспортом и забирать ответы
 * коротким поллингом:
 *
 *   POST /v1/kmesh/v1/relay?kind=archive|presence
 *   GET  /v1/kmesh/v1/downlink?gateway_id=<id>&since=<cursor>
 *
 * Авторизация — общий ключ меша (x-kmesh-key) либо токен модуля.
 */
#ifndef KLINTO_HTTP_GATEWAY_H
#define KLINTO_HTTP_GATEWAY_H

#include "klinto_config.h"
#include "klinto_gateway.h"

#if defined(ESP32)

#include <Arduino.h>
#include <WiFiClient.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>

class HttpGatewayTransport : public IGatewayTransport {
 public:
  HttpGatewayTransport();
  void init(const kl_config_t *cfg);

  bool connect() override;
  void disconnect() override;
  bool connected() const override;
  bool publish(const char *topic, const uint8_t *data, size_t len) override;
  bool batching() const override { return true; }
  int read(char *topic, size_t topic_cap, uint8_t *data, size_t data_cap) override;
  bool fetch_bans(uint32_t since, kl_ban_event_t *out, uint8_t max, uint8_t *n, bool *more) override;
  void loop() override;
  /** STA-подключение идёт прямо сейчас: радио трогать нельзя (уведёт с канала AP посреди auth). */
  bool wifiAttempting() const { return wifi_attempting_; }
  /** Закрыть постоянное соединение с Hub (освободить память TLS перед OTA-запросами). */
  void release();
  /** Выдача ключа: отдать Hub подписанный запрос узла и получить зашифрованный ответ. Только из задачи шлюза. */
  bool enroll(uint32_t node_id, const uint8_t *request, size_t len, uint8_t *response, size_t cap, size_t *out_len);

 private:
  bool post(const String &url, const char *body, size_t len);
  bool poll_downlink(uint32_t now_ms);
  int next_downlink(uint8_t *data, size_t data_cap);
  bool build_ack(uint32_t dst_node, uint32_t packet_id, uint8_t *out, size_t cap, size_t *len);

  kl_config_t cfg_;
  bool tls_;
  bool enabled_;
  WiFiClient plain_;
  WiFiClientSecure tls_client_;
  /* Один HTTPClient на всё время: keep-alive, без нового TLS-рукопожатия на каждый пакет (куча и задержка). */
  HTTPClient http_;
  /* read_timeout_ms: свой таймаут чтения для коротких запросов (опрос downlink). */
  bool open_request(const String &url, uint32_t read_timeout_ms = 0);
  /* Восстановление Wi-Fi без потери mesh: редкие попытки на прежнем канале вместо непрерывных скачков по каналам. */
  void wifi_tick(uint32_t now_ms);
  uint8_t wifi_channel_ = 0;
  uint8_t wifi_attempts_ = 0;
  bool wifi_attempting_ = false;
  bool wifi_was_up_ = false;
  uint32_t wifi_attempt_ms_ = 0;
  uint32_t wifi_down_since_ = 0;
  /* Сторож фрагментации кучи: подряд идущие замеры max-блока ниже порога. */
  uint8_t heap_low_streak_ = 0;
  void add_auth_headers();
  /* Тело ответа с жёстким пределом времени. HTTPClient::getString() читает без таймаута: на испорченном
   * keep-alive соединении он крутился бесконечно и останавливал весь шлюз. out==nullptr — только дочитать. */
  bool read_body(char *out, size_t cap, size_t *len);
  bool read_exact(size_t n, uint32_t deadline_ms, char *out, size_t cap, size_t *used);
  int read_line(char *line, size_t cap, uint32_t deadline_ms);
  char base_[192];
  char key_hex_[65];
  uint32_t cursor_;
  uint32_t last_poll_ms_;
  /* Интервал опроса downlink: Hub может ускорить его на время звонка (поле poll_ms в ответе). */
  uint32_t poll_interval_ms_ = 700;
  uint32_t busy_until_ms_ = 0; /* до этого времени опрос частый */
  char body_[4096];
  char ban_body_[1100]; /* события бана (до 4 по ~230 байт): отдельный буфер, чтобы не затереть неразобранные пакеты downlink */
  size_t body_len_;
  size_t parse_pos_;
};

#endif  // ESP32
#endif  // KLINTO_HTTP_GATEWAY_H
