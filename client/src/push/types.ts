/**
 * Shared types for the native push layer.
 *
 * Kept free of react-native / Firebase imports so both the native
 * implementation and any caller can use them without pulling native modules.
 */

/** Minimal session shape required to bind a push token to a device. */
export interface PushSession {
  deviceId: string;
  userId?: string;
  accessToken?: string;
}

/** Cleanup callback returned by listeners / registration helpers. */
export type PushCleanup = () => void;

/** Normalized notification data (values are always strings for notifee). */
export type PushData = Record<string, string>;

export type PushPlatform = 'ios' | 'android';

/** Options for showing a local notification through notifee. */
export interface PushDisplayOptions {
  title?: string;
  body?: string;
  data?: PushData;
  /** Explicit notifee notification id (useful for idempotent pending replays). */
  id?: string;
  /** Android channel id. Defaults to the messages channel. */
  channelId?: string;
  /** Явный звук уведомления; без него — флаг из data или локальная настройка. */
  sound?: boolean;
  /** Явная вибрация уведомления; без неё — флаг из data или локальная настройка. */
  vibration?: boolean;
  /**
   * Добавить действия «Ответить» (ввод текста) и «Прочитано».
   * По умолчанию включаются для входящего сообщения с chatId, если контент
   * не скрыт и это не звонок/системное уведомление.
   */
  quickReply?: boolean;
}
