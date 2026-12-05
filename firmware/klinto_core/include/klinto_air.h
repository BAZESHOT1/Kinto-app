/**
 * Бюджет эфира LoRa. Считается в среднем за час, а не за минуту: модуль может плотно работать много минут подряд
 * (звонки) и потом передавать редко. Голос не тратит последний запас — он остаётся сообщениям.
 */
#ifndef KLINTO_AIR_H
#define KLINTO_AIR_H

#include <stdint.h>

struct kl_air_budget_t {
  uint32_t spent_ms;  /* потрачено сверх того, что уже восстановилось */
  uint32_t at_ms;     /* до какого момента учтено восстановление */
};

/** per_min — средняя норма, мс эфира в минуту. true — кадр можно передавать (расход учитывается kl_air_spend). */
inline bool kl_air_allow(kl_air_budget_t *b, uint32_t air_ms, uint32_t per_min, bool voice, uint32_t now_ms) {
  if (!per_min) return false;
  const uint32_t back = (uint32_t)((uint64_t)(now_ms - b->at_ms) * per_min / 60000u);
  if (back) {
    b->at_ms = back >= b->spent_ms ? now_ms : b->at_ms + (uint32_t)((uint64_t)back * 60000u / per_min);
    b->spent_ms = back >= b->spent_ms ? 0u : b->spent_ms - back;
  }
  /* Голосу — до 12 минут эфира в час (два звонка по 20 минут через шлюз), остальному трафику — ещё минута сверху. */
  const uint32_t limit = per_min * (voice ? 120u : 130u);
  return b->spent_ms + air_ms <= limit;
}

inline void kl_air_spend(kl_air_budget_t *b, uint32_t air_ms) { b->spent_ms += air_ms; }

#endif /* KLINTO_AIR_H */
