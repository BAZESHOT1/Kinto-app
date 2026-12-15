/**
 * Klinto KMesh_v1 — мост к клиенту (BLE GATT / USB-Serial / WebSocket).
 *
 * Телефон говорит по компактному бинарному протоколу. Кадры длиннее
 * текущего ATT MTU фрагментируются здесь; приложение видит только
 * целые сообщения.
 */
#ifndef KLINTO_BRIDGE_H
#define KLINTO_BRIDGE_H

#include "klinto_access.h"
#include "klinto_config.h"
#include "klinto_packet.h"
#include "klinto_flash_queue.h"
#include "klinto_router.h"
#include "klinto_net.h"

#define KL_CLIENT_MAGIC0 0x53  /* 'S' */
#define KL_CLIENT_MAGIC1 0x47  /* 'G' */
#define KL_CLIENT_VERSION 3
#define KL_CLIENT_HEADER_SIZE 9
#define KL_CLIENT_MAX_FRAME 2048

enum kl_client_frame_t : uint8_t {
  KL_CF_HELLO = 1,
  KL_CF_INFO = 2,
  KL_CF_RPC_UP = 3,
  KL_CF_RPC_DOWN = 4,
  KL_CF_STATUS = 5,
  KL_CF_CONFIG = 6,
  KL_CF_PING = 7,
  KL_CF_PONG = 8,
  KL_CF_LOG = 9,
  KL_CF_SYNC_ACK = 10,
  KL_CF_PROXY_UP = 11,
  KL_CF_PROXY_DOWN = 12,
  KL_CF_INET_STATUS = 13,
  KL_CF_SET_OWNER = 14,
  KL_CF_SET_OWNER_LOCAL = 15,
  /** Микшированный Opus-кадр от узла (E-kMesh звонок). */
  KL_CF_AUDIO_DOWN = 16,
  /** Вход клиента: [1][key_id u32][nonce 16] → модуль отвечает AUTH_CHALLENGE. */
  KL_CF_AUTH_BEGIN = 17,
  /** [1][public u8][nonce 16][pub 33][подпись модуля 64]. */
  KL_CF_AUTH_CHALLENGE = 18,
  /** [1][pass][proof 64][grant_len u8][grant]. */
  KL_CF_AUTH = 19,
  /** [1][level][reason][public][clients][max]. */
  KL_CF_AUTH_RESULT = 20,
  /** Обновление прошивки владельцем: [1 анонс | 2 кусок | 3 запрос состояния][данные как в радио-OTA]. */
  KL_CF_OTA = 21,
  /** [состояние][причина отказа][первый недостающий кусок u16][всего u16]. */
  KL_CF_OTA_STATE = 22,
  /** Файловый transfer native-путь вверх: [kind u8][dst_id u32][кодек klinto_transfer]. Только владелец. */
  KL_CF_FILE_UP = 23,
  /** Файловый transfer вниз: [kind u8][кодек klinto_transfer] (манифест/анк/чанки получателю). */
  KL_CF_FILE_DOWN = 24
};

enum kl_client_flags_t : uint8_t {
  KL_CF_FLAG_FRAGMENT = 0x01,
  KL_CF_FLAG_URGENT = 0x02
};

/** RPC_UP: [dst_id u32][flags u8][msg_uuid u64][RPC bytes]. */
#define KL_CLIENT_UP_HEADER 13

class IClientLink {
 public:
  virtual ~IClientLink() {}
  virtual bool send(const uint8_t *data, size_t len) = 0;
  virtual bool connected() const = 0;
  /** ATT MTU (including the 3-byte header) or serial chunk size. */
  virtual uint16_t mtu() const = 0;
  virtual void poll(uint32_t now_ms) = 0;
  virtual void setReceiveCallback(kl_rx_callback_t cb, void *ctx) = 0;
  /** Human-readable transport name ("BLE", "USB", "WS"). */
  virtual const char *name() const = 0;

  /* Несколько клиентов на одном канале (BLE). USB и тесты — один доверенный клиент с номером 0. */
  virtual uint8_t slots() const { return 1; }
  virtual bool client_connected(uint8_t client) const { return client == 0 && connected(); }
  virtual uint16_t client_mtu(uint8_t client) const { (void)client; return mtu(); }
  virtual bool send_to(uint8_t client, const uint8_t *data, size_t len) { (void)client; return send(data, len); }
  /** Меняется при каждом новом соединении в этом слоте: состояние прежнего клиента к новому не переходит. */
  virtual uint8_t generation(uint8_t client) const { (void)client; return 0; }
  /** Физическое подключение (USB): владелец кабеля и так может перепрошить модуль. */
  virtual bool trusted() const { return true; }
  virtual void kick(uint8_t client) { (void)client; }
};

struct kl_bridge_sink_t {
  void *ctx;
  /** JSON config blob received from the app (Wi-Fi provisioning). */
  void (*config)(void *ctx, const char *json, size_t len, bool owner);
  /** Log line for the app's serial/BLE console (may be null). */
  void (*log)(void *ctx, const char *text);
  /** Приложение сообщило статус интернета: мобильный шлюз вкл/выкл. */
  void (*inet_status)(void *ctx, bool has_internet, uint16_t rtt_ms, bool allow_relay);
  /** Проверка подписи Hub для смены владельца (ECDSA P-256). */
  bool (*verify_owner_claim)(void *ctx, const uint8_t digest[32], const uint8_t *sig,
                             size_t sig_len);
  /** Владелец подтверждён и сохранён: обновить BLE-имя и NODE_PRESENCE. */
  void (*owner_changed)(void *ctx, const char *prefix, uint32_t net_id, uint32_t epoch);
  /** Подписанная настройка железа, пришедшая по mesh (RPC 0x30). */
  void (*remote_config)(void *ctx, const uint8_t *body, size_t len);
  /** Подпись телефона (сжатый открытый ключ 33 + r||s 64). */
  bool (*verify_proof)(void *ctx, const uint8_t digest[32], const uint8_t desc[97]);
  /** Подпись модуля: открытый ключ 33 + r||s 64. */
  bool (*sign_module)(void *ctx, const uint8_t digest[32], uint8_t desc[97]);
  /** Готово ли радио принять следующий пакет клиента (null — всегда). */
  bool (*radio_ready)(void *ctx);
  /** Кадр обновления от владельца. */
  void (*ota)(void *ctx, const uint8_t *data, size_t len);
  /** Ответ на запрос самого модуля к API: клиентам его не отдаём. */
  bool (*api_packet)(void *ctx, const kl_packet_t *pkt);
};

class KlintoClientBridge {
 public:
  KlintoClientBridge();
  void init(KlintoRouter *router, const kl_config_t *cfg, IClientLink *link,
            KlintoFlashQueue *outbox, const kl_bridge_sink_t *sink);

  /** Called by the runtime for every client frame received from the link. */
  void on_link_data(const uint8_t *data, size_t len, uint8_t client = 0);
  /** Called by the runtime for every packet delivered to this node. */
  void deliver_mesh(const kl_packet_t *pkt);
  /** Delivery state from the router/gateway. */
  void status(uint64_t msg_uuid, uint32_t packet_id, uint8_t status);
  /** Server confirmed permanent history (MSG_SYNCED). */
  void synced(uint64_t msg_uuid, uint32_t server_seq);

  void loop(uint32_t now_ms);
  /** Клиент подписался на notify: первый INFO мог уйти раньше CCCD и потеряться — шлём снова. */
  void push_info_burst(uint8_t client = 0);
  /** Настройки доступа (профиль, гости) и отзыв разрешений. */
  void set_access(const kl_access_cfg_t &access) { access_ = access; }
  const kl_access_cfg_t &access() const { return access_; }
  KlintoRevocations &revocations() { return revoked_; }
  KlintoClock &clock() { return clock_; }
  uint8_t client_level(uint8_t client) const;
  uint8_t clients_count() const;
  /** Ждёт разрешения владельца: вход выполнен, доступа ещё нет. Может только отправить запрос на Hub. */
  bool waiting(uint8_t client) const;
  void send_ota_state(const uint8_t state[6]) { send_mask(mask_level(KL_ACCESS_OWNER), KL_CF_OTA_STATE, state, 6); }
  bool send_info(uint8_t client = 0);
  /** Мобильный шлюз: отправить перехваченный пакет в приложение для отправки на Hub. */
  bool proxy_uplink(const kl_packet_t *pkt);
  uint16_t pending_outbox() const { return outbox_ ? outbox_->count() : 0; }

  static uint16_t crc16(const uint8_t *data, size_t len);

 private:
  struct Client {
    bool active;
    uint8_t gen;
    bool over; /* сверх предела модуля: доступа нет, пока не освободится место */
    bool authed;            /* пропуск и владение ключом проверены */
    uint8_t attempts;
    uint8_t reason;         /* kl_access_reason_t последней проверки */
    uint8_t last_level;
    uint16_t tag;           /* метка телефона, см. kl_client_tag */
    uint32_t net_id;
    char prefix[9];
    bool has_grant;
    uint32_t grant_iat;
    uint32_t grant_left_ms; /* 0 — без срока */
    uint32_t grant_at_ms;
    uint32_t since_ms;
    uint32_t active_ms;
    bool challenged;
    uint8_t nonce[16];
    uint8_t peer_nonce[16];
    uint8_t legacy_type;
    uint8_t info_left;
    uint32_t info_next_ms;
    uint32_t info_ms;
    uint8_t wait_tokens;
    uint32_t wait_ms;
    uint8_t *rx;            /* кадр в сборке; память берётся на время подключения */
    uint16_t rx_len;
    uint8_t *frag;
    uint8_t frag_type;
    uint16_t frag_total;
    uint16_t frag_covered;
    uint32_t frag_ms;
  };
  static const size_t kRxCap = 800;
  static const size_t kFragCap = 1024;

  Client *touch(uint8_t client);
  void reset_client(uint8_t client);
  void tick_clients(uint32_t now_ms);
  uint8_t check_auth(Client &c, const uint8_t *p, size_t len, uint32_t now);
  size_t parse_frames(uint8_t client, Client &c);
  void add_fragment(uint8_t client, Client &c, uint8_t type, uint8_t flags, const uint8_t *payload, size_t len);
  volatile bool info_due_[KL_CLIENT_SLOTS] = {};
  bool bound() const;
  uint8_t mask_level(uint8_t min_level) const;
  uint8_t mask_for(uint64_t msg_uuid) const;
  void handle_frame(uint8_t client, uint8_t type, uint8_t flags, const uint8_t *payload, size_t len);
  void handle_rpc_up(uint8_t client, const uint8_t *payload, size_t len);
  void handle_file_up(uint8_t client, const uint8_t *payload, size_t len);
  void handle_config(uint8_t client, const uint8_t *payload, size_t len);
  void handle_proxy_down(const uint8_t *payload, size_t len);
  void handle_inet_status(uint8_t client, const uint8_t *payload, size_t len);
  void handle_set_owner(const uint8_t *payload, size_t len);
  void handle_local_owner(uint8_t client, const uint8_t *payload, size_t len);
  void handle_auth_begin(uint8_t client, const uint8_t *payload, size_t len);
  void handle_auth(uint8_t client, const uint8_t *payload, size_t len);
  void send_auth_result(uint8_t client);
  bool take_wait_token(uint8_t client);
  bool send_frame(uint8_t client, uint8_t type, const uint8_t *payload, size_t len, uint8_t flags = 0);
  /** Отправить всем клиентам маски; true — хотя бы один получил. */
  bool send_mask(uint8_t mask, uint8_t type, const uint8_t *payload, size_t len, uint8_t flags = 0);
  /** Совместимость со старым приложением: кадр A5 5A / JSON INFO. */
  bool send_legacy_frame(uint8_t client, uint8_t type, const char *json, size_t len);
  void flush_legacy_reply(uint8_t client);
  void client_status(uint8_t client, uint64_t msg_uuid, uint8_t status);
  void pump_clients(uint32_t now_ms);
  void flush_outbox();
  void log_line(const char *fmt, ...);
  /** Точечная диагностика RPC: несколько строк на сообщение, без потока логов. */
  void dbg_line(const char *fmt, ...);
  char dbg_text_[160] = {0};
  volatile bool dbg_pending_ = false;

  /** LoRA-фрагментация: собираем пока всё не пришло — отдаём deliver_mesh_reassembled(). */
  struct Reasm {
    bool used;
    uint64_t msg_uuid;
    uint32_t src_id;
    uint32_t packet_id;
    uint8_t total;
    uint8_t got;
    uint8_t lens[8];                 /* длина по frag_index */
    uint8_t chunk[KL_MAX_PAYLOAD];   /* всего 8 фрагментов по индексу */
  };

  Reasm *reasm_add(const kl_packet_t *pkt);
  void reasm_free(Reasm *r);
  void deliver_mesh_reassembled(const kl_packet_t *pkt);

  struct StatusEvt {
    uint64_t msg_uuid;
    uint32_t packet_id;
    uint8_t status;
    uint8_t kind; /* 0 = status, 1 = sync_ack */
    uint32_t server_seq;
  };

  KlintoRouter *router_;
  kl_config_t cfg_;
  IClientLink *link_;
  KlintoFlashQueue *outbox_;
  kl_bridge_sink_t sink_;
  uint16_t seq_;
  Reasm reasm_[8];
  Client clients_[KL_CLIENT_SLOTS];
  KlintoClientScheduler sched_;
  kl_access_cfg_t access_;
  KlintoRevocations revoked_;
  KlintoClock clock_;
  uint32_t up_owner_ = 0, up_guest_ = 0, down_ = 0; /* пакеты клиентов с запуска */
  int8_t inet_client_ = -1;
  uint32_t last_tick_ms_ = 0;
  /* Чей это пакет: статусы доставки возвращаются только отправителю. */
  struct Sent {
    uint64_t uuid;
    uint8_t client;
    uint8_t gen;
  };
  Sent sent_[24];
  uint8_t sent_next_ = 0;
  int8_t sender_of(uint64_t msg_uuid) const;
  uint32_t last_flush_ms_;
  StatusEvt statuses_[16];
  uint8_t status_head_;
  uint8_t status_tail_;
  KlintoLock tx_lock_;
  KlintoLock status_lock_;
  void queue_status(const StatusEvt &evt);
  void flush_statuses();
};

#endif  // KLINTO_BRIDGE_H
