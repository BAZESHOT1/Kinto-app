#include "klinto_mesh_api.h"

#if defined(ESP32)

#include "klinto_access.h"
#include "klinto_codec.h"
#include "klinto_util.h"

#include <mbedtls/gcm.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* Формат — kMesh App Protocol (docs/kmesh-app-protocol.md): конверт KM2, длинные режутся на сегменты KS по 192 байта. */
static const size_t kHead = 24, kTag = 16, kSeg = 192;
static const uint8_t kMaxSegs = 32;

static bool gcm(const uint8_t key[32], bool encrypt, const uint8_t nonce[12], const uint8_t *in, size_t len, uint8_t *out,
                uint8_t *tag) {
  mbedtls_gcm_context g;
  mbedtls_gcm_init(&g);
  bool ok = mbedtls_gcm_setkey(&g, MBEDTLS_CIPHER_ID_AES, key, 256) == 0;
  if (ok && encrypt) ok = mbedtls_gcm_crypt_and_tag(&g, MBEDTLS_GCM_ENCRYPT, len, nonce, 12, nullptr, 0, in, out, kTag, tag) == 0;
  else if (ok) ok = mbedtls_gcm_auth_decrypt(&g, len, nonce, 12, nullptr, 0, tag, kTag, in, out) == 0;
  mbedtls_gcm_free(&g);
  return ok;
}

void KlintoMeshApi::begin(KlintoRouter *router, const char *key) {
  router_ = router;
  has_key_ = key && strncmp(key, "kpk_", 4) == 0;
  if (!has_key_) return;
  uint8_t h[32];
  kl_sha256(key, strlen(key), h);
  key_id_ = kl_read_le32(h);
  KlintoSha256 c;
  kl_sha256_init(&c);
  kl_sha256_update(&c, "KLINTO-API-MESH1|", 17);
  kl_sha256_update(&c, key, strlen(key));
  kl_sha256_final(&c, aes_);
}

bool KlintoMeshApi::request(const char *method, const char *path, const char *json_body, kl_api_cb_t cb, void *ctx) {
  if (!ready() || pending_ || !method || !path) return false;
  const size_t cap = strlen(path) + (json_body ? strlen(json_body) : 0) + 64;
  if (cap > 3000) return false;
  uint8_t *env = (uint8_t *)malloc(kHead + cap + kTag);
  char *plain = (char *)malloc(cap);
  bool ok = env && plain;
  size_t len = 0;
  if (ok) {
    req_id_++;
    plain[0] = 0; /* без сжатия */
    const int n = snprintf(plain + 1, cap - 1, "{\"i\":%u,\"m\":\"%s\",\"p\":\"%s\"%s%s}", (unsigned)req_id_, method, path,
                           json_body ? ",\"b\":" : "", json_body ? json_body : "");
    ok = n > 0 && (size_t)n < cap - 1;
    len = (size_t)n + 1;
  }
  if (ok) {
    memcpy(env, "KM2\x01\x00", 5);
    env[5] = KL_API_SCHEME;
    kl_write_le32(env + 6, key_id_);
    kl_random_bytes(env + 10, 12);
    kl_write_le16(env + 22, (uint16_t)(len + kTag));
    ok = gcm(aes_, true, env + 10, (const uint8_t *)plain, len, env + kHead, env + kHead + len);
  }
  free(plain);
  if (ok) {
    drop_rx();
    cb_ = cb;
    ctx_ = ctx;
    started_ms_ = kl_uptime_ms();
    pending_ = true;
    const size_t total = kHead + len + kTag;
    const bool single = total + 2 <= KL_MAX_PAYLOAD;
    const uint8_t parts = single ? 1 : (uint8_t)((total + kSeg - 1) / kSeg);
    uint8_t mid[2];
    kl_random_bytes(mid, 2);
    for (uint8_t i = 0; i < parts; ++i) {
      uint8_t body[KL_MAX_PAYLOAD] = {KL_RPC_DATA_PAYLOAD, 0, 'K', 'S', mid[0], mid[1], i, parts};
      const size_t off = i * kSeg;
      const size_t take = single ? total : (total - off > kSeg ? kSeg : total - off);
      const size_t head = single ? 2 : 8;
      memcpy(body + head, env + off, take);
      kl_packet_t pkt;
      kl_packet_init(&pkt, KL_TYPE_DATA_PAYLOAD, 0, KL_ANY_GATEWAY_ID, KL_BROADCAST_ID, 0);
      pkt.msg_uuid = kl_snowflake_next(kl_read_le32(aes_), kl_uptime_ms());
      kl_packet_set_payload(&pkt, body, head + take);
      router_->send(&pkt, kl_uptime_ms(), 0xFF, true);
    }
  }
  free(env);
  return ok;
}

bool KlintoMeshApi::on_packet(const kl_packet_t *pkt) {
  if (!pending_ || !pkt || pkt->type != KL_TYPE_DATA_PAYLOAD || pkt->payload_len < 9) return false;
  if (kl_uuid_tag(pkt->msg_uuid) != kl_client_tag(key_id_) || pkt->payload[0] != KL_RPC_DATA_PAYLOAD) return false;
  if (rx_ready_) return true; /* повтор уже собранного ответа */
  const uint8_t *b = pkt->payload + 2;
  const size_t n = pkt->payload_len - 2;
  if (!rx_) rx_ = (uint8_t *)malloc(kMaxSegs * kSeg);
  if (!rx_) return true;
  if (memcmp(b, "KM2", 3) == 0) {
    memcpy(rx_, b, n);
    rx_len_ = n;
    rx_ready_ = true;
    return true;
  }
  const uint8_t idx = b[4], total = b[5];
  if (b[0] != 'K' || b[1] != 'S' || !total || total > kMaxSegs || idx >= total || n - 6 > kSeg) return true;
  const uint16_t id = (uint16_t)(b[2] | (b[3] << 8));
  if (id != rx_msg_ || total != rx_total_) {
    rx_msg_ = id;
    rx_total_ = total;
    rx_mask_ = 0;
    rx_len_ = 0;
  }
  if (!(rx_mask_ & (1u << idx))) {
    memcpy(rx_ + idx * kSeg, b + 6, n - 6);
    rx_mask_ |= 1u << idx;
    rx_len_ += n - 6;
  }
  if (rx_mask_ == (total == 32 ? 0xFFFFFFFFu : (1u << total) - 1u)) rx_ready_ = true;
  return true;
}

void KlintoMeshApi::drop_rx() {
  free(rx_);
  rx_ = nullptr;
  rx_len_ = 0;
  rx_mask_ = 0;
  rx_total_ = 0;
  rx_ready_ = false;
}

void KlintoMeshApi::finish(int status, const char *body, size_t len) {
  kl_api_cb_t cb = cb_;
  cb_ = nullptr;
  if (cb) cb(ctx_, status, body, len);
}

void KlintoMeshApi::loop(uint32_t now_ms) {
  if (!pending_) return;
  if (!rx_ready_) {
    if (now_ms - started_ms_ < 45000u) return;
    pending_ = false;
    drop_rx();
    finish(0, "", 0);
    return;
  }
  uint8_t *env = rx_;
  const size_t total = rx_len_;
  size_t ct = total >= kHead + kTag + 2 ? (size_t)env[22] | ((size_t)env[23] << 8) : 0;
  char *plain = ct && kHead + ct == total && env[5] == KL_API_SCHEME ? (char *)malloc(ct) : nullptr;
  const size_t len = ct > kTag ? ct - kTag : 0;
  const bool ok = plain && gcm(aes_, false, env + 10, env + kHead, len, (uint8_t *)plain, env + kHead + len);
  uint32_t id = 0, status = 0;
  if (ok) {
    plain[len] = '\0';
    kl_json_get_uint(plain + 1, "i", &id);
    kl_json_get_uint(plain + 1, "s", &status);
  }
  drop_rx();
  if (ok && id == req_id_) {
    pending_ = false;
    /* {"i":1,"s":200,"b":<тело>} — отдаём только тело. */
    const char *b = strstr(plain + 1, "\"b\":");
    const size_t body_len = b ? strlen(b + 4) - 1 : 0;
    if (b) ((char *)b)[4 + body_len] = '\0';
    finish((int)status, b ? b + 4 : "", body_len);
  }
  free(plain);
}

#endif  // ESP32
