/**
 * Кнопка голосового сообщения (как в Telegram):
 *  - удержание — запись, отпускание — отправка; плашка записи (оверлей на месте поля ввода)
 *    показывает таймер/уровень и зоны «Отмена» (влево) и «Фиксация» (вверх);
 *  - повести палец вверх — запись фиксируется и идёт без удержания (та же плашка, с удалением);
 *  - зафиксированную запись первое нажатие переводит в «черновик»: его можно прослушать
 *    и отправить/удалить чипом над композером (listen-before-send);
 *  - увести влево — отмена.
 *  - Черновик-ревью после записи остаётся только в kMesh-режиме (нет интернета) и
 *    только когда локальная модель расшифровки готова: там можно отправить текстом.
 *    В остальных случаях запись уходит голосовым сразу.
 * Прерывание записи (ОС, входящий звонок, уход в фон, смерть трэка/рекордера)
 * НЕ отправляет сообщение: записанное уходит в черновик (onDraft), а не в сеть.
 * Web — MediaRecorder, iOS/Android — expo-av (m4a).
 */
import React from 'react';
import { AppState, PanResponder, Platform, Pressable, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { MotiView } from 'moti';
import { useTheme } from '../../theme/useTheme';
import { LottieLoader } from '../lottie/LottieLoader';
import { useReducedMotion } from '../useReducedMotion';
import { Glass, GLASS_FILL_BUTTON } from '../Glass';
import type { PickedFile } from '../file';
import { meshVoiceEngine, meshVoiceMaxSeconds, meshVoicePath, meshVoiceToWav, MESH_VOICE_MIME, pcm16ToWav } from '../../data/voiceMesh';
import { MESH_RATE } from '../../call/meshCodecs';
import { createVoiceLeveler } from '../../call/voiceDsp';
import { useCallStore } from '../../call/callStore';
import { useStore } from '../../state/useStore';
import { stopVoice } from './voicePlayback';
import type { ViewMessage } from '../../data/messaging';
import {
  getTranscriptionModelStatus,
  getTranscriptionSupport,
  TranscribeError,
  transcribeVoice,
  type TranscribeProgress,
} from './transcribe';
import { toB64u } from '../../crypto/core';

const fmtSec = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
const LOCK_DY = -60;
const CANCEL_DX = -110;
/** Короче — не запись, а случайное касание: выбрасываем с подсказкой. */
const MIN_SECONDS = 0.8;
/** Предупреждение по kMesh за 10 с до капа: кап зависит от транспорта (60 с ESP-NOW, 30 с LoRa). */
const meshWarnAt = (cap: number) => Math.max(10, cap - 10);
/** Web-интернет: 32 кбит/с, как на native (24 кбит/с AAC там) — файл в разы меньше лимита Hub. */
const WEB_BITRATE_BPS = 32000;
/** Оценка размера web-записи для предупреждения: elapsed × bitrate (с запасом на контейнер). */
const WEB_SIZE_WARN_BYTES = 20 * 1024 * 1024;
const nowMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());

type FinishMode = 'send' | 'cancel' | 'draft' | 'preview';

/** Пики из декодированного PCM: RMS по ~100 мс, нормализация к максимуму, ужимка до ≤80 значений. */
function peaksFromPcm(data: Float32Array, sampleRate: number): number[] | undefined {
  if (!data.length) return undefined;
  const bucket = Math.max(1, Math.round(sampleRate * 0.1));
  const raw: number[] = [];
  let sq = 0;
  let n = 0;
  for (let i = 0; i < data.length; i += 1) {
    const v = data[i]!;
    sq += v * v;
    n += 1;
    if (n >= bucket) {
      raw.push(Math.sqrt(sq / n));
      sq = 0;
      n = 0;
    }
  }
  if (n) raw.push(Math.sqrt(sq / n));
  const max = Math.max(...raw);
  const scaled = max >= 0.01 ? raw.map((v) => Math.min(1, v / max) * 0.95) : raw;
  if (scaled.length <= 80) return scaled.map((v) => Math.round(v * 100) / 100);
  const out: number[] = [];
  for (let i = 0; i < 80; i += 1) {
    const from = Math.floor((i * scaled.length) / 80);
    const to = Math.max(from + 1, Math.floor(((i + 1) * scaled.length) / 80));
    let sum = 0;
    for (let j = from; j < to; j += 1) sum += scaled[j]!;
    out.push(Math.round((sum / (to - from)) * 100) / 100);
  }
  return out;
}

/* ------------------------------------------------------------ движок записи */
interface Engine {
  start(): Promise<void>;
  /** Остановить; cancel=true — выбросить запись. */
  stop(cancel: boolean): Promise<PickedFile | null>;
}

function webEngine(onInterrupted?: () => void): Engine {
  let recorder: MediaRecorder | null = null;
  let rawStream: MediaStream | null = null;
  let graphCtx: AudioContext | null = null;
  let chunks: Blob[] = [];
  let mime = '';
  let startedAt = 0;
  let interrupted = false;
  const fireInterrupted = () => {
    if (!interrupted) {
      interrupted = true;
      onInterrupted?.();
    }
  };

  /** WebAudio-цепочка записи: тот же левеллер, что у kMesh (voiceDsp), на входе MediaRecorder. */
  async function processedStream(raw: MediaStream): Promise<MediaStream | null> {
    try {
      const AC = (globalThis as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext
        ?? (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      const ctx = new AC();
      await ctx.resume().catch(() => undefined);
      if (ctx.state !== 'running') {
        void ctx.close().catch(() => undefined);
        return null;
      }
      const level = createVoiceLeveler();
      const src = ctx.createMediaStreamSource(raw);
      const proc = ctx.createScriptProcessor(1024, 1, 1);
      proc.onaudioprocess = (e) => {
        const inp = e.inputBuffer.getChannelData(0);
        const out = e.outputBuffer.getChannelData(0);
        const pcm = new Int16Array(inp.length);
        for (let i = 0; i < inp.length; i += 1) {
          const s = Math.max(-1, Math.min(1, inp[i]!));
          pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
        }
        level(pcm);
        for (let i = 0; i < pcm.length; i += 1) out[i] = pcm[i]! / 32768;
      };
      const dest = ctx.createMediaStreamDestination();
      src.connect(proc);
      proc.connect(dest);
      graphCtx = ctx;
      return dest.stream;
    } catch {
      return null;
    }
  }

  /** Пики по декодированному блобу; длиннее ~120 с не декодируем (память/время) — старая волна-псевдослучайность. */
  async function decodePeaks(blob: Blob, durationSec: number): Promise<number[] | undefined> {
    if (durationSec > 120) return undefined;
    try {
      const AC = (globalThis as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext
        ?? (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return undefined;
      const ctx = new AC();
      try {
        const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
        return peaksFromPcm(buf.getChannelData(0), buf.sampleRate);
      } finally {
        void ctx.close().catch(() => undefined);
      }
    } catch {
      return undefined;
    }
  }

  return {
    async start() {
      interrupted = false;
      const raw = await navigator.mediaDevices.getUserMedia({
        // Те же ограничения, что у kMesh-захвата: эхо/шум/AGC на стороне браузера.
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      rawStream = raw;
      raw.getAudioTracks().forEach((t) => t.addEventListener('ended', fireInterrupted));
      const stream = (await processedStream(raw)) ?? raw;
      // Сначала AAC/M4A — единый кодек со всеми нативными сборками.
      const preferred = ['audio/mp4', 'audio/mp4;codecs=mp4a.40.2', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];
      mime = preferred.find((m) => {
        try {
          return MediaRecorder.isTypeSupported(m);
        } catch {
          return false;
        }
      }) ?? '';
      const opts: MediaRecorderOptions = { audioBitsPerSecond: WEB_BITRATE_BPS };
      recorder = mime ? new MediaRecorder(stream, { ...opts, mimeType: mime }) : new MediaRecorder(stream, opts);
      recorder.onerror = () => fireInterrupted();
      chunks = [];
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };
      recorder.start(250);
      startedAt = nowMs();
    },
    stop(cancel) {
      return new Promise((resolve) => {
        const rec = recorder;
        const done = async () => {
          rawStream?.getTracks().forEach((t) => t.stop());
          rawStream = null;
          recorder = null;
          void graphCtx?.close().catch(() => undefined);
          graphCtx = null;
          if (cancel || !rec) return resolve(null);
          const type = rec.mimeType || mime || 'audio/webm';
          const blob = new Blob(chunks, { type });
          if (!blob.size) return resolve(null);
          const bytes = new Uint8Array(await blob.arrayBuffer());
          const ext = type.includes('ogg') ? 'ogg' : type.includes('mp4') ? 'm4a' : 'webm';
          const duration = startedAt ? Math.max(1, Math.round((nowMs() - startedAt) / 1000)) : undefined;
          const peaks = duration != null ? await decodePeaks(blob, duration) : undefined;
          resolve({
            name: `voice-${Date.now()}.${ext}`,
            mime: type.split(';')[0] || 'audio/webm',
            bytes,
            duration,
            ...(peaks?.length ? { peaks } : {}),
          });
        };
        if (!rec || rec.state === 'inactive') return void done();
        rec.onstop = () => void done();
        try {
          rec.stop();
        } catch {
          void done();
        }
      });
    },
  };
}

function nativeEngine(onInterrupted?: () => void): Engine {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { Audio } = require('expo-av') as typeof import('expo-av');
  let recording: InstanceType<typeof Audio.Recording> | null = null;
  // expo-av не даёт ни AEC/NS/AGC (ограничение платформы: работает то, что отдаёт железо/ОС),
  // ни декодирования m4a в PCM для пиков — у native-интернет-записей пиков нет, волна рисуется заглушкой.
  let stopped = false;
  return {
    async start() {
      stopped = false;
      const perm = await Audio.requestPermissionsAsync();
      if (!perm.granted) throw new Error('no_permission');
      await Audio.setAudioModeAsync({ allowsRecordingIOS: true, playsInSilentModeIOS: true });
      // Универсальный кодек: AAC-LC mono в M4A, 24 kHz / 24 kbps.
      // Читается и iOS (AVFoundation), и Android, и всеми браузерами;
      // 30 с ≈ 90 КБ — по mesh идёт зашифрованный объект, а не PCM.
      const preset = Audio.RecordingOptionsPresets.HIGH_QUALITY;
      const created = await Audio.Recording.createAsync({
        ...preset,
        ios: {
          ...preset.ios,
          extension: '.m4a',
          outputFormat: Audio.IOSOutputFormat.MPEG4AAC,
          audioQuality: Audio.IOSAudioQuality.MIN,
          sampleRate: 24000,
          numberOfChannels: 1,
          bitRate: 24000,
        },
        android: {
          ...preset.android,
          extension: '.m4a',
          outputFormat: Audio.AndroidOutputFormat.MPEG_4,
          audioEncoder: Audio.AndroidAudioEncoder.AAC,
          sampleRate: 24000,
          bitRate: 24000,
          numberOfChannels: 1,
        },
      });
      recording = created.recording;
      // ОС прервала запись (звонок и т.п.), а мы не останавливали сами: статус упал в isRecording=false.
      try {
        recording.setOnRecordingStatusUpdate((st) => {
          if (!stopped && !st.isRecording) onInterrupted?.();
        });
      } catch {
        /* статус-колбэк необязателен: AppState/звонок в компоненте ловит остальные случаи */
      }
    },
    async stop(cancel) {
      stopped = true;
      const rec = recording;
      recording = null;
      if (!rec) return null;
      try {
        rec.setOnRecordingStatusUpdate(null);
      } catch {
        /* уже очищен */
      }
      // Длительность надо взять ДО stopAndUnloadAsync().
      let duration: number | undefined;
      try {
        const status = await rec.getStatusAsync();
        if (status.isRecording && status.durationMillis > 0) {
          duration = Math.max(1, Math.round(status.durationMillis / 1000));
        }
      } catch {
        duration = undefined;
      }
      try {
        await rec.stopAndUnloadAsync();
      } catch {
        /* уже остановлена */
      }
      await Audio.setAudioModeAsync({ allowsRecordingIOS: false, playsInSilentModeIOS: true }).catch(() => undefined);
      const uri = rec.getURI();
      if (cancel || !uri) return null;
      const FileSystem = await import('expo-file-system');
      const b64 = await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
      const { fromB64 } = await import('../../crypto/core');
      const bytes = fromB64(b64);
      if (!bytes.length) return null;
      return { name: `voice-${Date.now()}.m4a`, mime: 'audio/mp4', bytes, duration };
    },
  };
}

function supported(): boolean {
  if (Platform.OS !== 'web') return true;
  return typeof navigator !== 'undefined' && typeof MediaRecorder !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia);
}

/* ------------------------------------------- живая расшифровка во время записи --- */
/**
 * Пока идёт запись для kMesh (без интернета), уже сказанное расшифровывается
 * на устройстве и показывается под таймером:
 *  - web: уже скачанная Whisper-модель по чанкам PCM из самой записи
 *    (transcribeVoice); если модели нет — SpeechRecognition браузера;
 *  - native: файловый on-device распознаватель (transcribeVoice по WAV-чанкам),
 *    без второго захвата микрофона.
 * Чанки не перекрываются и идут строго по одному: на слабом устройстве лучше
 * отстать, чем захлебнуться. Нет движка/разрешения/модели — текста нет (честно).
 */
const LIVE_CHUNK_SECONDS = 8;
const LIVE_MIN_CHUNK_SECONDS = 1;
const LIVE_FINISH_TIMEOUT_MS = 6000;

interface LiveTranscript {
  pushPcm(pcm: Int16Array): void;
  /** Дождаться хвоста и отдать весь распознанный текст. */
  finish(): Promise<string>;
  cancel(): void;
}

interface WebSpeechRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

function webSpeechCtor(): (new () => WebSpeechRecognition) | null {
  const g = globalThis as unknown as {
    SpeechRecognition?: new () => WebSpeechRecognition;
    webkitSpeechRecognition?: new () => WebSpeechRecognition;
  };
  return g.SpeechRecognition ?? g.webkitSpeechRecognition ?? null;
}

/** Язык распознавателя по локали приложения; пусто — дефолт движка. */
function liveLang(): string {
  const l = (useStore.getState().locale ?? '').toLowerCase();
  if (l.startsWith('ru')) return 'ru-RU';
  if (l.startsWith('en')) return 'en-US';
  return '';
}

/** Нативный модуль распознавания (лениво, под try/catch): нужен только для проверки разрешения. */
type NativeSpeechModule = { getPermissionsAsync(): Promise<{ granted: boolean }> };
function nativeSpeechModule(): NativeSpeechModule | null {
  if (Platform.OS === 'web') return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('expo-speech-recognition') as { ExpoSpeechRecognitionModule?: NativeSpeechModule };
    return mod.ExpoSpeechRecognitionModule ?? null;
  } catch {
    return null;
  }
}

/** Живое распознавание микрофона браузером (не трогает PCM записи). */
function liveRecognizer(onText: (text: string) => void): LiveTranscript | null {
  const Ctor = webSpeechCtor();
  if (!Ctor) return null;
  let rec: WebSpeechRecognition | null = null;
  let finalText = '';
  let interim = '';
  let stopped = false;
  const read = () => `${finalText} ${interim}`.replace(/\s+/g, ' ').trim();
  try {
    rec = new Ctor();
    const lang = liveLang();
    if (lang) rec.lang = lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (event) => {
      // Браузер отдаёт накопительный список: пересчитываем целиком, без двойного счёта.
      let nextFinal = '';
      let nextInterim = '';
      for (let i = 0; i < event.results.length; i += 1) {
        const result = event.results[i];
        if (!result) continue;
        const piece = result[0]?.transcript ?? '';
        if (result.isFinal) nextFinal += ` ${piece}`;
        else nextInterim += ` ${piece}`;
      }
      finalText = nextFinal.replace(/\s+/g, ' ').trim();
      interim = nextInterim.replace(/\s+/g, ' ').trim();
      onText(read());
    };
    rec.onerror = () => {
      stopped = true;
    };
    rec.onend = () => {
      // continuous браузер рвёт сам по тишине: продолжаем, пока идёт запись.
      if (stopped) return;
      try {
        rec?.start();
      } catch {
        stopped = true;
      }
    };
    rec.start();
  } catch {
    return null;
  }
  return {
    pushPcm: () => {},
    finish: () =>
      new Promise<string>((resolve) => {
        stopped = true;
        try {
          rec?.stop();
        } catch {
          /* уже остановлен */
        }
        setTimeout(() => resolve(read()), 800);
      }),
    cancel: () => {
      stopped = true;
      try {
        rec?.abort();
      } catch {
        /* уже остановлен */
      }
    },
  };
}

/** Чанковая расшифровка PCM записи через transcribeVoice (whisper на web, on-device на native). */
function liveChunked(onText: (text: string) => void): LiveTranscript {
  const buffered: Int16Array[] = [];
  let samples = 0;
  let text = '';
  let busy = false;
  let closed = false;
  let discarded = false;
  // Один id на запись: чанки переиспользуют запись кэша расшифровок, а не плодят её.
  const sessionId = `voice-live-${Date.now().toString(36)}`;
  const append = (piece: string) => {
    if (discarded) return;
    const clean = piece.trim();
    if (!clean) return;
    text = `${text} ${clean}`.replace(/\s+/g, ' ').trim();
    onText(text);
  };
  const take = (): Int16Array => {
    const all = new Int16Array(samples);
    let off = 0;
    for (const chunk of buffered) {
      all.set(chunk, off);
      off += chunk.length;
    }
    buffered.length = 0;
    samples = 0;
    return all;
  };
  const transcribeChunk = async (pcm: Int16Array): Promise<void> => {
    const wav = pcm16ToWav(pcm);
    const item: ViewMessage = {
      id: sessionId,
      seq: 0,
      senderUsername: '',
      mine: true,
      createdAt: '',
      kind: 'media',
      delivered: false,
      failed: false,
      pending: false,
      file: { id: 'inline', key: '', name: 'voice-live.wav', mime: 'audio/wav', size: wav.length, data: toB64u(wav) },
    };
    const result = await transcribeVoice(item);
    append(result.text);
  };
  const run = async (): Promise<void> => {
    if (busy || closed) return;
    if (samples < LIVE_MIN_CHUNK_SECONDS * MESH_RATE) return;
    busy = true;
    try {
      await transcribeChunk(take());
    } catch {
      /* движок недоступен/сбой чанка: молчим, следующий чанк попробует снова */
    } finally {
      busy = false;
      if (!closed && samples >= LIVE_CHUNK_SECONDS * MESH_RATE) void run();
    }
  };
  return {
    pushPcm: (pcm) => {
      if (closed) return;
      buffered.push(pcm);
      samples += pcm.length;
      if (!busy && samples >= LIVE_CHUNK_SECONDS * MESH_RATE) void run();
    },
    finish: async () => {
      closed = true;
      const deadline = Date.now() + LIVE_FINISH_TIMEOUT_MS;
      while (busy && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
      if (!busy && samples >= LIVE_MIN_CHUNK_SECONDS * MESH_RATE) {
        busy = true;
        try {
          await transcribeChunk(take());
        } catch {
          /* хвост не распознался — уже распознанное остаётся */
        } finally {
          busy = false;
        }
      }
      return text;
    },
    cancel: () => {
      closed = true;
      discarded = true;
      buffered.length = 0;
      samples = 0;
    },
  };
}

/**
 * Живая расшифровка записи: решение о движке принимается асинхронно (проба модели/
 * разрешения), а PCM до этого копится в буфере (≤60 с). Если движка нет — буфер
 * выбрасывается, текста не появляется.
 */
function createLiveTranscript(onText: (text: string) => void): LiveTranscript {
  const buffered: Int16Array[] = [];
  let bufferedSamples = 0;
  let inner: LiveTranscript | null = null;
  let cancelled = false;
  /** Движок уже выбран (или признан недоступным): новые PCM больше не копим. */
  let decided = false;
  const init = (async () => {
    try {
      if (Platform.OS === 'web') {
        // Сначала уже скачанная Whisper-модель: она гарантированно локальная.
        // Браузерный SpeechRecognition — запасной вариант: он не обещает
        // on-device обработку (Chrome может слать звук в облако сервиса),
        // а у Kinto звук не должен уходить в сеть.
        if ((await getTranscriptionModelStatus()) === 'ready') {
          inner = liveChunked(onText);
          return;
        }
        if (webSpeechCtor()) inner = liveRecognizer(onText);
        return;
      }
      const support = await getTranscriptionSupport();
      if (!support.available) return;
      // Разрешение проверяем, но НЕ спрашиваем: системный диалог во время записи недопустим.
      const mod = nativeSpeechModule();
      if (!mod) return;
      const perm = await mod.getPermissionsAsync().catch(() => null);
      if (!perm?.granted) return;
      inner = liveChunked(onText);
    } catch {
      inner = null;
    } finally {
      decided = true;
      if (cancelled) inner?.cancel();
      else if (inner) for (const pcm of buffered) inner.pushPcm(pcm);
      buffered.length = 0;
      bufferedSamples = 0;
    }
  })();
  return {
    pushPcm: (pcm) => {
      if (cancelled) return;
      if (inner) inner.pushPcm(pcm);
      else if (!decided && bufferedSamples < 60 * MESH_RATE) {
        // Движок ещё пробуется: держим не больше минуты звука.
        buffered.push(pcm);
        bufferedSamples += pcm.length;
      }
    },
    finish: async () => {
      await init.catch(() => undefined);
      return inner ? inner.finish() : '';
    },
    cancel: () => {
      cancelled = true;
      buffered.length = 0;
      inner?.cancel();
    },
  };
}

/* ------------------------------------------------------------------ кнопка */
/** Черновик голосового с уже распознанным текстом (живая расшифровка записи по kMesh). */
export type VoiceDraftFile = PickedFile & { liveTranscript?: string };

export function VoiceRecorder({
  onSend,
  onDraft,
  onError,
  disabled,
  maxSeconds = 3600,
  mesh = false,
}: {
  onSend: (file: PickedFile) => void;
  /** Прерванная (или зафиксированная) запись: черновик у экрана чата — НЕ отправляется сама. */
  onDraft?: (file: VoiceDraftFile) => void;
  onError?: (message: string) => void;
  disabled?: boolean;
  /** Интернет: 60 минут; kMesh: 60 секунд (по LoRa-пути — 30). */
  maxSeconds?: number;
  /** Без интернета: запись для kMesh (Opus 6 по ESP-NOW, Codec2 1300 по LoRa), не длиннее минуты. */
  mesh?: boolean;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const { width: windowWidth } = useWindowDimensions();
  const [phase, setPhase] = React.useState<'idle' | 'holding' | 'locked'>('idle');
  const [seconds, setSeconds] = React.useState(0);
  const [cancelHint, setCancelHint] = React.useState(false);
  const [lockHint, setLockHint] = React.useState(false);
  /** Живая расшифровка текущей записи (kMesh): показывается под таймером. */
  const [liveText, setLiveText] = React.useState('');
  /** Последний живой текст синхронно: finish решает по нему, нужен ли черновик, не дожидаясь чанка. */
  const liveTextRef = React.useRef('');
  const setLiveTextTracked = React.useCallback((text: string) => {
    liveTextRef.current = text;
    setLiveText(text);
  }, []);
  const liveRef = React.useRef<LiveTranscript | null>(null);
  const engineRef = React.useRef<Engine | null>(null);
  const startingRef = React.useRef<Promise<void> | null>(null);
  const phaseRef = React.useRef(phase);
  phaseRef.current = phase;
  const timerRef = React.useRef<ReturnType<typeof setInterval> | null>(null);
  const startedAtRef = React.useRef(0);
  const finishingRef = React.useRef(false);
  /** Действующий кап текущей записи: 60 с ESP-NOW / 30 с LoRa (ставится в begin). */
  const capRef = React.useRef(maxSeconds);
  const warnedRef = React.useRef({ meshCap: false, size: false });
  const finishRef = React.useRef<(mode: FinishMode) => Promise<void>>(async () => undefined);
  const onDraftRef = React.useRef(onDraft);
  onDraftRef.current = onDraft;

  const callActive = useCallStore((s) => Boolean(s.incoming || s.session));

  const haptic = React.useCallback((kind: 'light' | 'medium') => {
    if (Platform.OS === 'web') return;
    void import('expo-haptics')
      .then((H) => H.impactAsync(kind === 'light' ? H.ImpactFeedbackStyle.Light : H.ImpactFeedbackStyle.Medium))
      .catch(() => undefined);
  }, []);

  const stopTimer = () => {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
  };

  const elapsedSec = React.useCallback(() => (startedAtRef.current ? (nowMs() - startedAtRef.current) / 1000 : 0), []);

  /**
   * Доступна ли локальная расшифровка прямо сейчас: web — скачанная модель,
   * native — on-device распознаватель. Черновик с «отправить текстом» имеет
   * смысл только тогда: без расшифровки это просто лишний шаг перед отправкой.
   */
  const transcriptionReady = React.useCallback(async () => {
    try {
      const [status, support] = await Promise.all([
        getTranscriptionModelStatus(),
        getTranscriptionSupport(),
      ]);
      return status === 'ready' && support.available;
    } catch {
      return false;
    }
  }, []);

  const finish = React.useCallback(
    async (mode: FinishMode) => {
      if (finishingRef.current) return;
      finishingRef.current = true;
      const engine = engineRef.current;
      engineRef.current = null;
      stopTimer();
      // Элипсед по performance.now на момент прерывания: таймер мог отстать в фоне.
      const elapsed = elapsedSec();
      startedAtRef.current = 0;
      setPhase('idle');
      setCancelHint(false);
      setLockHint(false);
      if (!engine) {
        liveRef.current?.cancel();
        liveRef.current = null;
        setLiveTextTracked('');
        finishingRef.current = false;
        return;
      }
      let live: LiveTranscript | null = null;
      try {
        await startingRef.current?.catch(() => undefined);
        // Живую расшифровку забираем только после старта: движок мог создаться в
        // его then-колбэке уже после нажатия «стоп» (иначе она осталась бы сиротой).
        live = liveRef.current;
        liveRef.current = null;
        const liveHasText = Boolean(liveTextRef.current.trim());
        liveTextRef.current = '';
        setLiveText('');
        const file = await engine.stop(mode === 'cancel');
        if (mode === 'cancel') {
          live?.cancel();
          return;
        }
        if (!file) {
          live?.cancel();
          if (mode === 'send' || mode === 'preview') onError?.('Запись пустая — попробуйте ещё раз');
          return;
        }
        if (elapsed < MIN_SECONDS) {
          live?.cancel();
          useStore.getState().pushToast({ kind: 'info', message: 'Слишком короткая запись' });
          return;
        }
        // Ревью-черновик после записи оставляем только в kMesh-режиме (нет
        // интернета) и когда расшифровка готова: там выбор «голос или текст»
        // реально экономит передачу. С интернетом голосовое уходит сразу.
        const meshOnly = !useStore.getState().transportOnline && mesh;
        // По LoRa голосовое идёт минуты: не отправляем молча, а показываем черновик
        // с выбором «текстом» (быстро) или «голосовым» (явное согласие).
        const loraDraft = mesh && (mode === 'send' || mode === 'preview') && Boolean(onDraftRef.current) && meshVoicePath() === 'lora';
        // Уже показанный живой текст сам доказывает, что расшифровка работает:
        // без него решает прежняя проба модели.
        let wantsDraft = mode === 'draft' || loraDraft || (meshOnly && liveHasText);
        if (!wantsDraft && (mode === 'draft' || loraDraft || ((mode === 'send' || mode === 'preview') && meshOnly))) {
          wantsDraft = await transcriptionReady();
        }
        // Ждём хвост расшифровки только когда черновик действительно будет:
        // иначе обычная отправка не должна стоять лишние секунды.
        let liveFinal = '';
        if (live) {
          if (wantsDraft) {
            liveFinal = await Promise.race([
              live.finish().catch(() => ''),
              new Promise<string>((resolve) => setTimeout(() => resolve(''), LIVE_FINISH_TIMEOUT_MS)),
            ]);
          } else {
            live.cancel();
          }
        }
        wantsDraft = wantsDraft || Boolean(liveFinal.trim());
        if (!wantsDraft) {
          onSend(file);
        } else {
          const draft = onDraftRef.current;
          if (draft) {
            draft({ ...file, ...(liveFinal.trim() ? { liveTranscript: liveFinal.trim() } : {}) });
            useStore.getState().pushToast({
              kind: 'info',
              message:
                mode === 'draft'
                  ? 'Запись прервана — сохранена черновиком над полем ввода'
                  : loraDraft
                    ? 'По LoRa голосовое идёт минуты: отправьте текстом или голосовым из черновика'
                    : 'Голосовое готово — прослушайте и отправьте черновик',
            });
          } else {
            // Черновик показать некуда — лучше отправить, чем потерять запись.
            onSend(file);
          }
        }
      } catch {
        live?.cancel();
        if (mode !== 'cancel') onError?.('Не удалось подготовить голосовое сообщение');
      } finally {
        finishingRef.current = false;
      }
    },
    [elapsedSec, mesh, onError, onSend, setLiveTextTracked, transcriptionReady],
  );
  finishRef.current = finish;

  /** Любое прерывание (ОС/смерть трэка/звонок/фон): не отправить, а спасти в черновик. */
  const interrupt = React.useCallback(() => {
    if (phaseRef.current !== 'idle' && !finishingRef.current) void finishRef.current('draft');
  }, []);
  const interruptRef = React.useRef(interrupt);
  interruptRef.current = interrupt;

  // Уход приложения в фон во время записи — прерывание (на web то же событие шлёт AppState на visibilitychange).
  React.useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => {
      if (st !== 'active') interruptRef.current();
    });
    return () => sub.remove();
  }, []);

  // Входящий/начавшийся звонок во время записи — прерывание: микрофон нужен звонку.
  const prevCallRef = React.useRef(callActive);
  React.useEffect(() => {
    const was = prevCallRef.current;
    prevCallRef.current = callActive;
    if (callActive && !was) interruptRef.current();
  }, [callActive]);

  const begin = React.useCallback(() => {
    if (disabled || phaseRef.current !== 'idle') return;
    stopVoice();
    const onInt = () => interruptRef.current();
    const meshCap = mesh ? meshVoiceMaxSeconds(maxSeconds) : maxSeconds;
    capRef.current = meshCap;
    if (mesh && meshVoicePath() === 'lora') {
      useStore.getState().pushToast({
        kind: 'info',
        message: `По LoRa голосовое идёт минуты: запись до ${meshCap} с. После записи можно отправить текстом`,
      });
    }
    const engine = mesh
      ? meshVoiceEngine(
          onInt,
          meshCap,
          // Живая расшифровка только когда отправка точно пойдёт по kMesh (нет интернета):
          // с интернетом голосовое уходит обычным путём и черновик-текст не предлагается.
          mesh && !useStore.getState().transportOnline ? (pcm) => liveRef.current?.pushPcm(pcm) : undefined,
        )
      : Platform.OS === 'web'
        ? webEngine(onInt)
        : nativeEngine(onInt);
    engineRef.current = engine;
    finishingRef.current = false;
    warnedRef.current = { meshCap: false, size: false };
    liveRef.current?.cancel();
    liveRef.current = null;
    setLiveTextTracked('');
    setPhase('holding');
    setSeconds(0);
    setCancelHint(false);
    setLockHint(false);
    haptic('medium');
    startingRef.current = engine.start().then(
      () => {
        // Запись уже прервали/завершили, пока движок стартовал (диалог разрешения и т.п.): не оставлять сироту.
        if (engineRef.current !== engine) {
          void engine.stop(true).catch(() => undefined);
          return;
        }
        startedAtRef.current = nowMs();
        // Микрофон уже наш: теперь можно поднимать живое распознавание, не соревнуясь
        // с записью за разрешение. PCM до этого момента просто пропущен.
        if (mesh && !useStore.getState().transportOnline) liveRef.current = createLiveTranscript(setLiveTextTracked);
        // Таймер по performance.now, а не по числу тиков: в фоне interval душится,
        // и счётчик расходился бы с реальной длительностью записи.
        timerRef.current = setInterval(() => {
          const el = elapsedSec();
          const whole = Math.floor(el);
          const cap = capRef.current;
          setSeconds(Math.min(whole, cap));
          if (mesh && whole >= meshWarnAt(cap) && !warnedRef.current.meshCap) {
            warnedRef.current.meshCap = true;
            useStore.getState().pushToast({ kind: 'info', message: `По kMesh запись скоро остановится: лимит ${cap} секунд` });
          }
          if (!mesh && !warnedRef.current.size && el * (WEB_BITRATE_BPS / 8) * 1.1 >= WEB_SIZE_WARN_BYTES) {
            warnedRef.current.size = true;
            useStore.getState().pushToast({ kind: 'info', message: 'Голосовое уже больше 20 МБ — лучше остановиться и отправить' });
          }
          if (el >= cap) {
            // Достигли лимита — реально останавливаем запись, а не только счётчик.
            if (mesh) useStore.getState().pushToast({ kind: 'info', message: `По kMesh голосовое не длиннее ${cap} секунд: запись остановлена` });
            void finishRef.current('send');
          }
        }, 250);
      },
      () => {
        engineRef.current = null;
        liveRef.current?.cancel();
        liveRef.current = null;
        setLiveTextTracked('');
        setPhase('idle');
        onError?.(Platform.OS === 'web' ? 'Нет доступа к микрофону — разрешите запись звука в браузере' : 'Нет доступа к микрофону — разрешите его в настройках');
      },
    );
  }, [disabled, elapsedSec, haptic, maxSeconds, mesh, onError, setLiveTextTracked]);

  // Размонтирование посреди записи (смена чата и т.п.) — тоже спасти в черновик, а не выбросить.
  React.useEffect(
    () => () => {
      stopTimer();
      liveRef.current?.cancel();
      liveRef.current = null;
      const eng = engineRef.current;
      engineRef.current = null;
      if (!eng) return;
      const el = startedAtRef.current ? (nowMs() - startedAtRef.current) / 1000 : 0;
      void eng
        .stop(false)
        .then((f) => {
          if (f && el >= MIN_SECONDS) onDraftRef.current?.(f);
        })
        .catch(() => undefined);
    },
    [],
  );

  const responder = React.useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => !disabled,
        onMoveShouldSetPanResponder: () => !disabled,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          // Повторное нажатие на зафиксированную запись — прослушать перед отправкой (черновик над композером).
          if (phaseRef.current === 'locked') {
            void finishRef.current('preview');
            return;
          }
          begin();
        },
        onPanResponderMove: (_e, g) => {
          if (phaseRef.current !== 'holding') return;
          setCancelHint(g.dx < CANCEL_DX / 2);
          // Половина пути к порогу фиксации — зона «Фиксация» в плашке подсвечивается заранее.
          setLockHint(g.dy <= LOCK_DY / 2);
          if (g.dy <= LOCK_DY) {
            haptic('light');
            setLockHint(false);
            setPhase('locked');
          }
        },
        onPanResponderRelease: (_e, g) => {
          if (phaseRef.current !== 'holding') return;
          void finishRef.current(g.dx < CANCEL_DX ? 'cancel' : 'send');
        },
        onPanResponderTerminate: () => {
          // Системный захват жеста: спасти запись черновиком, не отправлять.
          if (phaseRef.current === 'holding') void finishRef.current('draft');
        },
      }),
    [begin, disabled, haptic],
  );

  if (!supported()) return null;
  const recording = phase !== 'idle';
  // Во время записи действует кап, выбранный в begin; в покое показываем текущий по транспорту.
  const meshCap = recording ? capRef.current : mesh ? meshVoiceMaxSeconds(maxSeconds) : maxSeconds;
  const nearMeshCap = mesh && seconds >= meshWarnAt(meshCap);
  // Плашка записи — оверлей слева от кнопки микрофона (поверх поля ввода): футпринт кнопки
  // в композере не меняется, список/композер не прыгают. На телефоне — почти вся ширина
  // композера (правый отступ композера 12 + зазор у микрофона), на широком экране ограничена.
  const recBarWidth = Math.max(220, Math.min(windowWidth - 84, 340));
  const meterHeights = reduced
    ? [8, 13, 17, 12, 8]
    : Array.from({ length: 5 }, (_, i) =>
        Math.max(5, Math.min(17, Math.round(10 + 4 * Math.sin(seconds * 2.1 + i * 1.3) + 3 * Math.sin(seconds * 3.7 + i * 2.2)))),
      );
  const recordingCenter = (
    <View style={styles.centerCol}>
      <View style={styles.timerRow}>
        <MotiView
          from={{ opacity: 1 }}
          animate={{ opacity: reduced ? 1 : 0.25 }}
          transition={{ type: 'timing', duration: 600, loop: !reduced }}
          style={[styles.dot, { backgroundColor: theme.danger }]}
        />
        <Text style={{ color: nearMeshCap ? theme.danger : theme.textPrimary, fontSize: 16, fontWeight: '800', fontVariant: ['tabular-nums'] }}>
          {fmtSec(seconds)}
        </Text>
      </View>
      {/* Кап канала — только внутри записи и только для mesh (60 с ESP-NOW / 30 с LoRa): у микрофона в покое подсказок нет. */}
      {mesh ? (
        <Text style={{ color: nearMeshCap ? theme.danger : theme.textSecondary, fontSize: 10, lineHeight: 12, marginTop: 1 }} numberOfLines={1}>
          до {meshCap} с по kMesh
        </Text>
      ) : null}
      {/* Живая расшифровка сказанного (только когда движок реально доступен): под таймером. */}
      {liveText ? (
        <Text
          style={{ color: theme.textSecondary, fontSize: 10, lineHeight: 12, marginTop: 1, maxWidth: 150, textAlign: 'center' }}
          numberOfLines={2}
        >
          {liveText}
        </Text>
      ) : null}
    </View>
  );
  const meter = (
    <View style={styles.meterRow} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {meterHeights.map((h, i) => (
        <MotiView
          key={i}
          animate={{ height: h }}
          transition={{ type: 'timing', duration: reduced ? 0 : 160 }}
          style={[styles.meterBar, { backgroundColor: theme.accent }]}
        />
      ))}
    </View>
  );

  return (
    <View style={styles.wrap}>
      {recording ? (
        <MotiView
          from={{ opacity: 0, translateY: 6 }}
          animate={{ opacity: 1, translateY: 0 }}
          transition={{ type: 'timing', duration: reduced ? 0 : 160 }}
          style={[styles.recBar, { width: recBarWidth, ...theme.shadow }]}
          pointerEvents={phase === 'locked' ? 'auto' : 'none'}
        >
          <Glass radius={22} fill={theme.glassStrong} borderColor={theme.line} style={styles.recInner}>
            {phase === 'locked' ? (
              <>
                <Pressable
                  onPress={() => void finishRef.current('cancel')}
                  accessibilityRole="button"
                  accessibilityLabel="Отменить запись голосового"
                  style={({ pressed }) => [styles.deleteBtn, { backgroundColor: theme.dangerSoft, opacity: pressed ? 0.7 : 1 }]}
                >
                  <Ionicons name="trash-outline" size={20} color={theme.danger} />
                </Pressable>
                {recordingCenter}
                {meter}
                <View style={styles.lockSpacer} />
              </>
            ) : (
              <>
                <View style={[styles.zone, { backgroundColor: cancelHint ? theme.dangerSoft : 'transparent' }]}>
                  <Ionicons name="trash-outline" size={17} color={cancelHint ? theme.danger : theme.textSecondary} />
                  <Text style={{ color: cancelHint ? theme.danger : theme.textSecondary, fontSize: 12, fontWeight: '700' }} numberOfLines={1}>
                    Отмена
                  </Text>
                </View>
                {recordingCenter}
                {meter}
                <View style={[styles.zone, { backgroundColor: lockHint ? theme.accentSoft : 'transparent' }]}>
                  <Ionicons name={lockHint ? 'lock-closed-outline' : 'lock-open-outline'} size={16} color={lockHint ? theme.accent : theme.textSecondary} />
                  {windowWidth >= 360 ? (
                    <Text style={{ color: lockHint ? theme.accent : theme.textSecondary, fontSize: 11.5, fontWeight: '700' }} numberOfLines={1}>
                      Фиксация
                    </Text>
                  ) : null}
                </View>
              </>
            )}
          </Glass>
        </MotiView>
      ) : null}

      <View
        {...responder.panHandlers}
        accessibilityRole="button"
        accessibilityLabel={phase === 'locked' ? 'Прослушать голосовое сообщение перед отправкой' : `Удерживайте для записи голосового сообщения, ${mesh ? `по kMesh до ${meshCap} секунд` : 'до 60 минут'}`}
        accessibilityHint={phase === 'locked' ? 'Нажмите, чтобы прослушать запись перед отправкой' : 'Удерживайте, чтобы записать; отпустите — отправить, проведите вверх — зафиксировать, влево — отменить'}
        accessibilityState={{ disabled: Boolean(disabled) }}
        style={{ opacity: disabled ? 0.45 : 1 }}
      >
        <MotiView animate={{ scale: phase === 'holding' ? 1.25 : 1 }} transition={{ type: 'spring', damping: 14, stiffness: 260 }}>
          <Glass
            radius={26}
            intensity={72}
            fill={recording ? theme.accent : GLASS_FILL_BUTTON}
            borderColor={recording ? theme.accent : undefined}
            style={styles.btn}
          >
            <Ionicons
              name={phase === 'locked' ? 'arrow-up' : 'mic'}
              size={phase === 'locked' ? 24 : 25}
              color={recording ? theme.onAccent : theme.textPrimary}
            />
          </Glass>
        </MotiView>
      </View>
    </View>
  );
}

/* --------------------------------------------------- черновик голосового над композером */
/**
 * Прерванная/зафиксированная запись живёт в состоянии экрана чата (байты в памяти;
 * при убийстве приложения теряется — v1). Отсюда её можно прослушать, отправить или удалить.
 */
export function VoiceDraftChip({
  file,
  onSend,
  onDelete,
  onSendText,
}: {
  file: VoiceDraftFile;
  onSend: () => void;
  onDelete: () => void;
  /** kMesh-черновик → текст: расшифровать локально и отправить обычным текстовым путём (быстро по mesh). */
  onSendText?: (text: string) => void;
}) {
  const theme = useTheme();
  const [playing, setPlaying] = React.useState(false);
  // Текст вместо голосового предлагаем только в kMesh-only режиме: с интернетом
  // голосовое и так уходит/уйдёт обычным путём, а расшифровка тут не нужна.
  const transportOnline = useStore((s) => s.transportOnline);
  const webAudioRef = React.useRef<HTMLAudioElement | null>(null);
  const webUrlRef = React.useRef<string | null>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const soundRef = React.useRef<any>(null);
  const tempPathRef = React.useRef<string | null>(null);
  const fileRef = React.useRef(file);
  fileRef.current = file;

  /* --- «Текст вместо голосового» (kMesh): предложение видно только у mesh-черновика
     (mime CODEC2 — маркер mesh-движка записи; у PickedFile поля mesh нет) и только
     когда локальная модель расшифровки готова (проба движка: web — статус кэша
     модели, native — доступность on-device распознавателя). Интернет-голосовым
     предложение не нужно: файл уходит сам. --- */
  const isMeshDraft = file.mime === MESH_VOICE_MIME;
  const onSendTextRef = React.useRef(onSendText);
  onSendTextRef.current = onSendText;
  // Живая расшифровка, пришедшая вместе с черновиком: сразу показываем её текстом
  // (редактируемым), чтобы человек видел сказанное и мог отправить текстом.
  const liveTranscript = (file.liveTranscript ?? '').trim();
  const [offerReady, setOfferReady] = React.useState(false);
  const [textMode, setTextMode] = React.useState(Boolean(liveTranscript) && Boolean(onSendText));
  const [draftText, setDraftText] = React.useState(liveTranscript);
  const [transcribing, setTranscribing] = React.useState<TranscribeProgress['stage'] | null>(null);
  const [downloadPct, setDownloadPct] = React.useState<number | undefined>(undefined);
  const transcribingRef = React.useRef(false);
  const prevFileRef = React.useRef(file);

  React.useEffect(() => {
    if (prevFileRef.current === file) return;
    prevFileRef.current = file;
    const live = (file.liveTranscript ?? '').trim();
    setTextMode(Boolean(live) && Boolean(onSendTextRef.current));
    setDraftText(live);
    setTranscribing(null);
    setDownloadPct(undefined);
    setOfferReady(false);
    transcribingRef.current = false;
  }, [file]);

  React.useEffect(() => {
    if (!isMeshDraft || !onSendTextRef.current) return undefined;
    let alive = true;
    void (async () => {
      try {
        const [status, sup] = await Promise.all([
          getTranscriptionModelStatus().catch(() => 'unavailable' as const),
          getTranscriptionSupport().catch(() => ({ available: false })),
        ]);
        if (alive) setOfferReady(status === 'ready' && sup.available);
      } catch {
        if (alive) setOfferReady(false);
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file.name]);

  const runTextOffer = React.useCallback(async () => {
    if (transcribingRef.current) return;
    const f = fileRef.current;
    transcribingRef.current = true;
    setTranscribing('decode');
    setDownloadPct(undefined);
    // Прослушивание черновика не должно играть поверх расшифровки.
    try {
      webAudioRef.current?.pause();
    } catch {
      /* уже остановлен */
    }
    setPlaying(false);
    try {
      await soundRef.current?.pauseAsync?.();
    } catch {
      /* звука нет */
    }
    // Движок ест ViewMessage: mesh-байты черновика — inline-fail с data (openMessageFile
    // развернёт Codec2→WAV тем же путём, что и у полученных mesh-голосовых).
    const item: ViewMessage = {
      id: `voice-draft-${f.name}`,
      seq: 0,
      senderUsername: '',
      mine: true,
      createdAt: '',
      kind: 'voice',
      delivered: false,
      failed: false,
      pending: false,
      file: {
        id: 'inline',
        key: '',
        name: f.name,
        mime: MESH_VOICE_MIME,
        size: f.bytes.length,
        duration: f.duration,
        data: toB64u(f.bytes),
      },
    };
    try {
      const result = await transcribeVoice(item, (p) => {
        if (fileRef.current !== f) return;
        setTranscribing(p.stage);
        if (typeof p.pct === 'number') setDownloadPct(p.pct);
      });
      if (fileRef.current !== f) return;
      setDraftText(result.text);
      setTextMode(true);
    } catch (e) {
      if (fileRef.current === f) {
        useStore.getState().pushToast({
          kind: 'error',
          message: e instanceof TranscribeError ? e.message : 'Не удалось расшифровать голосовое черновика',
        });
      }
    } finally {
      transcribingRef.current = false;
      setTranscribing(null);
    }
  }, []);

  const offerVisible = isMeshDraft && Boolean(onSendText) && offerReady && !transportOnline;
  const transcribingLabel =
    transcribing === 'download'
      ? typeof downloadPct === 'number'
        ? `Загрузка модели… ${Math.round(downloadPct * 100)}%`
        : 'Загрузка модели…'
      : transcribing === 'decode'
        ? 'Читаем аудио…'
        : 'Расшифровываем…';

  const bars = React.useMemo(() => {
    const p = file.peaks;
    if (p && p.length) {
      return Array.from({ length: 24 }, (_, i) => {
        const from = Math.floor((i * p.length) / 24);
        const to = Math.max(from + 1, Math.floor(((i + 1) * p.length) / 24));
        let s = 0;
        for (let j = from; j < to && j < p.length; j += 1) s += p[j]!;
        return s / Math.max(1, Math.min(to, p.length) - from);
      });
    }
    return Array.from({ length: 24 }, (_, i) => 0.35 + 0.4 * Math.abs(Math.sin(i * 1.7)));
  }, [file.peaks]);

  const toggle = React.useCallback(async () => {
    const f = fileRef.current;
    if (Platform.OS === 'web') {
      try {
        if (!webAudioRef.current) {
          let bytes = f.bytes;
          let mime = f.mime;
          if (f.mime === MESH_VOICE_MIME) {
            const { toB64u } = await import('../../crypto/core');
            bytes = await meshVoiceToWav(toB64u(f.bytes), f.name);
            mime = 'audio/wav';
          }
          const url = URL.createObjectURL(new Blob([bytes as unknown as BlobPart], { type: mime }));
          webUrlRef.current = url;
          const audio = new globalThis.Audio(url);
          audio.onended = () => setPlaying(false);
          audio.onerror = () => setPlaying(false);
          webAudioRef.current = audio;
        }
        const audio = webAudioRef.current;
        if (playing) {
          audio.pause();
          setPlaying(false);
        } else {
          await audio.play();
          setPlaying(true);
        }
      } catch {
        setPlaying(false);
      }
      return;
    }
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { Audio } = require('expo-av') as typeof import('expo-av');
      if (!soundRef.current) {
        const FS = await import('expo-file-system');
        const { toB64 } = await import('../../crypto/core');
        let bytes = f.bytes;
        let ext = 'm4a';
        if (f.mime === MESH_VOICE_MIME) {
          const { toB64u } = await import('../../crypto/core');
          bytes = await meshVoiceToWav(toB64u(f.bytes), f.name);
          ext = 'wav';
        }
        const path = `${FS.cacheDirectory}voice-draft-${Date.now()}.${ext}`;
        tempPathRef.current = path;
        await FS.writeAsStringAsync(path, toB64(bytes), { encoding: FS.EncodingType.Base64 });
        await Audio.setAudioModeAsync({ playsInSilentModeIOS: true, allowsRecordingIOS: false }).catch(() => undefined);
        const { sound } = await Audio.Sound.createAsync({ uri: path }, { shouldPlay: false }, (st) => {
          if (st.isLoaded && st.didJustFinish) setPlaying(false);
        });
        soundRef.current = sound;
      }
      const sound = soundRef.current;
      if (playing) {
        await sound.pauseAsync();
        setPlaying(false);
      } else {
        const st = await sound.getStatusAsync();
        if (st.isLoaded && st.durationMillis && st.positionMillis >= st.durationMillis - 50) await sound.setPositionAsync(0);
        await sound.playAsync();
        setPlaying(true);
      }
    } catch {
      setPlaying(false);
    }
  }, [playing]);

  React.useEffect(
    () => () => {
      try {
        webAudioRef.current?.pause();
      } catch {
        /* уже остановлен */
      }
      if (webUrlRef.current) URL.revokeObjectURL(webUrlRef.current);
      const s = soundRef.current;
      if (s) {
        s.setOnPlaybackStatusUpdate?.(null);
        void s.unloadAsync?.().catch(() => undefined);
      }
      const p = tempPathRef.current;
      if (p && Platform.OS !== 'web') {
        void import('expo-file-system').then((FS) => FS.deleteAsync(p, { idempotent: true })).catch(() => undefined);
      }
    },
    [],
  );

  return (
    <View style={[styles.draftWrap, { backgroundColor: theme.surfaceElevated, borderColor: theme.line, ...theme.shadow }]}>
      <View style={styles.draftMain}>
        <Pressable
          onPress={() => void toggle()}
          accessibilityRole="button"
          accessibilityLabel={playing ? 'Остановить прослушивание черновика' : 'Прослушать черновик голосового'}
          style={[styles.draftPlay, { backgroundColor: theme.accent }]}
        >
          <Ionicons name={playing ? 'pause' : 'play'} size={18} color={theme.onAccent} style={playing ? undefined : { marginLeft: 2 }} />
        </Pressable>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: theme.textPrimary, fontSize: 13, fontWeight: '700', fontVariant: ['tabular-nums'] }} numberOfLines={1}>
            Черновик голосового · {fmtSec(file.duration ?? 0)}
          </Text>
          <View style={styles.waveRow}>
            {bars.map((v, i) => (
              <View key={i} style={{ flex: 1, maxWidth: 3, borderRadius: 2, height: Math.round(3 + v * 14), backgroundColor: theme.accent }} />
            ))}
          </View>
        </View>
        <Pressable
          onPress={onDelete}
          accessibilityRole="button"
          accessibilityLabel="Удалить черновик голосового"
          style={({ pressed }) => [styles.draftBtn, { backgroundColor: theme.dangerSoft, opacity: pressed ? 0.7 : 1 }]}
        >
          <Ionicons name="trash-outline" size={20} color={theme.danger} />
        </Pressable>
        {textMode ? null : (
          <Pressable
            onPress={onSend}
            accessibilityRole="button"
            accessibilityLabel="Отправить черновик голосового"
            style={[styles.draftSend, { backgroundColor: theme.accent }]}
          >
            <Ionicons name="arrow-up" size={17} color={theme.onAccent} />
            <Text style={{ color: theme.onAccent, fontSize: 13, fontWeight: '700' }}>Отправить</Text>
          </Pressable>
        )}
      </View>

      {textMode ? (
        <>
          <View style={[styles.textOffer, { borderTopColor: theme.line }]}>
            <Ionicons name="document-text-outline" size={16} color={theme.accent} style={styles.textOfferIcon} />
            <TextInput
              value={draftText}
              onChangeText={setDraftText}
              multiline
              maxLength={10000}
              placeholder="Текст вместо голосового"
              placeholderTextColor={theme.textSecondary}
              accessibilityLabel="Текст расшифровки — можно исправить перед отправкой"
              style={[styles.textOfferInput, { color: theme.textPrimary, backgroundColor: theme.surfacePressed }]}
            />
          </View>
          <View style={styles.textOfferActions}>
            <Pressable
              onPress={() => {
                const t = draftText.trim();
                if (t && onSendText) onSendText(t);
              }}
              disabled={!draftText.trim()}
              accessibilityRole="button"
              accessibilityLabel="Отправить расшифровку текстом по kMesh"
              style={({ pressed }) => [
                styles.textOfferBtn,
                { backgroundColor: theme.accent, opacity: !draftText.trim() ? 0.5 : pressed ? 0.8 : 1 },
              ]}
            >
              <Ionicons name="arrow-up" size={16} color={theme.onAccent} />
              <Text style={{ color: theme.onAccent, fontSize: 13, fontWeight: '700' }}>Отправить текстом</Text>
            </Pressable>
            <Pressable
              onPress={onSend}
              accessibilityRole="button"
              accessibilityLabel="Отправить черновик голосовым сообщением"
              style={({ pressed }) => [styles.textOfferBtn, { backgroundColor: theme.surfacePressed, opacity: pressed ? 0.75 : 1 }]}
            >
              <Ionicons name="mic-outline" size={16} color={theme.textPrimary} />
              <Text style={{ color: theme.textPrimary, fontSize: 13, fontWeight: '700' }}>Отправить голосовое</Text>
            </Pressable>
          </View>
        </>
      ) : offerVisible || transcribing ? (
        <View style={[styles.offerRow, { borderTopColor: theme.line }]}>
          {transcribing ? (
            <>
              <LottieLoader size={20} />
              <Text style={{ color: theme.textSecondary, fontSize: 12.5, fontWeight: '600' }}>{transcribingLabel}</Text>
            </>
          ) : (
            <Pressable
              onPress={() => void runTextOffer()}
              accessibilityRole="button"
              accessibilityLabel="Расшифровать черновик голосового и отправить текстом по kMesh"
              style={({ pressed }) => [styles.offerBtn, { backgroundColor: theme.accentSoft, opacity: pressed ? 0.75 : 1 }]}
            >
              <Ionicons name="document-text-outline" size={16} color={theme.accent} />
              <Text style={{ color: theme.accent, fontSize: 13, fontWeight: '700' }}>Текст вместо голосового</Text>
            </Pressable>
          )}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'relative', alignItems: 'center', justifyContent: 'flex-end' },
  btn: { width: 52, height: 52, alignItems: 'center', justifyContent: 'center' },
  // Плашка записи: абсолютный оверлей слева от микрофона (52 + зазор 8), высота чуть больше кнопки.
  recBar: { position: 'absolute', right: 60, bottom: -2, zIndex: 20 },
  recInner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    minHeight: 56,
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  zone: {
    flex: 1,
    minWidth: 64,
    height: 44,
    borderRadius: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 6,
  },
  centerCol: { alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  timerRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  dot: { width: 9, height: 9, borderRadius: 5 },
  meterRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 2, width: 23, height: 19, flexShrink: 0 },
  meterBar: { width: 3, borderRadius: 2, height: 8 },
  deleteBtn: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  lockSpacer: { width: 44, flexShrink: 0 },
  draftWrap: {
    marginHorizontal: 12,
    marginBottom: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 20,
    borderWidth: 1,
  },
  draftMain: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  offerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  offerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    flex: 1,
    minHeight: 40,
    borderRadius: 14,
    paddingHorizontal: 12,
  },
  textOffer: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  textOfferIcon: { marginTop: 12 },
  textOfferInput: {
    flex: 1,
    minHeight: 44,
    maxHeight: 110,
    fontSize: 14,
    lineHeight: 19,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  textOfferActions: { flexDirection: 'row', gap: 8, marginTop: 10 },
  textOfferBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: 22,
  },
  draftPlay: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  draftBtn: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  draftSend: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    minHeight: 44,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 22,
    flexShrink: 0,
  },
  waveRow: { flexDirection: 'row', alignItems: 'center', gap: 2, height: 20, marginTop: 3 },
});
