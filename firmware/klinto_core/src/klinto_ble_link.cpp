#include "klinto_ble_link.h"

#if defined(ESP32)
#include <Arduino.h>
#endif

#if defined(ESP32) && KL_HAS_BLE

/* BLE на NimBLE-Arduino для всех плат ESP32.
 * Bluedroid из ядра Arduino на классическом ESP32 вместе с Wi-Fi/ESP-NOW съедал
 * всю кучу (после BLE оставалось 4 КБ) и роняла модуль в btu_hcif; NimBLE
 * требует в разы меньше памяти и одинаково ведёт себя на C3/C5/C6/S3/ESP32. */
#include <Arduino.h>
#include <NimBLEDevice.h>
#include <esp_bt.h>
#include <esp_coexist.h>
#include <string.h>

#define KL_BLE_SERVICE "0000a5c0-0000-1000-8000-00805f9b34fb"
#define KL_BLE_TX "0000a5c1-0000-1000-8000-00805f9b34fb"
#define KL_BLE_RX "0000a5c2-0000-1000-8000-00805f9b34fb"
#define KL_BLE_STATUS "0000a5c3-0000-1000-8000-00805f9b34fb"

namespace {

class KlintoBleServerCallbacks : public NimBLEServerCallbacks {
 public:
  explicit KlintoBleServerCallbacks(BleClientLink *owner) : owner_(owner) {}
  void onConnect(NimBLEServer *server, NimBLEConnInfo &info) override {
    if (!owner_->onConnected(info.getConnHandle())) {
      server->disconnect(info.getConnHandle());
      return;
    }
    /* Радио общее с ESP-NOW: интервал 30..50 мс, а при нескольких клиентах реже — иначе носимый перестаёт слышать mesh. */
    const bool many = server->getConnectedCount() > 2;
    server->updateConnParams(info.getConnHandle(), many ? 48 : 24, many ? 72 : 40, 0, 500);
  }
  void onDisconnect(NimBLEServer *server, NimBLEConnInfo &info, int reason) override {
    (void)server;
    Serial.printf("[ble] disconnect reason=%d (0x%02X)\n", reason, (unsigned)(reason & 0xFF));
    owner_->onDisconnected(info.getConnHandle());
  }

 private:
  BleClientLink *owner_;
};

class KlintoBleCharCallbacks : public NimBLECharacteristicCallbacks {
 public:
  explicit KlintoBleCharCallbacks(BleClientLink *owner) : owner_(owner) {}
  void onWrite(NimBLECharacteristic *characteristic, NimBLEConnInfo &info) override {
    const NimBLEAttValue &value = characteristic->getValue();
    if (value.length()) owner_->onWrite(info.getConnHandle(), value.data(), value.length());
  }
  void onSubscribe(NimBLECharacteristic *characteristic, NimBLEConnInfo &info,
                   uint16_t subValue) override {
    owner_->onSubscribe(info.getConnHandle(), characteristic == owner_->txCharacteristic(), subValue);
  }

 private:
  BleClientLink *owner_;
};

}  // namespace

BleClientLink::BleClientLink() {}

bool BleClientLink::begin(const char *deviceName) {
#if defined(CONFIG_IDF_TARGET_ESP32)
  /* Классический ESP32: Classic BT модулю не нужен — отдаём его память куче. */
  esp_bt_controller_mem_release(ESP_BT_MODE_CLASSIC_BT);
#endif
  const char *name = deviceName ? deviceName : "Klinto";
  if (!rx_ring_) rx_ring_ = (uint8_t *)malloc(kRxRing);
  if (!rx_ring_) return false;
  NimBLEDevice::init(name);
  NimBLEDevice::setMTU(247);
  NimBLEDevice::setPower(9); /* максимум BLE TX (как в BitChatRelay) */
  server_ = NimBLEDevice::createServer();
  server_->setCallbacks(new KlintoBleServerCallbacks(this));
  server_->advertiseOnDisconnect(false); /* рекламой управляет refreshAdv() */

  NimBLEService *service = server_->createService(KL_BLE_SERVICE);
  KlintoBleCharCallbacks *chars = new KlintoBleCharCallbacks(this);
  tx_ = service->createCharacteristic(
      KL_BLE_TX, NIMBLE_PROPERTY::NOTIFY | NIMBLE_PROPERTY::WRITE | NIMBLE_PROPERTY::WRITE_NR);
  rx_ = service->createCharacteristic(
      KL_BLE_RX, NIMBLE_PROPERTY::WRITE | NIMBLE_PROPERTY::WRITE_NR | NIMBLE_PROPERTY::NOTIFY);
  status_ = service->createCharacteristic(KL_BLE_STATUS, NIMBLE_PROPERTY::NOTIFY);
  tx_->setCallbacks(chars);
  rx_->setCallbacks(chars);
  service->start();

  NimBLEAdvertising *advertising = NimBLEDevice::getAdvertising();
  advertising->enableScanResponse(true);
  strncpy(name_, name, sizeof(name_) - 1);
  refreshAdv();
  Serial.printf("[ble] advertising name=%s slots=%u\n", name, (unsigned)slots());
  return true;
}

/** Реклама идёт, пока есть свободное место. Имя KL-<префикс>-<mod6> — в scan response: по нему приложение узнаёт модуль. */
void BleClientLink::refreshAdv() {
  adv_dirty_ = false;
  NimBLEAdvertising *adv = NimBLEDevice::getAdvertising();
  adv->stop();
  if (count_ >= slots()) return;
  /* Пакет рекламы собирается целиком: телефоны ищут модули по идентификатору сервиса, и он обязан быть в самой
   * рекламе. Имя (KL-<префикс>-<mod6>) — в ответе на запрос сканера. */
  const uint8_t mfg[4] = {0xFF, 0xFF, 'K', adv_flags_};
  NimBLEAdvertisementData data;
  data.setFlags(BLE_HS_ADV_F_DISC_GEN | BLE_HS_ADV_F_BREDR_UNSUP);
  data.setCompleteServices(NimBLEUUID(KL_BLE_SERVICE));
  data.setManufacturerData(mfg, sizeof(mfg));
  NimBLEAdvertisementData scan_response;
  scan_response.setName(name_);
  adv->enableScanResponse(true);
  const bool set = adv->setAdvertisementData(data) && adv->setScanResponseData(scan_response);
  /* С подключёнными клиентами рекламируемся реже: эфир нужен им и ESP-NOW. */
  adv->setMinInterval(count_ ? 640 : 160);
  adv->setMaxInterval(count_ ? 800 : 240);
  const bool started = adv->start();
  if (!set || !started) Serial.printf("[ble] advertising failed set=%d start=%d\n", set ? 1 : 0, started ? 1 : 0);
}

void BleClientLink::end() { NimBLEDevice::getAdvertising()->stop(); }

void BleClientLink::rename(const char *deviceName) {
  if (!deviceName) return;
  strncpy(name_, deviceName, sizeof(name_) - 1);
  NimBLEDevice::setDeviceName(name_);
  adv_dirty_ = true;
}

void BleClientLink::setAdvFlags(uint8_t flags) {
  if (flags == adv_flags_) return;
  adv_flags_ = flags;
  adv_dirty_ = true;
}

uint8_t BleClientLink::slots() const {
  return CONFIG_BT_NIMBLE_MAX_CONNECTIONS < KL_CLIENT_SLOTS ? CONFIG_BT_NIMBLE_MAX_CONNECTIONS : KL_CLIENT_SLOTS;
}

int BleClientLink::find(uint16_t conn_id) const {
  for (int i = 0; i < KL_CLIENT_SLOTS; ++i) {
    if (peers_[i].on && peers_[i].conn == conn_id) return i;
  }
  return -1;
}

void BleClientLink::kick(uint8_t client) {
  if (client_connected(client)) server_->disconnect(peers_[client].conn);
}

uint16_t BleClientLink::client_mtu(uint8_t client) const {
  const uint16_t mtu = server_ && client_connected(client) ? server_->getPeerMTU(peers_[client].conn) : 23;
  return mtu < 23 ? 23 : mtu;
}

bool BleClientLink::send_to(uint8_t client, const uint8_t *data, size_t len) {
  if (!client_connected(client) || !tx_ || !data || !len) return false;
  Peer &p = peers_[client];
  const uint8_t gen = p.gen;
  size_t chunk = (size_t)client_mtu(client) - 3;
  if (chunk > 244) chunk = 244;
  /* Старые клиенты слушают a5c2: шлём в ту характеристику, на которую подписались. */
  NimBLECharacteristic *target = !p.tx_sub && p.rx_sub ? rx_ : tx_;
  size_t offset = 0;
  while (offset < len) {
    const size_t take = (len - offset) > chunk ? chunk : (len - offset);
    bool ok = false;
    /* notify() возвращает false, когда очередь контроллера полна: ждём, но недолго — остальным клиентам тоже отвечать. */
    for (int attempt = 0; attempt < (count_ > 1 ? 25 : 60) && !ok; ++attempt) {
      if (!p.on || p.gen != gen) return false;
      ok = target->notify(data + offset, take, p.conn);
      if (!ok) delay(5);
    }
    if (!ok) return false;
    offset += take;
    if (offset < len) delay(3);
  }
  return true;
}

void BleClientLink::poll(uint32_t now_ms) {
  /* Реклама может не запуститься или молча остановиться, и тогда телефоны модуль не находят: проверяем раз в 5 с. */
  static uint32_t checked_ms = 0;
  if (now_ms - checked_ms >= 5000u) {
    checked_ms = now_ms;
    if (count_ < slots() && !NimBLEDevice::getAdvertising()->isAdvertising()) adv_dirty_ = true;
  }
  if (adv_dirty_) refreshAdv();
  /* Разбор принятых байтов — в контексте задачи клиента. */
  uint8_t chunk[256];
  for (;;) {
    size_t tail = rx_tail_.load(std::memory_order_relaxed);
    const size_t head = rx_head_.load(std::memory_order_acquire);
    if (tail == head) break;
    uint8_t hdr[4];
    for (int i = 0; i < 4; ++i) {
      hdr[i] = rx_ring_[tail];
      tail = (tail + 1) % kRxRing;
    }
    size_t left = (size_t)hdr[2] | ((size_t)hdr[3] << 8);
    while (left) {
      const size_t n = left < sizeof(chunk) ? left : sizeof(chunk);
      for (size_t i = 0; i < n; ++i) {
        chunk[i] = rx_ring_[tail];
        tail = (tail + 1) % kRxRing;
      }
      left -= n;
      if (cb_ && peers_[hdr[0]].on && peers_[hdr[0]].gen == hdr[1]) cb_(cb_ctx_, chunk, n, 0, hdr[0]);
    }
    rx_tail_.store(tail, std::memory_order_release);
  }
  if (rx_dropped_) {
    Serial.printf("[ble] rx ring overflow, dropped=%lu\n", (unsigned long)rx_dropped_);
    rx_dropped_ = 0;
  }
}

bool BleClientLink::onConnected(uint16_t conn_id) {
  int slot = -1;
  for (int i = 0; i < slots() && slot < 0; ++i) {
    if (!peers_[i].on) slot = i;
  }
  if (slot < 0) return false;
  Peer &p = peers_[slot];
  p.conn = conn_id;
  p.gen++;
  p.tx_sub = false;
  p.rx_sub = false;
  p.on = true;
  count_ = (uint8_t)(count_ + 1);
  adv_dirty_ = true;
  /* BLE-пакеты редкие и повторяются сами, а пропущенный ESP-NOW кадр теряется: приоритет BLE не задаём. */
  esp_coex_preference_set(ESP_COEX_PREFER_BALANCE);
  Serial.printf("[ble] connected handle=%u client=%d total=%u heap=%u\n", (unsigned)conn_id, slot, (unsigned)count_,
                (unsigned)ESP.getFreeHeap());
  if (hook_) hook_(hook_ctx_, true, (uint8_t)slot);
  return true;
}

void BleClientLink::onDisconnected(uint16_t conn_id) {
  const int slot = find(conn_id);
  if (slot < 0) return;
  peers_[slot].on = false;
  if (count_) count_ = (uint8_t)(count_ - 1);
  adv_dirty_ = true;
  if (hook_) hook_(hook_ctx_, false, (uint8_t)slot);
}

void BleClientLink::onSubscribe(uint16_t conn_id, bool is_tx, uint16_t sub_value) {
  const int slot = find(conn_id);
  if (slot < 0) return;
  const bool on = (sub_value & 0x03) != 0;
  if (is_tx) peers_[slot].tx_sub = on;
  else peers_[slot].rx_sub = on;
  /* Подписка оформлена — теперь INFO точно дойдёт (раньше первый ответ на HELLO терялся). */
  if (on && hook_) hook_(hook_ctx_, true, (uint8_t)slot);
}

void BleClientLink::onWrite(uint16_t conn_id, const uint8_t *data, size_t len) {
  /* Колбэк GATT: только копируем в кольцо, без замков и без разбора. */
  const int slot = find(conn_id);
  if (slot < 0) return;
  size_t head = rx_head_.load(std::memory_order_relaxed);
  const size_t tail = rx_tail_.load(std::memory_order_acquire);
  const size_t free_bytes = (tail + kRxRing - head - 1) % kRxRing;
  if (len + 4 > free_bytes) {
    rx_dropped_ += (uint32_t)len;
    return;
  }
  const uint8_t hdr[4] = {(uint8_t)slot, peers_[slot].gen, (uint8_t)(len & 0xFF), (uint8_t)(len >> 8)};
  for (size_t i = 0; i < len + 4; ++i) {
    rx_ring_[head] = i < 4 ? hdr[i] : data[i - 4];
    head = (head + 1) % kRxRing;
  }
  rx_head_.store(head, std::memory_order_release);
}

/* --------------------------------------------------------------- serial -- */

SerialClientLink::SerialClientLink() : cb_(nullptr), cb_ctx_(nullptr), last_rx_ms_(0) {}

void SerialClientLink::begin(unsigned long baud) { Serial.begin(baud); }

bool SerialClientLink::send(const uint8_t *data, size_t len) {
  if (!data || !len) return false;
  return Serial.write(data, len) == len;
}

void SerialClientLink::poll(uint32_t now_ms) {
  (void)now_ms;
  uint8_t buf[256];
  int budget = 4;
  while (budget-- > 0 && Serial.available() > 0) {
    const int have = Serial.available(); /* readBytes ждёт полный буфер до секунды */
    const int n = Serial.readBytes(buf, have < (int)sizeof(buf) ? have : sizeof(buf));
    if (n <= 0) break;
    last_rx_ms_ = millis();
    if (cb_) cb_(cb_ctx_, buf, (size_t)n, 0, 0);
  }
}

#elif defined(ESP32)

/* Стационарный узел без BLE-моста: BLE-стек не линкуется. */
BleClientLink::BleClientLink() {}
bool BleClientLink::begin(const char *) { return false; }
void BleClientLink::end() {}
void BleClientLink::rename(const char *) {}
void BleClientLink::setAdvFlags(uint8_t) {}
uint8_t BleClientLink::slots() const { return 1; }
uint16_t BleClientLink::client_mtu(uint8_t) const { return 23; }
bool BleClientLink::send_to(uint8_t, const uint8_t *, size_t) { return false; }
void BleClientLink::kick(uint8_t) {}
void BleClientLink::poll(uint32_t) {}

SerialClientLink::SerialClientLink() : cb_(nullptr), cb_ctx_(nullptr), last_rx_ms_(0) {}
void SerialClientLink::begin(unsigned long baud) { Serial.begin(baud); }
bool SerialClientLink::send(const uint8_t *data, size_t len) {
  if (!data || !len) return false;
  return Serial.write(data, len) == len;
}
void SerialClientLink::poll(uint32_t now_ms) {
  (void)now_ms;
  uint8_t buf[256];
  int budget = 4;
  while (budget-- > 0 && Serial.available() > 0) {
    const int have = Serial.available(); /* readBytes ждёт полный буфер до секунды */
    const int n = Serial.readBytes(buf, have < (int)sizeof(buf) ? have : sizeof(buf));
    if (n <= 0) break;
    last_rx_ms_ = millis();
    if (cb_) cb_(cb_ctx_, buf, (size_t)n, 0, 0);
  }
}

#else

BleClientLink::BleClientLink() {}
bool BleClientLink::begin(const char *) { return false; }
void BleClientLink::end() {}
void BleClientLink::rename(const char *) {}
void BleClientLink::setAdvFlags(uint8_t) {}
uint8_t BleClientLink::slots() const { return 1; }
uint16_t BleClientLink::client_mtu(uint8_t) const { return 23; }
bool BleClientLink::send_to(uint8_t, const uint8_t *, size_t) { return false; }
void BleClientLink::kick(uint8_t) {}
void BleClientLink::poll(uint32_t) {}

SerialClientLink::SerialClientLink() : cb_(nullptr), cb_ctx_(nullptr), last_rx_ms_(0) {}
void SerialClientLink::begin(unsigned long) {}
bool SerialClientLink::send(const uint8_t *, size_t) { return false; }
void SerialClientLink::poll(uint32_t) {}

#endif  // ESP32
