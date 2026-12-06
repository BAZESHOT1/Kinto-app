/** Бан модулей по node_id на уровне радио (по кластерам, TTL 72 ч): события, кадры NODE_CONFIG, подпись Hub. См. klinto_ban.h. */
#include "klinto_ban.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "klinto_codec.h"
#include "klinto_util.h"

void kl_ban_event_digest(uint8_t kind, uint32_t seq, uint32_t id, uint32_t ttl_s, uint8_t digest[32]) {
  char text[64];
  const int n = snprintf(text, sizeof(text), "KLINTO-BAN2|%c|%lu|%08lx|%lu", kind == KL_BAN_KIND_UNBAN ? 'u' : 'b',
                         (unsigned long)seq, (unsigned long)id, (unsigned long)ttl_s);
  kl_sha256(text, n > 0 ? (size_t)n : 0, digest);
}

size_t kl_ban_encode_event(const kl_ban_event_t *ev, uint8_t *out, size_t cap) {
  if (!ev || !out) return 0;
  const size_t need = KL_BAN_FIXED_LEN + ev->sig_len;
  if (!ev->sig_len || ev->sig_len > KL_BAN_SIG_MAX || need > cap) return 0;
  if (ev->kind != KL_BAN_KIND_BAN && ev->kind != KL_BAN_KIND_UNBAN) return 0;
  out[0] = KL_RPC_BAN_EVENT;
  out[1] = 0;
  out[2] = 0xFF;
  out[3] = 0xFF;
  out[4] = ev->kind;
  kl_write_le32(out + 5, ev->seq);
  kl_write_le32(out + 9, ev->id);
  kl_write_le32(out + 13, ev->ttl_s);
  kl_write_le32(out + 17, ev->elapsed_s);
  out[21] = ev->sig_len;
  memcpy(out + 22, ev->sig, ev->sig_len);
  return need;
}

bool kl_ban_decode_event(const uint8_t *p, size_t len, kl_ban_event_t *out) {
  if (!p || !out || len < KL_BAN_FIXED_LEN || p[0] != KL_RPC_BAN_EVENT) return false;
  memset(out, 0, sizeof(*out));
  out->kind = p[4];
  out->seq = kl_read_le32(p + 5);
  out->id = kl_read_le32(p + 9);
  out->ttl_s = kl_read_le32(p + 13);
  out->elapsed_s = kl_read_le32(p + 17);
  out->sig_len = p[21];
  if (out->kind != KL_BAN_KIND_BAN && out->kind != KL_BAN_KIND_UNBAN) return false;
  if (out->sig_len == 0 || out->sig_len > KL_BAN_SIG_MAX || len < KL_BAN_FIXED_LEN + (size_t)out->sig_len) return false;
  memcpy(out->sig, p + 22, out->sig_len);
  return true;
}

/* --------------------------------------------------------------- JSON ---- */

static const char *find_key(const char *body, const char *end, const char *key) {
  const size_t kl = strlen(key);
  for (const char *p = body; p + kl <= end; ++p) {
    if (!memcmp(p, key, kl)) return p + kl;
  }
  return nullptr;
}

bool kl_ban_parse_events(const char *body, size_t len, kl_ban_event_t *out, uint8_t max, uint8_t *n, bool *more) {
  if (!body || !out || !n) return false;
  const char *end = body + len;
  *n = 0;
  if (more) *more = find_key(body, end, "\"more\":true") != nullptr;
  const char *p = find_key(body, end, "\"events\":[");
  if (!p) return false;
  while (p < end && *p != ']' && *n < max) {
    if (*p != '{') {
      ++p;
      continue;
    }
    const char *oe = (const char *)memchr(p, '}', (size_t)(end - p));
    if (!oe) return false;
    kl_ban_event_t ev;
    memset(&ev, 0, sizeof(ev));
    const char *k = find_key(p, oe, "\"k\":\"");
    const char *id = find_key(p, oe, "\"id\":");
    const char *sq = find_key(p, oe, "\"seq\":");
    const char *tt = find_key(p, oe, "\"ttl\":");
    const char *el = find_key(p, oe, "\"el\":");
    const char *sg = find_key(p, oe, "\"sig\":\"");
    p = oe + 1;
    if (!k || !id || !sq || !tt || !sg) continue;
    ev.kind = *k == 'u' ? KL_BAN_KIND_UNBAN : KL_BAN_KIND_BAN;
    ev.id = (uint32_t)strtoul(id, nullptr, 10);
    ev.seq = (uint32_t)strtoul(sq, nullptr, 10);
    ev.ttl_s = (uint32_t)strtoul(tt, nullptr, 10);
    ev.elapsed_s = el ? (uint32_t)strtoul(el, nullptr, 10) : 0;
    const char *q = (const char *)memchr(sg, '"', (size_t)(oe - sg));
    if (!q) continue;
    const size_t hl = (size_t)(q - sg);
    const size_t bl = kl_hex_decode(sg, hl, ev.sig, KL_BAN_SIG_MAX);
    if (!bl || bl * 2 != hl) continue;
    ev.sig_len = (uint8_t)bl;
    if (!ev.seq || !ev.ttl_s) continue;
    out[(*n)++] = ev;
  }
  return true;
}

size_t kl_ban_to_hex(const kl_ban_entry_t *e, uint8_t count, char *out, size_t cap) {
  if (!out || (!e && count)) return 0;
  uint8_t raw[1 + 17 * KL_BAN_MAX];
  if (count > KL_BAN_MAX) count = (uint8_t)KL_BAN_MAX;
  raw[0] = count;
  for (uint8_t i = 0; i < count; ++i) {
    uint8_t *r = raw + 1 + (size_t)i * 17;
    kl_write_le32(r, e[i].id);
    kl_write_le32(r + 4, e[i].seq);
    kl_write_le32(r + 8, e[i].ttl_s);
    kl_write_le32(r + 12, e[i].rem_s);
    r[16] = e[i].kind;
  }
  return kl_hex_encode(raw, 1 + (size_t)count * 17, out, cap);
}

uint8_t kl_ban_from_hex(const char *hex, kl_ban_entry_t *out, uint8_t max) {
  if (!hex || !out) return 0;
  uint8_t raw[1 + 17 * KL_BAN_MAX];
  const size_t n = kl_hex_decode(hex, strlen(hex), raw, sizeof(raw));
  if (n < 1 || raw[0] > KL_BAN_MAX || n != 1 + (size_t)raw[0] * 17) return 0;
  uint8_t cnt = 0;
  for (uint8_t i = 0; i < raw[0] && cnt < max; ++i) {
    const uint8_t *r = raw + 1 + (size_t)i * 17;
    kl_ban_entry_t e;
    memset(&e, 0, sizeof(e));
    e.id = kl_read_le32(r);
    e.seq = kl_read_le32(r + 4);
    e.ttl_s = kl_read_le32(r + 8);
    e.rem_s = kl_read_le32(r + 12);
    e.kind = r[16];
    if ((e.kind != KL_BAN_KIND_BAN && e.kind != KL_BAN_KIND_UNBAN) || e.rem_s == 0) continue;
    out[cnt++] = e;
  }
  return cnt;
}

/* -------------------------------------------------------------- store ----- */

void KlintoBanStore::reset() {
  memset(e_, 0, sizeof(e_));
  count_ = rr_ = 0;
  last_ms_ = acc_ms_ = 0;
  clock_ = false;
}

int KlintoBanStore::find(uint32_t id) const {
  for (uint8_t i = 0; i < count_; ++i)
    if (e_[i].id == id) return i;
  return -1;
}

void KlintoBanStore::remove_at(uint8_t i) {
  if (i >= count_) return;
  for (uint8_t j = i; j + 1 < count_; ++j) e_[j] = e_[j + 1];
  --count_;
  memset(&e_[count_], 0, sizeof(e_[count_]));
}

bool KlintoBanStore::banned(uint32_t node_id) const {
  for (uint8_t i = 0; i < count_; ++i)
    if (e_[i].id == node_id) return e_[i].kind == KL_BAN_KIND_BAN && e_[i].rem_s > 0;
  return false;
}

void KlintoBanStore::restore(const kl_ban_entry_t *e, uint8_t count) {
  const bool had_clock = clock_;
  const uint32_t l = last_ms_;
  reset();
  clock_ = had_clock;
  last_ms_ = l;
  for (uint8_t i = 0; e && i < count && count_ < KL_BAN_MAX; ++i) {
    if (!e[i].rem_s || (e[i].kind != KL_BAN_KIND_BAN && e[i].kind != KL_BAN_KIND_UNBAN)) continue;
    e_[count_] = e[i];
    e_[count_].dirty = 0;
    e_[count_].sig_len = 0;
    ++count_;
  }
}

bool KlintoBanStore::expire(uint32_t now_ms) {
  if (!clock_) {
    clock_ = true;
    last_ms_ = now_ms;
    return false;
  }
  acc_ms_ += now_ms - last_ms_; /* беззнаковая разность переживает переполнение uptime */
  last_ms_ = now_ms;
  const uint32_t secs = acc_ms_ / 1000u;
  if (!secs) return false;
  acc_ms_ %= 1000u;
  bool removed = false;
  for (uint8_t i = 0; i < count_;) {
    if (e_[i].rem_s > secs) {
      e_[i].rem_s -= secs;
      ++i;
    } else {
      remove_at(i);
      removed = true;
    }
  }
  return removed;
}

kl_ban_result_t KlintoBanStore::put(const kl_ban_event_t *ev, bool trusted) {
  if (!ev || (ev->kind != KL_BAN_KIND_BAN && ev->kind != KL_BAN_KIND_UNBAN) || !ev->seq || !ev->ttl_s || !ev->id ||
      ev->sig_len > KL_BAN_SIG_MAX)
    return KL_BAN_REJECTED;
  const int idx = find(ev->id);
  if (idx >= 0) {
    kl_ban_entry_t &cur = e_[idx];
    if (ev->seq < cur.seq) return KL_BAN_OLD;
    if (ev->seq == cur.seq) {
      /* Тот же факт: подпись заново не проверяем (ECDSA дорогая), сверяем содержимое. Срок не продлеваем. */
      if (cur.kind != ev->kind || cur.ttl_s != ev->ttl_s) return KL_BAN_REJECTED;
      if (trusted && !cur.sig_len && ev->sig_len) {
        cur.sig_len = ev->sig_len;
        memcpy(cur.sig, ev->sig, ev->sig_len);
      }
      return KL_BAN_SAME;
    }
  }
  if (!trusted) {
    if (!verify_ || !ev->sig_len) return KL_BAN_REJECTED;
    uint8_t digest[32];
    kl_ban_event_digest(ev->kind, ev->seq, ev->id, ev->ttl_s, digest);
    if (!verify_(verify_ctx_, digest, ev->sig, ev->sig_len)) return KL_BAN_REJECTED;
  }
  const uint32_t rem = ev->ttl_s > ev->elapsed_s ? ev->ttl_s - ev->elapsed_s : 0;
  if (!rem) {
    /* Срок уже вышел: более новое событие всё равно отменяет старую запись. */
    if (idx >= 0) {
      remove_at((uint8_t)idx);
      return KL_BAN_APPLIED;
    }
    return KL_BAN_OLD;
  }
  int slot = idx;
  if (slot < 0) {
    if (count_ < KL_BAN_MAX) {
      slot = count_++;
    } else {
      /* Таблица полна: вытесняем надгробие с наименьшим остатком, иначе бан с наименьшим остатком. */
      int best = 0;
      for (uint8_t i = 1; i < count_; ++i) {
        const bool bu = e_[best].kind == KL_BAN_KIND_UNBAN, iu = e_[i].kind == KL_BAN_KIND_UNBAN;
        if ((iu && !bu) || (iu == bu && e_[i].rem_s < e_[best].rem_s)) best = i;
      }
      slot = best;
    }
  }
  kl_ban_entry_t &d = e_[slot];
  memset(&d, 0, sizeof(d));
  d.id = ev->id;
  d.seq = ev->seq;
  d.ttl_s = ev->ttl_s;
  d.rem_s = rem;
  d.kind = ev->kind;
  d.sig_len = ev->sig_len;
  memcpy(d.sig, ev->sig, ev->sig_len);
  d.dirty = (trusted && ev->sig_len) ? 1 : 0;
  return KL_BAN_APPLIED;
}

kl_ban_result_t KlintoBanStore::accept(const kl_ban_event_t *ev) { return put(ev, false); }
kl_ban_result_t KlintoBanStore::apply_trusted(const kl_ban_event_t *ev) { return put(ev, true); }

kl_ban_entry_t *KlintoBanStore::next_announce(bool dirty_only) {
  for (uint8_t k = 0; k < count_; ++k) {
    const uint8_t i = (uint8_t)((rr_ + k) % count_);
    if (!e_[i].sig_len || (dirty_only && !e_[i].dirty)) continue;
    rr_ = (uint8_t)(i + 1);
    return &e_[i];
  }
  return nullptr;
}
