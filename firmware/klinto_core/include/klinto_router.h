/**
 * Klinto KMesh_v1 — ядро маршрутизации.
 *
 * Гибридная схема: AODV для узел-узел, градиент шлюзов для uplink,
 * RSSI-подавление broadcast, L3 ACK с повторами и NODE_PRESENCE.
 *
 * Важно: в LoRa нет link-layer адреса отправителя, поэтому каждый
 * передатчик заполняет last_hop_id — по нему строится обратный маршрут.
 */
#ifndef KLINTO_ROUTER_H
#define KLINTO_ROUTER_H

#include "klinto_config.h"
#include "klinto_packet.h"
#include "klinto_ban.h"
#include "klinto_dedup.h"
#include "klinto_metric.h"
#include "klinto_net.h"
#include "klinto_flow.h"

#if defined(ESP_PLATFORM)
#include <sdkconfig.h> /* цель чипа должна быть известна во всех единицах трансляции */
#endif
#if !defined(KL_ROUTE_TABLE_SIZE) && defined(CONFIG_IDF_TARGET_ESP32C3)
/* C3: память нужна TLS-соединению шлюза с Hub. */
#define KL_ROUTE_TABLE_SIZE 96
#endif
#if !defined(KL_ROUTE_TABLE_SIZE) && defined(CONFIG_IDF_TARGET_ESP32)
/* Классический ESP32: узлу хватает соседей и нужных направлений, память отдана BLE-клиентам. */
#define KL_ROUTE_TABLE_SIZE 128
#endif
#ifndef KL_ROUTE_TABLE_SIZE
#define KL_ROUTE_TABLE_SIZE 256
#endif
#ifndef KL_NEIGHBOR_TABLE
#define KL_NEIGHBOR_TABLE 64
#endif
/** Как часто шлюз повторяет соте очередное событие бана (по одному, по кругу), мс; новые события уходят сразу. */
#ifndef KL_BAN_ANNOUNCE_MS
#define KL_BAN_ANNOUNCE_MS 30000u
#endif
#ifndef KL_PENDING_QUEUE
#define KL_PENDING_QUEUE 12
#endif
#ifndef KL_ACK_TABLE
#define KL_ACK_TABLE 16
#endif
#ifndef KL_BCAST_QUEUE
#define KL_BCAST_QUEUE 8
#endif
/** Кандидаты в родители по пути к шлюзам (основной и резервные). */
#ifndef KL_GW_CANDIDATES
#define KL_GW_CANDIDATES 6
#endif
#define KL_RREQ_RETRY_MS 2500u
#define KL_RREQ_MAX_TRIES 3
#define KL_CAP_MOBILE_GW 0x04
#define KL_CAP_HYBRID_PORTABLE 0x08

struct kl_route_entry_t {
  uint32_t dst_id;
  uint32_t next_hop_id;
  uint8_t iface;
  uint8_t hops;
  int16_t rssi;
  uint32_t last_seen_ms;
  uint32_t expires_ms;
  bool valid;
  bool is_gateway;
  uint8_t cost;
  /* Резервный путь: подставляется сразу, как только основной перестаёт отвечать. */
  bool alt_valid;
  uint8_t alt_iface;
  uint8_t alt_hops;
  uint8_t alt_cost;
  uint32_t alt_next_hop_id;
  uint32_t alt_seen_ms;
};

struct kl_neighbor_t {
  uint32_t node_id;
  uint8_t iface;
  int16_t rssi;
  uint8_t hops;
  uint32_t last_seen_ms;
  bool is_gateway;
  bool used;
  /* Отдельно по каждому радио: когда и с каким RSSI слышали соседа (для карты связей LoRa / ESP-NOW). */
  uint32_t espnow_ms;
  uint32_t lora_ms;
  int16_t espnow_rssi;
  int16_t lora_rssi;
  /* Надёжность по транспортам: недавние потери и разброс RSSI (движение). */
  uint8_t espnow_fail;
  uint8_t lora_fail;
  uint8_t espnow_jitter;
  uint8_t lora_jitter;
  bool portable;
  bool low_power;
  /* Нагрузка эфира у соседа, % (из маяка, который он повторил, и из его присутствия); 0 — неизвестно. */
  uint8_t load_pct;
  uint32_t load_ms;
  bool overloaded; /* с гистерезисом 80/65 %: путь не «дребезжит» около порога */
};

struct kl_gw_route_t {
  bool valid;
  bool mobile;
  uint32_t gateway_id;
  uint32_t next_hop_id;
  uint8_t iface;
  uint8_t hops;
  int16_t rssi;
  uint32_t last_seen_ms;
  uint32_t expires_ms;
  uint8_t cost;
  /** На пути до шлюза есть хотя бы один прыжок LoRa. */
  bool via_lora;
};

struct kl_gw_candidate_t {
  bool via_lora;
  bool used;
  bool mobile;
  uint8_t iface;
  uint8_t hops;
  uint8_t advertised; /* стоимость пути от соседа до шлюза */
  uint8_t heard;      /* маяков подряд: новый путь должен подтвердиться */
  int16_t rssi;
  uint32_t gateway_id;
  uint32_t next_hop_id;
  uint32_t last_seen_ms;
  uint32_t expires_ms;
};

struct kl_pending_t {
  bool used;
  uint8_t tries;
  uint8_t iface_hint;
  uint32_t queued_ms;
  uint32_t next_try_ms;
  kl_packet_t pkt;
};

struct kl_ack_slot_t {
  bool used;
  bool via_gateway;
  uint8_t attempts;
  uint32_t deadline_ms;
  uint32_t hop_id; /* через кого ушёл последний раз: ему засчитывается потеря */
  uint8_t hop_iface;
  kl_packet_t pkt;
};

/** Недавно подтверждённые шлюзом пакеты: Hub-подтверждение («сохранено») приходит позже и должно
 * найти msg_uuid, хотя запись в acks_ уже освобождена. */
struct kl_recent_ack_t {
  uint32_t packet_id;
  uint64_t msg_uuid;
  uint32_t at_ms;
};

struct kl_bcast_slot_t {
  bool used;
  uint32_t packet_id;
  uint32_t due_ms;
  uint8_t mask;                  /* на каких транспортах ретрансляция ещё нужна */
  uint8_t heard[KL_IFACE_COUNT]; /* сколько раз уже услышали этот пакет от других */
  kl_packet_t pkt;
};

struct kl_router_stats_t {
  uint32_t rx_packets;
  uint32_t tx_packets;
  uint32_t dropped_dedup;
  uint32_t dropped_ttl;
  uint32_t dropped_policy;
  uint32_t relayed;
  uint32_t delivered;
  uint32_t acks_sent;
  uint32_t acks_received;
  uint32_t retries;
  uint32_t failures;
  uint32_t rreq_sent;
  uint32_t rrep_sent;
  uint32_t beacons_sent;
  uint32_t presence_sent;
  /** Пробы GW_PROBE: принято / отвечено маяком (диагностика быстрого поиска соты). */
  uint32_t probes_rx;
  uint32_t probes_replied;
  /** Возраст кластерного шлюза в мс (0, если не видели). */
  uint32_t gw_age_ms;
  /** Переключения на резервный путь и подавленные ограничителями передачи. */
  uint32_t failovers;
  uint32_t rate_limited;
  /** Повторы отправителя, пропущенные дальше (потерялись за этим узлом) или подтверждённые заново. */
  uint32_t resent;
  /** Кадры бан-источников, отброшенные на входе (бан по MAC на уровне радио). */
  uint32_t dropped_banned;
};

struct kl_router_sink_t {
  void *ctx;
  /** Transmit on one interface. Return false on queue overflow. */
  bool (*send)(void *ctx, const kl_packet_t *pkt, uint8_t iface, uint32_t next_hop);
  /** Packet addressed to this node (or a broadcast we care about). */
  void (*deliver)(void *ctx, const kl_packet_t *pkt, int16_t rssi, uint8_t iface);
  /** Delivery state for the app. */
  void (*status)(void *ctx, uint64_t msg_uuid, uint32_t packet_id, uint8_t status);
  /** Gateway overheard a message that must be mirrored to the cloud. */
  void (*archive)(void *ctx, const kl_packet_t *pkt);
  /** Gateway learned a node's current attachment point. */
  void (*presence)(void *ctx, const kl_packet_t *pkt, int16_t rssi, uint8_t iface);
  /** Принят GW_BEACON: менеджер соты обновляет RSSI и запускает хэндовер. */
  void (*beacon)(void *ctx, const kl_packet_t *pkt, int16_t rssi, uint8_t iface);
  /** Таблица банов кластера изменилась (событие, истечение TTL) или пора пересохранить остатки сроков: записать в NVS. */
  void (*ban_changed)(void *ctx, const kl_ban_entry_t *entries, uint8_t count);
};

class KlintoRouter {
 public:
  KlintoRouter();
  void init(const kl_config_t *cfg, const kl_router_sink_t *sink);
  void set_interface_mask(uint8_t mask) { iface_mask_ = mask ? mask : KL_IFACE_MASK_ESPNOW; }
  uint8_t interface_mask() const { return iface_mask_; }

  /** Application-originated packet. Fills src/ttl/packet_id/next_hop. */
  bool send(kl_packet_t *pkt, uint32_t now_ms, uint8_t iface_hint = 0xFF, bool need_ack = true);

  /** OTA-пакет соседям (TTL 1, без ретрансляции) только через транспорты из mask. */
  bool send_ota(kl_packet_t *pkt, uint8_t mask, uint32_t now_ms);
  /** Когда последний раз что-то принято по транспорту (0 — ни разу с загрузки). */
  uint32_t last_rx_ms(uint8_t iface) const { return iface < KL_IFACE_COUNT ? last_rx_ms_[iface] : 0; }

  /**
   * Пакет из интернета: маршрутизировать без перезаписи src_id и принудительно
   * выставить FROM_INTERNET. Используется NODE_GATEWAY для downlink.
   */
  bool forward_downlink(kl_packet_t *pkt, uint32_t now_ms);

  /**
   * Подтверждение доставки, пришедшее от телефона-шлюза (мобильный шлюз):
   * снимает пакет с повторов и отдаёт приложению статус «сохранено в Hub».
   */
  bool confirm_delivery(uint32_t packet_id, bool hub_confirmed);

  /** Entry point for every received frame. */
  void on_packet(const kl_packet_t *pkt, uint8_t iface, int16_t rssi, uint32_t now_ms);

  /** Timers: retries, suppression, beacons, presence, route expiry. */
  void tick(uint32_t now_ms);

  /** Периодически вызывается runtime; процент АКБ и зарядка. */
  void set_battery(uint8_t percent, int8_t rssi);
  void set_charging(bool charging);
  void set_relay_allowed(bool allowed);
  void set_internet_status(bool has_internet, uint16_t rtt_ms, bool allow_relay);
  void set_capabilities(uint8_t caps) { capabilities_ = caps; }
  /** Телеметрия прошивки для NODE_PRESENCE. */
  void set_telemetry(uint16_t fw_build, uint8_t chip_arch, uint8_t radio_caps) {
    fw_build_ = fw_build;
    chip_arch_ = chip_arch;
    radio_caps_ = radio_caps;
  }
  void set_ota_state(uint8_t state) { ota_state_ = state; }
  /** Состояние LoRa для телеметрии: 0 — нет модуля, 1 — работает, 2 — ошибка инициализации (err — код RadioLib). */
  void set_lora_status(uint8_t state, int16_t err) {
    lora_state_ = state;
    lora_err_ = err;
  }
  uint8_t lora_state() const { return lora_state_; }
  int16_t lora_err() const { return lora_err_; }
  void set_owner_net_id(uint32_t id) { owner_net_id_ = id; }
  uint32_t owner_net_id() const { return owner_net_id_; }
  uint16_t fw_build() const { return fw_build_; }
  uint8_t chip_arch() const { return chip_arch_; }

  bool relay_enabled() const;
  bool mobile_gateway_active() const;
  bool battery_guard_active() const { return battery_low_; }
  uint8_t battery_percent() const { return battery_; }
  uint16_t internet_rtt_ms() const { return inet_rtt_ms_; }

  const kl_route_entry_t *route(uint32_t dst_id) const;
  const kl_gw_route_t *gateway_route() const { return &gw_; }
  /** Сколько запасных путей к шлюзам известно помимо действующего. */
  uint8_t gateway_backups(uint32_t now_ms) const;
  /** Диагностика для INFO: сколько beacon'ов услышали и когда последний. */
  uint32_t beacons_rx() const { return beacons_rx_; }
  int32_t gateway_age_ms(uint32_t now_ms) const {
    return gw_.valid ? (int32_t)(now_ms - gw_.last_seen_ms) : -1;
  }
  uint8_t channel() const { return cfg_.wifi_channel; }
  /** Нагрузка кластера по транспорту, %: своя и услышанная по пути от шлюза (в том числе по каналу, которого у этого
   * модуля нет). 255 — неизвестно. */
  uint8_t cluster_load(uint8_t iface, uint32_t now_ms) const;
  const kl_neighbor_t *neighbors() const { return neighbors_; }
  uint16_t neighbor_count() const;

  /** Pre-seed a static route (provisioning, tests, fixed backbones). */
  void seed_route(uint32_t dst_id, uint32_t next_hop_id, uint8_t iface, uint8_t hops,
                  int16_t rssi, uint32_t now_ms) {
    KlintoGuard guard(lock_);
    upsert_route(dst_id, next_hop_id, iface, hops, rssi, now_ms, false, 0);
  }

  /** Проверка подписи Hub под событиями бана (на хосте — подставной, на ESP32 — ECDSA ключом OTA). */
  void set_ban_verifier(kl_ban_verify_fn fn, void *ctx) {
    KlintoGuard guard(lock_);
    ban_.set_verifier(fn, ctx);
  }
  /** Событие бана/разбана от Hub (шлюз, по TLS без проверки подписи). Шлюз разошлёт его соте в ближайшем tick. true — таблица изменилась. */
  bool apply_ban_event(const kl_ban_event_t *ev);
  /** Таблица, сохранённая в NVS до перезагрузки (сроки — «осталось секунд» на момент сохранения). */
  void restore_bans(const kl_ban_entry_t *entries, uint8_t count);
  uint8_t ban_count() const { return ban_.count(); }
  bool is_banned(uint32_t node_id) const { return ban_.banned(node_id); }
  /** Сводная нагрузка интерфейса 0..255 (эфир, очередь, потери; сглаженная). */
  uint8_t load_score(uint8_t iface) const { return iface < KL_IFACE_COUNT ? load_score_[iface] : 0; }
  /** Нагрузка соседа, % (из его маяка или присутствия): учитывается в стоимости пути и в обходе перегруженных. */
  void note_neighbor_load(uint32_t node_id, uint8_t pct, uint32_t now_ms);

  /** Gateway only: broadcast a fresh gradient beacon now. */
  void emit_gateway_beacon(uint32_t now_ms);

  /** Скан соты: широковещательный GW_PROBE; шлюз отвечает маяком немедленно. */
  void emit_probe(uint32_t now_ms);

  /** Сменить радиосоту: сбросить маршруты/маяки, привязанные к старому каналу. */
  void on_channel_changed(uint8_t wifi_channel);

  /** Немедленно отправить NODE_PRESENCE (после выбора новой соты). */
  void request_presence() {
    KlintoGuard guard(lock_);
    last_presence_ms_ = 0;
  }

  /** Called by the gateway when the server acknowledges a downlink/uplink. */
  void notify_status(uint64_t msg_uuid, uint32_t packet_id, uint8_t status);

  /** Delay in ms for RSSI-based broadcast suppression (weak = fast). */
  static uint32_t backoff_delay_ms(int16_t rssi, uint32_t salt = 0);
  /** Штраф носимого ретранслятора поверх RSSI-backoff. */
  uint16_t relay_penalty_ms(uint8_t iface) const;

  const kl_router_stats_t *stats() const { return &stats_; }

  /** Интерфейс последней успешной отправки (KL_IFACE_ESP_NOW / KL_IFACE_LORA). */
  uint8_t lastTxIface() const { return last_tx_iface_; }
  uint16_t pending_count() const;
  uint16_t ack_count() const;

 private:
  void learn_neighbor(uint32_t node_id, uint8_t iface, int16_t rssi, uint32_t now_ms,
                      uint8_t hops, bool is_gateway);
  bool upsert_route(uint32_t dst_id, uint32_t next_hop_id, uint8_t iface, uint8_t hops, int16_t rssi, uint32_t now_ms,
                    bool is_gateway, uint8_t advertised);
  const kl_route_entry_t *find_route(uint32_t dst_id) const;
  kl_route_entry_t *mutable_route(uint32_t dst_id);
  kl_neighbor_t *find_neighbor(uint32_t node_id);
  const kl_neighbor_t *find_neighbor(uint32_t node_id) const;
  uint8_t link_cost(uint32_t node_id, uint8_t iface, int16_t rssi, uint32_t now_ms) const;
  void note_link(uint32_t node_id, uint8_t iface, bool ok);
  /** Основной путь не отвечает: перейти на резервный. false — резервного нет. */
  bool route_failover(uint32_t dst_id, uint32_t now_ms);
  void learn_gateway(uint32_t gateway_id, uint32_t relay_id, uint8_t iface, uint8_t hops, uint8_t advertised,
                     int16_t rssi, bool mobile, uint32_t now_ms, bool via_lora = false);
  void select_gateway(uint32_t now_ms);
  uint8_t candidate_cost(const kl_gw_candidate_t &c, uint32_t now_ms) const;
  /** Лучший кандидат мимо указанного соседа (не отправлять пакет назад тому, от кого пришёл). */
  const kl_gw_candidate_t *gateway_avoiding(uint32_t node_id, uint32_t now_ms) const;
  /** Выбрать следующий прыжок и передать unicast; used_* — через кого ушло. */
  bool dispatch(const kl_packet_t *pkt, uint32_t came_from, uint32_t now_ms, uint32_t *used_hop, uint8_t *used_iface);
  bool control_authentic(const kl_packet_t *pkt, uint32_t now_ms);
  bool take_token(uint8_t *tokens, uint32_t *refill_ms, uint8_t capacity, uint16_t period_ms, uint32_t now_ms);
  uint8_t hop_limit(uint8_t known_hops) const;
  bool pin_gateway_key(uint32_t gateway_id, const uint8_t key[8], uint32_t now_ms);
  void expire(uint32_t now_ms);
  void handle_beacon(const kl_packet_t *pkt, uint8_t iface, int16_t rssi, uint32_t now_ms);
  void learn_reverse_route(const kl_packet_t *pkt, uint8_t iface, int16_t rssi, uint32_t now_ms);
  void handle_rreq(kl_packet_t *pkt, uint8_t iface, int16_t rssi, uint32_t now_ms);
  void handle_rrep(kl_packet_t *pkt, uint8_t iface, int16_t rssi, uint32_t now_ms);
  void send_ack(const kl_packet_t *original, uint8_t iface, uint32_t now_ms);
  bool send_rreq(uint32_t target, uint8_t attempt, uint32_t now_ms);
  void schedule_broadcast(const kl_packet_t *pkt, int16_t rssi, uint32_t now_ms, uint8_t iface);
  void cancel_broadcast(uint32_t src_id, uint32_t packet_id, uint8_t iface);
  void run_broadcast(kl_bcast_slot_t &slot, uint32_t now_ms);
  bool transmit(const kl_packet_t *pkt, uint8_t iface, uint32_t next_hop, uint32_t now_ms);
  bool transmit_on_all(const kl_packet_t *pkt, uint32_t now_ms);
  bool queue_pending(const kl_packet_t *pkt, uint8_t iface_hint, uint32_t now_ms);
  void flush_pending(uint32_t dst_id, uint32_t now_ms);
  uint32_t ack_wait_ms(uint32_t dst_id, uint8_t iface, uint8_t attempts) const;
  void register_ack(const kl_packet_t *pkt, bool via_gateway, uint32_t hop_id, uint8_t hop_iface, uint32_t now_ms);
  bool is_gateway() const { return cfg_.role == KL_ROLE_GATEWAY; }
  bool gateway_like() const;
  void emit_mobile_beacon(uint32_t now_ms);
  /* allow_cached: на GW_PROBE повторяем последний подписанный маяк без новой ECDSA-подписи —
   * подпись занимает сотни мс, а носимый стоит на канале при скане всего ~160 мс. */
  void emit_gateway_beacon_locked(uint32_t now_ms, bool allow_cached = false);
  kl_packet_t cached_beacon_;
  bool cached_beacon_valid_ = false;
  uint32_t cached_beacon_ms_ = 0;
  /** Последний дополнительный повтор маяка только по ESP-NOW. */
  uint32_t espnow_repeat_ms_ = 0;
  uint32_t last_probe_reply_ms_ = 0;
  void maybe_presence(uint32_t now_ms);
  void update_load(uint32_t now_ms);
  void handle_ban_frame(const kl_packet_t *pkt, uint32_t now_ms, uint8_t iface, int16_t rssi);
  void emit_ban_events(uint32_t now_ms);
  void ban_tick(uint32_t now_ms);
  KlintoBanStore ban_;
  uint32_t ban_announce_ms_ = 0;
  uint32_t ban_persist_ms_ = 0;
  uint8_t load_score_[KL_IFACE_COUNT] = {0};
  uint32_t load_update_ms_ = 0;

  kl_config_t cfg_;
  kl_router_sink_t sink_;
  uint8_t iface_mask_;
  uint32_t last_rx_ms_[KL_IFACE_COUNT] = {0};
  KlintoDedup dedup_;

  kl_route_entry_t routes_[KL_ROUTE_TABLE_SIZE];
  kl_neighbor_t neighbors_[KL_NEIGHBOR_TABLE];
  kl_gw_route_t gw_;
  kl_gw_candidate_t gwc_[KL_GW_CANDIDATES] = {};
  /** Последний принятый маяк действующего шлюза: им отвечаем на пробы соседей, не дожидаясь самого шлюза. */
  kl_packet_t relay_beacon_;
  uint32_t relay_beacon_ms_ = 0;
  uint8_t parent_load_ = 0;
  uint32_t parent_load_ms_ = 0;
  /** Отчёты дальних соседей о нагрузке их веток (см. kl_load_up_code). */
  struct UpLoad {
    uint32_t node_id;
    uint32_t ms;
    uint8_t load;
  } up_load_[4] = {};
  void note_up_load(uint32_t node_id, uint8_t field, uint32_t now_ms);
  /** Своя нагрузка и нагрузка веток за нами — без того, что пришло от родителя, чтобы значения не ходили по кругу. */
  uint8_t branch_load_byte(uint32_t now_ms) const;
  uint8_t cluster_load_byte(uint32_t now_ms) const;
  uint32_t relay_probe_ms_ = 0;
  uint32_t lora_beacon_ms_[4] = {};
  uint32_t lora_beacon_gw_[4] = {};
  /** Уже проверенные подписи управления (маяк приходит от нескольких соседей). */
  struct Verified {
    uint32_t src_id;
    uint32_t packet_id;
    uint8_t mac[8];
  } verified_[8] = {};
  uint8_t verified_idx_ = 0;
  /** Ключ шлюза запоминается: чужой ключ под тем же номером отвергается, пока шлюз слышен. */
  struct KeyPin {
    uint32_t gateway_id;
    uint32_t seen_ms;
    uint8_t key[8];
  } pins_[4] = {};
  uint8_t rreq_tokens_ = 8;
  uint32_t rreq_refill_ms_ = 0;
  uint32_t decay_slot_ = 0;
  uint8_t relay_tokens_ = 40;
  uint32_t relay_refill_ms_ = 0;
  kl_pending_t pending_[KL_PENDING_QUEUE];
  kl_ack_slot_t acks_[KL_ACK_TABLE];
  kl_recent_ack_t recent_acks_[8] = {};
  uint8_t recent_ack_idx_ = 0;
  kl_bcast_slot_t bcasts_[KL_BCAST_QUEUE];

  uint8_t battery_;
  int8_t last_rssi_;
  uint8_t capabilities_;
  bool charging_;
  bool battery_low_;
  bool relay_allowed_;
  bool inet_has_;
  bool mobile_gateway_;
  uint16_t inet_rtt_ms_;
  uint16_t fw_build_;
  uint8_t chip_arch_;
  uint8_t radio_caps_;
  uint8_t lora_state_ = 0;
  int16_t lora_err_ = 0;
  uint8_t ota_state_;
  uint32_t owner_net_id_;
  uint32_t last_presence_ms_;
  uint32_t last_presence_gw_hop_;
  uint32_t last_beacon_ms_;
  uint32_t last_mobile_beacon_ms_;
  uint32_t beacons_rx_ = 0;
  uint32_t boot_ms_;
  kl_router_stats_t stats_;
  uint8_t last_tx_iface_ = KL_IFACE_ESPNOW;
  KlintoFlowMeter flow_;
  KlintoLock lock_;
};

#endif  // KLINTO_ROUTER_H
