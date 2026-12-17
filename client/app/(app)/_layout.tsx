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
 * Нативный жест назад доступен всем экранам, кроме корневых вкладок.
 * Включаем полноэкранный pan с зоной 44pt от левого края: gestureResponseDistance
 * задаёт горизонтальный диапазон [start, end], поэтому свайп ловится не только
 * с самой кромки экрана. Зона не конфликтует со свайпом-ответом на сообщение:
 * ответ срабатывает только при движении влево, а жест назад ведёт вправо.
 * customAnimationOnGesture точечно включается там, где анимация перехода
 * кастомная (chat/[id]/info, user/[username]); с дефолтной анимацией iOS он
 * не нужен, а на остальных экранах может дать snap в 1-2 кадра.
 */
const backGesture = {
  gestureEnabled: true,
  fullScreenGestureEnabled: true,
  gestureResponseDistance: { start: 0, end: 44 },
} as const;

/**
 * Единый push/pop подэкранов настроек и профиля: нативная iOS-пружина стека
 * (simple_push, как у info/профиля) + интерактивный жест. На web анимации стека
 * нет — там единственный горизонтальный сдвиг рисует ScreenTransition внутри SettingsPage.
 */
const pushTransition = {
  ...backGesture,
  animation: 'simple_push',
  customAnimationOnGesture: true,
} as const;

/** Каркас приложения: маршрут без сессии всегда уводит на /login. */
export default function AppLayout() {
  const pathname = usePathname();
  const router = useRouter();
  const theme = useTheme();
  const session = useStore((s) => s.session);
  const ready = useStore((s) => s.ready);
  const wide = useIsWide();
  // Профиль грузится здесь, а не только на экране чатов: от него зависят список чатов и пункт «Дашборд».
  const meQuery = useMe(Boolean(session));
  useEffect(() => {
    if (meQuery.data) useStore.getState().setMe(meQuery.data);
  }, [meQuery.data]);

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
  const pad = native ? { paddingTop: shell.paddingTop, paddingLeft: shell.paddingLeft, paddingRight: shell.paddingRight } : null;
  const content = { backgroundColor: 'transparent' as const, ...pad };
  // Модальные экраны показываются поверх всего окна и своих отступов оболочки не имели.
  // Прозрачно: модалка внутри стека внутри AppShell — под ней тот же корневой градиент.
  const modalContent = { backgroundColor: 'transparent' as const };
  const stack = (
      <Stack
        screenOptions={{
          headerShown: false,
          presentation: 'card',
          contentStyle: content,
          animation: 'slide_from_right',
          animationDuration: 240,
          // Под экраном в стеке (список чатов под диалогом, диалог под медиа/звонком/инфо)
          // React-дерево замораживается: WS-события и рефетчи продолжают жить в кэше
          // react-query, но скрытый экран не перерисовывается и не отбирает JS-поток
          // у анимации перехода и открываемого экрана. При возврате экран
          // размораживается и дорисовывает актуальные данные одним батчем.
          freezeOnBlur: true,
          // Обычный свайп от левого края по умолчанию. Экраны с backGesture
          // дополнительно включают полноэкранный pan в зоне 44pt от края.
          // Кастомная анимация жеста здесь выключена: с дефолтной анимацией
          // iOS она не нужна и включается точечно (chat/[id]/info, user/[username]).
          gestureEnabled: true,
          fullScreenGestureEnabled: false,
          customAnimationOnGesture: false,
          gestureDirection: 'horizontal',
        }}
      >
        <Stack.Screen
          name="chats"
          // Корневая вкладка: свайп назад не должен уводить на другой экран.
          // Анимация фиксированная — смена опций по route.params во время
          // перехода тоже давала рывок.
          options={{ gestureEnabled: false, fullScreenGestureEnabled: false, animation: 'none' }}
        />
        <Stack.Screen name="mini" options={{ gestureEnabled: false, fullScreenGestureEnabled: false, animation: 'none' }} />
        {/* Лента — корневая вкладка навбара: без свайпа назад и слайда, как Mini/Чаты/Настройки. */}
        <Stack.Screen name="feed" options={{ gestureEnabled: false, fullScreenGestureEnabled: false, animation: 'none' }} />
        {/* Обсуждение поста внутри ленты: обычный push с жестом назад. */}
        <Stack.Screen name="feed/comments" options={pushTransition} />
        {/* Кадр рисует MiniAppHost поверх стека: анимация перехода не нужна и только дёргала бы фон. */}
        <Stack.Screen name="mini-app" options={{ animation: 'none' }} />
        <Stack.Screen name="settings" options={{ gestureEnabled: false, fullScreenGestureEnabled: false, animation: 'none' }} />
        {/* Все экраны, кроме корневых «Чаты»/«Настройки», поддерживают
            нативный жест назад: edge swipe плюс pan в зоне 44pt от левого края (iOS). */}
        <Stack.Screen name="settings/params" options={pushTransition} />
        <Stack.Screen name="settings/notifications" options={pushTransition} />
        <Stack.Screen name="settings/appearance" options={pushTransition} />
        <Stack.Screen name="settings/security" options={pushTransition} />
        <Stack.Screen name="settings/api-keys" options={pushTransition} />
        <Stack.Screen name="settings/privacy" options={pushTransition} />
        <Stack.Screen name="settings/about" options={pushTransition} />
        <Stack.Screen name="settings/logs" options={pushTransition} />
        <Stack.Screen name="settings/storage" options={pushTransition} />
        <Stack.Screen name="settings/cluster" options={pushTransition} />
        <Stack.Screen name="modules" options={backGesture} />
        <Stack.Screen name="module-manage" options={backGesture} />
        <Stack.Screen name="modules-add" options={backGesture} />
        <Stack.Screen name="firmware" options={backGesture} />
        <Stack.Screen name="language" options={backGesture} />
        <Stack.Screen name="admin" options={backGesture} />
        <Stack.Screen name="chat/[id]" options={backGesture} />
        <Stack.Screen name="chat/[id]/call" options={{ ...backGesture, presentation: 'modal', animation: 'slide_from_bottom', contentStyle: modalContent }} />
        {/* animation 'none' не даёт интерактивному жесту назад анимироваться (UIKit
            не может скраббить нулевую длительность), поэтому здесь нативный push:
            сдвиг этих экранов на web рисует ScreenTransition (на native он пассивен). */}
        <Stack.Screen name="chat/[id]/info" options={{ ...backGesture, animation: 'simple_push', customAnimationOnGesture: true }} />
        <Stack.Screen name="user/[username]" options={{ ...backGesture, animation: 'simple_push', customAnimationOnGesture: true }} />
        <Stack.Screen name="user/[username]/edit" options={pushTransition} />
        <Stack.Screen name="compose" options={{ ...backGesture, presentation: 'modal', animation: 'slide_from_bottom', contentStyle: modalContent }} />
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
