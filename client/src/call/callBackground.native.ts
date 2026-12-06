/**
 * Звонок в фоне — iOS / Android.
 *  - Android: foreground service (тип microphone) через notifee, общий с модулем kMesh: пока идёт звонок, система не усыпляет приложение и не
 *    отбирает микрофон в фоне. Постоянное уведомление «Идёт звонок» открывает приложение.
 *  - iOS: звонок держит активная AVAudioSession (UIBackgroundModes: audio, voip в app.json) — приложение остаётся
 *    живым при сворачивании; в строке состояния показывается индикатор микрофона.
 * После звонка уведомление службы снова показывает mesh-модуль (если он подключён).
 */
import { Platform } from 'react-native';
import { startCallForeground, stopCallForeground } from '../modules/background';

export type CallKeepAliveOpts = { title: string; onHangup: () => void; onMute: () => void };

export function startCallKeepAlive(opts: CallKeepAliveOpts): () => void {
  if (Platform.OS !== 'android') return () => undefined;
  void startCallForeground(opts.title);
  return () => void stopCallForeground();
}
