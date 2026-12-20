/**
 * Глобальное окно модуля: найден / подключается / подключён.
 * Показывается поверх любого экрана приложения.
 */
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { MotiView } from 'moti';
import { useLayoutInsets } from '../theme/useLayoutInsets';
import { useTheme } from '../theme/useTheme';
import { useReducedMotion } from './useReducedMotion';
import { useModuleConnection } from '../modules/ModuleProvider';
import { useStore } from '../state/useStore';
import { LottieLoader } from './lottie/LottieLoader';

export function ModuleAutoBanner() {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const insets = useLayoutInsets();
  const connection = useModuleConnection();
  const notify = useStore((s) => s.moduleNotify);
  const found = connection.autoModule;
  // «Только запросы» — из окон остаются запрос доступа к частному модулю и его отправка.
  const auto = notify === 'off' || (notify === 'requests' && found?.phase !== 'request' && found?.phase !== 'asked') ? null : found;
  const last = React.useRef(auto);
  if (auto) last.current = auto;
  const data = auto ?? last.current;
  const [render, setRender] = React.useState(Boolean(auto));
  React.useEffect(() => {
    if (auto) {
      setRender(true);
      return undefined;
    }
    const timer = setTimeout(() => setRender(false), 240);
    return () => clearTimeout(timer);
  }, [auto]);

  if (!render || !data) return null;

  const connected = data.phase === 'connected';
  const connecting = data.phase === 'connecting';
  const failed = data.phase === 'failed';
  const asked = data.phase === 'asked';
  const request = data.phase === 'request';
  const title = asked ? 'Запрос получен' : request ? 'Отправить запрос на использование частного модуля?' : connected ? 'Модуль подключён' : failed ? 'Не удалось подключить' : connecting ? 'Подключение модуля' : 'Найден модуль Kinto';

  return (
    <MotiView
      pointerEvents="box-none"
      from={reduced ? { opacity: 0 } : { opacity: 0, translateY: -34 }}
      animate={{ opacity: auto ? 1 : 0, translateY: auto ? 0 : -34 }}
      transition={reduced ? { type: 'timing', duration: 0 } : { type: 'timing', duration: 220 }}
      style={{
        position: 'absolute',
        top: insets.top + 8,
        left: 12,
        right: 12,
        zIndex: 300,
        elevation: 30,
      }}
    >
      <View
        style={[
          {
            borderRadius: 16,
            borderWidth: 1,
            borderColor: connected ? theme.success : failed ? theme.danger : theme.glassBorder,
            backgroundColor: theme.surfaceElevated,
            padding: 12,
            gap: 9,
            shadowColor: '#000',
            shadowOpacity: 0.28,
            shadowRadius: 18,
            shadowOffset: { width: 0, height: 8 },
          },
        ]}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <View
            style={{
              width: 38,
              height: 38,
              borderRadius: 12,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: connected ? theme.successSoft : failed ? theme.dangerSoft : theme.accentSoft,
            }}
          >
            {connected ? (
              <Ionicons name="checkmark-circle" size={22} color={theme.success} />
            ) : connecting ? (
              <LottieLoader size={32} />
            ) : failed ? (
              <Ionicons name="alert-circle-outline" size={22} color={theme.danger} />
            ) : (
              <Ionicons name="bluetooth" size={20} color={theme.accent} />
            )}
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ color: theme.textPrimary, fontSize: 14, fontWeight: '800' }} numberOfLines={2}>
              {title}
            </Text>
            <Text style={{ color: theme.textSecondary, fontSize: 12, marginTop: 1 }} numberOfLines={1}>
              {data.name}
              {asked ? ' · подключим, когда владелец разрешит' : data.isMine ? ' · ваш модуль' : data.ask ? ' · нужно разрешение владельца' : ' · не привязан к аккаунту'}
            </Text>
          </View>
        </View>

        {connecting ? (
          <View style={{ gap: 5 }}>
            <View style={{ height: 3, borderRadius: 999, backgroundColor: theme.surfacePressed, overflow: 'hidden' }}>
              <MotiView
                animate={reduced ? { translateX: 0 } : { translateX: [-120, 220] }}
                transition={
                  reduced ? { type: 'timing', duration: 0 } : { loop: true, type: 'timing', duration: 1200 }
                }
                style={{ width: 120, height: 3, borderRadius: 999, backgroundColor: theme.accent }}
              />
            </View>
            <Text style={{ color: theme.textDisabled, fontSize: 11 }}>Устанавливаем связь с модулем…</Text>
          </View>
        ) : null}

        {failed ? (
          <Text style={{ color: theme.danger, fontSize: 11.5, lineHeight: 16 }} numberOfLines={3}>
            {data.error ?? 'Проверьте, что модуль включён и находится рядом.'}
          </Text>
        ) : null}

        {connected || asked ? null : (
          <View style={{ flexDirection: 'row', gap: 8 }}>
            {!connecting ? (
              <Pressable
                onPress={() => void connection.acceptAutoModule()}
                accessibilityRole="button"
                accessibilityLabel={failed ? 'Повторить' : request ? 'Отправить запрос' : 'Подключить модуль'}
                style={({ pressed }) => ({
                  flex: 1,
                  minHeight: 38,
                  borderRadius: 12,
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: theme.accent,
                  opacity: pressed ? 0.85 : 1,
                })}
              >
                <Text style={{ color: theme.onAccent, fontSize: 13, fontWeight: '800' }}>
                  {failed ? 'Повторить' : request ? 'Отправить' : 'Подключить'}
                </Text>
              </Pressable>
            ) : null}
            <Pressable
              onPress={connection.dismissAutoModule}
              accessibilityRole="button"
              accessibilityLabel={connecting ? 'Отменить подключение' : 'Отменить'}
              style={({ pressed }) => ({
                flex: 1,
                minHeight: 38,
                borderRadius: 12,
                alignItems: 'center',
                justifyContent: 'center',
                borderWidth: 1,
                borderColor: theme.line,
                backgroundColor: theme.surfacePressed,
                opacity: pressed ? 0.8 : 1,
              })}
            >
              <Text style={{ color: theme.textPrimary, fontSize: 13, fontWeight: '600' }}>
                {connecting ? 'Отменить подключение' : 'Отменить'}
              </Text>
            </Pressable>
          </View>
        )}
      </View>
    </MotiView>
  );
}
