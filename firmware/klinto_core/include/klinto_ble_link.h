/**
 * Klinto KMesh_v1 — BLE GATT транспорт клиента.
 *
 * Сервис a5c0, TX a5c1 (notify), RX a5c2 (write), STATUS a5c3.
 * Транспорт двигает только байты; кадрирование и фрагментация —
 * в KlintoClientBridge.
 */
#ifndef KLINTO_BLE_LINK_H
#define KLINTO_BLE_LINK_H

#include "klinto_bridge.h"

#include <atomic>

#if defined(ESP32)
class NimBLEServer;
class NimBLECharacteristic;
#endif

/* Байт признаков в manufacturer data рекламы: FF FF 'K' <признаки>. Приложение видит профиль модуля до подключения. */
#define KL_ADV_PUBLIC 0x01
#define KL_ADV_GUESTS 0x02
#define KL_ADV_REQUESTS 0x04
#define KL_ADV_FREE_SHIFT 4

class BleClientLink : public IClientLink {
 public:
  BleClientLink();
  bool begin(const char *deviceName);
  void end();
  /** Новое имя KL-<USER8>-<MOD6>: применяется в clientTask, соединения не рвутся. */
  void rename(const char *deviceName);
  /** Признаки в рекламе: профиль, гости, запросы, свободные места (KL_ADV_*). */
  void setAdvFlags(uint8_t flags);
  bool send(const uint8_t *data, size_t len) override { return send_to(0, data, len); }
  bool connected() const override { return count_ > 0; }
  uint16_t mtu() const override { return client_mtu(0); }
  void poll(uint32_t now_ms) override;
  void setReceiveCallback(kl_rx_callback_t cb, void *ctx) override { cb_ = cb; cb_ctx_ = ctx; }
  const char *name() const override { return "BLE"; }

  uint8_t slots() const override;
  bool client_connected(uint8_t client) const override { return client < KL_CLIENT_SLOTS && peers_[client].on; }
  uint16_t client_mtu(uint8_t client) const override;
  bool send_to(uint8_t client, const uint8_t *data, size_t len) override;
  uint8_t generation(uint8_t client) const override { return client < KL_CLIENT_SLOTS ? peers_[client].gen : 0; }
  bool trusted() const override { return false; }
  void kick(uint8_t client) override;

  void setConnectedHook(void (*hook)(void *ctx, bool connected, uint8_t client), void *ctx) {
    hook_ = hook;
    hook_ctx_ = ctx;
  }
  /** Called by the GATT callbacks. */
  bool onConnected(uint16_t conn_id);
  void onDisconnected(uint16_t conn_id);
  void onWrite(uint16_t conn_id, const uint8_t *data, size_t len);
  /** Подписка клиента на notify (CCCD) a5c1/a5c2. */
  void onSubscribe(uint16_t conn_id, bool is_tx, uint16_t sub_value);
#if defined(ESP32)
  NimBLECharacteristic *txCharacteristic() const { return tx_; }
#endif

 private:
  struct Peer {
    volatile bool on;
    uint8_t gen;
    bool tx_sub;
    bool rx_sub;
    uint16_t conn;
  };
  int find(uint16_t conn_id) const;
  void refreshAdv();
  Peer peers_[KL_CLIENT_SLOTS] = {};
  volatile uint8_t count_ = 0;
  kl_rx_callback_t cb_ = nullptr;
  void *cb_ctx_ = nullptr;
  void (*hook_)(void *ctx, bool connected, uint8_t client) = nullptr;
  void *hook_ctx_ = nullptr;
  char name_[32] = {0};
  uint8_t adv_flags_ = 0;
  volatile bool adv_dirty_ = false;
  /* Кольцо приёма (один писатель — NimBLE host, один читатель — задача клиента): [слот][поколение][длина u16][байты].
   * Разбор кадров в колбэке GATT брал замки роутера и вешал host-задачу. */
  static const size_t kRxRing = 4096;
  uint8_t *rx_ring_ = nullptr;
  std::atomic<size_t> rx_head_{0};
  std::atomic<size_t> rx_tail_{0};
  uint32_t rx_dropped_ = 0;

#if defined(ESP32)
  NimBLEServer *server_ = nullptr;
  NimBLECharacteristic *tx_ = nullptr;
  NimBLECharacteristic *rx_ = nullptr;
  NimBLECharacteristic *status_ = nullptr;
#endif
};

class SerialClientLink : public IClientLink {
 public:
  SerialClientLink();
  void begin(unsigned long baud);
  bool send(const uint8_t *data, size_t len) override;
  bool connected() const override { return true; }
  uint16_t mtu() const override { return 512; }
  void poll(uint32_t now_ms) override;
  void setReceiveCallback(kl_rx_callback_t cb, void *ctx) override { cb_ = cb; cb_ctx_ = ctx; }
  const char *name() const override { return "USB"; }

 private:
  kl_rx_callback_t cb_;
  void *cb_ctx_;
  uint32_t last_rx_ms_;
};

#endif  // KLINTO_BLE_LINK_H
