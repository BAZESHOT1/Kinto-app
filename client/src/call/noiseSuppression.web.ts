/**
 * Обработка голоса микрофона для web и Windows (Electron).
 *
 * Режимы шумоподавления (см. noiseControl.ts):
 *   «Шум»   — агрессивно: RNNoise (WASM-ворклет) + остаточный гейт + срез гула и EQ/компрессия;
 *   «Голос»  — бережно: студийная цепочка (фильтр гула, присутствие, мягкая компрессия) без гейта;
 *   «Выкл»   — только усиление микрофона и мягкое насыщение;
 *   «Авто»   — режим выбирается по уровню фона (RMS с анализатора): тихо → «Голос», шумно → «Шум».
 *
 * Цепочка: источник → (сухая ветка | ветка обработки) → сумма → компенсация → усиление → насыщение → выход.
 * В ветке обработки: RNNoise (только «Шум») → ФВЧ → гейт → EQ → компрессор → лимитер.
 * Гейт управляется VAD с удержанием 250 мс, чтобы не срезать атаки слов; после RNNoise он мягкий
 * (добирает остатки), без RNNoise — жёсткий. Если WebAudio недоступен или инициализация упала —
 * звонок идёт без обработки.
 */
import type { TrackProcessor, Track } from 'livekit-client';
import { effectiveNoiseMode, getAudioPrefs, useAudioPrefs } from './audioPrefs';
import { createAmbientFloor, resolveNoiseMode, useNoiseControl, type ActiveNoiseMode } from './noiseControl';

/** Как часто меряем фон/VAD. 50 мс хватает для удержания онсетов и почти не стоит CPU. */
const METER_MS = 50;
/** Удержание гейта после речи: слово не обрывается на затухании. */
const GATE_HANG_MS = 250;
/** Пути ворклета: сначала корень сайта (Expo public), затем относительный (подпапка хостинга). */
const WORKLET_PATHS = ['/rnnoise-worklet.js', 'rnnoise-worklet.js'];

export function createNoiseProcessor(): TrackProcessor<Track.Kind.Audio> | null {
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
  let voiceIn: GainNode | null = null;
  let gate: GainNode | null = null;
  let hp: BiquadFilterNode | null = null;
  let boom: BiquadFilterNode | null = null;
  let presence: BiquadFilterNode | null = null;
  let air: BiquadFilterNode | null = null;
  let comp: DynamicsCompressorNode | null = null;
  let limiter: DynamicsCompressorNode | null = null;
  let hasRnnoise = false;

  const applyMode = (mode: ActiveNoiseMode) => {
    if (!dry || !wet || !preNr || !voiceIn || !hp || !boom || !presence || !air || !comp || !limiter || !gate) return;
    const noise = mode === 'noise';
    const voice = mode === 'voice';
    const prefs = getAudioPrefs();
    const studio = prefs.voiceChain;
    dry.gain.value = mode === 'off' ? 1 : 0;
    wet.gain.value = mode === 'off' ? 0 : 1;
    // RNNoise стоит в этой же ветке последовательно (если загрузился); гейт добирает агрессивность без него.
    preNr.gain.value = noise ? 1 : 0;
    voiceIn.gain.value = voice ? 1 : 0;
    hp.frequency.value = noise ? 110 : 90;
    boom.gain.value = noise ? -4 : studio ? -2.5 : 0;
    presence.gain.value = noise ? 2.5 : studio ? 2 : 0;
    air.gain.value = noise ? 1.5 : studio ? 1.5 : 0;
    comp.threshold.value = noise ? -30 : studio ? -26 : 0;
    comp.ratio.value = noise ? 4 : studio ? 3 : 1;
    limiter.threshold.value = noise ? -2 : -3;
    // Вне «Шума» гейт всегда открыт; в «Шуме» его ведёт VAD-таймер ниже.
    if (!noise) gate.gain.setTargetAtTime(1, ctx?.currentTime ?? 0, 0.02);
  };

  const processor = {
    name: 'kinto-voice',
    processedTrack: undefined as MediaStreamTrack | undefined,
    async init(opts: { track: MediaStreamTrack }) {
      ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
      await ctx.resume().catch(() => undefined);
      const c = ctx;
      source = c.createMediaStreamSource(new MediaStream([opts.track]));
      const analyser = c.createAnalyser();
      analyser.fftSize = 2048;
      source.connect(analyser);

      dry = c.createGain();
      wet = c.createGain();
      preNr = c.createGain();
      voiceIn = c.createGain();
      gate = c.createGain();
      hp = c.createBiquadFilter();
      hp.type = 'highpass';
      hp.Q.value = 0.707;
      boom = c.createBiquadFilter();
      boom.type = 'peaking';
      boom.frequency.value = 220;
      boom.Q.value = 0.9;
      presence = c.createBiquadFilter();
      presence.type = 'peaking';
      presence.frequency.value = 3000;
      presence.Q.value = 0.8;
      air = c.createBiquadFilter();
      air.type = 'highshelf';
      air.frequency.value = 8000;
      comp = c.createDynamicsCompressor();
      comp.knee.value = 14;
      comp.attack.value = 0.006;
      comp.release.value = 0.16;
      limiter = c.createDynamicsCompressor();
      limiter.knee.value = 0;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.001;
      limiter.release.value = 0.08;

      // RNNoise (10 мс кадров при 48 кГц) грузится отдельным ворклетом из public. Нет его — агрессивный
      // режим держится на гейте. Пробуем два пути: абсолютный и относительный.
      let rnnoise: AudioWorkletNode | null = null;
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
      source.connect(preNr);
      if (rnnoise) preNr.connect(rnnoise).connect(hp);
      else preNr.connect(hp);
      source.connect(voiceIn).connect(hp);
      // Гейт — сразу после RNNoise/ФВЧ, до EQ и компрессора: компрессор не поднимает остатки шума.
      hp.connect(gate).connect(boom).connect(presence).connect(air).connect(comp).connect(limiter).connect(wet).connect(sum);

      // Компенсация после компрессии (+4 дБ) и ползунок громкости микрофона (0–200 %) в конце цепочки:
      // он масштабирует готовый сигнал, а не упирается в компрессор. Насыщение (tanh) вместо жёсткого клиппа.
      const makeup = c.createGain();
      makeup.gain.value = 1.6;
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

      nodes.push(analyser, dry, wet, preNr, voiceIn, gate, hp, boom, presence, air, comp, limiter, sum, makeup, gain, sat, ...(rnnoise ? [rnnoise] : []));
      const requestedMode = (): ActiveNoiseMode => {
        const p = getAudioPrefs();
        return resolveNoiseMode(effectiveNoiseMode(p), ambient.get(), activeMode);
      };
      activeMode = requestedMode();
      applyMode(activeMode);

      unsubscribe = useAudioPrefs.subscribe((st, prev) => {
        if (st.micGain !== prev.micGain) gain.gain.value = st.micGain;
        if (st.noiseMode !== prev.noiseMode || st.noiseSuppression !== prev.noiseSuppression || st.voiceChain !== prev.voiceChain) {
          activeMode = requestedMode();
          applyMode(activeMode);
        }
      });

      // Индикатор фона, авто-режим и VAD гейта: RMS с анализатора раз в 50 мс.
      const buf = new Float32Array(analyser.fftSize);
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
        // Порог считается по отдельному фону, который не растёт от самой речи.
        const speech = frameRms >= Math.max(80, vadFloor * 2);
        if (!speech) vadFloor = frameRms < vadFloor ? vadFloor * 0.8 + frameRms * 0.2 : Math.min(8000, vadFloor * 1.01);
        gateHang = speech ? GATE_HANG_MS : Math.max(0, gateHang - METER_MS);
        if (activeMode === 'noise') {
          // С RNNoise гейт только добирает остатки (−6 дБ в паузах), без него — давит жёстко.
          const target = gateHang > 0 ? 1 : hasRnnoise ? 0.5 : 0.12;
          gate.gain.setTargetAtTime(target, ctx.currentTime, target > gate.gain.value ? 0.015 : 0.1);
        }
        const now = Date.now();
        if (now - publishAt >= 1000) {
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
        await ctx?.close();
      } catch {
        /* уже закрыт */
      }
      ctx = null;
      nodes.length = 0;
      source = null;
      dry = wet = preNr = voiceIn = gate = null;
      hp = boom = presence = air = comp = limiter = null;
      hasRnnoise = false;
      processor.processedTrack = undefined;
      useNoiseControl.getState().reset();
    },
  };
  return processor as unknown as TrackProcessor<Track.Kind.Audio>;
}
