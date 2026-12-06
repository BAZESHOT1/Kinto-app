#include <stdlib.h>
#include "klinto_gateway.h"
#include "klinto_codec.h"
#include "klinto_util.h"

#include <stdio.h>
#include <string.h>

KlintoGateway::KlintoGateway()
    : transport_(nullptr),
      queue_(nullptr),
      backoff_ms_(1000),
      next_attempt_ms_(0),
      last_ok_ms_(0) {
  memset(&cfg_, 0, sizeof(cfg_));
  memset(&sink_, 0, sizeof(sink_));
  memset(&stats_, 0, sizeof(stats_));
  memset(topic_up_, 0, sizeof(topic_up_));
  memset(topic_down_, 0, sizeof(topic_down_));
  memset(topic_presence_, 0, sizeof(topic_presence_));
}

void KlintoGateway::init(const kl_config_t *cfg, IGatewayTransport *transport, KlintoFlashQueue *queue,
                     const kl_gateway_sink_t *sink) {
  if (cfg) cfg_ = *cfg;
  transport_ = transport;
  queue_ = queue;
  if (sink) sink_ = *sink;
  backoff_ms_ = 1000;
  next_attempt_ms_ = 0;
  last_ok_ms_ = 0;
  memset(&stats_, 0, sizeof(stats_));
  snprintf(topic_up_, sizeof(topic_up_), "klinto/kmesh/v1/gw/%lu/up", (unsigned long)cfg_.gateway_id);
  snprintf(topic_down_, sizeof(topic_down_), "klinto/kmesh/v1/gw/%lu/down", (unsigned long)cfg_.gateway_id);
  snprintf(topic_presence_, sizeof(topic_presence_), "klinto/kmesh/v1/gw/%lu/presence",
           (unsigned long)cfg_.gateway_id);
  snprintf(topic_batch_, sizeof(topic_batch_), "batch");
}

bool KlintoGateway::ensure_connected(uint32_t now_ms) {
  if (!transport_) return false;
  if (transport_->connected()) return true;
  if (now_ms < next_attempt_ms_) return false;
  stats_.reconnects++;
  if (transport_->connect()) {
    backoff_ms_ = 1000;
    return true;
  }
  backoff_ms_ = backoff_ms_ * 2;
  if (backoff_ms_ > 60000) backoff_ms_ = 60000;
  next_attempt_ms_ = now_ms + backoff_ms_;
  return false;
}

bool KlintoGateway::publish_json(const char *suffix, const char *json, size_t len) {
  if (!transport_ || !transport_->connected()) return false;
  const char *topic = suffix && !strcmp(suffix, "presence") ? topic_presence_
                      : suffix && !strcmp(suffix, "batch")  ? topic_batch_
                                                            : topic_up_;
  if (!transport_->publish(topic, (const uint8_t *)json, len)) {
    stats_.uplink_fail++;
    return false;
  }
  stats_.uplink_ok++;
  last_ok_ms_ = kl_uptime_ms();
  return true;
}

bool KlintoGateway::send_archive(const kl_packet_t *pkt, int16_t rssi, uint8_t iface) {
  char json[768];
  const size_t n = build_archive(pkt, rssi, iface, json, sizeof(json));
  return n && publish_json("archive", json, n);
}

#define KL_BATCH_BYTES 3600u

void KlintoGateway::publish_archives(const Up *list, int count, uint32_t now_ms) {
  KlintoGuard guard(lock_);
  if (!list || count <= 0) return;
  if (count > 1 && !batch_) batch_ = (char *)malloc(KL_BATCH_BYTES);
  if (count == 1 || !batch_ || !transport_ || !transport_->batching() || !ensure_connected(now_ms)) {
    for (int i = 0; i < count; ++i) publish_archive_locked(list[i].pkt, list[i].rssi, list[i].iface, now_ms);
    return;
  }
  size_t used = 0;
  int first = 0;
  auto flush = [&](int end) {
    if (end > first) {
      batch_[used++] = ']';
      batch_[used++] = '}';
      if (!publish_json("batch", batch_, used)) {
        for (int i = first; i < end; ++i) {
          if (queue_) queue_->push(list[i].pkt);
          stats_.queued++;
        }
      }
    }
    used = 0;
    first = end;
  };
  for (int i = 0; i < count; ++i) {
    char json[768];
    const size_t n = build_archive(list[i].pkt, list[i].rssi, list[i].iface, json, sizeof(json));
    if (!n) {
      flush(i);
      first = i + 1;
      continue;
    }
    if (used && used + n + 3 > KL_BATCH_BYTES) flush(i);
    if (!used) used = (size_t)snprintf(batch_, KL_BATCH_BYTES, "{\"gateway_id\":%lu,\"items\":[", (unsigned long)cfg_.gateway_id);
    else batch_[used++] = ',';
    memcpy(batch_ + used, json, n);
    used += n;
  }
  flush(count);
}

size_t KlintoGateway::build_archive(const kl_packet_t *pkt, int16_t rssi, uint8_t iface, char *out, size_t cap) {
  if (!pkt) return 0;
  uint8_t wire[KL_MAX_PACKET_SIZE];
  const size_t wire_len = kl_packet_serialize(pkt, wire, sizeof(wire));
  if (!wire_len) return 0;
  char b64[((KL_MAX_PACKET_SIZE + 2) / 3) * 4 + 1];
  if (!kl_base64_encode(wire, wire_len, b64, sizeof(b64))) return 0;
  char uuid_hex[17];
  for (int i = 0; i < 8; ++i) {
    const uint8_t byte = (uint8_t)(pkt->msg_uuid >> (56 - i * 8));
    kl_hex_encode(&byte, 1, uuid_hex + i * 2, 3, false);
    uuid_hex[i * 2 + 2] = '\0';
  }
  const int n = snprintf(
      out, cap,
      "{\"v\":3,\"kind\":\"mesh_archive\",\"gateway_id\":%lu,\"msg_uuid\":\"%s\","
      "\"packet_id\":%lu,\"src_id\":%lu,\"dst_id\":%lu,\"type\":%u,\"flags\":%u,"
      "\"ttl\":%u,\"hop_count\":%u,\"rssi\":%d,\"iface\":%u,\"ts\":%llu,"
      "\"need_cloud_archive\":%s,\"packet_b64\":\"%s\"}",
      (unsigned long)cfg_.gateway_id, uuid_hex, (unsigned long)pkt->packet_id,
      (unsigned long)pkt->src_id, (unsigned long)pkt->dst_id, (unsigned)pkt->type,
      (unsigned)pkt->flags, (unsigned)pkt->ttl, (unsigned)pkt->hop_count, (int)rssi,
      (unsigned)iface, (unsigned long long)kl_epoch_ms(),
      (pkt->flags & KL_FLAG_NEED_CLOUD_ARCHIVE) ? "true" : "false", b64);
  return n <= 0 || (size_t)n >= cap ? 0 : (size_t)n;
}

bool KlintoGateway::publish_archive(const kl_packet_t *pkt, int16_t rssi, uint8_t iface,
                                uint32_t now_ms) {
  KlintoGuard guard(lock_);
  return publish_archive_locked(pkt, rssi, iface, now_ms);
}

bool KlintoGateway::publish_archive_locked(const kl_packet_t *pkt, int16_t rssi, uint8_t iface,
                                       uint32_t now_ms) {
  if (!pkt) return false;
  if (!ensure_connected(now_ms) || !send_archive(pkt, rssi, iface)) {
    if (queue_) queue_->push(pkt);
    stats_.queued++;
    return false;
  }
  return true;
}

bool KlintoGateway::publish_presence(const kl_packet_t *pkt, int16_t rssi, uint8_t iface,
                                 uint32_t now_ms) {
  KlintoGuard guard(lock_);
  return publish_presence_locked(pkt, rssi, iface, now_ms);
}

bool KlintoGateway::publish_presence_locked(const kl_packet_t *pkt, int16_t rssi, uint8_t iface,
                                        uint32_t now_ms) {
  if (!pkt) return false;
  uint8_t op = 0, rflags = 0;
  uint16_t chat = 0;
  uint8_t battery = 0, role = 0;
  uint16_t fw_build = 0;
  uint8_t chip_arch = 0, node_role = 0, radio_caps = 0, ota_state = 0, battery_pct = 0;
  uint32_t owner_net_id = 0;
  if (pkt->payload_len >= 8) {
    battery = pkt->payload[4];
    role = pkt->payload[6];
  }
  if (pkt->payload_len >= 15) {
    fw_build = (uint16_t)(pkt->payload[8] | ((uint16_t)pkt->payload[9] << 8));
    chip_arch = pkt->payload[10];
    node_role = pkt->payload[11];
    radio_caps = pkt->payload[12];
    ota_state = pkt->payload[13];
    battery_pct = pkt->payload[14];
  }
  if (pkt->payload_len >= 19) {
    owner_net_id = (uint32_t)pkt->payload[15] | ((uint32_t)pkt->payload[16] << 8) |
                   ((uint32_t)pkt->payload[17] << 16) | ((uint32_t)pkt->payload[18] << 24);
  }
  (void)rflags;
  (void)chat;
  char nb[200] = {0};
  char lnb[120] = {0};
  uint8_t lora_state = 0;
  int lora_err = 0;
  if (pkt->payload_len > 19) {
    const uint8_t count = pkt->payload[19];
    size_t pos = 20, used = 0;
    const size_t nb_end = pos + (size_t)count * 6;
    /* Хвост 0xA1: состояние LoRa и LoRa-соседи (см. maybe_presence). */
    if (nb_end + 4 <= pkt->payload_len && pkt->payload[nb_end] == 0xA1) {
      lora_state = pkt->payload[nb_end + 1];
      lora_err = (int)(int8_t)pkt->payload[nb_end + 2];
      const uint8_t ln = pkt->payload[nb_end + 3];
      size_t lp = nb_end + 4, lu = 0;
      for (uint8_t i = 0; i < ln && lp + 5 <= pkt->payload_len; ++i, lp += 5) {
        const int w = snprintf(lnb + lu, sizeof(lnb) - lu, "%s%lu:%d", i ? ";" : "",
                               (unsigned long)kl_read_le32(pkt->payload + lp), (int)(int8_t)pkt->payload[lp + 4]);
        if (w <= 0 || (size_t)w >= sizeof(lnb) - lu) break;
        lu += (size_t)w;
      }
    }
    for (uint8_t i = 0; i < count && pos + 6 <= pkt->payload_len; ++i, pos += 6) {
      const int w = snprintf(nb + used, sizeof(nb) - used, "%s%lu:%d:%u", i ? ";" : "",
                             (unsigned long)kl_read_le32(pkt->payload + pos), (int)(int8_t)pkt->payload[pos + 4],
                             (unsigned)pkt->payload[pos + 5]);
      if (w <= 0 || (size_t)w >= sizeof(nb) - used) break;
      used += (size_t)w;
    }
  }
  /* Нагрузка эфира узла (хвост 0xA2): передаём Hub в телеметрию, поля только если узел их прислал. */
  char loadj[48] = {0};
  {
    uint8_t le = 0, ll = 0;
    if (kl_codec_presence_load(pkt->payload, pkt->payload_len, &le, &ll))
      snprintf(loadj, sizeof(loadj), ",\"load_e\":%u,\"load_l\":%u", (unsigned)le, (unsigned)ll);
  }
  if (!ensure_connected(now_ms)) return false;
  char json[800];
  const int n = snprintf(
      json, sizeof(json),
      "{\"v\":3,\"kind\":\"presence\",\"gateway_id\":%lu,\"node_id\":%lu,"
      "\"rssi\":%d,\"hops\":%u,\"iface\":%u,\"battery\":%u,\"role\":%u,\"ts\":%llu,"
      "\"routing_op\":%u,\"fw_build\":%u,\"chip_arch\":%u,\"node_role\":%u,"
      "\"radio_caps\":%u,\"ota_state\":%u,\"battery_pct\":%u,\"owner_net_id\":%lu,\"nb\":\"%s\","
      "\"lora_state\":%u,\"lora_err\":%d,\"lnb\":\"%s\"%s}",
      (unsigned long)cfg_.gateway_id, (unsigned long)pkt->src_id, (int)rssi,
      (unsigned)pkt->hop_count, (unsigned)iface, (unsigned)battery, (unsigned)role,
      (unsigned long long)kl_epoch_ms(), (unsigned)op, (unsigned)fw_build, (unsigned)chip_arch,
      (unsigned)node_role, (unsigned)radio_caps, (unsigned)ota_state, (unsigned)battery_pct,
      (unsigned long)owner_net_id, nb, (unsigned)lora_state, lora_err, lnb, loadj);
  if (n <= 0 || (size_t)n >= sizeof(json)) return false;
  return publish_json("presence", json, (size_t)n);
}

void KlintoGateway::notify_synced(uint64_t msg_uuid, uint32_t server_seq) {
  if (sink_.status) sink_.status(sink_.ctx, msg_uuid, server_seq, KL_STATUS_SYNCED_PERMANENT);
}

void KlintoGateway::drain_queue(uint32_t now_ms) {
  if (!queue_ || queue_->empty()) return;
  kl_packet_t pkt;
  if (!queue_->peek(&pkt)) {
    queue_->pop(nullptr);
    return;
  }
  const bool ok = pkt.type == KL_TYPE_NODE_PRESENCE
                      ? publish_presence_locked(&pkt, 0, 0xFF, now_ms)
                      : send_archive(&pkt, 0, 0xFF);
  if (ok) {
    queue_->pop(nullptr);
  }
}

void KlintoGateway::handle_downlink(const uint8_t *data, size_t len) {
  if (!data || len < KL_PACKET_HEADER_SIZE + 2) return;
  kl_packet_t pkt;
  if (!kl_packet_parse(data, len, &pkt)) return;
  /* Сервер может прислать пакет с уже выставленными флагами; принудительно
   * ставим FROM_INTERNET только для нешифрованных пакетов: у запечатанных
   * флаги входят в HMAC и менять их нельзя. */
  if (!(pkt.flags & KL_FLAG_TEMP_MESH_KEY)) {
    pkt.flags |= KL_FLAG_FROM_INTERNET;
    pkt.flags &= (uint8_t)~KL_FLAG_TO_INTERNET;
  }
  if (pkt.next_hop_id == 0) pkt.next_hop_id = KL_BROADCAST_ID;
  pkt.hop_count = 0;
  if (sink_.inject_downlink) {
    if (sink_.inject_downlink(sink_.ctx, &pkt)) stats_.downlink_ok++;
  }
}

void KlintoGateway::loop(uint32_t now_ms) {
  if (!transport_) return;
  KlintoGuard guard(lock_);
  transport_->loop();
  if (!ensure_connected(now_ms)) return;
  drain_queue(now_ms);
  char topic[64];
  uint8_t buf[KL_MAX_PACKET_SIZE];
  for (int i = 0; i < 8; ++i) {
    const int n = transport_->read(topic, sizeof(topic), buf, sizeof(buf));
    if (n <= 0) break;
    handle_downlink(buf, (size_t)n);
  }
  /* События бана модулей нашего кластера: раз в KL_BAN_POLL_MS спрашиваем Hub по курсору since (пустой ответ короткий). */
  if (sink_.ban_event && (ban_poll_ms_ == 0 || now_ms - ban_poll_ms_ >= KL_BAN_POLL_MS)) {
    ban_poll_ms_ = now_ms ? now_ms : 1;
    kl_ban_event_t evs[4];
    uint8_t n = 0;
    bool more = false;
    if (transport_->fetch_bans(ban_since_, evs, 4, &n, &more)) {
      for (uint8_t i = 0; i < n; ++i) {
        if (evs[i].seq > ban_since_) ban_since_ = evs[i].seq;
        sink_.ban_event(sink_.ctx, &evs[i]);
      }
      if (more && n) ban_poll_ms_ = 0; /* Hub отдал не всё: следующий опрос сразу */
    }
  }
}
