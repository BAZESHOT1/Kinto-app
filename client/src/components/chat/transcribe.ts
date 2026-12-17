/**
 * Native-движок расшифровки голосовых (iOS/Android): файл расшифровывается системным
 * распознавателем речи (expo-speech-recognition, audioSource.uri) СТРОГО в on-device
 * режиме (requiresOnDeviceRecognition: true) — звук в сеть не отправляется.
 *
 * ВАЖНО про честность: это НЕ локальная Whisper-модель, а OS-распознаватель устройства.
 * Он доступен не везде: Android требует API 33+ и скачанную офлайн-модель нужной локали,
 * iOS — устройство с поддержкой on-device распознавания. Где пробы не прошли или формат
 * файла не входит в проверенные для file-режима, движок честно отвечает «недоступно» —
 * поддельной расшифровки не существует.
 *
 * Проверенные библиотекой форматы file-режима: 16кГц WAV PCM, MP3, OGG (Android);
 * для iOS дополнительно проходит AAC в MP4/M4A (родной формат записи с приложения).
 * WebM/Opus на native не декодируется системным распознавателем — там веб-версия.
 * Mesh-голосовые приходят WAV 16кГц моно (meshVoiceToWav) и подходят идеально.
 */
import { Platform } from 'react-native';

/*
 * Нативный модуль распознавания грузится ЛЕНИВО и под try/catch: его JS-обёртка
 * (expo-speech-recognition) делает requireNativeModule на верхнем уровне, и если
 * модуль в сборке недоступен (нестандартный бинарь), top-level импорт ронял бы
 * открытие чата целиком. Здесь недоступность = честный статус «недоступно».
 */
type SpeechModule = typeof import('expo-speech-recognition');
let speechMod: SpeechModule | null | undefined;
function speech(): SpeechModule | null {
  if (speechMod !== undefined) return speechMod;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    speechMod = require('expo-speech-recognition') as SpeechModule;
  } catch {
    speechMod = null;
  }
  return speechMod;
}
import { openMessageFile, type ViewMessage } from '../../data/messaging';
import { useStore } from '../../state/useStore';
import {
  cacheTranscript,
  TRANSCRIBE_UNAVAILABLE_MSG,
  TranscribeError,
  transcriptCacheKey,
  type TranscribeProgressFn,
  type TranscribeResult,
  type TranscriptionModelStatus,
  type TranscriptionSupport,
} from './transcribeShared';

export {
  cacheServerTranscript,
  getCachedTranscript,
  transcriptCacheKey,
  transcriptLangLabel,
  TranscribeError,
  TRANSCRIBE_UNAVAILABLE_MSG,
} from './transcribeShared';
export type {
  TranscribeChunk,
  TranscribeProgress,
  TranscribeResult,
  TranscriptionModelStatus,
  TranscriptionSupport,
} from './transcribeShared';

/**
 * Локаль распознавателя по локали приложения. В expo-speech-recognition 1.1.1
 * опция называется `lang` (ExpoSpeechRecognitionOptions.lang, проверено по типам
 * в node_modules; дефолт библиотеки — en-US). RU-локаль приложения → 'ru-RU';
 * EN → 'en-US'; прочее — undefined (дефолт библиотеки/устройства).
 */
function recogLang(): { lang?: string; short?: string } {
  let locale = '';
  try {
    locale = useStore.getState().locale ?? '';
  } catch {
    locale = '';
  }
  const l = locale.toLowerCase();
  if (l.startsWith('ru')) return { lang: 'ru-RU', short: 'ru' };
  if (l.startsWith('en')) return { lang: 'en-US', short: 'en' };
  return {};
}

/** Статус модели для паритета с web: OS-распознаватель готов или недоступен (своей загрузки нет). */
export async function getTranscriptionModelStatus(): Promise<TranscriptionModelStatus> {
  const support = await getTranscriptionSupport();
  return support.available ? 'ready' : 'unavailable';
}
const RECOGNITION_TIMEOUT_MS = 300_000;

function unavailable(reason: string = TRANSCRIBE_UNAVAILABLE_MSG): TranscriptionSupport {
  return { available: false, reason };
}

function normLocale(v: string): string {
  return v.toLowerCase().replace(/_/g, '-');
}

/* ------------------------------------------------------------- capability probe --- */

let supportPromise: Promise<TranscriptionSupport> | null = null;

/**
 * Проба устройства один раз на сеанс приложения: API-уровень, доступность распознавателя,
 * поддержка on-device режима, на Android — наличие скачанной русской офлайн-модели.
 */
export function getTranscriptionSupport(): Promise<TranscriptionSupport> {
  supportPromise ??= (async (): Promise<TranscriptionSupport> => {
    try {
      const mod = speech()?.ExpoSpeechRecognitionModule;
      if (!mod) return unavailable();
      if (Platform.OS === 'android') {
        const api = typeof Platform.Version === 'number' ? Platform.Version : Number.parseInt(String(Platform.Version), 10);
        if (!Number.isFinite(api) || api < 33) return unavailable();
        if (!mod.supportsRecording()) return unavailable();
      }
      if (!mod.isRecognitionAvailable()) return unavailable();
      if (!mod.supportsOnDeviceRecognition()) return unavailable();
      if (Platform.OS === 'android') {
        try {
          const { installedLocales } = await mod.getSupportedLocales({});
          // Пустой список = сервис не отдаёт установленные локали; не делаю из этого ложного отказа —
          // финальную проверку сделает сам распознаватель. Непустой без целевой локали = модель не скачана.
          const target = recogLang().short ?? 'ru';
          if (installedLocales.length > 0 && !installedLocales.some((l) => normLocale(l).startsWith(target))) {
            // Библиотека умеет androidTriggerOfflineModelDownload({locale}) — сами НЕ
            // докачиваем (диалог системы/молчаливая загрузка без жеста — не наш сценарий):
            // только честно говорим, что модель можно скачать в настройках Android.
            return unavailable(
              target === 'ru'
                ? 'Локальная расшифровка недоступна: офлайн-модель русского языка не скачана на устройство. Её можно скачать в настройках распознавания речи Android — или откройте расшифровку в веб-версии Kinto'
                : TRANSCRIBE_UNAVAILABLE_MSG,
            );
          }
        } catch {
          /* локали не спросились — полагаемся на общие пробы выше */
        }
      }
      return { available: true };
    } catch {
      return unavailable();
    }
  })();
  return supportPromise;
}

/* --------------------------------------------------------------- форматы файла --- */

interface VoiceFileFormat {
  ext: string;
  audioChannels: number;
  sampleRate: number;
}

/** WAV: честные каналы/частота из заголовка (mesh-WAV — 16кГц моно, но не полагаемся вслепую). */
function wavParams(bytes: Uint8Array): { channels: number; sampleRate: number } {
  try {
    const view = new DataView(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, 64));
    const riff = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
    if (riff !== 'RIFF') return { channels: 1, sampleRate: 16000 };
    const channels = view.getUint16(22, true) || 1;
    const sampleRate = view.getUint32(24, true) || 16000;
    return { channels: Math.min(8, channels), sampleRate };
  } catch {
    return { channels: 1, sampleRate: 16000 };
  }
}

/** Формат → параметры file-режима, либо null, если системный распознаватель такой файл не возьмёт. */
function classifyFormat(mime: string, name: string, bytes: Uint8Array): VoiceFileFormat | null {
  const m = (mime || '').toLowerCase();
  const n = (name || '').toLowerCase();
  const hasExt = (ext: string) => n.endsWith(ext);

  if (m.includes('wav') || hasExt('.wav')) {
    const { channels, sampleRate } = wavParams(bytes);
    return { ext: 'wav', audioChannels: channels, sampleRate };
  }
  if (m.includes('mpeg') || hasExt('.mp3')) {
    // Проверенные библиотекой файлы — 16кГц MP3; параметры как в её примере.
    return { ext: 'mp3', audioChannels: 1, sampleRate: 16000 };
  }
  if (Platform.OS === 'android' && (m.includes('ogg') || hasExt('.ogg'))) {
    return { ext: 'ogg', audioChannels: 1, sampleRate: 16000 };
  }
  if (Platform.OS === 'ios' && (m.includes('mp4') || m.includes('x-m4a') || m.includes('m4a') || hasExt('.m4a') || hasExt('.mp4'))) {
    // Родная запись приложения на iOS — AAC/M4A; AVFoundation/SFSpeechURL его декодирует.
    return { ext: 'm4a', audioChannels: 1, sampleRate: 16000 };
  }
  return null;
}

/* ------------------------------------------------------------------ движок --- */

export async function transcribeVoice(item: ViewMessage, onProgress?: TranscribeProgressFn): Promise<TranscribeResult> {
  const support = await getTranscriptionSupport();
  if (!support.available) throw new TranscribeError('unavailable', support.reason ?? TRANSCRIBE_UNAVAILABLE_MSG);

  onProgress?.({ stage: 'decode' });
  const opened = await openMessageFile(item).catch(() => null);
  if (!opened) throw new TranscribeError('failed', 'Не удалось открыть голосовое сообщение для расшифровки.');

  const format = classifyFormat(opened.mime || item.file?.mime || '', opened.name || item.file?.name || '', opened.bytes);
  if (!format) throw new TranscribeError('unavailable', TRANSCRIBE_UNAVAILABLE_MSG);
  // Пустой WAV (один заголовок) распознаватель принимает за «тишину» и отвечает no-speech:
  // честнее сказать сразу, что звука нет.
  if (format.ext === 'wav' && opened.bytes.length <= 44) {
    throw new TranscribeError('failed', 'В голосовом нет звука для расшифровки.');
  }

  // Файловый режим распознавателя ест только файл: пишем байты во временный кэш (как voicePlayback).
  const FS = await import('expo-file-system');
  const { toB64 } = await import('../../crypto/core');
  const path = `${FS.cacheDirectory ?? ''}voice-transcribe-${Date.now()}.${format.ext}`;
  try {
    await FS.writeAsStringAsync(path, toB64(opened.bytes), { encoding: FS.EncodingType.Base64 });
  } catch {
    throw new TranscribeError('failed', 'Не удалось подготовить голосовое для расшифровки.');
  }

  try {
    const perm = await (speech()?.ExpoSpeechRecognitionModule.requestPermissionsAsync().catch(() => null) ?? null);
    if (!perm?.granted) {
      throw new TranscribeError(
        'failed',
        'Нет разрешения на распознавание речи. Разрешите его в настройках устройства — или откройте расшифровку в веб-версии Kinto.',
      );
    }

    onProgress?.({ stage: 'transcribe' });
    const recog = recogLang();
    const text = await recognizeFile(path, format, recog.lang);
    const result: TranscribeResult = { text, truncated: false, lang: recog.short };
    cacheTranscript(transcriptCacheKey(item), result);
    return result;
  } finally {
    void FS.deleteAsync(path, { idempotent: true }).catch(() => undefined);
  }
}

function recognizeFile(path: string, format: VoiceFileFormat, lang?: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const mod = speech()?.ExpoSpeechRecognitionModule;
    if (!mod) {
      reject(new TranscribeError('unavailable', TRANSCRIBE_UNAVAILABLE_MSG));
      return;
    }
    let settled = false;
    const subs: { remove: () => void }[] = [];
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        mod.abort();
      } catch {
        /* уже остановлен */
      }
      reject(new TranscribeError('failed', 'Расшифровка заняла слишком много времени. Попробуйте ещё раз.'));
    }, RECOGNITION_TIMEOUT_MS);

    const cleanup = () => {
      clearTimeout(timer);
      subs.forEach((s) => {
        try {
          s.remove();
        } catch {
          /* отписка уже снята */
        }
      });
      subs.length = 0;
    };
    const fail = (e: TranscribeError) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(e);
    };

    subs.push(
      mod.addListener('result', (event) => {
        if (settled || !event.isFinal) return;
        const text = (event.results?.[0]?.transcript ?? '').trim();
        if (!text) {
          fail(new TranscribeError('failed', 'В голосовом не удалось распознать речь.'));
          return;
        }
        settled = true;
        cleanup();
        resolve(text);
      }),
    );
    subs.push(
      mod.addListener('error', (event) => {
        const code = event.error;
        if (code === 'audio-capture' || code === 'service-not-allowed' || code === 'language-not-supported') {
          fail(new TranscribeError('unavailable', TRANSCRIBE_UNAVAILABLE_MSG));
        } else if (code === 'not-allowed') {
          fail(
            new TranscribeError(
              'failed',
              'Нет разрешения на распознавание речи. Разрешите его в настройках устройства — или откройте расшифровку в веб-версии Kinto.',
            ),
          );
        } else if (code === 'no-speech' || code === 'speech-timeout') {
          fail(new TranscribeError('failed', 'В голосовом не удалось распознать речь.'));
        } else {
          fail(new TranscribeError('failed', 'Локальная расшифровка не удалась. Попробуйте открыть голосовое в веб-версии Kinto.'));
        }
      }),
    );
    subs.push(
      mod.addListener('end', () => {
        fail(new TranscribeError('failed', 'В голосовом не удалось распознать речь.'));
      }),
    );

    try {
      mod.start({
        lang,
        interimResults: false,
        requiresOnDeviceRecognition: true,
        addsPunctuation: true,
        audioSource: {
          uri: path,
          audioChannels: format.audioChannels,
          // Кодировку задаём только для несжатого WAV: для mp3/ogg/m4a распознаватель
          // сам разбирает контейнер, а ложный PCM_16BIT заставлял его читать сжатые
          // байты как отсчёты (мусор → «речь не распознана»).
          ...(format.ext === 'wav'
            ? { audioEncoding: speech()?.AudioEncodingAndroid?.ENCODING_PCM_16BIT ?? 2 }
            : {}),
          sampleRate: format.sampleRate,
        },
      });
    } catch {
      fail(new TranscribeError('unavailable', TRANSCRIBE_UNAVAILABLE_MSG));
    }
  });
}
