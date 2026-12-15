/**
 * Klinto KMesh — передача больших файлов (native radio-протокол, типы 14/15/16).
 *
 * Портируемое ядро (без ESP32-зависимостей): кодеки манифеста/чанка/ACK,
 * скользящее окно отправителя и получателя с битовой картой на 256 чанков,
 * транзитный дедуп ретрансляторов и сериализация прогресса для resume.
 * Transport-обвязка (радио, BLE-кадры, запись на флеш) — в runtime/bridge;
 * прикладной путь сегодня идёт через DATA_PAYLOAD/KM2 (см.
 * docs/mesh-file-transfer.md), этот модуль — radio-уровень того же протокола:
 * transferId (u64 = первые 8 байт sha256 шифртекста), seq/total, ACK-биткарта.
 *
 * Модель надёжности: end-to-end selective repeat. Прыжки (ESP-NOW/LoRa)
 * форвардят пакеты store-and-forward штатным роутером (дедуп по packet_id,
 * pending/ACK-таблицы), файл-ретрансмиты делает только отправитель по ACK
 * получателя (Hub/телефон). Ретранслятор файл целиком не буферизует: только
 * дедуп-кольцо KlintoFileTransit (32 ключа), как OTA-transit.
 */
#ifndef KLINTO_TRANSFER_H
#define KLINTO_TRANSFER_H

#include "klinto_config.h"
#include "klinto_packet.h"
#include "klinto_util.h"

/** Полезные данные одного чанка: заголовок чанка 13 байт + данные укладываются
 * в KL_MAX_PAYLOAD (200), как OTA-чанк (180) — совместимо с LoRa-фрагментами. */
#define KL_FILE_CHUNK_DATA 180
/** Окно ACK-битовой карты: 256 чанков (32 байта), на 8 окон больше sender-window. */
#define KL_FILE_WINDOW_BITS 256
#define KL_FILE_WINDOW_BYTES (KL_FILE_WINDOW_BITS / 8)
/** Sender-window не больше 32: маски в окне — uint32, слоты sent_at — массив на 32. */
#define KL_FILE_SENDER_WINDOW_MAX 32
/** Протокольный потолок размера: 50 МиБ (эффективный лимит Hub — config.maxUploadBytes). */
#define KL_FILE_MAX_SIZE (50u * 1024u * 1024u)
/** Жёсткий потолок LoRa-профиля: 256 КиБ (duty-cycle 10% делает больше нереальным). */
#define KL_FILE_LORA_MAX_SIZE (256u * 1024u)
/** Рекомендуемые окна native-пути по транспорту первого прыжка. */
#define KL_FILE_WINDOW_ESPNOW 16
#define KL_FILE_WINDOW_LORA 4
/** Имя файла в манифесте обрезается под бюджет пакета (200 байт). */
#define KL_FILE_NAME_MAX 96

enum kl_file_kind_t : uint8_t {
  KL_FILE_KIND_MANIFEST = 1,
  KL_FILE_KIND_CHUNK = 2,
  KL_FILE_KIND_ACK = 3
};

enum kl_file_transport_t : uint8_t {
  KL_FILE_TRANSPORT_ESPNOW = 0,
  KL_FILE_TRANSPORT_LORA = 1
};

enum kl_file_ack_status_t : uint8_t {
  KL_FILE_ACK_PROGRESS = 0,
  KL_FILE_ACK_COMPLETE = 1,
  KL_FILE_ACK_FAILED = 2
};

struct kl_file_manifest_t {
  uint64_t transfer_id; /**< первые 8 байт sha256 шифртекста файла */
  uint32_t total_size;  /**< размер шифртекста (уже зашифрованного файла) */
  uint32_t total_chunks;
  uint16_t chunk_data; /**< байт данных в чанке, <= KL_FILE_CHUNK_DATA */
  uint8_t transport;   /**< kl_file_transport_t */
  uint8_t sha256[32];  /**< sha256 всего шифртекста */
  uint8_t chat_id[16]; /**< чат (bin uuid) — куда класть объект на Hub */
  uint8_t name_len;
  char name[KL_FILE_NAME_MAX + 1]; /**< не NUL-терминирован надёжно при name_len == MAX */
};

/** Wire: [tid u64][size u32][chunks u32][chunk_data u16][transport u8][sha256 32][chat 16][name_len u8][name] */
size_t kl_file_encode_manifest(const kl_file_manifest_t *m, uint8_t *out, size_t cap);
bool kl_file_decode_manifest(const uint8_t *payload, size_t len, kl_file_manifest_t *out);
bool kl_file_manifest_validate(const kl_file_manifest_t *m);
uint32_t kl_file_total_chunks(uint32_t size, uint16_t chunk_data);

/** Wire чанка: [tid u64][seq u32][len u8][data len]. */
size_t kl_file_encode_chunk(uint64_t transfer_id, uint32_t seq, const uint8_t *data, uint8_t len,
                            uint8_t *out, size_t cap);
bool kl_file_decode_chunk(const uint8_t *payload, size_t len, uint64_t *transfer_id, uint32_t *seq,
                          const uint8_t **data, uint8_t *data_len);

struct kl_file_ack_t {
  uint64_t transfer_id;
  uint32_t window_start; /**< первый seq окна (низший недостающий у получателя) */
  uint8_t bitmap[KL_FILE_WINDOW_BYTES]; /**< бит i = чанк window_start+i получен */
  uint32_t received;                    /**< всего получено чанков */
  uint8_t status;                       /**< kl_file_ack_status_t */
};

/** Wire ACK: [tid u64][window_start u32][bitmap 32][received u32][status u8] = 49 байт. */
size_t kl_file_encode_ack(const kl_file_ack_t *a, uint8_t *out, size_t cap);
bool kl_file_decode_ack(const uint8_t *payload, size_t len, kl_file_ack_t *out);

/**
 * Отправитель: скользящее окно [base, base+window). base — низший seq,
 * не подтверждённый как полученный (с учётом битов окна); in-flight seq
 * повторно не выдаются, по таймауту expire() их освобождает для повтора.
 * ACK от получателя (window_start+bitmap) только продвигает окно и
 * помечает биты — недостающие в окне досылаются, остальные не повторяются.
 */
class KlintoFileWindowSender {
 public:
  KlintoFileWindowSender() { reset(0, 1); }
  void reset(uint32_t total_chunks, uint8_t window);
  /** Следующий seq для отправки (ретрансмит внутри окна раньше новых). false — окно полно/всё отправлено. */
  bool take(uint32_t now_ms, uint32_t *seq_out);
  /** Применить ACK-биткарту получателя. Возвращает true, если окно продвинулось. */
  bool apply_ack(uint32_t window_start, const uint8_t *bitmap, size_t bitmap_len);
  /** Освободить in-flight старше timeout_ms. Возвращает, сколько освобождено. */
  uint32_t expire(uint32_t now_ms, uint32_t timeout_ms);
  bool done() const { return total_ > 0 && base_ >= total_; }
  uint32_t base() const { return base_; }
  uint32_t received() const; /**< base + биты окна (оценка по последним ACK) */
  uint32_t total() const { return total_; }
  uint8_t window() const { return window_; }
  uint32_t inflight() const;
  /** Resume: [total u32][base u32][next u32][window u8][acked_mask u32] = 17 байт. In-flight не сохраняется. */
  size_t serialize(uint8_t *out, size_t cap) const;
  bool deserialize(const uint8_t *in, size_t len);

 private:
  uint32_t total_ = 0;
  uint32_t base_ = 0;
  uint32_t next_ = 0;
  uint8_t window_ = 1;
  uint32_t acked_mask_ = 0;    /**< биты [base, base+32) получены (по ACK) */
  uint32_t inflight_mask_ = 0; /**< биты [base, base+32) отправлены, ждут ACK */
  uint32_t sent_at_[KL_FILE_SENDER_WINDOW_MAX] = {};
};

/**
 * Получатель: окно 256 чанков от низшего недостающего (base). Чанки вне окна
 * не принимаются (отправитель с окном <=32 туда не лезет; после ACK окно
 * сдвигается). Дедуп — битовой картой; дубль seq не увеличивает received.
 */
class KlintoFileWindowReceiver {
 public:
  KlintoFileWindowReceiver() { reset(0); }
  void reset(uint32_t total_chunks);
  /** true — чанк принят или уже был (дубль безвреден). false — вне окна/total. */
  bool on_chunk(uint32_t seq);
  bool has(uint32_t seq) const;
  bool complete() const { return total_ > 0 && received_ >= total_; }
  uint32_t received() const { return received_; }
  uint32_t total() const { return total_; }
  uint32_t base() const { return base_; } /**< низший недостающий */
  /** Биткарта ACK: бит i = чанк base+i получен. */
  void ack_bitmap(uint8_t out[KL_FILE_WINDOW_BYTES]) const;
  /** Resume: [window_start u32][received u32][total u32][bitmap 32] = 44 байта. */
  size_t serialize(uint8_t *out, size_t cap) const;
  bool deserialize(const uint8_t *in, size_t len);

 private:
  void shift_left_one_bit();
  uint32_t total_ = 0;
  uint32_t base_ = 0;
  uint32_t received_ = 0;
  uint8_t bits_[KL_FILE_WINDOW_BYTES] = {};
};

/**
 * Транзит ретранслятора: дедуп (transferId,seq) кольцом на 32 ключа +
 * токен-бакет как у OTA-transit (8 токенов, +1 за 100 мс). Файл не буферизуется:
 * пакет форвардится сразу или дропается (получатель запросит по ACK-окну).
 */
class KlintoFileTransit {
 public:
  bool should_forward(uint64_t transfer_id, uint32_t seq, uint32_t now_ms);
  void reset();
  uint32_t forwarded() const { return forwarded_; }

 private:
  struct Slot {
    uint32_t key;
    uint32_t ms;
    bool used;
  };
  Slot slots_[32] = {};
  uint8_t at_ = 0;
  uint8_t tokens_ = 8;
  uint32_t refill_ms_ = 0;
  uint32_t forwarded_ = 0;
};

#endif  // KLINTO_TRANSFER_H
