#ifndef KC2_H
#define KC2_H
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Возвращает дескриптор (1..16) или 0. mode — номер режима Codec2 (0 = 3200, 5 = 1200, 8 = 700C). */
int kc2_create(int mode);
int kc2_samples_per_frame(int handle);
int kc2_bytes_per_frame(int handle);
/* Обрабатывают столько целых кадров, сколько помещается в оба буфера; возвращают число кадров. */
int kc2_encode(int handle, const int16_t *pcm, int pcm_samples, uint8_t *out, int out_len);
int kc2_decode(int handle, const uint8_t *bits, int bits_len, int16_t *out, int out_samples);
void kc2_destroy(int handle);

#ifdef __cplusplus
}
#endif
#endif
