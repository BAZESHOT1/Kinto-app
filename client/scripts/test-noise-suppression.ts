/**
 * Проверка шумодава kMesh в node: спектральное вычитание не должно клиппировать,
 * обязано гасить чистый шум и повышать SNR синтетического «голоса» (модулированный тон).
 * Запуск: npx esbuild scripts/test-noise-suppression.ts --bundle --platform=node --format=cjs --outfile=.tmp/noise-test.cjs && node .tmp/noise-test.cjs
 */
import { createNoiseGate, rms16 } from '../src/call/noiseControl';

const RATE = 16000;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Чистый «голос»: 440 Гц с слоговой огибающей и паузами. */
function cleanVoice(n: number): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const t = i / RATE;
    const syllable = Math.pow(Math.max(0, Math.sin(2 * Math.PI * 3 * t)), 2);
    const pause = (t % 1.7) < 1.2 ? 1 : 0;
    out[i] = Math.sin(2 * Math.PI * 440 * t) * 8000 * syllable * pause;
  }
  return out;
}

function whiteNoise(n: number, rnd: () => number): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) out[i] = (rnd() * 2 - 1) * 32768;
  return out;
}

function mix(a: Float32Array, b: Float32Array, noiseGain: number): Int16Array {
  const out = new Int16Array(a.length);
  for (let i = 0; i < a.length; i += 1) {
    const v = Math.round(a[i] + b[i] * noiseGain);
    out[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
  }
  return out;
}

function toFloat(pcm: Int16Array): Float32Array {
  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i += 1) out[i] = pcm[i];
  return out;
}

/** SNR по проекции на чистый сигнал; сдвиг выхода ищется в окне (STFT даёт задержку). */
function bestSnr(clean: Float32Array, out: Float32Array, from: number, maxLag = 260): number {
  let best = -Infinity;
  for (let lag = 0; lag <= maxLag; lag += 1) {
    // прямая корреляция с учётом lag: out[i] соответствует clean[i - lag]
    let xy = 0;
    let xx = 0;
    for (let i = from; i < clean.length; i += 1) {
      const j = i - lag;
      if (j < 0) continue;
      xy += clean[j] * out[i];
      xx += clean[j] * clean[j];
    }
    const g = xx > 0 ? xy / xx : 0;
    let sig = 0;
    let res = 0;
    for (let i = from; i < clean.length; i += 1) {
      const j = i - lag;
      const s = j >= 0 ? g * clean[j] : 0;
      sig += s * s;
      res += (out[i] - s) * (out[i] - s);
    }
    const snr = 10 * Math.log10((sig + 1e-9) / (res + 1e-9));
    if (snr > best) best = snr;
  }
  return best;
}

let failed = 0;
function check(name: string, ok: boolean, detail: string): void {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${detail}`);
  if (!ok) failed += 1;
}

// 1. Тишина остаётся тишиной.
{
  const gate = createNoiseGate(() => 'noise', RATE);
  const pcm = new Int16Array(3200);
  gate.process(pcm);
  check('silence stays silence', pcm.every((v) => v === 0), `max=${Math.max(...Array.from(pcm, Math.abs))}`);
}

// 2. Полная шкала не клиппирует и не даёт NaN.
{
  const gate = createNoiseGate(() => 'noise', RATE);
  const rnd = mulberry32(7);
  const pcm = mix(new Float32Array(16000), whiteNoise(16000, rnd), 1);
  gate.process(pcm);
  let max = 0;
  let bad = false;
  for (const v of pcm) {
    if (!Number.isFinite(v)) bad = true;
    max = Math.max(max, Math.abs(v));
  }
  check('full scale no clip', !bad && max <= 32767, `max=${max}`);
}

// 3. SNR: «голос» + шум 5 дБ → после шумодава заметно выше.
{
  const gate = createNoiseGate(() => 'noise', RATE);
  const rnd = mulberry32(11);
  const clean = cleanVoice(RATE * 4);
  const noise = whiteNoise(clean.length, rnd);
  // Калибровка шума под SNR ≈ 5 дБ по всей длине.
  let cs = 0;
  let ns = 0;
  for (let i = 0; i < clean.length; i += 1) {
    cs += clean[i] * clean[i];
    ns += noise[i] * noise[i];
  }
  const noiseGain = Math.sqrt(cs / ns) * Math.pow(10, -5 / 20);
  const pcm = mix(clean, noise, noiseGain);
  const input = toFloat(pcm);
  gate.process(pcm);
  const output = toFloat(pcm);
  const before = bestSnr(clean, input, 3200);
  const after = bestSnr(clean, output, 3200);
  check('snr improved', after > before + 6, `before=${before.toFixed(1)}dB after=${after.toFixed(1)}dB gain=${(after - before).toFixed(1)}dB`);
}

// 4. Чистый шум давится по RMS.
{
  const gate = createNoiseGate(() => 'noise', RATE);
  const rnd = mulberry32(23);
  const pcm = mix(new Float32Array(16000), whiteNoise(16000, rnd), 1);
  const before = rms16(pcm);
  gate.process(pcm);
  const after = rms16(pcm.subarray(4800));
  check('noise attenuated', after < before * 0.75, `before=${before.toFixed(0)} after=${after.toFixed(0)}`);
}

// 5. Режим «Выкл» пропускает отсчёты как есть.
{
  const gate = createNoiseGate(() => 'off', RATE);
  const rnd = mulberry32(31);
  const pcm = mix(cleanVoice(3200), whiteNoise(3200, rnd), 0.2);
  const copy = pcm.slice();
  gate.process(pcm);
  check('off is bypass', pcm.every((v, i) => v === copy[i]), 'samples untouched');
}

// 6. Режим «Голос» не делает спектрального вычитания (только срез низа).
{
  const gate = createNoiseGate(() => 'voice', RATE);
  const rnd = mulberry32(41);
  const pcm = mix(cleanVoice(16000), whiteNoise(16000, rnd), 0.1);
  const before = rms16(pcm);
  gate.process(pcm);
  const after = rms16(pcm.subarray(1600));
  check('voice keeps level', after > before * 0.8, `before=${before.toFixed(0)} after=${after.toFixed(0)}`);
}

// 7. Любая нарезка на куски даёт тот же поток: очередь STFT не теряет и не вставляет отсчёты.
{
  const rnd = mulberry32(53);
  const clean = cleanVoice(32000);
  const noise = whiteNoise(clean.length, rnd);
  const signal = mix(clean, noise, 0.15);
  const run = (chunk: number): Int16Array => {
    const gate = createNoiseGate(() => 'noise', RATE);
    const pcm = signal.slice();
    for (let off = 0; off < pcm.length; off += chunk) gate.process(pcm.subarray(off, Math.min(pcm.length, off + chunk)));
    return pcm;
  };
  const a = run(320);
  const b = run(960);
  let maxDiff = 0;
  for (let i = 0; i < a.length; i += 1) maxDiff = Math.max(maxDiff, Math.abs(a[i] - b[i]));
  check('chunking invariant', maxDiff <= 1, `maxDiff=${maxDiff}`);
}

if (failed) {
  console.error(`${failed} check(s) failed`);
  process.exit(1);
}
console.log('all noise-suppression checks passed');
