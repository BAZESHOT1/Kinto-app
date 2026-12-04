#include "klinto_channel_plan.h"

#include <stddef.h>

/*
 * LoRa: одна частота и один sync word на всю сеть, поэтому по LoRa друг друга слышат и разные соты (каналы Wi-Fi).
 * Соты различаются каналом ESP-NOW, а адресация и подписи — внутри протокола.
 * Профиль для РФ: 868,95 МГц, SF7 / BW 250 кГц / CR 4/5; вся полоса сигнала (868,825–869,075) лежит в 868,7–869,2 МГц.
 */
#define KL_PLAN(ch) {ch, KL_LORA_NETWORK_FREQ_HZ, KL_LORA_NETWORK_BW_KHZ, KL_LORA_NETWORK_SYNC, KL_LORA_NETWORK_SF}
static const kl_channel_plan_entry_t kPlan[KL_CHANNEL_COUNT] = {
    KL_PLAN(1),
    KL_PLAN(2),
    KL_PLAN(3),
    KL_PLAN(4),
    KL_PLAN(5),
    KL_PLAN(6),
    KL_PLAN(7),
    KL_PLAN(8),
    KL_PLAN(9),
    KL_PLAN(10),
    KL_PLAN(11),
    KL_PLAN(12),
    KL_PLAN(13),
};

const kl_channel_plan_entry_t *kl_channel_plan_entry(uint8_t wifi_channel, uint8_t band) {
  if (wifi_channel < 1 || wifi_channel > KL_CHANNEL_COUNT) return NULL;
  (void)band;
  const kl_channel_plan_entry_t *plan = kPlan;
  return &plan[wifi_channel - 1];
}

uint8_t kl_channel_plan_band_for_freq(float freq_mhz) {
  (void)freq_mhz;
  return KL_BAND_868; /* 433 МГц не используется */
}

bool kl_channel_plan_apply(kl_config_t *cfg, uint8_t wifi_channel) {
  if (!cfg || wifi_channel < 1 || wifi_channel > KL_CHANNEL_COUNT) return false;
  const uint8_t band = kl_channel_plan_band_for_freq(cfg->lora.freq_mhz);
  const kl_channel_plan_entry_t *entry = kl_channel_plan_entry(wifi_channel, band);
  if (!entry) return false;
  cfg->wifi_channel = wifi_channel;
  cfg->lora.freq_mhz = (float)entry->lora_freq_hz / 1000000.0f;
  cfg->lora.sync_word = entry->lora_sync_word;
  cfg->lora.bw_khz = (float)entry->lora_bw_khz;
  cfg->lora.sf = entry->lora_sf;
  cfg->lora_present = cfg->lora_present;
  return true;
}
