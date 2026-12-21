/**
 * Пул keep-alive мини-приложений.
 *
 * Экран /mini-app при размонтировании (router.back) не уничтожает кадр: кадр живёт
 * в этом хосте, смонтированном в корневом _layout (живёт всё время сессии), скрытым
 * (opacity 0 + pointerEvents none, native WebView и web iframe остаются смонтированными
 * и не перемонтируются — iframe не меняет родителя, поэтому Chrome его не перезагружает).
 * Повторный вход в то же приложение показывает тот же кадр без свежего launch-тикета;
 * при смене прав за время отсутствия кадр перезапускается с новым тикетом (см. MiniEntry).
 *
 * Пул не больше MAX_POOLED приложений (LRU, самый старый вытесняется и его кадр
 * размонтируется). Три WebView/iframe в памяти — плата за keep-alive.
 *
 * Свёрнутые приложения (кнопка «свернуть» в правом верхнем углу кадра) остаются
 * в пуле и показываются строками в нижнем доке на главных страницах: тап возвращает
 * тот же кадр без перезагрузки, × в строке выгружает его. Явный крестик в окне
 * приложения тоже выгружает кадр, а системный «назад»/жест оставляет его скрытым
 * в пуле (keep-alive).
 *
 * Честные ограничения: билет (ticket) в уже работающем приложении не обновляется —
 * приложение обменивает его на свою сессию на своём сервере обычно сразу после ready();
 * если приложение держит билет дольше 2 минут и пользуется им позже, после переоткрытия
 * пула его серверная сессия может быть протухшей (лечится перезапуском кадра по кнопке
 * «Повторить» только при ошибке загрузки; вручную — закрытие и повторный вход после
 * вытеснения из пула). Права на вызовы проверяет Hub на каждый вызов по актуальным
 * грантам, поэтому отзыв права пул не обходит даже до перезапуска кадра.
 *
 * Офлайн: успешный launch пишется в кэш запусков (miniLaunchCache, БЕЗ тикета — он живёт
 * 120с, хранить нечего). Если consent/launch падает по сети (не ApiError — Hub не ответил)
 * и запись кэша есть, активируется отдельная запись пула `${id}:offline` с кэшированным url
 * и init {ticket:null, offline:true, гранты из кэша}; онлайн-запись и её тикет не трогаются,
 * а страница внутри может подняться из HTTP-кэша WebView/iframe. Вызовы моста при признанном
 * офлайне (нет ни WS-транспорта, ни mesh-шлюза; детали — bridgeLooksOffline) сразу получают
 * {error:'offline'} вместо failover-таймаутов api.req.
 *
 * Гейт первого запуска (miniConsentGate): КАЖДОЕ приложение при первом запуске на этом
 * устройстве показывает окно «Разрешить/Отклонить» с полным заявленным доступом —
 * независимо от hub-pending (приложения без scopes hub не спрашивает никогда, а однажды
 * отвеченные права hub не переспрашивает). Согласие запоминается локально по
 * fingerprint (appId+origin+declared); «Разрешить» заодно пишет гранты на Hub
 * (POST /mini/apps/:id/consent), поэтому hub-окно askNow в той же активации не показывается
 * повторно. askNow остаётся для НОВЫХ прав посреди сессии (переактивация пула при
 * pending, bridge permissions.request) и после «Разрешить» дописывает локальную запись.
 * Отказ гейта: приложение не открывается, запись пула вычищается, тост. Следующий явный
 * тап заходит с нуля и спрашивает снова (отказ локально не запоминается) — петель из
 * переактивации пула нет, потому что гейт в переактивации срабатывает только при смене
 * fingerprint и пустом hub-pending. Офлайн-запись гейт не проходит: она поднимается из
 * кэша запуска прошлого онлайн-запуска; первый онлайн-запуск после переустановки/обновления
 * спросит заново, как и любой первый запуск на устройстве.
 */
import React from 'react';
import { Alert, BackHandler, Keyboard, Linking, Modal, Platform, Pressable, Text, View, useWindowDimensions } from 'react-native';
// Reanimated (не RN Animated): пружины сворачивания/разворачивания кадра и дока
// считаются на UI-потоке, а сам кадр WebView/iframe остаётся смонтированным -
// анимируется только обёртка, поэтому keep-alive не теряется.
import Animated, { Extrapolation, interpolate, runOnJS, useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import { router, usePathname } from 'expo-router';
import * as api from '../../data/api';
import { ApiError, MINI_SCOPE_LABELS } from '../../data/api';
import { useTheme } from '../../theme/useTheme';
import { useShellMetrics } from '../AppShell';
import { useStore } from '../../state/useStore';
import { MiniFrame, type MiniFrameControls, type MiniInit, type MiniRpcResult } from './MiniFrame';
import { ConsentSheet, type ConsentRequest } from './ConsentSheet';
import { AppIcon } from './AppIcon';
import { LottieLoader } from '../lottie/LottieLoader';
import { loadAvatar } from '../Avatar';
import { recordMiniLaunch } from '../../state/miniHome';
import { getMiniLaunchCacheEntry, recordMiniLaunchCache } from '../../state/miniLaunchCache';
import { getMiniConsentRecord, miniConsentGateSatisfied, recordMiniConsentAllow } from '../../state/miniConsentGate';
import { ErrorBoundary } from '../ErrorBoundary';
import { useIsWide } from '../../theme/useIsWide';
import { useEffectiveReduceMotion } from '../../theme/perf';
import { Glass, GLASS_FILL_BUTTON, GLASS_FILL_DOCK } from '../Glass';
import { MOBILE_CAPSULE_HEIGHT } from '../AppNavbar';
import { useChatSearchActive } from '../../state/chatSearchState';
import { setBrowserPill, useBrowserPill } from './browserPill';

export interface MiniAppDesc {
  id: string;
  name?: string;
  iconUrl?: string | null;
  /** Параметр запуска (диплинк бота ?startapp=): уходит в launch-запрос и init.startParam. */
  startParam?: string;
  /**
   * Офлайн-запись пула (ключ `${id}:offline`): отдельный кадр с кэшированным url и
   * init {ticket:null, offline:true}; consent/launch по сети не выполняется.
   * Выставляется только хостом (офлайн-фолбэк), маршрут приложения её не создаёт.
   */
  offline?: boolean;
}

/** Ключ записи пула: офлайн-запись одного приложения не сталкивается с его онлайн-записью. */
function poolKeyOf(e: MiniAppDesc): string {
  return e.offline ? `${e.id}:offline` : e.id;
}

/**
 * Живых кадров не больше трёх: каждый WebView/iframe держит свой рендерер и память
 * страницы, на слабом устройстве четыре уже приводят к убийству процессов.
 * Три одновременно свёрнутых в доке помещаются целиком; открытие четвёртого
 * вытесняет самый старый кадр (LRU), и если он был в доке — пользователь видит тост.
 */
const MAX_POOLED = 3;
/** Сколько свёрнутых приложений показывает док. */
const MAX_DOCKED = 3;

/**
 * Пружины сворачивания/разворачивания: слегка недодемпфированные (ζ≈0.78–0.80) —
 * движение «инертное», с одним мягким доводом и без раскачки. Тот же диапазон
 * (damping 20–24, stiffness 180–220, mass 0.9–1) у браузера и звонка.
 */
const FRAME_SPRING = { damping: 22, stiffness: 200, mass: 0.95 };
const DOCK_SPRING = { damping: 20, stiffness: 220, mass: 0.9 };

interface PoolState {
  entries: MiniAppDesc[];
  activeId: string | null;
  /** Ключи свёрнутых в док приложений, самые свежие первыми. */
  minimized: string[];
}

let poolState: PoolState = { entries: [], activeId: null, minimized: [] };
const listeners = new Set<() => void>();
const emit = () => { listeners.forEach((l) => l()); };

/** В доке только живые записи пула, без дублей и не больше MAX_DOCKED. */
function normalizeMinimized(minimized: string[], entries: MiniAppDesc[]): string[] {
  const alive = new Set(entries.map(poolKeyOf));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const key of minimized) {
    if (!alive.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
    if (out.length >= MAX_DOCKED) break;
  }
  return out;
}
const setPool = (s: PoolState) => {
  poolState = { ...s, minimized: normalizeMinimized(s.minimized, s.entries) };
  emit();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => { listeners.delete(l); };
};
const getSnapshot = () => poolState;

/**
 * Обрезать список кадров до MAX_POOLED. Вытесненный кадр, который был в доке,
 * исчезает у пользователя из-под пальца — об этом честно сообщаем тостом.
 */
function capEntries(all: MiniAppDesc[]): MiniAppDesc[] {
  const entries = all.slice(0, MAX_POOLED);
  const evicted = all.slice(MAX_POOLED);
  const evictedFromDock = evicted.filter((e) => poolState.minimized.includes(poolKeyOf(e)));
  if (evictedFromDock.length) {
    const name = evictedFromDock.map((e) => e.name).find(Boolean);
    useStore.getState().pushToast({
      kind: 'info',
      message: name
        ? `Не больше ${MAX_POOLED} приложений: «${name}» выгружено из памяти`
        : `Не больше ${MAX_POOLED} приложений одновременно`,
    });
  }
  return entries;
}

/**
 * Снять фокус перед тем, как экран под мини-приложением станет aria-hidden
 * (Screen из @react-navigation/elements ставит aria-hidden={!focused}): Chrome
 * блокирует aria-hidden на предке сфокусированного элемента и пишет warning.
 */
function blurFocusedElement(): void {
  if (Platform.OS !== 'web' || typeof document === 'undefined') return;
  const el = document.activeElement as HTMLElement | null;
  if (el && el !== document.body && typeof el.blur === 'function') el.blur();
}

/** Экран /mini-app смонтирован: показать/ создать кадр приложения (LRU вверх). */
export function activateMiniApp(desc: MiniAppDesc) {
  blurFocusedElement();
  const key = poolKeyOf(desc);
  const existing = poolState.entries.find((e) => poolKeyOf(e) === key);
  const merged: MiniAppDesc = {
    ...(existing ?? desc),
    ...(desc.name ? { name: desc.name } : {}),
    ...(desc.iconUrl !== undefined ? { iconUrl: desc.iconUrl } : {}),
    // startParam перезаписывается каждым явным запуском (undefined — обычный вход без параметра).
    startParam: desc.startParam,
  };
  const rest = poolState.entries.filter((e) => poolKeyOf(e) !== key);
  // Активная запись всегда первая — slice() вытесняет только самый старый неактивный хвост.
  const entries = capEntries([merged, ...rest]);
  setPool({ entries, activeId: key, minimized: poolState.minimized.filter((k) => k !== key) });
}

/** Экран /mini-app размонтирован: кадр остаётся в пуле скрытым, но неактивным. */
export function deactivateMiniApp(id: string) {
  // Маршрут знает только id приложения; активной при этом может быть его офлайн-запись.
  if (poolState.activeId !== id && poolState.activeId !== `${id}:offline`) return;
  blurFocusedElement();
  setPool({ ...poolState, activeId: null });
}

/**
 * Офлайн-фолбэк запуска: отдельная запись пула `${id}:offline` поверх онлайн-записи
 * (онлайн-кадр и его состояние тикета остаются скрытыми как были). LRU — общий с пулом.
 */
function activateOfflineMiniApp(desc: MiniAppDesc) {
  const key = `${desc.id}:offline`;
  const existing = poolState.entries.find((e) => poolKeyOf(e) === key);
  const merged: MiniAppDesc = {
    ...(existing ?? {}),
    id: desc.id,
    offline: true,
    ...(desc.name ? { name: desc.name } : {}),
    ...(desc.iconUrl !== undefined ? { iconUrl: desc.iconUrl } : {}),
    startParam: desc.startParam,
  };
  const rest = poolState.entries.filter((e) => poolKeyOf(e) !== key);
  setPool({ entries: capEntries([merged, ...rest]), activeId: key, minimized: poolState.minimized.filter((k) => k !== key) });
}

/**
 * «Повторить» из офлайн-оверлея: офлайн-запись убирается из пула, снова активируется
 * онлайн-запись — её эффект переактивации повторит путь consent -> launch.
 */
function reactivateOnlineMiniApp(id: string) {
  const rest = poolState.entries.filter((e) => poolKeyOf(e) !== `${id}:offline`);
  const online = rest.find((e) => poolKeyOf(e) === id);
  const entries = online ? [online, ...rest.filter((e) => e !== online)] : [{ id }, ...rest];
  setPool({ entries: capEntries(entries), activeId: id, minimized: poolState.minimized.filter((k) => k !== id) });
}

/** Свернуть активное приложение в нижний док: кадр остаётся смонтированным и работает. */
function minimizeMiniApp(key: string) {
  if (!poolState.entries.some((e) => poolKeyOf(e) === key)) return;
  blurFocusedElement();
  setPool({
    entries: poolState.entries,
    activeId: poolState.activeId === key ? null : poolState.activeId,
    minimized: [key, ...poolState.minimized.filter((k) => k !== key)],
  });
}

/** Открыть приложение из дока: тот же кадр (без перезагрузки), только снова активный. */
function resumeMiniApp(key: string): MiniAppDesc | null {
  const entry = poolState.entries.find((e) => poolKeyOf(e) === key);
  if (!entry) return null;
  // Возвращённое приложение снова самое свежее: иначе следующее открытие
  // вытеснило бы именно его как «самое старое» по LRU.
  const rest = poolState.entries.filter((e) => e !== entry);
  setPool({ entries: [entry, ...rest], activeId: key, minimized: poolState.minimized.filter((k) => k !== key) });
  return entry;
}

/** Полностью выгрузить кадр из пула: WebView/iframe размонтируется, память освобождается. */
function removeMiniKey(key: string) {
  const entries = poolState.entries.filter((e) => poolKeyOf(e) !== key);
  setPool({
    entries,
    activeId: poolState.activeId === key ? null : poolState.activeId,
    minimized: poolState.minimized.filter((k) => k !== key),
  });
}

/**
 * Полностью закрыть приложение: обе возможные записи (онлайн и офлайн-фолбэк)
 * одного id. Явный крестик пользователя означает «закрыть приложение», а не
 * «оставить его вторую копию скрытой в пуле».
 */
function removeMiniAppById(id: string) {
  const removed = new Set(poolState.entries.filter((e) => e.id === id).map(poolKeyOf));
  setPool({
    entries: poolState.entries.filter((e) => e.id !== id),
    activeId: poolState.activeId && removed.has(poolState.activeId) ? null : poolState.activeId,
    minimized: poolState.minimized.filter((k) => !removed.has(k)),
  });
}

/**
 * Уйти с полноэкранного мини-приложения: назад, а по прямой ссылке — в магазин Mini.
 * Дебаунс 400 мс: двойной тап по «свернуть»/«закрыть» не должен снять два экрана.
 */
let lastLeaveAt = 0;
function leaveMiniScreen() {
  const now = Date.now();
  if (now - lastLeaveAt < 400) return;
  lastLeaveAt = now;
  try {
    if (router.canGoBack()) {
      router.back();
      return;
    }
  } catch {
    /* падаем на запасной маршрут */
  }
  router.replace('/mini' as never);
}

/** Параметры маршрута /mini-app для повторного открытия кадра из дока. */
function miniRouteParams(e: MiniAppDesc): { id: string; name?: string; iconUrl?: string } {
  return { id: e.id, ...(e.name ? { name: e.name } : {}), ...(e.iconUrl ? { iconUrl: e.iconUrl } : {}) };
}

/** Человеческий текст ошибки кадра по технической причине из MiniFrame. */
function frameErrorText(reason: string | null): string {
  if (!reason) return 'Не удалось загрузить приложение';
  if (reason === 'blocked') {
    return 'Сайт не разрешает открывать себя внутри другого приложения, поэтому Kinto не может показать его в окне. Откройте его в новой вкладке браузера — там он работает как обычно.';
  }
  if (reason === 'timeout') return 'Приложение не ответило вовремя. Проверьте соединение и попробуйте снова.';
  if (reason === 'load') return 'Нет соединения с приложением. Проверьте интернет и повторите.';
  if (reason === 'render_gone') return 'Системе не хватило памяти для приложения. Закройте лишние приложения и повторите.';
  if (reason === 'launch_failed') return 'Приложение не подтвердило запуск. Повторите попытку.';
  if (reason.startsWith('http_')) {
    const code = reason.slice(5);
    if (code === '404') return 'Приложение не найдено на своём сервере (404).';
    if (code.startsWith('5')) return `Сайт приложения временно недоступен (ошибка ${code}).`;
    return `Сайт приложения ответил ошибкой ${code}.`;
  }
  return 'Не удалось загрузить приложение';
}

/** Web: браузер сам говорит, что сети нет (тот же сигнал, что использует api.req). На native navigator.onLine недоступен. */
function browserReportsOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}
function browserReportsOnline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === true;
}

/**
 * Запрос упал по сети, а не ответом Hub: api.req бросает не-ApiError только когда fetch
 * не дошёл до Hub (отклонён/таймаут по кандидатам/mesh недоступен/'offline' от navigator).
 * ApiError означает обратное — Hub достижим, офлайн-фолбэк не нужен.
 */
function isNetworkishLaunchError(e: unknown): boolean {
  return !(e instanceof ApiError);
}

/**
 * Признанный офлайн для fast-fail моста (см. onCall): нет WS-транспорта и нет mesh-шлюза.
 * - transportOnline — основной сигнал стора: false = WS к Hub не поднят.
 * - Mesh-шлюз (transportModule + transportGateway) может донести /call без WS — api.req там
 *   сам уходит в meshHttp при !transportOnline && transportModule, резать такой вызов нельзя.
 * - Web: navigator.onLine===true не гарантирует доступность Hub, но даёт HTTP обычный шанс
 *   с его таймаутами (иначе старт до WS на вебе ложно резал бы вызовы); onLine===false — достоверный офлайн.
 * - Native: navigator.onLine нет — остаётся transportOnline. Риск: в первые секунды после холодного
 *   старта WS ещё не поднялся при живом HTTP — поэтому fast-fail в onCall дополнительно требует
 *   (transportHasBeenOnline || browserReportsOffline() || офлайн-запись пула): до первого онлайна
 *   сессии обычный путь api.req сохраняется.
 */
let transportHasBeenOnline = useStore.getState().transportOnline;
useStore.subscribe((s) => {
  if (s.transportOnline) transportHasBeenOnline = true;
});
function bridgeLooksOffline(): boolean {
  const s = useStore.getState();
  if (s.transportOnline) return false;
  if (Boolean(s.transportModule) && s.transportGateway) return false;
  if (browserReportsOnline()) return false;
  return true;
}

/** Хост размонтирован (logout): пул умирает вместе с кадрами и тикетами. */
export function clearMiniPool() {
  if (poolState.entries.length || poolState.activeId || poolState.minimized.length) {
    setPool({ entries: [], activeId: null, minimized: [] });
  }
}

/**
 * Хост пула в _layout: поверх стека. Полный экран edge-to-edge: absolute-ребёнок
 * позиционируется от border-box родителя, padding НЕ сдвигает его (Yoga
 * AbsoluteLayout.cpp: position + border + margin; CSS absolute — padding box).
 * Поэтому top/left/right: 0 уже растягивают хост на всё окно; прежние
 * отрицательные -shell.padding* уводили его ЗА окно на величину отступов
 * AppShell, и кнопки/контент кадра оказывались под статус-баром/вырезом.
 *
 * Safe-area: padding кадра — в MiniEntry ниже, НЕ здесь: бокс кадра
 * получает padding = insets (useShellMetrics), поэтому контент приложения
 * начинается ниже Dynamic Island/статус-бара и выше home-indicator. Контейнер
 * прозрачен: в safe-area зонах виден фон приложения, а не страницы. Страница
 * внутри уже ужатого кадра видит его viewport: её env(safe-area) относительно
 * кадра внутри паддированного бокса ≈ 0, двойного отступа нет. Оверлеи хоста и
 * кнопки сворачивания/закрытия — вне паддированного бокса (см. MiniEntry):
 * insets+12 от края ОКНА.
 *
 * Контейнер живёт всегда (absolute, pointerEvents box-none) — на раскладку AppShell
 * и позицию скролла чатов не влияет, зато док свёрнутых приложений успевает
 * проиграть анимацию исчезновения, когда пул опустел.
 */
export function MiniAppHost() {
  const s = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  // Размонтирование хоста (logout) уносит и пул, и пилюлю свёрнутого браузера:
  // после смены аккаунта чужой адрес не должен висеть в доке.
  React.useEffect(() => () => { clearMiniPool(); setBrowserPill(null); }, []);
  return (
    <View
      pointerEvents="box-none"
      style={{
        position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 30,
      }}
    >
      {s.entries.map((e) => {
        const key = poolKeyOf(e);
        return (
          <MiniSlot key={key} active={s.activeId === key} minimized={s.minimized.includes(key)}>
            <ErrorBoundary zone="mini" compact>
              <MiniEntry desc={e} active={s.activeId === key} />
            </ErrorBoundary>
          </MiniSlot>
        );
      })}
      <MiniDock state={s} />
    </View>
  );
}

/**
 * Слот кадра в пуле. Неактивный кадр остаётся смонтированным (keep-alive), но на
 * web получает DOM-атрибут inert: скрытый iframe с opacity 0 иначе остаётся в
 * порядке табуляции и в дереве доступности, а его фокус удерживается в контейнере,
 * который React Navigation помечает aria-hidden (Chrome: «Blocked aria-hidden on
 * an element because its descendant retained focus»). Перед скрытием снимаем фокус.
 *
 * Сворачивание/разворачивание анимирует только обёртку (Reanimated-пружина):
 * кадр при этом не перемонтируется. В док кадр «улетает» уменьшением и сдвигом
 * к нижней пилюле, из дока — вырастает обратно; скрытие системным «назад»
 * (keep-alive без строки в доке) остаётся простым затуханием.
 */
function MiniSlot({ active, minimized, children }: { active: boolean; minimized: boolean; children: React.ReactNode }) {
  const ref = React.useRef<View | null>(null);
  const reduced = useEffectiveReduceMotion();
  const { width, height } = useWindowDimensions();
  const shell = useShellMetrics();
  // Куда летит кадр: центр нижней полосы дока. Точная высота дока зависит от навбара
  // и числа строк, но кадр гаснет к ~70% пружины, поэтому промах кромки не виден.
  const anchorX = width / 2;
  const anchorY = height - (shell.insets.bottom || 0) - 64;
  const progress = useSharedValue(active ? 0 : 1);
  const fly = useSharedValue(active ? 0 : minimized ? 1 : 0);
  const wasMinimized = React.useRef(minimized);

  React.useEffect(() => {
    if (active) {
      // Возврат из дока: кадр вырастает из пилюли, а не просто проявляется.
      if (wasMinimized.current) fly.value = 1;
      if (reduced) {
        progress.value = 0;
        fly.value = 0;
      } else {
        progress.value = withSpring(0, FRAME_SPRING, (finished) => {
          if (finished) fly.value = 0;
        });
      }
    } else {
      fly.value = minimized ? 1 : 0;
      progress.value = reduced ? 1 : withSpring(1, FRAME_SPRING);
    }
    wasMinimized.current = minimized;
  }, [active, minimized, reduced, progress, fly]);

  const animStyle = useAnimatedStyle(() => {
    const p = progress.value;
    const k = p * fly.value;
    return {
      opacity: interpolate(p, [0, 1], [1, 0], Extrapolation.CLAMP),
      transform: [
        { translateX: (anchorX - width / 2) * k },
        { translateY: (anchorY - height / 2) * k },
        { scale: interpolate(k, [0, 1], [1, 0.14], Extrapolation.CLAMP) },
      ],
    };
  });

  React.useEffect(() => {
    if (Platform.OS !== 'web') return undefined;
    const node = ref.current as unknown as HTMLElement | null;
    if (!node) return undefined;
    if (active) {
      node.removeAttribute('inert');
      return undefined;
    }
    const el = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
    if (el && el !== document.body && node.contains(el) && typeof el.blur === 'function') el.blur();
    node.setAttribute('inert', '');
    return () => node.removeAttribute('inert');
  }, [active]);
  return (
    <Animated.View
      ref={ref}
      pointerEvents={active ? 'auto' : 'none'}
      style={[{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }, animStyle]}
    >
      {children}
    </Animated.View>
  );
}

/** Док на главных страницах не показываем: полноэкранное мини, диалог/звонок, композер, вход. */
function dockAllowed(pathname: string): boolean {
  if (!pathname) return false;
  if (pathname.startsWith('/mini-app')) return false;
  if (pathname.startsWith('/browser')) return false;
  if (pathname.startsWith('/chat/')) return false;
  if (pathname.startsWith('/compose')) return false;
  if (pathname.startsWith('/call')) return false;
  if (pathname === '/' || pathname.startsWith('/login') || pathname.startsWith('/register') || pathname.startsWith('/verify')) return false;
  return true;
}

/**
 * Нижний док свёрнутых мини-приложений: капсула над навбаром на главных страницах.
 * Каждая строка — иконка, имя, кнопка × (полная выгрузка). Тап по строке возвращает
 * тот же смонтированный кадр (без перезагрузки). Максимум MAX_DOCKED строк;
 * четвёртое приложение вытесняет самое старое с тостом (см. activateMiniApp).
 *
 * Первой строкой сюда же попадает свёрнутый встроенный браузер (browserPill):
 * его кадр живёт в маршруте /browser и при сворачивании размонтируется, поэтому
 * пилюля хранит адрес и разворот открывает браузер заново (см. browserPill.ts).
 * Появление/исчезновение строки даёт капсуле лёгкий пружинный толчок, а весь док
 * въезжает и выезжает пружиной вместо прежнего 180-мс тайминга.
 */
function MiniDock({ state }: { state: PoolState }) {
  const theme = useTheme();
  const shell = useShellMetrics();
  const pathname = usePathname() ?? '';
  const wide = useIsWide();
  const reduced = useEffectiveReduceMotion();
  const { width: windowWidth } = useWindowDimensions();
  const insets = shell.insets;
  const myUsername = useStore((s) => s.me?.username ?? s.session?.username ?? '');
  const searchActive = useChatSearchActive();
  const browserPill = useBrowserPill();
  const [keyboardOpen, setKeyboardOpen] = React.useState(false);

  React.useEffect(() => {
    if (Platform.OS === 'web') return undefined;
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSub = Keyboard.addListener(showEvent, () => setKeyboardOpen(true));
    const hideSub = Keyboard.addListener(hideEvent, () => setKeyboardOpen(false));
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  const seenIds = new Set<string>();
  const items = state.minimized
    .map((key) => state.entries.find((e) => poolKeyOf(e) === key))
    .filter((e): e is MiniAppDesc => {
      if (!e || seenIds.has(e.id)) return false;
      seenIds.add(e.id);
      return true;
    });
  const count = items.length + (browserPill ? 1 : 0);
  // В диалоге док Mini скрыт композером, но пилюля браузера нужна сразу после
  // сворачивания ссылки из чата: показываем её одну над полем ввода.
  const inChat = pathname.startsWith('/chat/');
  const browserOnlyInChat = inChat && Boolean(browserPill) && items.length === 0 && state.activeId === null;
  const visible = count > 0 && state.activeId === null && (dockAllowed(pathname) || browserOnlyInChat) && !keyboardOpen && !searchActive;

  const anim = useSharedValue(0);
  const bounce = useSharedValue(1);
  const [mounted, setMounted] = React.useState(false);
  React.useEffect(() => {
    if (visible) setMounted(true);
    if (reduced) {
      anim.value = visible ? 1 : 0;
      if (!visible) setMounted(false);
      return;
    }
    anim.value = withSpring(visible ? 1 : 0, DOCK_SPRING, (finished) => {
      if (finished && !visible) runOnJS(setMounted)(false);
    });
  }, [visible, reduced, anim]);

  // Добавили/убрали строку (мини свернулось, браузер свёрнут/развёрнут/закрыт):
  // капсула коротко сжимается и пружиной возвращается — «слегка пружинный» отклик.
  const prevCount = React.useRef(count);
  React.useEffect(() => {
    if (prevCount.current === count) return;
    prevCount.current = count;
    if (reduced) return;
    bounce.value = 0.94;
    bounce.value = withSpring(1, DOCK_SPRING);
  }, [count, reduced, bounce]);

  const dockStyle = useAnimatedStyle(() => ({
    opacity: anim.value,
    transform: [
      { translateY: interpolate(anim.value, [0, 1], [14, 0], Extrapolation.CLAMP) },
      { scale: bounce.value },
    ],
  }));

  if (!mounted) return null;

  // На мобильном док стоит над нижней капсулой навигации (её прячет только чат и клавиатура),
  // на ПК навбара снизу нет — док у нижнего края. Профиль чужого пользователя: навбар виден.
  const userMatch = /^\/user\/([^/]+)(?:\/edit)?/.exec(pathname);
  const viewingOtherProfile =
    Boolean(userMatch) &&
    !pathname.endsWith('/edit') &&
    decodeURIComponent(userMatch?.[1] ?? '').toLowerCase() !== myUsername.toLowerCase();
  const navbarVisible =
    !wide &&
    (pathname.startsWith('/chats') ||
      pathname.startsWith('/feed') ||
      pathname.startsWith('/mini') ||
      pathname.startsWith('/settings') ||
      viewingOtherProfile);
  const bottom = wide
    ? (insets.bottom || 0) + 20
    : (insets.bottom || 0) + (navbarVisible ? 6 + MOBILE_CAPSULE_HEIGHT + 8 : 16);
  // Над композером диалога: поле ввода ~73px + зазор. Клавиатура открыта → док скрыт.
  const composerLift = browserOnlyInChat ? 66 : 0;
  const dockBottom = bottom + composerLift;
  const dockWidth = Math.max(160, Math.min(320, windowWidth - 32 - (insets.left || 0) - (insets.right || 0)));

  const open = (key: string) => {
    const entry = state.entries.find((e) => poolKeyOf(e) === key);
    if (!entry) return;
    if (entry.offline) {
      // Офлайн-кадр не переиспользуем: повторное открытие идёт обычным онлайн-путём
      // (при мёртвой сети launch снова упадёт в офлайн-фолбэк).
      removeMiniKey(key);
      router.push({ pathname: '/mini-app', params: miniRouteParams(entry) } as never);
      return;
    }
    resumeMiniApp(key);
    router.push({ pathname: '/mini-app', params: miniRouteParams(entry) } as never);
  };

  /** Развернуть браузер: тот же адрес, но новая страница (кадр маршрута не сохранялся). */
  const openBrowser = () => {
    if (!browserPill) return;
    const target = browserPill.url;
    setBrowserPill(null);
    // restore=1: экран браузера проигрывает пружину разворота из пилюли.
    router.push({ pathname: '/browser', params: { url: target, restore: '1' } } as never);
  };

  return (
    <Animated.View
      pointerEvents={visible ? 'box-none' : 'none'}
      style={[
        { position: 'absolute', left: 0, right: 0, bottom: dockBottom, alignItems: 'center', zIndex: 40 },
        dockStyle,
      ]}
    >
      <Glass
        radius={20}
        priority="high"
        fill={GLASS_FILL_DOCK}
        borderColor={theme.line}
        style={{ width: dockWidth, padding: 6, gap: 2 }}
      >
        {browserPill ? (
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <Pressable
              onPress={openBrowser}
              accessibilityRole="button"
              accessibilityLabel={`Развернуть браузер: ${browserPill.host || 'сайт'}`}
              style={({ pressed }) => ({
                flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minWidth: 0,
                paddingLeft: 6, paddingVertical: 5, borderRadius: 14,
                backgroundColor: pressed ? theme.surfacePressed : 'transparent',
              })}
            >
              <View style={{ width: 30, height: 30, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.surfacePressed }}>
                <Ionicons name="globe-outline" size={18} color={theme.textPrimary} />
              </View>
              <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: theme.textPrimary, fontSize: 13, fontWeight: '600' }}>
                {browserPill.host || 'Сайт'}
              </Text>
            </Pressable>
            <Pressable
              onPress={() => setBrowserPill(null)}
              accessibilityRole="button"
              accessibilityLabel="Закрыть браузер"
              hitSlop={6}
              style={({ pressed }) => ({
                width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center',
                backgroundColor: pressed ? theme.surfacePressed : 'transparent',
              })}
            >
              <Ionicons name="close" size={18} color={theme.textSecondary} />
            </Pressable>
          </View>
        ) : null}
        {items.map((entry) => {
          const key = poolKeyOf(entry);
          const name = entry.name || 'Мини-приложение';
          return (
            <View key={entry.id} style={{ flexDirection: 'row', alignItems: 'center' }}>
              <Pressable
                onPress={() => open(key)}
                accessibilityRole="button"
                accessibilityLabel={`Открыть ${name}`}
                style={({ pressed }) => ({
                  flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minWidth: 0,
                  paddingLeft: 6, paddingVertical: 5, borderRadius: 14,
                  backgroundColor: pressed ? theme.surfacePressed : 'transparent',
                })}
              >
                <AppIcon app={{ name, iconUrl: entry.iconUrl ?? null }} size={30} />
                <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: theme.textPrimary, fontSize: 13, fontWeight: '600' }}>
                  {name}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => removeMiniAppById(entry.id)}
                accessibilityRole="button"
                accessibilityLabel={`Закрыть ${name}`}
                hitSlop={6}
                style={({ pressed }) => ({
                  width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center',
                  backgroundColor: pressed ? theme.surfacePressed : 'transparent',
                })}
              >
                <Ionicons name="close" size={18} color={theme.textSecondary} />
              </Pressable>
            </View>
          );
        })}
      </Glass>
    </Animated.View>
  );
}

type ConsentResult = { allow: string[]; deny: string[] } | null;

/** Исход гейта первого запуска: разрешено / отказано пользователем / окно не показывалось (запись скрыта). */
type GateOutcome = 'allowed' | 'denied' | 'skipped';

interface MiniGateRequest {
  appName: string;
  origin: string;
  iconUrl?: string | null;
  /** Полный заявленный доступ приложения (не только недостающие права). */
  scopes: string[];
  /** Уже запрещённые пользователем ранее — «Разрешить» их не воскрешает. */
  deniedScopes?: string[];
}

/**
 * Подписи прав гейта: сосредоточены на формулировках Hub (routes/mini.ts MINI_SCOPES) —
 * все 12 прав Hub здесь покрыты; неизвестное будущее право покажется своим id
 * через fallback MINI_SCOPE_LABELS, а не сырым ключом в локали.
 */
const GATE_SCOPE_LABELS: Record<string, string> = {
  username: 'Ваш username',
  email: 'Ваша почта',
  name: 'Ваше имя',
  avatar: 'Ваша аватарка',
  birthday: 'Дата рождения',
  city: 'Город',
  'kmesh.modules': 'Информация о ваших модулях kMesh',
  'messages.send': 'Отправлять вам сообщения',
  'messages.read': 'Доступ к сообщениям',
  storage: 'Хранилище приложения',
  camera: 'Камера',
  geolocation: 'Геопозиция',
};
const gateScopeLabel = (s: string): string => GATE_SCOPE_LABELS[s] ?? MINI_SCOPE_LABELS[s] ?? s;
const gateScopeMeta = (s: string) => api.MINI_SCOPES.find((m) => m.id === s);

/**
 * Окно первого запуска на устройстве: иконка + имя, origin, полный доступ списком
 * (или честное «без дополнительных доступов» для scopeless-приложений), бинарные
 * «Разрешить»/«Отклонить». Гранулярный выбор по правам остаётся у hub-окна askNow
 * для новых прав посреди сессии и в настройках — гейт решает только «открываем/нет».
 */
function MiniGateSheet({ request, onDone }: {
  request: MiniGateRequest | null;
  /** true — «Разрешить»; false — «Отклонить»; null — отмена (тап снаружи/back): тоже не открываем. */
  onDone: (allow: boolean | null) => void;
}) {
  const theme = useTheme();
  if (!request) return null;
  const denied = new Set(request.deniedScopes ?? []);
  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => onDone(null)}>
      <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center', padding: 20 }} onPress={() => onDone(null)}>
        <Pressable onPress={() => undefined} style={{ width: '100%', maxWidth: 420, borderRadius: 22, padding: 20, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.line }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <AppIcon app={{ name: request.appName, iconUrl: request.iconUrl ?? null }} size={56} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ color: theme.textPrimary, fontSize: 20, fontWeight: '800' }} numberOfLines={2}>{request.appName}</Text>
              <Text style={{ color: theme.textSecondary, fontSize: 12, marginTop: 4 }} numberOfLines={1}>{request.origin}</Text>
            </View>
          </View>
          {request.scopes.length ? (
            <>
              <Text style={{ color: theme.textPrimary, fontWeight: '700', marginTop: 16 }}>Приложение запрашивает доступ:</Text>
              <View style={{ marginTop: 10, gap: 10 }}>
                {request.scopes.map((s) => {
                  const m = gateScopeMeta(s);
                  const wasDenied = denied.has(s);
                  return (
                    <View key={s} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
                      <Ionicons name="shield-checkmark-outline" size={19} color={wasDenied ? theme.textDisabled : theme.accent} style={{ marginTop: 1 }} />
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: theme.textPrimary }}>
                          {gateScopeLabel(s)}{m?.locked ? ' · обязательно' : ''}{wasDenied ? ' · ранее запрещено' : ''}
                        </Text>
                        {m?.hint ? <Text style={{ color: theme.textSecondary, fontSize: 12 }}>{m.hint}</Text> : null}
                      </View>
                    </View>
                  );
                })}
              </View>
            </>
          ) : (
            <Text style={{ color: theme.textPrimary, fontWeight: '700', marginTop: 16 }}>Без дополнительных доступов: только открытие</Text>
          )}
          <Text style={{ color: theme.textDisabled, fontSize: 12, marginTop: 14 }}>
            Приложение не получает доступ к вашему аккаунту и переписке сверх перечисленного. Kinto отклоняет запросы без разрешения; изменить решение можно в любой момент.
          </Text>
          <View style={{ flexDirection: 'row', gap: 10, marginTop: 16 }}>
            <Pressable onPress={() => onDone(false)} accessibilityRole="button" accessibilityLabel="Отклонить" style={{ flex: 1, height: 48, borderRadius: 14, backgroundColor: theme.surfacePressed, alignItems: 'center', justifyContent: 'center' }}>
              <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>Отклонить</Text>
            </Pressable>
            <Pressable onPress={() => onDone(true)} accessibilityRole="button" accessibilityLabel="Разрешить" style={{ flex: 1.4, height: 48, borderRadius: 14, backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center' }}>
              <Text style={{ color: theme.onAccent, fontWeight: '800' }}>Разрешить</Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
/** Мутации денег в Koin: по kMesh разрешено только чтение (см. docs/koin-kmesh.md). */
const MONEY_METHODS = new Set([
  'wallet.transfer', 'wallet.buyModule', 'wallet.confirmHandover', 'wallet.appeal', 'wallet.setSalePrice',
  // Платежи: подтверждение счёта и оформление подписки списывают баланс.
  'wallet.payInvoice', 'wallet.subscribe',
]);
const METHODS = new Set([
  'user.get', 'modules.list', 'permissions.get', 'messages.send', 'messages.history',
  'storage.get', 'storage.set', 'storage.delete', 'storage.keys',
  // Father mini-app (управление ботами): диспетчер на Hub — параллельный агент;
  // до его приземления вызовы честно падают unknown_method и приложение тостит ошибку.
  'bots.list', 'bots.create', 'bots.rotateToken', 'bots.patch', 'bots.setCommands',
  'bots.linkMini', 'bots.unlinkMini', 'bots.setSuspended', 'minis.list', 'minis.create',
  // Koin-кошелёк (wallet mini-app): диспетчер на Hub — параллельный агент;
  // до его приземления вызовы честно падают unknown_method от Hub.
  'wallet.me', 'wallet.history', 'wallet.transfer', 'wallet.buyModule',
  'wallet.confirmHandover', 'wallet.appeal', 'wallet.myEscrows', 'wallet.market',
  'wallet.setSalePrice', 'wallet.myModulesSale', 'openChat',
  // Платежи/подписки: мини создаёт счёт (деньги не двигает), кошелёк оплачивает.
  'pay.create', 'pay.status', 'pay.cancel', 'pay.list',
  'subscriptions.plans', 'subscriptions.current',
  'wallet.invoices', 'wallet.payInvoice', 'wallet.cancelInvoice', 'wallet.subscriptions',
  'wallet.plans', 'wallet.subscribe', 'wallet.cancelSubscription', 'wallet.resumeSubscription',
  'wallet.topupRequests', 'wallet.requestTopup',
  // Kinto Parser (parser mini-app): диспетчер Hub поддерживает parser.*, хост обязан
  // пропустить их в miniCall, иначе старт приложения получает unknown_method.
  'parser.config', 'parser.list', 'parser.channels', 'parser.create', 'parser.update',
  'parser.delete', 'parser.check', 'parser.subscribe', 'parser.cancelSubscription',
  'parser.resumeSubscription', 'parser.retrySubscription', 'parser.credentialsStatus',
  'parser.setCredentials', 'parser.deleteCredentials',
]);

/**
 * Методы моста, которым Hub требует право (scope). Достаточно любого права из списка
 * (messages.history принимает messages.read или messages.send). Если право заявлено,
 * но не выдано, хост сам показывает окно согласия; если не заявлено — честный отказ.
 */
const METHOD_SCOPES: Record<string, string[]> = {
  'modules.list': ['kmesh.modules'],
  'messages.send': ['messages.read'],
  'messages.history': ['messages.read', 'messages.send'],
  'storage.get': ['storage'],
  'storage.set': ['storage'],
  'storage.delete': ['storage'],
  'storage.keys': ['storage'],
};

/**
 * Одно приложение в пуле. Жизнь: создаётся при первой активации, остаётся смонтированным
 * скрытым после ухода с экрана, размонтируется только при вытеснении из пула или logout.
 */
function MiniEntry({ desc, active }: { desc: MiniAppDesc; active: boolean }) {
  const theme = useTheme();
  // Только настоящие safe-area инсеты (без shell-довесков +16/+12): кнопки
  // сидят на insets.top/right + 12 от края окна, а бокс кадра ниже паддится ровно
  // инсетами — кнопки оказываются в 12px внутри контентной зоны кадра, без двойного
  // смещения (сами кнопки вне паддированного бокса, см. разметку).
  const shell = useShellMetrics();
  const id = desc.id;
  // Офлайн-запись пула: кадр и grants-снапшот поднимаются сразу из кэша запуска (без сети).
  // Ключ записи фиксирован на жизнь инстанса (ключ в пуле), поэтому offline берём один раз при монтировании.
  const offlineRef = React.useRef(Boolean(desc.offline));
  const [info, setInfo] = React.useState<{ url: string; origin: string } | null>(() => {
    if (!desc.offline) return null;
    const c = getMiniLaunchCacheEntry(desc.id);
    return c ? { url: c.url, origin: c.origin } : null;
  });
  const [failed, setFailed] = React.useState<null | 'launch' | 'frame'>(null);
  const [ready, setReady] = React.useState(false);
  /** Кадр загрузился без Kinto SDK: обычный сайт, показываем его как есть. */
  const [plainSite, setPlainSite] = React.useState(false);
  /** Подсказка «доступы не действуют» скрыта пользователем (только на текущий показ). */
  const [plainHintDismissed, setPlainHintDismissed] = React.useState(false);
  const [appName, setAppName] = React.useState(() => {
    if (desc.offline) {
      const c = getMiniLaunchCacheEntry(desc.id);
      if (c?.name) return c.name;
    }
    return desc.name ?? '';
  });
  const [mountKey, setMountKey] = React.useState(0);
  const [attempt, setAttempt] = React.useState(0);
  const [consent, setConsent] = React.useState<ConsentRequest | null>(null);
  const [gate, setGate] = React.useState<MiniGateRequest | null>(null);
  /** Причина ошибки кадра для текста оверлея ('timeout', 'load', 'http_500', 'render_gone'...). */
  const [frameError, setFrameError] = React.useState<string | null>(null);
  /** Автоповтор после временной ошибки: показываем «Переподключаемся…», а не ошибку. */
  const [retrying, setRetrying] = React.useState(false);
  /** Прогресс загрузки страницы (native onLoadProgress), 0..100; на вебе не приходит. */
  const [progress, setProgress] = React.useState(0);

  const resolver = React.useRef<((r: ConsentResult) => void) | null>(null);
  const gateResolver = React.useRef<((r: boolean | null) => void) | null>(null);
  const first = React.useRef<api.MiniLaunch | null>(null);
  const state = React.useRef((() => {
    if (desc.offline) {
      const c = getMiniLaunchCacheEntry(desc.id);
      if (c) return { declared: c.declared, granted: c.granted, denied: c.denied, name: c.name, origin: c.origin };
    }
    return { declared: [] as string[], granted: [] as string[], denied: [] as string[], name: '', origin: '' };
  })());
  const consentChain = React.useRef<Promise<unknown>>(Promise.resolve());
  const lastAsk = React.useRef<{ sig: string; at: number }>({ sig: '', at: 0 });
  const toastAt = React.useRef(new Map<string, number>());
  const downloadsInFlight = React.useRef(new Set<string>());
  const controls = React.useRef<MiniFrameControls | null>(null);
  const activeRef = React.useRef(active);
  activeRef.current = active;
  const consentRef = React.useRef<ConsentRequest | null>(null);
  consentRef.current = consent;
  const gateRef = React.useRef<MiniGateRequest | null>(null);
  gateRef.current = gate;
  const startParam = desc.startParam ?? '';
  const startParamRef = React.useRef(startParam);
  startParamRef.current = startParam;
  const descNameRef = React.useRef(desc.name ?? '');
  descNameRef.current = desc.name ?? '';
  const iconUrlRef = React.useRef<string | null | undefined>(desc.iconUrl);
  iconUrlRef.current = desc.iconUrl;
  const prevStartParamRef = React.useRef(startParam);
  const mountedRef = React.useRef(true);
  const readyRef = React.useRef(false);
  const failedRef = React.useRef(false);
  const infoRef = React.useRef<{ url: string; origin: string } | null>(null);
  infoRef.current = info;
  /** Сколько автоповторов уже было для текущего кадра (один на попытку запуска). */
  const autoRetry = React.useRef(0);
  const retryTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (retryTimer.current) {
        clearTimeout(retryTimer.current);
        retryTimer.current = null;
      }
      // Висячий запрос согласия не должен держать цепочку и вызывающего навсегда.
      resolver.current?.(null);
      resolver.current = null;
      gateResolver.current?.(null);
      gateResolver.current = null;
    };
  }, []);

  const askNow = React.useCallback((req: ConsentRequest) => new Promise<ConsentResult>((resolve) => {
    resolver.current = resolve;
    setConsent(req);
  }), []);
  const answer = React.useCallback((r: ConsentResult) => {
    setConsent(null);
    const res = resolver.current;
    resolver.current = null;
    res?.(r);
  }, []);
  const askGate = React.useCallback((req: MiniGateRequest) => new Promise<boolean | null>((resolve) => {
    gateResolver.current = resolve;
    setGate(req);
  }), []);
  const answerGate = React.useCallback((r: boolean | null) => {
    setGate(null);
    const res = gateResolver.current;
    gateResolver.current = null;
    res?.(r);
  }, []);

  /**
   * Очередь согласия: транзакции «перепроверить права -> показать окно -> сохранить -> обновить state»
   * выполняются строго по одной. Вторая одновременная просьба ждёт первую и после неё
   * перепроверяет гранты по актуальному state (второй показ — только для ещё недостающих прав),
   * а не теряется, как было при одном resolver и троттлинге «молчком».
   */
  const enqueueConsent = React.useCallback(<T,>(fn: () => Promise<T>): Promise<T> => {
    const task = consentChain.current.then(fn, fn);
    consentChain.current = task.then(() => undefined, () => undefined);
    return task;
  }, []);

  /**
   * Закрыть окно = полностью выгрузить кадр (WebView размонтируется) и уйти назад.
   * Keep-alive остаётся для системного «назад»/жеста: маршрут размонтируется,
   * deactivateMiniApp оставляет кадр скрытым в пуле. Явный крестик означает «закрыть»,
   * а не «спрятать»: иначе закрытые приложения копили бы память без доступа из UI.
   */
  const close = React.useCallback(() => {
    const wasActive = mountedRef.current && activeRef.current;
    // Активное приложение закрываем целиком (обе возможные записи одного id);
    // скрытую в пуле запись — только её саму, не трогая активную копию того же приложения.
    if (wasActive) removeMiniAppById(id);
    else removeMiniKey(offlineRef.current ? `${id}:offline` : id);
    if (wasActive) leaveMiniScreen();
  }, [id]);

  /** Свернуть: кадр остаётся живым в пуле, а в доке появляется строка с иконкой и именем. */
  const minimize = React.useCallback(() => {
    if (!mountedRef.current || !activeRef.current) return;
    minimizeMiniApp(offlineRef.current ? `${id}:offline` : id);
    leaveMiniScreen();
  }, [id]);

  /** Id текущего пользователя для ключа локального согласия (сессия обязательна до ответа Hub). */
  const currentUserId = React.useCallback((): string =>
    useStore.getState().session?.userId ?? useStore.getState().me?.id ?? '', []);

  /**
   * Гейт первого запуска на устройстве: окно с ПОЛНЫМ заявленным доступом.
   * «Разрешить» подтверждает текущие hub-гранты и выдаёт ещё не спрошенные права
   * (ранее запрещённые не воскрешает) одним POST /mini/apps/:id/consent — после
   * этого hub-pending пуст, и askNow в той же активации не дублирует окно.
   * Локальная запись пишется только после успешной записи на Hub (для scopeless
   * hub не дёргаем: пустая строка грантов не нужна, bridge father/wallet права не проверяет).
   * 'skipped' — окно не показывалось (запись ушла с экрана): вызывающий просто выходит,
   * переактивация пула повторит гейт при возвращении; 'denied' — отказ/отмена после показа.
   */
  const promptFirstLaunchGate = React.useCallback(async (args: {
    appName: string; origin: string; declared: string[]; denied: string[];
  }): Promise<GateOutcome> => enqueueConsent(async (): Promise<GateOutcome> => {
    if (!activeRef.current) return 'skipped';
    const allow = await askGate({
      appName: args.appName,
      origin: args.origin,
      iconUrl: iconUrlRef.current ?? null,
      scopes: [...args.declared],
      deniedScopes: args.declared.filter((s) => args.denied.includes(s)),
    });
    if (!allow) return 'denied';
    const deniedList = args.declared.filter((s) => args.denied.includes(s));
    const allowList = args.declared.filter((s) => !args.denied.includes(s));
    let grantedScopes = allowList;
    if (args.declared.length) {
      const saved = await api.api.miniConsentSave(id, allowList, deniedList);
      state.current = { ...state.current, granted: saved.granted, denied: saved.denied };
      grantedScopes = saved.granted;
    }
    recordMiniConsentAllow(currentUserId(), id, { declared: args.declared, origin: args.origin, grantedScopes });
    return 'allowed';
  }), [askGate, currentUserId, enqueueConsent, id]);

  /** Отказ гейта: приложение не запущено — тост, запись пула долой, маршрут назад. */
  const denyGateLaunch = React.useCallback(() => {
    useStore.getState().pushToast({ kind: 'info', message: 'Приложение не запущено' });
    // close() выгружает запись из пула и уходит с экрана (если она активна).
    close();
  }, [close]);

  // Уход с экрана при открытом окне согласия: Modal рендерится порталом поверх всего
  // и не спрячется вместе с записью пула — отменяем запрос (вызывающий получит null).
  React.useEffect(() => {
    if (!active && consentRef.current) answer(null);
    if (!active && gateRef.current) answerGate(null);
  }, [active, answer, answerGate]);

  /** Перезапуск кадра со свежим launch-тикетом (getInit возьмёт новый, т.к. first сброшен). */
  const relaunchFrame = React.useCallback(() => {
    first.current = null;
    failedRef.current = false;
    readyRef.current = false;
    autoRetry.current = 0;
    if (retryTimer.current) { clearTimeout(retryTimer.current); retryTimer.current = null; }
    if (!mountedRef.current) return;
    setFrameError(null);
    setRetrying(false);
    setProgress(0);
    setFailed(null);
    setReady(false);
    setPlainSite(false);
    setPlainHintDismissed(false);
    setMountKey((k) => k + 1);
  }, []);

  /**
   * Успешный launch (тикет выдан): обновить кэш офлайн-запуска. Точка записи выбрана здесь,
   * а не по факту загрузки кадра — выданный тикет доказывает, что Hub и origin были достижимы.
   * Тикет в кэш не пишется (120с, одноразовый).
   */
  const rememberLaunch = React.useCallback((l: api.MiniLaunch) => {
    recordMiniLaunchCache(id, {
      url: l.url,
      origin: l.origin,
      name: state.current.name || descNameRef.current,
      iconUrl: iconUrlRef.current ?? null,
      declared: l.declared,
      granted: l.granted,
      denied: l.denied,
    });
  }, [id]);

  /**
   * Офлайн-init из кэша запуска: ticket null, права — последний известный снапшот
   * (state мог устареть относительно кэша, синхронизируем из кэша, если он есть).
   */
  const offlineInitFromCache = React.useCallback((): MiniInit => {
    const c = getMiniLaunchCacheEntry(id);
    if (c) state.current = { ...state.current, declared: c.declared, granted: c.granted, denied: c.denied };
    const s = state.current;
    return {
      ticket: null,
      offline: true,
      declared: s.declared,
      granted: s.granted,
      denied: s.denied,
      ...(startParamRef.current ? { startParam: startParamRef.current } : {}),
    };
  }, [id]);

  /** Перейти на отдельную офлайн-запись пула (текущая онлайн-запись останется скрытой как была). */
  const activateOfflineFallback = React.useCallback(() => {
    const name = state.current.name || descNameRef.current;
    activateOfflineMiniApp({
      id,
      ...(name ? { name } : {}),
      ...(iconUrlRef.current !== undefined ? { iconUrl: iconUrlRef.current } : {}),
      ...(startParamRef.current ? { startParam: startParamRef.current } : {}),
    });
  }, [id]);

  // Первичная загрузка: согласие -> launch -> кадр. Повтор — по смене attempt (кнопка «Повторить»).
  // Смена startParam (диплинк бота поверх уже открытого приложения) перезапускает кадр со свежим launch.
  React.useEffect(() => {
    let alive = true;
    const startParamChanged = prevStartParamRef.current !== startParam;
    prevStartParamRef.current = startParam;
    (async () => {
      // Офлайн-запись пула: consent/launch не выполняются — кадр поднялся из кэша при монтировании,
      // getInit для него отдаёт офлайн-init. Кэша уже нет (вытеснен) — оверлей; его retry уводит в онлайн-запись.
      if (offlineRef.current) {
        if (alive && !infoRef.current) {
          failedRef.current = true;
          setFailed('launch');
        }
        return;
      }
      try {
        // Web достоверно без сети: не ждём failover api.req — сразу офлайн-фолбэк, если есть кэш запуска.
        if (browserReportsOffline() && getMiniLaunchCacheEntry(id)) {
          if (alive) activateOfflineFallback();
          return;
        }
        const c = await api.api.miniConsent(id);
        if (!alive) return;
        state.current = { declared: c.declared, granted: c.granted, denied: c.denied, name: c.app.name, origin: c.app.origin };
        setAppName(c.app.name);
        // Гейт первого запуска на этом устройстве — ДО hub-окна и до launch: один раз
        // на fingerprint (appId+origin+declared). «Разрешить» пишет согласие на Hub
        // (pending после этого пуст) и локально, поэтому askNow ниже не дублирует окно;
        // без локального совпадения hub-pending мог быть пуст уже давно (scopeless,
        // отвеченные ранее права, второй девайс) — раньше такое приложение открывалось молча.
        let gateHandled = false;
        const gateSatisfied = miniConsentGateSatisfied(
          getMiniConsentRecord(currentUserId(), id), id, c.declared, c.app.origin, c.pending,
        );
        if (!gateSatisfied) {
          const gate = await promptFirstLaunchGate({ appName: c.app.name, origin: c.app.origin, declared: c.declared, denied: c.denied });
          if (!alive) return;
          if (gate === 'skipped') return;
          if (gate === 'denied') { denyGateLaunch(); return; }
          gateHandled = true;
        }
        if (!gateHandled && c.pending.length) {
          const outcome = await enqueueConsent(async (): Promise<{ r: ConsentResult; asked: boolean }> => {
            const missing = c.pending.filter((s) => !state.current.granted.includes(s));
            if (!missing.length) return { r: { allow: [], deny: [] }, asked: false };
            // Пользователь успел выйти до показа окна: не показываем поверх других экранов.
            if (!activeRef.current) return { r: { allow: [], deny: [] }, asked: false };
            const r = await askNow({ appName: c.app.name, origin: c.app.origin, scopes: missing, isUpdate: missing.length < c.declared.length });
            return { r, asked: true };
          });
          if (!alive) return;
          if (outcome.asked && !outcome.r) { close(); return; }
          if (outcome.asked && outcome.r) {
            const saved = await api.api.miniConsentSave(id, outcome.r.allow, outcome.r.deny);
            if (!alive) return;
            state.current = { ...state.current, granted: saved.granted, denied: saved.denied };
            recordMiniConsentAllow(currentUserId(), id, { declared: c.declared, origin: c.app.origin, grantedScopes: saved.granted });
          }
        }
        const l = await api.api.miniLaunch(id, startParam || undefined);
        if (!alive) return;
        recordMiniLaunch(id);
        rememberLaunch(l);
        first.current = l;
        state.current = { ...state.current, declared: l.declared, granted: l.granted, denied: l.denied };
        failedRef.current = false;
        readyRef.current = false;
        setFailed(null);
        setReady(false);
        setPlainSite(false);
        setPlainHintDismissed(false);
        setInfo({ url: l.url, origin: l.origin });
        if (startParamChanged && infoRef.current && mountedRef.current) setMountKey((k) => k + 1);
      } catch (e) {
        // Сеть мёртва (не ApiError: Hub ответил — это не офлайн, а его явная ошибка) и есть кэш запуска →
        // отдельная офлайн-запись пула; онлайн-запись/её тикет при этом не трогаются.
        if (alive && isNetworkishLaunchError(e) && getMiniLaunchCacheEntry(id)) {
          activateOfflineFallback();
          return;
        }
        if (alive) {
          failedRef.current = true;
          setFailed('launch');
        }
      }
    })();
    return () => { alive = false; };
  }, [id, attempt, startParam, askNow, enqueueConsent, close, rememberLaunch, activateOfflineFallback, currentUserId, promptFirstLaunchGate, denyGateLaunch]);

  /**
   * Переактивация пула (повторный вход без вытеснения): если права изменились, пока приложение
   * было скрыто (отзыв/выдача в настройках, новые declared), перезапускаем кадр со свежим
   * тикетом и актуальным grants-снапшотом; pending-права показываем окном как при первом входе.
   * Отмена этого окна кадр не трогает: Hub и так проверяет актуальные гранты на каждый вызов.
   */
  const prevActive = React.useRef(active);
  React.useEffect(() => {
    const was = prevActive.current;
    prevActive.current = active;
    if (!active || was) return;
    // Кадр ещё не поднимался (отмена первого согласия / ошибка launch): перезапуск кадра
    // не поможет (нет url) — повторяем полную загрузку (consent -> launch).
    if (!infoRef.current) {
      if (mountedRef.current) {
        failedRef.current = false;
        setFailed(null);
        setAttempt((a) => a + 1);
      }
      return;
    }
    if (failedRef.current && mountedRef.current) setFailed('frame');
    // Офлайн-запись пула: кадр остаётся как был, сетевой consent на переактивации не дёргаем.
    if (offlineRef.current) return;
    let alive = true;
    (async () => {
      try {
        const c = await api.api.miniConsent(id);
        if (!alive) return;
        const s = state.current;
        const grantsChanged =
          c.declared.join(',') !== s.declared.join(',') ||
          c.granted.join(',') !== s.granted.join(',') ||
          c.denied.join(',') !== s.denied.join(',');
        state.current = { ...s, declared: c.declared, granted: c.granted, denied: c.denied, name: c.app.name, origin: c.app.origin };
        setAppName(c.app.name);
        // Гейт устройства при смене fingerprint (origin/scopes), пока приложение было скрыто,
        // но hub спрашивать нечего (pending пуст — спрошено с другого устройства/в настройках):
        // hub-окно ниже такое не покажет, а кадр с новым origin запускать без спроса нельзя.
        // При pending>0 работает существующее hub-окно (обновление прав посреди сессии),
        // а его «Разрешить» дописывает локальную запись с новым fingerprint.
        const gateSatisfied = miniConsentGateSatisfied(
          getMiniConsentRecord(currentUserId(), id), id, c.declared, c.app.origin, c.pending,
        );
        if (!gateSatisfied && !c.pending.length) {
          const gate = await promptFirstLaunchGate({ appName: c.app.name, origin: c.app.origin, declared: c.declared, denied: c.denied });
          if (!alive) return;
          if (gate === 'denied') { denyGateLaunch(); return; }
          if (gate === 'allowed') {
            if (alive && mountedRef.current) relaunchFrame();
            return;
          }
          // 'skipped' (запись снова скрыта): без окна — обычная логика ниже.
        }
        if (!c.pending.length && !grantsChanged) return;
        if (c.pending.length) {
          const outcome = await enqueueConsent(async (): Promise<{ r: ConsentResult; asked: boolean }> => {
            const missing = c.pending.filter((x) => !state.current.granted.includes(x));
            if (!missing.length) return { r: { allow: [], deny: [] }, asked: false };
            if (!activeRef.current) return { r: { allow: [], deny: [] }, asked: false };
            const r = await askNow({ appName: c.app.name, origin: c.app.origin, scopes: missing, isUpdate: true });
            return { r, asked: true };
          });
          if (!alive) return;
          if (outcome.asked && !outcome.r) return;
          if (outcome.asked && outcome.r) {
            const saved = await api.api.miniConsentSave(id, outcome.r.allow, outcome.r.deny);
            if (!alive) return;
            state.current = { ...state.current, granted: saved.granted, denied: saved.denied };
            recordMiniConsentAllow(currentUserId(), id, { declared: c.declared, origin: c.app.origin, grantedScopes: saved.granted });
          } else if (!grantsChanged) {
            return;
          }
        }
        if (alive && mountedRef.current) relaunchFrame();
      } catch {
        /* сеть недоступна на переактивации: кадр остаётся как был */
      }
    })();
    return () => { alive = false; };
  }, [active, id, askNow, enqueueConsent, relaunchFrame, currentUserId, promptFirstLaunchGate, denyGateLaunch]);

  const getInit = React.useCallback(async (): Promise<MiniInit> => {
    // Офлайн-запись пула: тикет не выпускался и не хранился — init из кэша запуска, страница уже на экране.
    if (offlineRef.current) return offlineInitFromCache();
    // Повторный запуск эндпоинта (перезагрузка фрейма) — тоже успешный запуск для «Недавних».
    const cached = first.current;
    let launch: api.MiniLaunch;
    if (cached) {
      launch = cached;
    } else {
      try {
        launch = await api.api.miniLaunch(id, startParamRef.current || undefined);
      } catch (e) {
        // Кадр уже загрузился с origin (страница на экране), а выпуск тикета у Hub упал по сети:
        // отдаём офлайн-init из кэша вместо launch_failed — страница продолжит работу, мост будет
        // fast-fail'иться. first.current пуст и остаётся пуст — онлайн-состояние тикета не отравлено.
        if (isNetworkishLaunchError(e) && getMiniLaunchCacheEntry(id)) return offlineInitFromCache();
        throw e;
      }
      recordMiniLaunch(id);
      rememberLaunch(launch);
    }
    first.current = null;
    state.current = { ...state.current, declared: launch.declared, granted: launch.granted, denied: launch.denied };
    const startParam = launch.startParam ?? (startParamRef.current || undefined);
    return {
      ticket: launch.ticket,
      declared: launch.declared,
      granted: launch.granted,
      denied: launch.denied,
      ...(startParam ? { startParam } : {}),
    };
  }, [id, rememberLaunch, offlineInitFromCache]);

  /** Тосты хоста на коды RPC: permission_denied (с подписью права) и rate-limit; internal_error — только лог. */
  const toastRpcError = React.useCallback((code: string, scope?: string) => {
    if (code === 'internal_error') {
      console.warn(`[mini] internal_error app=${id}`);
      return;
    }
    let msg: string | null = null;
    if (code === 'permission_denied') {
      const label = scope ? (MINI_SCOPE_LABELS[scope] ?? scope) : null;
      msg = label ? `Приложение не получило доступ: ${label}` : 'Приложение не получило доступ';
    } else if (code === 'rate_limited' || code === 'too_many_requests') {
      // Hub отвечает слишком частым вызовам кодом too_many_requests (util.rateLimit).
      msg = 'Слишком много запросов от приложения';
    }
    if (!msg) return;
    const key = `${code}:${scope ?? ''}`;
    const now = Date.now();
    if (now - (toastAt.current.get(key) ?? 0) < 3000) return;
    toastAt.current.set(key, now);
    useStore.getState().pushToast({ kind: 'error', message: msg });
  }, [id]);

  /**
   * Подтверждение внешней ссылки: только http/https, заголовок — домен (паттерн SharedMedia).
   * Скрытое приложение пула диалоги не показывает: промис разрешается false.
   */
  const confirmExternalLink = React.useCallback((rawUrl: string): Promise<boolean> => new Promise<boolean>((resolve) => {
    let url = rawUrl;
    let domain = rawUrl;
    try {
      const u = new URL(rawUrl);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') { resolve(false); return; }
      url = u.href;
      domain = u.hostname.replace(/^www\./, '') || url;
    } catch {
      resolve(false);
      return;
    }
    if (!mountedRef.current || !activeRef.current) { resolve(false); return; }
    Alert.alert(domain, url, [
      { text: 'Отмена', style: 'cancel', onPress: () => resolve(false) },
      { text: 'Открыть в браузере', onPress: () => resolve(true) },
    ]);
  }), []);

  /** Native-переход в чужой origin / SDK openLink без ожидания результата: подтвердить -> Linking. */
  const handleExternalLink = React.useCallback((url: string) => {
    void confirmExternalLink(url).then((opened) => {
      if (!opened) return;
      void Linking.openURL(url).catch(() => useStore.getState().pushToast({ kind: 'error', message: 'Не удалось открыть ссылку' }));
    });
  }, [confirmExternalLink]);

  /**
   * Native iOS onFileDownload: скачивание в кэш устройства (expo-file-system, legacy API как
   * в data/files.ts) с тостами прогресса; публичного шеринга нет (expo-sharing не подключён),
   * поэтому финал — Alert с путём, как saveToDevice. Web загрузки ведёт браузер сам,
   * Android — внутренний DownloadManager WebView (сюда не попадает).
   */
  const handleFileDownload = React.useCallback((rawUrl: string) => {
    if (Platform.OS === 'web') return;
    let url = rawUrl;
    try {
      const u = new URL(rawUrl);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('scheme');
      url = u.href;
    } catch {
      useStore.getState().pushToast({ kind: 'error', message: 'Не удалось скачать файл' });
      return;
    }
    if (downloadsInFlight.current.has(url)) return;
    downloadsInFlight.current.add(url);
    void (async () => {
      const toast = (kind: 'info' | 'success' | 'error', message: string) => useStore.getState().pushToast({ kind, message });
      try {
        toast('info', 'Скачивание файла…');
        const mod: any = await import('expo-file-system');
        const dir: string = mod.cacheDirectory ?? mod.documentDirectory ?? '';
        if (!dir || typeof mod.createDownloadResumable !== 'function') throw new Error('fs_unavailable');
        let name = 'download';
        try { name = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() ?? '') || name; } catch { /* имя по умолчанию */ }
        name = name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'download';
        // Отдельный префикс: скачанные ресурсы мини-приложений учитываются и
        // вытесняются общим кэшем медиа (mediaDisk), а не лежат безымянно.
        const path = `${dir}mini-dl-${name}`;
        // Сначала кэш: тот же URL уже скачан — не тратим трафик повторно.
        const existing = await mod.getInfoAsync(path).catch(() => null);
        if (existing?.exists && !existing.isDirectory && (existing.size ?? 0) > 0) {
          toast('success', 'Файл уже в кэше');
          if (mountedRef.current && activeRef.current) Alert.alert('Файл уже загружен', `Сохранён в кэше устройства:\n${path}`);
          return;
        }
        let lastPct = -1;
        const task = mod.createDownloadResumable(url, path, {}, (pr: { totalBytesWritten: number; totalBytesExpectedToWrite: number }) => {
          if (!(pr.totalBytesExpectedToWrite > 0)) return; // -1: сервер не дал Content-Length
          const pct = Math.floor((pr.totalBytesWritten / pr.totalBytesExpectedToWrite) * 100);
          if (pct >= lastPct + 25 && pct < 100) { lastPct = pct; toast('info', `Скачивание: ${pct}%`); }
        });
        const res = await task.downloadAsync();
        if (!res || (typeof res.status === 'number' && res.status !== 200)) throw new Error('http');
        toast('success', 'Файл загружен');
        if (mountedRef.current && activeRef.current) Alert.alert('Файл загружен', `Сохранён в кэше устройства:\n${path}`);
      } catch {
        toast('error', 'Не удалось скачать файл');
      } finally {
        downloadsInFlight.current.delete(url);
      }
    })();
  }, []);

  const onCall = React.useCallback(async (method: string, p: Record<string, unknown>): Promise<MiniRpcResult> => {
    try {
      // SDK Kinto.openLink: хост подтверждает домен, браузер открывает только после согласия.
      if (method === 'openLink') {
        const url = typeof p.url === 'string' ? p.url : '';
        const opened = await confirmExternalLink(url);
        if (!opened) return { ok: true, data: { opened: false } };
        try {
          await Linking.openURL(url);
          return { ok: true, data: { opened: true } };
        } catch {
          useStore.getState().pushToast({ kind: 'error', message: 'Не удалось открыть ссылку' });
          return { ok: false, error: 'open_failed' };
        }
      }
      // SDK Kinto.openChat (wallet mini-app): перейти в чат Kinto, кадр остаётся
      // в пуле скрытым (экран /mini-app размонтируется — deactivateMiniApp).
      // chatId — id чата; если пришло похожее на username значение (без дефисов
      // uuid), хост создаёт/открывает прямой чат с этим участником сам.
      if (method === 'openChat') {
        const raw = typeof p.chatId === 'string' ? p.chatId.trim().replace(/^@/, '') : '';
        if (!raw) return { ok: false, error: 'invalid_chat' };
        try {
          let chatId = raw;
          if (/^[a-z0-9_]{3,32}$/i.test(raw) && !/^[0-9a-f-]{32,}$/i.test(raw)) {
            const created = await api.api.createChat({ type: 'direct', username: raw });
            chatId = created.id;
          }
          router.navigate(`/chat/${chatId}` as never);
          return { ok: true, data: { opened: true, chatId } };
        } catch {
          useStore.getState().pushToast({ kind: 'error', message: 'Не удалось открыть чат' });
          return { ok: false, error: 'open_failed' };
        }
      }
      // Fast-fail офлайн (см. bridgeLooksOffline): вызовы дальше идут в Hub через api.miniCall —
      // не запускаем failover-цикл api.req (9с × кандидаты + mesh), SDK мгновенно получит
      // {code:'offline'} вместо своего 15с timeout. Онлайн, но Hub недоступен — обычные таймауты req().
      // До первого transportOnline в сессии (холодный старт, WS ещё не поднялся) не режем — кроме
      // офлайн-записи пула и web-офлайна браузера, где сеть уже доказано мертва.
      if (bridgeLooksOffline() && (offlineRef.current || transportHasBeenOnline || browserReportsOffline())) {
        return { ok: false, error: 'offline' };
      }
      if (method === 'permissions.request') {
        const want = Array.isArray(p.scopes) ? (p.scopes as unknown[]).map(String) : [];
        await enqueueConsent(async () => {
          const s = state.current;
          const missing = want.filter((x) => s.declared.includes(x) && !s.granted.includes(x));
          if (!missing.length) return;
          // Скрытое приложение из пула: показывать окно некому — возвращаем текущие гранты.
          if (!activeRef.current) return;
          // Дебаунс только для идентичных одновременных запросов (окно шло <3с назад с тем же набором).
          const sig = missing.join(',');
          if (lastAsk.current.sig === sig && Date.now() - lastAsk.current.at < 3000) return;
          lastAsk.current = { sig, at: Date.now() };
          const r = await askNow({ appName: s.name, origin: s.origin, scopes: missing, isUpdate: false });
          if (r) {
            const res = await api.api.miniConsentSave(id, r.allow, r.deny);
            state.current = { ...state.current, granted: res.granted, denied: res.denied };
          }
        });
        return { ok: true, data: { declared: state.current.declared, granted: state.current.granted, denied: state.current.denied } };
      }
      if (!METHODS.has(method)) return { ok: false, error: 'unknown_method' };
      // Метод требует право, которого ещё нет: если приложение его заявило, показываем
      // окно согласия (та же очередь и сохранение, что у permissions.request) и после
      // разрешения продолжаем вызов; если не заявило — честный permission_denied.
      const neededScopes = METHOD_SCOPES[method];
      if (neededScopes && !neededScopes.some((s) => state.current.granted.includes(s))) {
        const declared = neededScopes.filter((s) => state.current.declared.includes(s));
        if (!declared.length) {
          toastRpcError('permission_denied', neededScopes[0]);
          return { ok: false, error: 'permission_denied', scope: neededScopes[0] };
        }
        let allowed = false;
        await enqueueConsent(async () => {
          const st = state.current;
          if (neededScopes.some((s) => st.granted.includes(s))) { allowed = true; return; }
          // Пользователь уже отказал: автоматически не переспрашиваем, повторный
          // запрос возможен только явным Kinto.permissions.request.
          if (neededScopes.every((s) => st.denied.includes(s))) return;
          const missing = neededScopes.filter((s) => st.declared.includes(s) && !st.granted.includes(s) && !st.denied.includes(s));
          if (!missing.length) return;
          // Скрытое приложение из пула: окно показать некому.
          if (!activeRef.current) return;
          // Дебаунс только для идентичных одновременных запросов (как у permissions.request).
          const sig = missing.join(',');
          if (lastAsk.current.sig === sig && Date.now() - lastAsk.current.at < 3000) return;
          lastAsk.current = { sig, at: Date.now() };
          const r = await askNow({ appName: st.name, origin: st.origin, scopes: missing, isUpdate: true });
          if (!r) return;
          const saved = await api.api.miniConsentSave(id, r.allow, r.deny);
          state.current = { ...state.current, granted: saved.granted, denied: saved.denied };
          allowed = neededScopes.some((s) => saved.granted.includes(s));
        });
        if (!allowed) return { ok: false, error: 'permission_denied', scope: neededScopes[0] };
      }
      // Деньги по kMesh не двигаем (как нативный кошелёк, сервер тоже режет туннель):
      // туннель не заменяет интернет-канал по доверию и не защищает от повтора. Чтение разрешено.
      if (MONEY_METHODS.has(method)) {
        const st = useStore.getState();
        const meshReady = st.transportGateway || Boolean(st.transportModule?.gateway);
        if (!st.transportOnline && meshReady) {
          useStore.getState().pushToast({ kind: 'error', message: 'Переводы и сделки требуют интернет-соединения' });
          return { ok: false, error: 'internet_required' };
        }
      }
      const data = await api.api.miniCall<Record<string, unknown>>(id, method, p);
      if (method === 'user.get') {
        const ref = data.avatarRef as { objectId: string; key: string; mime: string } | undefined;
        delete data.avatarRef;
        if (ref) data.avatar = await loadAvatar(ref).catch(() => null);
        state.current = { ...state.current, granted: (data.granted as string[]) ?? state.current.granted };
      }
      return { ok: true, data };
    } catch (e) {
      if (e instanceof ApiError) {
        const scope = (e.details as { scope?: string } | undefined)?.scope;
        toastRpcError(e.code, scope);
        return { ok: false, error: e.code, ...(scope ? { scope } : {}) };
      }
      toastRpcError('internal_error');
      return { ok: false, error: 'internal_error' };
    }
  }, [id, askNow, enqueueConsent, toastRpcError, confirmExternalLink]);

  const onFrameReady = React.useCallback(() => {
    readyRef.current = true;
    failedRef.current = false;
    autoRetry.current = 0;
    if (retryTimer.current) { clearTimeout(retryTimer.current); retryTimer.current = null; }
    if (!mountedRef.current) return;
    setRetrying(false);
    setFrameError(null);
    setProgress(100);
    setReady(true);
    setFailed(null);
    // SDK ответил (в т.ч. поздно после обычного сайта): кадр снова полноценный mini.
    setPlainSite(false);
    setPlainHintDismissed(false);
  }, []);

  /**
   * Kinto SDK не появился: страница загрузилась как обычный сайт. Сплэш убираем тем же
   * путём, что и для ready, но помечаем кадр обычным (chrome «открыть в новой вкладке»,
   * подсказка о неиспользуемых доступах). Если SDK загрузится позже и пришлёт ready,
   * onFrameReady вернёт обычный режим, а мост уже готов принять init.
   */
  const onFramePlain = React.useCallback(() => {
    onFrameReady();
    if (!mountedRef.current) return;
    setPlainSite(true);
  }, [onFrameReady]);

  /**
   * Ошибка кадра. Временные (обрыв соединения, таймаут, 5xx, неудачный выпуск тикета)
   * один раз повторяем сами с паузой: WebView перемонтируется, тикет остаётся
   * (first не сбрасываем) — это лечит ERR_CONNECTION_RESET и «медленный старт»,
   * не дёргая launch-эндпоинт без нужды. Постоянные (4xx, render_gone) сразу
   * показывают оверлей с причиной.
   */
  const onFrameError = React.useCallback((reason: string) => {
    failedRef.current = true;
    if (!mountedRef.current) return;
    // Скрытый кадр пула ошибку только запоминает (причину сохраняем для оверлея
    // при переактивации) — автоповтор и оверлей принадлежат активному кадру.
    if (!activeRef.current) {
      setFrameError(reason);
      return;
    }
    const transient = reason === 'load' || reason === 'timeout' || reason === 'launch_failed' || /^http_5\d\d$/.test(reason);
    if (transient && autoRetry.current < 1 && !retryTimer.current) {
      autoRetry.current += 1;
      setRetrying(true);
      setReady(false);
      retryTimer.current = setTimeout(() => {
        retryTimer.current = null;
        if (!mountedRef.current) return;
        failedRef.current = false;
        setRetrying(false);
        setFailed(null);
        setReady(false);
        setPlainSite(false);
        setPlainHintDismissed(false);
        setProgress(0);
        setMountKey((k) => k + 1);
      }, 1500);
      return;
    }
    setRetrying(false);
    setFrameError(reason);
    setFailed('frame');
  }, []);

  /** Прогресс загрузки: обновляем процент не чаще шага в 5%, чтобы не гонять рендер. */
  const onLoadProgress = React.useCallback((p: number) => {
    if (!activeRef.current) return;
    const pct = Math.max(0, Math.min(100, Math.round(p * 100)));
    setProgress((prev) => (pct < prev || pct - prev >= 5 ? pct : prev));
  }, []);

  const onNavState = React.useCallback((_canGoBack: boolean) => {
    // Фактическое состояние держит MiniFrame.native (controls.goBack); здесь только наблюдаем.
  }, []);

  /**
   * «Назад» от приложения (SDK back()/непоглощённый 'back').
   * Native: controls.goBack() решает по canGoBack WebView; web: goBack() поручает 'back'
   * приложению (SDK onBack), а непоглощённый 'back' приходит повторно с fromHost=true.
   */
  const onBackAttempt = React.useCallback((fromHost: boolean) => {
    if (!mountedRef.current || !activeRef.current) return;
    if (consentRef.current || gateRef.current) return;
    if (fromHost) { router.back(); return; }
    if (!controls.current?.goBack()) router.back();
  }, []);

  // Android hardware back: сначала история приложения, потом маршрут назад.
  React.useEffect(() => {
    if (!active || Platform.OS === 'web') return undefined;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (consentRef.current || gateRef.current) return false;
      return controls.current?.goBack() ?? false;
    });
    return () => sub.remove();
  }, [active]);

  const retry = React.useCallback(() => {
    autoRetry.current = 0;
    if (retryTimer.current) { clearTimeout(retryTimer.current); retryTimer.current = null; }
    setRetrying(false);
    setFrameError(null);
    setProgress(0);
    setPlainSite(false);
    setPlainHintDismissed(false);
    // Офлайн-запись: убрать её из пула и вернуться на онлайн-путь (consent -> launch по её переактивации).
    if (offlineRef.current) {
      reactivateOnlineMiniApp(id);
      return;
    }
    if (failed === 'launch' || !info) {
      failedRef.current = false;
      setFailed(null);
      setAttempt((a) => a + 1);
      return;
    }
    setMountKey((k) => k + 1);
    first.current = null;
    failedRef.current = false;
    readyRef.current = false;
    setFailed(null);
    setReady(false);
  }, [failed, info, id]);

  /**
   * Web: кадр мог не загрузиться из-за CSP сайта (frame-ancestors), и тогда iframe
   * навсегда покажет «refused to connect». Открываем тот же URL верхним окном:
   * обычный сайт без Kinto SDK работает как обычная вкладка.
   */
  const openInNewTab = React.useCallback(() => {
    if (Platform.OS !== 'web' || !info?.url || typeof window === 'undefined') return;
    window.open(info.url, '_blank', 'noopener,noreferrer');
  }, [info]);

  const displayName = appName || desc.name || 'Мини-приложение';
  const iconApp = { name: displayName, iconUrl: desc.iconUrl };
  /** Домен для дружелюбного экрана запрета встраивания (X-Frame-Options/CSP). */
  const siteHost = React.useMemo(() => {
    try { return new URL(info?.url ?? '').hostname; } catch { return ''; }
  }, [info?.url]);

  return (
    <View style={{ flex: 1 }}>
      {/* Полный экран без рамки: радиуса/полей нет, фон прозрачен. Кадр (iframe/
          WebView) живёт в паддированном по safe-area-инсетам боксе — контент
          приложения не уходит под Dynamic Island/статус-бар/home-indicator.
          Паддинг применяется одинаково к активному и неактивному (пул, opacity 0)
          кадрам: MiniEntry рендерится в одной структуре независимо от active,
          геометрия при переактивации не прыгает. Splash/error-оверлеи ниже —
          siblings снаружи паддированного бокса (full-bleed на всё окно, свой фон). */}
      <View style={{ flex: 1, overflow: 'hidden', backgroundColor: 'transparent' }}>
        <View
          style={{
            flex: 1,
            paddingTop: shell.insets.top || 0,
            paddingRight: shell.insets.right || 0,
            paddingBottom: shell.insets.bottom || 0,
            paddingLeft: shell.insets.left || 0,
          }}
        >
        {!failed && info ? (
          <MiniFrame
            key={mountKey}
            url={info.url}
            origin={info.origin}
            getInit={getInit}
            onCall={onCall}
            theme={theme.dark ? 'dark' : 'light'}
            onClose={close}
            onReady={onFrameReady}
            onPlainSite={onFramePlain}
            onLoadError={onFrameError}
            onLoadProgress={onLoadProgress}
            onBackAttempt={onBackAttempt}
            onNavState={onNavState}
            onExternalLink={handleExternalLink}
            onFileDownload={handleFileDownload}
            controlsRef={controls}
          />
        ) : null}
        </View>
        {failed ? (
          <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24, backgroundColor: theme.background }}>
            <AppIcon app={iconApp} size={64} />
            <Text style={{ color: theme.textPrimary, fontSize: 17, fontWeight: '800', textAlign: 'center' }}>{displayName}</Text>
            {failed === 'frame' && frameError === 'blocked' && siteHost ? (
              <Text style={{ color: theme.textPrimary, fontSize: 14, fontWeight: '600', textAlign: 'center' }}>{siteHost}</Text>
            ) : null}
            <Text style={{ color: theme.textSecondary, fontSize: 14, textAlign: 'center', maxWidth: 340 }}>
              {failed === 'launch'
                ? (desc.offline ? 'Не удалось загрузить приложение офлайн' : 'Не удалось запустить приложение. Проверьте соединение и повторите.')
                : frameErrorText(frameError)}
            </Text>
            {Platform.OS === 'web' && info ? (
              <Pressable onPress={openInNewTab} accessibilityRole="button" accessibilityLabel="Открыть сайт в новой вкладке браузера"
                style={({ pressed }) => ({ height: 44, paddingHorizontal: 22, borderRadius: 22, backgroundColor: pressed ? theme.surfacePressed : theme.accent, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6 })}>
                <Ionicons name="open-outline" size={17} color={theme.onAccent} />
                <Text style={{ color: theme.onAccent, fontWeight: '800' }}>Открыть в новой вкладке</Text>
              </Pressable>
            ) : null}
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 4 }}>
              <Pressable onPress={close} accessibilityRole="button" accessibilityLabel="Закрыть приложение"
                style={({ pressed }) => ({ height: 44, paddingHorizontal: 20, borderRadius: 22, backgroundColor: pressed ? theme.surfacePressed : theme.surface, borderWidth: 1, borderColor: theme.line, alignItems: 'center', justifyContent: 'center' })}>
                <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>Закрыть</Text>
              </Pressable>
              <Pressable onPress={retry} accessibilityRole="button" accessibilityLabel="Повторить загрузку"
                style={({ pressed }) => ({ height: 44, paddingHorizontal: 22, borderRadius: 22, backgroundColor: pressed ? theme.surfacePressed : theme.accent, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6 })}>
                <Ionicons name="refresh" size={17} color={theme.onAccent} />
                <Text style={{ color: theme.onAccent, fontWeight: '800' }}>Повторить</Text>
              </Pressable>
            </View>
          </View>
        ) : !ready ? (
          <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24, backgroundColor: theme.background }} pointerEvents="none">
            <AppIcon app={iconApp} size={72} />
            <Text style={{ color: theme.textPrimary, fontSize: 17, fontWeight: '800', textAlign: 'center' }}>{displayName}</Text>
            <LottieLoader size={72} />
            {retrying ? (
              <Text style={{ color: theme.textSecondary, fontSize: 13 }}>Переподключаемся…</Text>
            ) : progress > 0 && progress < 100 ? (
              <>
                <Text style={{ color: theme.textSecondary, fontSize: 13 }}>Загрузка… {progress}%</Text>
                <View style={{ width: '60%', maxWidth: 220, height: 4, borderRadius: 2, backgroundColor: theme.surfacePressed, overflow: 'hidden' }}>
                  <View style={{ width: `${progress}%` as `${number}%`, height: '100%', backgroundColor: theme.accent }} />
                </View>
              </>
            ) : null}
          </View>
        ) : null}
      </View>
      {/* Кнопки сворачивания и закрытия: верхний ПРАВЫЙ угол, отступ только safe-area
          (insets + 12 от края ОКНА; хост теперь ровно по окну, см. выше) — под Dynamic
          Island/статус-бар/вырез не попадают ни на телефоне, ни в PWA, ни на ПК.
          Стоят ВНЕ паддированного бокса кадра: insets+12 считается от края окна, а
          контент кадра начинается с insets, итого кнопки на 12px внутри контентной
          зоны без двойного смещения. Круглое стекло 46×46 (touch-target ≥44), 60%
          прозрачности в покое, при нажатии — полная. Рендерятся только у активного
          кадра: скрытые в пуле не тратят слоты размытия. */}
      {/* Обычный сайт с заявленными в магазине доступами: SDK не подключился, поэтому
          доступы не действуют. Маленькая закрываемая подсказка снизу, НЕ блокирует
          страницу (тап по самой плашке скрывает её; остальная область прозрачна). */}
      {plainSite && !failed && !plainHintDismissed && state.current.declared.length > 0 ? (
        <View pointerEvents="box-none" style={{ position: 'absolute', left: 0, right: 0, bottom: (shell.insets.bottom || 0) + 14, alignItems: 'center', zIndex: 4 }}>
          <Pressable
            onPress={() => setPlainHintDismissed(true)}
            accessibilityRole="button"
            accessibilityLabel="Скрыть подсказку"
            style={({ pressed }) => ({
              maxWidth: 440, marginHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 8,
              paddingVertical: 8, paddingHorizontal: 12, borderRadius: 16, opacity: pressed ? 0.75 : 0.95,
              backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.line,
            })}
          >
            <Ionicons name="information-circle-outline" size={16} color={theme.textSecondary} />
            <Text style={{ flexShrink: 1, color: theme.textSecondary, fontSize: 12 }}>
              Сайт не использует Kinto API: доступы приложения здесь не действуют
            </Text>
            <Ionicons name="close" size={14} color={theme.textDisabled} />
          </Pressable>
        </View>
      ) : null}
      {active ? (
        <View
          pointerEvents="box-none"
          style={{
            position: 'absolute', top: (shell.insets.top || 0) + 12, right: (shell.insets.right || 0) + 12,
            flexDirection: 'row', gap: 8, zIndex: 5,
          }}
        >
          {/* Веб: обычный сайт без моста можно вынести в настоящую вкладку (и это единственный
              выход, если сайт запретил встраивание, но браузер всё же прислал onLoad). */}
          {Platform.OS === 'web' && plainSite && info ? (
            <ChromeButton icon="open-outline" label="Открыть в новой вкладке" onPress={openInNewTab} />
          ) : null}
          <ChromeButton icon="chevron-down" label="Свернуть" onPress={minimize} />
          <ChromeButton icon="close" label="Закрыть" onPress={close} />
        </View>
      ) : null}
      <ConsentSheet request={consent} onDone={answer} />
      <MiniGateSheet request={gate} onDone={answerGate} />
    </View>
  );
}

/** Круглая стеклянная кнопка управления окном мини-приложения. */
function ChromeButton({ icon, label, onPress }: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={6}
      style={({ pressed }) => ({ width: 46, height: 46, borderRadius: 23, opacity: pressed ? 1 : 0.6 })}
    >
      {({ pressed }) => (
        <Glass
          radius={23}
          priority="high"
          fill={pressed ? GLASS_FILL_BUTTON : GLASS_FILL_DOCK}
          borderColor={theme.glassBorder}
          style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}
        >
          <Ionicons name={icon} size={22} color={theme.textPrimary} />
        </Glass>
      )}
    </Pressable>
  );
}
