/* Тонкая обёртка над Codec2 (drowe67/codec2 1.2.0, LGPL-2.1, см. codec2/COPYING) для мобильного модуля. */
#include <stdlib.h>
#include "kc2.h"
#include "codec2/codec2.h"

#define KC2_SLOTS 16

static struct CODEC2 *kc2_slot[KC2_SLOTS];

static struct CODEC2 *kc2_get(int h) {
  return (h >= 1 && h <= KC2_SLOTS) ? kc2_slot[h - 1] : NULL;
}

int kc2_create(int mode) {
  for (int i = 0; i < KC2_SLOTS; ++i) {
    if (kc2_slot[i]) continue;
    kc2_slot[i] = codec2_create(mode);
    return kc2_slot[i] ? i + 1 : 0;
  }
  return 0;
}

int kc2_samples_per_frame(int h) {
  struct CODEC2 *c = kc2_get(h);
  return c ? codec2_samples_per_frame(c) : 0;
}

int kc2_bytes_per_frame(int h) {
  struct CODEC2 *c = kc2_get(h);
  return c ? codec2_bytes_per_frame(c) : 0;
}

int kc2_encode(int h, const int16_t *pcm, int pcm_samples, uint8_t *out, int out_len) {
  struct CODEC2 *c = kc2_get(h);
  if (!c || !pcm || !out) return 0;
  const int spf = codec2_samples_per_frame(c);
  const int bpf = codec2_bytes_per_frame(c);
  int n = 0;
  while ((n + 1) * spf <= pcm_samples && (n + 1) * bpf <= out_len) {
    codec2_encode(c, out + n * bpf, (short *)(pcm + n * spf));
    ++n;
  }
  return n;
}

int kc2_decode(int h, const uint8_t *bits, int bits_len, int16_t *out, int out_samples) {
  struct CODEC2 *c = kc2_get(h);
  if (!c || !bits || !out) return 0;
  const int spf = codec2_samples_per_frame(c);
  const int bpf = codec2_bytes_per_frame(c);
  int n = 0;
  while ((n + 1) * bpf <= bits_len && (n + 1) * spf <= out_samples) {
    codec2_decode(c, (short *)(out + n * spf), (unsigned char *)(bits + n * bpf));
    ++n;
  }
  return n;
}

void kc2_destroy(int h) {
  struct CODEC2 *c = kc2_get(h);
  if (!c) return;
  codec2_destroy(c);
  kc2_slot[h - 1] = NULL;
}
