/**
 * Klinto KMesh_v1 — стоимость радиолинка и пути.
 *
 * Чем меньше стоимость, тем лучше. Один прыжок по ESP-NOW стоит в разы дешевле прыжка по LoRa, поэтому рабочий
 * путь по ESP-NOW (до семи прыжков) выигрывает у одного прыжка LoRa. Слабый сигнал, потери, нестабильность,
 * загрузка эфира и особенности соседа (носимый, садится батарея) добавляют штраф: ненадёжный ESP-NOW уступает LoRa.
 *
 * Накопленная стоимость пути передаётся в байте qos управляющих пакетов (маяк, RREQ, RREP): он, как и hop_count,
 * не входит в подпись. Старые прошивки пересылают байт без изменений — тогда действует нижняя граница по hop_count.
 */
#ifndef KLINTO_METRIC_H
#define KLINTO_METRIC_H

#include <stdint.h>

#include "klinto_net.h"

#define KL_COST_ESPNOW_HOP 8
#define KL_COST_LORA_HOP 60
#define KL_COST_MAX 255
/** Новый путь должен быть лучше действующего хотя бы на столько: без этого маршрут «дребезжит». */
#define KL_COST_HYSTERESIS 6
/** Штраф за перегруженного соседа-ретранслятора: перевешивает разницу в уровне сигнала, но не отрезает путь (если иного нет — идём через него). */
#define KL_COST_OVERLOAD 48
#define KL_LINK_FAIL_MAX 128
#define KL_LINK_FAIL_STEP 64
#define KL_HOP_LIMIT_MAX 15
/** Эфир LoRa общий и медленный: дальше этого числа прыжков кадр по нему не передаётся (по ESP-NOW — до KL_HOP_LIMIT_MAX). */
#define KL_HOP_LIMIT_LORA 8

struct kl_link_quality_t {
  uint8_t iface;
  int16_t rssi;
  uint8_t fail;     /* 0..KL_LINK_FAIL_MAX: недавние потери */
  uint8_t jitter;   /* среднее отклонение RSSI, дБ: движение или неустойчивый канал */
  uint8_t load_pct; /* занятость своего эфира на этом транспорте */
  bool portable;    /* сосед носимый */
  bool low_power;   /* у соседа садится батарея */
  uint8_t nbr_load_pct; /* занятость эфира у самого соседа (по его маяку/присутствию), 0 — неизвестно */
  bool nbr_overloaded;  /* сосед перегружен (с гистерезисом, см. kl_load_overloaded) */
};

inline uint8_t kl_cost_clamp(uint32_t v) { return (uint8_t)(v > KL_COST_MAX ? KL_COST_MAX : v); }

inline uint8_t kl_link_cost(const kl_link_quality_t &q) {
  uint32_t cost;
  if (q.iface == KL_IFACE_LORA) {
    cost = KL_COST_LORA_HOP;
    if (q.rssi < -105) cost += (uint32_t)(-105 - q.rssi) * 2 > 40 ? 40 : (uint32_t)(-105 - q.rssi) * 2;
  } else {
    cost = KL_COST_ESPNOW_HOP;
    if (q.rssi < -70) cost += (uint32_t)(-70 - q.rssi) > 22 ? 22 : (uint32_t)(-70 - q.rssi);
    if (q.rssi < -92) cost += 24; /* у предела чувствительности */
  }
  cost += q.fail;
  if (q.jitter > 8) cost += q.jitter - 8 > 20 ? 20 : q.jitter - 8;
  if (q.load_pct > 40) cost += (uint32_t)(q.load_pct - 40) / (q.iface == KL_IFACE_LORA ? 2 : 3);
  if (q.nbr_load_pct > 40) cost += (uint32_t)(q.nbr_load_pct - 40) / 2;
  if (q.nbr_overloaded) cost += KL_COST_OVERLOAD;
  if (q.portable) cost += 4;
  if (q.low_power) cost += 12;
  return kl_cost_clamp(cost);
}

/** Стоимость остатка пути, объявленная соседом; не меньше минимально возможной для числа прыжков. */
inline uint8_t kl_cost_advertised(uint8_t advertised, uint8_t hops) {
  const uint32_t floor = (uint32_t)hops * KL_COST_ESPNOW_HOP;
  return kl_cost_clamp(advertised > floor ? advertised : floor);
}

#endif  // KLINTO_METRIC_H
