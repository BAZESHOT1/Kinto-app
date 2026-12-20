/**
 * Встроенный браузер Kinto: обычная ссылка (url-кнопка бота, ссылка в тексте
 * сообщения бота и т.п.) открывается внутри приложения, как в Telegram, а не
 * выкидывает пользователя в системный браузер.
 *
 * Это НЕ мини-приложение: согласие, Hub-запуск и мост Kinto сюда не входят.
 * Кадр тот же (WebView/iframe) с режимом browserMode: страница считается
 * обычным сайтом сразу после загрузки, на нативе разрешена свободная
 * http(s)-навигация. Сверху панель: назад по истории кадра, домен и адрес,
 * «Открыть в браузере» и закрыть. Аппаратный «назад» идёт по истории WebView,
 * а если её нет — закрывает окно.
 *
 * Веб: некоторые сайты (google.com и т.п.) запрещают встраивание
 * (X-Frame-Options/CSP frame-ancestors). Детектировать запрет из JS нельзя:
 * Chromium в обоих случаях (загруженный чужой сайт и его error-страница)
 * присылает iframe onLoad, а contentDocument=null и location бросает
 * SecurityError одинаково. Поэтому:
 *  - если onLoad не пришёл вовсе (watchdog) — полноэкранный дружелюбный экран
 *    с причиной и кнопками «Открыть в новой вкладке»/«Закрыть»/«Повторить»;
 *  - если страница «загрузилась» — поверх кадра через 2.5с появляется
 *    закрываемая подсказка «Не открывается? Сайт может запрещать показ внутри
 *    приложения» с той же кнопкой: сырую error-страницу браузера она объясняет,
 *    но не заменяет (доступа к чужому кадру у хоста нет).
 * Кнопка «Открыть в браузере» в панели доступна всегда.
 *
 * Свернуть: шеврон вниз в панели уменьшает кадр пружиной к нижней пилюле дока
 * (browserPill) и закрывает маршрут. Маршрут размонтируется, поэтому разворот
 * открывает последний адрес заново с пружиной из пилюли (restore=1), а не
 * восстанавливает живую страницу.
 */
import React from 'react';
import { BackHandler, Linking, Platform, Pressable, Text, View, useWindowDimensions } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import Animated, { cancelAnimation, Extrapolation, interpolate, runOnJS, useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { MiniFrame, type MiniFrameControls, type MiniInit, type MiniRpcResult } from '../../src/components/mini/MiniFrame';
import { useShellMetrics } from '../../src/components/AppShell';
import { useTheme } from '../../src/theme/useTheme';
import { useEffectiveReduceMotion } from '../../src/theme/perf';
import { LottieLoader } from '../../src/components/lottie/LottieLoader';
import { setBrowserPill } from '../../src/components/mini/browserPill';

/**
 * Пружина сворачивания/разворачивания браузера: слегка недодемпфирована (ζ≈0.79),
 * как у дока Mini и звонка, — инертное движение с одним мягким доводом.
 */
const BROWSER_SPRING = { damping: 22, stiffness: 200, mass: 0.95 };

/**
 * Достроить схему, если её нет: бот или текст может отдать «kintoapp.xyz/path»,
 * а без схемы URL не разбирается (или трактуется как относительный путь кадра).
 * Голый домен и protocol-relative адрес идут по https.
 */
function withScheme(raw: string): string {
  const value = raw.trim();
  if (!value) return '';
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(value);
  if (scheme) {
    const name = scheme[1].toLowerCase();
    // http(s) уже со схемой; чужую схему (mailto:, javascript:, data:) не трогаем - safeUrl её отклонит.
    if (name === 'http' || name === 'https') return value;
    // «example.com:8080» - это хост с портом, а не схема: достраиваем https.
    if (/^\d+(?:[/?#]|$)/.test(value.slice(scheme[0].length))) return `https://${value}`;
    return value;
  }
  if (value.startsWith('//')) return `https:${value}`;
  // Одиночный слэш - относительный путь: в кадре он приклеился бы к домену как хост.
  if (value.startsWith('/')) return '';
  return `https://${value}`;
}

/** Безопасный http(s)-адрес из параметра маршрута; '' для мусора и опасных схем. */
function safeUrl(raw: string): string {
  try {
    const u = new URL(withScheme(raw));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.href;
  } catch {
    return '';
  }
}

/**
 * Домены веб-клиента Kinto: ссылку на них открываем экраном приложения, а не кадром.
 * hub.* и get.* сюда НЕ входят: это API/страница загрузки, у них нет маршрутов клиента.
 */
const WEB_APP_HOSTS = new Set(['kintoapp.xyz', 'www.kintoapp.xyz']);

/** Пути веб-сервера, которые не являются экранами приложения (API, статика, мини-приложения). */
const NON_SCREEN_PATHS = [
  /^\/api(?:\/|$)/,
  /^\/_expo(?:\/|$)/,
  /^\/father-app(?:\/|$)/,
  /^\/wallet-app(?:\/|$)/,
  /^\/kinto-mini\.js$/,
  /^\/app-sw\.js$/,
  /^\/geomap\.html$/,
  /^\/kb\.md$/,
];

/**
 * Маршрут приложения для ссылки на наш веб-клиент; null - чужой или технический адрес.
 * Своя оболочка запрещает встраивание (X-Frame-Options DENY, CSP frame-ancestors 'none'),
 * поэтому kintoapp.xyz внутри iframe/WebView показывает «отказано в подключении»:
 * правильное поведение - закрыть встроенный браузер и открыть экран роутером.
 */
function inAppWebRoute(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (!WEB_APP_HOSTS.has(u.hostname.toLowerCase())) return null;
  if (NON_SCREEN_PATHS.some((re) => re.test(u.pathname))) return null;
  // Файл-ассет (/favicon.ico, /manifest.json) - не экран приложения.
  if ((u.pathname.split('/').pop() ?? '').includes('.')) return null;
  return `${u.pathname}${u.search}${u.hash}`;
}

/** Человеческий текст сбоя кадра в браузерном режиме (без страшных подробностей). */
function errorText(reason: string | null): string {
  if (!reason) return 'Не удалось открыть сайт.';
  if (reason === 'blocked') return 'Сайт не разрешает открывать себя внутри другого приложения. Откройте его в браузере.';
  if (reason === 'timeout') return 'Сайт не ответил вовремя. Проверьте соединение.';
  if (reason === 'load') return 'Нет соединения с сайтом.';
  if (reason === 'render_gone') return 'Не хватило памяти, чтобы показать сайт.';
  if (reason.startsWith('http_')) return `Сайт ответил ошибкой ${reason.slice(5)}.`;
  return 'Не удалось открыть сайт.';
}

/** init-заглушка: мост в браузерном режиме не инжектится, но тип кадра требует. */
const NO_INIT: MiniInit = { ticket: null, declared: [], granted: [], denied: [] };

export default function BrowserScreen() {
  const params = useLocalSearchParams<{ url?: string; restore?: string }>();
  const theme = useTheme();
  const shell = useShellMetrics();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const reduced = useEffectiveReduceMotion();
  // restore=1: экран открыт из пилюли свёрнутого браузера — кадр влетает снизу из
  // точки дока и раскрывается пружиной; обычный запуск по ссылке ничего не играет.
  const restore = params.restore === '1';
  const url = safeUrl(String(params.url ?? ''));
  // Ссылка на наш веб-клиент: кадр не нужен, переходим на экран приложения (см. inAppWebRoute).
  const internalRoute = React.useMemo(() => inAppWebRoute(url), [url]);
  React.useEffect(() => {
    if (!internalRoute) return;
    // replace, а не push: запись /browser в истории не должна оставаться под экраном.
    router.replace(internalRoute as never);
  }, [internalRoute]);
  const origin = React.useMemo(() => {
    try { return new URL(url).origin; } catch { return ''; }
  }, [url]);
  // Native обновляет адрес по истории WebView; web историю чужого iframe не видит
  // и остаётся на исходной ссылке.
  const [currentUrl, setCurrentUrl] = React.useState(url);
  React.useEffect(() => setCurrentUrl(url), [url]);
  const host = React.useMemo(() => {
    try { return new URL(currentUrl).host; } catch { return ''; }
  }, [currentUrl]);
  const controls = React.useRef<MiniFrameControls | null>(null);
  const [mountKey, setMountKey] = React.useState(0);
  const [ready, setReady] = React.useState(false);
  const [failed, setFailed] = React.useState<string | null>(null);
  // Веб: запрет встраивания (X-Frame-Options/CSP frame-ancestors) неотличим от
  // успешной загрузки чужого кадра из JS (см. шапку файла). Поэтому вместо
  // мнимой «детекции» показываем поверх кадра закрываемую подсказку-выход.
  const [hintDismissed, setHintDismissed] = React.useState(false);
  const [hintDue, setHintDue] = React.useState(false);
  React.useEffect(() => {
    setHintDismissed(false);
    setHintDue(false);
  }, [url, mountKey]);
  React.useEffect(() => {
    setHintDue(false);
    if (Platform.OS !== 'web' || !ready || failed || hintDismissed) return undefined;
    const timer = setTimeout(() => setHintDue(true), 2500);
    return () => clearTimeout(timer);
  }, [ready, failed, hintDismissed, mountKey, url]);

  const close = React.useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/chats' as never);
  }, []);

  const openExternal = React.useCallback(() => {
    if (!currentUrl) return;
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      window.open(currentUrl, '_blank', 'noopener,noreferrer');
      return;
    }
    void Linking.openURL(currentUrl).catch(() => undefined);
  }, [currentUrl]);

  const goBack = React.useCallback(() => {
    // Native: история WebView (existing canGoBack control). Web историю iframe
    // хосту не видно — кнопка ведёт себя как закрытие встроенного браузера.
    if (Platform.OS !== 'web' && controls.current?.goBack()) return;
    close();
  }, [close]);

  // Сворачивание в пилюлю: кадр уменьшается и улетает к нижней полосе дока, затем
  // маршрут закрывается (router.back). WebView/iframe размонтируется вместе с
  // маршрутом — это не переживает ни один браузерный движок без пула кадров, поэтому
  // пилюля хранит адрес, и разворот открывает страницу заново (browserPill.ts).
  const collapse = useSharedValue(restore ? 1 : 0);
  React.useEffect(() => {
    if (!restore) return;
    collapse.value = reduced ? 0 : withSpring(0, BROWSER_SPRING);
  }, [restore, reduced, collapse]);

  // Точка входа/выхода пружины: центр нижней полосы дока (та же, что у дока Mini).
  const anchorX = windowWidth / 2;
  const anchorY = windowHeight - (shell.insets.bottom || 0) - 64;
  const frameStyle = useAnimatedStyle(() => {
    const p = collapse.value;
    return {
      opacity: interpolate(p, [0, 0.85, 1], [1, 0.35, 0.05], Extrapolation.CLAMP),
      transform: [
        { translateX: (anchorX - windowWidth / 2) * p },
        { translateY: (anchorY - windowHeight / 2) * p },
        { scale: interpolate(p, [0, 1], [1, 0.1], Extrapolation.CLAMP) },
      ],
    };
  });

  // Экран мог закрыться, пока пружина летит: поздний callback не должен закрыть
  // уже следующий экран или воскресить пилюлю после ручного «назад».
  const aliveRef = React.useRef(true);
  React.useEffect(() => () => {
    aliveRef.current = false;
    cancelAnimation(collapse);
  }, [collapse]);

  const finishMinimize = React.useCallback(() => {
    if (!aliveRef.current) return;
    const target = currentUrl || url;
    let targetHost = host;
    if (!targetHost) {
      try { targetHost = new URL(target).host; } catch { targetHost = ''; }
    }
    setBrowserPill({ url: target, host: targetHost });
    close();
  }, [currentUrl, url, host, close]);

  const minimize = React.useCallback(() => {
    if (reduced) {
      finishMinimize();
      return;
    }
    collapse.value = withSpring(1, BROWSER_SPRING, (finished) => {
      if (finished) runOnJS(finishMinimize)();
    });
  }, [reduced, collapse, finishMinimize]);

  // Свежий браузер без restore: старая пилюля относится к другой странице и больше
  // не нужна (в доке одновременно живёт не больше одного браузера).
  React.useEffect(() => {
    if (!restore) setBrowserPill(null);
  }, [restore]);

  // Аппаратный «назад»: сначала история WebView, потом закрытие окна браузера.
  React.useEffect(() => {
    if (Platform.OS === 'web') return undefined;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (controls.current?.goBack()) return true;
      close();
      return true;
    });
    return () => sub.remove();
  }, [close]);

  const getInit = React.useCallback(async (): Promise<MiniInit> => NO_INIT, []);
  const onCall = React.useCallback(async (): Promise<MiniRpcResult> => ({ ok: false, error: 'unknown_method' }), []);
  const onLoaded = React.useCallback(() => {
    setReady(true);
    setFailed(null);
  }, []);
  const onError = React.useCallback((reason: string) => {
    setReady(false);
    setFailed(reason);
  }, []);
  const retry = React.useCallback(() => {
    setReady(false);
    setFailed(null);
    setMountKey((k) => k + 1);
  }, []);

  const toolbar = (
    <View
      style={{
        flexDirection: 'row', alignItems: 'center', gap: 6,
        paddingHorizontal: 10, paddingVertical: 6,
        borderBottomWidth: 1, borderBottomColor: theme.line,
        backgroundColor: theme.surface,
      }}
    >
      <Pressable onPress={goBack} accessibilityRole="button" accessibilityLabel="Назад" hitSlop={6} style={({ pressed }) => ({ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}>
        <Ionicons name="arrow-back" size={20} color={theme.textPrimary} />
      </Pressable>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: theme.textPrimary, fontSize: 13, fontWeight: '700' }}>{host || 'Сайт'}</Text>
        {currentUrl ? <Text numberOfLines={1} style={{ color: theme.textSecondary, fontSize: 10 }}>{currentUrl}</Text> : null}
      </View>
      <Pressable onPress={openExternal} disabled={!currentUrl} accessibilityRole="button" accessibilityLabel="Открыть в браузере" hitSlop={6} style={({ pressed }) => ({ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', opacity: !currentUrl ? 0.3 : pressed ? 0.6 : 1 })}>
        <Ionicons name="open-outline" size={20} color={theme.textPrimary} />
      </Pressable>
      <Pressable onPress={minimize} accessibilityRole="button" accessibilityLabel="Свернуть браузер" hitSlop={6} style={({ pressed }) => ({ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}>
        <Ionicons name="chevron-down" size={22} color={theme.textPrimary} />
      </Pressable>
      <Pressable onPress={close} accessibilityRole="button" accessibilityLabel="Закрыть" hitSlop={6} style={({ pressed }) => ({ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}>
        <Ionicons name="close" size={22} color={theme.textPrimary} />
      </Pressable>
    </View>
  );

  if (!url) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.background }}>
        {toolbar}
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 }}>
          <Ionicons name="globe-outline" size={56} color={theme.textSecondary} />
          <Text style={{ color: theme.textPrimary, fontSize: 17, fontWeight: '800', textAlign: 'center' }}>Некорректная ссылка</Text>
          <Text style={{ color: theme.textSecondary, fontSize: 14, textAlign: 'center', maxWidth: 340 }}>
            Открыть можно только обычный http(s)-адрес.
          </Text>
          <Pressable onPress={close} accessibilityRole="button" accessibilityLabel="Закрыть" style={({ pressed }) => ({ height: 44, paddingHorizontal: 22, borderRadius: 22, backgroundColor: pressed ? theme.surfacePressed : theme.accent, alignItems: 'center', justifyContent: 'center' })}>
            <Text style={{ color: theme.onAccent, fontWeight: '800' }}>Закрыть</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  if (internalRoute) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.background }}>
        {toolbar}
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 }}>
          <LottieLoader size={72} />
          <Text style={{ color: theme.textSecondary, fontSize: 14, textAlign: 'center' }}>Открываем в Kinto…</Text>
        </View>
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: theme.background }}>
      {/* Пружина сворачивания/разворота анимирует только обёртку: сам MiniFrame
          (WebView/iframe) не перемонтируется, пока маршрут жив. */}
      <Animated.View style={[{ flex: 1 }, frameStyle]}>
      {toolbar}
      <View style={{ flex: 1, paddingBottom: shell.insets.bottom || 0 }}>
        <MiniFrame
          key={mountKey}
          url={url}
          origin={origin}
          getInit={getInit}
          onCall={onCall}
          theme={theme.dark ? 'dark' : 'light'}
          onClose={close}
          onReady={onLoaded}
          onPlainSite={onLoaded}
          onLoadError={onError}
          onUrlChange={setCurrentUrl}
          controlsRef={controls}
          browserMode
        />
        {failed ? (
          <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24, backgroundColor: theme.background }}>
            <Ionicons name="globe-outline" size={56} color={theme.textSecondary} />
            <Text style={{ color: theme.textPrimary, fontSize: 17, fontWeight: '800', textAlign: 'center' }}>{host || 'Сайт'}</Text>
            <Text style={{ color: theme.textSecondary, fontSize: 14, textAlign: 'center', maxWidth: 340 }}>
              {failed === 'blocked' ? (host ? `Сайт ${host} запрещает открытие внутри приложения.` : 'Сайт запрещает открытие внутри приложения.') : errorText(failed)}
            </Text>
            <Pressable onPress={openExternal} accessibilityRole="button" accessibilityLabel="Открыть в новой вкладке" style={({ pressed }) => ({ height: 44, paddingHorizontal: 22, borderRadius: 22, backgroundColor: pressed ? theme.surfacePressed : theme.accent, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6 })}>
              <Ionicons name="open-outline" size={17} color={theme.onAccent} />
              <Text style={{ color: theme.onAccent, fontWeight: '800' }}>{Platform.OS === 'web' ? 'Открыть в новой вкладке' : 'Открыть в браузере'}</Text>
            </Pressable>
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 4 }}>
              <Pressable onPress={close} accessibilityRole="button" accessibilityLabel="Закрыть" style={({ pressed }) => ({ height: 44, paddingHorizontal: 20, borderRadius: 22, backgroundColor: pressed ? theme.surfacePressed : theme.surface, borderWidth: 1, borderColor: theme.line, alignItems: 'center', justifyContent: 'center' })}>
                <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>Закрыть</Text>
              </Pressable>
              <Pressable onPress={retry} accessibilityRole="button" accessibilityLabel="Повторить загрузку" style={({ pressed }) => ({ height: 44, paddingHorizontal: 22, borderRadius: 22, backgroundColor: pressed ? theme.surfacePressed : theme.accent, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6 })}>
                <Ionicons name="refresh" size={17} color={theme.onAccent} />
                <Text style={{ color: theme.onAccent, fontWeight: '800' }}>Повторить</Text>
              </Pressable>
            </View>
          </View>
        ) : !ready ? (
          <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24, backgroundColor: theme.background }} pointerEvents="none">
            <Ionicons name="globe-outline" size={56} color={theme.textSecondary} />
            <Text style={{ color: theme.textPrimary, fontSize: 17, fontWeight: '800', textAlign: 'center' }}>{host || 'Сайт'}</Text>
            <LottieLoader size={72} />
          </View>
        ) : hintDue && !hintDismissed ? (
          // Сайт мог запретить встраивание, но кадр «загрузился» (error-страница
          // браузера): из JS это неотличимо от успеха. Подсказка даёт выход, не
          // закрывая саму страницу на случай, что она просто загрузилась.
          <View style={{ position: 'absolute', left: 10, right: 10, bottom: 10 + (shell.insets.bottom || 0), flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, paddingLeft: 12, paddingRight: 6, borderRadius: 14, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.line }}>
            <Ionicons name="information-circle-outline" size={18} color={theme.textSecondary} />
            <Text style={{ flex: 1, color: theme.textSecondary, fontSize: 12, lineHeight: 16 }}>
              Не открывается? Сайт может запрещать показ внутри приложения.
            </Text>
            <Pressable onPress={openExternal} accessibilityRole="button" accessibilityLabel="Открыть в новой вкладке" hitSlop={6} style={({ pressed }) => ({ paddingHorizontal: 8, paddingVertical: 6, borderRadius: 10, opacity: pressed ? 0.6 : 1 })}>
              <Text style={{ color: theme.accent, fontWeight: '800', fontSize: 12 }}>Открыть в новой вкладке</Text>
            </Pressable>
            <Pressable onPress={() => setHintDismissed(true)} accessibilityRole="button" accessibilityLabel="Скрыть подсказку" hitSlop={8} style={({ pressed }) => ({ width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}>
              <Ionicons name="close" size={16} color={theme.textSecondary} />
            </Pressable>
          </View>
        ) : null}
      </View>
      </Animated.View>
    </View>
  );
}
