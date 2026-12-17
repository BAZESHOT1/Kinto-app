/**
 * Общий контракт видеоплеера просмотрщика для двух реализаций:
 * MediaVideoPane.tsx (native, expo-av Video) и MediaVideoPane.web.tsx (<video>).
 * Контроллер живёт в плеере, а панель управления в хроме просмотрщика
 * подписывается на его статус через useSyncExternalStore.
 */

export interface MediaVideoStatus {
  loaded: boolean;
  playing: boolean;
  /** Секунды. */
  position: number;
  /** Секунды; 0 пока метаданные не пришли. */
  duration: number;
  muted: boolean;
  buffering: boolean;
  error: boolean;
}

export interface MediaVideoController {
  getStatus: () => MediaVideoStatus;
  subscribe: (listener: () => void) => () => void;
  play: () => void;
  pause: () => void;
  toggle: () => void;
  seek: (sec: number) => void;
  setMuted: (muted: boolean) => void;
}

export interface MediaVideoPaneProps {
  /** Локальный URI: file:// на native, blob:/data: на web. */
  uri: string;
  /** Ключ для запоминания позиции между открытиями. */
  resumeKey: string;
  /** Страница видима: false — плеер обязан встать на паузу. */
  active: boolean;
  /** Разрешено ли автовоспроизведение (уважает «Экономию трафика»). */
  autoplay: boolean;
  muted: boolean;
  /** Плеер сам изменил mute (web: браузер не дал автоплей со звуком). */
  onMutedChange?: (muted: boolean) => void;
  onController: (controller: MediaVideoController | null) => void;
  onError?: () => void;
  style?: unknown;
}
