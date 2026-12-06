/**
 * KlintoRouter: выбор путей. Стоимость линков, основной и резервный маршрут, кандидаты в родители к шлюзам,
 * переключение при потерях и ограничители служебного трафика.
 */
#include <string.h>

#include "klinto_load.h"
#include "klinto_router.h"
#include "klinto_util.h"

kl_neighbor_t *KlintoRouter::find_neighbor(uint32_t node_id) {
  for (uint16_t i = 0; i < KL_NEIGHBOR_TABLE; ++i) {
    if (neighbors_[i].used && neighbors_[i].node_id == node_id) return &neighbors_[i];
  }
  return nullptr;
}

const kl_neighbor_t *KlintoRouter::find_neighbor(uint32_t node_id) const {
  return const_cast<KlintoRouter *>(this)->find_neighbor(node_id);
}

kl_route_entry_t *KlintoRouter::mutable_route(uint32_t dst_id) {
  return const_cast<kl_route_entry_t *>(find_route(dst_id));
}

uint8_t KlintoRouter::link_cost(uint32_t node_id, uint8_t iface, int16_t rssi, uint32_t now_ms) const {
  kl_link_quality_t q = {};
  q.iface = iface;
  q.rssi = rssi;
  q.load_pct = kl_load_percent(kl_load_meter(), iface, now_ms);
  const kl_neighbor_t *n = find_neighbor(node_id);
  if (n) {
    q.fail = iface == KL_IFACE_LORA ? n->lora_fail : n->espnow_fail;
    q.jitter = iface == KL_IFACE_LORA ? n->lora_jitter : n->espnow_jitter;
    q.portable = n->portable;
    q.low_power = n->low_power;
    /* Нагрузка самого соседа: данные старше минуты не берём, иначе давно прошедший пик держал бы путь закрытым. */
    if (n->load_ms && now_ms - n->load_ms < 60000u) {
      q.nbr_load_pct = n->load_pct;
      q.nbr_overloaded = n->overloaded;
    }
  }
  return kl_link_cost(q);
}

void KlintoRouter::note_link(uint32_t node_id, uint8_t iface, bool ok) {
  kl_neighbor_t *n = find_neighbor(node_id);
  if (!n) return;
  uint8_t &fail = iface == KL_IFACE_LORA ? n->lora_fail : n->espnow_fail;
  if (ok) {
    fail = (uint8_t)(fail / 2);
  } else {
    const uint16_t next = (uint16_t)(fail + KL_LINK_FAIL_STEP);
    fail = (uint8_t)(next > KL_LINK_FAIL_MAX ? KL_LINK_FAIL_MAX : next);
  }
}

/* ------------------------------------------------------------- маршруты --- */

bool KlintoRouter::upsert_route(uint32_t dst_id, uint32_t next_hop_id, uint8_t iface, uint8_t hops, int16_t rssi,
                                uint32_t now_ms, bool is_gateway, uint8_t advertised) {
  if (dst_id == cfg_.node_id || dst_id == KL_INVALID_ID || next_hop_id == cfg_.node_id) return false;
  const uint8_t first = link_cost(next_hop_id, iface, rssi, now_ms);
  const uint8_t rest = hops > 1 ? kl_cost_advertised(advertised, (uint8_t)(hops - 1)) : 0;
  const uint8_t cost = kl_cost_clamp((uint32_t)first + rest);

  kl_route_entry_t *slot = mutable_route(dst_id);
  const bool fresh = !slot;
  if (!slot) {
    kl_route_entry_t *oldest = &routes_[0];
    for (uint16_t i = 0; i < KL_ROUTE_TABLE_SIZE && !slot; ++i) {
      if (!routes_[i].valid) slot = &routes_[i];
      if (routes_[i].last_seen_ms < oldest->last_seen_ms) oldest = &routes_[i];
    }
    if (!slot) slot = oldest;
  }

  const auto set_primary = [&]() {
    slot->next_hop_id = next_hop_id;
    slot->iface = iface;
    slot->hops = hops;
    slot->rssi = rssi;
    slot->cost = cost;
    slot->last_seen_ms = now_ms;
    slot->expires_ms = now_ms + cfg_.route_expiry_ms;
  };

  if (fresh) {
    memset(slot, 0, sizeof(*slot));
    slot->dst_id = dst_id;
    slot->valid = true;
    slot->is_gateway = is_gateway;
    set_primary();
    return true;
  }
  slot->is_gateway = slot->is_gateway || is_gateway;
  if (slot->next_hop_id == next_hop_id && slot->iface == iface) {
    /* Тот же путь: длинная копия того же пакета (эхо) не должна портить оценку. */
    if (hops <= slot->hops || now_ms - slot->last_seen_ms > cfg_.route_expiry_ms / 3) {
      set_primary();
    } else {
      slot->last_seen_ms = now_ms;
      slot->expires_ms = now_ms + cfg_.route_expiry_ms;
    }
    return true;
  }
  const bool stale = now_ms - slot->last_seen_ms > cfg_.route_expiry_ms / 2;
  if (cost + KL_COST_HYSTERESIS < slot->cost || (stale && cost <= slot->cost + 32)) {
    slot->alt_valid = true;
    slot->alt_next_hop_id = slot->next_hop_id;
    slot->alt_iface = slot->iface;
    slot->alt_hops = slot->hops;
    slot->alt_cost = slot->cost;
    slot->alt_seen_ms = slot->last_seen_ms;
    set_primary();
    return true;
  }
  const bool same_alt = slot->alt_valid && slot->alt_next_hop_id == next_hop_id && slot->alt_iface == iface;
  const bool alt_stale = !slot->alt_valid || now_ms - slot->alt_seen_ms > cfg_.route_expiry_ms;
  if ((same_alt || alt_stale || cost < slot->alt_cost) && hops <= slot->hops + 3) {
    slot->alt_valid = true;
    slot->alt_next_hop_id = next_hop_id;
    slot->alt_iface = iface;
    slot->alt_hops = hops;
    slot->alt_cost = cost;
    slot->alt_seen_ms = now_ms;
  }
  return true;
}

bool KlintoRouter::route_failover(uint32_t dst_id, uint32_t now_ms) {
  kl_route_entry_t *r = mutable_route(dst_id);
  if (!r) return false;
  note_link(r->next_hop_id, r->iface, false);
  if (!r->alt_valid || now_ms - r->alt_seen_ms > cfg_.route_expiry_ms * 2) return false;
  const uint32_t hop = r->next_hop_id;
  const uint8_t iface = r->iface, hops = r->hops, cost = r->cost;
  const uint32_t seen = r->last_seen_ms;
  r->next_hop_id = r->alt_next_hop_id;
  r->iface = r->alt_iface;
  r->hops = r->alt_hops;
  r->cost = r->alt_cost;
  r->last_seen_ms = now_ms;
  r->expires_ms = now_ms + cfg_.route_expiry_ms;
  r->alt_next_hop_id = hop;
  r->alt_iface = iface;
  r->alt_hops = hops;
  r->alt_cost = kl_cost_clamp((uint32_t)cost + KL_LINK_FAIL_STEP);
  r->alt_seen_ms = seen;
  stats_.failovers++;
  return true;
}

/* ----------------------------------------------------------------- шлюзы --- */

/* Маяк, прошедший по LoRa хотя бы на одном прыжке, приходит редко (не чаще раза в 9 с) и теряется чаще:
 * по обычному сроку такой путь «пропадал» после первой же потери. */
static bool slow_path(uint8_t iface, uint8_t advertised) {
  return iface == KL_IFACE_LORA || advertised >= KL_COST_LORA_HOP;
}

uint8_t KlintoRouter::candidate_cost(const kl_gw_candidate_t &c, uint32_t now_ms) const {
  uint32_t cost = (uint32_t)link_cost(c.next_hop_id, c.iface, c.rssi, now_ms) + c.advertised;
  if (c.mobile) cost += 16;
  /* Пропущенные маяки: путь ещё не истёк, но уступает тем, кого слышно. */
  const uint32_t quiet = now_ms - c.last_seen_ms;
  const uint32_t interval = cfg_.gw_beacon_interval_ms;
  if (!c.mobile && quiet > (slow_path(c.iface, c.advertised) ? interval * 7 / 2 : interval * 11 / 5)) cost += 64;
  return kl_cost_clamp(cost);
}

void KlintoRouter::learn_gateway(uint32_t gateway_id, uint32_t relay_id, uint8_t iface, uint8_t hops,
                                 uint8_t advertised, int16_t rssi, bool mobile, uint32_t now_ms, bool via_lora) {
  kl_gw_candidate_t *slot = nullptr;
  for (uint8_t i = 0; i < KL_GW_CANDIDATES; ++i) {
    kl_gw_candidate_t &c = gwc_[i];
    if (c.used && c.gateway_id == gateway_id && c.next_hop_id == relay_id && c.iface == iface) slot = &c;
  }
  /* Сосед дальше от шлюза, чем мы, возвращает нам наш же маяк: брать его в родители значит замкнуть петлю. */
  /* Потомок объявляет путь не дешевле нашего плюс прыжок. Сравниваются стоимости, а не прыжки: три прыжка
   * ESP-NOW законно лучше одного прыжка LoRa. */
  if (gw_.valid && gw_.gateway_id == gateway_id && advertised >= (uint32_t)gw_.cost + KL_COST_ESPNOW_HOP) {
    if (slot) slot->used = false;
    return;
  }
  if (!slot) {
    kl_gw_candidate_t *worst = &gwc_[0];
    for (uint8_t i = 0; i < KL_GW_CANDIDATES && !slot; ++i) {
      if (!gwc_[i].used || now_ms > gwc_[i].expires_ms) slot = &gwc_[i];
      if (candidate_cost(gwc_[i], now_ms) > candidate_cost(*worst, now_ms)) worst = &gwc_[i];
    }
    if (!slot) {
      if (candidate_cost(*worst, now_ms) <= (uint32_t)advertised + KL_COST_ESPNOW_HOP) return;
      slot = worst;
    }
    memset(slot, 0, sizeof(*slot));
  }
  if (!slot->used || now_ms - slot->last_seen_ms >= 1000u) {
    if (slot->heard < 255) slot->heard++;
  }
  slot->used = true;
  slot->gateway_id = gateway_id;
  slot->next_hop_id = relay_id;
  slot->iface = iface;
  slot->hops = hops;
  slot->advertised = advertised;
  slot->mobile = mobile;
  slot->via_lora = via_lora || iface == KL_IFACE_LORA;
  slot->rssi = slot->heard > 1 ? (int16_t)((slot->rssi * 3 + rssi) / 4) : rssi;
  slot->last_seen_ms = now_ms;
  slot->expires_ms = now_ms + (mobile ? (uint32_t)cfg_.mobile_gw_ttl_ms
                                      : cfg_.gw_beacon_interval_ms * (slow_path(iface, advertised) ? 8u : 3u));
  select_gateway(now_ms);
}

void KlintoRouter::select_gateway(uint32_t now_ms) {
  kl_gw_candidate_t *best = nullptr, *current = nullptr;
  for (uint8_t i = 0; i < KL_GW_CANDIDATES; ++i) {
    kl_gw_candidate_t &c = gwc_[i];
    if (!c.used) continue;
    if (now_ms > c.expires_ms) {
      c.used = false;
      continue;
    }
    if (gw_.valid && c.gateway_id == gw_.gateway_id && c.next_hop_id == gw_.next_hop_id && c.iface == gw_.iface) {
      current = &c;
    }
    if (!best || candidate_cost(c, now_ms) < candidate_cost(*best, now_ms) ||
        (candidate_cost(c, now_ms) == candidate_cost(*best, now_ms) && c.hops < best->hops)) {
      best = &c;
    }
  }
  if (!best) {
    /* Маршрут, заданный без кандидатов (тесты, мобильный шлюз), живёт до своего срока. */
    if (gw_.valid && gw_.expires_ms && now_ms > gw_.expires_ms) gw_.valid = false;
    return;
  }
  kl_gw_candidate_t *chosen = best;
  if (current && best != current) {
    const uint32_t now_cost = candidate_cost(*current, now_ms);
    const uint32_t new_cost = candidate_cost(*best, now_ms);
    const bool much_better = now_cost >= new_cost + 64;
    if (new_cost + KL_COST_HYSTERESIS >= now_cost || (best->heard < 2 && !much_better)) chosen = current;
  }
  const bool had = gw_.valid;
  const bool changed = !had || gw_.gateway_id != chosen->gateway_id || gw_.next_hop_id != chosen->next_hop_id ||
                       gw_.iface != chosen->iface;
  gw_.valid = true;
  gw_.mobile = chosen->mobile;
  gw_.gateway_id = chosen->gateway_id;
  gw_.next_hop_id = chosen->next_hop_id;
  gw_.iface = chosen->iface;
  gw_.via_lora = chosen->via_lora;
  gw_.hops = chosen->hops;
  gw_.rssi = chosen->rssi;
  gw_.last_seen_ms = chosen->last_seen_ms;
  gw_.expires_ms = chosen->expires_ms;
  gw_.cost = candidate_cost(*chosen, now_ms);
  if (!changed) return;
  if (had) stats_.failovers++;
  upsert_route(gw_.gateway_id, gw_.next_hop_id, gw_.iface, (uint8_t)(gw_.hops + 1), gw_.rssi, now_ms, true,
               chosen->advertised);
  flush_pending(KL_ANY_GATEWAY_ID, now_ms);
}

const kl_gw_candidate_t *KlintoRouter::gateway_avoiding(uint32_t node_id, uint32_t now_ms) const {
  const kl_gw_candidate_t *best = nullptr;
  for (uint8_t i = 0; i < KL_GW_CANDIDATES; ++i) {
    const kl_gw_candidate_t &c = gwc_[i];
    if (!c.used || now_ms > c.expires_ms || c.next_hop_id == node_id) continue;
    if (!best || candidate_cost(c, now_ms) < candidate_cost(*best, now_ms)) best = &c;
  }
  return best;
}

uint8_t KlintoRouter::gateway_backups(uint32_t now_ms) const {
  uint8_t n = 0;
  for (uint8_t i = 0; i < KL_GW_CANDIDATES; ++i) {
    const kl_gw_candidate_t &c = gwc_[i];
    if (!c.used || now_ms > c.expires_ms) continue;
    if (gw_.valid && c.gateway_id == gw_.gateway_id && c.next_hop_id == gw_.next_hop_id && c.iface == gw_.iface)
      continue;
    n++;
  }
  return n;
}

/* --------------------------------------------------------------- передача --- */

bool KlintoRouter::dispatch(const kl_packet_t *pkt, uint32_t came_from, uint32_t now_ms, uint32_t *used_hop,
                            uint8_t *used_iface) {
  const auto attempt = [&](uint32_t hop, uint8_t iface) {
    if (!transmit(pkt, iface, hop, now_ms)) return false;
    if (used_hop) *used_hop = hop;
    if (used_iface) *used_iface = iface;
    return true;
  };
  /* Поток: вверх — по модулю-источнику, вниз — по получателю и метке телефона в uuid. */
  const bool up = pkt->dst_id == KL_ANY_GATEWAY_ID || (pkt->flags & KL_FLAG_TO_INTERNET);
  const uint32_t flow = up ? pkt->src_id : pkt->dst_id ^ ((uint32_t)(pkt->msg_uuid >> 52) * 2654435761u);
  const bool heavy = pkt->type == KL_TYPE_DATA_PAYLOAD &&
                     flow_.note(flow, KL_PACKET_HEADER_SIZE + pkt->payload_len, now_ms);
  const kl_route_entry_t *r = pkt->dst_id == KL_ANY_GATEWAY_ID ? nullptr : find_route(pkt->dst_id);
  if (r) {
    /* Плотному потоку — быстрый канал, если он есть; не получилось — обычный путь. */
    if (heavy && r->iface == KL_IFACE_LORA && r->alt_valid && r->alt_iface == KL_IFACE_ESPNOW &&
        r->alt_next_hop_id != came_from && r->alt_cost <= r->cost + KL_FLOW_ESPNOW_SLACK &&
        attempt(r->alt_next_hop_id, r->alt_iface))
      return true;
    const bool back = came_from != KL_INVALID_ID && came_from != pkt->dst_id && r->next_hop_id == came_from;
    if (!back && attempt(r->next_hop_id, r->iface)) return true;
    return r->alt_valid && r->alt_next_hop_id != came_from && attempt(r->alt_next_hop_id, r->alt_iface);
  }
  if (pkt->dst_id != KL_ANY_GATEWAY_ID && !(pkt->flags & KL_FLAG_TO_INTERNET)) return false;
  if (!gw_.valid) return false;
  if (heavy && gw_.iface == KL_IFACE_LORA) {
    for (uint8_t i = 0; i < KL_GW_CANDIDATES; ++i) {
      const kl_gw_candidate_t &c = gwc_[i];
      if (c.used && now_ms <= c.expires_ms && c.iface == KL_IFACE_ESPNOW && c.next_hop_id != came_from &&
          candidate_cost(c, now_ms) <= (uint32_t)gw_.cost + KL_FLOW_ESPNOW_SLACK && attempt(c.next_hop_id, c.iface))
        return true;
    }
  }
  const bool back = came_from != KL_INVALID_ID && gw_.next_hop_id == came_from;
  if (!back && attempt(gw_.next_hop_id, gw_.iface)) return true;
  const kl_gw_candidate_t *other = gateway_avoiding(back ? came_from : gw_.next_hop_id, now_ms);
  return other && other->next_hop_id != came_from && attempt(other->next_hop_id, other->iface);
}

/* ------------------------------------------------------------ ограничители --- */

bool KlintoRouter::take_token(uint8_t *tokens, uint32_t *refill_ms, uint8_t capacity, uint16_t period_ms,
                              uint32_t now_ms) {
  const uint32_t add = (now_ms - *refill_ms) / period_ms;
  if (add) {
    const uint32_t total = (uint32_t)*tokens + add;
    *tokens = (uint8_t)(total > capacity ? capacity : total);
    *refill_ms = total >= capacity ? now_ms : *refill_ms + add * period_ms;
  }
  if (!*tokens) {
    stats_.rate_limited++;
    return false;
  }
  (*tokens)--;
  return true;
}

uint8_t KlintoRouter::hop_limit(uint8_t known_hops) const {
  const uint8_t top = cfg_.ttl > KL_HOP_LIMIT_MAX ? KL_HOP_LIMIT_MAX : cfg_.ttl;
  if (known_hops == 0xFF) return top;
  /* Известный путь плюс запас на обходной: лишние прыжки не нужны, а обрывать резервный маршрут нельзя. */
  const uint32_t want = (uint32_t)known_hops + 6;
  return (uint8_t)(want < 8 ? (top < 8 ? top : 8) : want > top ? top : want);
}

bool KlintoRouter::pin_gateway_key(uint32_t gateway_id, const uint8_t key[8], uint32_t now_ms) {
  KeyPin *slot = &pins_[0];
  for (KeyPin &p : pins_) {
    if (p.gateway_id == gateway_id) {
      if (now_ms - p.seen_ms < 600000u && memcmp(p.key, key, 8) != 0) return false;
      slot = &p;
      break;
    }
    if (p.seen_ms < slot->seen_ms) slot = &p;
  }
  slot->gateway_id = gateway_id;
  slot->seen_ms = now_ms;
  memcpy(slot->key, key, 8);
  return true;
}
