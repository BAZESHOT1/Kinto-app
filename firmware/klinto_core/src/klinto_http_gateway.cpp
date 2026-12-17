#include "klinto_http_gateway.h"

#include <stdint.h>
extern volatile uint32_t g_kl_hub_ok_ms;

#if defined(ESP32)

#include <HTTPClient.h>
#include <esp_wifi.h>
#include <WiFi.h>
#include <string.h>
#include <sys/time.h>

#include "klinto_packet.h"
#include "klinto_util.h"
#include "klinto_platform_esp32.h"

#ifndef KL_GATEWAY_POLL_MS
#define KL_GATEWAY_POLL_MS 700u
#endif

namespace {

bool starts_with(const char *s, const char *prefix) {
  return s && prefix && strncmp(s, prefix, strlen(prefix)) == 0;
}

/* Код mbedTLS последней TLS-ошибки: без него «status=-1» неотличим от обрыва TCP. */
void log_tls_error(WiFiClientSecure &client) {
  char err[96];
  err[0] = '\0';
  client.lastError(err, sizeof(err));
  Serial.printf("[gw] tls err heap=%u largest=%u: %s\n", (unsigned)ESP.getFreeHeap(),
                (unsigned)ESP.getMaxAllocHeap(), err);
}

void trim_trailing_slashes(char *url) {
  if (!url) return;
  size_t n = strlen(url);
  while (n > 0 && url[n - 1] == '/') url[--n] = '\0';
}

/** Достаёт беззнаковое число по ключу "key": из плоского JSON-объекта. */
bool json_uint(const char *begin, const char *end, const char *key, uint32_t *out) {
  if (!begin || !end || !key || !out) return false;
  const size_t key_len = strlen(key);
  for (const char *p = begin; p + key_len + 2 < end; ++p) {
    if (*p != '"' || strncmp(p + 1, key, key_len) != 0 || p[1 + key_len] != '"') continue;
    p += key_len + 2;
    while (p < end && (*p == ' ' || *p == ':')) ++p;
    if (p >= end || *p < '0' || *p > '9') return false;
    uint32_t value = 0;
    while (p < end && *p >= '0' && *p <= '9') {
      value = value * 10u + (uint32_t)(*p - '0');
      ++p;
    }
    *out = value;
    return true;
  }
  return false;
}

}  // namespace

HttpGatewayTransport::HttpGatewayTransport()
    : tls_(false),
      enabled_(false),
      cursor_(0),
      last_poll_ms_(0),
      body_len_(0),
      parse_pos_(0) {
  base_[0] = '\0';
  key_hex_[0] = '\0';
  body_[0] = '\0';
  memset(&cfg_, 0, sizeof(cfg_));
}

void HttpGatewayTransport::init(const kl_config_t *cfg) {
  if (cfg) cfg_ = *cfg;
  tls_ = starts_with(cfg_.hub_url, "https://");
  enabled_ = starts_with(cfg_.hub_url, "http://") || tls_;
  snprintf(base_, sizeof(base_), "%s", cfg_.hub_url);
  trim_trailing_slashes(base_);
  key_hex_[0] = '\0';
  if (cfg_.has_temp_key) {
    kl_hex_encode(cfg_.temp_mesh_key, sizeof(cfg_.temp_mesh_key), key_hex_, sizeof(key_hex_),
                  false);
  }
  if (tls_) {
    tls_client_.setInsecure();
    tls_client_.setHandshakeTimeout(30);
  }
  if (cfg_.wifi_channel >= 1 && cfg_.wifi_channel <= 13) wifi_channel_ = cfg_.wifi_channel;
  cursor_ = 0;
  body_len_ = 0;
  parse_pos_ = 0;
}

bool HttpGatewayTransport::connect() {
  if (!enabled_) return false;
  if (WiFi.status() == WL_CONNECTED) return true;
  /* Переподключением занимается wifi_tick(): вызывать reconnect отсюда нельзя — радио уходит с канала сети mesh. */
  return false;
}

void HttpGatewayTransport::wifi_tick(uint32_t now_ms) {
  if (!enabled_) return;
  if (WiFi.status() == WL_CONNECTED) {
    wifi_channel_ = (uint8_t)WiFi.channel();
    wifi_was_up_ = true;
    wifi_attempting_ = false;
    wifi_attempts_ = 0;
    wifi_down_since_ = 0;
    return;
  }
  if (!wifi_down_since_) {
    wifi_down_since_ = now_ms ? now_ms : 1;
    wifi_attempt_ms_ = now_ms - 15000u; /* первая попытка через 5 с */
    release();
    Serial.println("[gw] wifi lost: mesh stays on the channel");
  }
  /* Сторож фрагментации кучи: длинная работа шлюза (TLS-рукопожатия вперемешку с
   * mesh-трафиком) со временем дробит кучу, и mbedTLS молча перестаёт выделять
   * блок под рукопожатие («SSL - Memory allocation failed») — меш копит очередь
   * на минуты, хотя радио живое. Три замера подряд ниже порога = ребут;
   * порог 40 КБ: рукопожатию нужен непрерывный блок ~36 КБ + запас. */
  if (ESP.getMaxAllocHeap() < 40000u) {
    if (++heap_low_streak_ >= 3) {
      Serial.printf("[gw] heap low %u (max block) %us: restart\n", (unsigned)ESP.getMaxAllocHeap(), (unsigned)(now_ms / 1000u));
      Serial.flush();
      ESP.restart();
    }
  } else {
    heap_low_streak_ = 0;
  }
  /* Драйвер иногда «застревает» в отказах (reason=15, а после flap'а connect отвечает
   * ESP_ERR_WIFI_NOT_STARTED) до перезагрузки, хотя роутер исправен. 90 с: дольше без
   * аплинка шлюз всё равно бесполезен для меша, а ребут поднимает драйвер заново. */
  if (now_ms - wifi_down_since_ >= 90000u) {
    Serial.println("[gw] wifi down 90s: restart");
    Serial.flush();
    ESP.restart();
  }
  if (wifi_attempting_) {
    if (now_ms - wifi_attempt_ms_ < 8000u) return;
    wifi_attempting_ = false;
    esp_wifi_disconnect(); /* прекращаем поиск и возвращаем радио на канал сети */
    if (wifi_channel_) esp_wifi_set_channel(wifi_channel_, WIFI_SECOND_CHAN_NONE);
    return;
  }
  if (now_ms - wifi_attempt_ms_ < 20000u) return;
  wifi_attempt_ms_ = now_ms;
  wifi_attempting_ = true;
  wifi_attempts_++;
  wifi_config_t sta;
  if (esp_wifi_get_config(WIFI_IF_STA, &sta) == ESP_OK) {
    /* Имя и пароль задаём на каждой попытке из своих настроек: конфигурация драйвера могла быть сброшена. */
    char ssid[64] = {0};
    char pass[64] = {0};
    kl_nvs_get_str("wifi", "ssid", ssid, sizeof(ssid));
    kl_nvs_get_str("wifi", "pass", pass, sizeof(pass));
#ifdef KL_WIFI_SSID
    if (!ssid[0]) {
      strncpy(ssid, KL_WIFI_SSID, sizeof(ssid) - 1);
      strncpy(pass, KL_WIFI_PASS, sizeof(pass) - 1);
    }
#endif
    if (ssid[0]) {
      memset(sta.sta.ssid, 0, sizeof(sta.sta.ssid));
      memset(sta.sta.password, 0, sizeof(sta.sta.password));
      memcpy(sta.sta.ssid, ssid, strnlen(ssid, sizeof(sta.sta.ssid)));
      memcpy(sta.sta.password, pass, strnlen(pass, sizeof(sta.sta.password)));
    }
    /* Известный канал AP — подключаемся сразу на нём; неизвестен (никогда не подключались) — 0 = полный скан.
     * Во время попытки радио не трогаем вообще (см. KlintoNode::loop): сдвиг канала посреди auth = reason=2. */
    sta.sta.channel = wifi_channel_;
    /* bssid_set не сбрасываем: драйверный конфиг после boot-begin уже пинит BSSID AP,
     * а без пина auth на HT40/ch12-13 срывается чаще. */
    esp_wifi_disconnect();
    esp_wifi_set_config(WIFI_IF_STA, &sta);
  }
  esp_err_t rc = esp_wifi_connect();
  /* ESP_ERR_WIFI_NOT_STARTED (0x300A): драйвер остановился после flap'а — поднимаем и пробуем ещё.
   * Без этого все попытки до ребута возвращали 12298 и шлюз простаивал минуты. */
  if (rc == ESP_ERR_WIFI_NOT_STARTED) {
    esp_wifi_start();
    rc = esp_wifi_connect();
  }
  Serial.printf("[gw] wifi attempt %u rc=%d\n", (unsigned)wifi_attempts_, (int)rc);
}

void HttpGatewayTransport::disconnect() { release(); }

bool HttpGatewayTransport::connected() const {
  return enabled_ && WiFi.status() == WL_CONNECTED;
}

bool HttpGatewayTransport::open_request(const String &url, uint32_t read_timeout_ms) {
  /* Keep-alive и для TLS: опрос downlink идёт каждые 0.7 с, и новое рукопожатие на каждый
   * запрос стоило ~1 с, 45 КБ кучи и давало 20-секундные паузы шлюза при её нехватке.
   * Если сервер закрыл соединение, HTTPClient увидит Connection: close или ошибку, и
   * post()/опрос повторят запрос с нового соединения. */
  http_.setReuse(true);
  /* Таймаут чтения: у опроса downlink он короткий. Мёртвое keep-alive соединение иначе
   * держало задачу шлюза 15 с (в логах longest_gap=15-16 с), и голос/ответы стояли всё это время. */
  http_.setTimeout(read_timeout_ms ? read_timeout_ms : (tls_ ? 15000 : 4000));
  http_.setConnectTimeout(tls_ ? 15000 : 5000);
  /* Память C3: TLS-контекст занимает ~45 КБ. Старый обязан освободиться до нового рукопожатия, а без запаса кучи
   * рукопожатие не начинаем — иначе Wi-Fi остаётся без буферов и шлюз встаёт целиком. */
  if (tls_ && !tls_client_.connected()) {
    http_.end();
    tls_client_.stop();
    if (ESP.getFreeHeap() < 44000u) {
      Serial.printf("[gw] low heap %u: skip hub connect\n", (unsigned)ESP.getFreeHeap());
      return false;
    }
  } else if (ESP.getFreeHeap() < 9000u) {
    Serial.printf("[gw] low heap %u: dropping hub connection\n", (unsigned)ESP.getFreeHeap());
    release();
    return false;
  }
  return tls_ ? http_.begin(tls_client_, url) : http_.begin(plain_, url);
}

void HttpGatewayTransport::add_auth_headers() {
  http_.addHeader("x-gateway-id", String((unsigned long)cfg_.gateway_id));
  if (key_hex_[0]) http_.addHeader("x-kmesh-key", key_hex_);
  if (cfg_.module_token[0]) {
    http_.addHeader("authorization", String("Bearer ") + cfg_.module_token);
  }
}

bool HttpGatewayTransport::read_exact(size_t n, uint32_t deadline_ms, char *out, size_t cap, size_t *used) {
  NetworkClient *c = http_.getStreamPtr();
  uint8_t tmp[256];
  while (n) {
    if (!c || (int32_t)(millis() - deadline_ms) >= 0) return false;
    const int avail = c->available();
    if (avail <= 0) {
      if (!c->connected()) return false;
      delay(2);
      continue;
    }
    size_t take = n < sizeof(tmp) ? n : sizeof(tmp);
    if ((size_t)avail < take) take = (size_t)avail;
    const int got = c->read(tmp, take);
    if (got <= 0) {
      delay(2);
      continue;
    }
    for (int i = 0; i < got; ++i) {
      if (out && *used + 1 < cap) out[(*used)++] = (char)tmp[i];
    }
    n -= (size_t)got;
  }
  return true;
}

int HttpGatewayTransport::read_line(char *line, size_t cap, uint32_t deadline_ms) {
  size_t len = 0;
  for (;;) {
    char ch[2];
    size_t used = 0;
    if (!read_exact(1, deadline_ms, ch, sizeof(ch), &used)) return -1;
    if (ch[0] == '\n') break;
    if (ch[0] != '\r' && len + 1 < cap) line[len++] = ch[0];
  }
  line[len] = '\0';
  return (int)len;
}

bool HttpGatewayTransport::read_body(char *out, size_t cap, size_t *len) {
  size_t used = 0;
  const uint32_t deadline = millis() + 4000u;
  const int size = http_.getSize();
  bool ok = true;
  if (size >= 0) {
    ok = read_exact((size_t)size, deadline, out, cap, &used);
  } else {
    /* Transfer-Encoding: chunked (ответ без Content-Length). */
    for (;;) {
      char line[24];
      if (read_line(line, sizeof(line), deadline) < 0) { ok = false; break; }
      char *end = nullptr;
      const unsigned long chunk = strtoul(line, &end, 16);
      if (end == line || chunk > 32768u) { ok = false; break; }
      if (chunk == 0) {
        ok = read_line(line, sizeof(line), deadline) >= 0; /* пустая строка в конце */
        break;
      }
      if (!read_exact(chunk, deadline, out, cap, &used) || read_line(line, sizeof(line), deadline) != 0) {
        ok = false;
        break;
      }
    }
  }
  if (out && cap) out[used] = '\0';
  if (len) *len = used;
  return ok;
}

void HttpGatewayTransport::release() {
  http_.end();
  plain_.stop();
  tls_client_.stop();
}

bool HttpGatewayTransport::post(const String &url, const char *body, size_t len) {
  if (!body || len == 0) return false;
  int code = -1;
  /* Вторая попытка — если сервер уже закрыл простаивавшее соединение. */
  for (int attempt = 0; attempt < 2 && code < 0; ++attempt) {
    if (!open_request(url)) return false;
    http_.addHeader("content-type", "application/json");
    add_auth_headers();
    code = http_.POST((uint8_t *)body, len);
    /* тело нужно дочитать, иначе соединение нельзя использовать снова */
    const bool drained = code > 0 && read_body(nullptr, 0, nullptr);
    http_.end();
    if (!drained) release();
  }
  const bool ok = code >= 200 && code < 300;
  if (ok) {
    g_kl_hub_ok_ms = millis() ? millis() : 1;
    Serial.printf("[TRACE 3/4] GW->HUB: uplink ok status=%d\n", code);
  } else {
    Serial.printf("[TRACE 3/4] GW->HUB: uplink failed status=%d\n", code);
    if (code < 0 && tls_) log_tls_error(tls_client_);
  }
  return ok;
}

bool HttpGatewayTransport::enroll(uint32_t node_id, const uint8_t *request, size_t len, uint8_t *response, size_t cap,
                                  size_t *out_len) {
  if (!connected() || !request || !len || len > 128) return false;
  char hex[257];
  kl_hex_encode(request, len, hex, sizeof(hex), false);
  char body[330];
  const int n = snprintf(body, sizeof(body), "{\"node_id\":%lu,\"request_hex\":\"%s\"}", (unsigned long)node_id, hex);
  if (n <= 0 || (size_t)n >= sizeof(body) || !open_request(String(base_) + "/v1/kmesh/v1/enroll")) return false;
  http_.addHeader("content-type", "application/json");
  const int code = http_.POST((uint8_t *)body, (size_t)n);
  char reply[320];
  size_t got = 0;
  const bool read = code > 0 && read_body(reply, sizeof(reply), &got);
  http_.end();
  if (!read) release();
  if (code != 200 || !read) {
    Serial.printf("[enroll] node=%lu hub status=%d\n", (unsigned long)node_id, code);
    return false;
  }
  const char *start = strstr(reply, "response_hex");
  start = start ? strchr(start + 13, '"') : nullptr;
  const char *end = start ? strchr(start + 1, '"') : nullptr;
  if (!end) return false;
  ++start;
  const size_t bytes = (size_t)(end - start) / 2;
  if (!bytes || bytes > cap) return false;
  for (size_t i = 0; i < bytes; ++i) {
    unsigned v = 0;
    if (sscanf(start + 2 * i, "%2x", &v) != 1) return false;
    response[i] = (uint8_t)v;
  }
  *out_len = bytes;
  return true;
}

bool HttpGatewayTransport::fetch_bans(uint32_t since, kl_ban_event_t *out, uint8_t max, uint8_t *n, bool *more) {
  if (!connected() || !out || !n) return false;
  String url = String(base_) + "/v1/kmesh/v1/bans?gateway_id=" + String((unsigned long)cfg_.gateway_id) +
               "&since=" + String((unsigned long)since);
  if (!open_request(url)) return false;
  add_auth_headers();
  const int code = http_.GET();
  if (code < 200 || code >= 300) {
    http_.end();
    if (code < 0) release();
    return false;
  }
  size_t len = 0;
  const bool complete = read_body(ban_body_, sizeof(ban_body_), &len);
  http_.end();
  if (!complete) {
    release();
    return false;
  }
  return kl_ban_parse_events(ban_body_, len, out, max, n, more);
}

bool HttpGatewayTransport::publish(const char *topic, const uint8_t *data, size_t len) {
  const bool presence = topic && strstr(topic, "presence") != nullptr;
  const bool batch = topic && strstr(topic, "batch") != nullptr;
  if (!connected() || !data || len == 0 || len > (batch ? 4096u : 1200u)) return false;
  String url = String(base_) + "/v1/kmesh/v1/relay?kind=" + (batch ? "batch" : presence ? "presence" : "archive");
  return post(url, (const char *)data, len);
}

bool HttpGatewayTransport::poll_downlink(uint32_t now_ms) {
  if (now_ms - last_poll_ms_ < poll_interval_ms_) return false;
  /* Сводка раз в 10 с: сколько опросов сделано и сколько занял самый долгий. Без неё не видно, почему голос идёт рывками. */
  static uint32_t stat_at = 0, stat_polls = 0, stat_max = 0, stat_gap_max = 0, stat_items = 0;
  if (last_poll_ms_ && now_ms - last_poll_ms_ > stat_gap_max) stat_gap_max = now_ms - last_poll_ms_;
  last_poll_ms_ = now_ms;
  if (!stat_at) stat_at = now_ms;
  if (now_ms - stat_at >= 10000u) {
    Serial.printf("[gw] downlink polls=%lu items=%lu slowest=%lums longest_gap=%lums every=%lums\n", (unsigned long)stat_polls,
                  (unsigned long)stat_items, (unsigned long)stat_max, (unsigned long)stat_gap_max,
                  (unsigned long)poll_interval_ms_);
    stat_at = now_ms;
    stat_polls = stat_items = stat_max = stat_gap_max = 0;
  }
  String url = String(base_) + "/v1/kmesh/v1/downlink?gateway_id=" +
               String((unsigned long)cfg_.gateway_id) + "&since=" + String((unsigned long)cursor_);
  /* 3 с, а не 15: ответ Hub короткий и приходит быстро; если keep-alive соединение умерло,
   * лучше потерять один опрос, чем держать задачу шлюза 15 с без downlink и uplink. */
  if (!open_request(url, 3000)) return false;
  add_auth_headers();
  const int code = http_.GET();
  if (code < 200 || code >= 300) {
    if (code < 0 && tls_) log_tls_error(tls_client_);
    http_.end();
    if (code < 0) release();
    Serial.printf("[gw] downlink poll failed: %d\n", code);
    return false;
  }
  size_t n = 0;
  const bool complete = read_body(body_, sizeof(body_), &n);
  http_.end();
  stat_polls++;
  if (millis() - now_ms > stat_max) stat_max = millis() - now_ms;
  for (const char *p = body_; complete && (p = strstr(p, "\"kind\"")) != nullptr; ++p) stat_items++;
  if (!complete) {
    Serial.println("[gw] hub response incomplete: reconnect");
    release();
    return false;
  }
  body_len_ = n;
  parse_pos_ = 0;
  uint32_t next_cursor = cursor_;
  if (json_uint(body_, body_ + body_len_, "cursor", &next_cursor)) cursor_ = next_cursor;
  uint32_t unix_s = 0;
  if (json_uint(body_, body_ + body_len_, "time", &unix_s) && unix_s > 1700000000u) {
    const struct timeval tv = {(time_t)unix_s, 0};
    settimeofday(&tv, nullptr);
  }
  /* Задержка доставки — это в первую очередь пауза между опросами. Пока идёт обмен, спрашиваем чаще; Hub может
   * задать свою паузу (голос звонка): 250..5000 мс. */
  if (strstr(body_, "\"kind\"")) busy_until_ms_ = now_ms + 20000u;
  uint32_t poll_ms = 0;
  if (json_uint(body_, body_ + body_len_, "poll_ms", &poll_ms) && poll_ms >= 250 && poll_ms <= 5000) {
    poll_interval_ms_ = poll_ms;
  } else {
    poll_interval_ms_ = (int32_t)(busy_until_ms_ - now_ms) > 0 ? 300u : KL_GATEWAY_POLL_MS;
  }
  return true;
}

bool HttpGatewayTransport::build_ack(uint32_t dst_node, uint32_t packet_id, uint8_t *out,
                                     size_t cap, size_t *len) {
  if (!out || !len) return false;
  kl_packet_t pkt;
  kl_packet_init(&pkt, KL_TYPE_ACK, cfg_.gateway_id, dst_node, dst_node, 0);
  pkt.hop_count = 0;
  uint8_t payload[9];
  memset(payload, 0, sizeof(payload));
  kl_write_le32(payload + 4, packet_id);
  payload[8] = 1; /* подтверждение Hub: «сохранено» (носимый покажет статус SYNCED) */
  if (!kl_packet_set_payload(&pkt, payload, sizeof(payload))) return false;
  *len = kl_packet_serialize(&pkt, out, cap);
  return *len > 0;
}

int HttpGatewayTransport::next_downlink(uint8_t *data, size_t data_cap) {
  if (!data || body_len_ == 0) return 0;
  const char *end = body_ + body_len_;
  while (parse_pos_ < body_len_) {
    const char *obj = strchr(body_ + parse_pos_, '{');
    if (!obj || obj >= end) {
      parse_pos_ = body_len_;
      return 0;
    }
    const char *obj_end = strchr(obj, '}');
    if (!obj_end) {
      parse_pos_ = body_len_;
      return 0;
    }
    parse_pos_ = (size_t)(obj_end - body_) + 1;
    if (!strstr(obj, "\"kind\"")) continue;

    if (strstr(obj, "\"ack\"")) {
      uint32_t dst = 0;
      uint32_t packet_id = 0;
      if (!json_uint(obj, obj_end, "dst_node_id", &dst) ||
          !json_uint(obj, obj_end, "packet_id", &packet_id)) {
        continue;
      }
      size_t len = 0;
      if (build_ack(dst, packet_id, data, data_cap, &len)) return (int)len;
      continue;
    }

    /* Серверный пакет целиком: base64 от MeshPacket. */
    const char *b64 = strstr(obj, "\"packet_b64\":\"");
    if (!b64 || b64 >= obj_end) continue;
    b64 += strlen("\"packet_b64\":\"");
    const char *b64_end = strchr(b64, '"');
    if (!b64_end || b64_end > obj_end) continue;
    const size_t decoded = kl_base64_decode(b64, (size_t)(b64_end - b64), data, data_cap);
    if (decoded > 0) return (int)decoded;
  }
  return 0;
}

int HttpGatewayTransport::read(char *topic, size_t topic_cap, uint8_t *data, size_t data_cap) {
  if (!connected()) return -1;
  int n = next_downlink(data, data_cap);
  if (n > 0) {
    if (topic && topic_cap) snprintf(topic, topic_cap, "down");
    return n;
  }
  if (poll_downlink(millis())) {
    n = next_downlink(data, data_cap);
    if (n > 0) {
      if (topic && topic_cap) snprintf(topic, topic_cap, "down");
      return n;
    }
  }
  return 0;
}

void HttpGatewayTransport::loop() {
  wifi_tick(millis());
  /* Сетевые операции выполняются в publish/read, чтобы не блокировать
   * mesh-задачу: gateway_.loop() крутится в отдельной FreeRTOS-задаче. */
}

#endif  // ESP32
