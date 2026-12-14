import React from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useTheme } from '../../src/theme/useTheme';
import { EmptyState } from '../../src/components/EmptyState';
import { useCreateChat, useUserProfile } from '../../src/data/queries';
import { setPendingBotStart } from '../../src/data/botStart';
import * as api from '../../src/data/api';

/**
 * Диплинк бота: /bot/<username>?start=<payload>&startapp=<param>.
 * - startapp + привязанное мини → запуск мини с startParam;
 * - start (или startapp без мини) → прямой чат + pending payload для кнопки «Запустить»;
 * - без параметров → профиль бота.
 * Тот же роут работает веб-адресом https://kintoapp.xyz/bot/<username>.
 */
function one(v: string | string[] | undefined): string | undefined {
  const s = (Array.isArray(v) ? v[0] : v)?.trim();
  return s ? s : undefined;
}

export default function BotDeepLinkScreen() {
  const theme = useTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ username: string; start?: string | string[]; startapp?: string | string[]; start_param?: string | string[] }>();
  const username = String(params.username ?? '').trim();
  const start = one(params.start);
  const startapp = one(params.startapp) ?? one(params.start_param);
  const profileQuery = useUserProfile(username || null);
  const profile = profileQuery.data;
  const createChat = useCreateChat();
  const actedRef = React.useRef('');
  const [chatError, setChatError] = React.useState('');

  React.useEffect(() => {
    if (!profile) return;
    const actionKey = `${username}|${start ?? ''}|${startapp ?? ''}`;
    if (actedRef.current === actionKey) return;
    actedRef.current = actionKey;

    const miniId = api.botMiniAppIdOf(profile);
    if (startapp && miniId) {
      router.replace({ pathname: '/mini-app', params: { id: miniId, startParam: startapp } } as never);
      return;
    }
    const payload = start ?? startapp;
    if (payload) {
      void (async () => {
        try {
          const chat = await createChat.mutateAsync({ type: 'direct', username: profile.username });
          if (profile.userId) await setPendingBotStart(profile.userId, payload);
          router.replace(`/chat/${chat.id}` as never);
        } catch {
          actedRef.current = '';
          setChatError('Не удалось открыть чат с ботом. Проверьте соединение и попробуйте снова.');
        }
      })();
      return;
    }
    router.replace(`/user/${profile.username}` as never);
  }, [profile, start, startapp, username, createChat, router]);

  if (profileQuery.isError && !profile) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.background, justifyContent: 'center' }}>
        <EmptyState
          title="Бот не найден"
          subtitle="Возможно, username изменился или аккаунт удалён. Войдите в Kinto и проверьте ссылку."
          actionLabel="На главную"
          onAction={() => router.replace('/' as never)}
        />
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: theme.background, alignItems: 'center', justifyContent: 'center', gap: 14, padding: 24 }}>
      <ActivityIndicator color={theme.accent} />
      <Text style={{ color: theme.textSecondary, fontSize: 14 }}>
        {chatError || `Открываем @${username}…`}
      </Text>
    </View>
  );
}
