#include "klinto_access.h"
#include "klinto_util.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

size_t kl_pass_parse(const uint8_t *d, size_t len, kl_pass_t *out) {
  if (!d || !out || len < KL_PASS_HEAD + 8) return 0;
  memset(out, 0, sizeof(*out));
  for (int i = 0; i < 8; ++i) {
    const char c = (char)d[i];
    if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return 0;
    out->prefix[i] = c;
  }
  out->net_id = kl_read_le32(d + 8);
  out->key_id = kl_read_le32(d + 12);
  out->iat = kl_read_le32(d + 16);
  out->exp = kl_read_le32(d + 20);
  memcpy(out->pub, d + 24, 33);
  out->sig_len = d[57];
  if (!out->sig_len || out->sig_len > sizeof(out->sig) || len < (size_t)KL_PASS_HEAD + out->sig_len) return 0;
  memcpy(out->sig, d + KL_PASS_HEAD, out->sig_len);
  return (size_t)KL_PASS_HEAD + out->sig_len;
}

size_t kl_grant_parse(const uint8_t *d, size_t len, kl_grant_t *out) {
  if (!d || !out || len < KL_GRANT_HEAD + 8) return 0;
  memset(out, 0, sizeof(*out));
  out->net_id = kl_read_le32(d);
  out->iat = kl_read_le32(d + 4);
  out->exp = kl_read_le32(d + 8);
  out->sig_len = d[12];
  if (!out->sig_len || out->sig_len > sizeof(out->sig) || len < (size_t)KL_GRANT_HEAD + out->sig_len) return 0;
  memcpy(out->sig, d + KL_GRANT_HEAD, out->sig_len);
  return (size_t)KL_GRANT_HEAD + out->sig_len;
}

void kl_pass_digest(const kl_pass_t *p, uint8_t out[32]) {
  char pub[67];
  kl_hex_encode(p->pub, 33, pub, sizeof(pub), false);
  char text[176];
  const int n = snprintf(text, sizeof(text), "KLINTO-PASS1|%s|%lu|%lu|%s|%lu|%lu", p->prefix, (unsigned long)p->net_id,
                         (unsigned long)p->key_id, pub, (unsigned long)p->iat, (unsigned long)p->exp);
  kl_sha256(text, n > 0 ? (size_t)n : 0, out);
}

void kl_grant_digest(const char *mod6, const kl_grant_t *g, uint8_t out[32]) {
  char text[96];
  const int n = snprintf(text, sizeof(text), "KLINTO-GRANT1|%s|%lu|%lu|%lu", mod6, (unsigned long)g->net_id,
                         (unsigned long)g->iat, (unsigned long)g->exp);
  kl_sha256(text, n > 0 ? (size_t)n : 0, out);
}

static void nonce_digest(const char *label, const char *mod6, const uint8_t *a, const uint8_t *b, uint8_t out[32]) {
  KlintoSha256 ctx;
  kl_sha256_init(&ctx);
  kl_sha256_update(&ctx, label, strlen(label));
  kl_sha256_update(&ctx, mod6, 6);
  kl_sha256_update(&ctx, a, 16);
  if (b) kl_sha256_update(&ctx, b, 16);
  kl_sha256_final(&ctx, out);
}

void kl_proof_digest(const char *mod6, const uint8_t module_nonce[16], const uint8_t client_nonce[16], uint8_t out[32]) {
  nonce_digest("KLINTO-AUTH1", mod6, module_nonce, client_nonce, out);
}

void kl_module_digest(const char *mod6, const uint8_t client_nonce[16], uint8_t out[32]) {
  nonce_digest("KLINTO-MOD1", mod6, client_nonce, nullptr, out);
}

/* ---------------------------------------------------------------- часы ---- */

void KlintoClock::note(uint32_t unix_s, uint32_t now_ms) {
  if (unix_s < 1700000000u) return;
  if (base_ && unix_s <= now(now_ms)) return;
  base_ = unix_s;
  at_ms_ = now_ms;
}

uint32_t KlintoClock::now(uint32_t now_ms) const { return base_ ? base_ + (now_ms - at_ms_) / 1000u : 0; }

/* --------------------------------------------------------------- отзыв ---- */

void KlintoRevocations::revoke(uint32_t net_id, uint32_t at) {
  if (!net_id) return;
  int slot = -1;
  for (int i = 0; i < KL_REVOKED_SLOTS; ++i) {
    if (items_[i].net_id == net_id) slot = i;
  }
  for (int i = 0; slot < 0 && i < KL_REVOKED_SLOTS; ++i) {
    if (!items_[i].net_id) slot = i;
  }
  if (slot < 0) {
    slot = 0;
    for (int i = 1; i < KL_REVOKED_SLOTS; ++i) {
      if (items_[i].at < items_[slot].at) slot = i;
    }
    /* Вытесняем самую старую запись, но её отзыв должен остаться в силе: гасим все разрешения того времени. */
    if (items_[slot].at > min_iat_) min_iat_ = items_[slot].at;
  }
  items_[slot].net_id = net_id;
  if (at > items_[slot].at) items_[slot].at = at;
}

bool KlintoRevocations::revoked(const kl_grant_t &grant) const {
  if (grant.iat <= min_iat_) return true;
  for (int i = 0; i < KL_REVOKED_SLOTS; ++i) {
    if (items_[i].net_id == grant.net_id && grant.iat <= items_[i].at) return true;
  }
  return false;
}

void KlintoRevocations::restore(const kl_revoked_t *items, size_t count, uint32_t min_iat) {
  memset(items_, 0, sizeof(items_));
  for (size_t i = 0; items && i < count && i < KL_REVOKED_SLOTS; ++i) items_[i] = items[i];
  min_iat_ = min_iat;
}

/* ------------------------------------------------------- общая очередь ---- */

bool KlintoClientScheduler::take_token(uint8_t client, uint32_t now_ms) {
  Bucket &b = buckets_[client];
  if (!b.init) {
    b.init = true;
    b.at_ms = now_ms;
    b.tokens_x16 = KL_SCHED_GUEST_BURST * 16;
  }
  const uint32_t add = (uint32_t)((uint64_t)(now_ms - b.at_ms) * KL_SCHED_GUEST_RATE * 16u / 1000u);
  if (add) {
    const uint32_t total = b.tokens_x16 + add;
    b.tokens_x16 = (uint16_t)(total > KL_SCHED_GUEST_BURST * 16u ? KL_SCHED_GUEST_BURST * 16u : total);
    b.at_ms = now_ms;
  }
  if (b.tokens_x16 < 16) return false;
  b.tokens_x16 = (uint16_t)(b.tokens_x16 - 16);
  return true;
}

bool KlintoClientScheduler::push(uint8_t client, bool owner, const kl_packet_t *pkt, uint32_t now_ms) {
  if (!pkt || client >= KL_CLIENT_SLOTS) return false;
  if (!slots_) slots_ = (Slot *)calloc(KL_SCHED_SLOTS, sizeof(Slot));
  if (!slots_) return false;
  int free_slot = -1;
  int free_count = 0;
  int mine = 0;
  for (int i = 0; i < KL_SCHED_SLOTS; ++i) {
    if (!slots_[i].used) {
      free_count++;
      if (free_slot < 0) free_slot = i;
    } else if (slots_[i].client == client) {
      mine++;
    }
  }
  if (!owner) {
    if (mine >= KL_SCHED_GUEST_MAX || free_count <= KL_SCHED_OWNER_RESERVED) return false;
    if (!take_token(client, now_ms)) return false;
  }
  if (free_slot < 0) return false;
  Slot &s = slots_[free_slot];
  s.used = true;
  s.owner = owner;
  s.client = client;
  s.order = order_++;
  s.at_ms = now_ms;
  s.pkt = *pkt;
  return true;
}

int KlintoClientScheduler::oldest(int client, int owner, bool voice_only) const {
  int best = -1;
  for (int i = 0; i < KL_SCHED_SLOTS; ++i) {
    const Slot &s = slots_[i];
    if (!s.used) continue;
    if (client >= 0 && s.client != client) continue;
    if (owner >= 0 && s.owner != (owner != 0)) continue;
    if (voice_only && !KL_QOS_IS_VOICE(s.pkt.qos)) continue;
    if (best < 0) {
      best = i;
      continue;
    }
    /* Файловый поток — фон: сообщения и ответы обгоняют манифест/чанки/ACK того же клиента.
     * Внутри одного класса порядок прежний (FIFO по order). */
    const bool background = s.pkt.type == KL_TYPE_FILE_MANIFEST || s.pkt.type == KL_TYPE_FILE_CHUNK ||
                            s.pkt.type == KL_TYPE_FILE_ACK;
    const bool best_background = slots_[best].pkt.type == KL_TYPE_FILE_MANIFEST ||
                                 slots_[best].pkt.type == KL_TYPE_FILE_CHUNK ||
                                 slots_[best].pkt.type == KL_TYPE_FILE_ACK;
    if (background != best_background) {
      if (best_background) best = i;
      continue;
    }
    if ((int32_t)(s.order - slots_[best].order) < 0) best = i;
  }
  return best;
}

int KlintoClientScheduler::aged(uint32_t now_ms) const {
  int best = -1;
  for (int i = 0; i < KL_SCHED_SLOTS; ++i) {
    const Slot &s = slots_[i];
    if (!s.used || KL_QOS_IS_VOICE(s.pkt.qos)) continue;
    if ((uint32_t)(now_ms - s.at_ms) < KL_SCHED_AGE_MS) continue;
    if (best < 0 || (int32_t)(s.order - slots_[best].order) < 0) best = i;
  }
  return best;
}

bool KlintoClientScheduler::pop(kl_packet_t *out, uint8_t *client, uint32_t now_ms) {
  if (!slots_) return false;
  /* Старение: залежавшийся не-голосовой пакет важнее нового голоса.
   * Иначе непрерывный голос (звонок) или большой файловый поток морил бы остальное. */
  int pick = aged(now_ms);
  if (pick < 0) {
    pick = oldest(-1, 1, true);            /* голос владельца */
    if (pick >= 0) {
      owner_run_++;
    } else if (owner_run_ < 4) {
      /* Владельцы по кругу: у каждого по одному пакету за ход, голос клиента — раньше его же данных. */
      for (int step = 0; step < KL_CLIENT_SLOTS && pick < 0; ++step) {
        const uint8_t c = (uint8_t)((next_owner_ + step) % KL_CLIENT_SLOTS);
        pick = oldest(c, 1, true);
        if (pick < 0) pick = oldest(c, 1, false);
        if (pick >= 0) next_owner_ = (uint8_t)((c + 1) % KL_CLIENT_SLOTS);
      }
      if (pick >= 0) owner_run_++;
    }
  }
  if (pick < 0) {
    /* Гости по кругу: у каждого по одному пакету за проход, голос гостя — раньше его же данных. */
    for (int step = 0; step < KL_CLIENT_SLOTS && pick < 0; ++step) {
      const uint8_t c = (uint8_t)((next_guest_ + step) % KL_CLIENT_SLOTS);
      pick = oldest(c, 0, true);
      if (pick < 0) pick = oldest(c, 0, false);
      if (pick >= 0) next_guest_ = (uint8_t)((c + 1) % KL_CLIENT_SLOTS);
    }
    owner_run_ = 0;
    if (pick < 0) pick = oldest(-1, 1, false);
  }
  if (pick < 0) return false;
  if (out) *out = slots_[pick].pkt;
  if (client) *client = slots_[pick].client;
  slots_[pick].used = false;
  return true;
}

void KlintoClientScheduler::drop_client(uint8_t client) {
  for (int i = 0; slots_ && i < KL_SCHED_SLOTS; ++i) {
    if (slots_[i].used && slots_[i].client == client) slots_[i].used = false;
  }
  if (client < KL_CLIENT_SLOTS) buckets_[client].init = false;
}

uint8_t KlintoClientScheduler::depth() const {
  uint8_t n = 0;
  for (int i = 0; slots_ && i < KL_SCHED_SLOTS; ++i) n = (uint8_t)(n + (slots_[i].used ? 1 : 0));
  return n;
}

uint8_t KlintoClientScheduler::depth(uint8_t client) const {
  uint8_t n = 0;
  for (int i = 0; slots_ && i < KL_SCHED_SLOTS; ++i) n = (uint8_t)(n + (slots_[i].used && slots_[i].client == client ? 1 : 0));
  return n;
}
