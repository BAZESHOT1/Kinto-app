/**
 * Политика «Экономия трафика»: когда медиа (фото/альбомы/анимации) НЕ грузятся
 * автоматически, а только по нажатию пользователя, и когда голосовые не
 * докачиваются в автовоспроизведении очереди.
 *
 * Режим (syncKv `sg:data-saver-v1`, по умолчанию auto):
 *  - auto — экономия только на «дорогой» сети;
 *  - on   — экономия всегда;
 *  - off  — экономия никогда.
 *
 * «Дорогая» сеть в auto:
 *  - native: NetInfo type === 'cellular' (unknown/wifi/ethernet/… — не дорогая:
 *    на эмуляторе/вебе без данных не blank'аем медиа);
 *  - web: своя подписка на navigator.connection — saveData === true или
 *    effectiveType ∈ {slow-2g, 2g, 3g}; плюс NetInfo type === 'cellular' /
 *    details.isConnectionExpensive из веб-реализации NetInfo. NetInfo-web сам
 *    ходит в navigator.connection, но effectiveType для не-cellular типов наружу
 *    не отдаёт (только cellularGeneration у cellular), поэтому на вебе читаем
 *    connection напрямую в дополнение к NetInfo.
 *
 * Реактивность: стор на zustand, компоненты читают `useDataSaverActive()` —
 * при смене сети/режима уже загруженное не трогаем, заблокированные заглушки
 * сами перерисовываются в загруженное состояние, когда политика снимается.
 *
 * Аватарки сюда не входят (крошечные, нужны UI всегда) — их не гейтим.
 * NetInfo импортируется динамически: в старой нативной сборке без линка модуль
 * бросает при импорте, а политика должна деградировать (unknown → не дорогая),
 * а не ронять приложение; режим on при этом работает и без NetInfo.
 */
import { Platform } from 'react-native';
import { create } from 'zustand';
import { syncKv } from '../storage/kv';

export type DataSaverMode = 'auto' | 'on' | 'off';

export const DATA_SAVER_KEY = 'sg:data-saver-v1';

const IS_WEB = Platform.OS === 'web';

/** Медленные effectiveType веба, считающиеся «дорогими» в auto. */
const SLOW_EFFECTIVE_TYPES: ReadonlySet<string> = new Set(['slow-2g', '2g', '3g']);

/**
 * Чистое разрешение политики: mode × сеть → активна ли экономия.
 * Экспортируется для тестов/отладки матрицы.
 */
export function computeSaverActive(
  mode: DataSaverMode,
  netType: string | null | undefined,
  webMetered: boolean,
  isWeb: boolean = IS_WEB,
): boolean {
  if (mode === 'on') return true;
  if (mode === 'off') return false;
  // auto
  if (isWeb) return webMetered || netType === 'cellular';
  return netType === 'cellular';
}

function loadMode(): DataSaverMode {
  try {
    const raw = syncKv.getString(DATA_SAVER_KEY);
    return raw === 'on' || raw === 'off' || raw === 'auto' ? raw : 'auto';
  } catch {
    return 'auto';
  }
}

interface WebConnectionLike {
  saveData?: boolean;
  effectiveType?: string;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

function readWebConnection(): WebConnectionLike | null {
  try {
    const nav = (typeof navigator !== 'undefined' ? navigator : undefined) as
      | (Navigator & { connection?: WebConnectionLike; mozConnection?: WebConnectionLike; webkitConnection?: WebConnectionLike })
      | undefined;
    return nav?.connection ?? nav?.mozConnection ?? nav?.webkitConnection ?? null;
  } catch {
    return null;
  }
}

/** navigator.connection → «дорогая» ли сеть (только веб; на native connection нет). */
function webConnectionIsMetered(conn: WebConnectionLike | null): boolean {
  if (!conn) return false;
  if (conn.saveData === true) return true;
  return SLOW_EFFECTIVE_TYPES.has(String(conn.effectiveType ?? ''));
}

interface DataSaverState {
  mode: DataSaverMode;
  /** Последний NetInfo type ('cellular' | 'wifi' | 'unknown' | …), null — ещё не получили. */
  netType: string | null;
  /** details.isConnectionExpensive из NetInfo (на вебе дублирует saveData). */
  netExpensive: boolean;
  /** navigator.connection на вебе признан дорогим (см. webConnectionIsMetered). */
  webMetered: boolean;
  /** Итог политики: гейтить ли автозагрузку сейчас. */
  saverActive: boolean;
  setMode: (mode: DataSaverMode) => void;
  applyNetInfo: (netType: string | null, isConnectionExpensive: boolean) => void;
  applyWebMetered: (metered: boolean) => void;
}

function resolveActive(mode: DataSaverMode, netType: string | null, netExpensive: boolean, webMetered: boolean): boolean {
  return computeSaverActive(mode, netType, webMetered || (IS_WEB && netExpensive), IS_WEB);
}

const initialMode = loadMode();
const initialWebMetered = IS_WEB ? webConnectionIsMetered(readWebConnection()) : false;

export const useDataSaverStore = create<DataSaverState>((set, get) => ({
  mode: initialMode,
  netType: null,
  netExpensive: false,
  webMetered: initialWebMetered,
  saverActive: computeSaverActive(initialMode, null, initialWebMetered, IS_WEB),
  setMode: (mode) => {
    try {
      syncKv.setString(DATA_SAVER_KEY, mode);
    } catch {
      /* хранилище недоступно — режим живёт до перезапуска */
    }
    const s = get();
    set({ mode, saverActive: resolveActive(mode, s.netType, s.netExpensive, s.webMetered) });
  },
  applyNetInfo: (netType, isConnectionExpensive) => {
    const s = get();
    if (s.netType === netType && s.netExpensive === isConnectionExpensive) return;
    set({ netType, netExpensive: isConnectionExpensive, saverActive: resolveActive(s.mode, netType, isConnectionExpensive, s.webMetered) });
  },
  applyWebMetered: (webMetered) => {
    const s = get();
    if (s.webMetered === webMetered) return;
    set({ webMetered, saverActive: resolveActive(s.mode, s.netType, s.netExpensive, webMetered) });
  },
}));

/** Реактивный селектор: перерендер компонента при включении/снятии экономии. */
export function useDataSaverActive(): boolean {
  return useDataSaverStore((s) => s.saverActive);
}

/** Реактивный селектор текущего режима (для экрана настроек). */
export function useDataSaverMode(): DataSaverMode {
  return useDataSaverStore((s) => s.mode);
}

/** Нереактивная проверка на момент вызова (гейты в эффектах/очередях). */
export function isDataSaverActive(): boolean {
  return useDataSaverStore.getState().saverActive;
}

export function getDataSaverMode(): DataSaverMode {
  return useDataSaverStore.getState().mode;
}

export function setDataSaverMode(mode: DataSaverMode): void {
  useDataSaverStore.getState().setMode(mode);
}

/**
 * Можно ли сейчас грузить медиа без нажатия пользователя.
 * Вызывающие места гейтят loadMediaUri этим хелпером (кэш медиа политики не знает).
 */
export function isAutoLoadAllowed(): boolean {
  return !isDataSaverActive();
}

/* ------------------------------------------------- подписка на сеть */

let started = false;
let generation = 0;
let netUnsubscribe: (() => void) | null = null;
let webConnection: WebConnectionLike | null = null;
let webHandler: (() => void) | null = null;

/**
 * Инициализировать подписки (NetInfo + на вебе navigator.connection).
 * Идемпотентно; модуль вызывает сам при импорте. Возвращает отписку.
 */
export function initDataSaver(): () => void {
  if (started) return teardownDataSaver;
  started = true;
  const gen = ++generation;

  // Веб: прямое чтение navigator.connection (NetInfo-web effectiveType не отдаёт).
  if (IS_WEB) {
    const conn = readWebConnection();
    if (conn) {
      webConnection = conn;
      webHandler = () => {
        if (gen === generation) useDataSaverStore.getState().applyWebMetered(webConnectionIsMetered(conn));
      };
      try {
        conn.addEventListener?.('change', webHandler);
      } catch {
        /* без подписки: начальное значение уже в сторе */
      }
      useDataSaverStore.getState().applyWebMetered(webConnectionIsMetered(conn));
    }
  }

  // NetInfo — динамически и в try/catch: недоступен → остаёмся с unknown (не дорогая сеть).
  void (async () => {
    try {
      const mod = await import('@react-native-community/netinfo');
      const NetInfo = mod.default;
      if (gen !== generation) return;
      const apply = (state: { type: string; details?: { isConnectionExpensive?: boolean } | null }) => {
        if (gen !== generation) return;
        useDataSaverStore.getState().applyNetInfo(state.type ?? null, state.details?.isConnectionExpensive === true);
      };
      netUnsubscribe = NetInfo.addEventListener(apply) ?? null;
      const current = await NetInfo.fetch().catch(() => null);
      if (current) apply(current as { type: string; details?: { isConnectionExpensive?: boolean } | null });
    } catch {
      /* NetInfo недоступен (старый бинарь/тесты) — политика работает по mode и, на вебе, по navigator.connection */
    }
  })();

  return teardownDataSaver;
}

function teardownDataSaver(): void {
  if (!started) return;
  started = false;
  generation += 1;
  try {
    netUnsubscribe?.();
  } catch {
    /* ignore */
  }
  netUnsubscribe = null;
  try {
    if (webConnection && webHandler) webConnection.removeEventListener?.('change', webHandler);
  } catch {
    /* ignore */
  }
  webConnection = null;
  webHandler = null;
}

// Подписка стартует при первом импорте стора (компоненты медиа/настроек его импортируют).
try {
  initDataSaver();
} catch {
  /* стор уже создан выше; сеть подтянется при явном initDataSaver() */
}
