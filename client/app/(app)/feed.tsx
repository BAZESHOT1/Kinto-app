/**
 * Экран «Лента»: общая лента постов каналов.
 *
 *  - данные: GET /v1/feed (opaque cursor) через useInfiniteQuery; форма ответа
 *    проверяется защитно в компонентах/feed/feedTypes.ts;
 *  - первая страница кладётся в syncKv и рендерится из снимка на холодном
 *    старте (офлайн показывает последнее состояние);
 *  - бесконечная прокрутка FlashList: onEndReached с щедрым запасом, спиннер
 *    в футере, финальная надпись «все посты просмотрены» без кнопки «ещё»;
 *    авто-добор ограничен: после страниц без прироста видимого он встаёт;
 *  - показ по приоритету: непросмотренные по предпочтениям → непросмотренные →
 *    просмотренные; нижние ярусы добирают показ, если верхний тесный, поэтому
 *    экран не остаётся с одним постом;
 *  - первые посты загружаются в фоне при запуске приложения, пока виден экран
 *    загрузки (prefetchFeedFirstPage, см. восстановление сессии в
 *    app/_layout.tsx): открытие ленты мгновенно из кэша, без скелетона и
 *    экрана загрузки;
 *  - возврат на ленту и возврат приложения из фона сеть НЕ дёргают и список
 *    не меняют: свежее приносят только стартовая загрузка и явное обновление
 *    пользователем (pull-to-refresh / кнопка в шапке);
 *  - локальный кэш просмотренного (feedSeen.ts): baseline берётся один раз на
 *    запуск приложения и в течение сессии не продвигается, поэтому возврат
 *    на ленту показывает тот же список на том же месте;
 *  - кэш страниц живёт весь запуск (gcTime: Infinity): уход на другую
 *    страницу не выбрасывает загруженное; позиция чтения (якорь в syncKv,
 *    feedCache.ts) восстанавливается точно — по смещению прокрутки;
 *  - pull-to-refresh (сильный свайп) и кнопка обновления в шапке; индикатор
 *    обновления — фирменная Lottie-анимация, а не системный спиннер;
 *  - скелетоны на первую загрузку, пустое состояние, баннер ошибки с retry;
 *  - строки memo: точечный патч кэша меняет объект только затронутого поста.
 *
 * Фильтры «меньше такого/скрыть канал» живут на клиенте (state/feedPrefs.ts):
 * страницы и opaque-курсор не меняются, из показа просто убираются посты
 * скрытых каналов. Серверных вкладок «Для вас/Подписки/Темы» по-прежнему нет.
 *
 * Комментарии: кнопка ведёт на /feed/comments?post=<postId>&chat=<chatId> —
 * страницу обсуждения внутри «Ленты» (свой layout: пост сверху, плоский список
 * комментариев, композер). Данные те же, что у страницы в чате (useChannelComments).
 */
import React from 'react';
import {
  Animated,
  AppState,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useIsFocused } from '@react-navigation/native';
import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { FlashList, MasonryFlashList, type MasonryListRenderItemInfo, type ViewToken } from '@shopify/flash-list';
import * as api from '../../src/data/api';
import { getCachedMe } from '../../src/data/cache';
import { humanError } from '../../src/data/queries';
import { getMeshLinkState } from '../../src/call/meshLinkState';
import { useTheme } from '../../src/theme/useTheme';
import { useIsWide } from '../../src/theme/useIsWide';
import { useShellMetrics } from '../../src/components/AppShell';
import { CONTENT_BOTTOM_PAD } from '../../src/theme/layout';
import { EmptyState } from '../../src/components/EmptyState';
import { TabSlide } from '../../src/components/transitions/TabSlide';
import { FeedHeader } from '../../src/components/feed/FeedHeader';
import { useAutoHideHeader } from '../../src/components/useAutoHideHeader';
import { FeedPostCard } from '../../src/components/feed/FeedPostCard';
import { FeedRail } from '../../src/components/feed/FeedRail';
import { FeedSearchResults } from '../../src/components/feed/FeedSearchResults';
import { FeedSkeleton } from '../../src/components/feed/FeedSkeleton';
import { FeedEndState } from '../../src/components/feed/FeedEndState';
import { LottieLoader } from '../../src/components/lottie/LottieLoader';
import { getCachedFeedSnapshot, getFeedAnchor, saveFeedAnchor, saveFeedSnapshot } from '../../src/components/feed/feedCache';
import { flushFeedSeen, getFeedSeenAtLaunch, markFeedPostSeen } from '../../src/components/feed/feedSeen';
import { useRecentSearches } from '../../src/components/feed/feedRecentSearches';
import {
  FEED_QUERY_KEY,
  FEED_STALE_MS,
  fetchFeedPage,
  feedNextPageParam,
  isFeedLaunchFetchPending,
  mergeFeedFirstPage,
  optimisticToggleReaction,
  patchFeedChannel,
  patchFeedReactions,
  patchFeedViews,
  readFeedPost,
  samePostContent,
} from '../../src/components/feed/feedQuery';
import {
  normalizeFeedPage,
  normalizeFeedSearch,
  type FeedChannel,
  type FeedPage,
  type FeedPost,
  type FeedSearchPost,
} from '../../src/components/feed/feedTypes';
import { useStore } from '../../src/state/useStore';
import {
  applyFeedPrefs,
  feedPrefsActiveCount,
  getFeedPrefs,
  hideFeedChannel,
  replaceFeedPrefs,
  resetFeedPrefs,
  restoreFeedChannel,
  showLessFeedChannel,
  useFeedPrefs,
} from '../../src/state/feedPrefs';

/**
 * ПК-раскладка «Ленты»: сетка постов + рельс справа.
 *
 * Жёсткого maxWidth у страницы нет: AppShell отдаёт всю ширину панели (меню
 * навигации и внешние отступы уже вычтены), поэтому пространство делим по
 * полезности, а не растягиваем одну колонку:
 *  - 2 колонки от 860px ширины списка, 3 колонки от 1260px (masonry);
 *  - от 1200px панели справа появляется рельс (каналы/тренды/поиски);
 *  - медиа внутри карточки ограничено по высоте (FeedMedia), текст карточки —
 *    по длине строки, поэтому широкие карточки не превращаются в простыню.
 * Телефон не меняется: одна колонка, рельса нет.
 */
const TWO_COLUMN_MIN_LIST = 860;
const THREE_COLUMN_MIN_LIST = 1260;
/** Ширина панели, начиная с которой рельс отбирает место у сетки. */
const RAIL_MIN_PANE = 1200;
/** Рельс: 300px, на очень широких экранах 340px (больше строк в трендах). */
const RAIL_WIDTH = 300;
const RAIL_WIDTH_XL = 340;
const RAIL_MIN_PANE_XL = 2000;
/** Зазор между списком и рельсом (плюс собственный padding списка). */
const RAIL_GAP = 16;
/** Зазор между колонками: половина уходит в паддинг соседних карточек. */
const COLUMN_GAP = 12;
/** Оценка высоты шапки до первого onLayout: список не прыгает при монтировании. */
const HEADER_ESTIMATE = 106;
const LIST_ESTIMATED_ROW = 280;
/** Пост с медиа выше текстового: медиа ограничено по высоте, но добавляет блок. */
const MEDIA_ESTIMATED_ROW = 400;
/** Запас onEndReached: следующая страница стартует заранее, без «дёрганья» у конца. */
const END_REACHED_THRESHOLD = 0.8;
/** Сколько страниц подряд добора при полностью просмотренном списке до отката фильтра. */
const MAX_SEEN_AUTOLOAD = 6;
/** Минимум постов в показе: одиночный пост на всю ленту выглядит поломкой. */
const MIN_VISIBLE_POSTS = 3;
/** Страниц подряд без прироста видимых постов, после которых авто-добор встаёт. */
const MAX_DRY_PAGES = 2;
/** «У верха» списка: до этой прокрутки ручное обновление перестраивает верх. */
const REFRESH_TOP_OFFSET = 120;
/** Доля карточки на экране, после которой пост считается просмотренным. */
const SEEN_VISIBLE_PERCENT = 50;
/** Пост должен задержаться на экране: быстрый пролёт не считается просмотром. */
const SEEN_MIN_VIEW_MS = 400;
/**
 * Зазор между шапкой и первым постом. На телефоне он вдвое меньше (плотный
 * верх страницы), на ПК остаётся прежним.
 */
const HEADER_LIST_GAP = 2;
/**
 * Сколько постов снизу держим загруженными относительно якоря чтения.
 *
 * Гарантия при восстановлении места: 3 поста сверху и 5 снизу. Сверху их
 * держит сам кэш страниц (страницы никогда не выбрасываются в пределах
 * запуска), снизу — фоновый добор следующей страницы, если до конца списка
 * меньше пяти постов. Такое окно нужно, чтобы возврат и подгрузка состояния
 * ленты шли без прыжков: прокрутка в обе стороны от места чтения уже готова.
 */
const ANCHOR_KEEP_BELOW = 5;
/** Пауза перед повтором восстановления, пока идёт стартовая догрузка ленты. */
const RESTORE_WAIT_MS = 300;
/**
 * Бюджет восстановления места чтения после возврата: экран может быть ещё не
 * разложен (web снимает DOM у скрытой вкладки, FlashList меряет строки позже),
 * поэтому одна команда прокрутки ничего не гарантирует — проверяем результат
 * и повторяем в этом окне.
 */
const RESTORE_BUDGET_MS = 2000;
/** Допуск: место считается восстановленным, если смещение отличается меньше. */
const RESTORE_TOLERANCE = 12;
/** Паузы между проверками (последняя повторяется). */
const RESTORE_BACKOFF_MS = [60, 120, 180, 250, 320, 400, 500, 600];

/** План восстановления места чтения: цель фиксируется на визит, попытки идут с backoff. */
interface RestorePlan {
  /** Целевой индекс в показанном списке (на момент первой попытки). */
  index: number;
  /** Точное смещение, если сверху ничего не добавилось (индекс якоря тот же). */
  offsetY?: number;
  startedAt: number;
  /** Номер шага backoff. */
  step: number;
  /** Номер события прокрутки до команды: на native по нему видно, дошло ли оно. */
  attemptSeq: number;
  /** Проверка уже запланирована: повторный вызов не плодит таймеры. */
  checkPending: boolean;
  /** Первая успешная проверка: нужна вторая, раскладка могла пересоздать список. */
  confirmed: boolean;
}

const keyPost = (post: FeedPost) => post.id;

/**
 * Идёт ли текущий путь до шлюза через LoRa-хоп (gi/lp из служебного INFO
 * модуля). Правило то же, что у voiceMesh.meshVoicePath: 0 без LoRa или 254
 * (модуль сам шлюз) — ESP-NOW; первый хоп LoRa (1) или LoRa где-то на пути —
 * LoRa. Нет свежих данных — считаем, что LoRa нет (обычный путь).
 *
 * Та же проверка стоит в modules/meshHttp.ts: тяжёлые GET-страницы ленты по
 * LoRa не отправляются, экран показывает сохранённую первую страницу.
 */
function meshPathUsesLora(): boolean {
  const state = getMeshLinkState();
  if (!state) return false;
  if ((state.gwIface === 0 && !state.loraPath) || state.gwIface === 254) return false;
  return state.gwIface === 1 || Boolean(state.loraPath);
}

function FeedScreen() {
  const theme = useTheme();
  const wide = useIsWide();
  // Отступ оболочки: список тянется до края экрана, первый пост остаётся на
  // месте за счёт paddingTop контента (listContentStyle ниже).
  const shell = useShellMetrics();
  // Фокус вкладки: возврат на ленту сеть не дёргает; уход завершает визит
  // (baseline просмотренного + якорь прокрутки, см. endVisitCycle ниже).
  const focused = useIsFocused();
  const qc = useQueryClient();
  // Локальные фильтры ленты: скрытые/приглушённые каналы и веса тем.
  const prefs = useFeedPrefs();
  const prefsCount = feedPrefsActiveCount(prefs);
  const [manageOpen, setManageOpen] = React.useState(false);
  /** Высота шапки-оверлея: список начинается под ней, но прокручивается и сквозь неё. */
  const [headerHeight, setHeaderHeight] = React.useState(HEADER_ESTIMATE);
  /** Реальная ширина панели (без меню навигации): от неё зависят колонки и рельс. */
  const [paneWidth, setPaneWidth] = React.useState(0);
  // Недавние поиски: рельс показывает их, поле в шапке пополняет.
  const {
    items: recentSearches,
    remember: rememberSearch,
    remove: removeSearch,
    clear: clearSearches,
  } = useRecentSearches();
  // Рельс отнимает ширину у сетки, поэтому решение принимается по ширине панели,
  // а число колонок — по оставшейся ширине списка.
  const showRail = wide && paneWidth >= RAIL_MIN_PANE;
  const railWidth = paneWidth >= RAIL_MIN_PANE_XL ? RAIL_WIDTH_XL : RAIL_WIDTH;
  const listWidth = Math.max(0, paneWidth - (showRail ? railWidth + RAIL_GAP : 0));
  const columns = !wide
    ? 1
    : listWidth >= THREE_COLUMN_MIN_LIST
      ? 3
      : listWidth >= TWO_COLUMN_MIN_LIST
        ? 2
        : 1;
  const myUsername = useStore((s) => s.session?.username ?? '');
  const transportOnline = useStore((s) => s.transportOnline);
  const transportModule = useStore((s) => s.transportModule);
  const me = React.useMemo(() => getCachedMe(), []);
  // Состояние mesh-канала (getMeshLinkState свежий в пределах минуты):
  // интернета нет, но модуль на связи - загрузка идёт по kMesh, медленно.
  const meshLink = !transportOnline && transportModule ? getMeshLinkState() : null;
  const meshPath = meshLink !== null && meshLink.gateway;
  /** Путь через LoRa: страница по нему идёт только при короткой очереди (см. modules/meshHttp.ts). */
  const loraPath = !transportOnline && meshPathUsesLora();
  /** Совсем без связи: ни интернета, ни kMesh-туннеля. */
  const offline = !transportOnline && !meshPath;

  // Поиск по постам/каналам: запрос уходит через 300 мс после ввода.
  const [search, setSearch] = React.useState('');
  const [debouncedSearch, setDebouncedSearch] = React.useState('');
  const [searchFocused, setSearchFocused] = React.useState(false);
  React.useEffect(() => {
    const q = search.trim();
    if (q.length < 2) {
      setDebouncedSearch('');
      return undefined;
    }
    const timer = setTimeout(() => setDebouncedSearch(q), 300);
    return () => clearTimeout(timer);
  }, [search]);
  const searchActive = debouncedSearch.length >= 2;
  const feedSearch = useQuery({
    queryKey: ['feed-search', debouncedSearch],
    queryFn: async () => normalizeFeedSearch(await api.api.feedSearch(debouncedSearch)),
    enabled: searchActive,
    staleTime: 20_000,
  });
  const clearSearch = React.useCallback(() => setSearch(''), []);

  // Умное автоскрытие шапки: вниз ≥300px — спрятать, вверх ≥400px / 5с покоя /
  // верх списка — показать. Пока идёт поиск, шапка закреплена (поле ввода в ней).
  const autoHideHeader = useAutoHideHeader({ headerHeight, enabled: !searchActive && !searchFocused });

  // Снимок первой страницы вместе со временем сохранения читается один раз на
  // монтирование: синхронно из syncKv (web — Map поверх localStorage, native —
  // MMKV), без ожидания сети.
  const cached = React.useMemo(() => getCachedFeedSnapshot(), []);
  // Состояние кэша запроса на первое открытие: стартовая загрузка при запуске
  // приложения могла уже положить первую страницу в FEED_QUERY_KEY до
  // монтирования экрана. Такие данные — живые (ответ сети этой сессии), а не
  // офлайн-снимок: по их времени решается, включать ли фильтр просмотренного.
  const mountQueryState = React.useMemo(() => {
    const state = qc.getQueryState(FEED_QUERY_KEY);
    return {
      hasData: state?.status === 'success',
      updatedAt: state?.dataUpdatedAt ?? 0,
    };
  }, [qc]);

  const feed = useInfiniteQuery({
    queryKey: FEED_QUERY_KEY,
    // Первая страница маленькая (FEED_FIRST_PAGE_LIMIT, как у стартовой
    // загрузки), дальше opaque-курсор с серверным размером страницы.
    queryFn: ({ pageParam }) => fetchFeedPage(pageParam),
    initialPageParam: '',
    getNextPageParam: feedNextPageParam,
    // Снимок (до трёх страниц) стартует запрос уже с данными: первый кадр
    // рисует посты сразу, без скелетона и без ожидания сети, а пагинация
    // продолжается с сохранённых курсоров. Если стартовая загрузка уже успела
    // поднять страницы в кэш, побеждает она (initialData применяется только к
    // пустому запросу).
    initialData: cached ? { pages: cached.pages, pageParams: cached.pageParams } : undefined,
    initialDataUpdatedAt: cached?.at ?? 0,
    // Смена ключа (будущие параметры выборки) не должна гасить показанный список.
    placeholderData: keepPreviousData,
    // Щедрое окно свежести: открытие ленты и возврат на неё сеть не дёргают.
    // Обновляют только стартовая загрузка при запуске и явное действие
    // пользователя (см. onRefresh с mergeFeedFirstPage).
    staleTime: FEED_STALE_MS,
    // Кэш живёт весь запуск приложения: уход на другую страницу и возврат не
    // выбрасывают загруженные страницы, место чтения и список остаются.
    gcTime: Infinity,
    refetchOnWindowFocus: false,
    // Возврат сети/фокуса (в том числе из фона) не перезагружает ленту.
    refetchOnReconnect: false,
    // При наличии любых данных монтирование сеть не дёргает: полный refetch
    // тянет ВСЕ страницы подряд. Без данных запрос и так стартует сам.
    refetchOnMount: false,
  });

  // Все страницы одним списком без дублей (одна и та же публикация может
  // приехать на стыке страниц при живом курсоре).
  const posts = React.useMemo(() => {
    const seen = new Set<string>();
    const out: FeedPost[] = [];
    for (const page of feed.data?.pages ?? []) {
      for (const post of page.posts) {
        if (seen.has(post.id)) continue;
        seen.add(post.id);
        out.push(post);
      }
    }
    return out;
  }, [feed.data]);

  // Локальный кэш просмотренного: baseline — снимок на запуск приложения.
  // В течение сессии он не продвигается: отметки текущего визита сохраняются
  // на диск, но фильтр по ним не пересчитывается, иначе карточки исчезали бы
  // из-под пальца, а возврат на ленту терял бы место чтения.
  const [seenBaseline] = React.useState<Set<string>>(() => getFeedSeenAtLaunch());
  /**
   * Фильтр включается после первого реального ответа сети: офлайн-снимок сам
   * по себе фильтр не включает. Живые данные при старте даёт стартовая
   * загрузка (dataUpdatedAt не старше снимка) — тогда фильтр включён сразу.
   */
  const [seenFilterOn, setSeenFilterOn] = React.useState(
    () => mountQueryState.updatedAt > 0 && mountQueryState.updatedAt >= (cached?.at ?? 0),
  );
  /** Защитный откат: слишком длинная цепочка полностью скрытых страниц. */
  const [seenFilterMuted, setSeenFilterMuted] = React.useState(false);
  const seenAutoLoadsRef = React.useRef(0);

  /**
   * Режим повтора: новых постов нет — показываем уже просмотренные.
   * Латч живёт весь визит и НЕ сбрасывается при уходе с экрана: вернувшись,
   * пользователь видит тот же список в том же месте. Когда придут новые, они
   * окажутся в списке на своих местах, а не подменят его целиком.
   */
  const seenReplayRef = React.useRef(false);

  /**
   * Загруженное делится на непросмотренное и просмотренное по baseline
   * запуска. Фильтр выключен (нет живых данных или откат) - всё считается
   * непросмотренным, как и раньше.
   */
  const seenSplit = React.useMemo(() => {
    if (!seenFilterOn || seenFilterMuted || !seenBaseline.size) {
      return { unseen: posts, seen: [] as FeedPost[] };
    }
    const unseen: FeedPost[] = [];
    const seen: FeedPost[] = [];
    for (const post of posts) (seenBaseline.has(post.id) ? seen : unseen).push(post);
    return { unseen, seen };
  }, [posts, seenFilterOn, seenFilterMuted, seenBaseline]);
  const unseenPosts = seenSplit.unseen;
  const seenPosts = seenSplit.seen;
  const unseenCount = unseenPosts.length;

  // Латч повтора: непросмотренного не осталось - фиксируем показ всего списка
  // на визит, чтобы подгрузившаяся позже страница не подменила его целиком
  // тесным ярусом «только новое». Ручное обновление латч снимает.
  React.useEffect(() => {
    if (seenReplayRef.current) return;
    if (unseenPosts.length || !posts.length) return;
    // Стартовая догрузка ещё может принести новые посты сверху.
    if (isFeedLaunchFetchPending()) return;
    seenReplayRef.current = true;
  }, [unseenPosts.length, posts.length]);

  /**
   * Приоритет показа (запрос пользователя):
   *  1) непросмотренные с учётом предпочтений;
   *  2) непросмотренные без предпочтений, если по предпочтениям закончились;
   *  3) просмотренные с предпочтениями, затем просмотренные без них.
   *
   * Нижние ярусы не прячут посты насовсем: если верхний ярус пуст или в нём
   * меньше MIN_VISIBLE_POSTS, добираем из следующего (дедуп, порядок яруса -
   * первым). Поэтому настройки ленты не могут оставить экран с одним постом.
   * После латча повтора показываем весь список - он не подменяется целиком,
   * когда подгрузятся новые посты.
   */
  const visiblePosts = React.useMemo(() => {
    const tiers: FeedPost[][] = seenReplayRef.current
      ? // Повтор: весь загруженный список (новые посты встают на свои места),
        // с предпочтениями - первым ярусом.
        [applyFeedPrefs(posts, prefs), posts]
      : [
          applyFeedPrefs(unseenPosts, prefs),
          unseenPosts,
          applyFeedPrefs(seenPosts, prefs),
          seenPosts,
        ];
    const primary = tiers[0] ?? [];
    if (primary.length >= MIN_VISIBLE_POSTS) return primary;
    const out = [...primary];
    const ids = new Set(out.map((post) => post.id));
    for (const tier of tiers.slice(1)) {
      for (const post of tier) {
        if (ids.has(post.id)) continue;
        ids.add(post.id);
        out.push(post);
        if (out.length >= MIN_VISIBLE_POSTS) return out;
      }
    }
    return out;
  }, [posts, unseenPosts, seenPosts, prefs]);

  /**
   * Сколько постов реально убирают настройки ленты из загруженного (баннер
   * «Скрыто постов: N»). Считаем по базовому пулу визита: скрытые не исчезают
   * насовсем - нижние ярусы показывают их, когда предпочтённых не хватает.
   */
  const filteredCount = React.useMemo(() => {
    const base = unseenPosts.length ? unseenPosts : seenPosts;
    if (!base.length) return 0;
    return Math.max(0, base.length - applyFeedPrefs(base, prefs).length);
  }, [unseenPosts, seenPosts, prefs]);

  // Ссылки на списки и актуальный показанный ряд: якорь прокрутки сохраняется
  // из колбэков сворачивания фокуса/фона, где рендерного снимка уже нет.
  const listRef = React.useRef<FlashList<FeedPost> | null>(null);
  const masonryListRef = React.useRef<any>(null);
  const visiblePostsRef = React.useRef<FeedPost[]>(visiblePosts);
  visiblePostsRef.current = visiblePosts;
  /** Первый по-настоящему видимый пост (из viewability): якорь чтения. */
  const firstVisibleRef = React.useRef<{ id: string; index: number } | null>(null);

  /**
   * «В тренде» для правого рельса: верхние посты текущей ленты по вовлечённости.
   * Вес грубый, но честный: реакция важнее просмотра, комментарий идёт вдвойне.
   * Новый запрос не нужен — данные уже в кэше ленты.
   */
  const trending = React.useMemo(() => {
    const score = (post: FeedPost) =>
      (post.reactionsTotal ?? post.reactions.reduce((sum, reaction) => sum + reaction.count, 0)) * 3 +
      (post.views ?? 0) +
      (post.commentsCount ?? 0) * 2;
    return posts
      .map((post) => ({ post, score: score(post) }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 4)
      .map((entry) => entry.post);
  }, [posts]);

  // Офлайн-снимок: все загруженные страницы (до капа в feedCache) и только
  // данные, обновлённые после монтирования. Снимок из syncKv не
  // пересохраняется сам собой (иначе его время «освежалось» бы на каждом
  // открытии), а ответы сети и слияние первой страницы обновляют его.
  React.useEffect(() => {
    if (!feed.data || !feed.isFetchedAfterMount) return;
    saveFeedSnapshot(feed.data);
  }, [feed.data, feed.isFetchedAfterMount]);

  // Стабильные колбэки для memo-строк и FlashList: всегда зовут свежую версию
  // запроса через ref, но сами не меняются между рендерами.
  const feedRef = React.useRef(feed);
  feedRef.current = feed;

  const [refreshing, setRefreshing] = React.useState(false);
  const refreshingRef = React.useRef(false);
  /** Ручное обновление не удалось: баннер с retry поверх сохранённого списка. */
  const [refreshFailed, setRefreshFailed] = React.useState(false);
  /**
   * Раскрытые посты: Set по id поста, а не состояние внутри карточки.
   * FlashList переиспользует ячейки, а обновление ленты заменяет объекты
   * постов - раскрытие должно пережить и рециклинг, и свежие данные. Карточки
   * получают только boolean `expanded`, колбэк стабилен, поэтому memo-строки
   * остальных постов не перерисовываются (двойного рендера списка нет).
   */
  const [expandedPosts, setExpandedPosts] = React.useState<Set<string>>(() => new Set());
  const togglePostExpanded = React.useCallback((postId: string) => {
    setExpandedPosts((prev) => {
      const next = new Set(prev);
      if (next.has(postId)) next.delete(postId);
      else next.add(postId);
      return next;
    });
  }, []);
  /**
   * Последнее честное смещение прокрутки. Объявлено здесь, а не в visit-секции:
   * нужно и ручному обновлению (у верха список перестраивается, в глубине —
   * нет). Пишется в handleScrollList ниже.
   */
  const scrollYRef = React.useRef(0);
  /** Отмена незавершённого восстановления места: ручное обновление ведёт пользователь. */
  const cancelRestoreRef = React.useRef<() => void>(() => {});
  /**
   * Авто-добор: число страниц подряд без прироста видимого и пауза после них.
   * Объявлены здесь, потому что сбрасываются и обновлением, и прокруткой.
   */
  const dryPagesRef = React.useRef(0);
  const autoLoadPausedRef = React.useRef(false);
  /**
   * Явное обновление пользователем (pull-to-refresh / кнопка в шапке) —
   * единственный сетевой путь после открытия. Размер страницы — серверный,
   * чтобы догнать и большой всплеск новых постов за один жест.
   *
   * У верха списка свежий ответ ПЕРЕСТРАИВАЕТ верх очереди: порядок и объекты
   * постов берутся из ответа, хвост прежней первой страницы остаётся после них,
   * остальные страницы и курсоры не трогаются. Иначе при повторе тех же id
   * (обычный случай у сервера) пользователь не видел бы никакой реакции.
   * В глубине списка список не перестраиваем (mergeFeedFirstPage): иначе
   * чтение сдвинулось бы с места.
   *
   * Если в ответе вообще нет новых для кэша постов - честный тост «Пока нет
   * новых постов» вместо тишины; свежий порядок при этом всё равно применяется.
   */
  const onRefresh = React.useCallback(async () => {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    // Новая попытка: баннер прошлой ошибки не висит поверх неё до ответа.
    setRefreshFailed(false);
    // Ручное обновление отменяет незавершённое восстановление места: список
    // дальше ведёт пользователь, а не старый якорь.
    cancelRestoreRef.current();
    try {
      const fresh = normalizeFeedPage(await api.api.feed());
      const old = qc.getQueryData<InfiniteData<FeedPage, string>>(FEED_QUERY_KEY);
      const known = new Set<string>();
      for (const page of old?.pages ?? []) for (const post of page.posts) known.add(post.id);
      const hasNew = fresh.posts.some((post) => !known.has(post.id));
      // «У верха» - одна точка решения: перестроить верх (и снять латч повтора)
      // или просто влить новое, не трогая место чтения.
      const atTop = scrollYRef.current <= REFRESH_TOP_OFFSET;
      if (atTop) {
        // Верх: свежий ответ вперёд, хвост старой первой страницы - следом.
        qc.setQueryData<InfiniteData<FeedPage, string>>(FEED_QUERY_KEY, (prev) => {
          if (!prev || !prev.pages.length) return { pages: [fresh], pageParams: [''] };
          const restIds = new Set<string>();
          for (const page of prev.pages.slice(1)) for (const post of page.posts) restIds.add(post.id);
          // Свежий ответ без постов, которые уже лежат ниже: без дублей.
          const freshTop = fresh.posts.filter((post) => !restIds.has(post.id));
          const freshIds = new Set(freshTop.map((post) => post.id));
          const [first, ...rest] = prev.pages;
          const leftovers = first.posts.filter((post) => !freshIds.has(post.id));
          // Неизменившиеся посты остаются прежними объектами: memo-строки не
          // перерисовываются на обновление, где ничего не поменялось.
          const oldById = new Map(first.posts.map((post) => [post.id, post] as const));
          const keptTop = freshTop.map((post) => {
            const old = oldById.get(post.id);
            return old && samePostContent(old, post) ? old : post;
          });
          const merged: FeedPage = { ...first, posts: [...keptTop, ...leftovers] };
          // Хвост старой страницы остался - цепочка к следующей держится на её курсоре.
          if (!leftovers.length) merged.nextCursor = fresh.nextCursor;
          return { ...prev, pages: [merged, ...rest] };
        });
        const next = qc.getQueryData<InfiniteData<FeedPage, string>>(FEED_QUERY_KEY);
        if (next) saveFeedSnapshot(next);
        // Новый верх снимает латч повтора: новые посты должны быть видны.
        seenReplayRef.current = false;
      } else {
        // Глубина: только новые посты в начало, страницы и место чтения целы.
        // Латч повтора не снимаем - иначе список подменился бы под пальцем.
        mergeFeedFirstPage(qc, fresh);
      }
      // Успешный ответ сети включает фильтр просмотренного (офлайн-снимок не трогаем).
      setSeenFilterOn(true);
      // Ответ даёт авто-добору новый шанс в любом случае.
      dryPagesRef.current = 0;
      autoLoadPausedRef.current = false;
      setRefreshFailed(false);
      if (!hasNew) useStore.getState().pushToast({ kind: 'info', message: 'Пока нет новых постов' });
    } catch {
      // Старый список остаётся на экране; сверху — баннер с повтором.
      setRefreshFailed(true);
    } finally {
      refreshingRef.current = false;
      setRefreshing(false);
    }
  }, [qc]);

  // Защита от повторной догрузки: onEndReached и авто-добор могут сработать
  // в одном кадре, до того как isFetchingNextPage успеет обновиться.
  const loadingMoreRef = React.useRef(false);
  /**
   * opts.auto - добор без действия пользователя (onEndReached, цепочка
   * просмотренного). Он встаёт на паузу после MAX_DRY_PAGES страниц подряд без
   * прироста видимого: пул ленты бесконечный, и короткий список иначе крутил бы
   * запросы вечно. Пауза снимается обновлением, прокруткой или сменой настроек.
   */
  const loadMore = React.useCallback((opts?: { auto?: boolean }) => {
    if (opts?.auto && autoLoadPausedRef.current) return;
    // Без интернета и без mesh-модуля запрос всё равно не уйдёт: не крутим
    // попытки вхолостую (офлайн-снимок уже на экране).
    const net = useStore.getState();
    if (!net.transportOnline && !net.transportModule) return;
    const f = feedRef.current;
    if (loadingMoreRef.current || !f.hasNextPage || f.isFetchingNextPage) return;
    loadingMoreRef.current = true;
    void f.fetchNextPage().finally(() => {
      loadingMoreRef.current = false;
    });
  }, []);
  /** onEndReached - всегда авто-добор (без аргументов идёт событие, не opts). */
  const onEndReached = React.useCallback(() => loadMore({ auto: true }), [loadMore]);

  // Прирост видимого на каждую новую страницу: страницы без прироста «сухие»,
  // и после MAX_DRY_PAGES подряд авто-добор останавливается.
  const loadedPagesCount = feed.data?.pages.length ?? 0;
  const lastVisibleForPagingRef = React.useRef(0);
  React.useEffect(() => {
    if (!loadedPagesCount) return;
    const visible = visiblePostsRef.current.length;
    if (visible > lastVisibleForPagingRef.current) dryPagesRef.current = 0;
    else dryPagesRef.current += 1;
    lastVisibleForPagingRef.current = visible;
    if (dryPagesRef.current >= MAX_DRY_PAGES) autoLoadPausedRef.current = true;
  }, [loadedPagesCount]);

  // Смена настроек ленты меняет видимость постов - авто-добору новый шанс.
  React.useEffect(() => {
    dryPagesRef.current = 0;
    autoLoadPausedRef.current = false;
    lastVisibleForPagingRef.current = visiblePosts.length;
  }, [prefs]);

  // Hub может отдать страницу без видимых постов (все отброшены как пустые),
  // но с курсором: не показываем «пусто», пока есть куда листать.
  React.useEffect(() => {
    if (posts.length || feed.isLoading || feed.isFetchingNextPage || !feed.hasNextPage) return;
    loadMore();
  }, [posts.length, feed.isLoading, feed.isFetchingNextPage, feed.hasNextPage, loadMore]);

  // Первый реальный ответ сети включает фильтр просмотренного: fetch после
  // монтирования либо данные новее офлайн-снимка (фоновая загрузка при старте
  // могла прийти уже после монтирования экрана).
  React.useEffect(() => {
    if (feed.isFetchedAfterMount || (feed.dataUpdatedAt > 0 && feed.dataUpdatedAt > (cached?.at ?? 0))) {
      setSeenFilterOn(true);
    }
  }, [feed.isFetchedAfterMount, feed.dataUpdatedAt, cached]);

  // Всё показанное уже просмотрено: тихо добираем следующую страницу.
  // Цепочка ограничена: после MAX_SEEN_AUTOLOAD фильтр отключается, иначе
  // глубокая история могла бы крутить запросы бесконечно.
  React.useEffect(() => {
    if (!seenFilterOn || seenFilterMuted) return;
    if (unseenCount) {
      seenAutoLoadsRef.current = 0;
      return;
    }
    if (feed.isLoading || feed.isFetchingNextPage || !feed.hasNextPage) return;
    if (seenAutoLoadsRef.current >= MAX_SEEN_AUTOLOAD) {
      setSeenFilterMuted(true);
      return;
    }
    seenAutoLoadsRef.current += 1;
    loadMore({ auto: true });
  }, [seenFilterOn, seenFilterMuted, unseenCount, feed.isLoading, feed.isFetchingNextPage, feed.hasNextPage, loadMore]);

  /* ------------- визит: якорь чтения, фон, возврат ------------------------
   * Политика: уход с ленты (blur), уход приложения в фон и выгрузка экрана
   * только досбрасывают отметки на диск и сохраняют якорь чтения. Baseline
   * просмотренного, латч повтора, счётчик автодобора и откат фильтра НЕ
   * трогаются: в пределах одного запуска приложения список и место чтения
   * остаются прежними. Возврат фокуса/фона сеть не дёргает и ничего не
   * перезагружает; якорь восстанавливается точно по сохранённому смещению.
   */

  // scrollYRef объявлен выше (нужен и ручному обновлению); здесь только
  // состояние восстановления места.
  /** Номер события прокрутки: на native по нему видно, дошла ли команда восстановления. */
  const scrollSeqRef = React.useRef(0);
  /** Фокус в ref: таймеры восстановления читают его без замыкания на рендер. */
  const focusedRef = React.useRef(focused);
  focusedRef.current = focused;
  const pendingRestoreRef = React.useRef(true);
  const restoreWaitRef = React.useRef(0);
  /** Текущий план восстановления (см. RestorePlan): цель фиксируется на визит. */
  const restorePlanRef = React.useRef<RestorePlan | null>(null);
  const [appActiveTick, setAppActiveTick] = React.useState(0);

  /** Якорь из актуальных ссылок: первый видимый пост, следующие id и смещение. */
  const saveScrollAnchorNow = React.useCallback(() => {
    const vis = visiblePostsRef.current;
    const fv = firstVisibleRef.current;
    let anchorIdx = fv?.id ? vis.findIndex((p) => p.id === fv.id) : -1;
    if (anchorIdx < 0) anchorIdx = 0;
    const anchorPost = vis[anchorIdx];
    if (!anchorPost) return;
    const offsetY = Math.max(0, scrollYRef.current);
    // Скрытая вкладка (web снимает DOM) может прислать сброс прокрутки в 0 без
    // участия пользователя: сохранённое ненулевое место тем же якорем не
    // затираем. На активном экране 0 честный (пользователь сам ушёл наверх).
    if (offsetY === 0 && !focusedRef.current) {
      const prev = getFeedAnchor();
      if (prev && prev.id === anchorPost.id && (prev.offsetY ?? 0) > 0) {
        saveFeedAnchor({ ...prev, at: Date.now() });
        return;
      }
    }
    saveFeedAnchor({
      id: anchorPost.id,
      index: anchorIdx,
      afterIds: vis.slice(anchorIdx + 1, anchorIdx + 1 + 50).map((p) => p.id),
      // Точное место: по смещению возврат встаёт туда же, а не на верх поста.
      offsetY,
      at: Date.now(),
    });
  }, []);

  /** Досброс конца визита без смены состояния: отметки + якорь (и на выгрузку). */
  const persistVisitEnd = React.useCallback(() => {
    flushFeedSeen();
    saveScrollAnchorNow();
  }, [saveScrollAnchorNow]);

  /** Завершить восстановление: план снят, проверки больше не повторяются. */
  const finishRestore = React.useCallback(() => {
    pendingRestoreRef.current = false;
    restorePlanRef.current = null;
    restoreWaitRef.current = 0;
  }, []);
  // Ручное обновление отменяет незавершённое восстановление (см. onRefresh выше).
  cancelRestoreRef.current = finishRestore;

  /**
   * Конец визита: persist + готовность восстановить якорь на возврате.
   * Никакого продвижения baseline и сброса латчей — список не меняется.
   */
  const endVisitCycle = React.useCallback(() => {
    persistVisitEnd();
    restorePlanRef.current = null;
    restoreWaitRef.current = 0;
    pendingRestoreRef.current = true;
  }, [persistVisitEnd]);

  /**
   * Окно вокруг якоря (3 сверху + 5 снизу): сверху посты держит сам кэш
   * страниц (они не выбрасываются за запуск), снизу добираем страницу, если
   * до конца загруженного меньше пяти постов.
   */
  const ensureAnchorWindow = React.useCallback((target: number) => {
    const f = feedRef.current;
    const total = visiblePostsRef.current.length;
    if (total - target - 1 >= ANCHOR_KEEP_BELOW) return;
    if (!f.hasNextPage || f.isFetchingNextPage) return;
    loadMore();
  }, [loadMore]);

  const restoreFnRef = React.useRef<(() => void) | null>(null);
  const restoreScrollAnchor = React.useCallback(() => restoreFnRef.current?.(), []);

  /**
   * Фактическое смещение списка.
   *
   * На web узел прокрутки читается напрямую (scrollTop) - это правда DOM даже
   * когда вкладка скрыта. На native синхронного смещения нет: отдаём последнее
   * из onScroll и помечаем недоверенным - проверка примет его только если
   * после команды пришло новое событие прокрутки (scrollSeqRef).
   */
  const readListOffset = React.useCallback((): { value: number; trusted: boolean } | null => {
    const list = masonryListRef.current ?? listRef.current;
    if (!list) return null;
    try {
      const node = list.getScrollableNode?.() as { scrollTop?: unknown } | number | null | undefined;
      if (node && typeof node === 'object' && typeof node.scrollTop === 'number') {
        return { value: node.scrollTop, trusted: true };
      }
    } catch {
      /* узел ещё не готов */
    }
    return { value: scrollYRef.current, trusted: false };
  }, []);

  /**
   * Проверка результата с backoff. Одна команда прокрутки ничего не гарантирует:
   * FlashList молча ничего не делает, если строка не измерена или узел скрыт
   * (scrollToOffset/scrollToIndex - no-op без исключения), а контент в момент
   * возврата может быть короче цели. Поэтому сверяем фактическое смещение и
   * повторяем в пределах бюджета, пока экран в фокусе.
   */
  const scheduleRestoreCheck = React.useCallback(
    (plan: RestorePlan) => {
      if (plan.checkPending) return;
      plan.checkPending = true;
      const step = plan.step;
      plan.step += 1;
      const delay = RESTORE_BACKOFF_MS[Math.min(step, RESTORE_BACKOFF_MS.length - 1)];
      setTimeout(() => {
        plan.checkPending = false;
        // План сменился/снят или экран больше не активен: молча выходим.
        if (restorePlanRef.current !== plan || !pendingRestoreRef.current || !focusedRef.current) return;
        if (Date.now() - plan.startedAt > RESTORE_BUDGET_MS) {
          finishRestore();
          return;
        }
        const got = readListOffset();
        const eventAfter = scrollSeqRef.current > plan.attemptSeq;
        // На подтверждающей проверке доверяем значению и без нового события:
        // первая проверка уже доказала, что команда дошла.
        const trusted = got !== null && (got.trusted || eventAfter || plan.confirmed);
        const value = got?.value ?? 0;
        const ok =
          trusted &&
          (plan.offsetY !== undefined
            ? Math.abs(value - plan.offsetY) <= RESTORE_TOLERANCE
            : plan.index === 0
              ? value <= RESTORE_TOLERANCE
              : value > 0);
        if (ok) {
          // Две подряд успешные проверки: смена числа колонок пересоздаёт
          // список по key и сбрасывает прокрутку уже после первой проверки.
          if (plan.confirmed) {
            finishRestore();
            return;
          }
          plan.confirmed = true;
          scheduleRestoreCheck(plan);
          return;
        }
        plan.confirmed = false;
        // Не встало (список ещё не разложен, контент короче цели и т. п.) - повторяем.
        restoreFnRef.current?.();
      }, delay);
    },
    [finishRestore, readListOffset],
  );

  restoreFnRef.current = () => {
    if (!pendingRestoreRef.current) return;
    // Скрытая вкладка/фон: команда бессмысленна, проверка невозможна.
    // Возврат фокуса снова вызовет восстановление из эффекта.
    if (!focusedRef.current) return;
    if (AppState.currentState && AppState.currentState !== 'active') return;
    // Стартовая загрузка может вставить новые посты сверху: восстанавливать
    // место до неё - значит прыгнуть. Ждём ограниченное время, потом решаем.
    if (isFeedLaunchFetchPending() && restoreWaitRef.current < 10) {
      restoreWaitRef.current += 1;
      setTimeout(() => restoreFnRef.current?.(), RESTORE_WAIT_MS);
      return;
    }
    if (!isFeedLaunchFetchPending()) restoreWaitRef.current = 0;
    const anchor = getFeedAnchor();
    if (!anchor) {
      finishRestore();
      return;
    }
    const vis = visiblePostsRef.current;
    if (!vis.length) return; // подождём автодобора/данных: эффект прогонит ещё раз
    let target = vis.findIndex((p) => p.id === anchor.id);
    if (target < 0) {
      // Якорный отфильтрован (настройки ленты): первый сохранившийся после него.
      for (const afterId of anchor.afterIds) {
        const i = vis.findIndex((p) => p.id === afterId);
        if (i >= 0) {
          target = i;
          break;
        }
      }
    }
    if (target < 0) target = 0; // и якорь, и запас пропали: начало списка
    ensureAnchorWindow(target);
    // План фиксируется на визит: автодобор и перестройка списка ниже цель не меняют.
    let plan = restorePlanRef.current;
    if (!plan) {
      plan = {
        index: target,
        // Точное смещение - только если сверху ничего не добавилось: индекс
        // якоря совпал с сохранённым. От scrollYRef не зависим: скрытая вкладка
        // могла сбросить его в 0, а сам якорь остался верным.
        offsetY: anchor.offsetY !== undefined && target === anchor.index ? anchor.offsetY : undefined,
        startedAt: Date.now(),
        step: 0,
        attemptSeq: -1,
        checkPending: false,
        confirmed: false,
      };
      restorePlanRef.current = plan;
    }
    const list = masonryListRef.current ?? listRef.current;
    if (list) {
      plan.attemptSeq = scrollSeqRef.current;
      if (plan.offsetY !== undefined && list.scrollToOffset) {
        try {
          list.scrollToOffset({ offset: plan.offsetY, animated: false });
        } catch {
          /* список ещё не разложен: проверка ниже повторит */
        }
      } else if (list.scrollToIndex) {
        try {
          list.scrollToIndex({ index: plan.index, animated: false, viewPosition: 0 });
        } catch {
          /* список ещё не разложен: проверка ниже повторит */
        }
      }
    }
    scheduleRestoreCheck(plan);
  };

  /**
   * FlashList не измерил строки: повтор делает сам план восстановления
   * (scheduleRestoreCheck), здесь только подталкиваем его чуть раньше.
   */
  const onScrollToIndexFailed = React.useRef(() => {
    setTimeout(() => restoreFnRef.current?.(), 80);
  }).current;

  // Уход с ленты завершает визит (отметки + якорь); возврат фокуса ничего не
  // грузит и список не меняет: якорь восстанавливает эффект ниже.
  React.useEffect(() => {
    if (focused) return;
    endVisitCycle();
  }, [focused, endVisitCycle]);

  // Восстановление якоря: на возврате фокуса, на приходе страниц (в том числе
  // стартовой догрузки) и на возврате приложения из фона.
  React.useEffect(() => {
    if (!focused || !pendingRestoreRef.current) return;
    if (AppState.currentState && AppState.currentState !== 'active') return;
    if (!visiblePosts.length) return;
    restoreScrollAnchor();
  }, [focused, visiblePosts, appActiveTick, feed.dataUpdatedAt, restoreScrollAnchor]);

  // Фон завершает визит так же, как blur; возврат из фона сеть не дёргает —
  // только триггерит восстановление якоря на то же место.
  React.useEffect(() => {
    let prev = AppState.currentState;
    const sub = AppState.addEventListener('change', (next) => {
      const wasActive = prev === 'active';
      prev = next;
      if (next !== 'active') {
        endVisitCycle();
        // Уходя в фон, фиксируем снимок для офлайн-чтения: следующее открытие
        // покажет весь загруженный запас, а не только то, что успело сохраниться.
        saveFeedSnapshot(feedRef.current.data);
        return;
      }
      if (wasActive) return;
      setAppActiveTick((tick) => tick + 1);
    });
    return () => sub.remove();
  }, [endVisitCycle]);

  /**
   * Прокрутка: автоскрытие шапки и запоминание последней честной позиции.
   * События со скрытой вкладки (web снял DOM и прислал сброс в 0) позицию не
   * затирают: иначе якорь сохранился бы с нулём.
   */
  const handleListScroll = React.useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const y = event.nativeEvent.contentOffset.y;
      if (focusedRef.current && (!AppState.currentState || AppState.currentState === 'active')) {
        // Пользователь листает вверх - авто-добору новый шанс (на web колесо
        // не даёт onScrollBeginDrag, а именно прокрутка - сигнал «ещё давай»).
        if (y < scrollYRef.current - 8) {
          dryPagesRef.current = 0;
          autoLoadPausedRef.current = false;
        }
        scrollYRef.current = y;
        scrollSeqRef.current += 1;
      }
      autoHideHeader.onScroll(y);
    },
    [autoHideHeader.onScroll],
  );

  /** Пользователь сам взял прокрутку: восстановление прекращается, авто-добор оживает. */
  const handleScrollBeginDrag = React.useCallback(() => {
    if (pendingRestoreRef.current) finishRestore();
    dryPagesRef.current = 0;
    autoLoadPausedRef.current = false;
    lastVisibleForPagingRef.current = visiblePostsRef.current.length;
  }, [finishRestore]);

  /* ---------------------------- отметки просмотренного ------------------- */

  // Стабильные конфиг и колбэк: FlashList нельзя менять их на лету.
  const viewabilityConfig = React.useRef({
    itemVisiblePercentThreshold: SEEN_VISIBLE_PERCENT,
    minimumViewTime: SEEN_MIN_VIEW_MS,
  }).current;
  const onViewableItemsChanged = React.useRef(({ viewableItems }: { viewableItems: ViewToken[] }) => {
    const ids: string[] = [];
    let first: { id: string; index: number } | null = null;
    for (const token of viewableItems) {
      if (!token.isViewable) continue;
      const item = token.item as FeedPost | undefined;
      if (!item?.id) continue;
      ids.push(item.id);
      const idx = token.index ?? 0;
      if (!first || idx < first.index) first = { id: item.id, index: idx };
    }
    if (first) firstVisibleRef.current = first;
    if (ids.length) markFeedPostSeen(ids);
  }).current;

  // Выгрузка экрана: не терять последнюю пачку отметок и якорь чтения (на web
  // syncKv ещё и сбрасывает всё на pagehide). Baseline при этом не трогаем —
  // компонента уже нет, свежий снимок подхватит следующее монтирование.
  // Запланированные проверки восстановления снимаем: экрана больше нет.
  React.useEffect(
    () => () => {
      persistVisitEnd();
      restorePlanRef.current = null;
      pendingRestoreRef.current = false;
    },
    [persistVisitEnd],
  );

  /** Подписка на канал: сеть → точечный патч кэша (одна карточка, не список). */
  const subscribe = React.useCallback(
    async (channelId: string) => {
      try {
        const res = await api.api.subscribe(channelId);
        const requested =
          typeof res === 'object' && res !== null && 'status' in res && (res as { status?: string }).status === 'requested';
        patchFeedChannel(qc, channelId, { subscribed: true });
        useStore.getState().pushToast({
          kind: requested ? 'info' : 'success',
          message: requested ? 'Заявка на подписку отправлена' : 'Вы подписались на канал',
        });
        void qc.invalidateQueries({ queryKey: ['chats'] });
        void qc.invalidateQueries({ queryKey: ['channels'] });
      } catch (e) {
        useStore.getState().pushToast({ kind: 'error', message: humanError(e) });
      }
    },
    [qc],
  );

  const openChannel = React.useCallback((chatId: string) => {
    if (chatId) router.push(`/chat/${chatId}` as never);
  }, []);

  const openProfile = React.useCallback(() => {
    if (myUsername) router.push(`/user/${encodeURIComponent(myUsername)}` as never);
    else router.push('/settings' as never);
  }, [myUsername]);

  const openComments = React.useCallback(
    (post: FeedPost) => {
      if (!post.chatId) return;
      // Открытый пост считаем просмотренным и для локального фильтра: при
      // следующем открытии приложения он не вернётся в подборку.
      markFeedPostSeen([post.id]);
      // Просмотр отмечается при открытии обсуждения (idempotent на Hub), а не
      // при показе карточки в ленте: иначе счётчик накручивался бы скроллом.
      if (post.channel.subscribed === true) {
        void api.api
          .markMessageView(post.chatId, post.id)
          .then((res) => patchFeedViews(qc, post.id, res.views))
          .catch(() => undefined);
      }
      // Своя страница обсуждения в «Ленте» (feed/comments.tsx): пост = messageId,
      // chat = канал, в котором лежат и пост, и post_comments.
      router.push(`/feed/comments?post=${encodeURIComponent(post.id)}&chat=${encodeURIComponent(post.chatId)}` as never);
    },
    [qc],
  );

  const openSearchPost = React.useCallback(
    (hit: FeedSearchPost) => {
      if (!hit.chatId) return;
      // Открытие результата — сигнал, что запрос был полезным: в недавние.
      rememberSearch(debouncedSearch);
      router.push(`/feed/comments?post=${encodeURIComponent(hit.id)}&chat=${encodeURIComponent(hit.chatId)}` as never);
    },
    [debouncedSearch, rememberSearch],
  );

  /** Переход из результатов поиска по каналу тоже запоминает запрос. */
  const openSearchChannel = React.useCallback(
    (chatId: string) => {
      rememberSearch(debouncedSearch);
      openChannel(chatId);
    },
    [debouncedSearch, openChannel, rememberSearch],
  );

  /**
   * Реакция на пост: оптимистичный патч одной карточки, затем сверка с Hub.
   * PUT /reactions — toggle: повторный вызов снимает мою отметку.
   */
  const toggleReaction = React.useCallback(
    (post: FeedPost, emoji: string) => {
      // Свежая карточка из кэша: два быстрых тапа не должны решать toggle
      // по устаревшему props (иначе второй тап повторит первый).
      const current = readFeedPost(qc, post.id) ?? post;
      const mine = current.reactions.some((r) => r.emoji === emoji && r.mine);
      const optimistic = optimisticToggleReaction(current.reactions, emoji, mine);
      patchFeedReactions(qc, post.id, optimistic.reactions, optimistic.total);
      void api.api
        .setReaction(post.chatId, post.id, emoji)
        .then((reactions) => {
          const total = reactions.reduce((sum, r) => sum + r.count, 0);
          patchFeedReactions(qc, post.id, reactions, total);
        })
        .catch((e) => {
          // Откат только этой карточки: полная инвалидация перечитала бы все
          // страницы и перестроила список под пользователем (место чтения
          // прыгнуло бы). Возвращаем реакции к состоянию до оптимистичного патча.
          patchFeedReactions(
            qc,
            post.id,
            current.reactions,
            current.reactionsTotal ?? current.reactions.reduce((sum, r) => sum + r.count, 0),
          );
          useStore.getState().pushToast({ kind: 'error', message: humanError(e) });
        });
    },
    [qc],
  );

  /**
   * Действие с каналом + snackbar с отменой: снимок настроек до изменения
   * возвращается по «Отменить» из тоста. Если после этого было ещё действие,
   * старый undo не применяется (иначе он откатил бы и новое).
   */
  const undoSeq = React.useRef(0);
  const withUndo = React.useCallback((message: string, mutate: () => void) => {
    const before = getFeedPrefs();
    mutate();
    const seq = ++undoSeq.current;
    useStore.getState().pushToast({
      kind: 'info',
      message,
      actionLabel: 'Отменить',
      action: () => {
        if (seq !== undoSeq.current) return;
        replaceFeedPrefs(before);
      },
      durationMs: 4000,
    });
  }, []);

  const showLess = React.useCallback(
    (channel: FeedChannel) => {
      withUndo(`Меньше постов «${channel.name}»`, () => showLessFeedChannel(channel));
    },
    [withUndo],
  );

  const hideChannel = React.useCallback(
    (channel: FeedChannel) => {
      withUndo('Канал скрыт', () => hideFeedChannel(channel));
    },
    [withUndo],
  );

  const renderCard = React.useCallback(
    (item: FeedPost, columnIndex = 0) => (
      // В многоколоночной сетке зазор делаем паддингом ячейки: FlashList не умеет
      // gap между колонками, а карточка должна занимать свою колонку целиком.
      // Крайние колонки не получают внешнего паддинга, средние делят зазор с двух сторон.
      <View
        style={
          columns > 1
            ? {
                // Без flex: высоту ячейки задаёт сама карточка, а не оценка списка.
                paddingLeft: columnIndex === 0 ? 0 : COLUMN_GAP / 2,
                paddingRight: columnIndex === columns - 1 ? 0 : COLUMN_GAP / 2,
              }
            : undefined
        }
      >
        <FeedPostCard
          post={item}
          expanded={expandedPosts.has(item.id)}
          onToggleExpand={togglePostExpanded}
          onOpenChannel={openChannel}
          onOpenComments={openComments}
          onSubscribe={subscribe}
          onShowLess={showLess}
          onHideChannel={hideChannel}
          onToggleReaction={toggleReaction}
        />
      </View>
    ),
    [columns, expandedPosts, hideChannel, openChannel, openComments, showLess, subscribe, togglePostExpanded, toggleReaction],
  );

  const renderPost = React.useCallback(
    ({ item }: { item: FeedPost }) => renderCard(item),
    [renderCard],
  );

  const renderMasonryPost = React.useCallback(
    ({ item, columnIndex }: MasonryListRenderItemInfo<FeedPost>) => renderCard(item, columnIndex),
    [renderCard],
  );

  // Пул рециклинга по типу контента: медиа-карточки и текстовые не мешают
  // друг другу переиспользовать ячейки.
  const getItemType = React.useCallback((post: FeedPost) => (post.media ? 'media' : 'text'), []);

  /** Идёт добор следующей страницы: анимация загрузки честнее «пусто» и «всё просмотрено». */
  const waitingForMore =
    feed.isFetchingNextPage ||
    (feed.hasNextPage && (!posts.length || (seenFilterOn && !seenFilterMuted && !unseenPosts.length)));

  const empty = React.useMemo(() => {
    // Офлайн без данных: скелетон не крутим (запрос всё равно не уйдёт) -
    // сразу честное состояние ниже.
    if (feed.isLoading && !offline) return <FeedSkeleton />;
    if (feed.isError || refreshFailed || offline) {
      const title = loraPath
        ? 'Лента по kMesh недоступна на LoRa'
        : offline
          ? 'Нет сети'
          : 'Не удалось загрузить ленту';
      const subtitle = loraPath
        ? 'LoRa-канал сейчас занят. Показанные посты сохранены на устройстве; они обновятся при интернете или свободном kMesh.'
        : offline
          ? 'Сохранённые посты показаны выше; новые появятся после связи.'
          : 'Проверьте соединение и попробуйте ещё раз';
      return (
        <View style={{ minHeight: 320 }}>
          <EmptyState
            title={title}
            subtitle={subtitle}
            actionLabel="Повторить"
            onAction={() => void onRefresh()}
            icon="cloud-offline-outline"
          />
        </View>
      );
    }
    // Анимация подбора показывается только когда показывать нечего: при
    // кэшированных постах список никогда не подменяется полноэкранным лоадером
    // (фильтр просмотренного мог убрать все видимые, но добор идёт в фоне).
    if (!posts.length && waitingForMore) {
      // Фирменная Lottie-анимация вместо спиннера: подпись остаётся мелкой
      // строкой под ней, чтобы состояние было понятно и без анимации.
      return (
        <View style={styles.emptyLoader}>
          <LottieLoader size={84} play={focused} />
          <Text style={{ color: theme.textSecondary, fontSize: 13 }}>
            {meshPath ? 'Медленная загрузка через kMesh…' : 'Подбираем посты…'}
          </Text>
        </View>
      );
    }
    if (unseenPosts.length && !visiblePosts.length) {
      return (
        <View style={{ minHeight: 320 }}>
          <EmptyState
            title="Все посты скрыты"
            subtitle="Вы скрыли каналы или нажали «меньше такого». Вернуть их можно в настройках ленты."
            actionLabel="Настроить"
            onAction={() => setManageOpen(true)}
            icon="eye-off-outline"
          />
        </View>
      );
    }
    return (
      <View style={{ minHeight: 320 }}>
        <EmptyState title="В ленте пока пусто" subtitle="Посты каналов появятся здесь" icon="newspaper-outline" />
      </View>
    );
  }, [
    feed.isLoading,
    feed.isError,
    refreshFailed,
    offline,
    waitingForMore,
    onRefresh,
    posts.length,
    unseenPosts.length,
    visiblePosts.length,
    loraPath,
    meshPath,
    theme.textSecondary,
    focused,
  ]);

  // Кнопки «Показать ещё» нет: следующая страница приходит сама по onEndReached
  // (щедрый порог), футер показывает только загрузку или финал.
  //
  // Высота футера постоянна, пока есть следующая страница: анимация появляется
  // внутри уже занятого места, и низ списка не прыгает в момент старта добора.
  const footer = feed.hasNextPage || feed.isFetchingNextPage ? (
    <View style={styles.footerLoader}>
      {feed.isFetchingNextPage ? <LottieLoader size={44} play={focused} /> : null}
      {feed.isFetchingNextPage && meshPath ? (
        <Text style={{ color: theme.textSecondary, fontSize: 12 }}>Медленная загрузка через kMesh</Text>
      ) : null}
    </View>
  ) : (
    <FeedEndState compact />
  );

  /** Зазор шапка → первый пост: на телефоне вдвое меньше (плотный верх страницы). */
  const headerGap = wide ? HEADER_LIST_GAP : HEADER_LIST_GAP / 2;
  /** Общие отступы списка: контент стартует под шапкой, viewport — на весь экран. */
  const listContentStyle = {
    paddingBottom: CONTENT_BOTTOM_PAD,
    // shell.paddingTop: viewport списка поднят до края экрана (listBleedStyle
    // ниже), поэтому первый пост начинается там же, где и раньше, — под шапкой.
    paddingTop: headerHeight + headerGap + shell.paddingTop,
    // ПК: воздух по краям панели (на телефоне отступы даёт AppShell).
    paddingHorizontal: wide ? 16 : 0,
  };
  // Viewport списка на весь экран по вертикали: строки уходят под статус-бар
  // и прозрачную шапку, а не обрываются на верхней рамке контентной колонки.
  //
  // marginTop живёт на обёртке, а не на самом списке (как listPane в «Чатах»):
  // FlashList 1.7.3 не пробрасывает style в ScrollView вообще, поэтому
  // marginTop на списке молча игнорировался — на телефоне над лентой
  // оставалась чёрная полоса высотой в отступ safe-area (на ПК отступ мал и
  // полоса была незаметна). Обёртка с flex: 1 тянет viewport до края экрана.
  const listBleedStyle = { flex: 1, marginTop: -shell.paddingTop, backgroundColor: 'transparent' };

  /**
   * Pull-to-refresh без системного спиннера: сам жест остаётся сильным свайпом
   * сверху вниз, но индикатор RefreshControl прозрачный, а крутится фирменная
   * Lottie поверх списка под шапкой (индикатор в JSX ниже). progressViewOffset
   * выставляет невидимый индикатор ниже прозрачной шапки.
   */
  const refreshControl = (
    <RefreshControl
      refreshing={refreshing}
      onRefresh={() => void onRefresh()}
      progressViewOffset={headerHeight + shell.paddingTop}
      tintColor="transparent"
      titleColor="transparent"
      colors={['transparent']}
      progressBackgroundColor="transparent"
    />
  );

  // Баннеры живут в списке (ListHeaderComponent), а не над ним: так список
  // занимает всю высоту и уезжает под прозрачную шапку вместе с ними.
  const listBanners = (
    <>
      {/* Связи нет / ошибка обновления при уже показанных постах: лента
          остаётся из снимка, сверху честное состояние и повтор. */}
      {!searchActive && (feed.isError || refreshFailed || offline) && posts.length ? (
        <Pressable
          onPress={offline ? undefined : () => void onRefresh()}
          disabled={offline}
          accessibilityRole="button"
          accessibilityLabel={`${offline ? 'Нет сети' : loraPath ? 'Лента по kMesh недоступна на LoRa' : 'Не удалось обновить ленту'}. Повторить`}
          style={({ pressed }) => [
            styles.errorBanner,
            { backgroundColor: pressed ? theme.surfacePressed : theme.surface, borderColor: theme.line },
          ]}
        >
          <Ionicons name="cloud-offline-outline" size={17} color={theme.warning} />
          <Text numberOfLines={1} style={{ flex: 1, color: theme.textSecondary, fontSize: 13 }}>
            {offline
              ? 'Нет сети: показаны сохранённые посты'
              : loraPath
                ? 'Лента по kMesh недоступна на LoRa'
                : 'Не удалось обновить ленту'}
          </Text>
          <Text style={{ color: offline ? theme.textSecondary : theme.accent, fontWeight: '800', fontSize: 13 }}>
            {offline ? 'Ждём связь' : 'Повторить'}
          </Text>
        </Pressable>
      ) : null}

      {/* Медленная загрузка по kMesh: тихая подсказка вместо ошибки. */}
      {!searchActive && meshPath && (feed.isFetching || feed.isFetchingNextPage) && posts.length ? (
        <View style={[styles.meshHint, { borderColor: theme.line }]}>
          <LottieLoader size={18} play={focused} />
          <Text numberOfLines={1} style={{ flex: 1, color: theme.textSecondary, fontSize: 12.5 }}>
            Медленная загрузка через kMesh
          </Text>
        </View>
      ) : null}

      {/* Локальный фильтр: часть постов убрана, но страницы/курсор живы. */}
      {filteredCount > 0 && visiblePosts.length ? (
        <Pressable
          onPress={() => setManageOpen(true)}
          accessibilityRole="button"
          accessibilityLabel={`Скрыто постов: ${filteredCount}. Настроить`}
          style={({ pressed }) => [
            styles.filterBanner,
            { backgroundColor: pressed ? theme.surfacePressed : theme.surface, borderColor: theme.line },
          ]}
        >
          <Ionicons name="eye-off-outline" size={16} color={theme.textSecondary} />
          <Text numberOfLines={1} style={{ flex: 1, color: theme.textSecondary, fontSize: 12.5 }}>
            Скрыто постов: {filteredCount}
          </Text>
          <Text style={{ color: theme.accent, fontWeight: '800', fontSize: 12.5 }}>Настроить</Text>
        </Pressable>
      ) : null}
    </>
  );

  return (
    <View
      style={styles.screen}
      onLayout={(e) => {
        // Только ширина: высота меняется от клавиатуры и не влияет на колонки/рельс.
        const w = e.nativeEvent.layout.width;
        setPaneWidth((prev) => (Math.abs(prev - w) > 0.5 ? w : prev));
      }}
    >
      <View style={styles.column}>
        {/* ------------------------------------------- шапка в стиле «Чатов» --
            Прозрачный оверлей без подложки и скрима: список занимает всю
            высоту, а его контент начинается с отступа на высоту шапки, поэтому
            строки уезжают ПОД шапку при скролле, как в «Чатах». */}
        <Animated.View
          style={[
            styles.headerOverlay,
            // Оверлей продолжается в safe-area (прозрачный фон ничего не
            // перекрывает), а контент шапки остаётся на прежнем месте:
            // отрицательный top компенсирован paddingTop.
            { top: -shell.paddingTop, paddingTop: shell.paddingTop },
            autoHideHeader.animatedStyle,
          ]}
          pointerEvents={autoHideHeader.hidden ? 'none' : 'auto'}
        >
          {/* Меряем именно шапку без safe-area: headerHeight — видимая высота,
              от неё считаются отступ списка и позиция индикатора обновления. */}
          <View
            onLayout={(e) => {
              const h = e.nativeEvent.layout.height;
              setHeaderHeight((prev) => (Math.abs(prev - h) > 0.5 ? h : prev));
            }}
          >
            <FeedHeader
              search={search}
              onSearchChange={setSearch}
              onSearchClear={clearSearch}
              onSearchSubmit={rememberSearch}
              onSearchFocus={() => setSearchFocused(true)}
              onSearchBlur={() => setSearchFocused(false)}
              refreshing={refreshing}
              onRefresh={() => void onRefresh()}
              prefsCount={prefsCount}
              onOpenPrefs={() => setManageOpen(true)}
              username={myUsername}
              avatar={me?.avatar ?? null}
              onOpenProfile={openProfile}
              wide={wide}
            />
          </View>
        </Animated.View>

        {searchActive ? (
          <View style={{ flex: 1, paddingTop: headerHeight, paddingHorizontal: wide ? 16 : 0 }}>
            <FeedSearchResults
              query={debouncedSearch}
              data={feedSearch.data}
              loading={feedSearch.isLoading}
              error={feedSearch.isError ? humanError(feedSearch.error) : null}
              onOpenPost={openSearchPost}
              onOpenChannel={openSearchChannel}
            />
          </View>
        ) : columns > 1 ? (
          // ПК: masonry в 2–3 колонки, чтобы карточки разной высоты не оставляли
          // дыр под короткими постами, а ширина панели распределялась целиком.
          <View style={listBleedStyle}>
            <MasonryFlashList
              ref={masonryListRef}
              key={`feed-masonry-${columns}`}
              data={visiblePosts}
              renderItem={renderMasonryPost}
              numColumns={columns}
              keyExtractor={keyPost}
              getItemType={getItemType}
              // Раскрытие текста меняет только карточку, но FlashList должен
              // узнать об изменении внешнего состояния: без extraData ячейки
              // остались бы со старым boolean.
              extraData={expandedPosts}
              estimatedItemSize={LIST_ESTIMATED_ROW}
              // Раскладываем следующий пост в самую короткую колонку по оценке
              // высоты: при простом круге одна колонка уезжает по высоте далеко
              // вперёд из-за медиа-карточек, и низ страницы выглядит пустым.
              // optimizeItemArrangement требует overrideItemLayout (FlashList
              // бросает InvariantViolation и весь экран падал в error boundary):
              // оценка высоты по типу поста, по одной колонке на элемент.
              optimizeItemArrangement
              overrideItemLayout={(layout, post: FeedPost) => {
                layout.span = 1;
                layout.size = post.media ? MEDIA_ESTIMATED_ROW : LIST_ESTIMATED_ROW;
              }}
              onEndReached={onEndReached}
              onEndReachedThreshold={END_REACHED_THRESHOLD}
              // Прокрутка: только автоскрытие шапки (загрузок при открытии нет).
              onScroll={handleListScroll}
              scrollEventThrottle={32}
              // Пользователь взял прокрутку - восстановление места не навязываем.
              onScrollBeginDrag={handleScrollBeginDrag}
              onScrollToIndexFailed={onScrollToIndexFailed}
              viewabilityConfig={viewabilityConfig}
              onViewableItemsChanged={onViewableItemsChanged}
              onRefresh={onRefresh}
              refreshing={refreshing}
              // Явный прозрачный индикатор: жест остаётся, спиннер рисует Lottie.
              refreshControl={refreshControl}
              progressViewOffset={headerHeight + shell.paddingTop}
              // Список сам добирает место до края экрана: safe-area не должна
              // добавлять собственный верхний инсет (чёрная полоса над лентой).
              contentInsetAdjustmentBehavior="never"
              automaticallyAdjustContentInsets={false}
              ListHeaderComponent={listBanners}
              ListEmptyComponent={empty}
              ListFooterComponent={visiblePosts.length ? footer : null}
              contentContainerStyle={listContentStyle}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
            />
          </View>
        ) : (
          <View style={listBleedStyle}>
            <FlashList
              ref={listRef}
              key="feed-list"
              data={visiblePosts}
              renderItem={renderPost}
              keyExtractor={keyPost}
              getItemType={getItemType}
              // См. masonry выше: раскрытие поста - внешнее состояние строк.
              extraData={expandedPosts}
              estimatedItemSize={LIST_ESTIMATED_ROW}
              onEndReached={onEndReached}
              onEndReachedThreshold={END_REACHED_THRESHOLD}
              // Прокрутка: только автоскрытие шапки (загрузок при открытии нет).
              onScroll={handleListScroll}
              scrollEventThrottle={32}
              // Пользователь взял прокрутку - восстановление места не навязываем.
              onScrollBeginDrag={handleScrollBeginDrag}
              onScrollToIndexFailed={onScrollToIndexFailed}
              viewabilityConfig={viewabilityConfig}
              onViewableItemsChanged={onViewableItemsChanged}
              onRefresh={onRefresh}
              refreshing={refreshing}
              // Явный прозрачный индикатор: жест остаётся, спиннер рисует Lottie.
              refreshControl={refreshControl}
              progressViewOffset={headerHeight + shell.paddingTop}
              // Список сам добирает место до края экрана: safe-area не должна
              // добавлять собственный верхний инсет (чёрная полоса над лентой).
              contentInsetAdjustmentBehavior="never"
              automaticallyAdjustContentInsets={false}
              ListHeaderComponent={listBanners}
              ListEmptyComponent={empty}
              ListFooterComponent={visiblePosts.length ? footer : null}
              contentContainerStyle={listContentStyle}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
            />
          </View>
        )}
        {/* Индикатор ручного обновления: системный спиннер прозрачный, здесь
            играет фирменная Lottie под шапкой (на web это единственный
            индикатор, на native дублирует невидимый RefreshControl). */}
        {refreshing ? (
          <View pointerEvents="none" style={[styles.refreshOverlay, { top: headerHeight + 8 }]}>
            <LottieLoader size={44} play={focused} accessibilityLabel="Обновление ленты" />
          </View>
        ) : null}
        <FeedPrefsSheet visible={manageOpen} onClose={() => setManageOpen(false)} />
      </View>

      {/* ПК-рельс: правая колонка появляется только когда панель достаточно
          широка, чтобы не сузить сетку постов ниже читаемой. */}
      {showRail ? (
        <View style={{ marginLeft: RAIL_GAP }}>
          <FeedRail
            width={railWidth}
            trending={trending}
            recentSearches={recentSearches}
            onOpenChannel={openChannel}
            onSubscribe={subscribe}
            onOpenPost={openComments}
            onPickSearch={setSearch}
            onRemoveSearch={removeSearch}
            onClearSearches={clearSearches}
          />
        </View>
      ) : null}
    </View>
  );
}

/** Нижняя шторка «Скрытые каналы»: вернуть канал или сбросить все настройки ленты. */
function FeedPrefsSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const theme = useTheme();
  const prefs = useFeedPrefs();
  const rows = React.useMemo(
    () => [
      ...prefs.hidden.map((c) => ({ ...c, kind: 'hidden' as const, weight: 0 })),
      ...prefs.less.map((c) => ({ ...c, kind: 'less' as const })),
    ],
    [prefs],
  );
  const hasTopics = Object.keys(prefs.topics).length > 0;
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.sheetBackdrop}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Закрыть настройки ленты"
        />
        <View style={[styles.sheetCard, { backgroundColor: theme.surfaceElevated, borderColor: theme.line }]}>
          <View style={styles.sheetHead}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ color: theme.textPrimary, fontSize: 17, fontWeight: '800' }}>Скрытые каналы</Text>
              <Text style={{ color: theme.textSecondary, fontSize: 12, marginTop: 1 }}>
                {rows.length ? 'Посты этих каналов не попадают в ленту' : 'Пока ничего не скрыто'}
              </Text>
            </View>
            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel="Закрыть"
              hitSlop={8}
              style={({ pressed }) => [styles.sheetClose, { opacity: pressed ? 0.55 : 1 }]}
            >
              <Ionicons name="close" size={20} color={theme.textSecondary} />
            </Pressable>
          </View>
          {rows.length ? (
            <ScrollView style={{ maxHeight: 380 }} bounces={false}>
              {rows.map((row) => (
                <View key={`${row.kind}:${row.id}`} style={[styles.sheetRow, { borderTopColor: theme.line }]}>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={{ color: theme.textPrimary, fontSize: 14.5, fontWeight: '700' }}>
                      {row.name}
                    </Text>
                    <Text style={{ color: theme.textSecondary, fontSize: 11.5, marginTop: 1 }}>
                      {row.kind === 'hidden' ? 'Скрыт' : `«Меньше такого» · вес ${row.weight}`}
                    </Text>
                  </View>
                  <Pressable
                    onPress={() => restoreFeedChannel(row.id)}
                    accessibilityRole="button"
                    accessibilityLabel={`Вернуть канал ${row.name}`}
                    hitSlop={6}
                    style={({ pressed }) => [styles.sheetAction, { opacity: pressed ? 0.6 : 1 }]}
                  >
                    <Text style={{ color: theme.accent, fontWeight: '800', fontSize: 12.5 }}>Вернуть</Text>
                  </Pressable>
                </View>
              ))}
            </ScrollView>
          ) : null}
          {hasTopics || rows.length ? (
            <Pressable
              onPress={() => resetFeedPrefs()}
              accessibilityRole="button"
              accessibilityLabel="Сбросить все настройки ленты"
              style={({ pressed }) => [styles.sheetReset, { opacity: pressed ? 0.6 : 1 }]}
            >
              <Ionicons name="refresh-outline" size={16} color={theme.textSecondary} />
              <Text style={{ color: theme.textSecondary, fontSize: 13, fontWeight: '700' }}>Сбросить всё</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

export default function FeedRoute() {
  return (
    <TabSlide>
      <FeedScreen />
    </TabSlide>
  );
}

const styles = StyleSheet.create({
  // ПК: список и рельс делят ширину панели в одной строке. Телефон: одна колонка.
  screen: { flex: 1, flexDirection: 'row' },
  // Вся оставшаяся ширина панели: меню навигации и внешние отступы уже отнял
  // AppShell. Внутренний воздух дают отступы списка, а не maxWidth колонки.
  // minWidth 0 обязателен: колонка должна ужиматься, когда справа встаёт рельс.
  column: { flex: 1, minWidth: 0 },
  // Прозрачная шапка: без фоновой полосы и скрима, список виден под ней.
  headerOverlay: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 20, backgroundColor: 'transparent' },
  // Индикатор ручного обновления под шапкой: Lottie вместо системного спиннера.
  refreshOverlay: { position: 'absolute', left: 0, right: 0, alignItems: 'center', zIndex: 19 },
  filterBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    height: 38,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    marginBottom: 10,
  },
  sheetBackdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    padding: 14,
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
  sheetCard: {
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    paddingBottom: 6,
    overflow: 'hidden',
  },
  sheetHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingTop: 14,
    paddingBottom: 10,
  },
  sheetClose: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  sheetRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  sheetAction: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 10 },
  sheetReset: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    marginTop: 4,
    marginHorizontal: 8,
    paddingVertical: 10,
    borderRadius: 12,
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    height: 42,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    marginBottom: 10,
  },
  // Постоянная высота футера, пока есть следующая страница: при старте добора
  // Lottie появляется внутри уже занятого места, посты внизу не прыгают.
  footerLoader: {
    minHeight: 64,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  // Тихая подсказка медленной загрузки по kMesh: без рамки-ошибки.
  meshHint: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    height: 34,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    marginBottom: 10,
  },
  // Пустое состояние на время добора: анимация по центру той же высоты, что
  // и обычная заглушка, чтобы список не прыгал между состояниями.
  emptyLoader: {
    minHeight: 320,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
});
