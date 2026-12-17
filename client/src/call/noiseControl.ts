/**
 * Шумоподавление звонка: режимы «Шум» (агрессивно), «Голос» (бережно), «Выкл» и «Авто»,
 * который выбирает между ними по уровню фонового шума (RMS кадров микрофона).
 *
 * Здесь только чистые функции и общий индикатор: их используют web-цепочка WebAudio
 * (noiseSuppression.web.ts) и kMesh-кодек перед Opus/Codec2 (meshVoice.ts).
 * Ничего платформенного — модуль проверяется в node.
 */
import { create } from 'zustand';

export type NoiseMode = 'auto' | 'noise' | 'voice' | 'off';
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
 * предыдущий выбор, иначе режим дёргался бы на каждом кадре.
 */
export function pickNoiseMode(ambientRms: number, prev: ActiveNoiseMode = 'noise'): ActiveNoiseMode {
  if (ambientRms >= NOISY_AMBIENT_RMS) return 'noise';
  if (ambientRms <= QUIET_AMBIENT_RMS) return 'voice';
  return prev;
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

/**
 * Шумовой гейт для PCM 16 кГц: срез гула ниже ~120 Гц, порог от адаптивного фона,
 * удержание 300 мс и плавное закрытие (без щелчков). Не нейросеть, но честно убирает
 * фон между словами там, где нет встроенного WebRTC-шумодава (kMesh-путь).
 * «Голос» пропускает звук почти как есть (только срез низа), «Шум» закрывает гейт
 * агрессивно, «Выкл» ничего не делает.
 */
export function createNoiseGate(getMode: () => NoiseMode, sampleRate = 16000) {
  const floor = createAmbientFloor();
  let active: ActiveNoiseMode = 'noise';
  let prevIn = 0;
  let prevOut = 0;
  let gain = 1;
  let hang = 0;
  const hpR = 0.985; // полюс фильтра ~120 Гц при 16 кГц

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
      if (active === 'off') {
        gain = 1;
        hang = 0;
        return;
      }
      const aggressive = active === 'noise';
      if (aggressive) {
        const threshold = Math.max(55, floor.get() * 2.2);
        if (rms16(pcm) >= threshold) hang = Math.round(sampleRate * 0.3);
        else hang -= pcm.length;
      } else {
        // «Голос»: гейта нет, только убираем низкочастотный гул.
        hang = 0;
      }
      const target = !aggressive ? 1 : hang > 0 ? 1 : 0.12;
      const step = target > gain ? 0.02 : 0.004;
      let g = gain;
      for (let i = 0; i < pcm.length; i += 1) {
        const x = pcm[i];
        const hp = x - prevIn + hpR * prevOut;
        prevIn = x;
        prevOut = hp;
        g += (target - g) * step;
        const v = Math.round(hp * g);
        pcm[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
      }
      gain = g;
    },
    reset(): void {
      floor.reset();
      active = 'noise';
      prevIn = 0;
      prevOut = 0;
      gain = 1;
      hang = 0;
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
