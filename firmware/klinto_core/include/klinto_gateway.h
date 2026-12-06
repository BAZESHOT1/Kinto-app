/**
 * Klinto KMesh_v1 — интернет-шлюз.
 *
 * Шлюз не пытается расшифровать чужой трафик: он пересылает исходный
 * MeshPacket (base64) и радиометаданные на сервер. Сервер хранит
 * shadow copy до постоянной синхронизации владельцем.
 *
 * MQTT-контракт: klinto/kmesh/v1/gw/<gateway_id>/{up,down,presence}.
 */
#ifndef KLINTO_GATEWAY_H
#define KLINTO_GATEWAY_H

#include "klinto_ban.h"
#include "klinto_config.h"
#include "klinto_packet.h"
#include "klinto_flash_queue.h"

class IGatewayTransport {
 public:
  virtual ~IGatewayTransport() {}
  virtual bool connect() = 0;
  virtual void disconnect() = 0;
  virtual bool connected() const = 0;
  virtual bool publish(const char *topic, const uint8_t *data, size_t len) = 0;
  /** Умеет принять несколько пакетов одним запросом (тема «batch»). */
  virtual bool batching() const { return false; }
  /**
   * События бана/разбана модулей ЭТОГО кластера от Hub. since — курсор: наибольший seq, уже полученный шлюзом
   * (0 — ничего не знает, Hub вернёт действующие баны). До max событий в out, *n — сколько, *more — есть ещё.
   * true — ответ получен. По умолчанию (MQTT, тесты) событий нет.
   */
  virtual bool fetch_bans(uint32_t since, kl_ban_event_t *out, uint8_t max, uint8_t *n, bool *more) {
    (void)since;
    (void)out;
    (void)max;
    (void)n;
    (void)more;
    return false;
  }
  /** @return bytes read, 0 when no message, -1 on transport error. */
  virtual int read(char *topic, size_t topic_cap, uint8_t *data, size_t data_cap) = 0;
  virtual void loop() = 0;
};

struct kl_gateway_sink_t {
  void *ctx;
  /** Hand a server-originated packet back to the router. */
  bool (*inject_downlink)(void *ctx, const kl_packet_t *pkt);
  /** Delivery/sync status for the client bridge (optional). */
  void (*status)(void *ctx, uint64_t msg_uuid, uint32_t packet_id, uint8_t status);
  /** Hub прислал событие бана/разбана для кластера шлюза (с подписью): применить и разослать соте. */
  void (*ban_event)(void *ctx, const kl_ban_event_t *ev);
};

/** Период опроса событий бана у Hub, мс (если Hub сказал «есть ещё» — следующий опрос сразу). */
#ifndef KL_BAN_POLL_MS
#define KL_BAN_POLL_MS 30000u
#endif

struct kl_gateway_stats_t {
  uint32_t uplink_ok;
  uint32_t uplink_fail;
  uint32_t downlink_ok;
  uint32_t queued;
  uint32_t reconnects;
};

class KlintoGateway {
 public:
  struct Up {
    const kl_packet_t *pkt;
    int16_t rssi;
    uint8_t iface;
  };
  /** Несколько накопившихся пакетов сразу: один запрос к Hub вместо запроса на каждый (голос идёт ~12 пакетов/с). */
  void publish_archives(const Up *list, int count, uint32_t now_ms);
  KlintoGateway();
  void init(const kl_config_t *cfg, IGatewayTransport *transport, KlintoFlashQueue *queue,
            const kl_gateway_sink_t *sink);

  /** Mirror an overheard or uplink packet to the archive topic. */
  bool publish_archive(const kl_packet_t *pkt, int16_t rssi, uint8_t iface, uint32_t now_ms);
  /** Report node attachment (node_id -> gateway_id) to the backend. */
  bool publish_presence(const kl_packet_t *pkt, int16_t rssi, uint8_t iface, uint32_t now_ms);
  /** Direct server event (MSG_SYNCED) translated to the bridge. */
  void notify_synced(uint64_t msg_uuid, uint32_t server_seq);

  void loop(uint32_t now_ms);
  bool online() const { return transport_ && transport_->connected(); }
  const kl_gateway_stats_t *stats() const { return &stats_; }

 private:
  bool ensure_connected(uint32_t now_ms);
  bool publish_json(const char *suffix, const char *json, size_t len);
  bool send_archive(const kl_packet_t *pkt, int16_t rssi, uint8_t iface);
  /** JSON одного пакета; 0 — не поместился. */
  size_t build_archive(const kl_packet_t *pkt, int16_t rssi, uint8_t iface, char *out, size_t cap);
  char *batch_ = nullptr;
  bool publish_archive_locked(const kl_packet_t *pkt, int16_t rssi, uint8_t iface,
                              uint32_t now_ms);
  bool publish_presence_locked(const kl_packet_t *pkt, int16_t rssi, uint8_t iface,
                               uint32_t now_ms);
  void drain_queue(uint32_t now_ms);
  void handle_downlink(const uint8_t *data, size_t len);

  kl_config_t cfg_;
  IGatewayTransport *transport_;
  KlintoFlashQueue *queue_;
  kl_gateway_sink_t sink_;
  kl_gateway_stats_t stats_;
  uint32_t backoff_ms_;
  uint32_t next_attempt_ms_;
  uint32_t last_ok_ms_;
  uint32_t ban_poll_ms_ = 0;
  uint32_t ban_since_ = 0;
  char topic_up_[64];
  char topic_down_[64];
  char topic_presence_[64];
  char topic_batch_[64];
  KlintoLock lock_;
};

#endif  // KLINTO_GATEWAY_H
