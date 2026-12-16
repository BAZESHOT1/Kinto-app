/**
 * Klinto KMesh_v1 — связка FreeRTOS.
 *
 * Владеет объектами, распределяет задачи по ядрам и соединяет роутер
 * с интерфейсами, клиентским мостом и интернет-шлюзом.
 */
#ifndef KLINTO_RUNTIME_H
#define KLINTO_RUNTIME_H

#include "klinto_config.h"

#if defined(ESP32)

#include <Arduino.h>
#include "klinto_bridge.h"
#include "klinto_ble_link.h"
#include "klinto_cell.h"
#include "klinto_enroll.h"
#include "klinto_espnow.h"
#include "klinto_flash_queue.h"
#include "klinto_gateway.h"
#include "klinto_http_gateway.h"
#include "klinto_lora.h"
#include "klinto_mesh_api.h"
#include "klinto_ota.h"
#include "klinto_router.h"
#include "klinto_transfer.h"

class KlintoNode {
 public:
  static KlintoNode &instance();

  bool begin();
  void loop();

  KlintoRouter &router() { return router_; }
  KlintoClientBridge &bridge() { return bridge_; }
  KlintoGateway &gateway() { return gateway_; }
  KlintoOta &ota() { return ota_; }
  /** API Kinto от имени модуля (ключ выдаёт владелец). */
  KlintoMeshApi &api() { return api_; }
  const kl_config_t &config() const { return cfg_; }
  /** Состояние радио для своих прошивок с экраном. */
  const LoraInterface &lora() const { return lora_; }
  const EspNowInterface &espnow() const { return espnow_; }

  void setBattery(uint8_t percent, bool charging = false) {
    router_.set_battery(percent, -60);
    router_.set_charging(charging);
    ota_.set_battery(percent, charging);
  }

 private:
  KlintoNode();

  bool loadConfig();
  void startTasks();
  void onConfigJson(const char *json, size_t len, bool owner);

  static void meshTaskEntry(void *arg);
  static void clientTaskEntry(void *arg);
  static void gatewayTaskEntry(void *arg);
  static void onRadioFrame(void *ctx, const uint8_t *data, size_t len, int16_t rssi,
                           uint8_t iface);
  static bool sinkSend(void *ctx, const kl_packet_t *pkt, uint8_t iface, uint32_t next_hop);
  static void sinkDeliver(void *ctx, const kl_packet_t *pkt, int16_t rssi, uint8_t iface);
  static void sinkStatus(void *ctx, uint64_t msg_uuid, uint32_t packet_id, uint8_t status);
  static void sinkArchive(void *ctx, const kl_packet_t *pkt);
  static void sinkPresence(void *ctx, const kl_packet_t *pkt, int16_t rssi, uint8_t iface);
  static bool sinkInjectDownlink(void *ctx, const kl_packet_t *pkt);
  static void sinkGatewayStatus(void *ctx, uint64_t msg_uuid, uint32_t packet_id, uint8_t status);
  static void onClientLink(void *ctx, const uint8_t *data, size_t len, int16_t rssi,
                           uint8_t iface);
  static void onConfig(void *ctx, const char *json, size_t len, bool owner);
  static bool onVerifyProof(void *ctx, const uint8_t digest[32], const uint8_t desc[97]);
  static bool onSignModule(void *ctx, const uint8_t digest[32], uint8_t desc[97]);
  static bool onRadioReady(void *ctx);
  static void onOtaFrame(void *ctx, const uint8_t *data, size_t len);
  static bool onApiPacket(void *ctx, const kl_packet_t *pkt) { return ((KlintoNode *)ctx)->api_.on_packet(pkt); }
  void otaFrames(uint32_t now);
  KlintoMeshApi api_;
  /* Кадры обновления по Bluetooth: приём — задача клиента, запись — mesh-задача (там же живёт вся OTA). */
  struct OtaFrame { uint8_t type, len; uint8_t data[190]; };
  static constexpr uint8_t kOtaFrames = 18;
  OtaFrame *ota_frames_ = nullptr;
  volatile uint8_t ota_head_ = 0, ota_tail_ = 0;
  volatile bool ota_state_due_ = false;
  /** Профиль доступа и список отозванных гостей (NVS «hw»). */
  void loadAccess();
  void saveRevocations();
  void updateAdv();
  static void onLog(void *ctx, const char *text);
  static void onInetStatus(void *ctx, bool has_internet, uint16_t rtt_ms, bool allow_relay);
  /** Подписанная настройка железа (BLE/USB JSON и mesh RPC 0x30). */
  bool applySignedHw(const char *p, uint32_t epoch, const uint8_t *sig, size_t sig_len);
  static void onRemoteConfig(void *ctx, const uint8_t *body, size_t len);
  void loadHw();
  uint32_t restart_at_ms_ = 0;
 public:
  int hwBattPin() const { return cfg_.batt_pin; }
  float hwBattRatio() const { return cfg_.batt_ratio_x100 / 100.0f; }
 private:
  static bool onVerifyOwnerClaim(void *ctx, const uint8_t digest[32], const uint8_t *sig,
                                 size_t sig_len);
  static void onOwnerChanged(void *ctx, const char *prefix, uint32_t net_id, uint32_t epoch);
  static bool otaSend(void *ctx, uint8_t type, const uint8_t *payload, size_t len, bool broadcast);
  static void otaState(void *ctx, uint8_t state);
  static bool cellApplyChannel(void *ctx, uint8_t wifi_channel);
  static void cellLocked(void *ctx, uint8_t channel, uint32_t gateway_id, int16_t rssi,
                         uint8_t hops, uint8_t reason);
  static void cellOffline(void *ctx, uint8_t channel);
  static void cellProbe(void *ctx);
  static void onBleHook(void *ctx, bool connected, uint8_t client);
  static void sinkBeacon(void *ctx, const kl_packet_t *pkt, int16_t rssi, uint8_t iface);
  /* Бан по MAC: сохранение списка в NVS, список от Hub (шлюз), проверка подписи Hub. */
  static void sinkBanChanged(void *ctx, const kl_ban_entry_t *entries, uint8_t count);
  static void sinkBanEvent(void *ctx, const kl_ban_event_t *ev);
  static bool banVerify(void *ctx, const uint8_t digest[32], const uint8_t *sig, size_t sig_len);

  kl_config_t cfg_;
  KlintoRouter router_;
  EspNowInterface espnow_;
  LoraInterface lora_;
  BleClientLink ble_;
  SerialClientLink serial_;
  IClientLink *client_link_;
  KlintoClientBridge bridge_;
  KlintoFlashQueue up_queue_;
  /* Uplink шлюза: радио-путь кладёт пакеты в RAM-очередь (микросекунды), HTTP и запись во флеш делает задача шлюза.
   * Раньше каждый принятый пакет писался во флеш прямо под блокировкой роутера — запись на ESP32 останавливает кеш и Wi-Fi,
   * ESP-NOW шлюза почти переставал отвечать (очередь передачи залипала). */
  struct RamUp {
    kl_packet_t pkt;
    int16_t rssi;
    uint8_t iface;
  };
  /* Только шлюзу (HTTP uplink) нужна очередь; у носимого ESP32 DRAM впритык.
   * HTTP-шлюзу 8 слотов: несколько сегментов одного сообщения уходят на Hub одним
   * batch-POST вместо восьми отдельных TLS-запросов (каждый ~1 с задержки). */
  static constexpr uint8_t kRamUpSlots = KL_HAS_MQTT ? 24 : 8;
  RamUp ram_up_[kRamUpSlots];
  volatile uint8_t ram_up_head_ = 0;
  volatile uint8_t ram_up_tail_ = 0;
  portMUX_TYPE ram_up_mux_ = portMUX_INITIALIZER_UNLOCKED;
  bool ramUpPush(const kl_packet_t *pkt, int16_t rssi, uint8_t iface);
  bool ramUpPop(RamUp *out);
  KlintoFlashQueue down_queue_;
  HttpGatewayTransport http_gateway_;
  KlintoGateway gateway_;
  KlintoOta ota_;
  /** Файловый транзит native-пути: дедуп (transferId,seq) перед uplink на шлюзе. */
  KlintoFileTransit file_transit_;
  KlintoCellManager cell_;
  char hardware_id_[24];
  volatile bool started_;
  uint32_t boot_valid_ms_;
  bool ota_config_saved_ = false;
  /* Проверка новой прошивки: связь по транспортам, которые работали до обновления. */
  bool ota_pending_ = false;
  uint8_t ota_need_ifc_ = 0;
  uint32_t ota_relay_until_ = 0;
  uint32_t gw_channel_check_ms_ = 0;
  int8_t led_pin_ = -1;
  bool mesh_task_started_ = false;
  bool client_task_started_ = false;
  bool gateway_task_started_ = false;
  /* Автовыдача личного ключа (klinto_enroll): флаги ставят радио- и шлюзовая задачи, тяжёлое — в своих. */
  struct Enroll {
    uint8_t nonce[8];
    uint32_t next_ms;
    volatile bool reply_due;
    volatile bool relay_due;
    uint32_t relay_node;
    uint8_t relay_request[KL_ENROLL_REQUEST_LEN];
    uint8_t reply[KL_ENROLL_RESPONSE_LEN];
  } enroll_ = {};
  void enrollTick(uint32_t now);
  void enrollRelay();
  void startMeshTask();
  void startClientTask();
  void startGatewayTask();
  void seedHw();
  void otaValidateTick(uint32_t now);
};

#endif  // ESP32
#endif  // KLINTO_RUNTIME_H
