/**
 * Проверка полной голосовой цепочки звонка в node:
 *  - частотая характеристика: ФВЧ режет бас, нотч давит сетевой гул, голосовая полоса цела;
 *  - компрессор выравнивает громкий крик, лимитер держит потолок −1 dBFS;
 *  - де-эссер приглушает шипящие;
 *  - AGC поднимает тихую речь и не клиппует;
 *  - на синтетическом «плохом звонке» (гул 50 Гц + бас + громкая речь + клики клавиатуры)
 *    измеряется прирост SNR, снижение пика и низкочастотной энергии;
 *  - стоимость кадра укладывается в бюджет 5 мс.
 * Запуск: npx esbuild scripts/test-voice-chain.ts --bundle --platform=node --format=cjs --outfile=.tmp/voice-chain-test.cjs && node .tmp/voice-chain-test.cjs
 */
import { createAgc, createHumNotch, createVoiceChain, goertzelPower, rms16 } from '../src/call/noiseControl';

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

/** Голосоподобный сигнал: основной тон 150 Гц с гармониками, слоги и паузы. */
function cleanVoice(n: number, amp = 6000): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const t = i / RATE;
    const f0 = 150 + 15 * Math.sin(2 * Math.PI * 0.7 * t);
    const syllable = Math.pow(Math.max(0, Math.sin(2 * Math.PI * 3.1 * t)), 2);
    const pause = t % 1.7 < 1.2 ? 1 : 0;
    let v = 0;
    for (let h = 1; h <= 6; h += 1) v += Math.sin(2 * Math.PI * f0 * h * t) / h;
    out[i] = (v / 2.4) * amp * syllable * pause;
  }
  return out;
}

function sine(n: number, hz: number, amp: number): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) out[i] = Math.sin((2 * Math.PI * hz * i) / RATE) * amp;
  return out;
}

function toPcm(signal: Float32Array): Int16Array {
  const out = new Int16Array(signal.length);
  for (let i = 0; i < signal.length; i += 1) {
    const v = Math.round(signal[i]);
    out[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
  }
  return out;
}

function toFloat(pcm: Int16Array): Float32Array {
  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i += 1) out[i] = pcm[i];
  return out;
}

function run(pcm: Int16Array, mode: 'noise' | 'voice' | 'off' = 'noise', options = {}): Int16Array {
  const chain = createVoiceChain(() => mode, RATE, options);
  const out = pcm.slice();
  for (let off = 0; off < out.length; off += 320) chain.process(out.subarray(off, Math.min(out.length, off + 320)));
  return out;
}

function peak(pcm: Int16Array): number {
  let m = 0;
  for (let i = 0; i < pcm.length; i += 1) m = Math.max(m, Math.abs(pcm[i]));
  return m;
}

/** SNR по проекции на чистый сигнал при заданном сдвиге (STFT даёт задержку). */
function fitSnr(clean: Float32Array, out: Float32Array, from: number, lag: number): number {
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
  return 10 * Math.log10((sig + 1e-9) / (res + 1e-9));
}

/** Лучший сдвиг и общий SNR.
 * Сегментный SNR (окна 200 мс со своей оптимальной громкостью) честнее для цепочки
 * с компрессором и AGC: медленная смена усиления не считается ухудшением. */
function bestSnr(clean: Float32Array, out: Float32Array, from: number, maxLag = 260): { value: number; lag: number } {
  let best = -Infinity;
  let bestLag = 0;
  for (let lag = 0; lag <= maxLag; lag += 1) {
    const snr = fitSnr(clean, out, from, lag);
    if (snr > best) {
      best = snr;
      bestLag = lag;
    }
  }
  return { value: best, lag: bestLag };
}

function segmentalSnr(clean: Float32Array, out: Float32Array, from: number, lag: number, win = 3200): number {
  let total = 0;
  let count = 0;
  for (let start = from; start + win <= clean.length; start += win) {
    const end = start + win;
    // Паузы не считаем: там эталон почти ноль, и любой остаток шума даёт −∞ дБ.
    let ce = 0;
    for (let i = start; i < end; i += 1) ce += clean[i] * clean[i];
    if (Math.sqrt(ce / win) < 50) continue;
    let xy = 0;
    let xx = 0;
    for (let i = start; i < end; i += 1) {
      const j = i - lag;
      if (j < 0) continue;
      xy += clean[j] * out[i];
      xx += clean[j] * clean[j];
    }
    const g = xx > 0 ? xy / xx : 0;
    let sig = 0;
    let res = 0;
    for (let i = start; i < end; i += 1) {
      const j = i - lag;
      const s = j >= 0 ? g * clean[j] : 0;
      sig += s * s;
      res += (out[i] - s) * (out[i] - s);
    }
    total += 10 * Math.log10((sig + 1e-9) / (res + 1e-9));
    count += 1;
  }
  return count ? total / count : fitSnr(clean, out, from, lag);
}

/** Энергия в узкой полосе вокруг частоты (дБ) по всему кадру. */
function toneDb(pcm: Int16Array, hz: number): number {
  return 10 * Math.log10(goertzelPower(pcm, hz, RATE) + 1e-12);
}

let failed = 0;
function check(name: string, ok: boolean, detail: string): void {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${detail}`);
  if (!ok) failed += 1;
}

// 1. Частотная характеристика: ФВЧ (2-й порядок, 90 Гц) режет низ, голосовая полоса цела.
{
  const staticChain = { denoise: false, gate: false, compression: false, agc: false, humNotch: false };
  const response = (hz: number): number => {
    const input = toPcm(sine(RATE, hz, 4000));
    const output = run(input, 'noise', staticChain);
    // После прогрева фильтров и огибающих: первые 400 мс не считаем.
    const before = rms16(input.subarray(6400));
    const after = rms16(output.subarray(6400));
    return 20 * Math.log10((after + 1e-9) / (before + 1e-9));
  };
  const at60 = response(60);
  const at80 = response(80);
  const at200 = response(200);
  const at1k = response(1000);
  check('high-pass cuts bass', at60 < -6 && at80 < -3, `60 Гц: ${at60.toFixed(1)} dB, 80 Гц: ${at80.toFixed(1)} dB`);
  check('speech band preserved', Math.abs(at200) < 1.5 && Math.abs(at1k) < 1.5, `200 Гц: ${at200.toFixed(1)} dB, 1 кГц: ${at1k.toFixed(1)} dB`);
}

// 1b. Нотч сетевого гула: 50 и 60 Гц давятся, середина голоса - нет.
{
  const notchChain = { denoise: false, gate: false, compression: false, agc: false, humNotch: true };
  const notchResponse = (hz: number): number => {
    const input = toPcm(sine(RATE, hz, 4000));
    const output = run(input, 'noise', notchChain);
    return 20 * Math.log10((rms16(output.subarray(6400)) + 1e-9) / (rms16(input.subarray(6400)) + 1e-9));
  };
  const at50 = notchResponse(50);
  const at60 = notchResponse(60);
  check('hum notches 50/60 Hz', at50 < -15 && at60 < -15, `50 Гц: ${at50.toFixed(1)} dB, 60 Гц: ${at60.toFixed(1)} dB`);
}

// 2. Детект сетевой частоты: 60 Гц распознаётся как 60, а не 50.
{
  const hum = createHumNotch(RATE);
  const pcm = toPcm(sine(RATE, 60, 3000));
  for (let off = 0; off < pcm.length; off += 320) hum.process(pcm.subarray(off, Math.min(pcm.length, off + 320)));
  check('hum detector picks 60 Hz', hum.mains === 60, `mains=${hum.mains}`);
}

// 3. Компрессор: громкий крик опускается, тихая речь не давится.
{
  const loudIn = toPcm(sine(RATE, 1000, 20000));
  const loudOut = run(loudIn, 'noise', { denoise: false, gate: false, agc: false, humNotch: false });
  const quietIn = toPcm(sine(RATE, 1000, 800));
  const quietOut = run(quietIn, 'noise', { denoise: false, gate: false, agc: false, humNotch: false });
  const loudDb = 20 * Math.log10(rms16(loudOut.subarray(3200)) / rms16(loudIn.subarray(3200)));
  const quietDb = 20 * Math.log10(rms16(quietOut.subarray(3200)) / rms16(quietIn.subarray(3200)));
  check('compressor tames loud input', loudDb < -4, `громкий: ${loudDb.toFixed(1)} dB`);
  check('compressor leaves quiet input', Math.abs(quietDb) < 1.5, `тихий: ${quietDb.toFixed(1)} dB`);
}

// 4. Лимитер: потолок −1 dBFS держится даже на перегрузе.
{
  const pcm = toPcm(sine(RATE, 500, 32000));
  const out = run(pcm, 'noise', { denoise: false, gate: false, agc: false, humNotch: false });
  const ceiling = 32768 * Math.pow(10, -1 / 20);
  check('limiter ceiling', peak(out.subarray(3200)) <= ceiling + 2, `peak=${peak(out.subarray(3200))} ceiling=${Math.round(ceiling)}`);
}

// 5. Де-эссер: полоса 6 кГц приглушается, когда шипит громко.
{
  const n = RATE;
  const harsh = new Float32Array(n);
  for (let i = 0; i < n; i += 1) harsh[i] = Math.sin((2 * Math.PI * 200 * i) / RATE) * 4000 + Math.sin((2 * Math.PI * 6000 * i) / RATE) * 12000;
  const input = toPcm(harsh);
  const out = run(input, 'noise', { denoise: false, gate: false, agc: false, humNotch: false, highPassHz: 20 });
  const before = toneDb(input.subarray(3200), 6000);
  const after = toneDb(out.subarray(3200), 6000);
  check('de-esser protects highs', after < before - 2, `6 кГц: ${before.toFixed(1)} → ${after.toFixed(1)} dB`);
}

// 6. AGC: тихая речь поднимается и не клиппует (проверяем сам AGC, без VAD цепочки).
{
  const quiet = toPcm(cleanVoice(RATE * 2, 900));
  const out = quiet.slice();
  const agc = createAgc(RATE, 2500, 12);
  for (let off = 0; off < out.length; off += 320) agc.process(out.subarray(off, Math.min(out.length, off + 320)));
  const before = rms16(quiet.subarray(4800));
  const after = rms16(out.subarray(4800));
  check('agc lifts quiet speech', after > before * 1.2, `RMS ${before.toFixed(0)} → ${after.toFixed(0)}`);
  check('agc does not clip', peak(out) <= 32767, `peak=${peak(out)}`);
}

// 7. Полный «плохой звонок»: гул + бас + громкая речь + клики.
{
  const seconds = 5;
  const n = RATE * seconds;
  const base = cleanVoice(n, 5000);
  const rnd = mulberry32(99);
  const speech = new Float32Array(n);
  const noisy = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const t = i / RATE;
    // Громкий собеседник: всплески до 4x каждые 2 секунды.
    const loud = Math.max(1, 4 * Math.max(0, Math.sin(2 * Math.PI * 0.5 * t) - 0.6) * 2.5);
    const hum = Math.sin(2 * Math.PI * 50 * t) * 1500 + Math.sin(2 * Math.PI * 100 * t) * 700;
    const bass = Math.sin(2 * Math.PI * 85 * t) * 2200;
    speech[i] = base[i] * loud;
    noisy[i] = speech[i] + hum + bass + (rnd() * 2 - 1) * 350;
  }
  // Клики клавиатуры: короткие затухающие импульсы (тише речи, как настоящая клавиатура).
  for (let at = 4000; at < n; at += 2100) {
    for (let k = 0; k < 60 && at + k < n; k += 1) noisy[at + k] += (rnd() * 2 - 1) * 7000 * Math.exp(-k / 10);
  }
  const input = toPcm(noisy);
  const output = run(input, 'noise');
  // SNR меряем без компрессора/AGC (они меняют громкость по замыслу), но с ФВЧ,
  // нотчем гула, шумодавом и гейтом: это честная оценка очистки, а не громкости.
  const denoised = run(input, 'noise', { compression: false, agc: false });
  const reference = speech;
  const beforeFit = bestSnr(reference, toFloat(input), 6400);
  const afterFit = bestSnr(reference, toFloat(denoised), 6400);
  const beforeSnr = beforeFit.value;
  const afterSnr = afterFit.value;
  const beforeSeg = segmentalSnr(reference, toFloat(input), 6400, beforeFit.lag);
  const afterSeg = segmentalSnr(reference, toFloat(denoised), 6400, afterFit.lag);
  const lfBefore = toneDb(input, 50) + toneDb(input, 85) + toneDb(input, 100);
  const lfAfter = toneDb(output, 50) + toneDb(output, 85) + toneDb(output, 100);
  const lfReduction = lfBefore - lfAfter;
  // Паузы (эталон молчит) - остаточный шум; активные окна - сохранность речи.
  const inF = toFloat(input);
  const outF = toFloat(output);
  const pauseDbs: number[] = [];
  let speechIn = 0;
  let speechOut = 0;
  // Выход задержан на lag отсчётов (STFT-окно): сравниваем одинаковые моменты времени.
  const lag = afterFit.lag;
  for (let start = 6400; start + 1600 + lag < n; start += 1600) {
    let ce = 0;
    let ie = 0;
    let oe = 0;
    for (let i = start; i < start + 1600; i += 1) {
      ce += reference[i] * reference[i];
      ie += inF[i] * inF[i];
      oe += outF[i + lag] * outF[i + lag];
    }
    if (Math.sqrt(ce / 1600) < 50) {
      pauseDbs.push(10 * Math.log10((oe + 1) / (ie + 1)));
    } else if (Math.sqrt(ce / 1600) > 300) {
      speechIn += ie;
      speechOut += oe;
    }
  }
  // Медиана по паузам: одиночный клик клавиатуры не выдаёт «шум» за всю паузу.
  pauseDbs.sort((a, b) => a - b);
  const noiseFloorDb = pauseDbs.length ? pauseDbs[Math.floor(pauseDbs.length / 2)] : 0;

  const speechLevelDb = 10 * Math.log10((speechOut + 1) / (speechIn + 1));
  check(
    'bad call: SNR not degraded',
    afterSeg > beforeSeg - 0.5,
    `сегментный SNR ${beforeSeg.toFixed(1)} → ${afterSeg.toFixed(1)} dB (+${(afterSeg - beforeSeg).toFixed(1)}), общий ${beforeSnr.toFixed(1)} → ${afterSnr.toFixed(1)} dB`,
  );
  check('bad call: noise floor in pauses', noiseFloorDb < -6, `остаточный шум ${noiseFloorDb.toFixed(1)} dB`);
  // Компрессор намеренно опускает громкие всплески (см. тест компрессора), поэтому
  // допускаем просадку до −6 дБ: речь не теряется, а пики защищены.
  check('bad call: speech preserved', speechLevelDb > -6 && speechLevelDb < 3, `уровень речи ${speechLevelDb.toFixed(1)} dB`);
  check('bad call: hum/bass reduced', lfReduction > 6, `LF energy ${lfBefore.toFixed(1)} → ${lfAfter.toFixed(1)} dB (${lfReduction.toFixed(1)} dB)`);
  check('bad call: no clipping', peak(output) <= 32767, `peak=${peak(output)} (input ${peak(input)})`);
  check('bad call: level protected', peak(output) < peak(input) || peak(input) < 32000, `peak ${peak(input)} → ${peak(output)}`);
}

// 8. Стоимость кадра: < 5 мс на кадр 20 мс.
{
  const chain = createVoiceChain(() => 'noise', RATE);
  const pcm = toPcm(cleanVoice(RATE * 10, 4000));
  const t0 = performance.now();
  for (let off = 0; off < pcm.length; off += 320) chain.process(pcm.subarray(off, Math.min(pcm.length, off + 320)));
  const elapsed = performance.now() - t0;
  const perFrame = elapsed / (pcm.length / 320);
  check('frame budget < 5 ms', perFrame < 5, `${perFrame.toFixed(2)} ms/frame (${elapsed.toFixed(0)} ms total), degraded=${chain.stats.degraded}`);
}

if (failed) {
  console.error(`${failed} check(s) failed`);
  process.exit(1);
}
console.log('all voice-chain checks passed');
