/**
 * /feed/comments?post=:messageId&chat=:chatId — обсуждение поста внутри «Ленты».
 *
 * Отдельный маршрут, а не страница чата: пост и комментарии остаются в
 * контексте ленты, назад возвращает в /feed. Данные те же (useChannelComments),
 * поэтому счётчики и кэш общие с карточкой поста.
 */
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { ScreenTransition } from '../../../src/components/transitions/ScreenTransition';
import { FeedCommentsScreen } from '../../../src/components/feed/FeedComments';
import { useIsWide } from '../../../src/theme/useIsWide';
import { useTheme } from '../../../src/theme/useTheme';
import { safeBack } from '../../../src/navigation/safeBack';

function FeedCommentsRoute() {
  const theme = useTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ post?: string; chat?: string }>();
  const postId = String(params.post ?? '');
  const chatId = String(params.chat ?? '');

  if (!postId || !chatId) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, padding: 24 }}>
        <Ionicons name="chatbubble-ellipses-outline" size={34} color={theme.textDisabled} />
        <Text style={{ color: theme.textPrimary, fontSize: 16, fontWeight: '700' }}>Обсуждение не найдено</Text>
        <Text style={{ color: theme.textSecondary, fontSize: 13, textAlign: 'center' }}>
          Откройте комментарии из поста в ленте.
        </Text>
        <Pressable
          onPress={() => safeBack(router, '/feed')}
          accessibilityRole="button"
          accessibilityLabel="Назад в ленту"
          style={({ pressed }) => ({
            marginTop: 4,
            borderRadius: 999,
            paddingHorizontal: 14,
            paddingVertical: 7,
            backgroundColor: pressed ? theme.surfacePressed : theme.surface,
            borderWidth: 1,
            borderColor: theme.line,
          })}
        >
          <Text style={{ color: theme.accent, fontSize: 12.5, fontWeight: '700' }}>В ленту</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <FeedCommentsScreen
      key={postId}
      chatId={chatId}
      postId={postId}
      onBack={() => safeBack(router, '/feed')}
      onOpenChat={() => router.navigate(`/chat/${chatId}` as never)}
    />
  );
}

export default function FeedCommentsRouteScreen() {
  const wide = useIsWide();
  return (
    <ScreenTransition kind={wide ? 'pane' : 'slide'} webOnly>
      <FeedCommentsRoute />
    </ScreenTransition>
  );
}
