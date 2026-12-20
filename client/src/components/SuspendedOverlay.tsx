/**
 * Аккаунт заблокирован администрацией: всё приложение размыто, по центру — сообщение.
 * Доступны два действия: выйти из аккаунта и написать в поддержку. Чат поддержки — единственное, что работает
 * у заблокированного пользователя (Hub пропускает только его маршруты): он открывается поверх размытого приложения.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useQueryClient } from '@tanstack/react-query';
import { useStore } from '../state/useStore';
import { useTheme } from '../theme/useTheme';
import { Glass } from './Glass';
import { LottieLoader } from './lottie/LottieLoader';
import * as api from '../data/api';
import { ShellMetricsContext, type ShellMetrics } from './AppShell';
import { useLayoutInsets } from '../theme/useLayoutInsets';

// Экран чата подключаем лениво: он сам импортирует оболочку, а оболочка — этот оверлей.
const SupportChatScreen = React.lazy(() =>
  import('../../app/(app)/chat/[id]').then((m) => ({ default: m.ChatScreen })),
);

export function SuspendedOverlay() {
  const theme = useTheme();
  const qc = useQueryClient();
  const me = useStore((s) => s.me);
  const flagged = useStore((s) => (s as unknown as { accountSuspended?: boolean }).accountSuspended);
  const [busy, setBusy] = React.useState(false);
  const [supportId, setSupportId] = React.useState<string | null>(null);
  const [supportOpen, setSupportOpen] = React.useState(false);
  const [supportErr, setSupportErr] = React.useState('');
  const insets = useLayoutInsets();
  const embedded = React.useMemo<ShellMetrics>(
    () => ({ insets: { ...insets, top: 0, left: 0 }, wide: false, paddingLeft: 0, paddingRight: 0, paddingTop: 0, rightPaneWidth: 0 }),
    [insets],
  );
  const suspended = me?.accountStatus === 'suspended' || Boolean(flagged);
  if (!suspended) return null;

  async function openSupport() {
    setSupportErr('');
    setSupportOpen(true);
    if (supportId) return;
    try {
      const chat = await api.api.supportChat();
      setSupportId(chat.id);
    } catch {
      setSupportErr('Не удалось открыть чат поддержки. Попробуйте позже.');
    }
  }

  async function signOut() {
    setBusy(true);
    try {
      const { logout } = await import('../data/auth');
      await logout();
      qc.clear();
      useStore.setState({ accountSuspended: false } as never);
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={[StyleSheet.absoluteFill, { zIndex: 1000, elevation: 1000 }]}>
      <Glass radius={0} borderWidth={0} intensity={70} fill={theme.dark ? 'rgba(0,0,0,0.55)' : 'rgba(255,255,255,0.55)'} style={StyleSheet.absoluteFill}>
        {supportOpen ? (
          <View style={{ flex: 1, padding: 12, gap: 8 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Pressable onPress={() => setSupportOpen(false)} accessibilityRole="button" accessibilityLabel="Назад" hitSlop={8}>
                <Text style={{ color: theme.accent, fontSize: 16, fontWeight: '700' }}>Назад</Text>
              </Pressable>
              <Pressable onPress={() => void signOut()} disabled={busy} accessibilityRole="button" accessibilityLabel="Выйти из аккаунта" hitSlop={8}>
                <Text style={{ color: theme.danger, fontSize: 16, fontWeight: '700' }}>Выйти</Text>
              </Pressable>
            </View>
            <View style={{ flex: 1, borderRadius: 20, overflow: 'hidden', backgroundColor: theme.background, borderWidth: 1, borderColor: theme.line }}>
              {supportId ? (
                <ShellMetricsContext.Provider value={embedded}>
                  <React.Suspense fallback={<View style={{ marginTop: 40, alignItems: 'center' }}><LottieLoader size={84} /></View>}>
                    <SupportChatScreen forcedId={supportId} />
                  </React.Suspense>
                </ShellMetricsContext.Provider>
              ) : supportErr ? (
                <Text style={{ color: theme.danger, padding: 20, textAlign: 'center' }}>{supportErr}</Text>
              ) : (
                <View style={{ marginTop: 40, alignItems: 'center' }}><LottieLoader size={84} /></View>
              )}
            </View>
          </View>
        ) : (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 }}>
          <View style={{ width: '100%', maxWidth: 420, alignItems: 'center', gap: 14, padding: 24, borderRadius: 26, backgroundColor: theme.surfaceElevated, borderWidth: 1, borderColor: theme.line }}>
            <View style={{ width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.dangerSoft }}>
              <Ionicons name="lock-closed" size={30} color={theme.danger} />
            </View>
            <Text style={{ color: theme.textPrimary, fontSize: 20, fontWeight: '800', textAlign: 'center' }}>
              Аккаунт заблокирован администрацией сайта
            </Text>
            <Text style={{ color: theme.textSecondary, fontSize: 14, textAlign: 'center', lineHeight: 20 }}>
              Пользоваться аккаунтом нельзя. Если считаете, что это ошибка, свяжитесь с поддержкой.
            </Text>
            <Pressable
              onPress={() => void openSupport()}
              accessibilityRole="button"
              accessibilityLabel="Написать в поддержку"
              style={({ pressed }) => ({ marginTop: 6, alignSelf: 'stretch', paddingVertical: 14, borderRadius: 16, alignItems: 'center', backgroundColor: theme.accent, opacity: pressed ? 0.85 : 1 })}
            >
              <Text style={{ color: theme.onAccent, fontSize: 16, fontWeight: '800' }}>Написать в поддержку</Text>
            </Pressable>
            <Pressable
              onPress={() => void signOut()}
              disabled={busy}
              accessibilityRole="button"
              style={({ pressed }) => ({ marginTop: 0, alignSelf: 'stretch', paddingVertical: 14, borderRadius: 16, alignItems: 'center', backgroundColor: theme.danger, opacity: pressed ? 0.85 : 1 })}
            >
              {busy ? <LottieLoader size={22} color="#fff" mutedColor="rgba(255,255,255,0.55)" /> : <Text style={{ color: '#fff', fontSize: 16, fontWeight: '800' }}>Выйти из аккаунта</Text>}
            </Pressable>
          </View>
        </View>
        )}
      </Glass>
    </View>
  );
}
