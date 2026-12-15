#include "klinto_load.h"
#include "klinto_bridge.h"
#include "klinto_codec.h"
#include "klinto_crypto.h"
#include "klinto_owner.h"
#include "klinto_util.h"

#include <stdarg.h>
#include <stdio.h>
#include <string.h>

#ifndef KL_FIRMWARE_BUILD
#define KL_FIRMWARE_BUILD 0
#endif

KlintoClientBridge::KlintoClientBridge()
    : router_(nullptr),
      link_(nullptr),
      outbox_(nullptr),
      seq_(0),
      last_flush_ms_(0),
      status_head_(0),
      status_tail_(0) {
  memset(&cfg_, 0, sizeof(cfg_));
  memset(&sink_, 0, sizeof(sink_));
  memset(clients_, 0, sizeof(clients_));
  memset(sent_, 0, sizeof(sent_));
  memset(statuses_, 0, sizeof(statuses_));
  access_.is_public = false;
  access_.guests_enabled = true;
  access_.requests_enabled = true;
  access_.max_clients = KL_MAX_CLIENTS;
  access_.relay_enabled = true;
}

void KlintoClientBridge::init(KlintoRouter *router, const kl_config_t *cfg, IClientLink *link,
                          KlintoFlashQueue *outbox, const kl_bridge_sink_t *sink) {
  router_ = router;
  if (cfg) cfg_ = *cfg;
  link_ = link;
  outbox_ = outbox;
  if (sink) sink_ = *sink;
  memset(clients_, 0, sizeof(clients_));
  memset(sent_, 0, sizeof(sent_));
  memset(statuses_, 0, sizeof(statuses_));
  status_head_ = 0;
  status_tail_ = 0;
  seq_ = 0;
}

uint16_t KlintoClientBridge::crc16(const uint8_t *data, size_t len) {
  return kl_crc16(data, len, 0xFFFF);
}

void KlintoClientBridge::log_line(const char *fmt, ...) {
  if (!sink_.log) return;
  char line[160];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(line, sizeof(line), fmt, ap);
  va_end(ap);
  sink_.log(sink_.ctx, line);
}

void KlintoClientBridge::dbg_line(const char *fmt, ...) {
  char line[sizeof(dbg_text_)];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(line, sizeof(line), fmt, ap);
  va_end(ap);
  if (sink_.log) sink_.log(sink_.ctx, line);
#if !defined(KL_BLE_DEBUG_LOG) || !KL_BLE_DEBUG_LOG
  return; /* отладочные строки на телефон не шлём */
#endif
  if (!link_ || !link_->connected() || dbg_pending_) return;
  strncpy(dbg_text_, line, sizeof(dbg_text_) - 1);
  dbg_text_[sizeof(dbg_text_) - 1] = '\0';
  dbg_pending_ = true;
}

bool KlintoClientBridge::send_legacy_frame(uint8_t client, uint8_t type, const char *json, size_t len) {
  uint8_t frame[560];
  if (!link_ || !link_->client_connected(client) || !json || len == 0 || len + 8 > sizeof(frame)) return false;
  KlintoGuard guard(tx_lock_);
  frame[0] = 0xA5;
  frame[1] = 0x5A;
  frame[2] = 1;
  frame[3] = type;
  kl_write_le16(frame + 4, (uint16_t)len);
  memcpy(frame + 6, json, len);
  kl_write_le16(frame + 6 + len, crc16(frame + 2, 4u + len));
  return link_->send_to(client, frame, 6u + len + 2u);
}

/* Ответ на старый HELLO/PING. Из GATT-колбэка его слать нельзя (NimBLE может зависнуть) — уходит из clientTask. */
void KlintoClientBridge::flush_legacy_reply(uint8_t client) {
  const uint8_t type = clients_[client].legacy_type;
  if (!type) return;
  clients_[client].legacy_type = 0;
  const char *role = cfg_.role == KL_ROLE_GATEWAY
                         ? "gateway"
                         : (cfg_.role == KL_ROLE_ROUTER ? "repeater" : "wearable");
  const bool gateway = cfg_.role == KL_ROLE_GATEWAY ||
                       (router_ && router_->gateway_route()->valid) ||
                       (router_ && router_->mobile_gateway_active());
  char json[384];
  const int n = snprintf(
      json, sizeof(json),
      "{\"v\":1,\"kind\":\"info\",\"hardwareId\":\"%s\",\"bleMac\":\"%s\","
      "\"nodeId\":%lu,\"role\":\"%s\",\"firmware\":\"" KL_FIRMWARE_VERSION "\",\"build\":%u,\"battery\":%u,"
      "\"gateway\":%s,\"queue\":%u,\"rssi\":-50,\"attached\":true,\"ownerNetId\":%lu,"
      "\"ownerPrefix\":\"%s\",\"bleMod6\":\"%s\",\"mobile\":%u,\"bcn\":%lu,\"gwAge\":%ld}",
      cfg_.hardware_id, cfg_.ble_mod6, (unsigned long)cfg_.node_id, role,
      (unsigned)KL_FIRMWARE_BUILD, (unsigned)(router_ ? router_->battery_percent() : 0),
      gateway ? "true" : "false", (unsigned)pending_outbox(),
      (unsigned long)cfg_.owner_net_id, cfg_.owner_ble_prefix, cfg_.ble_mod6,
      (unsigned)((router_ && router_->mobile_gateway_active()) ? 1 : 0),
      (unsigned long)(router_ ? router_->beacons_rx() : 0),
      (long)(router_ ? router_->gateway_age_ms(kl_uptime_ms()) : -1));
  if (n > 0 && (size_t)n < sizeof(json)) {
    const bool sent = send_legacy_frame(client, type == 6 ? 7 : 2, json, (size_t)n);
    log_line("[ble] legacy reply type=%u len=%d sent=%u", (unsigned)type, n, sent ? 1u : 0u);
  }
}

void KlintoClientBridge::handle_proxy_down(const uint8_t *payload, size_t len) {
  if (!payload || !len || !router_) return;
  kl_packet_t pkt;
  if (!kl_packet_parse(payload, len, &pkt)) return;
  /* Мобильный шлюз (телефон) присылает ACK от Hub: не пересылаем его в приложение,
   * а подтверждаем пакет в таблице повторов и отдаём статус «сохранено в Hub». */
  if (pkt.type == KL_TYPE_ACK && pkt.dst_id == cfg_.node_id && pkt.payload_len >= 9) {
    const uint32_t acked = kl_read_le32(pkt.payload + 4);
    if (router_->confirm_delivery(acked, pkt.payload[8] == 1)) return;
  }
  router_->forward_downlink(&pkt, kl_uptime_ms());
}

void KlintoClientBridge::handle_inet_status(uint8_t client, const uint8_t *payload, size_t len) {
  if (!payload || len < 4) return;
  const bool has_internet = payload[0] != 0;
  const uint16_t rtt = (uint16_t)(payload[1] | ((uint16_t)payload[2] << 8));
  const bool allow_relay = payload[3] != 0;
  if (has_internet) inet_client_ = (int8_t)client;
  else if (inet_client_ >= 0 && inet_client_ != (int8_t)client) return; /* интернет даёт другой телефон владельца */
  else inet_client_ = -1;
  if (sink_.inet_status) sink_.inet_status(sink_.ctx, has_internet, rtt, allow_relay);
}

void KlintoClientBridge::handle_set_owner(const uint8_t *payload, size_t len) {
  kl_owner_claim_t claim;
  if (!kl_owner_claim_parse(payload, len, &claim)) {
    log_line("[klinto] set_owner: bad payload");
    return;
  }
  if (claim.epoch <= cfg_.owner_epoch) {
    log_line("[klinto] set_owner: stale epoch");
    return;
  }
  if (!sink_.verify_owner_claim ||
      !kl_owner_claim_verify(cfg_.ble_mod6, &claim, sink_.verify_owner_claim, sink_.ctx)) {
    log_line("[klinto] set_owner: signature rejected");
    return;
  }
  cfg_.owner_net_id = claim.net_id;
  cfg_.owner_epoch = claim.epoch;
  memcpy(cfg_.owner_ble_prefix, claim.prefix, sizeof(cfg_.owner_ble_prefix));
  if (sink_.owner_changed) {
    sink_.owner_changed(sink_.ctx, claim.prefix, claim.net_id, claim.epoch);
  }
  log_line("[klinto] owner changed: %s net=%lu", claim.prefix, (unsigned long)claim.net_id);
}

void KlintoClientBridge::handle_local_owner(uint8_t client, const uint8_t *payload, size_t len) {
  /* Первичная локальная привязка по BLE, без интернета и без подписи.
   * Разрешена только для ещё не привязанного модуля (prefix 00000000). */
  if (!payload || len < 16) return;
  if (strncmp(cfg_.owner_ble_prefix, "00000000", 8) != 0) {
    log_line("[klinto] local owner ignored: already bound");
    return;
  }
  char prefix[KL_OWNER_PREFIX_LEN + 1];
  memset(prefix, 0, sizeof(prefix));
  for (int i = 0; i < KL_OWNER_PREFIX_LEN; ++i) prefix[i] = (char)payload[i];
  char normalized[KL_OWNER_PREFIX_LEN + 1];
  if (!kl_owner_prefix_normalize(prefix, normalized)) return;
  const uint32_t net_id = kl_read_le32(payload + 8);
  const uint32_t epoch = kl_read_le32(payload + 12);
  /* По Bluetooth привязать модуль можно только к своему аккаунту — тому, что в проверенном пропуске. */
  const Client &c = clients_[client];
  if (!link_->trusted() && !(c.authed && c.net_id == net_id && strncmp(c.prefix, normalized, 8) == 0)) {
    log_line("[klinto] local owner rejected: pass required");
    return;
  }
  cfg_.owner_net_id = net_id;
  cfg_.owner_epoch = epoch ? epoch : 1;
  memcpy(cfg_.owner_ble_prefix, normalized, sizeof(cfg_.owner_ble_prefix));
  if (sink_.owner_changed) {
    sink_.owner_changed(sink_.ctx, normalized, net_id, epoch ? epoch : 1);
  }
  log_line("[klinto] local owner set: %s net=%lu", normalized, (unsigned long)net_id);
}

bool KlintoClientBridge::proxy_uplink(const kl_packet_t *pkt) {
  if (!pkt) return false;
  uint8_t wire[KL_MAX_PACKET_SIZE];
  const size_t len = kl_packet_serialize(pkt, wire, sizeof(wire));
  if (!len) return false;
  const uint8_t mask = inet_client_ >= 0 ? (uint8_t)(1u << inet_client_) : mask_level(KL_ACCESS_OWNER);
  return send_mask(mask, KL_CF_PROXY_UP, wire, len, KL_CF_FLAG_URGENT);
}

void KlintoClientBridge::handle_rpc_up(uint8_t client, const uint8_t *payload, size_t len) {
  if (!payload || len < KL_CLIENT_UP_HEADER || !router_) return;
  const uint32_t dst = kl_read_le32(payload);
  const uint8_t app_flags = payload[4];
  const uint64_t uuid = kl_read_le64(payload + 5);
  const uint8_t *rpc = payload + KL_CLIENT_UP_HEADER;
  const size_t rpc_len = len - KL_CLIENT_UP_HEADER;
  /* DATA_PAYLOAD переносит до KL_MAX_PAYLOAD байт (клиент режет конверты ровно по 200). Прежний предел KL_MAX_TEXT+8=168
   * отбрасывал все сегменты 169..200 байт — запросы к Hub через шлюз (список чатов, профили) не уходили. */
  if (!rpc_len || rpc_len > KL_MAX_PAYLOAD) {
    dbg_line("[rpc] reject len=%u", (unsigned)rpc_len);
    client_status(client, uuid, KL_STATUS_FAILED);
    return;
  }
  dbg_line("[rpc] rx len=%u op=%u", (unsigned)rpc_len, (unsigned)rpc[0]);

  /* Re-encode text through Unishox2 (compression always precedes crypto). */
  uint8_t plain[KL_MAX_PAYLOAD];
  size_t plain_len = 0;
  uint8_t op = 0, rflags = 0;
  uint16_t chat_ref = KL_CODEC_NO_CHAT;
  if (!kl_codec_peek(rpc, rpc_len, &op, &rflags, &chat_ref)) {
    dbg_line("[rpc] peek fail");
    client_status(client, uuid, KL_STATUS_FAILED);
    return;
  }
  log_line("[TRACE 1/4] BLE->NODE: recv RPC cmd=%u len=%u msg_uuid=%08lx%08lx dst=%lu",
           (unsigned)op, (unsigned)rpc_len, (unsigned long)(uuid >> 32),
           (unsigned long)(uuid & 0xFFFFFFFFu), (unsigned long)dst);

  /* kMesh v2: DATA_PAYLOAD — прошивка слепой курьер. Не расшифровываем, не
   * разбираем opcode внутри конверта, не добавляем NEED_CLOUD_ARCHIVE.
   * Шлюз и ретрансляторы видят только непрозрачные байты. */
  if (op == KL_RPC_DATA_PAYLOAD) {
    kl_packet_t pkt;
    const bool owner = client_level(client) == KL_ACCESS_OWNER; /* гость пишет только в сторону Hub */
    kl_packet_init(&pkt, KL_TYPE_DATA_PAYLOAD, cfg_.node_id, owner ? dst : KL_ANY_GATEWAY_ID, KL_BROADCAST_ID, 0);
    const bool peer = rpc_len > 1 && (rpc[1] & KL_RPC_DP_FLAG_PEER);
    if (peer) pkt.dst_id = KL_BROADCAST_ID;
    pkt.qos = KL_QOS_NORMAL;
    if (rpc_len > 1 && (rpc[1] & KL_RPC_DP_FLAG_VOICE)) {
      pkt.qos = (rpc[1] & KL_RPC_DP_FLAG_LORA) ? KL_QOS_VOICE_LORA
                : (rpc[1] & KL_RPC_DP_FLAG_ESPNOW) ? KL_QOS_VOICE_ESPNOW : KL_QOS_VOICE;
    }
    pkt.msg_uuid = uuid ? uuid : kl_snowflake_next(cfg_.node_id, kl_uptime_ms());
    if (!kl_packet_set_payload(&pkt, rpc, rpc_len)) {
      client_status(client, uuid, KL_STATUS_FAILED);
      return;
    }
    Sent &mark = sent_[sent_next_];
    sent_next_ = (uint8_t)((sent_next_ + 1) % 24);
    mark.uuid = pkt.msg_uuid;
    mark.client = client;
    mark.gen = clients_[client].gen;
    if (!sched_.push(client, owner, &pkt, kl_uptime_ms())) {
      client_status(client, pkt.msg_uuid, KL_STATUS_FAILED);
      return;
    }
    if (peer) {
      /* Телефоны этого же модуля получают копию сразу: по радио она к нам не вернётся. */
      const uint8_t others = (uint8_t)(mask_level(KL_ACCESS_GUEST) & ~(1u << client));
      uint8_t wire[KL_MAX_PACKET_SIZE];
      const size_t wire_len = others ? kl_packet_serialize(&pkt, wire, sizeof(wire)) : 0;
      if (wire_len) send_mask(others, KL_CF_RPC_DOWN, wire, wire_len);
    }
    pump_clients(kl_uptime_ms());
    return;
  }

  /* Легаси-RPC (SEND_TEXT/SEND_ENVELOPE/MSG_*, поиск, лента, история) и пакеты типов 1/7 удалены:
   * прошивка переносит только непрозрачный DATA_PAYLOAD. Остальное делает приложение через Hub. */
  (void)app_flags;
  (void)rflags;
  (void)chat_ref;
  (void)plain;
  (void)plain_len;
  dbg_line("[rpc] unsupported op=%u (only DATA_PAYLOAD)", (unsigned)op);
  client_status(client, uuid, KL_STATUS_FAILED);
}

/* Файловый native-путь: [kind u8][dst_id u32][кодек]. Манифест/чанк без dst
 * идут на любой шлюз (TO_INTERNET); ACK получателя — конкретному узлу.
 * Пакет уходит в общую очередь клиентов (sched): файл потоком не буферизуется,
 * каждый кадр — отдельный пакет роутера, ретрансмиты — по ACK-окну на Hub/телефоне. */
void KlintoClientBridge::handle_file_up(uint8_t client, const uint8_t *payload, size_t len) {
  if (!payload || len < 6 || !router_) return;
  const uint8_t kind = payload[0];
  uint8_t type = 0;
  if (kind == 1) type = KL_TYPE_FILE_MANIFEST;
  else if (kind == 2) type = KL_TYPE_FILE_CHUNK;
  else if (kind == 3) type = KL_TYPE_FILE_ACK;
  else return;
  const uint32_t dst = kl_read_le32(payload + 1);
  const uint8_t *codec = payload + 5;
  const size_t codec_len = len - 5;
  if (!codec_len || codec_len > KL_MAX_PAYLOAD) return;
  kl_packet_t pkt;
  const uint32_t target = dst ? dst : KL_ANY_GATEWAY_ID;
  kl_packet_init(&pkt, type, cfg_.node_id, target, KL_BROADCAST_ID,
                 target == KL_ANY_GATEWAY_ID ? KL_FLAG_TO_INTERNET : 0);
  pkt.msg_uuid = kl_snowflake_next(cfg_.node_id, kl_uptime_ms());
  if (!kl_packet_set_payload(&pkt, codec, codec_len)) return;
  Sent &mark = sent_[sent_next_];
  sent_next_ = (uint8_t)((sent_next_ + 1) % 24);
  mark.uuid = pkt.msg_uuid;
  mark.client = client;
  mark.gen = clients_[client].gen;
  if (!sched_.push(client, client_level(client) == KL_ACCESS_OWNER, &pkt, kl_uptime_ms())) {
    client_status(client, pkt.msg_uuid, KL_STATUS_FAILED);
    return;
  }
  pump_clients(kl_uptime_ms());
}

void KlintoClientBridge::deliver_mesh(const kl_packet_t *pkt) {
  if (!pkt) return;
  if (pkt->frag_total > 1 && pkt->frag_index < pkt->frag_total) {
    /* LoRA-фрагментация: собираем, когда все фрагменты пришли — deliver_mesh_reassembled(). */
    Reasm *r = reasm_add(pkt);
    if (!r) return;
    /* Проверим: все фрагменты на месте? */
    bool done = false;
    size_t total_len = 0;
    for (uint8_t i = 0; i < r->total; ++i) {
      if (r->lens[i] == 0 && r->got != r->total) break;
    }
    done = r->got == r->total;
    if (!done) return;
    /* Собираем пакет. */
    kl_packet_t assembled;
    memset(&assembled, 0, sizeof(assembled));
    assembled.magic = pkt->magic;
    assembled.version = pkt->version;
    assembled.packet_id = pkt->packet_id;
    assembled.msg_uuid = pkt->msg_uuid;
    assembled.src_id = pkt->src_id;
    assembled.dst_id = pkt->dst_id;
    assembled.next_hop_id = pkt->next_hop_id;
    assembled.last_hop_id = pkt->last_hop_id;
    assembled.type = pkt->type;
    assembled.flags = (uint8_t)(pkt->flags & ~KL_FLAG_FRAGMENTED);
    assembled.ttl = pkt->ttl;
    assembled.hop_count = pkt->hop_count;
    for (uint8_t i = 0; i < r->total; ++i) total_len += r->lens[i];
    if (total_len > KL_MAX_PAYLOAD) { reasm_free(r); return; }
    assembled.payload_len = (uint8_t)total_len;
    memcpy(assembled.payload, r->chunk, total_len);
    reasm_free(r);
    deliver_mesh_reassembled(&assembled);
    return;
  }
  deliver_mesh_reassembled(pkt);
}

void KlintoClientBridge::reasm_free(Reasm *r) {  if (!r) return;
  r->used = false;
  r->got = 0;
  r->total = 0;
}

KlintoClientBridge::Reasm *KlintoClientBridge::reasm_add(const kl_packet_t *pkt) {
  KlintoGuard guard(status_lock_);
  if (!pkt || !pkt->frag_total || pkt->frag_index >= pkt->frag_total || pkt->frag_total > 8) return nullptr;
  Reasm *r = nullptr;
  for (auto &s : reasm_) {
    if (s.used && s.msg_uuid == pkt->msg_uuid && s.src_id == pkt->src_id &&
        s.packet_id == pkt->packet_id) {
      r = &s;
      break;
    }
  }
  if (!r) {
    for (auto &s : reasm_) {
      if (!s.used) { r = &s; break; }
    }
    if (!r) return nullptr; /* нет места */
    memset(r, 0, sizeof(*r));
    r->used = true;
    r->msg_uuid = pkt->msg_uuid;
    r->src_id = pkt->src_id;
    r->packet_id = pkt->packet_id;
    r->total = pkt->frag_total;
  }
  const uint8_t idx = pkt->frag_index;
  const uint8_t stride = (uint8_t)(KL_LORA_FRAG_MAX > 0 ? KL_LORA_FRAG_MAX : 200);
  const size_t off = idx * (size_t)stride;
  const size_t cap = sizeof(r->chunk) - off;
  if (pkt->payload_len > cap) return nullptr;
  memcpy(r->chunk + off, pkt->payload, pkt->payload_len);
  r->lens[idx] = pkt->payload_len;
  r->got++;
  return r;
}

void KlintoClientBridge::deliver_mesh_reassembled(const kl_packet_t *pkt) {
  if (!pkt) return;
  if (sink_.api_packet && sink_.api_packet(sink_.ctx, pkt)) return;
  /* Файловый native-путь: манифест/чанк/ACK уходит владельцу кадром FILE_DOWN
   * как есть (чанки уже шифртекст приложения; ACK секретов не несёт). Если
   * владельца нет — дропаем: хранилища файла на модуле нет, отправитель
   * повторит по ACK-окну, когда телефон подключится. */
  if (pkt->type == KL_TYPE_FILE_MANIFEST || pkt->type == KL_TYPE_FILE_CHUNK ||
      pkt->type == KL_TYPE_FILE_ACK) {
    uint8_t frame[1 + KL_MAX_PAYLOAD];
    frame[0] = pkt->type == KL_TYPE_FILE_MANIFEST ? 1 : (pkt->type == KL_TYPE_FILE_CHUNK ? 2 : 3);
    if (pkt->payload_len) memcpy(frame + 1, pkt->payload, pkt->payload_len);
    send_mask(mask_level(KL_ACCESS_OWNER), KL_CF_FILE_DOWN, frame, (size_t)pkt->payload_len + 1);
    return;
  }
  kl_packet_t out = *pkt;

  /* Decrypt and decompress into a transparent RPC for the app. */
  if ((pkt->flags & KL_FLAG_TEMP_MESH_KEY) && cfg_.has_temp_key &&
      kl_crypto_is_envelope(pkt->payload, pkt->payload_len)) {
    kl_crypto_aad_t aad;
    memset(&aad, 0, sizeof(aad));
    aad.packet_id = pkt->packet_id;
    aad.msg_uuid = pkt->msg_uuid;
    aad.src_id = pkt->src_id;
    aad.dst_id = pkt->dst_id;
    aad.type = pkt->type;
    aad.flags = pkt->flags;
    aad.payload_len = pkt->payload_len;
    uint8_t plain[KL_MAX_PAYLOAD];
    size_t plain_len = 0;
    if (!kl_crypto_open(cfg_.temp_mesh_key, pkt->payload, pkt->payload_len, &aad, plain,
                        sizeof(plain), &plain_len)) {
      log_line("drop: mesh decrypt failed (uuid=%08lx)", (unsigned long)pkt->msg_uuid);
      return;
    }
    uint8_t op = 0, rflags = 0;
    uint16_t chat = KL_CODEC_NO_CHAT;
    if (!kl_codec_peek(plain, plain_len, &op, &rflags, &chat)) return;
    if (op == KL_RPC_NODE_CONFIG) {
      if (sink_.remote_config && plain_len > KL_RPC_HEADER_SIZE) {
        sink_.remote_config(sink_.ctx, plain + KL_RPC_HEADER_SIZE, plain_len - KL_RPC_HEADER_SIZE);
      }
      return;
    }
    memcpy(out.payload, plain, plain_len);
    out.payload_len = (uint8_t)plain_len;
    out.flags = (uint8_t)(out.flags & ~(KL_FLAG_TEMP_MESH_KEY | KL_FLAG_COMPRESSED_UNISHOX));
  }

  uint8_t wire[KL_MAX_PACKET_SIZE];
  const size_t wire_len = kl_packet_serialize(&out, wire, sizeof(wire));
  if (!wire_len) return;

  /* Широковещательные данные телефонов получают все, кому модуль разрешил доступ. */
  const uint8_t mask = out.dst_id == KL_BROADCAST_ID && out.type == KL_TYPE_DATA_PAYLOAD ? mask_level(KL_ACCESS_GUEST)
                                                                                       : mask_for(out.msg_uuid);
  if (mask && send_mask(mask, KL_CF_RPC_DOWN, wire, wire_len)) {
    down_++;
    log_line("[TRACE 4/4] HUB->GW->NODE->BLE: delivered msg_uuid=%08lx%08lx src=%lu",
             (unsigned long)(out.msg_uuid >> 32), (unsigned long)(out.msg_uuid & 0xFFFFFFFFu),
             (unsigned long)out.src_id);
    return;
  }
  /* Адресата сейчас нет. Во флеш кладём, только если к модулю никто не подключён (пакет ждёт владельца):
   * ответы гостям не храним, приложение запросит их снова. */
  if (outbox_ && !clients_count()) outbox_->push(&out);
}

void KlintoClientBridge::status(uint64_t msg_uuid, uint32_t packet_id, uint8_t status_code) {
  log_line("[status] msg=%08lx%08lx pkt=%lu st=%u", (unsigned long)(msg_uuid >> 32),
           (unsigned long)(msg_uuid & 0xFFFFFFFFu), (unsigned long)packet_id, (unsigned)status_code);
  if (router_) {
    const uint8_t iface = router_->lastTxIface();
    const auto *st = router_->stats();
    /* Нагрузка кластера: трафик и возраст шлюза — передаём на телефон. */
    log_line("[kmesh] load iface=%s rx=%lu tx=%lu ack_rx=%lu retries=%lu gw_age=%lu",
             (iface == KL_IFACE_LORA) ? "L-kMesh" : "E-kMesh",
             (unsigned long)st->rx_packets, (unsigned long)st->tx_packets,
             (unsigned long)st->acks_received, (unsigned long)st->retries,
             (unsigned long)st->gw_age_ms);
  }
  StatusEvt evt;
  memset(&evt, 0, sizeof(evt));
  evt.msg_uuid = msg_uuid;
  evt.packet_id = packet_id;
  evt.status = status_code;
  evt.kind = 0;
  if (link_ && link_->connected()) {
    uint8_t payload[13];
    kl_write_le64(payload, msg_uuid);
    kl_write_le32(payload + 8, packet_id);
    payload[12] = status_code;
    const int8_t who = sender_of(msg_uuid);
    const uint8_t mask = who >= 0 ? (uint8_t)(1u << who) : mask_level(KL_ACCESS_OWNER);
    if (send_mask(mask, KL_CF_STATUS, payload, sizeof(payload), KL_CF_FLAG_URGENT)) return;
  }
  queue_status(evt);
}

void KlintoClientBridge::synced(uint64_t msg_uuid, uint32_t server_seq) {
  StatusEvt evt;
  memset(&evt, 0, sizeof(evt));
  evt.msg_uuid = msg_uuid;
  evt.server_seq = server_seq;
  evt.status = KL_STATUS_SYNCED_PERMANENT;
  evt.kind = 1;
  if (link_ && link_->connected()) {
    uint8_t payload[13];
    kl_write_le64(payload, msg_uuid);
    kl_write_le32(payload + 8, server_seq);
    payload[12] = KL_STATUS_SYNCED_PERMANENT;
    const int8_t who = sender_of(msg_uuid);
    const uint8_t mask = who >= 0 ? (uint8_t)(1u << who) : mask_level(KL_ACCESS_OWNER);
    if (send_mask(mask, KL_CF_SYNC_ACK, payload, sizeof(payload), KL_CF_FLAG_URGENT)) return;
  }
  queue_status(evt);
}

void KlintoClientBridge::queue_status(const StatusEvt &evt) {
  KlintoGuard guard(status_lock_);
  const uint8_t next = (uint8_t)((status_head_ + 1) % 16);
  if (next == status_tail_) {
    /* Drop the oldest status; the app will resync from the server anyway. */
    status_tail_ = (uint8_t)((status_tail_ + 1) % 16);
  }
  statuses_[status_head_] = evt;
  status_head_ = next;
}

void KlintoClientBridge::flush_statuses() {
  if (!link_ || !link_->connected()) return;
  const uint8_t owners = mask_level(KL_ACCESS_OWNER);
  if (!owners) return;
  KlintoGuard guard(status_lock_);
  while (status_tail_ != status_head_) {
    const StatusEvt &evt = statuses_[status_tail_];
    bool ok;
    if (evt.kind == 1) {
      uint8_t payload[13];
      kl_write_le64(payload, evt.msg_uuid);
      kl_write_le32(payload + 8, evt.server_seq);
      payload[12] = evt.status;
      ok = send_mask(owners, KL_CF_SYNC_ACK, payload, sizeof(payload), KL_CF_FLAG_URGENT);
    } else {
      uint8_t payload[13];
      kl_write_le64(payload, evt.msg_uuid);
      kl_write_le32(payload + 8, evt.packet_id);
      payload[12] = evt.status;
      ok = send_mask(owners, KL_CF_STATUS, payload, sizeof(payload), KL_CF_FLAG_URGENT);
    }
    if (!ok) return;
    status_tail_ = (uint8_t)((status_tail_ + 1) % 16);
  }
}

bool KlintoClientBridge::send_info(uint8_t client) {
  const uint8_t level = client_level(client);
  char info[1800];
  const bool gateway = cfg_.role == KL_ROLE_GATEWAY ||
                       (router_ && router_->gateway_route()->valid) ||
                       (router_ && router_->mobile_gateway_active());
  const int n = snprintf(
      info, sizeof(info),
      "{\"v\":3,\"kind\":\"info\",\"nodeId\":%lu,\"role\":%u,\"mtu\":%u,\"queue\":%u,"
      "\"gateway\":%s,\"ownerNetId\":%lu,\"ownerPrefix\":\"%s\",\"bleMod6\":\"%s\","
      "\"hardwareId\":\"%s\",\"firmware\":\"" KL_FIRMWARE_VERSION "\",\"build\":%u,\"battery\":%u,\"attached\":true,"
      "\"bcn\":%lu,\"gwAge\":%ld,\"ch\":%u,\"mobile\":%u,\"gi\":%u,\"ld\":[%u,%u],\"lo\":[%u,%d],\"lp\":%u,\"kl\":[%u,%u]}",
      (unsigned long)cfg_.node_id, (unsigned)cfg_.role,
      (unsigned)(link_ ? link_->client_mtu(client) : 0), (unsigned)(outbox_ ? outbox_->count() : 0),
      gateway ? "true" : "false",
      (unsigned long)cfg_.owner_net_id, cfg_.owner_ble_prefix, cfg_.ble_mod6,
      cfg_.hardware_id, (unsigned)KL_FIRMWARE_BUILD,
      (unsigned)(router_ ? router_->battery_percent() : 0),
      (unsigned long)(router_ ? router_->beacons_rx() : 0),
      (long)(router_ ? router_->gateway_age_ms(kl_uptime_ms()) : -1),
      (unsigned)(router_ ? router_->channel() : 0),
      (unsigned)((router_ && router_->mobile_gateway_active()) ? 1 : 0),
      /* gi: транспорт первого хопа до шлюза (0 ESP-NOW, 1 LoRa, 255 — шлюза не видно).
       * ld: нагрузка эфира за 10 с, % — [LoRa, ESP-NOW]. */
      (unsigned)((router_ && router_->gateway_route()->valid) ? router_->gateway_route()->iface : (gateway ? 254 : 255)),
      (unsigned)kl_load_percent(kl_load_meter(), KL_IFACE_LORA, kl_uptime_ms()),
      (unsigned)kl_load_percent(kl_load_meter(), KL_IFACE_ESPNOW, kl_uptime_ms()),
      (unsigned)(router_ ? router_->lora_state() : 0), (int)(router_ ? router_->lora_err() : 0),
      /* lp: на всём пути до шлюза есть прыжок LoRa. */
      (unsigned)((router_ && router_->gateway_route()->valid && router_->gateway_route()->via_lora) ? 1 : 0),
      /* kl: нагрузка всего кластера % — [LoRa, ESP-NOW], 255 — неизвестно. */
      (unsigned)(router_ ? router_->cluster_load(KL_IFACE_LORA, kl_uptime_ms()) : 255),
      (unsigned)(router_ ? router_->cluster_load(KL_IFACE_ESPNOW, kl_uptime_ms()) : 255));
  if (n <= 0 || (size_t)n >= sizeof(info)) return false;
  /* Карта кластера: имя модуля и соседи, которых он слышит напрямую за последние 60 с.
   * nb: [[nodeId, rssi, flags]], flags: 1 — шлюз, 2 — по LoRa. */
  size_t used = (size_t)n - 1; /* затираем закрывающую '}' */
  /* Доступ: ap — публичный, acc — права этого клиента, cn/cx — занято/всего мест, ge/rq — гости и запросы, rl — ретрансляция. */
  int w = snprintf(info + used, sizeof(info) - used,
                   ",\"ca\":%u,\"cu\":%u,\"ap\":%u,\"acc\":%u,\"cn\":%u,\"cx\":%u,\"ge\":%u,\"rq\":%u,\"rl\":%u,\"cq\":%u,\"ft\":1",
                   (unsigned)KL_CHIP_ARCH, (unsigned)KL_CUSTOM_BUILD, access_.is_public ? 1u : 0u, (unsigned)level, (unsigned)clients_count(), (unsigned)access_.max_clients,
                   access_.guests_enabled ? 1u : 0u, access_.requests_enabled ? 1u : 0u, access_.relay_enabled ? 1u : 0u,
                   (unsigned)sched_.depth());
  if (w <= 0) return false;
  used += (size_t)w;
  if (level != KL_ACCESS_OWNER) {
    /* Гостю — только то, что нужно для связи: распиновка, соседи и список клиентов его не касаются. */
    info[used++] = '}';
    return send_frame(client, KL_CF_INFO, (const uint8_t *)info, used);
  }
  /* Статистика с запуска: [секунд работы, принято, отправлено, ретранслировано, повторов, потеряно, от владельца, от гостей, клиентам]. */
  if (router_) {
    const kl_router_stats_t *st = router_->stats();
    used += (size_t)snprintf(info + used, sizeof(info) - used, ",\"st\":[%lu,%lu,%lu,%lu,%lu,%lu,%lu,%lu,%lu]",
                             (unsigned long)(kl_uptime_ms() / 1000u), (unsigned long)st->rx_packets, (unsigned long)st->tx_packets,
                             (unsigned long)st->relayed, (unsigned long)st->retries, (unsigned long)st->failures,
                             (unsigned long)up_owner_, (unsigned long)up_guest_, (unsigned long)down_);
  }
  /* Подключённые сейчас: [net_id, права, осталось секунд разрешения]. */
  used += (size_t)snprintf(info + used, sizeof(info) - used, ",\"cl\":[");
  for (uint8_t i = 0, n = 0; i < KL_CLIENT_SLOTS; ++i) {
    const Client &k = clients_[i];
    if (!k.active || link_->trusted() || !link_->client_connected(i)) continue;
    const uint32_t spent = kl_uptime_ms() - k.grant_at_ms;
    const uint32_t left = k.has_grant && k.grant_left_ms > spent ? (k.grant_left_ms - spent) / 1000u : 0;
    used += (size_t)snprintf(info + used, sizeof(info) - used, "%s[%lu,%u,%lu]", n++ ? "," : "",
                             (unsigned long)(k.authed ? k.net_id : 0), (unsigned)client_level(i), (unsigned long)left);
  }
  info[used++] = ']';
  char esc[40];
  size_t e = 0;
  for (const char *p = cfg_.display_name; *p && e + 2 < sizeof(esc); ++p) {
    if (*p == '"' || *p == '\\') esc[e++] = '\\';
    esc[e++] = *p;
  }
  esc[e] = '\0';
  w = snprintf(info + used, sizeof(info) - used,
                   ",\"name\":\"%s\",\"hw\":{\"b\":%d,\"r\":%u,\"c\":%u,\"l\":[%d,%d,%d,%d,%d,%d,%d],"
                   "\"e\":%d,\"w\":%d,\"lb\":%u,\"i\":%u,\"he\":%lu},\"nb\":[",
                   esc, (int)cfg_.batt_pin, (unsigned)cfg_.batt_ratio_x100, (unsigned)cfg_.lora.chip,
                   (int)cfg_.lora.sck, (int)cfg_.lora.miso, (int)cfg_.lora.mosi, (int)cfg_.lora.cs,
                   (int)cfg_.lora.rst, (int)cfg_.lora.dio0, (int)cfg_.lora.busy, (int)cfg_.espnow_dbm,
                   (int)cfg_.lora.power_dbm, (unsigned)(KL_HAS_LORA ? 1 : 0),
                   (unsigned)((cfg_.espnow_enabled ? 1 : 0) | (cfg_.lora_present ? 2 : 0)),
                   (unsigned long)cfg_.hw_epoch);
  if (w <= 0) return false;
  used += (size_t)w;
  if (router_) {
    const kl_neighbor_t *nb = router_->neighbors();
    const uint32_t now = kl_uptime_ms();
    int count = 0;
    for (uint16_t i = 0; i < KL_NEIGHBOR_TABLE && count < 12; ++i) {
      if (!nb[i].used || now - nb[i].last_seen_ms > 60000u) continue;
      const bool via_lora = nb[i].lora_ms && now - nb[i].lora_ms <= 60000u;
      const bool via_espnow = nb[i].espnow_ms && now - nb[i].espnow_ms <= 60000u;
      const unsigned flags = (nb[i].is_gateway ? 1u : 0u) | (via_lora ? 2u : 0u) | (via_espnow ? 4u : 0u);
      /* [id, rssi (ESP-NOW, иначе LoRa), flags, rssi LoRa, rssi ESP-NOW] */
      w = snprintf(info + used, sizeof(info) - used, "%s[%lu,%d,%u,%d,%d]", count ? "," : "",
                   (unsigned long)nb[i].node_id, (int)(via_espnow ? nb[i].espnow_rssi : (via_lora ? nb[i].lora_rssi : nb[i].rssi)),
                   flags, via_lora ? (int)nb[i].lora_rssi : 0, via_espnow ? (int)nb[i].espnow_rssi : 0);
      if (w <= 0 || (size_t)w >= sizeof(info) - used - 4) break;
      used += (size_t)w;
      count++;
    }
  }
  w = snprintf(info + used, sizeof(info) - used, "]}");
  if (w <= 0) return false;
  used += (size_t)w;
  return send_frame(client, KL_CF_INFO, (const uint8_t *)info, used);
}

void KlintoClientBridge::flush_outbox() {
  if (!outbox_ || !link_ || !link_->connected()) return;
  const uint8_t owners = mask_level(KL_ACCESS_OWNER);
  if (!owners) return;
  kl_packet_t pkt;
  int budget = 4;
  while (budget-- > 0 && !outbox_->empty()) {
    if (!outbox_->peek(&pkt)) {
      outbox_->pop(nullptr);
      continue;
    }
    uint8_t wire[KL_MAX_PACKET_SIZE];
    const size_t wire_len = kl_packet_serialize(&pkt, wire, sizeof(wire));
    if (!wire_len || !send_mask(owners, KL_CF_RPC_DOWN, wire, wire_len)) return;
    outbox_->pop(nullptr);
  }
}
