/**
 * Входящий аудиозвонок: полноэкранный экран поверх любого экрана, вибрация и рингтон,
 * «Принять» / «Отклонить» и быстрый ответ сообщением (текст уходит в чат, звонок отклоняется).
 * Если пользователь уже в звонке — состояние «Занято»: принять нельзя.
 *
 * Принятие открывает глобальный CallHost напрямую: промежуточный модальный маршрут
 * на iOS оставлял невидимый слой, перекрывавший кнопки.
 */
import React from 'react';
import { Platform, Vibration, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useShellMetrics } from './AppShell';
import { useTheme } from '../theme/useTheme';
import { useCallStore } from '../call/callStore';
import { api } from '../data/api';
import { startLoop, stopLoop } from '../call/callSounds';
import { IncomingCallScreen } from '../call/IncomingCallScreen';

const RING_TIMEOUT_MS = 45_000;

export function IncomingCallOverlay() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const shell = useShellMetrics();
  const incoming = useCallStore((s) => s.incoming);
  const setIncoming = useCallStore((s) => s.setIncoming);
  const inCall = useCallStore((s) => Boolean(s.session) || Boolean(s.activeCallId));

  React.useEffect(() => {
    if (!incoming) return undefined;
    if (Platform.OS !== 'web') Vibration.vibrate([0, 600, 500], true);
    startLoop('ring');
    const timer = setTimeout(() => setIncoming(null), RING_TIMEOUT_MS);
    return () => {
      clearTimeout(timer);
      stopLoop('ring');
      if (Platform.OS !== 'web') Vibration.cancel();
    };
  }, [incoming, setIncoming]);

  if (!incoming) return null;

  const accept = () => {
    if (inCall) return;
    const call = incoming;
    setIncoming(null);
    useCallStore.getState().openCall({ chatId: call.chatId ?? '', chatType: call.kind ?? '', joinId: call.callId, title: call.fromName, mesh: false });
  };

  const decline = () => {
    const call = incoming;
    setIncoming(null);
    // Отклонение знает сервер: у прямого звонка он сразу завершается у звонящего,
    // у группового просто помечаем выход (владельца звонка это не трогает).
    if (call) void api.callEnd(call.callId).catch(() => undefined);
  };

  return (
    // Отрицательные отступы оболочки: входящий звонок занимает весь экран,
    // а не только контентную колонку с полями AppShell.
    <View
      style={{
        position: 'absolute',
        top: -shell.paddingTop,
        left: -shell.paddingLeft,
        right: -shell.paddingRight,
        bottom: 0,
        zIndex: 10000,
        elevation: 10000,
      }}
    >
      <IncomingCallScreen
        incoming={incoming}
        busy={inCall}
        theme={theme}
        insets={insets}
        onAccept={accept}
        onDecline={decline}
      />
    </View>
  );
}
