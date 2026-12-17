/**
 * Реакция на нехватку памяти.
 *
 * Сигналы:
 *  - iOS: системный `memoryWarning` (AppState; в RN это единственный мост к
 *    UIApplicationDidReceiveMemoryWarningNotification);
 *  - Android: `onTrimMemory` в JS не приходит (ReactInstance только запускает
 *    GC), поэтому эвристика: уход в фон + режим «Скорость» = слабое устройство
 *    под давлением. В режиме «Красота» фон давлением не считаем;
 *  - ручной вызов `notifyMemoryPressure` (диагностика/тесты/экран настроек).
 *
 * Что подрезается (по убыванию цены в heap):
 *  - медиа-LRU сообщений: половина записей и байт (перекачается при показе);
 *  - in-memory LRU аватаров: половина (диск не трогаем);
 *  - очередь prefetch картинок expo-image: ссылки отпускаются;
 *  - кэш архивных чатов: список архива и ленты архивных чатов;
 *  - critical: пул mini apps размонтируется (WebView-кадры держат больше
 *    всего), плюс сбрасывается memory-кэш декодированных картинок expo-image.
 *
 * Не трогаем никогда: outbox/черновики, ключи и сессию, текстовые кэши
 * активных чатов, открытые экраны. Подрезка кэшей безопасна: данные
 * восстанавливаются из сети/диска, а уже отрисованные строки живут ссылками.
 */
import { AppState, Platform } from 'react-native';
import { trimMediaCache } from '../components/chat/mediaCache';
import { dropArchivedChatCaches, trimAvatarMemoryCache } from '../data/cache';
import { getPerfReduced } from '../theme/perf';
import { clearPreloadQueue } from './imagePreload';

export type MemoryPressureLevel = 'warning' | 'critical';

export interface MemoryTrimReport {
  level: MemoryPressureLevel;
  /** Сколько записей медиа-LRU вытеснено. */
  media: number;
  /** Сколько аватарок выгружено из памяти. */
  avatars: number;
  /** Очередь prefetch очищена (нативные запросы не отменяются). */
  preloadQueueCleared: boolean;
  /** Сколько архивных списков (и их лент) выброшено. */
  archives: number;
  /** Пул mini apps размонтирован (только critical). */
  miniAppsCleared: boolean;
}

type PressureListener = (level: MemoryPressureLevel, report?: MemoryTrimReport) => void;

const listeners = new Set<PressureListener>();

/** Не дёргаем подрезку чаще, чем раз в 4 с: iOS шлёт memoryWarning пачками. */
const MIN_TRIM_INTERVAL_MS = 4_000;

let installed = false;
let lastTrimAt = 0;
let lastReport: MemoryTrimReport | null = null;

/** Подписка на события давления (диагностика; сама подрезка идёт без неё). */
export function onMemoryPressure(listener: PressureListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Последний отчёт подрезки (null — ещё не было). */
export function getLastMemoryTrimReport(): MemoryTrimReport | null {
  return lastReport;
}

async function clearMiniApps(): Promise<boolean> {
  try {
    // Динамический импорт: memory.ts грузится из корневого layout, а пул mini
    // apps тянет WebView и store — не нужен на каждом старте.
    const pool = await import('../components/mini/MiniAppHost');
    pool.clearMiniPool();
    return true;
  } catch {
    return false;
  }
}

async function clearDecodedImageCache(): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    const { Image } = await import('expo-image');
    await Image.clearMemoryCache();
  } catch {
    /* модуль/кэш недоступен */
  }
}

/**
 * Подрезать кэши. Идемпотентно и безопасно: ошибки каждой подрезки глушатся,
 * отчёт всё равно возвращается. Повторный вызов в пределах 4 с возвращает
 * прошлый отчёт, не трогая кэши ещё раз.
 */
export async function trimMemory(level: MemoryPressureLevel = 'warning'): Promise<MemoryTrimReport> {
  const now = Date.now();
  // Повтор в пределах окна глушим, но эскалацию warning → critical пропускаем:
  // iOS может сначала прислать обычное предупреждение, а затем критическое.
  const throttled = lastReport && now - lastTrimAt < MIN_TRIM_INTERVAL_MS;
  if (lastReport && throttled && !(level === 'critical' && lastReport.level === 'warning')) return lastReport;
  lastTrimAt = now;

  let media = 0;
  try {
    media = trimMediaCache(0.5);
  } catch {
    /* кэш недоступен */
  }
  let avatars = 0;
  try {
    avatars = trimAvatarMemoryCache(0.5);
  } catch {
    /* кэш недоступен */
  }
  try {
    clearPreloadQueue();
  } catch {
    /* ignore */
  }
  let archives = 0;
  try {
    archives = dropArchivedChatCaches();
  } catch {
    /* ignore */
  }

  let miniAppsCleared = false;
  if (level === 'critical') {
    miniAppsCleared = await clearMiniApps();
    await clearDecodedImageCache();
  }

  const report: MemoryTrimReport = {
    level,
    media,
    avatars,
    preloadQueueCleared: true,
    archives,
    miniAppsCleared,
  };
  lastReport = report;
  // Короткая строка для проверки на устройстве (logcat / Xcode console).
  console.log('[memory]', 'trim', report);
  listeners.forEach((listener) => {
    try {
      listener(level, report);
    } catch {
      /* подписчик не должен ломать подрезку */
    }
  });
  return report;
}

/** Ручной сигнал давления (тесты/диагностика/будущие нативные мосты). */
export function notifyMemoryPressure(level: MemoryPressureLevel = 'warning'): void {
  void trimMemory(level).catch(() => undefined);
}

/**
 * Подписаться на платформенные сигналы памяти. Идемпотентно: повторный вызов
 * возвращает no-op (подписки живут столько же, сколько приложение). Возвращает
 * функцию отписки для полноты контракта useEffect.
 */
export function installMemoryPressureWatcher(): () => void {
  if (installed) return () => undefined;
  installed = true;
  const subscriptions: Array<{ remove: () => void }> = [];

  // iOS: memoryWarning приходит через AppState; на Android события нет.
  try {
    subscriptions.push(
      AppState.addEventListener('memoryWarning', () => {
        notifyMemoryPressure(getPerfReduced() ? 'critical' : 'warning');
      }),
    );
  } catch {
    /* платформа без memoryWarning */
  }

  try {
    subscriptions.push(
      AppState.addEventListener('change', (state) => {
        if (state !== 'background') return;
        // Android: явного onTrimMemory в JS нет. Фон на слабом устройстве
        // (режим «Скорость») считаем давлением; на мощном не трогаем кэши
        // на каждом сворачивании.
        if (Platform.OS === 'android' && getPerfReduced()) notifyMemoryPressure('warning');
      }),
    );
  } catch {
    /* AppState недоступен (тесты/сервер) */
  }

  return () => {
    subscriptions.forEach((sub) => {
      try {
        sub.remove();
      } catch {
        /* ignore */
      }
    });
    installed = false;
  };
}
