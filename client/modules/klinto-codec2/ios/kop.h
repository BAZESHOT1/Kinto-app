#ifndef KOP_H
#define KOP_H
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Opus 16 кГц моно, кадр 40 мс (640 отсчётов), постоянный битрейт. Возвращает дескриптор (1..8) или 0. */
int kop_create(int bitrate);
/* Один кадр; возвращает число байт или отрицательный код ошибки. */
int kop_encode(int handle, const int16_t *pcm, int pcm_samples, uint8_t *out, int out_len);
/* Один кадр; возвращает число отсчётов или отрицательный код ошибки. */
int kop_decode(int handle, const uint8_t *bits, int bits_len, int16_t *out, int out_samples);
void kop_destroy(int handle);

#ifdef __cplusplus
}
#endif
#endif
