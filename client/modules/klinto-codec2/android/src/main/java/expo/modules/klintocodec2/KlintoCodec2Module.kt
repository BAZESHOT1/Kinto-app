package expo.modules.klintocodec2

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.typedarray.TypedArray

/** Нативный Codec2 для звонков через kMesh: на JavaScript телефон не успевал обрабатывать голос в реальном времени. */
class KlintoCodec2Module : Module() {
  override fun definition() = ModuleDefinition {
    Name("KlintoCodec2")

    Function("create") { mode: Int -> Kc2Native.create(mode) }
    Function("samplesPerFrame") { handle: Int -> Kc2Native.samplesPerFrame(handle) }
    Function("bytesPerFrame") { handle: Int -> Kc2Native.bytesPerFrame(handle) }

    // Буферы передаются из JS без копирования (смещение в ArrayBuffer у них нулевое).
    Function("encode") { handle: Int, pcm: TypedArray, out: TypedArray ->
      Kc2Native.encode(handle, pcm.toDirectBuffer(), pcm.byteLength, out.toDirectBuffer(), out.byteLength)
    }
    Function("decode") { handle: Int, bits: TypedArray, out: TypedArray ->
      Kc2Native.decode(handle, bits.toDirectBuffer(), bits.byteLength, out.toDirectBuffer(), out.byteLength)
    }
    Function("destroy") { handle: Int ->
      Kc2Native.destroy(handle)
    }

    Function("opusCreate") { bitrate: Int -> Kc2Native.opusCreate(bitrate) }
    Function("opusEncode") { handle: Int, pcm: TypedArray, out: TypedArray ->
      Kc2Native.opusEncode(handle, pcm.toDirectBuffer(), pcm.byteLength, out.toDirectBuffer(), out.byteLength)
    }
    Function("opusDecode") { handle: Int, bits: TypedArray, out: TypedArray ->
      Kc2Native.opusDecode(handle, bits.toDirectBuffer(), bits.byteLength, out.toDirectBuffer(), out.byteLength)
    }
    Function("opusDestroy") { handle: Int ->
      Kc2Native.opusDestroy(handle)
    }
  }
}
