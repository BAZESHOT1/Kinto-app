/**
 * Обработка голоса для kMesh вокруг кодеков: понижение частоты, срез низкочастотного гула,
 * усиление без обрезания пиков и расписание воспроизведения пакетов, приходящих по радио неравномерно.
 * Чистые функции без платформенных зависимостей.
 */

/** Понижение частоты в целое число раз: фильтр нижних частот (sinc с окном Хэмминга) и каждый factor-й отсчёт. */
export function createDecimator(factor: number, inRate: number, cutoffHz: number): (input: ArrayLike<number>) => Float32Array {
  const TAPS = 16 * factor;
  const fc = cutoffHz / inRate;
  const h = new Float32Array(TAPS);
  let sum = 0;
  for (let i = 0; i < TAPS; i += 1) {
    const x = i - (TAPS - 1) / 2;
    const sinc = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
    h[i] = sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (TAPS - 1)));
    sum += h[i];
  }
  for (let i = 0; i < TAPS; i += 1) h[i] /= sum;
  let hist = new Float32Array(TAPS - 1);
  let phase = 0;
  return (input) => {
    const buf = new Float32Array(hist.length + input.length);
    buf.set(hist, 0);
    buf.set(input, hist.length);
    const out = new Float32Array(Math.max(0, Math.ceil((input.length - phase) / factor)));
    let n = 0;
    let at = phase;
    for (; at < input.length; at += factor) {
      let acc = 0;
      for (let k = 0; k < TAPS; k += 1) acc += buf[at + k] * h[k];
      out[n++] = acc;
    }
    phase = at - input.length;
    hist = buf.slice(buf.length - (TAPS - 1));
    return out.subarray(0, n);
  };
}

const TARGET_RMS = 2500;
const MAX_GAIN = 4;
const PEAK_LIMIT = 29000;
/** Тише этого — фон: усиление по нему не подстраивается. */
const SPEECH_RMS = 120;

/**
 * Подготовка кадра 16 кГц перед кодированием (на месте): срез ниже ~100 Гц и плавное усиление,
 * которое никогда не обрезает пики (обрезанная речь в Codec2 превращается в хрип и хлопки).
 */
export function createVoiceLeveler(): (pcm: Int16Array) => void {
  const R = 0.962;
  let x1 = 0;
  let y1 = 0;
  let want = 1;
  let applied = 1;
  return (pcm) => {
    if (!pcm.length) return;
    const f = new Float32Array(pcm.length);
    let sum = 0;
    let peak = 1;
    for (let i = 0; i < pcm.length; i += 1) {
      const y = pcm[i] - x1 + R * y1;
      x1 = pcm[i];
      y1 = y;
      f[i] = y;
      sum += y * y;
      peak = Math.max(peak, Math.abs(y));
    }
    const rms = Math.sqrt(sum / pcm.length);
    if (rms >= SPEECH_RMS) want = want * 0.9 + Math.max(0.5, Math.min(MAX_GAIN, TARGET_RMS / rms)) * 0.1;
    const limit = PEAK_LIMIT / peak;
    const to = Math.min(want, limit);
    // Ослабление — сразу на весь кадр, рост усиления — плавно.
    const from = Math.min(applied, limit);
    for (let i = 0; i < pcm.length; i += 1) {
      const g = from + ((to - from) * (i + 1)) / pcm.length;
      pcm[i] = Math.max(-32768, Math.min(32767, Math.round(f[i] * g)));
    }
    applied = to;
  };
}

/**
 * Расписание воспроизведения по номерам кадров отправителя: запас на неравномерную доставку, повторы
 * отбрасываются, переставленные местами пакеты встают на свои места, а после паузы речи отсчёт начинается заново.
 */
export function createPlayout(frameSec: number, startCushion = 0.4) {
  let cushion = startCushion;
  let anchorAt = 0;
  let anchorIdx = -1;
  let endIdx = 0;
  let endAt = 0;
  const seen: number[] = [];
  return {
    get cushion() {
      return cushion;
    },
    /** Запас медленно возвращается к начальному, пока поток не опаздывает. */
    relax() {
      cushion = Math.max(startCushion, cushion - 0.1);
    },
    /** Отправитель сменил кодек: длина кадра другая, отсчёт начинается заново — после уже поставленного в очередь. */
    setFrameSec(sec: number) {
      if (sec === frameSec) return;
      frameSec = sec;
      anchorIdx = -1;
    },
    /** Время начала пакета по часам вывода или null — пакет не нужен (повтор или безнадёжно опоздал). */
    place(frameIdx: number, frames: number, now: number): number | null {
      if (seen.includes(frameIdx)) return null;
      seen.push(frameIdx);
      if (seen.length > 64) seen.shift();
      // Номера начались заново: собеседник переподключился.
      if (anchorIdx >= 0 && frameIdx + 1500 < endIdx) anchorIdx = -1;
      const pause = anchorIdx < 0 || frameIdx - endIdx > 1 / frameSec;
      let at = anchorAt + (frameIdx - anchorIdx) * frameSec;
      if (!pause && at < now + 0.02) {
        if (frameIdx < endIdx) return null;
        // Поток опаздывает сильнее запаса — запас растёт.
        cushion = Math.min(1.6, cushion + 0.2);
      }
      if (pause || at < now + 0.02 || at > now + cushion + 4) {
        at = Math.max(now + cushion, endAt);
        anchorAt = at;
        anchorIdx = frameIdx;
        endIdx = frameIdx;
      }
      if (frameIdx + frames > endIdx) {
        endIdx = frameIdx + frames;
        endAt = at + frames * frameSec;
      }
      return at;
    },
  };
}
