/**
 * Настройки звука звонков (хранятся на устройстве): режим шумоподавления, шумо- и эхоподавление,
 * автоусиление, усиление микрофона, выбор микрофона (web/Windows), «студийная» цепочка обработки
 * голоса и субтитры звонка. Меняются в настройках звонка; во время звонка применяются сразу (см. room.ts).
 */
import { create } from 'zustand';
import { kv } from '../crypto/storage';
import type { NoiseMode } from './noiseControl';
import { noiseSuppressionOn } from './noiseControl';

export type AudioPrefs = {
  /** Режим шумоподавления: «Авто» (по уровню фона), «Шум», «Голос», «Нейросеть», «Выкл». */
  noiseMode: NoiseMode;
  noiseSuppression: boolean;
  echoCancellation: boolean;
  autoGainControl: boolean;
  /** Громкость микрофона 0…2 (0–200 %). На web/Windows — усиление в цепочке обработки; на телефонах выше 1.25 включается системное AGC. */
  micGain: number;
  /** Идентификатор выбранного микрофона (web/Windows); пусто — по умолчанию. */
  micDeviceId: string;
  /** Лёгкая обработка голоса: фильтр гула, присутствие (web/Windows). */
  voiceChain: boolean;
  /**
   * Автокомпрессия (по умолчанию включена): компрессор −18 дБ 3:1, де-эссер на 4–8 кГц,
   * лимитер −1 dBFS и AGC. Защищает от перегруза на громком голосе и выравнивает уровень.
   */
  autoCompression: boolean;
  /** Субтитры звонка (web: локальный Whisper по кускам микрофона). */
  captions: boolean;
};

export const DEFAULT_AUDIO_PREFS: AudioPrefs = {
  noiseMode: 'auto',
  noiseSuppression: true,
  echoCancellation: true,
  autoGainControl: false,
  micGain: 1,
  micDeviceId: '',
  voiceChain: true,
  autoCompression: true,
  captions: false,
};

const KEY = 'sg:audio-prefs';

type State = AudioPrefs & { loaded: boolean; set: (patch: Partial<AudioPrefs>) => void };

export const useAudioPrefs = create<State>((set, get) => ({
  ...DEFAULT_AUDIO_PREFS,
  loaded: false,
  set: (patch) => {
    set(patch);
    const { loaded: _l, set: _s, ...prefs } = get();
    void Promise.resolve(kv.set(KEY, JSON.stringify(prefs))).catch(() => undefined);
    listeners.forEach((fn) => fn());
  },
}));

const listeners = new Set<() => void>();
/** Звонок подписывается, чтобы применить изменения настроек «на лету». */
export function onAudioPrefsChanged(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * Текущие настройки для цепочек обработки. `noiseMode` отдаётся фактический:
 * если общий выключатель «Шумоподавление» снят, это `off` — так kMesh-цепочка
 * (meshVoice → createVoiceChain) уважает выключатель, а не только выбор режима.
 */
export function getAudioPrefs(): AudioPrefs {
  const { noiseMode, noiseSuppression, echoCancellation, autoGainControl, micGain, micDeviceId, voiceChain, autoCompression, captions } = useAudioPrefs.getState();
  return { noiseMode: noiseSuppression ? noiseMode : 'off', noiseSuppression, echoCancellation, autoGainControl, micGain, micDeviceId, voiceChain, autoCompression, captions };
}

/** Шумоподавление WebRTC: старое булево и новый режим должны оба разрешать его. */
export function effectiveNoiseSuppression(prefs: AudioPrefs): boolean {
  return prefs.noiseSuppression && noiseSuppressionOn(prefs.noiseMode);
}

/** Фактический режим обработки: общий выключатель «Шумоподавление» сильнее выбора режима. */
export function effectiveNoiseMode(prefs: AudioPrefs): NoiseMode {
  return prefs.noiseSuppression ? prefs.noiseMode : 'off';
}

// Загрузка сохранённых значений при старте (best-effort: до загрузки действуют значения по умолчанию).
void Promise.resolve(kv.get(KEY))
  .then((raw) => {
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as Partial<AudioPrefs>;
      const patch: Partial<AudioPrefs> = {};
      if (parsed.noiseMode === 'auto' || parsed.noiseMode === 'noise' || parsed.noiseMode === 'voice' || parsed.noiseMode === 'neural' || parsed.noiseMode === 'off') patch.noiseMode = parsed.noiseMode;
      if (typeof parsed.noiseSuppression === 'boolean') patch.noiseSuppression = parsed.noiseSuppression;
      if (typeof parsed.echoCancellation === 'boolean') patch.echoCancellation = parsed.echoCancellation;
      if (typeof parsed.autoGainControl === 'boolean') patch.autoGainControl = parsed.autoGainControl;
      if (typeof parsed.micGain === 'number' && parsed.micGain >= 0 && parsed.micGain <= 2) patch.micGain = parsed.micGain;
      if (typeof parsed.micDeviceId === 'string') patch.micDeviceId = parsed.micDeviceId;
      if (typeof parsed.voiceChain === 'boolean') patch.voiceChain = parsed.voiceChain;
      if (typeof parsed.autoCompression === 'boolean') patch.autoCompression = parsed.autoCompression;
      if (typeof parsed.captions === 'boolean') patch.captions = parsed.captions;
      useAudioPrefs.setState({ ...patch, loaded: true });
    } catch {
      /* повреждённое значение — остаются значения по умолчанию */
    }
  })
  .catch(() => undefined);

/** Автоусиление с учётом ползунка: на телефонах «усиление» микрофона = системное AGC (ручного усиления в WebRTC нет). */
export function effectiveAgc(prefs: AudioPrefs, native: boolean): boolean {
  return prefs.autoGainControl || (native && prefs.micGain > 1.25);
}

/**
 * Честная сводка фактической обработки микрофона для листа «Звук звонка»:
 * что реально применяется сейчас на этой платформе и в этом пути звонка
 * (интернет/LiveKit или kMesh/PCM). Порядок совпадает с noiseSuppression.web.ts
 * и createVoiceChain в noiseControl.ts.
 */
export function describeAudioChain(prefs: AudioPrefs, platform: 'web' | 'native', path: 'internet' | 'mesh'): string {
  const active = prefs.noiseSuppression && prefs.noiseMode !== 'off';
  if (path === 'mesh') {
    if (!active) return 'Без обработки: голос уходит как есть';
    const parts = ['ФВЧ 90 Гц', 'нотч гула'];
    parts.push(prefs.noiseMode === 'voice' ? 'бережный режим' : prefs.noiseMode === 'neural' ? 'спектральный шумодав (макс.)' : 'спектральный шумодав');
    if (prefs.noiseMode !== 'voice') parts.push('VAD-гейт');
    if (prefs.autoCompression) parts.push('компрессор', 'де-эссер', 'лимитер');
    parts.push(prefs.autoGainControl ? 'AGC приложения выкл.' : 'AGC приложения');
    return parts.join(' → ');
  }
  if (platform === 'web') {
    if (!active) return 'Без обработки: только усиление микрофона';
    const parts = ['ФВЧ 90 Гц', 'нотч гула'];
    parts.push(prefs.noiseMode === 'neural' ? 'DeepFilterNet3 (до загрузки RNNoise)' : prefs.noiseMode === 'voice' ? 'без шумодава' : 'RNNoise');
    if (prefs.noiseMode !== 'voice') parts.push('VAD-гейт');
    if (prefs.autoCompression) parts.push('компрессор', 'де-эссер', 'лимитер');
    if (prefs.autoGainControl) parts.push('AGC браузера');
    else if (prefs.autoCompression) parts.push('AGC приложения');
    if (prefs.voiceChain) parts.push('обработка голоса');
    return parts.join(' → ');
  }
  if (!active) return 'Системная обработка WebRTC выключена';
  const parts = ['WebRTC APM', 'системный шумодав'];
  if (prefs.echoCancellation) parts.push('эхоподавление');
  if (effectiveAgc(prefs, true)) parts.push('AGC');
  return parts.join(' → ');
}
