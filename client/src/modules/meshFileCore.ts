/**
 * Большие файлы по kMesh — чистое ядро протокола (без RN/транспорта):
 * профили по транспорту, нарезка на чанки, окно отправителя с ACK-битовой
 * картой, сериализация resume-состояния. Транспорт (meshHttp) подключает
 * meshFile.ts; та же семантика окна — в firmware/klinto_transfer.* (native-путь)
 * и в Hub (meshFileWindowBitmap в routes/kmeshV1.ts).
 *
 * Числа от фактических констант стека:
 *  - пакет MeshPacket: payload <= 200 байт (KL_MAX_PAYLOAD), сегмент KS: 192;
 *  - запрос туннеля: payload <= 6 КБ до deflate (meshHttp sendOnce) — чанк
 *    едет base64 в JSON: ESP-NOW 3072 байта сырого шифртекста (~4.1 КБ b64,
 *    ~23 сегмента KS), LoRa 192 байта (~256 b64, 3 сегмента);
 *  - LoRa duty-cycle: бюджет 6000 мс/мин на узел (KL_LORA_AIRTIME_MS_PER_MIN),
 *    кадр 240 байт на SF7/BW250 ≈ 190 мс воздуха — отсюда кап 256 КиБ и окно 2;
 *  - ESP-NOW: туннель держит 2 запроса в эфире (MAX_IN_FLIGHT в meshHttp),
 *    окно отправителя 8 перекрывает RTT шлюзного poll/downlink (~0.7-5 c).
 */

export type MeshFileTransport = 'espnow' | 'lora';

export interface MeshFileProfile {
  transport: MeshFileTransport;
  /** Сырых байт шифртекста в одном mesh-file-part. */
  chunkSize: number;
  /** Сколько чанков отправитель держит без ACK ( selective repeat window). */
  window: number;
  /** Сколько ждать ACK по чанку до повторной отправки. */
  ackTimeoutMs: number;
  /** Попыток на чанк до честной ошибки (состояние в kv сохраняется для resume). */
  maxAttemptsPerChunk: number;
  /** Жёсткий кап размера для профиля (LoRa — по duty-cycle). */
  maxBytes: number;
}

export const MESH_FILE_MAX_BYTES = 50 * 1024 * 1024;
export const MESH_FILE_LORA_MAX_BYTES = 256 * 1024;
export const MESH_FILE_WINDOW_BITS = 256;

export const MESH_FILE_PROFILES: Record<MeshFileTransport, MeshFileProfile> = {
  espnow: {
    transport: 'espnow', chunkSize: 3072, window: 8, ackTimeoutMs: 90_000,
    maxAttemptsPerChunk: 6, maxBytes: MESH_FILE_MAX_BYTES,
  },
  lora: {
    transport: 'lora', chunkSize: 192, window: 2, ackTimeoutMs: 240_000,
    maxAttemptsPerChunk: 8, maxBytes: MESH_FILE_LORA_MAX_BYTES,
  },
};

/** Профиль по состоянию канала модуля (INFO: gi/lp из meshLinkState). Неизвестно — консервативный LoRa. */
export function meshFileProfileFromLink(
  link: { gwIface: number; loraPath?: boolean } | null,
  override?: MeshFileTransport,
): MeshFileProfile {
  if (override) return MESH_FILE_PROFILES[override];
  if (link && ((link.gwIface === 0 && !link.loraPath) || link.gwIface === 254)) {
    return MESH_FILE_PROFILES.espnow;
  }
  return MESH_FILE_PROFILES.lora;
}

export function meshFileTotalChunks(sizeBytes: number, chunkSize: number): number {
  if (!sizeBytes || !chunkSize) return 0;
  return Math.ceil(sizeBytes / chunkSize);
}

/** Длина конкретного чанка (последний может быть короче). */
export function meshFileChunkLength(sizeBytes: number, chunkSize: number, totalChunks: number, seq: number): number {
  if (seq < 0 || seq >= totalChunks) return 0;
  return seq < totalChunks - 1 ? chunkSize : sizeBytes - seq * chunkSize;
}

/* ------------------------------------------------------------ биткарты --- */

export function bitsCreate(totalChunks: number): Uint8Array {
  return new Uint8Array(Math.ceil(Math.max(0, totalChunks) / 8));
}

export function bitGet(bits: Uint8Array, i: number): boolean {
  return i >= 0 && i < bits.length * 8 && Boolean(bits[i >> 3]! & (1 << (i & 7)));
}

export function bitSet(bits: Uint8Array, i: number): void {
  if (i >= 0 && i < bits.length * 8) bits[i >> 3] |= 1 << (i & 7);
}

export function bitCount(bits: Uint8Array, totalChunks: number): number {
  let n = 0;
  const lim = Math.min(totalChunks, bits.length * 8);
  for (let i = 0; i < lim; i += 1) if (bitGet(bits, i)) n += 1;
  return n;
}

/** Низший seq, которого нет в биткарте (= window_start у Hub). */
export function bitsLowestMissing(bits: Uint8Array, totalChunks: number): number {
  let i = 0;
  while (i < totalChunks && bitGet(bits, i)) i += 1;
  return i;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = String(hex || '').replace(/[^0-9a-fA-F]/g, '');
  const out = new Uint8Array(Math.floor(clean.length / 2));
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function bitsToHex(bits: Uint8Array): string {
  return bytesToHex(bits);
}

export function bitsFromHex(hex: string, totalChunks: number): Uint8Array {
  const bits = bitsCreate(totalChunks);
  const src = hexToBytes(hex);
  bits.set(src.subarray(0, bits.length));
  return bits;
}

/** Применить ACK-биткарту Hub: бит i окна = чанк windowStart+i получен. */
export function bitsApplyAck(bits: Uint8Array, totalChunks: number, windowStart: number, bitmapHex: string): void {
  const bm = hexToBytes(bitmapHex);
  const lim = Math.min(MESH_FILE_WINDOW_BITS, bm.length * 8);
  for (let i = 0; i < lim; i += 1) {
    const seq = windowStart + i;
    if (seq >= totalChunks) break;
    if (bm[i >> 3]! & (1 << (i & 7))) bitSet(bits, seq);
  }
}

/* -------------------------------------------------------- окно sender ---- */

export interface MeshFileSenderState {
  totalChunks: number;
  window: number;
  acked: Uint8Array;
  inflight: Map<number, number>; // seq -> sentAt(ms)
  attempts: Map<number, number>;
}

/**
 * Selective-repeat отправитель: выдаёт seq'и внутри окна от низшего
 * неподтверждённого; ACK двигает окно, недостающие в окне повторяются,
 * подтверждённые — никогда. Состояние acked сериализуется в kv (resume).
 */
export class MeshFileWindowSender {
  state: MeshFileSenderState;

  constructor(totalChunks: number, window: number, acked?: Uint8Array) {
    this.state = {
      totalChunks: Math.max(0, Math.floor(totalChunks)),
      window: Math.max(1, Math.floor(window) || 1),
      acked: acked ?? bitsCreate(totalChunks),
      inflight: new Map(),
      attempts: new Map(),
    };
  }

  get totalChunks(): number { return this.state.totalChunks; }
  get window(): number { return this.state.window; }
  get base(): number { return bitsLowestMissing(this.state.acked, this.state.totalChunks); }
  get done(): boolean { return this.state.totalChunks > 0 && this.base >= this.state.totalChunks; }
  received(): number { return bitCount(this.state.acked, this.state.totalChunks); }
  progress(sizeBytes: number): number {
    // Грубая оценка по чанкам: последний может быть короче — для UI достаточно.
    return this.state.totalChunks ? this.received() / this.state.totalChunks : 0;
  }

  /** Следующая порция seq для отправки (пусто — окно заполнено неподтверждёнными). */
  takeBatch(now: number): number[] {
    const { totalChunks, window, acked, inflight } = this.state;
    const out: number[] = [];
    if (!totalChunks || this.done) return out;
    const end = Math.min(totalChunks, this.base + window);
    for (let seq = this.base; seq < end && inflight.size < window; seq += 1) {
      if (bitGet(acked, seq) || inflight.has(seq)) continue;
      inflight.set(seq, now);
      this.state.attempts.set(seq, (this.state.attempts.get(seq) ?? 0) + 1);
      out.push(seq);
    }
    return out;
  }

  /** Чанк подтверждён (ответ part или бит в ACK-окне). */
  ackSeq(seq: number): void {
    bitSet(this.state.acked, seq);
    this.state.inflight.delete(seq);
  }

  ackWindow(windowStart: number, bitmapHex: string): void {
    bitsApplyAck(this.state.acked, this.state.totalChunks, windowStart, bitmapHex);
    for (const seq of Array.from(this.state.inflight.keys())) {
      if (bitGet(this.state.acked, seq)) this.state.inflight.delete(seq);
    }
  }

  /** Снять in-flight по таймауту ACK. Возвращает освобождённые seq (повторить). */
  expire(now: number, timeoutMs: number): number[] {
    const out: number[] = [];
    for (const [seq, at] of this.state.inflight) {
      if (now - at >= timeoutMs) {
        this.state.inflight.delete(seq);
        out.push(seq);
      }
    }
    return out.sort((a, b) => a - b);
  }

  fail(seq: number): void {
    this.state.inflight.delete(seq);
  }

  attemptsOf(seq: number): number {
    return this.state.attempts.get(seq) ?? 0;
  }

  /** Первый seq, исчерпавший попытки (null — все в пределах). */
  exhausted(maxAttempts: number): number | null {
    for (const [seq, n] of this.state.attempts) {
      if (n > maxAttempts && !bitGet(this.state.acked, seq)) return seq;
    }
    return null;
  }

  serialize(): { totalChunks: number; window: number; ackedHex: string; received: number } {
    return {
      totalChunks: this.state.totalChunks,
      window: this.state.window,
      ackedHex: bitsToHex(this.state.acked),
      received: this.received(),
    };
  }

  static restore(data: { totalChunks: number; window: number; ackedHex: string } | null | undefined): MeshFileWindowSender | null {
    if (!data || !Number.isInteger(data.totalChunks) || data.totalChunks <= 0) return null;
    return new MeshFileWindowSender(data.totalChunks, data.window, bitsFromHex(data.ackedHex ?? '', data.totalChunks));
  }
}

/** Resume-состояние на телефоне (kv): сверяется по sha256 шифртекста при возобновлении. */
export interface MeshFileResumeState {
  transferId: string;
  chatId: string;
  sha256: string;
  sizeBytes: number;
  chunkSize: number;
  totalChunks: number;
  ackedHex: string;
  updatedAt: number;
}

export function meshFileResumeMatches(a: MeshFileResumeState | null, b: Omit<MeshFileResumeState, 'ackedHex' | 'updatedAt'>): boolean {
  return Boolean(a && a.transferId === b.transferId && a.chatId === b.chatId && a.sha256 === b.sha256
    && a.sizeBytes === b.sizeBytes && a.chunkSize === b.chunkSize && a.totalChunks === b.totalChunks);
}
