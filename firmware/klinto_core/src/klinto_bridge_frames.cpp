/**
 * KlintoClientBridge: приём, сборка и отправка кадров клиентов (у каждого клиента свой буфер).
 */
#include "klinto_bridge.h"
#include "klinto_codec.h"
#include "klinto_util.h"

#include <stdlib.h>
#include <string.h>

bool KlintoClientBridge::send_mask(uint8_t mask, uint8_t type, const uint8_t *payload, size_t len, uint8_t flags) {
  bool any = false;
  for (uint8_t i = 0; i < KL_CLIENT_SLOTS; ++i) {
    if ((mask & (1u << i)) && send_frame(i, type, payload, len, flags)) any = true;
  }
  return any;
}

void KlintoClientBridge::client_status(uint8_t client, uint64_t msg_uuid, uint8_t status_code) {
  uint8_t payload[13];
  kl_write_le64(payload, msg_uuid);
  kl_write_le32(payload + 8, 0);
  payload[12] = status_code;
  send_frame(client, KL_CF_STATUS, payload, sizeof(payload), KL_CF_FLAG_URGENT);
}

bool KlintoClientBridge::send_frame(uint8_t client, uint8_t type, const uint8_t *payload, size_t len, uint8_t flags) {
  if (!link_ || !link_->client_connected(client)) return false;
  KlintoGuard guard(tx_lock_);
  uint8_t frame[560];
  const uint16_t mtu = link_->client_mtu(client);
  size_t room = mtu > 3 ? (size_t)mtu - 3 : 0; /* ATT payload */
  if (room > sizeof(frame)) room = sizeof(frame);
  const size_t overhead = KL_CLIENT_HEADER_SIZE + 2;
  if (room < overhead + 9) return false;
  const size_t chunk_room = room - overhead;
  const bool split = len > chunk_room;
  const size_t frag_header = split ? 6 : 0;
  if (split && chunk_room < frag_header + 3) return false;
  const size_t chunk = chunk_room - frag_header;
  const uint16_t msg_id = seq_;
  size_t offset = 0;
  do {
    const size_t take = (len - offset) > chunk ? chunk : (len - offset);
    uint8_t *body = frame + KL_CLIENT_HEADER_SIZE;
    frame[0] = KL_CLIENT_MAGIC0;
    frame[1] = KL_CLIENT_MAGIC1;
    frame[2] = KL_CLIENT_VERSION;
    frame[3] = type;
    frame[4] = (uint8_t)(flags | (split ? KL_CF_FLAG_FRAGMENT : 0));
    kl_write_le16(frame + 5, seq_++);
    kl_write_le16(frame + 7, (uint16_t)(frag_header + take));
    if (split) {
      kl_write_le16(body, msg_id);
      kl_write_le16(body + 2, (uint16_t)offset);
      kl_write_le16(body + 4, (uint16_t)len);
    }
    if (take) memcpy(body + frag_header, payload + offset, take);
    const size_t body_len = frag_header + take;
    kl_write_le16(body + body_len, crc16(frame + 2, KL_CLIENT_HEADER_SIZE - 2 + body_len));
    if (!link_->send_to(client, frame, overhead + body_len)) return false;
    offset += take;
  } while (offset < len);
  return true;
}

void KlintoClientBridge::on_link_data(const uint8_t *data, size_t len, uint8_t client) {
  if (!data || !len) return;
  Client *c = touch(client);
  if (!c) return;
  if (!c->rx) {
    c->rx = (uint8_t *)malloc(kRxCap);
    if (!c->rx) return;
    c->rx_len = 0;
  }
  while (len) {
    if (c->rx_len == kRxCap) c->rx_len = 0; /* мусор без единого кадра */
    size_t take = kRxCap - c->rx_len;
    if (take > len) take = len;
    memcpy(c->rx + c->rx_len, data, take);
    c->rx_len = (uint16_t)(c->rx_len + take);
    data += take;
    len -= take;
    const size_t consumed = parse_frames(client, *c);
    if (consumed) {
      memmove(c->rx, c->rx + consumed, c->rx_len - consumed);
      c->rx_len = (uint16_t)(c->rx_len - consumed);
    }
  }
}

size_t KlintoClientBridge::parse_frames(uint8_t client, Client &c) {
  size_t consumed = 0;
  while (c.rx_len - consumed >= 8) {
    const uint8_t *p = c.rx + consumed;
    const size_t have = c.rx_len - consumed;
    const bool v3 = p[0] == KL_CLIENT_MAGIC0 && p[1] == KL_CLIENT_MAGIC1 && p[2] == KL_CLIENT_VERSION;
    const bool legacy = p[0] == 0xA5 && p[1] == 0x5A; /* старый кадр приложения: нужны только HELLO и PING */
    if (!v3 && !legacy) {
      consumed++;
      continue;
    }
    const size_t head = v3 ? KL_CLIENT_HEADER_SIZE : 6;
    if (have < head + 2) break;
    const size_t plen = (size_t)p[head - 2] | ((size_t)p[head - 1] << 8);
    const size_t total = head + plen + 2;
    if (total > kRxCap) {
      consumed++;
      continue;
    }
    if (have < total) break;
    const uint16_t expected = (uint16_t)(p[head + plen] | ((uint16_t)p[head + plen + 1] << 8));
    if (crc16(p + 2, head - 2 + plen) != expected) {
      consumed++;
      continue;
    }
    consumed += total;
    if (legacy) {
      if (p[3] == 1 || p[3] == 6) c.legacy_type = p[3];
    } else if (p[4] & KL_CF_FLAG_FRAGMENT) {
      add_fragment(client, c, p[3], p[4], p + head, plen);
    } else {
      handle_frame(client, p[3], p[4], p + head, plen);
    }
  }
  return consumed;
}

void KlintoClientBridge::add_fragment(uint8_t client, Client &c, uint8_t type, uint8_t flags, const uint8_t *payload,
                                      size_t len) {
  if (len < 6) return;
  const uint16_t offset = (uint16_t)(payload[2] | ((uint16_t)payload[3] << 8));
  const uint16_t total = (uint16_t)(payload[4] | ((uint16_t)payload[5] << 8));
  const size_t take = len - 6;
  if (!total || total > kFragCap || (size_t)offset + take > total) return;
  if (offset == 0 || !c.frag || c.frag_type != type || c.frag_total != total) {
    free(c.frag);
    c.frag = (uint8_t *)calloc(1, total);
    c.frag_type = type;
    c.frag_total = total;
    c.frag_covered = 0;
    c.frag_ms = kl_uptime_ms();
  }
  if (!c.frag) return;
  memcpy(c.frag + offset, payload + 6, take);
  c.frag_covered = (uint16_t)(c.frag_covered + take);
  if (c.frag_covered < total) return;
  uint8_t *whole = c.frag;
  c.frag = nullptr;
  handle_frame(client, type, flags & (uint8_t)~KL_CF_FLAG_FRAGMENT, whole, total);
  free(whole);
}

/** Ожидающий разрешения шлёт по капле: до 12 пакетов сразу, дальше один в две секунды. */
bool KlintoClientBridge::take_wait_token(uint8_t client) {
  if (!waiting(client)) return false;
  Client &c = clients_[client];
  const uint32_t now = kl_uptime_ms();
  if (!c.wait_ms) c.wait_tokens = 12;
  const int32_t passed = (int32_t)(now - c.wait_ms);
  const uint32_t add = c.wait_ms && passed > 0 ? (uint32_t)passed / 2000u : 0;
  if (add || !c.wait_ms) c.wait_ms = now ? now : 1;
  c.wait_tokens = (uint8_t)(c.wait_tokens + add > 12 ? 12 : c.wait_tokens + add);
  if (!c.wait_tokens) return false;
  c.wait_tokens--;
  return true;
}

void KlintoClientBridge::handle_frame(uint8_t client, uint8_t type, uint8_t flags, const uint8_t *payload, size_t len) {
  (void)flags;
  const uint8_t level = client_level(client);
  const bool owner = level == KL_ACCESS_OWNER;
  Client &c = clients_[client];
  switch (type) {
    case KL_CF_HELLO:
      /* INFO отправляем из clientTask: из GATT-колбэка NimBLE может зависнуть. */
      c.info_left = 1;
      c.info_next_ms = 0;
      break;
    case KL_CF_PING: {
      uint8_t pong[4];
      kl_write_le32(pong, kl_uptime_ms());
      send_frame(client, KL_CF_PONG, pong, 4);
      break;
    }
    case KL_CF_AUTH_BEGIN:
      handle_auth_begin(client, payload, len);
      break;
    case KL_CF_AUTH:
      handle_auth(client, payload, len);
      break;
    case KL_CF_RPC_UP:
      if (level >= KL_ACCESS_GUEST || take_wait_token(client)) {
        c.active_ms = kl_uptime_ms();
        handle_rpc_up(client, payload, len);
      } else {
        if (len >= KL_CLIENT_UP_HEADER) client_status(client, kl_read_le64(payload + 5), KL_STATUS_FAILED);
        send_auth_result(client);
      }
      break;
    case KL_CF_CONFIG:
      handle_config(client, payload, len);
      break;
    case KL_CF_OTA:
      if (owner && sink_.ota) sink_.ota(sink_.ctx, payload, len);
      break;
    case KL_CF_FILE_UP:
      if (owner) handle_file_up(client, payload, len);
      break;
    case KL_CF_SET_OWNER: /* действует только с подписью Hub */
      handle_set_owner(payload, len);
      break;
    case KL_CF_SET_OWNER_LOCAL:
      handle_local_owner(client, payload, len);
      break;
    /* Мобильный шлюз пропускает чужие пакеты через телефон: доверяем это только владельцу. */
    case KL_CF_PROXY_DOWN:
      if (owner) handle_proxy_down(payload, len);
      break;
    case KL_CF_INET_STATUS:
      if (owner) handle_inet_status(client, payload, len);
      break;
    default:
      break;
  }
}

void KlintoClientBridge::handle_config(uint8_t client, const uint8_t *payload, size_t len) {
  if (!payload || !len) return;
  char json[704];
  const size_t copy = len < sizeof(json) - 1 ? len : sizeof(json) - 1;
  memcpy(json, payload, copy);
  json[copy] = '\0';
  /* Команду с подписью Hub может донести любой клиент, остальные настройки — только владелец. */
  if (sink_.config) sink_.config(sink_.ctx, json, copy, client_level(client) == KL_ACCESS_OWNER);
}

void KlintoClientBridge::loop(uint32_t now_ms) {
  if (!link_) return;
  link_->poll(now_ms);
  if (now_ms - last_tick_ms_ >= 1000) {
    last_tick_ms_ = now_ms;
    tick_clients(now_ms);
  }
  pump_clients(now_ms);
  for (uint8_t i = 0; i < link_->slots() && i < KL_CLIENT_SLOTS; ++i) {
    if (!link_->client_connected(i)) continue;
    Client *c = touch(i);
    if (!c) continue;
    if (info_due_[i]) {
      info_due_[i] = false;
      c->info_left = 1;
      c->info_next_ms = 0;
      c->legacy_type = 1;
    }
    flush_legacy_reply(i);
    const bool due = c->info_left && (!c->info_next_ms || (int32_t)(now_ms - c->info_next_ms) >= 0);
    if (due || now_ms - c->info_ms > 15000) {
      if (c->info_left) c->info_left = (uint8_t)(c->info_left - 1);
      c->info_next_ms = now_ms + 350;
      c->info_ms = now_ms;
      send_info(i);
    }
    if (c->frag && now_ms - c->frag_ms > 15000) {
      free(c->frag);
      c->frag = nullptr;
    }
  }
  if (!link_->connected() || now_ms - last_flush_ms_ <= 250) return;
  last_flush_ms_ = now_ms;
  flush_statuses();
  flush_outbox();
  if (dbg_pending_) {
    const uint8_t owners = mask_level(KL_ACCESS_OWNER);
    if (send_mask(owners, KL_CF_LOG, (const uint8_t *)dbg_text_, strlen(dbg_text_))) dbg_pending_ = false;
  }
}
