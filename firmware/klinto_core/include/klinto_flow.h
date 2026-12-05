/**
 * Интенсивность потока: сколько байт в последнее время идёт от одного модуля вверх или одному телефону вниз.
 * Содержимое не различается — сообщения, голос и файлы выглядят одинаково. Плотному потоку маршрутизатор
 * предпочитает быстрый канал (ESP-NOW), если такой путь есть; редкие и мелкие пакеты идут обычным путём.
 */
#ifndef KLINTO_FLOW_H
#define KLINTO_FLOW_H

#include <stdint.h>

/* «Дырявое ведро»: утекает DRAIN байт в секунду; поток плотный, пока в ведре больше HEAVY. */
#define KL_FLOW_SLOTS 16u
#define KL_FLOW_DRAIN_BPS 150u
#define KL_FLOW_HEAVY_BYTES 1200u
#define KL_FLOW_MAX_BYTES 4000u
/** Насколько дороже обычного может быть путь по ESP-NOW, чтобы плотный поток всё равно предпочёл его LoRa. */
#define KL_FLOW_ESPNOW_SLACK 120u

class KlintoFlowMeter {
 public:
  KlintoFlowMeter() : slots_() {}

  /** Учесть пакет потока. true — поток сейчас плотный. */
  bool note(uint32_t key, uint32_t bytes, uint32_t now_ms) {
    Slot *s = find(key, now_ms);
    s->level = level_at(*s, now_ms) + bytes;
    if (s->level > KL_FLOW_MAX_BYTES) s->level = KL_FLOW_MAX_BYTES;
    s->at_ms = now_ms;
    return s->level > KL_FLOW_HEAVY_BYTES;
  }

 private:
  struct Slot {
    uint32_t key;
    uint32_t level;
    uint32_t at_ms;
    bool used;
  };

  static uint32_t level_at(const Slot &s, uint32_t now_ms) {
    const uint64_t gone = (uint64_t)(now_ms - s.at_ms) * KL_FLOW_DRAIN_BPS / 1000u;
    return gone >= s.level ? 0u : s.level - (uint32_t)gone;
  }

  /* Свой слот, иначе самый пустой: давно молчащие потоки забываются сами. */
  Slot *find(uint32_t key, uint32_t now_ms) {
    Slot *spare = &slots_[0];
    uint32_t spare_level = 0xFFFFFFFFu;
    for (uint32_t i = 0; i < KL_FLOW_SLOTS; ++i) {
      Slot &s = slots_[i];
      if (s.used && s.key == key) return &s;
      const uint32_t level = s.used ? level_at(s, now_ms) : 0u;
      if (level < spare_level) {
        spare = &s;
        spare_level = level;
      }
    }
    spare->key = key;
    spare->level = 0;
    spare->at_ms = now_ms;
    spare->used = true;
    return spare;
  }

  Slot slots_[KL_FLOW_SLOTS];
};

#endif /* KLINTO_FLOW_H */
