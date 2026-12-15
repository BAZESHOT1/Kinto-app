#include "klinto_load.h"
#include "klinto_espnow.h"

#if defined(ESP32)

#include <Arduino.h>
#include <WiFi.h>
#include <esp_idf_version.h>
#include <string.h>

EspNowInterface *EspNowInterface::s_instance = nullptr;
volatile uint32_t EspNowInterface::s_cb_ok = 0;
volatile uint32_t EspNowInterface::s_cb_fail = 0;
static const uint8_t kBroadcastMac[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};

EspNowInterface::EspNowInterface()
    : cb_(nullptr),
      cb_ctx_(nullptr),
      tx_head_(0),
      tx_tail_(0),
      inited_(false),
      self_id_(0),
      self_gateway_(false),
      last_rssi_(-90),
      last_tx_ms_(0) {
  memset(tx_, 0, sizeof(tx_));
}

void EspNowInterface::setReceiveCallback(kl_rx_callback_t cb, void *ctx) {
  cb_ = cb;
  cb_ctx_ = ctx;
}

bool EspNowInterface::init(const kl_config_t &cfg) {
  self_id_ = cfg.node_id;
  self_gateway_ = cfg.role == KL_ROLE_GATEWAY;
  s_instance = this;
  /* Шлюз к этому моменту уже подключён к роутеру: WiFi.mode()/disconnect() рвут
   * связь (reason=8/15), STA начинает переподключаться и обходить каналы, уводя
   * за собой ESP-NOW — маяки пропадают, носимые теряют соту. Если STA подключён,
   * канал определяет AP: НИЧЕГО не трогаем. */
  const bool sta_up = WiFi.status() == WL_CONNECTED;
  if (!sta_up) {
    WiFi.mode(WIFI_STA);
    /* Авто-реконнект ядра заставляет драйвер сканировать каналы и перебивает
     * наш выбор канала соты — ESP-NOW остаётся «глухим». Гасим реконнект и
     * стираем сохранённый AP. */
    WiFi.setAutoReconnect(false);
    /* Шлюзу сеть роутера стирать нельзя: после неудачного подключения при старте он бы не подключился никогда. */
    WiFi.disconnect(false, cfg.role != KL_ROLE_GATEWAY);
    delay(50);
    esp_wifi_set_channel(cfg.wifi_channel, WIFI_SECOND_CHAN_NONE);
  }

  if (esp_now_init() != ESP_OK) {
    inited_ = false;
    return false;
  }
  Serial.printf("[espnow] init ok ch=%u%s\n", (unsigned)WiFi.channel(),
                sta_up ? " (sta -> AP channel)" : "");
  esp_now_register_recv_cb(&EspNowInterface::on_recv);
  esp_now_register_send_cb(&EspNowInterface::on_sent);

  esp_now_peer_info_t peer;
  memset(&peer, 0, sizeof(peer));
  memset(peer.peer_addr, 0xFF, 6);
  peer.channel = 0; /* current channel */
  peer.encrypt = false;
  peer.ifidx = WIFI_IF_STA;
  const esp_err_t err = esp_now_add_peer(&peer);
  if (err != ESP_OK && err != ESP_ERR_ESPNOW_EXIST) {
    esp_now_deinit();
    inited_ = false;
    return false;
  }
  /* Long Range: широковещательные кадры уходят LR-PHY 250 кбит/с (чувствительность ×3-4,
   * как в Esp-Wifi-Ble-Now). Оба конца — ESP32 с включённым LR; при отказе остаёмся на
   * обычной скорости. */
/* KL_ESPNOW_LR_RATE=1 включает LR-скорость для broadcast. На стенде (C3-шлюз + ESP32-носимый) с ней
 * mesh-задача шлюза зависала через ~5 с, поэтому по умолчанию выключено: LR-PHY разрешён на STA
 * (приём LR-кадров), а TX идёт обычной скоростью. */
#ifndef KL_ESPNOW_LR_RATE
#define KL_ESPNOW_LR_RATE 0
#endif
#if KL_ESPNOW_LR_RATE && ESP_IDF_VERSION >= ESP_IDF_VERSION_VAL(5, 4, 0)
  {
    esp_now_rate_config_t rate;
    memset(&rate, 0, sizeof(rate));
    rate.phymode = WIFI_PHY_MODE_LR;
    rate.rate = WIFI_PHY_RATE_LORA_250K;
    const esp_err_t rc = esp_now_set_peer_rate_config(kBroadcastMac, &rate);
    Serial.printf("[radio] espnow LR rate cfg=%s\n", rc == ESP_OK ? "OK" : "FAIL");
  }
#endif
#if ESP_IDF_VERSION >= ESP_IDF_VERSION_VAL(5, 4, 0) && !KL_ESPNOW_LR_RATE
  {
    /* Явная скорость broadcast: 1 Мбит/с (802.11b). Её одинаково принимают все чипы, а чувствительность на 7–8 дБ
     * лучше, чем на 6 Мбит/с: на краю связи 6 Мбит/с кадры в одну сторону пропадали полностью, и обмен уходил в LoRa.
     * Эфира это занимает около 2,5 мс на полный кадр — для нашей нагрузки незаметно. */
    esp_now_rate_config_t rate;
    memset(&rate, 0, sizeof(rate));
    rate.phymode = WIFI_PHY_MODE_11B;
    rate.rate = WIFI_PHY_RATE_1M_L;
    const esp_err_t rc = esp_now_set_peer_rate_config(kBroadcastMac, &rate);
    Serial.printf("[radio] espnow rate 1M cfg=%s\n", rc == ESP_OK ? "OK" : "FAIL");
  }
#endif
  inited_ = true;
  return true;
}

void EspNowInterface::shutdown() {
  if (inited_) {
    esp_now_deinit();
    inited_ = false;
  }
  s_instance = nullptr;
}

void EspNowInterface::on_recv(const esp_now_recv_info_t *info, const uint8_t *data, int len) {
  EspNowInterface *self = s_instance;
  if (!self || !data) return;
  self->rx_raw_++;
  kl_load_note(kl_load_meter(), KL_IFACE_ESPNOW, kl_espnow_airtime_us((uint32_t)len), millis());
  if (len < (int)(KL_PACKET_HEADER_SIZE + 2)) { self->rx_bad_++; return; }
  if (data[0] != KL_PACKET_MAGIC || data[1] != KL_PACKET_VERSION) { self->rx_bad_++; return; }
  const uint8_t payload_len = data[34];
  if (len < (int)(KL_PACKET_HEADER_SIZE + payload_len + 2)) return;

  const uint32_t next_hop = kl_read_le32(data + 22);
  if (next_hop != KL_BROADCAST_ID && next_hop != self->self_id_ &&
      !(self->self_gateway_ && next_hop == KL_ANY_GATEWAY_ID)) {
    self->rx_not_us_++;
    return; /* not our hop: zero further work */
  }
  int16_t rssi = -90;
  if (info && info->rx_ctrl) {
    rssi = (int16_t)info->rx_ctrl->rssi;
    self->last_rssi_ = rssi;
  }
  self->rx_.push(data, (size_t)len, rssi, KL_IFACE_ESPNOW);
}

void EspNowInterface::on_sent(const wifi_tx_info_t *info, esp_now_send_status_t status) {
  (void)info;
  if (status == ESP_NOW_SEND_SUCCESS) s_cb_ok++;
  else s_cb_fail++;
}

bool EspNowInterface::enqueue_tx(const uint8_t *data, size_t len, uint32_t next_hop) {
  if (!data || len == 0 || len > KL_MAX_PACKET_SIZE) return false;
  uint8_t next = (uint8_t)((tx_head_ + 1) % KL_ESPNOW_TX_QUEUE);
  if (next == tx_tail_) {
    /* Очередь полна: выбрасываем самый СТАРЫЙ кадр (маяк/ACK трёхсекундной давности бесполезен), а не новый. */
    tx_tail_ = (uint8_t)((tx_tail_ + 1) % KL_ESPNOW_TX_QUEUE);
    tx_dropped_old_++;
  }
  TxSlot &slot = tx_[tx_head_];
  slot.len = (uint16_t)len;
  slot.next_hop = next_hop;
  slot.tries = 0;
  memcpy(slot.data, data, len);
  tx_head_ = next;
  return true;
}

bool EspNowInterface::transmit(const uint8_t *data, size_t len) {
  const esp_err_t err = esp_now_send(kBroadcastMac, data, len); /* nullptr = broadcast peer */
  if (err == ESP_OK) {
    last_tx_ms_ = millis();
    tx_ok_++;
    return true;
  }
  tx_err_++;
  last_tx_err_ = (int)err;
  return false;
}

bool EspNowInterface::sendPacket(const uint8_t *data, size_t len, uint32_t next_hop_id,
                                 uint8_t priority) {
  if (!inited_ || !data || len == 0 || len > KL_MAX_PACKET_SIZE) return false;

  /* Жёсткий TX pacing: даже если приложение просит отправить пачку,
   * кадры уходят не чаще одного раза в 25 мс. */
  const uint32_t now = millis();
  const bool queue_empty = tx_head_ == tx_tail_;
  /* ACK, RREP, маяки-ответы и прямые сообщения (HIGH/MEDIUM) уходят сразу, не стоя за фоновыми кадрами в очереди:
   * esp_now_send сам буферизует передачу в драйвере Wi-Fi. */
  const bool urgent = priority <= KL_PRIO_MEDIUM;
  if ((queue_empty || urgent) && now - last_tx_ms_ >= KL_ESPNOW_MIN_TX_GAP_MS) {
    if (transmit(data, len)) return true;
  }
  return enqueue_tx(data, len, next_hop_id);
}

void EspNowInterface::pump_tx(uint32_t now_ms) {
  (void)now_ms;
  /* Пачка за проход: при вызове раз в ~10 мс одиночная отправка давала ≤100 кадров/с и очередь залипала. */
  for (int burst = 0; burst < 8 && tx_tail_ != tx_head_; ++burst) {
    TxSlot &slot = tx_[tx_tail_];
    if (transmit(slot.data, slot.len)) {
      tx_tail_ = (uint8_t)((tx_tail_ + 1) % KL_ESPNOW_TX_QUEUE);
      continue;
    }
    slot.tries++;
    if (slot.tries >= KL_ESPNOW_MAX_RETRIES) {
      /* Три неудачи подряд — выбрасываем кадр, чтобы не зациклить эфир. */
      tx_tail_ = (uint8_t)((tx_tail_ + 1) % KL_ESPNOW_TX_QUEUE);
    }
    break; /* драйвер занят — продолжим в следующем проходе */
  }
}

void EspNowInterface::poll(uint32_t now_ms) {
  pump_tx(now_ms);
  kl_rx_frame_t frame;
  int budget = 12; /* быстрый разбор пачек: кадры ESP-NOW идут каждые 6 мс */
  /* Проверка подписи в кадре занимает сотни миллисекунд: пачка таких кадров не должна надолго останавливать цикл. */
  const uint32_t started = millis();
  while (budget-- > 0 && millis() - started < 100u && rx_.pop(&frame)) {
    if (cb_) cb_(cb_ctx_, frame.data, frame.len, frame.rssi, KL_IFACE_ESPNOW);
  }
}

bool EspNowInterface::isBusy() const { return tx_tail_ != tx_head_; }

bool EspNowInterface::setChannel(uint8_t wifi_channel) {
  if (wifi_channel < 1 || wifi_channel > 13) return false;
  /* Подключённый к роутеру STA сидит на канале AP — переключать его нельзя. */
  if (WiFi.status() == WL_CONNECTED) return (uint8_t)WiFi.channel() == wifi_channel;
  {
    uint8_t actual0 = 0;
    wifi_second_chan_t second0 = WIFI_SECOND_CHAN_NONE;
    if (esp_wifi_get_channel(&actual0, &second0) == ESP_OK && actual0 == wifi_channel) return true;
  }
  const esp_err_t err = esp_wifi_set_channel(wifi_channel, WIFI_SECOND_CHAN_NONE);
  /* Проверяем, что канал реально применился: фоновое сканирование STA или
   * авто-коннект могут его перебить, и тогда приём ESP-NOW пропадает. */
  uint8_t primary = 0;
  wifi_second_chan_t second = WIFI_SECOND_CHAN_NONE;
  if (esp_wifi_get_channel(&primary, &second) == ESP_OK && primary != wifi_channel) {
    static uint32_t last_log_ms = 0;
    if (millis() - last_log_ms > 2000) {
      last_log_ms = millis();
      Serial.printf("[espnow] channel %u -> actual %u (err=%d)\n", (unsigned)wifi_channel,
                    (unsigned)primary, (int)err);
    }
    return false;
  }
  return err == ESP_OK;
}

int8_t EspNowInterface::getLinkQuality() const {
  return (int8_t)kl_rssi_to_quality(last_rssi_);
}

#endif  // ESP32
