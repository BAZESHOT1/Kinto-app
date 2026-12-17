/**
 * kMesh — доступ клиентов к модулю сети.
 *
 * Модуль не хранит ни токенов, ни ключей аккаунтов: трафик приложения зашифрован до Hub личным ключом телефона.
 * Здесь решается только одно: кому разрешено пользоваться модулем и кто его владелец.
 *
 *  - «Пропуск» (pass): Hub подписывает связку «пользователь + открытый ключ телефона». Телефон доказывает владение
 *    ключом подписью над случайным числом модуля, поэтому перехваченный пропуск бесполезен.
 *  - «Разрешение» (grant): Hub по решению владельца подписывает доступ пользователя к конкретному личному модулю.
 *  - Настройки модуля меняет только команда с подписью Hub (её получает только владелец).
 */
#ifndef KLINTO_ACCESS_H
#define KLINTO_ACCESS_H

#include "klinto_packet.h"

#include <stdint.h>
#include <stddef.h>
#include <stdbool.h>

/** Сколько клиентов модуль обслуживает одновременно. */
#define KL_MAX_CLIENTS 6
/** Ещё одно соединение: владелец может подключиться к заполненному модулю, а лишнему клиенту — объяснить отказ. */
#define KL_CLIENT_SLOTS (KL_MAX_CLIENTS + 1)

enum kl_access_level_t : uint8_t {
  KL_ACCESS_NONE = 0,  /* подключён, но пользоваться сетью нельзя */
  KL_ACCESS_GUEST = 1, /* только передача пакетов */
  KL_ACCESS_OWNER = 2  /* передача с приоритетом и управление модулем */
};

enum kl_access_reason_t : uint8_t {
  KL_ACC_OK = 0,
  KL_ACC_NEED_AUTH = 1,    /* личный модуль: нужен пропуск */
  KL_ACC_NEED_GRANT = 2,   /* личный модуль: нужно разрешение владельца */
  KL_ACC_EXPIRED = 3,
  KL_ACC_REVOKED = 4,
  KL_ACC_BAD_SIGNATURE = 5,
  KL_ACC_BUSY = 6,
  KL_ACC_GUESTS_OFF = 7
};

struct kl_access_cfg_t {
  bool is_public;          /* публичный профиль: гости подключаются без разрешения */
  bool guests_enabled;     /* гости вообще допускаются */
  bool requests_enabled;   /* владелец принимает запросы на личный модуль (для рекламы BLE) */
  uint8_t max_clients;     /* 1..KL_MAX_CLIENTS */
  bool relay_enabled;      /* ретрансляция чужих пакетов */
};

#define KL_REVOKED_SLOTS 8
struct kl_revoked_t {
  uint32_t net_id;
  uint32_t at; /* разрешения, выданные не позже этого времени, недействительны */
};

struct kl_pass_t {
  char prefix[9];
  uint32_t net_id;
  uint32_t key_id;
  uint32_t iat;
  uint32_t exp;
  uint8_t pub[33];
  uint8_t sig_len;
  uint8_t sig[72];
};

struct kl_grant_t {
  uint32_t net_id;
  uint32_t iat;
  uint32_t exp; /* 0 — до отзыва владельцем */
  uint8_t sig_len;
  uint8_t sig[72];
};

/** Размер фиксированной части пропуска и разрешения на проводе. */
#define KL_PASS_HEAD 58
#define KL_GRANT_HEAD 13

/** [prefix 8][net u32][key u32][iat u32][exp u32][pub 33][sig_len u8][sig]. Возвращает длину или 0. */
size_t kl_pass_parse(const uint8_t *data, size_t len, kl_pass_t *out);
/** [net u32][iat u32][exp u32][sig_len u8][sig]. Возвращает длину или 0. */
size_t kl_grant_parse(const uint8_t *data, size_t len, kl_grant_t *out);

void kl_pass_digest(const kl_pass_t *pass, uint8_t out[32]);
void kl_grant_digest(const char *mod6, const kl_grant_t *grant, uint8_t out[32]);
/** Что подписывает телефон, доказывая владение ключом из пропуска. */
void kl_proof_digest(const char *mod6, const uint8_t module_nonce[16], const uint8_t client_nonce[16], uint8_t out[32]);
/** Что подписывает модуль, доказывая приложению свою подлинность. */
void kl_module_digest(const char *mod6, const uint8_t client_nonce[16], uint8_t out[32]);

/** Метка клиента в старших битах msg_uuid пакетов от Hub: по ней модуль знает, какому телефону отдать ответ. 0 — без метки. */
static inline uint16_t kl_client_tag(uint32_t key_id) { return (uint16_t)(key_id % 4095u + 1u); }
static inline uint16_t kl_uuid_tag(uint64_t msg_uuid) { return (uint16_t)(msg_uuid >> 52); }

/**
 * Часы модуля: своих часов у него нет, поэтому хранится нижняя граница текущего времени. Её поднимают подписанные
 * Hub документы и маяки шлюза; назад время не идёт.
 */
class KlintoClock {
 public:
  void note(uint32_t unix_s, uint32_t now_ms);
  /** Секунды Unix или 0, если время ещё неизвестно. */
  uint32_t now(uint32_t now_ms) const;

 private:
  uint32_t base_ = 0;
  uint32_t at_ms_ = 0;
};

/** Список отозванных гостей. При переполнении старые разрешения отзываются целиком (min_iat). */
class KlintoRevocations {
 public:
  void revoke(uint32_t net_id, uint32_t at);
  bool revoked(const kl_grant_t &grant) const;
  const kl_revoked_t *items() const { return items_; }
  uint32_t min_iat() const { return min_iat_; }
  void restore(const kl_revoked_t *items, size_t count, uint32_t min_iat);

 private:
  kl_revoked_t items_[KL_REVOKED_SLOTS] = {};
  uint32_t min_iat_ = 0;
};

/**
 * Общая очередь отправки клиентов модуля. Порядок: голос, затем пакеты владельца, затем гости по кругу.
 * На каждые 4 пакета владельца уходит один гостевой, чтобы гости не «зависали» совсем.
 * Внутри класса (владельцы и гости) клиенты идут по кругу: каждый получает ход, а не первый в очереди.
 * Пакет, ждущий дольше KL_SCHED_AGE_MS, обслуживается раньше голоса: поток голоса не морит остальное.
 * Внутри класса клиента сообщения/ответы идут раньше файловых чанков: файл — фоновый поток.
 */
#define KL_SCHED_SLOTS 20
#define KL_SCHED_GUEST_MAX 6       /* больше пакетов один гость в очереди не держит */
#define KL_SCHED_OWNER_RESERVED 6  /* место, которое гости занять не могут */
#define KL_SCHED_GUEST_RATE 12     /* пакетов в секунду на гостя */
#define KL_SCHED_GUEST_BURST 40    /* запас на длинный запрос (сегменты) */
#define KL_SCHED_AGE_MS 2000u      /* столько ждёт не-голосовой пакет до внеочереди */

class KlintoClientScheduler {
 public:
  bool push(uint8_t client, bool owner, const kl_packet_t *pkt, uint32_t now_ms);
  bool pop(kl_packet_t *out, uint8_t *client, uint32_t now_ms);
  void drop_client(uint8_t client);
  uint8_t depth() const;
  uint8_t depth(uint8_t client) const;

 private:
  struct Slot {
    bool used;
    bool owner;
    uint8_t client;
    uint32_t order;
    uint32_t at_ms; /* когда пакет встал в очередь: по этому возрасту работает старение */
    kl_packet_t pkt;
  };
  struct Bucket {
    uint32_t at_ms;
    uint16_t tokens_x16;
    bool init;
  };
  bool take_token(uint8_t client, uint32_t now_ms);
  int oldest(int client, int owner, bool voice_only) const;
  /** Самый старый не-голосовой пакет, прождавший дольше KL_SCHED_AGE_MS; -1 — нет такого. */
  int aged(uint32_t now_ms) const;

  Slot *slots_ = nullptr; /* из кучи: статической памяти ESP32 почти не остаётся */
  Bucket buckets_[KL_CLIENT_SLOTS] = {};
  uint32_t order_ = 1;
  uint8_t next_guest_ = 0;
  uint8_t next_owner_ = 0;
  uint8_t owner_run_ = 0;
};

#endif  // KLINTO_ACCESS_H
