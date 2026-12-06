/**
 * Бан модулей по node_id на уровне радио — по кластерам и с TTL 72 часа.
 *
 * Постоянного общего списка на модулях нет. Заблокированный модуль при подключении к kMesh неизбежно обращается к Hub
 * (идентификация, выдача ключа). Hub отказывает ему и рассылает событие ban(id, ttl) ТОЛЬКО в кластер того шлюза,
 * через который пришло обращение; при unban — событие unban(id) в эти же кластеры. Шлюз опрашивает Hub по курсору
 * (since=<seq>), получает только события своего кластера, применяет и рассылает соте кадрами NODE_CONFIG op 0x35
 * (broadcast, без шифрования: подлинность даёт подпись Hub ключом OTA, общего ключа соты нет).
 *
 * Время. Часов реального времени у узлов может не быть, поэтому срок хранится как «осталось секунд» (rem_s) и
 * уменьшается по monotonic-времени (uptime). Шлюз при каждой рассылке кладёт в кадр «прошло секунд» (elapsed_s =
 * ttl_s - rem_s) — узел, принявший событие, ставит rem_s = ttl_s - elapsed_s. В NVS узел сохраняет rem_s при каждом
 * изменении и раз в KL_BAN_PERSIST_S; время выключения узел не знает, поэтому после перезагрузки срок оценивается
 * сверху (запись живёт не короче, чем нужно, но не дольше исходных 72 ч от последнего сохранения). Повтор шлюзом
 * того же события (тот же seq) срок не меняет.
 *
 * Кадр: RPC-префикс [0x35][0][0xFF 0xFF], затем
 *   [kind u8: 1 ban, 2 unban][seq u32][id u32][ttl_s u32][elapsed_s u32][sig_len u8][sig DER].
 * Подписывается sha256("KLINTO-BAN2|<b|u>|<seq>|<id hex8>|<ttl_s>") — elapsed_s не подписан (его ставит шлюз).
 * seq — монотонный номер события на Hub: событие со старым seq для того же id игнорируется. Unban оставляет на узле
 * «надгробие» (запись kind=2) на оставшийся срок бана, чтобы повтор старого ban-кадра не вернул блокировку.
 * Старые прошивки кадр не разбирают и ретранслируют как обычный broadcast (op 0x34 прежней версии больше не шлётся).
 */
#ifndef KLINTO_BAN_H
#define KLINTO_BAN_H

#include <stddef.h>
#include <stdint.h>

#define KL_BAN_MAX 32u
#define KL_BAN_SIG_MAX 72u
#define KL_BAN_RPC_HEAD 4u
#define KL_BAN_FIXED_LEN (KL_BAN_RPC_HEAD + 1 + 4 + 4 + 4 + 4 + 1)
/** Срок блокировки в кластере: 72 часа. */
#define KL_BAN_TTL_S 259200u
#define KL_BAN_KIND_BAN 1u
#define KL_BAN_KIND_UNBAN 2u
/** Как часто узел пересохраняет оставшиеся сроки в NVS (без изменений списка), с. */
#ifndef KL_BAN_PERSIST_S
#define KL_BAN_PERSIST_S 21600u
#endif

/** Событие от Hub / из эфира. */
struct kl_ban_event_t {
  uint8_t kind;
  uint32_t seq;
  uint32_t id;
  uint32_t ttl_s;
  uint32_t elapsed_s;
  uint8_t sig_len;
  uint8_t sig[KL_BAN_SIG_MAX];
};

/** Запись на узле. sig_len=0 — подписи нет (восстановлено из NVS): шлюз такую не рассылает. */
struct kl_ban_entry_t {
  uint32_t id;
  uint32_t seq;
  uint32_t ttl_s;
  uint32_t rem_s;
  uint8_t kind;
  uint8_t dirty; /* шлюзу: разослать соте немедленно */
  uint8_t sig_len;
  uint8_t sig[KL_BAN_SIG_MAX];
};

/** Дайджест подписываемой строки события. */
void kl_ban_event_digest(uint8_t kind, uint32_t seq, uint32_t id, uint32_t ttl_s, uint8_t digest[32]);
/** Событие в кадр (payload пакета). elapsed_s ставит вызывающий. 0 — нет подписи или не влезло. */
size_t kl_ban_encode_event(const kl_ban_event_t *ev, uint8_t *out, size_t cap);
bool kl_ban_decode_event(const uint8_t *payload, size_t len, kl_ban_event_t *out);
/**
 * Разбор ответа Hub GET /kmesh/v1/bans:
 *   {"ok":true,"seq":N,"more":false,"events":[{"k":"b","id":..,"seq":..,"ttl":..,"el":..,"sig":"hex"},...]}
 * Возвращает до max событий, *more — есть ещё (шлюз спросит сразу).
 */
bool kl_ban_parse_events(const char *body, size_t len, kl_ban_event_t *out, uint8_t max, uint8_t *n, bool *more);
/** Записи в hex для NVS: [count u8] + count * (id, seq, ttl_s, rem_s u32 LE, kind u8) и обратно. */
#define KL_BAN_HEX_MAX (2u * (1u + 17u * KL_BAN_MAX) + 1u)
size_t kl_ban_to_hex(const kl_ban_entry_t *e, uint8_t count, char *out, size_t cap);
/** Число прочитанных записей, 0 при ошибке. */
uint8_t kl_ban_from_hex(const char *hex, kl_ban_entry_t *out, uint8_t max);

typedef bool (*kl_ban_verify_fn)(void *ctx, const uint8_t digest[32], const uint8_t *sig, size_t sig_len);

enum kl_ban_result_t {
  KL_BAN_REJECTED = 0, /* мусор или подпись не сошлась */
  KL_BAN_OLD,          /* seq старее известного или срок уже вышел */
  KL_BAN_SAME,         /* уже применено: ретранслировать можно, проверять заново не надо */
  KL_BAN_APPLIED       /* список изменился */
};

class KlintoBanStore {
 public:
  KlintoBanStore() { reset(); }
  void reset();
  void set_verifier(kl_ban_verify_fn fn, void *ctx) {
    verify_ = fn;
    verify_ctx_ = ctx;
  }
  /** Событие из эфира: подпись Hub обязательна. */
  kl_ban_result_t accept(const kl_ban_event_t *ev);
  /** Событие от Hub по TLS (шлюз): без проверки подписи, но подпись сохраняется для рассылки соте. */
  kl_ban_result_t apply_trusted(const kl_ban_event_t *ev);
  /** Восстановление из NVS после перезагрузки (без подписей). Заменяет текущие записи. */
  void restore(const kl_ban_entry_t *e, uint8_t count);
  /** Учёт времени по monotonic now_ms. true — какие-то записи истекли и удалены. */
  bool expire(uint32_t now_ms);
  /** Заблокирован ли id (запись-бан с непустым сроком). */
  bool banned(uint32_t node_id) const;
  uint8_t count() const { return count_; }
  const kl_ban_entry_t *entries() const { return e_; }
  /** Следующая запись с подписью для рассылки (по кругу); nullptr — нечего слать. dirty-записи отдаются первыми. */
  kl_ban_entry_t *next_announce(bool dirty_only);

 private:
  kl_ban_result_t put(const kl_ban_event_t *ev, bool trusted);
  int find(uint32_t id) const;
  void remove_at(uint8_t i);
  kl_ban_entry_t e_[KL_BAN_MAX];
  uint8_t count_ = 0;
  uint8_t rr_ = 0;
  uint32_t last_ms_ = 0;
  uint32_t acc_ms_ = 0;
  bool clock_ = false;
  kl_ban_verify_fn verify_ = nullptr;
  void *verify_ctx_ = nullptr;
};

#endif /* KLINTO_BAN_H */
