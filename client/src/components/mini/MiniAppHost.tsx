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
 * Честные ограничения: билет (ticket) в уже работающем приложении не обновляется —
 * приложение обменивает его на свою сессию на своём сервере обычно сразу после ready();
 * если приложение держит билет дольше 2 минут и пользуется им позже, после переоткрытия
 * пула его серверная сессия может быть протухшей (лечится перезапуском кадра по кнопке
 * «Повторить» только при ошибке загрузки; вручную — закрытие и повторный вход после
 * вытеснения из пула). Права на вызовы проверяет Hub на каждый вызов по актуальным
 * грантам, поэтому отзыв права пул не обходит даже до перезапуска кадра.
 */
import React from 'react';
import { ActivityIndicator, BackHandler, Platform, Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import * as api from '../../data/api';
import { ApiError, MINI_SCOPE_LABELS } from '../../data/api';
import { useTheme } from '../../theme/useTheme';
import { useShellMetrics } from '../AppShell';
import { useStore } from '../../state/useStore';
import { MiniFrame, type MiniFrameControls, type MiniInit, type MiniRpcResult } from './MiniFrame';
import { ConsentSheet, type ConsentRequest } from './ConsentSheet';
import { AppIcon } from './AppIcon';
import { loadAvatar } from '../Avatar';
import { recordMiniLaunch } from '../../state/miniHome';
import { ErrorBoundary } from '../ErrorBoundary';

export interface MiniAppDesc {
  id: string;
  name?: string;
  iconUrl?: string | null;
  /** Параметр запуска (диплинк бота ?startapp=): уходит в launch-запрос и init.startParam. */
  startParam?: string;
}

const MAX_POOLED = 3;

interface PoolState {
  entries: MiniAppDesc[];
  activeId: string | null;
}

let poolState: PoolState = { entries: [], activeId: null };
const listeners = new Set<() => void>();
const emit = () => { listeners.forEach((l) => l()); };
const setPool = (s: PoolState) => { poolState = s; emit(); };
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => { listeners.delete(l); };
};
const getSnapshot = () => poolState;

/** Экран /mini-app смонтирован: показать/ создать кадр приложения (LRU вверх). */
export function activateMiniApp(desc: MiniAppDesc) {
  const existing = poolState.entries.find((e) => e.id === desc.id);
  const merged: MiniAppDesc = {
    ...(existing ?? desc),
    ...(desc.name ? { name: desc.name } : {}),
    ...(desc.iconUrl !== undefined ? { iconUrl: desc.iconUrl } : {}),
    // startParam перезаписывается каждым явным запуском (undefined — обычный вход без параметра).
    startParam: desc.startParam,
  };
  const rest = poolState.entries.filter((e) => e.id !== desc.id);
  // Активная запись всегда первая — slice() вытесняет только самый старый неактивный хвост.
  setPool({ entries: [merged, ...rest].slice(0, MAX_POOLED), activeId: desc.id });
}

/** Экран /mini-app размонтирован: кадр остаётся в пуле скрытым, но неактивным. */
export function deactivateMiniApp(id: string) {
  if (poolState.activeId !== id) return;
  setPool({ ...poolState, activeId: null });
}

/** Хост размонтирован (logout): пул умирает вместе с кадрами и тикетами. */
export function clearMiniPool() {
  if (poolState.entries.length || poolState.activeId) setPool({ entries: [], activeId: null });
}

/**
 * Хост пула в _layout: поверх стека, в той же области, что и полноэкранный /mini-app
 * (отступы оболочки берутся из ShellMetrics в immersive-режиме).
 */
export function MiniAppHost() {
  const s = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const shell = useShellMetrics();
  React.useEffect(() => () => clearMiniPool(), []);
  if (!s.entries.length) return null;
  return (
    <View
      pointerEvents="box-none"
      style={{
        position: 'absolute', top: shell.paddingTop, left: shell.paddingLeft, right: shell.paddingRight, bottom: 0, zIndex: 30,
      }}
    >
      {s.entries.map((e) => (
        <View
          key={e.id}
          style={s.activeId === e.id
            ? { flex: 1 }
            : { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, opacity: 0, pointerEvents: 'none' }}
        >
          <ErrorBoundary zone="mini" compact>
            <MiniEntry desc={e} active={s.activeId === e.id} />
          </ErrorBoundary>
        </View>
      ))}
    </View>
  );
}

type ConsentResult = { allow: string[]; deny: string[] } | null;
const METHODS = new Set(['user.get', 'modules.list', 'permissions.get', 'messages.send', 'messages.history']);

/**
 * Одно приложение в пуле. Жизнь: создаётся при первой активации, остаётся смонтированным
 * скрытым после ухода с экрана, размонтируется только при вытеснении из пула или logout.
 */
function MiniEntry({ desc, active }: { desc: MiniAppDesc; active: boolean }) {
  const theme = useTheme();
  const id = desc.id;
  const [info, setInfo] = React.useState<{ url: string; origin: string } | null>(null);
  const [failed, setFailed] = React.useState<null | 'launch' | 'frame'>(null);
  const [ready, setReady] = React.useState(false);
  const [appName, setAppName] = React.useState(desc.name ?? '');
  const [mountKey, setMountKey] = React.useState(0);
  const [attempt, setAttempt] = React.useState(0);
  const [consent, setConsent] = React.useState<ConsentRequest | null>(null);

  const resolver = React.useRef<((r: ConsentResult) => void) | null>(null);
  const first = React.useRef<api.MiniLaunch | null>(null);
  const state = React.useRef({ declared: [] as string[], granted: [] as string[], denied: [] as string[], name: '', origin: '' });
  const consentChain = React.useRef<Promise<unknown>>(Promise.resolve());
  const lastAsk = React.useRef<{ sig: string; at: number }>({ sig: '', at: 0 });
  const toastAt = React.useRef(new Map<string, number>());
  const controls = React.useRef<MiniFrameControls | null>(null);
  const activeRef = React.useRef(active);
  activeRef.current = active;
  const consentRef = React.useRef<ConsentRequest | null>(null);
  consentRef.current = consent;
  const startParam = desc.startParam ?? '';
  const startParamRef = React.useRef(startParam);
  startParamRef.current = startParam;
  const prevStartParamRef = React.useRef(startParam);
  const mountedRef = React.useRef(true);
  const readyRef = React.useRef(false);
  const failedRef = React.useRef(false);
  const infoRef = React.useRef<{ url: string; origin: string } | null>(null);
  infoRef.current = info;

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // Висячий запрос согласия не должен держать цепочку и вызывающего навсегда.
      resolver.current?.(null);
      resolver.current = null;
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

  const close = React.useCallback(() => {
    if (mountedRef.current && activeRef.current) router.back();
  }, []);

  // Уход с экрана при открытом окне согласия: Modal рендерится порталом поверх всего
  // и не спрячется вместе с записью пула — отменяем запрос (вызывающий получит null).
  React.useEffect(() => {
    if (!active && consentRef.current) answer(null);
  }, [active, answer]);

  /** Перезапуск кадра со свежим launch-тикетом (getInit возьмёт новый, т.к. first сброшен). */
  const relaunchFrame = React.useCallback(() => {
    first.current = null;
    failedRef.current = false;
    readyRef.current = false;
    if (!mountedRef.current) return;
    setFailed(null);
    setReady(false);
    setMountKey((k) => k + 1);
  }, []);

  // Первичная загрузка: согласие -> launch -> кадр. Повтор — по смене attempt (кнопка «Повторить»).
  // Смена startParam (диплинк бота поверх уже открытого приложения) перезапускает кадр со свежим launch.
  React.useEffect(() => {
    let alive = true;
    const startParamChanged = prevStartParamRef.current !== startParam;
    prevStartParamRef.current = startParam;
    (async () => {
      try {
        const c = await api.api.miniConsent(id);
        if (!alive) return;
        state.current = { declared: c.declared, granted: c.granted, denied: c.denied, name: c.app.name, origin: c.app.origin };
        setAppName(c.app.name);
        if (c.pending.length) {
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
          }
        }
        const l = await api.api.miniLaunch(id, startParam || undefined);
        if (!alive) return;
        recordMiniLaunch(id);
        first.current = l;
        state.current = { ...state.current, declared: l.declared, granted: l.granted, denied: l.denied };
        failedRef.current = false;
        readyRef.current = false;
        setFailed(null);
        setReady(false);
        setInfo({ url: l.url, origin: l.origin });
        if (startParamChanged && infoRef.current && mountedRef.current) setMountKey((k) => k + 1);
      } catch {
        if (alive) {
          failedRef.current = true;
          setFailed('launch');
        }
      }
    })();
    return () => { alive = false; };
  }, [id, attempt, startParam, askNow, enqueueConsent, close]);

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
  }, [active, id, askNow, enqueueConsent, relaunchFrame]);

  const getInit = React.useCallback(async (): Promise<MiniInit> => {
    // Повторный запуск эндпоинта (перезагрузка фрейма) — тоже успешный запуск для «Недавних».
    const cached = first.current;
    const launch: api.MiniLaunch =
      cached ??
      (await api.api.miniLaunch(id, startParamRef.current || undefined).then((v) => { recordMiniLaunch(id); return v; }));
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
  }, [id]);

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

  const onCall = React.useCallback(async (method: string, p: Record<string, unknown>): Promise<MiniRpcResult> => {
    try {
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
  }, [id, askNow, enqueueConsent, toastRpcError]);

  const onFrameReady = React.useCallback(() => {
    readyRef.current = true;
    failedRef.current = false;
    if (!mountedRef.current) return;
    setReady(true);
    setFailed(null);
  }, []);

  const onFrameError = React.useCallback((_reason: string) => {
    failedRef.current = true;
    // Скрытый кадр пула ошибку только запоминает — оверлей поднимется при переактивации.
    if (activeRef.current && mountedRef.current) setFailed('frame');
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
    if (consentRef.current) return;
    if (fromHost) { router.back(); return; }
    if (!controls.current?.goBack()) router.back();
  }, []);

  // Android hardware back: сначала история приложения, потом маршрут назад.
  React.useEffect(() => {
    if (!active || Platform.OS === 'web') return undefined;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (consentRef.current) return false;
      return controls.current?.goBack() ?? false;
    });
    return () => sub.remove();
  }, [active]);

  const retry = React.useCallback(() => {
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
  }, [failed, info]);

  const displayName = appName || desc.name || 'Мини-приложение';
  const iconApp = { name: displayName, iconUrl: desc.iconUrl };

  return (
    <View style={{ flex: 1 }}>
      <View style={{ flex: 1, borderRadius: 16, overflow: 'hidden', backgroundColor: theme.background }}>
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
            onLoadError={onFrameError}
            onBackAttempt={onBackAttempt}
            onNavState={onNavState}
            controlsRef={controls}
          />
        ) : null}
        {failed ? (
          <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24, backgroundColor: theme.background }}>
            <AppIcon app={iconApp} size={64} />
            <Text style={{ color: theme.textPrimary, fontSize: 17, fontWeight: '800', textAlign: 'center' }}>{displayName}</Text>
            <Text style={{ color: theme.textSecondary, fontSize: 14, textAlign: 'center' }}>Не удалось загрузить приложение</Text>
            <Pressable onPress={retry} accessibilityRole="button" accessibilityLabel="Повторить загрузку"
              style={({ pressed }) => ({ height: 44, paddingHorizontal: 22, borderRadius: 22, backgroundColor: pressed ? theme.surfacePressed : theme.accent, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6, marginTop: 4 })}>
              <Ionicons name="refresh" size={17} color={theme.onAccent} />
              <Text style={{ color: theme.onAccent, fontWeight: '800' }}>Повторить</Text>
            </Pressable>
          </View>
        ) : !ready ? (
          <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24, backgroundColor: theme.background }} pointerEvents="none">
            <AppIcon app={iconApp} size={72} />
            <Text style={{ color: theme.textPrimary, fontSize: 17, fontWeight: '800', textAlign: 'center' }}>{displayName}</Text>
            <ActivityIndicator color={theme.accent} />
          </View>
        ) : null}
      </View>
      <Pressable
        onPress={close}
        accessibilityRole="button"
        accessibilityLabel="Закрыть"
        style={({ pressed }) => ({
          position: 'absolute', top: 10, left: 10, width: 46, height: 46, borderRadius: 23, zIndex: 5,
          alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? theme.surfacePressed : theme.surface,
          borderWidth: 1, borderColor: theme.line,
        })}
      >
        <Ionicons name="close" size={24} color={theme.textPrimary} />
      </Pressable>
      <ConsentSheet request={consent} onDone={answer} />
    </View>
  );
}
