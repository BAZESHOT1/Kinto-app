/**
 * Субтитры звонка на iOS/Android.
 * Системный распознаватель (expo-speech-recognition) умеет live-режим, но он сам занимает микрофон,
 * а звонок уже держит запись (WebRTC или AudioRecorder): одновременно они не работают и один из них
 * остался бы без звука. Поэтому здесь честно «недоступно», а не поддельные субтитры.
 * Веб-версия расшифровывает локально по кускам микрофона (captions.web.ts).
 */
import type { CallCaptionsHandle, CallCaptionsOptions } from './captionsShared';

export type { CallCaptionsHandle, CallCaptionsOptions, CaptionLine } from './captionsShared';
export { useCallCaptions } from './captionsShared';

export async function startCallCaptions(_opts: CallCaptionsOptions = {}): Promise<CallCaptionsHandle> {
  return {
    supported: false,
    reason: 'Субтитры звонка доступны в веб-версии: на телефоне распознавание речи и звонок не могут одновременно занимать микрофон',
    stop: () => undefined,
  };
}
