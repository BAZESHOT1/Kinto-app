/**
 * ErrorBoundary по зонам: падение одного раздела показывает локальный фолбэк,
 * а не чёрный экран на всё приложение. «Повторить» инкрементит внутренний
 * resetKey и перемонтирует поддерево заново (новый ключ у фрагмента), а не
 * просто сбрасывает ошибку — при детерминированном падении прежний вариант
 * зацикливался на том же рендере. Стек — только под «Подробностями».
 * Каждое падение пишется в журнал сбоев (crashLog) и остаётся в консоли
 * (её перехват — appLog).
 */
import React from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useTheme } from '../theme/useTheme';
import { APP_VERSION_LABEL } from '../version';
import { recordCrash } from '../diagnostics/crashLog';

export type ErrorBoundaryZone = 'chats' | 'chat' | 'mini' | 'settings' | 'calls' | 'media' | 'global';

export interface ErrorBoundaryProps {
  children: React.ReactNode;
  zone?: ErrorBoundaryZone;
  compact?: boolean;
}

interface State {
  error: Error | null;
  stack: string;
  resetKey: number;
}

const ZONE_META: Record<ErrorBoundaryZone, { icon: React.ComponentProps<typeof Ionicons>['name']; title: string }> = {
  chats: { icon: 'chatbubbles-outline', title: 'Чаты временно недоступны' },
  chat: { icon: 'chatbubble-ellipses-outline', title: 'Чат временно недоступен' },
  mini: { icon: 'apps-outline', title: 'Мини-приложение недоступно' },
  settings: { icon: 'settings-outline', title: 'Настройки временно недоступны' },
  calls: { icon: 'call-outline', title: 'Звонок временно недоступен' },
  media: { icon: 'image-outline', title: 'Медиа временно недоступно' },
  global: { icon: 'warning-outline', title: 'Что-то пошло не так' },
};

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, State> {
  state: State = { error: null, stack: '', resetKey: 0 };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    this.setState({ stack: info.componentStack || '' });
    recordCrash({
      source: 'boundary',
      zone: this.props.zone ?? 'global',
      error,
      componentStack: info.componentStack || '',
    });
    console.error('[Kinto] render error:', error?.message, error?.stack, info.componentStack);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    // Зоновая граница вокруг стека экранов меняет зону при навигации: если
    // пользователь ушёл из упавшего раздела в другой, фолбэк сбрасываем —
    // иначе карточка «Чат недоступен» висит уже над списком чатов.
    if (this.state.error && prevProps.zone !== this.props.zone) {
      this.setState({ error: null, stack: '' });
    }
  }

  retry = (): void => {
    this.setState((s) => ({ error: null, stack: '', resetKey: s.resetKey + 1 }));
  };

  render(): React.ReactNode {
    if (!this.state.error) {
      // Ключ фрагмента: смена resetKey перемонтирует поддерево целиком.
      return <React.Fragment key={this.state.resetKey}>{this.props.children}</React.Fragment>;
    }
    return (
      <ErrorScreen
        error={this.state.error}
        stack={this.state.stack}
        zone={this.props.zone ?? 'global'}
        compact={this.props.compact}
        onRetry={this.retry}
      />
    );
  }
}

function ErrorScreen({
  error,
  stack,
  zone,
  compact,
  onRetry,
}: {
  error: Error;
  stack: string;
  zone: ErrorBoundaryZone;
  compact?: boolean;
  onRetry: () => void;
}) {
  const theme = useTheme();
  const [showDetails, setShowDetails] = React.useState(false);
  const meta = ZONE_META[zone];
  const isGlobal = zone === 'global';
  const isCalls = zone === 'calls';

  const openChatList = () => {
    try {
      router.replace('/chats' as never);
    } catch {
      /* навигация ещё не поднялась — фолбэк останется, повтор — кнопкой выше */
    }
  };

  const restart = () => {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.location?.reload === 'function') {
      window.location.reload();
      return;
    }
    openChatList();
    onRetry();
  };

  const details = `${error.stack || ''}\n${stack || ''}`.trim().slice(0, 2400);

  return (
    <View
      style={[
        isCalls ? styles.callsRoot : styles.root,
        compact ? styles.rootCompact : null,
        zones(isCalls, compact),
        { backgroundColor: isCalls ? theme.surfaceElevated : theme.background, borderColor: theme.line },
      ]}
    >
      <View
        style={{
          width: compact ? 44 : 64,
          height: compact ? 44 : 64,
          borderRadius: compact ? 22 : 32,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: theme.surface,
          borderWidth: 1,
          borderColor: theme.line,
          marginBottom: compact ? 8 : 14,
        }}
      >
        <Ionicons name={meta.icon} size={compact ? 22 : 30} color={theme.accent} />
      </View>
      <Text style={{ color: theme.textPrimary, fontSize: compact ? 16 : 20, fontWeight: '800', textAlign: 'center' }}>
        {meta.title}
      </Text>
      <Text
        selectable
        style={{
          color: theme.textSecondary,
          fontSize: compact ? 12.5 : 13.5,
          textAlign: 'center',
          marginTop: compact ? 6 : 10,
          lineHeight: compact ? 17 : 19,
          maxWidth: compact ? 320 : 420,
        }}
      >
        {isGlobal
          ? 'Приложение не закрылось. Можно повторить или перезапустить — сообщения и настройки не пострадают.'
          : 'Раздел временно недоступен. Попробуйте повторить — остальные разделы продолжат работать.'}
      </Text>
      {!compact ? (
        <Text style={{ color: theme.textDisabled, fontSize: 10.5, marginTop: 8 }}>{APP_VERSION_LABEL}</Text>
      ) : null}
      <View style={styles.actions}>
        <Pressable
          onPress={onRetry}
          accessibilityRole="button"
          accessibilityLabel="Повторить"
          style={({ pressed }) => ({
            paddingHorizontal: 22,
            paddingVertical: compact ? 10 : 12,
            borderRadius: 999,
            backgroundColor: theme.accent,
            opacity: pressed ? 0.85 : 1,
          })}
        >
          <Text style={{ color: theme.onAccent, fontSize: 14, fontWeight: '700' }}>Повторить</Text>
        </Pressable>
        {zone === 'chat' ? (
          <Pressable
            onPress={openChatList}
            accessibilityRole="button"
            accessibilityLabel="Открыть список чатов"
            style={({ pressed }) => ({
              paddingHorizontal: 18,
              paddingVertical: compact ? 10 : 12,
              borderRadius: 999,
              backgroundColor: theme.surface,
              borderWidth: 1,
              borderColor: theme.line,
              opacity: pressed ? 0.85 : 1,
            })}
          >
            <Text style={{ color: theme.textPrimary, fontSize: 14, fontWeight: '700' }}>Открыть список чатов</Text>
          </Pressable>
        ) : null}
        {isGlobal ? (
          <Pressable
            onPress={restart}
            accessibilityRole="button"
            accessibilityLabel="Перезапустить"
            style={({ pressed }) => ({
              paddingHorizontal: 18,
              paddingVertical: compact ? 10 : 12,
              borderRadius: 999,
              backgroundColor: theme.surface,
              borderWidth: 1,
              borderColor: theme.line,
              opacity: pressed ? 0.85 : 1,
            })}
          >
            <Text style={{ color: theme.textPrimary, fontSize: 14, fontWeight: '700' }}>Перезапустить</Text>
          </Pressable>
        ) : null}
      </View>
      {details ? (
        <>
          <Pressable
            onPress={() => setShowDetails((v) => !v)}
            accessibilityRole="button"
            accessibilityLabel={showDetails ? 'Скрыть подробности' : 'Показать подробности'}
            hitSlop={8}
            style={{ marginTop: compact ? 10 : 14, paddingVertical: 6 }}
          >
            <Text style={{ color: theme.textSecondary, fontSize: 12.5, fontWeight: '600' }}>
              {showDetails ? 'Скрыть подробности' : 'Подробности'}
            </Text>
          </Pressable>
          {showDetails ? (
            <Text
              selectable
              style={{
                color: theme.textDisabled,
                fontSize: 10,
                lineHeight: 14,
                textAlign: 'left',
                marginTop: 4,
                maxWidth: compact ? 340 : 560,
              }}
            >
              {error.message || 'Неизвестная ошибка'}
              {'\n'}
              {details}
            </Text>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

function zones(isCalls: boolean, compact?: boolean) {
  if (isCalls) return compact ? styles.callsCompact : styles.callsFull;
  return null;
}

const styles = StyleSheet.create({
  root: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28 },
  rootCompact: { padding: 16 },
  // Звонок — оверлей поверх всего: карточка плавает сверху, а не занимает экран.
  callsRoot: {
    position: 'absolute',
    top: 12,
    left: 12,
    right: 12,
    zIndex: 9999,
    elevation: 9999,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  callsCompact: { padding: 14 },
  callsFull: { padding: 24 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 10, marginTop: 18 },
});
