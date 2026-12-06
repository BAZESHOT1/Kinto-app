package expo.modules.klintocodec2;

import java.nio.ByteBuffer;

/** JNI-вход в libklintocodec2.so. */
final class Kc2Native {
  static {
    System.loadLibrary("klintocodec2");
  }

  private Kc2Native() {}

  static native int create(int mode);

  static native int samplesPerFrame(int handle);

  static native int bytesPerFrame(int handle);

  static native int encode(int handle, ByteBuffer pcm, int pcmBytes, ByteBuffer out, int outBytes);

  static native int decode(int handle, ByteBuffer bits, int bitsBytes, ByteBuffer out, int outBytes);

  static native void destroy(int handle);

  static native int opusCreate(int bitrate);

  static native int opusEncode(int handle, ByteBuffer pcm, int pcmBytes, ByteBuffer out, int outBytes);

  static native int opusDecode(int handle, ByteBuffer bits, int bitsBytes, ByteBuffer out, int outBytes);

  static native void opusDestroy(int handle);
}
