/**
 * Шумоподавление звонка: режимы «Шум» (агрессивно), «Голос» (бережно), «Нейросеть»
 * (DeepFilterNet3 на web, см. neuralDenoise.*), «Выкл» и «Авто», который выбирает между
 * «Шумом» и «Голосом» по уровню фонового шума (RMS кадров микрофона).
 *
 * Здесь только чистые функции и общий индикатор:
 *  - web-цепочка WebAudio (noiseSuppression.web.ts) берёт режимы, фон и управляет гейтом;
 *  - kMesh-путь (meshVoice.ts → createNoiseGate) перед Opus/Codec2 получает спектральный
 *    шумодав: STFT 256 (окно Hann, шаг 128), адаптивная оценка шума по кадрам, спектральное
 *    вычитание с пере-вычитанием и «полом», защита онсетов речи по VAD с удержанием.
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
  reset(): void;
};

/**
 * Спектральное вычитание с адаптивной оценкой шума:
 *  - мощность каждого бина сглаживается по времени (быстро вниз, медленно вверх);
 *  - оценка шума дополнительно ограничивается медианой по соседним бинам: узкополосная
 *    речь (гармоники) не «затягивается» в шум, а широкополосный фон оценивается честно;
 *  - усиление по бину — max(пол, (P − α·N)/P), сглаживается по частоте и времени;
 *  - VAD по энергии: 48 мс после онсета речи вычитание мягче (α/пол), чтобы не съесть атаку.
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
    onsetHold = speech ? Math.max(0, onsetHold - 1) : 0;
    const onset = onsetHold > 0;
    const alpha = onset ? 1.3 : 3.8;
    const floor = onset ? 0.3 : 0.06;

    for (let k = 0; k < bins; k += 1) {
      const p = power[k];
      const sub = p - alpha * effNoise[k];
      rawGain[k] = Math.max(floor, sub > 0 ? sub / (p + 1e-12) : floor);
    }
    // Сглаживание по частоте (соседи) и времени: меньше «музыкального» шума.
    for (let k = 0; k < bins; k += 1) {
      const l = rawGain[k > 0 ? k - 1 : 0];
      const r = rawGain[k < bins - 1 ? k + 1 : bins - 1];
      const smooth = (l + 2 * rawGain[k] + r) * 0.25;
      gain[k] = gain[k] * 0.55 + smooth * 0.45;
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
      primed = false;
      wasSpeech = false;
      onsetHold = 0;
    },
  };
}

/**
 * Шумовой гейт для PCM 16 кГц: срез гула ниже ~120 Гц, адаптивный фон, а в режимах «Шум»
 * и «Нейросеть» — спектральный шумодав (см. createSpectralSuppressor). Не нейросеть, но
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
