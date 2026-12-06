#include "kop.h"
#include <stddef.h>
#include "opus.h"

#define KOP_SLOTS 8
#define KOP_SAMPLES 640

static struct {
  OpusEncoder *enc;
  OpusDecoder *dec;
  int bytes;
} slots[KOP_SLOTS];

int kop_create(int bitrate) {
  for (int i = 0; i < KOP_SLOTS; ++i) {
    if (slots[i].enc) continue;
    int e1 = 0, e2 = 0;
    OpusEncoder *enc = opus_encoder_create(16000, 1, OPUS_APPLICATION_VOIP, &e1);
    OpusDecoder *dec = opus_decoder_create(16000, 1, &e2);
    if (!enc || !dec || e1 != OPUS_OK || e2 != OPUS_OK) {
      if (enc) opus_encoder_destroy(enc);
      if (dec) opus_decoder_destroy(dec);
      return 0;
    }
    opus_encoder_ctl(enc, OPUS_SET_BITRATE(bitrate));
    opus_encoder_ctl(enc, OPUS_SET_VBR(0));
    opus_encoder_ctl(enc, OPUS_SET_COMPLEXITY(5));
    opus_encoder_ctl(enc, OPUS_SET_SIGNAL(OPUS_SIGNAL_VOICE));
    slots[i].enc = enc;
    slots[i].dec = dec;
    slots[i].bytes = bitrate / 200;
    return i + 1;
  }
  return 0;
}

static int valid(int h) { return h >= 1 && h <= KOP_SLOTS && slots[h - 1].enc; }

int kop_encode(int h, const int16_t *pcm, int pcm_samples, uint8_t *out, int out_len) {
  if (!valid(h) || !pcm || !out || pcm_samples < KOP_SAMPLES || out_len < slots[h - 1].bytes) return -1;
  return (int)opus_encode(slots[h - 1].enc, pcm, KOP_SAMPLES, out, slots[h - 1].bytes);
}

int kop_decode(int h, const uint8_t *bits, int bits_len, int16_t *out, int out_samples) {
  if (!valid(h) || !bits || !out || bits_len <= 0 || out_samples < KOP_SAMPLES) return -1;
  return opus_decode(slots[h - 1].dec, bits, bits_len, out, out_samples, 0);
}

void kop_destroy(int h) {
  if (!valid(h)) return;
  opus_encoder_destroy(slots[h - 1].enc);
  opus_decoder_destroy(slots[h - 1].dec);
  slots[h - 1].enc = NULL;
  slots[h - 1].dec = NULL;
}
