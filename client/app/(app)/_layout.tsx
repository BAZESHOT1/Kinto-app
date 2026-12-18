import React, { useEffect } from 'react';
import { Stack, usePathname, useRouter } from 'expo-router';
import { Platform, View, StyleSheet } from 'react-native';
import { AppShell, useShellMetrics } from '../../src/components/AppShell';
import { IncomingCallOverlay } from '../../src/components/IncomingCallOverlay';
import { useStore } from '../../src/state/useStore';
import { useTheme } from '../../src/theme/useTheme';
import { useIsWide } from '../../src/theme/useIsWide';
import { ChatsList } from './chats';
import { EmojiPanel } from '../../src/components/stickers/EmojiPanel';
import { getComposerHandlers } from '../../src/state/composerBus';
import { useMe } from '../../src/data/queries';
import { MiniAppHost } from '../../src/components/mini/MiniAppHost';
import { ErrorBoundary, type ErrorBoundaryZone } from '../../src/components/ErrorBoundary';

/**
 * Якорь стека: диплинк/уведомление сразу на /chat/x получает «Чаты» под собой,
 * иначе в стеке один экран и iOS отключает жест назад (viewControllers < 2).
 */
export const unstable_settings = { initialRouteName: 'chats' };

/**
 * Общие опции push/pop для всех экранов стека, кроме корневых вкладок и модалок.
 *
 * iOS: `simple_push` с фиксированными 240 мс. `animationDuration` работает
 * только для simple_push/fade/slide_from_bottom: `slide_from_right` на iOS
 * превращается в системный default (~350 мс, длительность не настраивается),
 * а полноэкранный жест назад и так проигрывал simple_push — push и pop одного
 * экрана шли с разной скоростью. Android платформенную анимацию не настраивает
 * (simple_push там не поддерживается и падает в default) — так и должно быть.
 *
 * Полноэкранный pan с зоной 44pt от левого края: gestureResponseDistance задаёт
 * горизонтальный диапазон [start, end], поэтому свайп ловится не только с самой
 * кромки. Зона не конфликтует со свайпом-ответом на сообщение: ответ срабатывает
 * только при движении влево, а жест назад ведёт вправо.
 */
const pushOptions = {
  gestureEnabled: true,
  fullScreenGestureEnabled: true,
  gestureResponseDistance: { start: 0, end: 44 },
  animation: 'simple_push',
  customAnimationOnGesture: true,
} as const;

/**
 * Корневые вкладки: единственное движение рисует TabSlide внутри страницы,
 * стек переключает экран мгновенно (animation none) и без жеста назад.
 */
const tabOptions = {
  gestureEnabled: false,
  fullScreenGestureEnabled: false,
  animation: 'none',
} as const;

/**
 * Кадр мини-приложения рисует MiniAppHost поверх стека: стек не анимирует и не жестикулирует.
 * Web: transparentModal оставляет экран под мини-приложением видимым. Иначе
 * NativeStackView (web fallback) прячет его display:none, и FlashList скрытого
 * экрана измеряется в 0 («FlashList's rendered size is not usable»).
 */
const miniAppOptions = {
  animation: 'none',
  gestureEnabled: false,
  fullScreenGestureEnabled: false,
  ...(Platform.OS === 'web' ? { presentation: 'transparentModal' as const } : null),
} as const;

/**
 * Звонок открывает глобальный CallHost и сразу уходит назад: анимация модалки
 * успевала начаться и тут же отмениться — это был видимый рывок.
 */
const callOptions = { presentation: 'modal', animation: 'none', gestureEnabled: false, fullScreenGestureEnabled: false } as const;

// Модальные экраны показываются поверх всего окна и своих отступов оболочки не имели.
// Прозрачно: после завершения перехода нижний экран отцепляется, и под модалкой
// остаётся тот же корневой градиент, что и под остальными страницами.
const MODAL_CONTENT = { backgroundColor: 'transparent' as const };

/**
 * Создание чата: нижний лист со свайпом вниз, как системная модалка iOS.
 * Зона 44pt задана для горизонтального жеста назад; для свайпа вниз она бы
 * ограничила старт узкой полосой у левого края, поэтому здесь диапазон полный.
 */
const composeOptions = {
  presentation: 'modal',
  animation: 'slide_from_bottom',
  contentStyle: MODAL_CONTENT,
  gestureEnabled: true,
  fullScreenGestureEnabled: false,
  gestureDirection: 'vertical',
  gestureResponseDistance: { start: 0, end: 100000 },
} as const;

/** Каркас приложения: маршрут без сессии всегда уводит на /login. */
export default function AppLayout() {
  const pathname = usePathname();
  const router = useRouter();
  const theme = useTheme();
  const session = useStore((s) => s.session);
  const me = useStore((s) => s.me);
  const ready = useStore((s) => s.ready);
  const emailVerifiedAt = useStore((s) => s.emailVerifiedAt);
  const wide = useIsWide();
  // Профиль грузится здесь, а не только на экране чатов: от него зависят список чатов и пункт «Дашборд».
  const meQuery = useMe(Boolean(session));
  // Живой /me — источник истины; значение из store остаётся placeholder'ом,
  // пока запрос в пути. Дисковый кэш (initialData useMe) мог помнить
  // emailVerified:false уже после подтверждения почты.
  const emailVerified = me?.emailVerified === true ? true : meQuery.data?.emailVerified ?? me?.emailVerified;
  // Окно после подтверждения кода: /me мог ответить старой репликой.
  const justVerified = emailVerifiedAt != null && Date.now() - emailVerifiedAt < 60_000;
  useEffect(() => {
    const data = meQuery.data;
    if (!data) return;
    // Не затираем только что подтверждённую почту устаревшим кэшем/ответом:
    // окно короткое, дальше живой /me снова источник истины.
    if (data.emailVerified === false && justVerified) return;
    useStore.getState().setMe(data);
  }, [justVerified, meQuery.data]);

  useEffect(() => {
    if (!ready || !pathname) return;
    if (session) return undefined;
    // Прямая ссылка без входа: корневой layout ещё не смонтирован — откладываем переход,
    // иначе expo-router бросает «Attempted to navigate before mounting the Root Layout».
    const timer = setTimeout(() => {
      try {
        router.replace('/login' as never);
      } catch {
        /* повторим при следующем изменении pathname/session */
      }
    }, 50);
    return () => clearTimeout(timer);
  }, [pathname, ready, session, router]);

  // Почта не подтверждена: в приложение не пускаем даже по прямой ссылке.
  // Корневой layout делает тот же редирект, здесь страховка для (app)-группы.
  // Решение принимаем по живому /me (store — только placeholder): пока запрос
  // в пути, не разворачиваем — кэш мог быть старее подтверждения.
  useEffect(() => {
    if (!ready || !session || emailVerified !== false) return undefined;
    if (meQuery.isFetching || justVerified) return undefined;
    const timer = setTimeout(() => {
      try {
        router.replace(`/verify${me?.email ? `?email=${encodeURIComponent(me.email)}` : ''}` as never);
      } catch {
        /* повторим при следующем изменении me/session */
      }
    }, 50);
    return () => clearTimeout(timer);
  }, [ready, session, emailVerified, me?.email, router, meQuery.isFetching, justVerified]);

  // Панель списка на ПК мемоизируем: (app)-layout перерисовывается на каждый
  // переход, а ChatsList огромен и сам подписан на свои запросы/сторы — он
  // обновится сам, когда данные изменятся. Стабильный элемент даёт React
  // право пропустить перерисовку всего поддерева панели.
  const split = wide && (pathname === '/chats' || pathname.startsWith('/chat/'));
  const chatsPane = React.useMemo(
    () =>
      split ? (
        <ErrorBoundary zone="chats">
          <ChatsList />
        </ErrorBoundary>
      ) : undefined,
    [split],
  );

  if (!ready || !session) {
    // корневой layout восстанавливает сессию и выставляет ready
    return <View style={{ ...StyleSheet.absoluteFillObject, backgroundColor: theme.background }} />;
  }

  if (emailVerified === false) {
    // Редирект на /verify запускает эффект выше; стек не рисуем, чтобы
    // не мелькали чаты под экраном подтверждения.
    return <View style={{ ...StyleSheet.absoluteFillObject, backgroundColor: theme.background }} />;
  }

  // Зона границы вокруг стека экранов следует маршруту: падение экрана чата
  // показывает локальный фолбэк, а не глобальную заглушку корня. Граница без
  // ключа: навигация между зонами в здоровом состоянии стек не перемонтирует,
  // а при ошибке смену зоны подхватывает сама (componentDidUpdate).
  const zone: ErrorBoundaryZone =
    pathname.startsWith('/chat/') && pathname.endsWith('/call')
      ? 'calls'
      : pathname.startsWith('/chat/') && pathname.includes('/media')
        ? 'media'
        : pathname.startsWith('/chat/')
          ? 'chat'
          : pathname.startsWith('/settings')
            ? 'settings'
            : pathname.startsWith('/mini')
              ? 'mini'
              : pathname === '/chats' || pathname.startsWith('/chats/')
                ? 'chats'
                : 'global';
  return (
    <AppShell
      pane={chatsPane}
      rightPane={wide && /^\/chat\/[^/]+$/.test(pathname) ? <SideEmojiPanel /> : undefined}
    >
      <ErrorBoundary zone={zone}>
        <AppStack />
      </ErrorBoundary>
      {/* Keep-alive пул мини-приложений: кадры живут здесь, а не в маршруте /mini-app,
          поэтому router.back с экрана приложения кадр не уничтожает (см. MiniAppHost). */}
      <MiniAppHost />
      <ErrorBoundary zone="calls" compact>
        <IncomingCallOverlay />
      </ErrorBoundary>
    </AppShell>
  );
}

/**
 * Стек экранов. На iOS/Android native-экраны (react-native-screens) обрезают содержимое по своим границам, поэтому
 * full-bleed фон (отрицательные margin на экранах чата и профиля) упирался в отступы оболочки и давал рамки.
 * Здесь сам стек растягивается на весь экран (отрицательные margin = отступы оболочки), а те же отступы
 * возвращаются экранам через contentStyle: раскладка содержимого не меняется, зато фон может доходить до краёв.
 * Обёртка и contentStyle прозрачны: ЕДИНСТВЕННЫЙ фон приложения рисует корневой
 * app/_layout.tsx (theme.background + NeonBackground) позади всего стека; непрозрачный
 * экранный контейнер перекрывал градиент сплошным блоком в границах колонки.
 * Экраны — обычные 'card' (push) во всю ширину окна, никаких modal-inset нет.
 */
// memo: (app)-layout перерисовывается на каждый переход (pathname для split/zone),
// и без memo весь <Stack> с ~28 <Stack.Screen> пересоздавался заново посреди
// анимации перехода. Контекст метрик оболочки memo не блокирует: при смене
// инсетов/ширины AppStack перерисовывается как обычно.
const AppStack = React.memo(function AppStack() {
  const shell = useShellMetrics();
  const native = Platform.OS !== 'web';
  // Стабильные объекты стилей: новая ссылка на каждый рендер заставляла
  // react-navigation пересчитывать опции всех ~28 экранов во время перехода.
  const content = React.useMemo(
    () => ({
      backgroundColor: 'transparent' as const,
      ...(native
        ? { paddingTop: shell.paddingTop, paddingLeft: shell.paddingLeft, paddingRight: shell.paddingRight }
        : null),
    }),
    [native, shell.paddingTop, shell.paddingLeft, shell.paddingRight],
  );
  const screenOptions = React.useMemo(
    () => ({
      headerShown: false,
      presentation: 'card' as const,
      contentStyle: content,
      animationDuration: 240,
      // Под экраном в стеке (список чатов под диалогом, диалог под медиа/звонком/инфо)
      // React-дерево замораживается: WS-события и рефетчи продолжают жить в кэше
      // react-query, но скрытый экран не перерисовывается и не отбирает JS-поток
      // у анимации перехода и открываемого экрана. При возврате экран
      // размораживается и дорисовывает актуальные данные одним батчем.
      freezeOnBlur: true,
      gestureDirection: 'horizontal' as const,
      ...pushOptions,
    }),
    [content],
  );
  const stack = (
      <Stack screenOptions={screenOptions}>
        {/* Корневые вкладки: свайп назад не должен уводить на другой экран,
            анимация фиксированная (смена опций во время перехода даёт рывок). */}
        <Stack.Screen name="chats" options={tabOptions} />
        <Stack.Screen name="mini" options={tabOptions} />
        <Stack.Screen name="feed" options={tabOptions} />
        <Stack.Screen name="settings" options={tabOptions} />
        {/* Кадр рисует MiniAppHost поверх стека: анимация перехода не нужна и только дёргала бы фон. */}
        <Stack.Screen name="mini-app" options={miniAppOptions} />
        {/* Встроенный браузер обычных ссылок (боты и т.п.): обычный push, chrome рисует сам экран. */}
        <Stack.Screen name="browser" />
        <Stack.Screen name="chat/[id]/call" options={callOptions} />
        {/* Создание чата: нижний лист со свайпом вниз, как системная модалка iOS. */}
        <Stack.Screen name="compose" options={composeOptions} />
        {/* Остальные маршруты (включая undeclared: медиа, комментарии диалога,
            диагностика модулей) наследуют pushOptions: один и тот же 240 мс
            simple_push на iOS и жест назад в зоне 44pt. */}
      </Stack>
  );
  if (!native) return stack;
  return (
    <View style={{ flex: 1, marginTop: -shell.paddingTop, marginLeft: -shell.paddingLeft, marginRight: -shell.paddingRight }}>
      {stack}
    </View>
  );
});

/** ПК: панель эмодзи, стикеров и GIF закреплена справа от открытого диалога. */
function SideEmojiPanel() {
  return (
    <EmojiPanel
      variant="side"
      onEmoji={(e) => getComposerHandlers()?.emoji(e)}
      onSticker={(s) => getComposerHandlers()?.sticker(s)}
      onGif={(g, bytes) => getComposerHandlers()?.gif(g, bytes)}
    />
  );
}
