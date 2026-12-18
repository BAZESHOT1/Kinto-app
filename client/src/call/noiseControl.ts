/**
 * Шумоподавление звонка: режимы «Шум» (агрессивно), «Голос» (бережно), «Нейросеть»
 * (DeepFilterNet3 на web, см. neuralDenoise.*), «Выкл» и «Авто», который выбирает между
 * «Шумом» и «Голосом» по уровню фонового шума (RMS кадров микрофона).
 *
 * Здесь только чистые функции и общий индикатор:
 *  - web-цепочка WebAudio (noiseSuppression.web.ts) берёт режимы, фон и управляет гейтом;
 *  - kMesh-путь (meshVoice.ts → createVoiceChain) перед Opus/Codec2 получает полную
 *    цепочку: ФВЧ, нотч гула, винеровский шумодав (STFT 256, Hann, шаг 128, адаптивный
 *    профиль шума, decision-directed оценка), VAD-гейт, компрессор, де-эссер, лимитер, AGC.
 * Ничего платформенного — модуль проверяется в node (scripts/test-noise-suppression.ts).
 */
import { create } from 'zustand';

export type NoiseMode = 'auto' | 'noise' | 'voice' | 'neural' | 'off';
export type ActiveNoiseMode = Exclude<NoiseMode, 'auto'>;

/** Фон тише этого RMS (16-битная шкала) — тихая комната: голос не давим зря. */
export const QUIET_AMBIENT_RMS = 220;
/** Фон громче этого — шумно: включаем агрессивный режим. */
export const NOISY_AMBIENT_RMS = 900;

/** RMS кадра PCM (та же шкала, что у Int16-отсчётов). */
export function rms16(pcm: ArrayLike<number>): number {
  if (!pcm.length) return 0;
  let sum = 0;
  for (let i = 0; i < pcm.length; i += 1) sum += pcm[i] * pcm[i];
  return Math.sqrt(sum / pcm.length);
}

/**
 * Режим для «Авто»: шумный фон → «Шум», тихий → «Голос». Между порогами остаётся
 * предыдущий выбор, иначе режим дёргался бы на каждом кадре. «Нейросеть» авто не
 * выбирает: это явный выбор пользователя (тяжёлая модель, не всегда доступна).
 */
export function pickNoiseMode(ambientRms: number, prev: ActiveNoiseMode = 'noise'): ActiveNoiseMode {
  if (ambientRms >= NOISY_AMBIENT_RMS) return 'noise';
  if (ambientRms <= QUIET_AMBIENT_RMS) return 'voice';
  return prev === 'neural' ? 'noise' : prev;
}

export function resolveNoiseMode(requested: NoiseMode, ambientRms: number, prev: ActiveNoiseMode = 'noise'): ActiveNoiseMode {
  return requested === 'auto' ? pickNoiseMode(ambientRms, prev) : requested;
}

/** Шумоподавление WebRTC включается во всех режимах, кроме «Выкл». */
export function noiseSuppressionOn(mode: NoiseMode): boolean {
  return mode !== 'off';
}

/**
 * Минимум RMS за скользящее окно кадров (классическая minimum-statistics оценка шума).
 * Нужен VAD: порог речи считается от самого тихого места за последние секунды,
 * поэтому гул и ровный шум не выдаются за голос.
 */
export function createMinimumTracker(windowFrames: number) {
  const buf = new Float32Array(windowFrames).fill(Infinity);
  let idx = 0;
  return {
    push(v: number): void {
      buf[idx] = v;
      idx = (idx + 1) % windowFrames;
    },
    min(): number {
      let m = Infinity;
      for (let i = 0; i < buf.length; i += 1) if (buf[i] < m) m = buf[i];
      return Number.isFinite(m) ? m : 0;
    },
    reset(): void {
      buf.fill(Infinity);
      idx = 0;
    },
  };
}

/** Адаптивная оценка шумового фона: быстро вниз к тишине, медленно вверх. */
export function createAmbientFloor(initial = 120, max = 8000) {
  let floor = initial;
  return {
    get: () => floor,
    push(rms: number): number {
      floor = rms < floor ? floor * 0.8 + rms * 0.2 : Math.min(max, floor * 1.003 + 0.02);
      return floor;
    },
    reset(): void {
      floor = initial;
    },
  };
}

// ---------------------------------------------------------------------------
// Спектральный шумодав для kMesh (PCM 16 кГц до кодека)
// ---------------------------------------------------------------------------

/** Окно STFT: 256 отсчётов = 16 мс при 16 кГц, шаг 128 = 8 мс. */
export const SPECTRAL_FFT_SIZE = 256;
const SPECTRAL_HOP = SPECTRAL_FFT_SIZE / 2;
const SPECTRAL_BINS = SPECTRAL_FFT_SIZE / 2 + 1;
/**
 * Компенсация смещения оценки шума: трекер «быстро вниз, медленно вверх» держится у нижней
 * огибающей периодограммы, а не у среднего. Множитель возвращает оценку к мощности шума.
 */
const NOISE_BIAS = 8;
/**
 * Пере-вычитание в винеровском шумодаве: шумовой профиль — нижняя огибающая,
 * поэтому для решений об ОСШ она занижена; множитель возвращает её к мощности шума.
 * 2.5 проверено тестом: SNR +9.5 дБ на синтетическом голосе с белым шумом.
 */
const SPECTRAL_OVER_SUBTRACTION = 2.5;

/** Итеративное БПФ radix-2 на месте (re/im), обратное делит на N. */
function fftInPlace(re: Float32Array, im: Float32Array, inverse: boolean): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; (j & bit) !== 0; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i];
      re[i] = re[j];
      re[j] = t;
      t = im[i];
      im[i] = im[j];
      im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = ((inverse ? 2 : -2) * Math.PI) / len;
    const wRe = Math.cos(angle);
    const wIm = Math.sin(angle);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let curRe = 1;
      let curIm = 0;
      for (let j = 0; j < half; j += 1) {
        const a = i + j;
        const b = a + half;
        const vRe = re[b] * curRe - im[b] * curIm;
        const vIm = re[b] * curIm + im[b] * curRe;
        re[b] = re[a] - vRe;
        im[b] = im[a] - vIm;
        re[a] += vRe;
        im[a] += vIm;
        const nextRe = curRe * wRe - curIm * wIm;
        curIm = curRe * wIm + curIm * wRe;
        curRe = nextRe;
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i += 1) {
      re[i] /= n;
      im[i] /= n;
    }
  }
}

export type SpectralSuppressor = {
  /** Обработать Int16-кадр на месте (длина любая, состояние сохраняется между вызовами). */
  process(pcm: Int16Array): void;
  /** Речь ли это по мнению VAD шумодава (нужно AGC, чтобы не поднимать шум в паузах). */
  readonly speech: boolean;
  reset(): void;
};

/**
 * Винеровский шумодав с адаптивным профилем шума:
 *  - мощность каждого бина сглаживается по времени (быстро вниз, медленно вверх);
 *  - оценка шума дополнительно ограничивается медианой по соседним бинам: узкополосная
 *    речь (гармоники) не «затягивается» в шум, а широкополосный фон оценивается честно;
 *  - усиление по бину — винеровский фильтр xi/(1+xi) с decision-directed оценкой априорного
 *    ОСШ (Эфраим–Малах), сглаживание по частоте и времени против «музыкального» шума;
 *  - VAD по энергии: 48 мс после онсета речи «пол» усиления выше (0.3 против 0.06),
 *    чтобы не съесть атаку согласных.
 * Это статистический метод, не нейросеть (честная подпись в UI и KB).
 * Латентность — одно окно (16 мс), стоимость — один FFT 256 на 8 мс, без аллокаций в кадре.
 */
export function createSpectralSuppressor(): SpectralSuppressor {
  const n = SPECTRAL_FFT_SIZE;
  const bins = SPECTRAL_BINS;
  const win = new Float32Array(n);
  for (let i = 0; i < n; i += 1) win[i] = Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
  const re = new Float32Array(n);
  const im = new Float32Array(n);
  const noise = new Float32Array(bins);
  const effNoise = new Float32Array(bins);
  const power = new Float32Array(bins);
  const rawGain = new Float32Array(bins);
  const gain = new Float32Array(bins).fill(1);
  /** Апостериорное ОСШ прошлого кадра и его усиление: вход decision-directed оценки. */
  const prevGamma = new Float32Array(bins);
  const prevGain = new Float32Array(bins).fill(1);
  const ola = new Float32Array(n);
  const scratch = new Float32Array(5);
  let inBuf: Float32Array = new Float32Array(n + 2048);
  let inLen = 0;
  let outBuf: Float32Array = new Float32Array(n + 2048);
  // Стартовый запас: STFT отдаёт по HOP отсчётов на кадр, а вход приходит кусками по 320.
  // Без запаса в начале очереди появлялись бы вставки тишины. Запас = одно окно (16 мс задержки).
  let outLen = n;
  let primed = false;
  let wasSpeech = false;
  let lastSpeech = false;
  let onsetHold = 0;

  const grow = (buf: Float32Array, need: number): Float32Array => {
    if (need <= buf.length) return buf;
    const next = new Float32Array(Math.max(need, buf.length * 2));
    next.set(buf);
    return next;
  };

  const median5 = (k: number): number => {
    for (let d = -2; d <= 2; d += 1) scratch[d + 2] = noise[Math.max(0, Math.min(bins - 1, k + d))];
    // Вставками: 5 элементов — быстрее любой сортировки с колбэком.
    for (let i = 1; i < 5; i += 1) {
      const v = scratch[i];
      let j = i - 1;
      while (j >= 0 && scratch[j] > v) {
        scratch[j + 1] = scratch[j];
        j -= 1;
      }
      scratch[j + 1] = v;
    }
    return scratch[2];
  };

  const emitFrame = () => {
    for (let i = 0; i < n; i += 1) {
      re[i] = inBuf[i] * win[i];
      im[i] = 0;
    }
    fftInPlace(re, im, false);

    let frameSq = 0;
    for (let i = 0; i < n; i += 1) frameSq += inBuf[i] * inBuf[i];
    const frameRms = Math.sqrt(frameSq / n);

    // Мощность бинов.
    for (let k = 0; k < bins; k += 1) power[k] = re[k] * re[k] + im[k] * im[k];

    if (!primed) {
      noise.set(power);
      primed = true;
      gain.fill(1);
    } else {
      for (let k = 0; k < bins; k += 1) {
        const p = power[k];
        // Быстро вниз (к паузам), медленно вверх: оценка шума не растёт от речи.
        noise[k] = p < noise[k] ? noise[k] * 0.6 + p * 0.4 : Math.min(p, noise[k] * 1.002);
      }
    }
    // Защита узкополосных составляющих на этот кадр: эффективный шум не выше медианы
    // соседних бинов. Сам трекер не трогаем, иначе медиана со временем «съедает» оценку.
    let noiseEnergy = 0;
    for (let k = 0; k < bins; k += 1) {
      effNoise[k] = Math.min(noise[k], median5(k)) * NOISE_BIAS;
      noiseEnergy += k === 0 || k === bins - 1 ? effNoise[k] : 2 * effNoise[k];
    }
    const noiseRms = Math.sqrt(noiseEnergy) / n;

    const speech = frameRms > Math.max(70, noiseRms * 2.2);
    if (speech && !wasSpeech) onsetHold = 6;
    wasSpeech = speech;
    lastSpeech = speech;
    onsetHold = speech ? Math.max(0, onsetHold - 1) : 0;
    const onset = onsetHold > 0;
    const floor = onset ? 0.3 : 0.06;

    // Винеровский фильтр с decision-directed оценкой априорного ОСШ (Эфраим–Малах):
    // xi = 0.98 * G²_prev * gamma_prev + 0.02 * max(gamma - 1, 0), G = xi / (1 + xi).
    // Это статистический «ИИ-подобный» метод: усиление по каждому бину предсказывается
    // из предыдущего кадра и мгновенного ОСШ, а не из грубого вычитания спектра.
    for (let k = 0; k < bins; k += 1) {
      const gamma = power[k] / (effNoise[k] * SPECTRAL_OVER_SUBTRACTION * (onset ? 1.3 : 1) + 1e-12);
      const xi = 0.98 * prevGain[k] * prevGain[k] * prevGamma[k] + 0.02 * Math.max(gamma - 1, 0);
      prevGamma[k] = gamma;
      rawGain[k] = Math.max(floor, xi / (1 + xi));
    }
    // Сглаживание по частоте (соседи) и времени: меньше «музыкального» шума.
    for (let k = 0; k < bins; k += 1) {
      const l = rawGain[k > 0 ? k - 1 : 0];
      const r = rawGain[k < bins - 1 ? k + 1 : bins - 1];
      const smooth = (l + 2 * rawGain[k] + r) * 0.25;
      gain[k] = gain[k] * 0.55 + smooth * 0.45;
      prevGain[k] = gain[k];
    }
    for (let k = 0; k < bins; k += 1) {
      const g = gain[k];
      re[k] *= g;
      im[k] *= g;
      if (k > 0 && k < n / 2) {
        re[n - k] *= g;
        im[n - k] *= g;
      }
    }
    fftInPlace(re, im, true);
    for (let i = 0; i < n; i += 1) ola[i] += re[i] * win[i];

    // Первые SPECTRAL_HOP отсчётов окна готовы (перекрытие 50 %, Hann в сумме = 1).
    if (outLen + SPECTRAL_HOP > outBuf.length) outBuf = grow(outBuf, outLen + SPECTRAL_HOP);
    outBuf.set(ola.subarray(0, SPECTRAL_HOP), outLen);
    outLen += SPECTRAL_HOP;
    ola.copyWithin(0, SPECTRAL_HOP);
    ola.fill(0, n - SPECTRAL_HOP);
  };

  return {
    get speech() {
      return lastSpeech;
    },
    process(pcm: Int16Array): void {
      if (!pcm.length) return;
      if (inLen + pcm.length > inBuf.length) inBuf = grow(inBuf, inLen + pcm.length);
      for (let i = 0; i < pcm.length; i += 1) inBuf[inLen + i] = pcm[i];
      inLen += pcm.length;
      while (inLen >= n) {
        emitFrame();
        inBuf.copyWithin(0, SPECTRAL_HOP, inLen);
        inLen -= SPECTRAL_HOP;
      }
      let read = 0;
      for (let i = 0; i < pcm.length; i += 1) {
        if (read < outLen) {
          const v = Math.round(outBuf[read]);
          pcm[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
          read += 1;
        } else {
          // Страховка на случай нехватки очереди: тишина лучше мусора из прошлого кадра.
          pcm[i] = 0;
        }
      }
      if (read > 0) {
        outBuf.copyWithin(0, read, outLen);
        outLen -= read;
      }
    },
    reset(): void {
      inLen = 0;
      outBuf.fill(0);
      outLen = n;
      ola.fill(0);
      noise.fill(0);
      gain.fill(1);
      prevGamma.fill(0);
      prevGain.fill(1);
      primed = false;
      wasSpeech = false;
      lastSpeech = false;
      onsetHold = 0;
    },
  };
}

/**
 * Шумовой гейт для PCM 16 кГц: срез гула ниже ~120 Гц, адаптивный фон, а в режимах «Шум»
 * и «Нейросеть» — винеровский шумодав (см. createSpectralSuppressor). Не нейросеть, но
 * честно убирает фон между словами и стационарный шум там, где нет встроенного
 * WebRTC-шумодава (kMesh-путь). «Нейросеть» на kMesh означает лучший доступный шумодав:
 * DeepFilterNet здесь не запустить, поэтому работает спектральный. «Голос» пропускает звук
 * почти как есть (только срез низа), «Выкл» ничего не делает.
 */
export function createNoiseGate(getMode: () => NoiseMode, sampleRate = 16000) {
  const floor = createAmbientFloor();
  let active: ActiveNoiseMode = 'noise';
  let prevIn = 0;
  let prevOut = 0;
  const hpR = Math.exp((-2 * Math.PI * 120) / sampleRate);
  const spectral = createSpectralSuppressor();

  return {
    get ambient(): number {
      return floor.get();
    },
    get active(): ActiveNoiseMode {
      return active;
    },
    process(pcm: Int16Array): void {
      if (!pcm.length) return;
      floor.push(rms16(pcm));
      active = resolveNoiseMode(getMode(), floor.get(), active);
      if (active === 'off') return;
      for (let i = 0; i < pcm.length; i += 1) {
        const x = pcm[i];
        const hp = x - prevIn + hpR * prevOut;
        prevIn = x;
        prevOut = hp;
        const v = Math.round(hp);
        pcm[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
      }
      if (active === 'voice') return;
      spectral.process(pcm);
    },
    reset(): void {
      floor.reset();
      active = 'noise';
      prevIn = 0;
      prevOut = 0;
      spectral.reset();
    },
  };
}

// ---------------------------------------------------------------------------
// Универсальная голосовая цепочка звонка
// ---------------------------------------------------------------------------

/**
 * Единый именованный порядок обработки голоса на всех платформах и путях:
 *
 *   ФВЧ 90 Гц → ИИ-шумодав → VAD-гейт → компрессор → де-эссер → лимитер → AGC
 *
 * Где что работает:
 *  - web/Windows: WebAudio-граф (noiseSuppression.web.ts) - ФВЧ, нотч гула, RNNoise
 *    (AudioWorklet) или DeepFilterNet3, гейт, компрессор, де-эссер, лимитер, AGC;
 *  - iOS/Android: WebRTC APM из react-native-webrtc (ФВЧ + NS + AEC + AGC) - это и есть
 *    «ИИ-шумодав» платформы; PCM-путь kMesh дополнительно проходит эту же цепочку в JS;
 *  - kMesh (все платформы): эта функция на кадрах PCM 16 кГц до кодека - ФВЧ, нотч гула,
 *    винеровский шумодав, гейт, компрессор, де-эссер, лимитер, AGC.
 *
 * Универсальный ИИ-метод: RNNoise (BSD) там, где есть AudioWorklet/WASM (web); на телефоне
 * RNNoise в Hermes не запустить, поэтому работает WebRTC APM (системный NS), а в PCM-пути -
 * винеровский статистический шумодав с адаптацией профиля шума. Честная граница: это не
 * нейросеть на телефоне, а лучший доступный открытый метод без нативного рантайма.
 */
export const VOICE_CHAIN_STAGES = ['highpass', 'denoiser', 'gate', 'compressor', 'deesser', 'limiter', 'agc'] as const;

export type VoiceChainOptions = {
  /** Срез гула и низких частот. */
  highPassHz?: number;
  /** Узкие нотчи на 50/60 Гц и 2-ю гармонику (детект по кадру). */
  humNotch?: boolean;
  /** ИИ-шумодав (RNNoise/DFN на web, винеровский на PCM). */
  denoise?: boolean;
  gate?: boolean;
  /** Автокомпрессия: компрессор + де-эссер + лимитер. Включена по умолчанию. */
  compression?: boolean;
  agc?: boolean;
  compressorThresholdDb?: number;
  compressorRatio?: number;
  compressorAttackMs?: number;
  compressorReleaseMs?: number;
  compressorKneeDb?: number;
  deEsserMaxReductionDb?: number;
  limiterCeilingDb?: number;
  agcTargetRms?: number;
  agcMaxGainDb?: number;
};

/** Параметры по умолчанию: проверены тестом client/scripts/test-voice-chain.ts. */
export const VOICE_CHAIN_DEFAULTS = {
  highPassHz: 90,
  humNotch: true,
  denoise: true,
  gate: true,
  compression: true,
  agc: true,
  compressorThresholdDb: -18,
  compressorRatio: 3,
  compressorAttackMs: 5,
  compressorReleaseMs: 120,
  compressorKneeDb: 6,
  deEsserMaxReductionDb: 8,
  limiterCeilingDb: -1,
  agcTargetRms: 2500,
  agcMaxGainDb: 12,
} as const satisfies Required<VoiceChainOptions>;

export type BiquadKind = 'highpass' | 'notch' | 'peaking' | 'lowshelf';

export type Biquad = {
  /** Обработать один отсчёт. */
  process: (x: number) => number;
  /** Пересчитать коэффициенты (для нотча гула на лету). */
  configure: (kind: BiquadKind, freqHz: number, q: number, gainDb: number) => void;
  reset: () => void;
};

/**
 * БИХ-фильтр второго порядка (RBJ cookbook) в форме transposed direct form II:
 * стабилен при смене коэффициентов и стоит 5 умножений на отсчёт.
 */
export function createBiquad(kind: BiquadKind, freqHz: number, q: number, gainDb: number, sampleRate: number): Biquad {
  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a1 = 0;
  let a2 = 0;
  let z1 = 0;
  let z2 = 0;
  const configure = (k: BiquadKind, f: number, quality: number, db: number) => {
    const nyquist = sampleRate / 2;
    const freq = Math.max(10, Math.min(nyquist * 0.95, f));
    const w0 = (2 * Math.PI * freq) / sampleRate;
    const cos = Math.cos(w0);
    const sin = Math.sin(w0);
    const alpha = sin / (2 * Math.max(0.1, quality));
    const a = Math.pow(10, db / 40);
    let nb0 = 1;
    let nb1 = 0;
    let nb2 = 0;
    let na0 = 1;
    let na1 = 0;
    let na2 = 0;
    if (k === 'highpass') {
      nb0 = (1 + cos) / 2;
      nb1 = -(1 + cos);
      nb2 = (1 + cos) / 2;
      na0 = 1 + alpha;
      na1 = -2 * cos;
      na2 = 1 - alpha;
    } else if (k === 'notch') {
      nb0 = 1;
      nb1 = -2 * cos;
      nb2 = 1;
      na0 = 1 + alpha;
      na1 = -2 * cos;
      na2 = 1 - alpha;
    } else if (k === 'peaking') {
      nb0 = 1 + alpha * a;
      nb1 = -2 * cos;
      nb2 = 1 - alpha * a;
      na0 = 1 + alpha / a;
      na1 = -2 * cos;
      na2 = 1 - alpha / a;
    } else {
      const beta = 2 * Math.sqrt(a) * alpha;
      nb0 = a * (a + 1 - (a - 1) * cos + beta);
      nb1 = 2 * a * (a - 1 - (a + 1) * cos);
      nb2 = a * (a + 1 - (a - 1) * cos - beta);
      na0 = a + 1 + (a - 1) * cos + beta;
      na1 = -2 * (a - 1 + (a + 1) * cos);
      na2 = a + 1 + (a - 1) * cos - beta;
    }
    b0 = nb0 / na0;
    b1 = nb1 / na0;
    b2 = nb2 / na0;
    a1 = na1 / na0;
    a2 = na2 / na0;
  };
  configure(kind, freqHz, q, gainDb);
  return {
    configure,
    process(x: number): number {
      const y = b0 * x + z1;
      z1 = b1 * x - a1 * y + z2;
      z2 = b2 * x - a2 * y;
      return y;
    },
    reset(): void {
      z1 = 0;
      z2 = 0;
    },
  };
}

/** Мощность одной частоты методом Гёрцеля по кадру PCM (для детекта гула). */
export function goertzelPower(pcm: ArrayLike<number>, freqHz: number, sampleRate: number, from = 0, to = pcm.length): number {
  const n = to - from;
  if (n <= 0) return 0;
  const w = (2 * Math.PI * freqHz) / sampleRate;
  const coeff = 2 * Math.cos(w);
  let s1 = 0;
  let s2 = 0;
  for (let i = from; i < to; i += 1) {
    const s0 = pcm[i] + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  // Нормировка на длину: сравнение разных частот на одном кадре честное.
  return Math.max(0, (s1 * s1 + s2 * s2 - coeff * s1 * s2) / (n * n));
}

export type HumNotch = {
  /** Текущая сетевая частота (50 или 60 Гц). */
  readonly mains: 50 | 60;
  process: (pcm: Int16Array) => void;
  reset: () => void;
};

/**
 * Нотч сетевого гула: узкие вырезы на основной частоте (50/60 Гц) и второй гармонике.
 * Частота сети определяется по кадрам (Гёрцель на 50/60/100/120/150/180 Гц) с гистерезисом,
 * поэтому в Европе вырезаются 50/100, в США - 60/120, без ручной настройки. Q = 24:
 * вырез шириной ~2 Гц не задевает голос.
 */
export function createHumNotch(sampleRate = 16000): HumNotch {
  const notchA = createBiquad('notch', 50, 24, 0, sampleRate);
  const notchB = createBiquad('notch', 100, 24, 0, sampleRate);
  let mains: 50 | 60 = 50;
  let acc50 = 0;
  let acc60 = 0;
  let frames = 0;
  // 1024 отсчёта при 16 кГц - разрешение 15.6 Гц: 50 и 60 Гц различимы (в кадре 320 - нет).
  const detBuf = new Float32Array(1024);
  let detLen = 0;
  const decide = () => {
    if (frames < 2) return;
    let next: 50 | 60 = mains;
    // Гистерезис 1.6: не дёргаем нотчи от случайного тона в голосе.
    if (mains === 50 && acc60 > acc50 * 1.6) next = 60;
    else if (mains === 60 && acc50 > acc60 * 1.6) next = 50;
    // Пересчёт и сброс состояния - только при реальной смене: иначе узкий нотч
    // (Q=24, затухание ~150 мс) не успевает выйти на режим и звенит от сбросов.
    if (next !== mains) {
      mains = next;
      notchA.configure('notch', mains, 24, 0);
      notchB.configure('notch', mains * 2, 24, 0);
      notchA.reset();
      notchB.reset();
    }
    acc50 = 0;
    acc60 = 0;
    frames = 0;
  };
  const analyze = (buf: Float32Array) => {
    acc50 += goertzelPower(buf, 50, sampleRate) + goertzelPower(buf, 100, sampleRate) + goertzelPower(buf, 150, sampleRate);
    acc60 += goertzelPower(buf, 60, sampleRate) + goertzelPower(buf, 120, sampleRate) + goertzelPower(buf, 180, sampleRate);
    frames += 1;
    decide();
  };
  return {
    get mains() {
      return mains;
    },
    process(pcm: Int16Array): void {
      let off = 0;
      while (off < pcm.length) {
        const take = Math.min(detBuf.length - detLen, pcm.length - off);
        for (let i = 0; i < take; i += 1) detBuf[detLen + i] = pcm[off + i];
        detLen += take;
        off += take;
        if (detLen === detBuf.length) {
          analyze(detBuf);
          detLen = 0;
        }
      }
      for (let i = 0; i < pcm.length; i += 1) {
        const y = notchB.process(notchA.process(pcm[i]));
        pcm[i] = y > 32767 ? 32767 : y < -32768 ? -32768 : Math.round(y);
      }
    },
    reset(): void {
      notchA.reset();
      notchB.reset();
      acc50 = 0;
      acc60 = 0;
      frames = 0;
      detLen = 0;
    },
  };
}

export type Compressor = {
  process: (pcm: Int16Array) => void;
  /** Текущее снижение усиления, дБ (для индикатора/тестов). */
  readonly reductionDb: number;
  reset: () => void;
};

/**
 * Компрессор с мягким коленом: порог −18 дБ, 3:1, атака 5 мс, восстановление 120 мс.
 * Сглаженная огибающая пика не даёт «качать» уровень, а мягкое колено не искажает согласные.
 */
export function createCompressor(sampleRate: number, thresholdDb: number, ratio: number, attackMs: number, releaseMs: number, kneeDb: number, makeupDb = 0): Compressor {
  const attack = Math.exp(-1 / (sampleRate * (attackMs / 1000)));
  const release = Math.exp(-1 / (sampleRate * (releaseMs / 1000)));
  let env = 0;
  let reduction = 0;
  return {
    get reductionDb() {
      return reduction;
    },
    process(pcm: Int16Array): void {
      const slope = 1 - 1 / Math.max(1, ratio);
      for (let i = 0; i < pcm.length; i += 1) {
        const x = pcm[i] / 32768;
        const a = Math.abs(x);
        env = a > env ? attack * env + (1 - attack) * a : release * env + (1 - release) * a;
        const db = 20 * Math.log10(env + 1e-9);
        const over = db - thresholdDb;
        let grDb = 0;
        if (over > kneeDb / 2) grDb = over * slope;
        else if (over > -kneeDb / 2) grDb = ((over + kneeDb / 2) * (over + kneeDb / 2) * slope) / (2 * kneeDb);
        reduction = grDb;
        const g = Math.pow(10, (makeupDb - grDb) / 20);
        const v = Math.round(x * g * 32768);
        pcm[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
      }
    },
    reset(): void {
      env = 0;
      reduction = 0;
    },
  };
}

export type DeEsser = {
  process: (pcm: Int16Array) => void;
  readonly reductionDb: number;
  reset: () => void;
};

/**
 * Де-эссер: защита от слишком высоких частот. Полосовой ВЧ-фильтр 4 кГц отделяет шипящие,
 * и если их огибающая непропорционально велика рядом с полной, высокие приглушаются
 * (до 8 дБ). Атака мгновенная, восстановление плавное - «с» и «ш» не режут слух.
 */
export function createDeEsser(sampleRate: number, maxReductionDb = 8, thresholdRatio = 0.3, attackMs = 1, releaseMs = 60): DeEsser {
  const hpR = Math.exp((-2 * Math.PI * 4000) / sampleRate);
  const attack = Math.exp(-1 / (sampleRate * (attackMs / 1000)));
  const release = Math.exp(-1 / (sampleRate * (releaseMs / 1000)));
  let prevIn = 0;
  let prevHp = 0;
  let hEnv = 0;
  let fEnv = 0;
  let reduction = 0;
  return {
    get reductionDb() {
      return reduction;
    },
    process(pcm: Int16Array): void {
      for (let i = 0; i < pcm.length; i += 1) {
        const x = pcm[i] / 32768;
        const hp = x - prevIn + hpR * prevHp;
        prevIn = x;
        prevHp = hp;
        const aH = Math.abs(hp);
        const aF = Math.abs(x);
        hEnv = aH > hEnv ? attack * hEnv + (1 - attack) * aH : release * hEnv + (1 - release) * aH;
        fEnv = aF > fEnv ? attack * fEnv + (1 - attack) * aF : release * fEnv + (1 - release) * aF;
        const ratio = hEnv / (fEnv + 1e-6);
        const want = ratio > thresholdRatio ? Math.min(maxReductionDb, (ratio - thresholdRatio) * 40) : 0;
        reduction = want > reduction ? want : release * reduction;
        const g = Math.pow(10, -reduction / 20);
        const out = (x - hp) + hp * g;
        const v = Math.round(out * 32768);
        pcm[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
      }
    },
    reset(): void {
      prevIn = 0;
      prevHp = 0;
      hEnv = 0;
      fEnv = 0;
      reduction = 0;
    },
  };
}

export type Limiter = {
  process: (pcm: Int16Array) => void;
  readonly gain: number;
  reset: () => void;
};

/**
 * Лимитер-предохранитель: потолок −1 dBFS, мгновенная атака и восстановление 60 мс.
 * Стоит после компрессора и де-эссера, поэтому крик собеседника не упирается в клип.
 */
export function createLimiter(sampleRate: number, ceilingDb = -1, releaseMs = 60): Limiter {
  const ceiling = 32768 * Math.pow(10, ceilingDb / 20);
  const release = Math.exp(-1 / (sampleRate * (releaseMs / 1000)));
  let env = 0;
  let gain = 1;
  return {
    get gain() {
      return gain;
    },
    process(pcm: Int16Array): void {
      for (let i = 0; i < pcm.length; i += 1) {
        const a = Math.abs(pcm[i]);
        env = a > env ? a : release * env + (1 - release) * a;
        gain = env > ceiling ? ceiling / env : 1;
        const v = Math.round(pcm[i] * gain);
        pcm[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
      }
    },
    reset(): void {
      env = 0;
      gain = 1;
    },
  };
}

export type Agc = {
  process: (pcm: Int16Array) => void;
  readonly gain: number;
  reset: () => void;
};

/**
 * AGC: приводит речь к целевому RMS (2500 ≈ −22 dBFS), не трогая паузы.
 * Поднимает усиление медленно, опускает быстрее, не превышает пиковый запас лимитера -
 * после AGC сигнал не клиппует.
 */
export function createAgc(sampleRate: number, targetRms = 2500, maxGainDb = 12, isSpeech?: (rms: number) => boolean): Agc {
  const maxGain = Math.pow(10, maxGainDb / 20);
  const minGain = Math.pow(10, -maxGainDb / 20);
  const up = Math.exp(-1 / (sampleRate * 0.4));
  const down = Math.exp(-1 / (sampleRate * 0.02));
  let gain = 1;
  let applied = 1;
  return {
    get gain() {
      return applied;
    },
    process(pcm: Int16Array): void {
      const rms = rms16(pcm);
      const speechNow = !isSpeech || isSpeech(rms);
      // Усиливаем только речь: иначе AGC поднимает остаточный шум в паузах.
      if (rms > 80 && speechNow) {
        const want = Math.max(minGain, Math.min(maxGain, targetRms / rms));
        // Коэффициенты заданы на отсчёт, а решение принимается раз в кадр: возводим в длину кадра.
        const upFrame = Math.pow(up, pcm.length);
        const downFrame = Math.pow(down, pcm.length);
        gain = want < gain ? downFrame * gain + (1 - downFrame) * want : upFrame * gain + (1 - upFrame) * want;
      } else if (isSpeech) {
        // Пауза: медленно возвращаем усиление к 1, чтобы не поднимать остаточный шум.
        gain = 0.97 * gain + 0.03;
      }
      let peak = 1;
      for (let i = 0; i < pcm.length; i += 1) peak = Math.max(peak, Math.abs(pcm[i]));
      // Пиковый запас: AGC не выводит сигнал за потолок лимитера.
      applied = Math.min(gain, (32767 * 0.89) / peak);
      // В паузе AGC не поднимает шум выше исходного (ослабление сохраняется).
      if (!speechNow && applied > 1) applied = 1;
      for (let i = 0; i < pcm.length; i += 1) {
        const v = Math.round(pcm[i] * applied);
        pcm[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
      }
    },
    reset(): void {
      gain = 1;
      applied = 1;
    },
  };
}

export type VoiceChainStats = {
  frames: number;
  /** Средняя стоимость обработки кадра, мс (бюджет 5 мс на кадр 20 мс). */
  avgMs: number;
  /** Шумодав отключён из-за нехватки CPU: звук не рвётся, просто меньше подавления. */
  degraded: boolean;
  /** Текущее усиление AGC (диагностика: видно, не качает ли он шум в паузах). */
  agcGain: number;
  /** Речь ли это по VAD, который видит AGC. */
  vad: boolean;
};

export type VoiceChain = {
  readonly ambient: number;
  readonly active: ActiveNoiseMode;
  readonly stats: VoiceChainStats;
  /** Настройки на лету (например, переключатель автокомпрессии). */
  setOptions: (patch: Partial<VoiceChainOptions>) => void;
  process: (pcm: Int16Array) => void;
  reset: () => void;
};

/**
 * Полная цепочка для PCM 16 кГц: ФВЧ → нотч гула → винеровский шумодав → VAD-гейт →
 * компрессор → де-эссер → лимитер → AGC. Режимы те же, что у звонка: «Шум»/«Нейросеть»
 * включают шумодав, «Голос» - только бережную часть (ФВЧ и динамику), «Выкл» - байпас.
 * Стоимость контролируется: если средняя обработка кадра выше 4 мс, шумодав отключается
 * (без обрыва звука), а не копит задержку.
 */
export function createVoiceChain(getMode: () => NoiseMode, sampleRate = 16000, options: VoiceChainOptions = {}): VoiceChain {
  let opts: VoiceChainOptions = { ...VOICE_CHAIN_DEFAULTS, ...options };
  const floor = createAmbientFloor();
  let active: ActiveNoiseMode = 'noise';
  const hp = createBiquad('highpass', opts.highPassHz ?? VOICE_CHAIN_DEFAULTS.highPassHz, 0.707, 0, sampleRate);
  const hum = createHumNotch(sampleRate);
  const spectral = createSpectralSuppressor();
  const comp = createCompressor(sampleRate, opts.compressorThresholdDb ?? -18, opts.compressorRatio ?? 3, opts.compressorAttackMs ?? 5, opts.compressorReleaseMs ?? 120, opts.compressorKneeDb ?? 6);
  const deEss = createDeEsser(sampleRate, opts.deEsserMaxReductionDb ?? 8);
  const limiter = createLimiter(sampleRate, opts.limiterCeilingDb ?? -1);
  let gateGain = 1;
  let hangMs = 0;
  // VAD для AGC: уровень очищенного сигнала против минимума за последние 2 с.
  // Так AGC не поднимает шум в паузах и в «хвосте» удержания гейта.
  const levelFloor = createMinimumTracker(100);
  let levelSpeech = false;
  const stats: VoiceChainStats = { frames: 0, avgMs: 0, degraded: false, agcGain: 1, vad: false };
  let agcSpeech = false;
  const agc = createAgc(sampleRate, opts.agcTargetRms ?? 2500, opts.agcMaxGainDb ?? 12, () => {
    agcSpeech = levelSpeech;
    return agcSpeech;
  });
  const clock = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  return {
    get ambient() {
      return floor.get();
    },
    get active() {
      return active;
    },
    get stats() {
      return stats;
    },
    setOptions(patch: Partial<VoiceChainOptions>): void {
      opts = { ...opts, ...patch };
    },
    process(pcm: Int16Array): void {
      if (!pcm.length) return;
      const t0 = clock();
      floor.push(rms16(pcm));
      active = resolveNoiseMode(getMode(), floor.get(), active);
      if (active === 'off') return;
      // 1. ФВЧ: гул и «бочка» ниже 90 Гц уходят до динамики и кодека.
      for (let i = 0; i < pcm.length; i += 1) {
        const v = Math.round(hp.process(pcm[i]));
        pcm[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
      }
      // 2. Нотч сетевой наводки и её второй гармоники.
      if (opts.humNotch) hum.process(pcm);
      // 3. ИИ-шумодав (в «Голосе» не трогаем, при перегрузке CPU пропускаем).
      if (opts.denoise && active !== 'voice' && !stats.degraded) spectral.process(pcm);
      // 4. VAD-гейт: удержание 300 мс не рвёт затухание слова.
      if (opts.gate && active !== 'voice') {
        const level = rms16(pcm);
        const speech = level >= Math.max(60, floor.get() * 1.8);
        hangMs = speech ? 300 : Math.max(0, hangMs - (pcm.length / sampleRate) * 1000);
        const target = hangMs > 0 ? 1 : stats.degraded ? 0.2 : 0.45;
        const coef = target > gateGain ? 0.012 : 0.002;
        for (let i = 0; i < pcm.length; i += 1) {
          gateGain += (target - gateGain) * coef;
          pcm[i] = Math.round(pcm[i] * gateGain);
        }
      }
      // 5-7. Автокомпрессия и защита пиков; AGC последним.
      const postRms = rms16(pcm);
      levelFloor.push(postRms);
      const levelMin = levelFloor.min();
      // Пока окно не заполнено (оценки шума нет), AGC не усиливает: безопаснее выждать 2 с.
      levelSpeech = levelMin > 0 && postRms > Math.max(150, levelMin * 2.5);
      if (opts.compression) {
        comp.process(pcm);
        deEss.process(pcm);
        limiter.process(pcm);
      }
      if (opts.agc) agc.process(pcm);
      stats.agcGain = agc.gain;
      stats.vad = agcSpeech;
      // Контроль стоимости: деградация вместо накопления задержки.
      const dt = clock() - t0;
      stats.frames += 1;
      stats.avgMs = stats.frames === 1 ? dt : stats.avgMs * 0.95 + dt * 0.05;
      if (!stats.degraded && stats.frames > 100 && stats.avgMs > 4) {
        stats.degraded = true;
        spectral.reset();
      }
    },
    reset(): void {
      floor.reset();
      active = 'noise';
      hp.reset();
      hum.reset();
      spectral.reset();
      comp.reset();
      deEss.reset();
      limiter.reset();
      agc.reset();
      stats.frames = 0;
      stats.avgMs = 0;
      stats.degraded = false;
      stats.agcGain = 1;
      stats.vad = false;
      gateGain = 1;
      hangMs = 0;
      levelFloor.reset();
      levelSpeech = false;
    },
  };
}

/** Общий индикатор для UI: текущий фон и фактический режим (кто измерил — web или kMesh). */
type NoiseState = {
  ambientRms: number;
  activeMode: ActiveNoiseMode;
  source: 'web' | 'mesh' | null;
  setAmbient: (ambientRms: number, activeMode: ActiveNoiseMode, source: 'web' | 'mesh') => void;
  reset: () => void;
};

export const useNoiseControl = create<NoiseState>((set) => ({
  ambientRms: 0,
  activeMode: 'noise',
  source: null,
  setAmbient: (ambientRms, activeMode, source) => set({ ambientRms, activeMode, source }),
  reset: () => set({ ambientRms: 0, activeMode: 'noise', source: null }),
}));

