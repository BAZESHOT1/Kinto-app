/**
 * /chat/:id/comments?post=:messageId — обсуждение под постом канала.
 *
 * На телефоне это полноценная страница (push из ленты), на широком экране —
 * та же страница в основной колонке: список чатов остаётся слева через
 * split-layout (app/(app)/_layout), как у /chat/:id/info. Плавающего шита нет:
 * пост закреплён сверху, комментарии читаются и пишутся на всей площади.
 */
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScreenTransition } from '../../../../src/components/transitions/ScreenTransition';
import { CommentsScreen } from '../../../../src/components/chat/CommentsSheet';
import { useIsWide } from '../../../../src/theme/useIsWide';
import { useTheme } from '../../../../src/theme/useTheme';
import { safeBack } from '../../../../src/navigation/safeBack';
import { Ionicons } from '@expo/vector-icons';

function CommentsRoute() {
  const theme = useTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string; post?: string }>();
  const chatId = String(params.id ?? '');
  const postId = String(params.post ?? '');

  if (!chatId || !postId) {
    return (
      <View
        style={{
          flex: 1,
          alignItems: 'center',
          justifyContent: 'center',
          gap: 10,
          padding: 24,
        }}
      >
        <Ionicons name="chatbubble-ellipses-outline" size={34} color={theme.textDisabled} />
        <Text style={{ color: theme.textPrimary, fontSize: 16, fontWeight: '700' }}>Обсуждение не найдено</Text>
        <Text style={{ color: theme.textSecondary, fontSize: 13, textAlign: 'center' }}>
          Откройте комментарии из поста канала.
        </Text>
        <Pressable
          onPress={() => safeBack(router, '/chats')}
          accessibilityRole="button"
          accessibilityLabel="Назад к чатам"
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
          <Text style={{ color: theme.accent, fontSize: 12.5, fontWeight: '700' }}>К чатам</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <CommentsScreen
      key={postId}
      chatId={chatId}
      postId={postId}
      onBack={() => safeBack(router, `/chat/${chatId}`)}
      onOpenChat={() => router.navigate(`/chat/${chatId}` as never)}
    />
  );
}

export default function CommentsRouteScreen() {
  const wide = useIsWide();
  return (
    <ScreenTransition kind={wide ? 'pane' : 'slide'} webOnly>
      <CommentsRoute />
    </ScreenTransition>
  );
}
