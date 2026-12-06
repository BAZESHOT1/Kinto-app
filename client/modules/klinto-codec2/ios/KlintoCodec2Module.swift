import ExpoModulesCore

/** Нативный Codec2 для звонков через kMesh: на JavaScript телефон не успевал обрабатывать голос в реальном времени. */
public class KlintoCodec2Module: Module {
  public func definition() -> ModuleDefinition {
    Name("KlintoCodec2")

    Function("create") { (mode: Int) -> Int in Int(kc2_create(Int32(mode))) }
    Function("samplesPerFrame") { (handle: Int) -> Int in Int(kc2_samples_per_frame(Int32(handle))) }
    Function("bytesPerFrame") { (handle: Int) -> Int in Int(kc2_bytes_per_frame(Int32(handle))) }

    // Буферы передаются из JS без копирования (смещение в ArrayBuffer у них нулевое).
    Function("encode") { (handle: Int, pcm: TypedArray, out: TypedArray) -> Int in
      Int(kc2_encode(Int32(handle),
                     pcm.rawPointer.assumingMemoryBound(to: Int16.self), Int32(pcm.byteLength / 2),
                     out.rawPointer.assumingMemoryBound(to: UInt8.self), Int32(out.byteLength)))
    }
    Function("decode") { (handle: Int, bits: TypedArray, out: TypedArray) -> Int in
      Int(kc2_decode(Int32(handle),
                     bits.rawPointer.assumingMemoryBound(to: UInt8.self), Int32(bits.byteLength),
                     out.rawPointer.assumingMemoryBound(to: Int16.self), Int32(out.byteLength / 2)))
    }
    Function("destroy") { (handle: Int) in kc2_destroy(Int32(handle)) }

    Function("opusCreate") { (bitrate: Int) -> Int in Int(kop_create(Int32(bitrate))) }
    Function("opusEncode") { (handle: Int, pcm: TypedArray, out: TypedArray) -> Int in
      Int(kop_encode(Int32(handle),
                     pcm.rawPointer.assumingMemoryBound(to: Int16.self), Int32(pcm.byteLength / 2),
                     out.rawPointer.assumingMemoryBound(to: UInt8.self), Int32(out.byteLength)))
    }
    Function("opusDecode") { (handle: Int, bits: TypedArray, out: TypedArray) -> Int in
      Int(kop_decode(Int32(handle),
                     bits.rawPointer.assumingMemoryBound(to: UInt8.self), Int32(bits.byteLength),
                     out.rawPointer.assumingMemoryBound(to: Int16.self), Int32(out.byteLength / 2)))
    }
    Function("opusDestroy") { (handle: Int) in kop_destroy(Int32(handle)) }
  }
}
