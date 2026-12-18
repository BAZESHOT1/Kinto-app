/**
 * Обработка голоса микрофона для web и Windows (Electron).
 *
 * Единая цепочка (та же, что в PCM-пути kMesh, см. noiseControl.ts):
 *   ФВЧ 90 Гц → ИИ-шумодав → VAD-гейт → компрессор → де-эссер → лимитер → AGC.
 *
 * Режимы шумоподавления:
 *   «Нейросеть» — DeepFilterNet3 (нейросеть 48 кГц) в ветке обработки; пока модель грузится
 *                  или недоступна, работает как «Шум» (RNNoise + гейт) без обрыва звонка;
 *   «Шум»   — агрессивно: RNNoise (WASM-ворклет) + остаточный гейт + срез гула;
 *   «Голос»  — бережно: ФВЧ, нотч гула и динамика без шумодава и гейта;
 *   «Выкл»   — только усиление микрофона и мягкое насыщение;
 *   «Авто»   — режим выбирается по уровню фона (RMS с анализатора): тихо → «Голос», шумно → «Шум».
 *
 * До шумодава: ФВЧ 90 Гц и нотчи 50/60 Гц с детектом сетевой наводки по спектру.
 * После шумодава: VAD-гейт (удержание 250 мс), компрессор −18 дБ 3:1 (атака 5 мс,
 * восстановление 120 мс), де-эссер на 4–8 кГц, лимитер −1 dBFS и AGC. Автокомпрессия
 * включена по умолчанию и отключается в «Звуке звонка» (audioPrefs.autoCompression).
 * Если WebAudio недоступен или инициализация упала — звонок идёт без обработки.
 */
import type { TrackProcessor, Track } from 'livekit-client';
import { effectiveNoiseMode, getAudioPrefs, useAudioPrefs } from './audioPrefs';
import { createNeuralDenoiseNode, useNeuralDenoise, type NeuralDenoiseHandle } from './neuralDenoise';
import { createAmbientFloor, resolveNoiseMode, useNoiseControl, type ActiveNoiseMode } from './noiseControl';

/** Как часто меряем фон/VAD/спектр. 50 мс хватает для удержания онсетов и почти не стоит CPU. */
const METER_MS = 50;
/** Удержание гейта после речи: слово не обрывается на затухании. */
const GATE_HANG_MS = 250;
/** Пути ворклета: сначала корень сайта (Expo public), затем относительный (подпапка хостинга). */
const WORKLET_PATHS = ['/rnnoise-worklet.js', 'rnnoise-worklet.js'];

/**
 * `monitor: true` — тестовый монитор из листа «Звук звонка»: та же цепочка, но он
 * не публикует фон/режим в общий индикатор, не грузит второй экземпляр DeepFilterNet3
 * (в «Нейросети» звучит RNNoise) и не сбрасывает состояние звонка при остановке.
 */
export function createNoiseProcessor(options: { monitor?: boolean } = {}): TrackProcessor<Track.Kind.Audio> | null {
  const monitor = options.monitor === true;
  if (typeof window === 'undefined' || typeof AudioContext === 'undefined') return null;
  let ctx: AudioContext | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  let unsubscribe: (() => void) | null = null;
  let meterTimer: ReturnType<typeof setInterval> | null = null;
  const nodes: AudioNode[] = [];
  const ambient = createAmbientFloor();
  let activeMode: ActiveNoiseMode = 'noise';
  let gateHang = 0;
  /** Шумовой фон для VAD: обновляется только на неречевых кадрах, чтобы монолог не «поднял» порог. */
  let vadFloor = 120;
  let publishAt = 0;
  let dry: GainNode | null = null;
  let wet: GainNode | null = null;
  let preNr: GainNode | null = null;
  let gate: GainNode | null = null;
  let hp: BiquadFilterNode | null = null;
  let humA: BiquadFilterNode | null = null;
  let humB: BiquadFilterNode | null = null;
  let lowShelf: BiquadFilterNode | null = null;
  let presence: BiquadFilterNode | null = null;
  let air: BiquadFilterNode | null = null;
  let comp: DynamicsCompressorNode | null = null;
  let deEss: BiquadFilterNode | null = null;
  let limiter: DynamicsCompressorNode | null = null;
  let makeup: GainNode | null = null;
  let hasRnnoise = false;
  let rnnoise: AudioWorkletNode | null = null;
  let neural: NeuralDenoiseHandle | null = null;
  let neuralLoading = false;
  let dfnReady = false;
  let destroyed = false;
  /** Поколение цепочки: асинхронная загрузка модели не должна применить узел к уже пересозданной цепочке. */
  let generation = 0;
  /** Какая ветка сейчас подключена ко входу гейта: переключаем только при реальной смене. */
  let wetRoute: 'neural' | 'rnnoise' | 'direct' | null = null;
  /** Счётчик стабильности детекта сетевой частоты: не переключаем нотчи на каждом кадре. */
  let humVotes = 0;
  let humCandidate: 50 | 60 = 50;

  /** «Нейросеть» без готовой модели честно работает как «Шум» (RNNoise + гейт). */
  const aggressiveMode = (mode: ActiveNoiseMode): boolean => mode === 'noise' || (mode === 'neural' && !dfnReady);

  const routeWet = () => {
    if (!preNr || !gate) return;
    const want: 'neural' | 'rnnoise' | 'direct' = activeMode === 'neural' && dfnReady && neural && !monitor ? 'neural' : aggressiveMode(activeMode) && rnnoise ? 'rnnoise' : 'direct';
    if (want === wetRoute) return;
    try { preNr.disconnect(); } catch { /* уже отключено */ }
    try { rnnoise?.disconnect(); } catch { /* уже отключено */ }
    try { neural?.node.disconnect(); } catch { /* уже отключено */ }
    if (want === 'neural' && neural) preNr.connect(neural.node).connect(gate);
    else if (want === 'rnnoise' && rnnoise) preNr.connect(rnnoise).connect(gate);
    else preNr.connect(gate);
    wetRoute = want;
  };

  /**
   * Ленивая загрузка DeepFilterNet3. Модель (~22 МБ) качается один раз и кэшируется; до готовности
   * и при ошибке звонок остаётся на RNNoise, а статус виден в листе «Звук звонка».
   */
  const ensureNeural = () => {
    if (neural || neuralLoading || destroyed || !ctx) return;
    neuralLoading = true;
    const gen = generation;
    void createNeuralDenoiseNode(ctx)
      .then((handle) => {
        neuralLoading = false;
        if (!handle) return;
        if (destroyed || gen !== generation) {
          handle.dispose();
          return;
        }
        neural = handle;
        dfnReady = true;
        if (activeMode === 'neural') applyMode(activeMode);
      })
      .catch((e) => {
        neuralLoading = false;
        dfnReady = false;
        console.warn('[call] neural denoise unavailable', e instanceof Error ? e.message : String(e));
      });
  };

  const applyMode = (mode: ActiveNoiseMode) => {
    if (!ctx || !dry || !wet || !preNr || !hp || !lowShelf || !presence || !air || !comp || !limiter || !gate || !deEss || !makeup) return;
    const noise = aggressiveMode(mode);
    const voice = mode === 'voice';
    const prefs = getAudioPrefs();
    const studio = prefs.voiceChain;
    const compression = prefs.autoCompression;
    dry.gain.value = mode === 'off' ? 1 : 0;
    wet.gain.value = mode === 'off' ? 0 : 1;
    // Срез низа и гул: всегда в обрабатывающей ветке, в том числе в «Голосе».
    hp.frequency.value = 90;
    hp.Q.value = 0.707;
    lowShelf.gain.value = noise ? -4 : studio ? -2.5 : -1.5;
    presence.gain.value = studio ? 2 : noise ? 1 : 0;
    air.gain.value = studio ? 1.5 : 0;
    // Автокомпрессия (по умолчанию включена): −18 дБ, 3:1, 5 мс / 120 мс.
    comp.threshold.value = compression ? -18 : 0;
    comp.ratio.value = compression ? 3 : 1;
    comp.knee.value = 6;
    comp.attack.value = 0.005;
    comp.release.value = 0.12;
    // Лимитер-предохранитель: потолок −1 dBFS.
    limiter.threshold.value = compression ? -1 : 0;
    limiter.ratio.value = compression ? 20 : 1;
    limiter.attack.value = 0.001;
    limiter.release.value = 0.08;
    // «Нейросеть» грузит модель в фоне; до готовности звук идёт через RNNoise-ветку.
    // В тестовом мониторе второй экземпляр модели не грузим.
    if (mode === 'neural' && !dfnReady && !monitor) ensureNeural();
    // Вне «Шума» гейт всегда открыт; в «Шуме» его ведёт VAD-таймер ниже.
    if (!noise || voice) gate.gain.setTargetAtTime(1, ctx.currentTime, 0.02);
    routeWet();
  };

  const processor = {
    name: 'kinto-voice',
    processedTrack: undefined as MediaStreamTrack | undefined,
    async init(opts: { track: MediaStreamTrack }) {
      destroyed = false;
      generation += 1;
      ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
      await ctx.resume().catch(() => undefined);
      const c = ctx;
      source = c.createMediaStreamSource(new MediaStream([opts.track]));
      const analyser = c.createAnalyser();
      analyser.fftSize = 2048;
      source.connect(analyser);
      // Второй анализатор - после лимитера: по нему AGC держит целевой уровень.
      const outAnalyser = c.createAnalyser();
      outAnalyser.fftSize = 1024;

      dry = c.createGain();
      wet = c.createGain();
      preNr = c.createGain();
      gate = c.createGain();
      hp = c.createBiquadFilter();
      hp.type = 'highpass';
      humA = c.createBiquadFilter();
      humA.type = 'notch';
      humA.frequency.value = 50;
      humA.Q.value = 24;
      humB = c.createBiquadFilter();
      humB.type = 'notch';
      humB.frequency.value = 100;
      humB.Q.value = 24;
      lowShelf = c.createBiquadFilter();
      lowShelf.type = 'lowshelf';
      lowShelf.frequency.value = 180;
      presence = c.createBiquadFilter();
      presence.type = 'peaking';
      presence.frequency.value = 3000;
      presence.Q.value = 0.8;
      air = c.createBiquadFilter();
      air.type = 'highshelf';
      air.frequency.value = 8000;
      comp = c.createDynamicsCompressor();
      deEss = c.createBiquadFilter();
      deEss.type = 'peaking';
      deEss.frequency.value = 6500;
      deEss.Q.value = 1.4;
      deEss.gain.value = 0;
      limiter = c.createDynamicsCompressor();
      limiter.knee.value = 0;
      makeup = c.createGain();
      makeup.gain.value = 1.4;

      // RNNoise (10 мс кадров при 48 кГц) грузится отдельным ворклетом из public. Нет его - агрессивный
      // режим держится на гейте. Пробуем два пути: абсолютный и относительный.
      rnnoise = null;
      try {
        if (typeof AudioWorkletNode !== 'undefined' && c.audioWorklet) {
          let moduleLoaded = false;
          for (const path of WORKLET_PATHS) {
            try {
              await c.audioWorklet.addModule(path);
              moduleLoaded = true;
              break;
            } catch {
              /* пробуем следующий путь */
            }
          }
          if (moduleLoaded) rnnoise = new AudioWorkletNode(c, 'NoiseSuppressorWorklet');
        }
      } catch {
        rnnoise = null;
      }
      hasRnnoise = rnnoise !== null;
      if (!hasRnnoise) console.warn('[call] RNNoise worklet unavailable, falling back to gate');

      const sum = c.createGain();
      source.connect(dry).connect(sum);
      // Обрабатывающая ветка: ФВЧ → нотчи гула → низкая полка → шумодав → гейт → динамика.
      source.connect(hp).connect(humA).connect(humB).connect(lowShelf).connect(preNr);
      // Вход в денойзер подключает routeWet(): RNNoise, DeepFilterNet3 или напрямую.
      // Гейт - сразу после шумодава, до компрессора: компрессор не поднимает остатки шума.
      gate.connect(comp).connect(presence).connect(air).connect(deEss).connect(limiter).connect(wet).connect(sum);
      limiter.connect(outAnalyser);

      // Ползунок громкости микрофона (0–200 %) в конце цепочки: он масштабирует готовый сигнал,
      // а не упирается в компрессор. Насыщение (tanh) вместо жёсткого клиппа.
      const gain = c.createGain();
      gain.gain.value = getAudioPrefs().micGain;
      const sat = c.createWaveShaper();
      const curve = new Float32Array(1024);
      for (let i = 0; i < curve.length; i += 1) {
        const x = (i / (curve.length - 1)) * 2 - 1;
        curve[i] = Math.tanh(x * 1.4) / Math.tanh(1.4);
      }
      sat.curve = curve;
      sat.oversample = '2x';
      const dest = c.createMediaStreamDestination();
      sum.connect(makeup).connect(gain).connect(sat).connect(dest);
      // Анализаторы - ветки без выхода в колонки; нулевой тап к destination гарантирует,
      // что браузер их обрабатывает (иначе часть движков отдаёт нули).
      const silentTap = c.createGain();
      silentTap.gain.value = 0;
      analyser.connect(silentTap);
      outAnalyser.connect(silentTap);
      silentTap.connect(dest);

      nodes.push(analyser, outAnalyser, dry, wet, preNr, gate, hp, humA, humB, lowShelf, presence, air, comp, deEss, limiter, makeup, sum, gain, sat, silentTap, ...(rnnoise ? [rnnoise] : []));
      const requestedMode = (): ActiveNoiseMode => {
        const p = getAudioPrefs();
        return resolveNoiseMode(effectiveNoiseMode(p), ambient.get(), activeMode);
      };
      activeMode = requestedMode();
      applyMode(activeMode);

      unsubscribe = useAudioPrefs.subscribe((st, prev) => {
        if (st.micGain !== prev.micGain) gain.gain.value = st.micGain;
        if (
          st.noiseMode !== prev.noiseMode ||
          st.noiseSuppression !== prev.noiseSuppression ||
          st.voiceChain !== prev.voiceChain ||
          st.autoCompression !== prev.autoCompression
        ) {
          activeMode = requestedMode();
          applyMode(activeMode);
        }
      });

      // Индикатор фона, авто-режим, гул, де-эссер, AGC и VAD гейта: RMS и спектр раз в 50 мс.
      const buf = new Float32Array(analyser.fftSize);
      const freq = new Float32Array(analyser.frequencyBinCount);
      const outBuf = new Float32Array(outAnalyser.fftSize);
      const binHz = c.sampleRate / analyser.fftSize;
      const band = (lo: number, hi: number): number => {
        const from = Math.max(0, Math.round(lo / binHz));
        const to = Math.min(freq.length - 1, Math.round(hi / binHz));
        let sum = 0;
        for (let k = from; k <= to; k += 1) sum += Math.pow(10, freq[k] / 10);
        return sum / Math.max(1, to - from + 1);
      };
      const tone = (hz: number): number => {
        const k = Math.round(hz / binHz);
        let sum = 0;
        for (let d = -1; d <= 1; d += 1) {
          const j = Math.max(0, Math.min(freq.length - 1, k + d));
          sum += Math.pow(10, freq[j] / 10);
        }
        return sum;
      };
      meterTimer = setInterval(() => {
        if (!ctx || !gate) return;
        analyser.getFloatTimeDomainData(buf);
        let sumSq = 0;
        for (let i = 0; i < buf.length; i += 1) sumSq += buf[i] * buf[i];
        const frameRms = Math.sqrt(sumSq / buf.length) * 32768;
        const floor = ambient.push(frameRms);
        const next = requestedMode();
        if (next !== activeMode) {
          activeMode = next;
          applyMode(activeMode);
        }
        // VAD: речь заметно громче фона. Удержание 250 мс не даёт гейту щёлкать на слогах.
        const speech = frameRms >= Math.max(80, vadFloor * 2);
        if (!speech) vadFloor = frameRms < vadFloor ? vadFloor * 0.8 + frameRms * 0.2 : Math.min(8000, vadFloor * 1.01);
        gateHang = speech ? GATE_HANG_MS : Math.max(0, gateHang - METER_MS);
        if (aggressiveMode(activeMode)) {
          // С RNNoise гейт только добирает остатки (−6 дБ в паузах), без него - давит жёстко.
          const target = gateHang > 0 ? 1 : hasRnnoise ? 0.5 : 0.12;
          gate.gain.setTargetAtTime(target, ctx.currentTime, target > gate.gain.value ? 0.015 : 0.1);
        }

        // Спектр: детект сетевой наводки и работа де-эссера.
        analyser.getFloatFrequencyData(freq);
        const hum50 = tone(50) + tone(100) + tone(150);
        const hum60 = tone(60) + tone(120) + tone(180);
        const reference = band(200, 4000) + 1e-12;
        const candidate: 50 | 60 = hum50 >= hum60 ? 50 : 60;
        const candidatePower = Math.max(hum50, hum60);
        if (candidatePower > reference * 6) {
          humVotes = candidate === humCandidate ? Math.min(6, humVotes + 1) : 0;
          humCandidate = candidate;
          if (humVotes >= 4 && humA && humB) {
            humA.frequency.setTargetAtTime(candidate, ctx.currentTime, 0.2);
            humB.frequency.setTargetAtTime(candidate * 2, ctx.currentTime, 0.2);
          }
        } else {
          humVotes = Math.max(0, humVotes - 1);
        }
        const prefs = getAudioPrefs();
        if (deEss && prefs.autoCompression) {
          const highDb = 10 * Math.log10(band(4000, 8000) + 1e-12);
          const speechDb = 10 * Math.log10(band(300, 3000) + 1e-12);
          const harsh = highDb - speechDb;
          // Защита высоких: шипящие не должны быть громче речевой полосы.
          const reduce = harsh > -8 ? Math.min(8, (harsh + 8) * 1.2) : 0;
          deEss.gain.setTargetAtTime(-reduce, ctx.currentTime, 0.05);
        } else if (deEss) {
          deEss.gain.setTargetAtTime(0, ctx.currentTime, 0.05);
        }

        // AGC: если системный AGC выключен, мягко подтягиваем уровень после лимитера.
        if (makeup) {
          outAnalyser.getFloatTimeDomainData(outBuf);
          let outSq = 0;
          for (let i = 0; i < outBuf.length; i += 1) outSq += outBuf[i] * outBuf[i];
          const outRms = Math.sqrt(outSq / outBuf.length);
          const want = prefs.autoCompression && !prefs.autoGainControl && outRms > 0.005 ? Math.max(0.5, Math.min(2.2, 0.08 / outRms)) : 1.4;
          makeup.gain.setTargetAtTime(want, ctx.currentTime, 0.3);
        }

        // Перегрузка нейромодели: честно откатываемся на RNNoise, а не теряем кадры.
        if (dfnReady && useNeuralDenoise.getState().detail.includes('не успевает')) {
          dfnReady = false;
          console.warn('[call] neural denoise overloaded, falling back to RNNoise');
          applyMode(activeMode);
        }

        const now = Date.now();
        // Тестовый монитор не подменяет индикатор фона/режима активного звонка.
        if (!monitor && now - publishAt >= 1000) {
          publishAt = now;
          useNoiseControl.getState().setAmbient(Math.round(floor), activeMode, 'web');
        }
      }, METER_MS);

      processor.processedTrack = dest.stream.getAudioTracks()[0];
    },
    async restart(opts: { track: MediaStreamTrack }) {
      await processor.destroy();
      await processor.init(opts);
    },
    async destroy() {
      destroyed = true;
      generation += 1;
      if (meterTimer) clearInterval(meterTimer);
      meterTimer = null;
      try {
        unsubscribe?.();
        source?.disconnect();
        nodes.forEach((n) => n.disconnect());
      } catch {
        /* уже отключено */
      }
      try {
        neural?.dispose();
      } catch {
        /* узел мог не создаться */
      }
      neural = null;
      neuralLoading = false;
      dfnReady = false;
      wetRoute = null;
      humVotes = 0;
      try {
        await ctx?.close();
      } catch {
        /* уже закрыт */
      }
      ctx = null;
      nodes.length = 0;
      source = null;
      dry = wet = preNr = gate = null;
      hp = humA = humB = lowShelf = presence = air = deEss = null;
      comp = limiter = null;
      makeup = null;
      rnnoise = null;
      hasRnnoise = false;
      processor.processedTrack = undefined;
      // Тестовый монитор не трогает состояние звонка: его индикатор и статус нейромодели остаются.
      if (!monitor) {
        useNoiseControl.getState().reset();
        useNeuralDenoise.getState().reset();
      }
    },
  };
  return processor as unknown as TrackProcessor<Track.Kind.Audio>;
}
