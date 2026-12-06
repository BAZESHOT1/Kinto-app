#include <jni.h>
#include "kc2.h"
#include "kop.h"

#define KC2_FN(name) Java_expo_modules_klintocodec2_Kc2Native_##name

JNIEXPORT jint JNICALL KC2_FN(create)(JNIEnv *env, jclass cls, jint mode) { return kc2_create(mode); }
JNIEXPORT jint JNICALL KC2_FN(samplesPerFrame)(JNIEnv *env, jclass cls, jint h) { return kc2_samples_per_frame(h); }
JNIEXPORT jint JNICALL KC2_FN(bytesPerFrame)(JNIEnv *env, jclass cls, jint h) { return kc2_bytes_per_frame(h); }

JNIEXPORT jint JNICALL KC2_FN(encode)(JNIEnv *env, jclass cls, jint h, jobject pcm, jint pcmBytes, jobject out, jint outBytes) {
  const int16_t *p = (const int16_t *)(*env)->GetDirectBufferAddress(env, pcm);
  uint8_t *o = (uint8_t *)(*env)->GetDirectBufferAddress(env, out);
  return kc2_encode(h, p, pcmBytes / 2, o, outBytes);
}

JNIEXPORT jint JNICALL KC2_FN(decode)(JNIEnv *env, jclass cls, jint h, jobject bits, jint bitsBytes, jobject out, jint outBytes) {
  const uint8_t *b = (const uint8_t *)(*env)->GetDirectBufferAddress(env, bits);
  int16_t *o = (int16_t *)(*env)->GetDirectBufferAddress(env, out);
  return kc2_decode(h, b, bitsBytes, o, outBytes / 2);
}

JNIEXPORT void JNICALL KC2_FN(destroy)(JNIEnv *env, jclass cls, jint h) { kc2_destroy(h); }

#define KOP_FN(name) Java_expo_modules_klintocodec2_Kc2Native_##name

JNIEXPORT jint JNICALL KOP_FN(opusCreate)(JNIEnv *env, jclass cls, jint bitrate) { return kop_create(bitrate); }

JNIEXPORT jint JNICALL KOP_FN(opusEncode)(JNIEnv *env, jclass cls, jint h, jobject pcm, jint pcmBytes, jobject out, jint outBytes) {
  const int16_t *p = (const int16_t *)(*env)->GetDirectBufferAddress(env, pcm);
  uint8_t *o = (uint8_t *)(*env)->GetDirectBufferAddress(env, out);
  return kop_encode(h, p, pcmBytes / 2, o, outBytes);
}

JNIEXPORT jint JNICALL KOP_FN(opusDecode)(JNIEnv *env, jclass cls, jint h, jobject bits, jint bitsBytes, jobject out, jint outBytes) {
  const uint8_t *b = (const uint8_t *)(*env)->GetDirectBufferAddress(env, bits);
  int16_t *o = (int16_t *)(*env)->GetDirectBufferAddress(env, out);
  return kop_decode(h, b, bitsBytes, o, outBytes / 2);
}

JNIEXPORT void JNICALL KOP_FN(opusDestroy)(JNIEnv *env, jclass cls, jint h) { kop_destroy(h); }

