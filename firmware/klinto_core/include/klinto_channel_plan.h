/**
 * Klinto KMesh_v1 — единый частотный план ESP-NOW ↔ LoRa.
 *
 * Радиосоты различаются Wi-Fi каналом ESP-NOW (1..13). LoRa у всех сот общая: она связывает их между собой.
 */
#ifndef KLINTO_CHANNEL_PLAN_H
#define KLINTO_CHANNEL_PLAN_H

#include "klinto_config.h"

#define KL_CHANNEL_COUNT 13
#define KL_FALLBACK_OFFLINE_CHANNEL 1

enum kl_plan_band_t : uint8_t {
  KL_BAND_433 = 0, /* зарезервировано, не используется: сеть работает только на 868.95 МГц */
  KL_BAND_868 = 1
};

struct kl_channel_plan_entry_t {
  uint8_t wifi_channel;    /* 1..13 */
  uint32_t lora_freq_hz;   /* общая частота сети */
  uint16_t lora_bw_khz;    /* 250 */
  uint8_t lora_sync_word;  /* общий для сети */
  uint8_t lora_sf;         /* 7 */
};

/** Вернуть запись плана для Wi-Fi канала и диапазона. */
const kl_channel_plan_entry_t *kl_channel_plan_entry(uint8_t wifi_channel, uint8_t band);

/** Определить диапазон по текущей частоте конфигурации. */
uint8_t kl_channel_plan_band_for_freq(float freq_mhz);

/**
 * Применить план к конфигурации: wifi_channel, lora.freq_mhz, sync_word.
 * Возвращает false для канала вне 1..13.
 */
bool kl_channel_plan_apply(kl_config_t *cfg, uint8_t wifi_channel);

#endif  // KLINTO_CHANNEL_PLAN_H
