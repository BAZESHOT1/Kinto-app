/**
 * Klinto KMesh_v1 — кольцевой буфер дедупликации маршрутизации.
 *
 * 512 записей (около 9 КБ) покрывают несколько минут трафика
 * плотной соты на 1000+ узлов.
 */
#ifndef KLINTO_DEDUP_H
#define KLINTO_DEDUP_H

#include "klinto_util.h"

#if defined(ESP_PLATFORM)
#include <sdkconfig.h> /* цель чипа должна быть известна во всех единицах трансляции */
#endif
#if !defined(KL_DEDUP_SIZE) && defined(CONFIG_IDF_TARGET_ESP32C3)
#define KL_DEDUP_SIZE 192
#endif
#ifndef KL_DEDUP_SIZE
#define KL_DEDUP_SIZE 512
#endif
#define KL_DEDUP_TTL_MS 60000u

struct kl_dedup_entry_t {
  uint32_t src_id;
  uint32_t packet_id;
  uint32_t seen_ms;
  uint8_t hops;
  uint8_t repeats;
  bool used;
};

/** Повтор отправителя отличается от эха по времени и числу прыжков. */
#define KL_DEDUP_RETRY_GAP_MS 1500u
#define KL_DEDUP_MAX_REPEATS 8

enum kl_seen_t : uint8_t {
  KL_SEEN_NEW = 0,
  KL_SEEN_DUPLICATE = 1,
  KL_SEEN_RETRY = 2 /* отправитель не получил подтверждение и прислал пакет ещё раз */
};

class KlintoDedup {
 public:
  KlintoDedup();
  /** Returns true if the pair was already seen; otherwise records it. */
  bool seen_or_add(uint32_t src_id, uint32_t packet_id, uint32_t now_ms);
  kl_seen_t classify(uint32_t src_id, uint32_t packet_id, uint8_t hops, uint32_t now_ms);
  bool seen(uint32_t src_id, uint32_t packet_id, uint32_t now_ms);
  void reset();
  uint16_t used() const;

 private:
  kl_dedup_entry_t entries_[KL_DEDUP_SIZE];
  uint16_t cursor_;
  mutable KlintoLock lock_;
};

#endif  // KLINTO_DEDUP_H
