#include "klinto_transfer.h"

#include <string.h>

namespace {

uint32_t popcount32(uint32_t v) {
  uint32_t n = 0;
  while (v) {
    v &= v - 1;
    ++n;
  }
  return n;
}

}  // namespace

/* --------------------------------------------------------------- кодеки --- */

uint32_t kl_file_total_chunks(uint32_t size, uint16_t chunk_data) {
  if (!size || !chunk_data) return 0;
  return (size + chunk_data - 1) / chunk_data;
}

bool kl_file_manifest_validate(const kl_file_manifest_t *m) {
  if (!m || !m->transfer_id || !m->total_size || m->total_size > KL_FILE_MAX_SIZE) return false;
  if (!m->chunk_data || m->chunk_data > KL_FILE_CHUNK_DATA) return false;
  if (kl_file_total_chunks(m->total_size, m->chunk_data) != m->total_chunks) return false;
  if (m->transport > KL_FILE_TRANSPORT_LORA) return false;
  if (m->transport == KL_FILE_TRANSPORT_LORA && m->total_size > KL_FILE_LORA_MAX_SIZE) return false;
  if (m->name_len > KL_FILE_NAME_MAX) return false;
  return true;
}

size_t kl_file_encode_manifest(const kl_file_manifest_t *m, uint8_t *out, size_t cap) {
  if (!m || !out || !kl_file_manifest_validate(m)) return 0;
  const size_t need = 68u + m->name_len;
  if (cap < need) return 0;
  kl_write_le64(out, m->transfer_id);
  kl_write_le32(out + 8, m->total_size);
  kl_write_le32(out + 12, m->total_chunks);
  kl_write_le16(out + 16, m->chunk_data);
  out[18] = m->transport;
  memcpy(out + 19, m->sha256, 32);
  memcpy(out + 51, m->chat_id, 16);
  out[67] = m->name_len;
  if (m->name_len) memcpy(out + 68, m->name, m->name_len);
  return need;
}

bool kl_file_decode_manifest(const uint8_t *payload, size_t len, kl_file_manifest_t *out) {
  if (!payload || !out || len < 68) return false;
  memset(out, 0, sizeof(*out));
  out->transfer_id = kl_read_le64(payload);
  out->total_size = kl_read_le32(payload + 8);
  out->total_chunks = kl_read_le32(payload + 12);
  out->chunk_data = (uint16_t)(payload[16] | ((uint16_t)payload[17] << 8));
  out->transport = payload[18];
  memcpy(out->sha256, payload + 19, 32);
  memcpy(out->chat_id, payload + 51, 16);
  out->name_len = payload[67];
  if (len < 68u + out->name_len) return false;
  if (out->name_len) memcpy(out->name, payload + 68, out->name_len);
  out->name[out->name_len < KL_FILE_NAME_MAX ? out->name_len : KL_FILE_NAME_MAX] = '\0';
  return kl_file_manifest_validate(out);
}

size_t kl_file_encode_chunk(uint64_t transfer_id, uint32_t seq, const uint8_t *data, uint8_t len,
                            uint8_t *out, size_t cap) {
  if (!transfer_id || !out || (!data && len) || len > KL_FILE_CHUNK_DATA || cap < 13u + len) return 0;
  kl_write_le64(out, transfer_id);
  kl_write_le32(out + 8, seq);
  out[12] = len;
  if (len) memcpy(out + 13, data, len);
  return 13u + len;
}

bool kl_file_decode_chunk(const uint8_t *payload, size_t len, uint64_t *transfer_id, uint32_t *seq,
                          const uint8_t **data, uint8_t *data_len) {
  if (!payload || len < 13) return false;
  const uint8_t n = payload[12];
  if (n > KL_FILE_CHUNK_DATA || len < 13u + n) return false;
  if (transfer_id) *transfer_id = kl_read_le64(payload);
  if (seq) *seq = kl_read_le32(payload + 8);
  if (data) *data = payload + 13;
  if (data_len) *data_len = n;
  return true;
}

size_t kl_file_encode_ack(const kl_file_ack_t *a, uint8_t *out, size_t cap) {
  if (!a || !out || cap < 49) return 0;
  kl_write_le64(out, a->transfer_id);
  kl_write_le32(out + 8, a->window_start);
  memcpy(out + 12, a->bitmap, KL_FILE_WINDOW_BYTES);
  kl_write_le32(out + 44, a->received);
  out[48] = a->status;
  return 49;
}

bool kl_file_decode_ack(const uint8_t *payload, size_t len, kl_file_ack_t *out) {
  if (!payload || !out || len < 49) return false;
  memset(out, 0, sizeof(*out));
  out->transfer_id = kl_read_le64(payload);
  out->window_start = kl_read_le32(payload + 8);
  memcpy(out->bitmap, payload + 12, KL_FILE_WINDOW_BYTES);
  out->received = kl_read_le32(payload + 44);
  out->status = payload[48];
  return out->status <= KL_FILE_ACK_FAILED;
}

/* ---------------------------------------------------------- отправитель --- */

void KlintoFileWindowSender::reset(uint32_t total_chunks, uint8_t window) {
  total_ = total_chunks;
  base_ = 0;
  next_ = 0;
  window_ = window ? window : 1;
  if (window_ > KL_FILE_SENDER_WINDOW_MAX) window_ = KL_FILE_SENDER_WINDOW_MAX;
  acked_mask_ = 0;
  inflight_mask_ = 0;
  memset(sent_at_, 0, sizeof(sent_at_));
}

uint32_t KlintoFileWindowSender::inflight() const { return popcount32(inflight_mask_); }

uint32_t KlintoFileWindowSender::received() const {
  uint32_t n = base_ + popcount32(acked_mask_);
  return n > total_ ? total_ : n;
}

bool KlintoFileWindowSender::take(uint32_t now_ms, uint32_t *seq_out) {
  if (!seq_out || !total_ || base_ >= total_) return false;
  if (inflight() >= window_) return false;
  const uint32_t end = base_ + window_ < total_ ? base_ + window_ : total_;
  for (uint32_t seq = base_; seq < end; ++seq) {
    const uint32_t bit = 1u << (seq - base_);
    if ((acked_mask_ & bit) || (inflight_mask_ & bit)) continue;
    inflight_mask_ |= bit;
    sent_at_[seq - base_] = now_ms;
    if (seq + 1 > next_) next_ = seq + 1;
    *seq_out = seq;
    return true;
  }
  return false;
}

bool KlintoFileWindowSender::apply_ack(uint32_t window_start, const uint8_t *bitmap, size_t bitmap_len) {
  if (!bitmap || !bitmap_len || !total_) return false;
  const uint32_t before = base_;
  const size_t bits = bitmap_len * 8;
  for (size_t i = 0; i < bits; ++i) {
    if (!(bitmap[i >> 3] & (1u << (i & 7)))) continue;
    const uint64_t seq = (uint64_t)window_start + i;
    if (seq >= total_ || seq < base_ || seq >= (uint64_t)base_ + 32) continue;
    acked_mask_ |= (1u << (uint32_t)(seq - base_));
    inflight_mask_ &= ~(1u << (uint32_t)(seq - base_));
  }
  /* Продвижение окна: подряд подтверждённые seq уходят из-под битов. */
  while (base_ < total_ && (acked_mask_ & 1u)) {
    acked_mask_ >>= 1;
    inflight_mask_ >>= 1;
    memmove(sent_at_, sent_at_ + 1, sizeof(sent_at_) - sizeof(sent_at_[0]));
    sent_at_[KL_FILE_SENDER_WINDOW_MAX - 1] = 0;
    ++base_;
  }
  if (base_ > next_) next_ = base_;
  return base_ != before;
}

uint32_t KlintoFileWindowSender::expire(uint32_t now_ms, uint32_t timeout_ms) {
  uint32_t cleared = 0;
  for (uint32_t i = 0; i < window_ && base_ + i < total_; ++i) {
    const uint32_t bit = 1u << i;
    if (!(inflight_mask_ & bit)) continue;
    if ((int32_t)(now_ms - sent_at_[i]) > (int32_t)timeout_ms) {
      inflight_mask_ &= ~bit;
      ++cleared;
    }
  }
  return cleared;
}

size_t KlintoFileWindowSender::serialize(uint8_t *out, size_t cap) const {
  if (!out || cap < 17) return 0;
  kl_write_le32(out, total_);
  kl_write_le32(out + 4, base_);
  kl_write_le32(out + 8, next_);
  out[12] = window_;
  kl_write_le32(out + 13, acked_mask_);
  return 17;
}

bool KlintoFileWindowSender::deserialize(const uint8_t *in, size_t len) {
  if (!in || len < 17) return false;
  const uint32_t total = kl_read_le32(in);
  const uint32_t base = kl_read_le32(in + 4);
  const uint32_t next = kl_read_le32(in + 8);
  if (base > total || next > total) return false;
  reset(total, in[12]);
  base_ = base;
  next_ = next < base ? base : next;
  acked_mask_ = kl_read_le32(in + 13);
  /* Биты заполняют только окно от base: всё за пределами обнуляем. */
  const uint32_t valid_bits = total - base >= 32 ? 0xFFFFFFFFu : ((1u << (total - base)) - 1u);
  acked_mask_ &= valid_bits;
  inflight_mask_ = 0;
  return true;
}

/* ---------------------------------------------------------- получатель ---- */

void KlintoFileWindowReceiver::reset(uint32_t total_chunks) {
  total_ = total_chunks;
  base_ = 0;
  received_ = 0;
  memset(bits_, 0, sizeof(bits_));
}

bool KlintoFileWindowReceiver::has(uint32_t seq) const {
  if (seq >= total_) return false;
  if (seq < base_) return true;
  if (seq >= base_ + KL_FILE_WINDOW_BITS) return false;
  const uint32_t i = seq - base_;
  return (bits_[i >> 3] & (1u << (i & 7))) != 0;
}

void KlintoFileWindowReceiver::shift_left_one_bit() {
  for (size_t i = 0; i < KL_FILE_WINDOW_BYTES; ++i) {
    uint8_t next = (i + 1 < KL_FILE_WINDOW_BYTES) ? (uint8_t)(bits_[i + 1] >> 1) : 0;
    bits_[i] = (uint8_t)((bits_[i] >> 1) | (uint8_t)(next << 7));
  }
}

bool KlintoFileWindowReceiver::on_chunk(uint32_t seq) {
  if (!total_ || seq >= total_) return false;
  if (seq < base_) return true; /* уже учтён нарезкой окна */
  if (seq >= base_ + KL_FILE_WINDOW_BITS) return false;
  const uint32_t i = seq - base_;
  const uint8_t mask = (uint8_t)(1u << (i & 7));
  if (!(bits_[i >> 3] & mask)) {
    bits_[i >> 3] |= mask;
    ++received_;
  }
  while (base_ < total_ && (bits_[0] & 1u)) {
    shift_left_one_bit();
    ++base_;
  }
  return true;
}

void KlintoFileWindowReceiver::ack_bitmap(uint8_t out[KL_FILE_WINDOW_BYTES]) const {
  if (!out) return;
  memcpy(out, bits_, KL_FILE_WINDOW_BYTES);
}

size_t KlintoFileWindowReceiver::serialize(uint8_t *out, size_t cap) const {
  if (!out || cap < 44) return 0;
  kl_write_le32(out, base_);
  kl_write_le32(out + 4, received_);
  kl_write_le32(out + 8, total_);
  memcpy(out + 12, bits_, KL_FILE_WINDOW_BYTES);
  return 44;
}

bool KlintoFileWindowReceiver::deserialize(const uint8_t *in, size_t len) {
  if (!in || len < 44) return false;
  const uint32_t base = kl_read_le32(in);
  const uint32_t received = kl_read_le32(in + 4);
  const uint32_t total = kl_read_le32(in + 8);
  if (base > total || received > total) return false;
  reset(total);
  base_ = base;
  received_ = received;
  memcpy(bits_, in + 12, KL_FILE_WINDOW_BYTES);
  /* received обязан сходиться с base+биты, иначе прогресс врёт — сброс в чистый. */
  uint32_t counted = base_;
  const uint32_t span = total - base < KL_FILE_WINDOW_BITS ? total - base : KL_FILE_WINDOW_BITS;
  for (uint32_t i = 0; i < span; ++i) {
    if (bits_[i >> 3] & (1u << (i & 7))) ++counted;
  }
  if (counted != received) {
    reset(total);
    return false;
  }
  return true;
}

/* -------------------------------------------------------------- транзит ---- */

void KlintoFileTransit::reset() {
  memset(slots_, 0, sizeof(slots_));
  at_ = 0;
  tokens_ = 8;
  refill_ms_ = 0;
  forwarded_ = 0;
}

bool KlintoFileTransit::should_forward(uint64_t transfer_id, uint32_t seq, uint32_t now_ms) {
  const uint32_t key = (uint32_t)(transfer_id ^ (transfer_id >> 32)) ^ (seq * 2654435761u) ^ 0xF11E0000u;
  for (const Slot &s : slots_) {
    if (s.used && s.key == key && (uint32_t)(now_ms - s.ms) < 1500u) return false;
  }
  const uint32_t add = refill_ms_ ? (now_ms - refill_ms_) / 100u : 0;
  if (add) {
    const uint32_t t = (uint32_t)tokens_ + add;
    tokens_ = (uint8_t)(t > 8u ? 8u : t);
    refill_ms_ = now_ms;
  } else if (!refill_ms_) {
    refill_ms_ = now_ms;
  }
  if (!tokens_) return false; /* пропущенный кусок получатель запросит по ACK */
  tokens_--;
  Slot &slot = slots_[at_++ % 32];
  slot.key = key;
  slot.ms = now_ms;
  slot.used = true;
  ++forwarded_;
  return true;
}
