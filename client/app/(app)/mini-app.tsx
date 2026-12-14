import React from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import * as api from '../../src/data/api';
import { ApiError } from '../../src/data/api';
import { useTheme } from '../../src/theme/useTheme';
import { MiniFrame, type MiniInit, type MiniRpcResult } from '../../src/components/mini/MiniFrame';
import { ConsentSheet, type ConsentRequest } from '../../src/components/mini/ConsentSheet';
import { loadAvatar } from '../../src/components/Avatar';
import { recordMiniLaunch } from '../../src/state/miniHome';

type ConsentResult = { allow: string[]; deny: string[] } | null;
const METHODS = new Set(['user.get', 'modules.list', 'permissions.get', 'messages.send', 'messages.history']);

/**
 * Запуск мини-приложения на весь экран: без ссылки и навбара, только круглая кнопка закрытия слева сверху.
 * Согласие показывается только если права ещё не решены или приложение запросило новые.
 */
export default function MiniAppScreen() {
  const theme = useTheme();
  const params = useLocalSearchParams<{ id: string }>();
  const id = String(params.id ?? '');
  const [info, setInfo] = React.useState<{ url: string; origin: string } | null>(null);
  const [error, setError] = React.useState('');
  const [consent, setConsent] = React.useState<ConsentRequest | null>(null);
  const resolver = React.useRef<((r: ConsentResult) => void) | null>(null);
  const first = React.useRef<api.MiniLaunch | null>(null);
  const state = React.useRef({ declared: [] as string[], granted: [] as string[], denied: [] as string[], name: '', origin: '' });
  const lastRequestAt = React.useRef(0);

  const ask = React.useCallback((req: ConsentRequest) => new Promise<ConsentResult>((resolve) => {
    resolver.current = resolve;
    setConsent(req);
  }), []);
  const answer = (r: ConsentResult) => {
    setConsent(null);
    resolver.current?.(r);
    resolver.current = null;
  };

  const close = React.useCallback(() => router.back(), []);

  React.useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const c = await api.api.miniConsent(id);
        state.current = { declared: c.declared, granted: c.granted, denied: c.denied, name: c.app.name, origin: c.app.origin };
        if (c.pending.length) {
          const r = await ask({ appName: c.app.name, origin: c.app.origin, scopes: c.pending, isUpdate: c.pending.length < c.declared.length });
          if (!r) { if (alive) close(); return; }
          await api.api.miniConsentSave(id, r.allow, r.deny);
        }
        const l = await api.api.miniLaunch(id);
        if (!alive) return;
        recordMiniLaunch(id);
        first.current = l;
        state.current = { ...state.current, declared: l.declared, granted: l.granted, denied: l.denied };
        setInfo({ url: l.url, origin: l.origin });
      } catch {
        if (alive) setError('Приложение недоступно');
      }
    })();
    return () => { alive = false; };
  }, [id, ask, close]);

  const getInit = React.useCallback(async (): Promise<MiniInit> => {
    // Повторный запуск эндпоинта (перезагрузка фрейма) — тоже успешный запуск для «Недавних».
    const l = first.current ?? (await api.api.miniLaunch(id).then((v) => { recordMiniLaunch(id); return v; }));
    first.current = null;
    state.current = { ...state.current, declared: l.declared, granted: l.granted, denied: l.denied };
    return { ticket: l.ticket, declared: l.declared, granted: l.granted, denied: l.denied };
  }, [id]);

  const onCall = React.useCallback(async (method: string, p: Record<string, unknown>): Promise<MiniRpcResult> => {
    try {
      if (method === 'permissions.request') {
        const want = Array.isArray(p.scopes) ? (p.scopes as unknown[]).map(String) : [];
        const s = state.current;
        const missing = want.filter((x) => s.declared.includes(x) && !s.granted.includes(x));
        // Не чаще раза в 3 секунды: приложение не может заваливать пользователя окнами.
        if (missing.length && Date.now() - lastRequestAt.current > 3000) {
          lastRequestAt.current = Date.now();
          const r = await ask({ appName: s.name, origin: s.origin, scopes: missing, isUpdate: false });
          if (r) {
            const res = await api.api.miniConsentSave(id, r.allow, r.deny);
            state.current = { ...s, granted: res.granted, denied: res.denied };
          }
        }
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
        return { ok: false, error: e.code, ...(scope ? { scope } : {}) };
      }
      return { ok: false, error: 'internal_error' };
    }
  }, [id, ask]);

  return (
    <View style={{ flex: 1 }}>
      <View style={{ flex: 1, borderRadius: 16, overflow: 'hidden', backgroundColor: '#000' }}>
        {error ? (
          <Text style={{ color: theme.danger, textAlign: 'center', marginTop: 80 }}>{error}</Text>
        ) : info ? (
          <MiniFrame url={info.url} origin={info.origin} getInit={getInit} onCall={onCall} theme={theme.dark ? 'dark' : 'light'} onClose={close} />
        ) : (
          <ActivityIndicator style={{ marginTop: 80 }} color={theme.accent} />
        )}
      </View>
      <Pressable
        onPress={close}
        accessibilityRole="button"
        accessibilityLabel="Закрыть"
        style={({ pressed }) => ({
          position: 'absolute', top: 10, left: 10, width: 46, height: 46, borderRadius: 23,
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
