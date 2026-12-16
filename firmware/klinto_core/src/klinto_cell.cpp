#include "klinto_cell.h"

#include <string.h>

/* Период полного обхода каналов при подключённом телефоне (BLE quiet-режим):
 * редкие короткие сканы не рвут BLE постоянно, но возвращают узел к шлюзу. */
static constexpr uint32_t KL_QUIET_RESCAN_MS = 8000u;

KlintoCellManager::KlintoCellManager()
    : state_(KL_CELL_LOCKED),
      current_channel_(KL_FALLBACK_OFFLINE_CHANNEL),
      scan_index_(0),
      scan_cycle_(0),
      scan_deadline_ms_(0),
      last_scan_ms_(0),
      last_beacon_ms_(0),
      missed_beacons_(0),
      weak_beacons_(0),
      scan_reason_(KL_SCAN_BOOT),
      found_(false),
      best_channel_(KL_FALLBACK_OFFLINE_CHANNEL),
      best_gateway_(0),
      best_rssi_(-127),
      best_hops_(0xFF) {
  memset(&cfg_, 0, sizeof(cfg_));
  memset(&cell_, 0, sizeof(cell_));
  memset(&host_, 0, sizeof(host_));
}

void KlintoCellManager::init(const kl_config_t *cfg, const kl_cell_host_t *host) {
  if (cfg) cfg_ = *cfg;
  if (host) host_ = *host;

  cell_.role = cfg_.role;
  cell_.fallback_channel = KL_FALLBACK_OFFLINE_CHANNEL;
  /* Ответ шлюза после смены канала приходит через 0.4-0.5 с (Wi-Fi делит антенну с BLE). При 320 мс узел
   * уходил раньше и не слышал ничего за весь поиск; 900 мс дают найти шлюз с первого обхода. */
  cell_.scan_dwell_ms = 900;
  cell_.rescan_interval_ms = 0;      /* здоровую соту не трогаем */
  cell_.offline_rescan_ms = 6000;    /* быстрый возврат к поиску шлюза */
  cell_.handover_rssi = -85;
  cell_.beacon_miss_limit = 3;
  cell_.beacon_timeout_ms = 13000;   /* два интервала маяка по 5 с (плюс повторы по ESP-NOW) */
  cell_.max_scan_cycles = 3;

  state_ = cfg_.role == KL_ROLE_GATEWAY ? KL_CELL_LOCKED : KL_CELL_SCANNING;
  current_channel_ = cfg_.wifi_channel >= 1 && cfg_.wifi_channel <= KL_CHANNEL_COUNT
                         ? cfg_.wifi_channel
                         : cell_.fallback_channel;
  scan_index_ = 0;
  scan_cycle_ = 0;
  found_ = false;
  missed_beacons_ = 0;
  weak_beacons_ = 0;
  best_gateway_ = 0;
  best_rssi_ = -127;
  best_hops_ = 0xFF;
}

bool KlintoCellManager::apply(uint8_t channel) {
  const uint8_t band = kl_channel_plan_band_for_freq(cfg_.lora.freq_mhz);
  const kl_channel_plan_entry_t *entry = kl_channel_plan_entry(channel, band);
  if (!entry) return false;
  /* Повторное применение того же канала не должно сбрасывать маршруты и
   * маршрут до шлюза: periodic rescan вызывает apply() тем же каналом,
   * и раньше это обнуляло gw_ до следующего beacon. */
  const bool same = applied_once_ && channel == current_channel_;
  kl_channel_plan_apply(&cfg_, channel);
  current_channel_ = channel;
  if (same) return true;
  applied_once_ = true;
  if (host_.apply_channel) return host_.apply_channel(host_.ctx, channel);
  return true;
}

void KlintoCellManager::reset_candidate() {
  found_ = false;
  best_channel_ = cell_.fallback_channel;
  best_gateway_ = 0;
  best_rssi_ = -127;
  best_hops_ = 0xFF;
}

void KlintoCellManager::lock_gateway(uint8_t channel, uint32_t now_ms) {
  if (channel < 1 || channel > KL_CHANNEL_COUNT) channel = cell_.fallback_channel;
  state_ = KL_CELL_LOCKED;
  apply(channel);
  pref_channel_ = channel;
  /* Шлюз сам себе шлюз: маяки других шлюзов не должны уводить его с канала AP. */
  locked_gateway_ = cfg_.node_id;
  recover_started_ms_ = 0;
  last_beacon_ms_ = now_ms;
  last_scan_ms_ = now_ms;
  missed_beacons_ = 0;
  weak_beacons_ = 0;
}

void KlintoCellManager::start_scan(uint32_t now_ms, uint8_t reason) {
  if (cell_.role == KL_ROLE_GATEWAY) return;
  state_ = KL_CELL_SCANNING;
  scan_index_ = 0;
  scan_cycle_ = 0;
  scan_reason_ = reason;
  scan_deadline_ms_ = now_ms;
  last_scan_ms_ = now_ms;
  reset_candidate();
  lock_now_ = false;
  pending_channel_ = 0;
  /* Любой поиск начинается с долгой проверки прежнего канала: чаще всего кластер всё ещё там.
   * Срок задаём ДО apply(): иначе tick() из другой задачи успевал сразу перескочить на следующий канал. */
  long_first_ = (pref_channel_ >= 1 && pref_channel_ <= KL_CHANNEL_COUNT);
  scan_deadline_ms_ = now_ms + (long_first_ ? 1800u : (uint32_t)cell_.scan_dwell_ms);
  arm_probes(now_ms);
  /* Первый канал применяем сразу; tick() удержит его до срока. */
  apply(channel_at(0));
}

void KlintoCellManager::arm_probes(uint32_t now_ms) {
  probes_left_ = 3;
  probe_next_ms_ = now_ms + 8;
}

void KlintoCellManager::on_radio_beacon(uint8_t iface, uint32_t gateway_id, uint8_t hops, int16_t rssi,
                                        uint32_t now_ms, uint8_t advertised_channel, uint8_t relay_channel) {
  if (iface != KL_IFACE_LORA) {
    espnow_beacon_ms_ = now_ms ? now_ms : 1;
    /* Чужая сота, переданная мостом: слушать надо там, где работает сам мост. */
    if (relay_channel >= 1 && relay_channel <= KL_CHANNEL_COUNT) advertised_channel = relay_channel;
  } else {
    if (espnow_beacon_ms_ && now_ms - espnow_beacon_ms_ < 20000u) return;
    /* Без своей соты по ESP-NOW участок собирается на канале одного шлюза, услышанного по LoRa, и не мечется. */
    if (lora_gateway_ && gateway_id != lora_gateway_ && now_ms - lora_beacon_ms_ < 30000u) return;
    lora_gateway_ = gateway_id;
    lora_beacon_ms_ = now_ms;
  }
  on_beacon(gateway_id, hops, rssi, now_ms, advertised_channel);
}

void KlintoCellManager::on_beacon(uint32_t gateway_id, uint8_t hops, int16_t rssi,
                                  uint32_t now_ms, uint8_t advertised_channel) {
  const bool channel_valid = advertised_channel >= 1 && advertised_channel <= KL_CHANNEL_COUNT;
  if (state_ == KL_CELL_SCANNING || state_ == KL_CELL_OFFLINE) {
    /* Прежний шлюз в слышимом диапазоне выигрывает скан сразу: возврат к нему
     * стабильнее, чем каждый раз заново выбирать по случайному первому маяку. */
    if (locked_gateway_ && gateway_id == locked_gateway_ && rssi >= cell_.handover_rssi) {
      found_ = true;
      best_channel_ = channel_valid ? advertised_channel : current_channel_;
      best_gateway_ = gateway_id;
      best_rssi_ = rssi;
      best_hops_ = hops;
      lock_now_ = true;
      return;
    }
    if (!found_ || rssi > best_rssi_ + 3 || (rssi >= best_rssi_ - 3 && hops < best_hops_)) {
      found_ = true;
      best_channel_ = channel_valid ? advertised_channel : current_channel_;
      best_gateway_ = gateway_id;
      best_rssi_ = rssi;
      best_hops_ = hops;
    }
    /* Маяк услышан — не ждём конца обхода всех каналов; фиксируем в tick(). */
    lock_now_ = true;
    return;
  }

  if (state_ == KL_CELL_LOCKED) {
    /* Маяк чужого шлюза не двигает канал и не продлевает жизнь соты: в кластере
     * бывает два шлюза на разных каналах AP (11 и 12), и раньше каждый маяк
     * переключал радио туда-обратно по несколько раз в секунду. Пакеты при этом
     * терялись, а отправка ждала таймаута. Исключение — своей соты давно не
     * слышно: тогда доверяем другому шлюзу и дальше держимся уже его канала. */
    const bool mine = !locked_gateway_ || gateway_id == locked_gateway_;
    if (!mine) {
      if (last_beacon_ms_ && now_ms - last_beacon_ms_ < cell_.beacon_timeout_ms) return;
      locked_gateway_ = gateway_id;
    }
    last_beacon_ms_ = now_ms;
    relayed_ = hops > 0;
    missed_beacons_ = 0;
    /* Шлюз сменил канал AP — переезжаем сразу, не дожидаясь таймаута. */
    /* on_beacon идёт под блокировкой роутера, apply() возьмёт её снова: отложим в tick(). */
    if (channel_valid && advertised_channel != current_channel_) {
      pending_channel_ = advertised_channel;
    }
    recover_started_ms_ = 0;
    /* Слабый сигнал — не повод менять канал: связь с кластером есть. Канал меняется,
     * только если кластер пропал и на прежнем канале переподключиться не удалось. */
    if (rssi < cell_.handover_rssi) {
      if (weak_beacons_ < 0xFF) weak_beacons_++;
    } else {
      weak_beacons_ = 0;
    }
  }
}

void KlintoCellManager::finish_scan(uint32_t now_ms) {
  if (found_) {
    lock_best(now_ms, scan_reason_);
    return;
  }
  scan_cycle_++;
  if (scan_cycle_ >= cell_.max_scan_cycles) {
    enter_offline(now_ms);
    return;
  }
  scan_index_ = 0;
  apply(channel_at(0));
  scan_deadline_ms_ = now_ms + cell_.scan_dwell_ms;
  arm_probes(now_ms);
}

void KlintoCellManager::lock_best(uint32_t now_ms, uint8_t reason) {
  state_ = KL_CELL_LOCKED;
  apply(best_channel_);
  pref_channel_ = best_channel_;
  locked_gateway_ = best_gateway_;
  recover_started_ms_ = 0;
  last_beacon_ms_ = now_ms;
  last_scan_ms_ = now_ms;
  missed_beacons_ = 0;
  weak_beacons_ = 0;
  if (host_.on_locked) {
    host_.on_locked(host_.ctx, best_channel_, best_gateway_, best_rssi_, best_hops_, reason);
  }
}

void KlintoCellManager::enter_offline(uint32_t now_ms) {
  state_ = KL_CELL_OFFLINE;
  reset_candidate();
  lock_now_ = false;
  apply(pref_channel_ ? pref_channel_ : cell_.fallback_channel);
  last_scan_ms_ = now_ms;
  missed_beacons_ = 0;
  weak_beacons_ = 0;
  if (host_.on_offline) host_.on_offline(host_.ctx, current_channel_);
}

void KlintoCellManager::tick(uint32_t now_ms) {
  if (cell_.role == KL_ROLE_GATEWAY) {
    state_ = KL_CELL_LOCKED;
    return;
  }

  /* Маяк услышан в скане или в офлайне — фиксируемся сразу (apply() только здесь, вне блокировки роутера). */
  if ((state_ == KL_CELL_SCANNING || state_ == KL_CELL_OFFLINE) && found_ && lock_now_) {
    lock_now_ = false;
    lock_best(now_ms, scan_reason_);
    return;
  }

  /* Телефон подключён по BLE: радио не прыгает по каналам постоянно (скачки Wi-Fi
   * отбирали эфир у BLE и рвали соединение через ~5 с, см. BitChatRelay/Esp-Wifi-Ble-Now).
   * НО залипать без шлюза нельзя: BLE-оптимизация не должна отменять восстановление
   * связи. Начатый обход доводим до конца, а в офлайне периодически начинаем новый
   * (короткий, ~2 с; телефон переподключится, зато узел найдёт шлюз). */
  if (quiet_ && state_ != KL_CELL_LOCKED && state_ != KL_CELL_SCANNING) {
    if (pref_channel_ && current_channel_ != pref_channel_) {
      reset_candidate();
      apply(pref_channel_ ? pref_channel_ : current_channel_);
    }
    if (now_ms - quiet_probe_ms_ >= 3000) {
      quiet_probe_ms_ = now_ms;
      if (host_.send_probe) host_.send_probe(host_.ctx);
    }
    if (state_ == KL_CELL_OFFLINE && now_ms - last_scan_ms_ >= KL_QUIET_RESCAN_MS) {
      start_scan(now_ms, KL_SCAN_PERIODIC);
      /* При подключённом телефоне хватает одного прохода по каналам (~2 с). */
      scan_cycle_ = cell_.max_scan_cycles - 1;
    }
    return;
  }

  if (state_ == KL_CELL_SCANNING) {
    if (probes_left_ > 0 && now_ms >= probe_next_ms_) {
      probes_left_--;
      probe_next_ms_ = now_ms + 100;
      if (host_.send_probe) host_.send_probe(host_.ctx);
    }
    if (long_first_ && scan_index_ == 0 && probes_left_ == 0 && now_ms >= probe_next_ms_) {
      probe_next_ms_ = now_ms + 450;
      if (host_.send_probe) host_.send_probe(host_.ctx);
    }
    if (now_ms < scan_deadline_ms_) return;
    long_first_ = false;
    if (scan_index_ + 1 >= KL_CHANNEL_COUNT) {
      finish_scan(now_ms);
      return;
    }
    scan_index_++;
    apply(channel_at(scan_index_));
    scan_deadline_ms_ = now_ms + cell_.scan_dwell_ms;
    arm_probes(now_ms);
    return;
  }

  if (state_ == KL_CELL_LOCKED) {
    if (pending_channel_) {
      const uint8_t ch = pending_channel_;
      pending_channel_ = 0;
      apply(ch);
    }
    /* Через ретранслятор (возможно, с участком LoRa) маяки редки: уход на поиск оглушает узел для соседа. */
    if (now_ms - last_beacon_ms_ > cell_.beacon_timeout_ms * (relayed_ ? 3u : 1u)) {
      if (!recover_started_ms_) {
        recover_started_ms_ = now_ms;
        recover_probe_ms_ = 0;
      }
      if (now_ms - recover_probe_ms_ >= 800) {
        recover_probe_ms_ = now_ms;
        if (host_.send_probe) host_.send_probe(host_.ctx);
      }
      /* ~12 с настойчивых проб на прежнем канале (шлюз отвечает маяком), и только потом поиск вокруг: уход с
       * рабочего канала стоит десятков секунд без связи. */
      if (now_ms - recover_started_ms_ >= 12000u) {
        recover_started_ms_ = 0;
        start_scan(now_ms, KL_SCAN_BEACON_LOST);
      }
      return;
    }
    if (cell_.rescan_interval_ms > 0 && now_ms - last_scan_ms_ > cell_.rescan_interval_ms) {
      start_scan(now_ms, KL_SCAN_PERIODIC);
    }
    return;
  }

  if (state_ == KL_CELL_OFFLINE) {
    /* Офлайн-узел стоит на прежнем канале и продолжает спрашивать шлюз. */
    if (now_ms - quiet_probe_ms_ >= 1500) {
      quiet_probe_ms_ = now_ms;
      if (host_.send_probe) host_.send_probe(host_.ctx);
    }
    if (now_ms - last_scan_ms_ > cell_.offline_rescan_ms) {
      start_scan(now_ms, KL_SCAN_PERIODIC);
    }
  }
}
