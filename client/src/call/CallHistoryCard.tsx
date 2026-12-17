/**
 * Карточка звонка в ленте чата (системное сообщение Hub).
 *
 * Hub пишет в header системного сообщения `event: "call:<direct|group>:<секунды>:<ответили>"`,
 * поэтому направление каждый клиент вычисляет сам: инициатор видит «Исходящий»,
 * остальные — «Входящий» или «Пропущенный». Кнопка «Перезвонить» открывает
 * звонок в текущем чате (если звонок уже идёт — просто разворачивает его).
 */
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { usePathname } from 'expo-router';
import type { ViewMessage } from '../data/messaging';
import { useCallStore } from './callStore';
import { useStore } from '../state/useStore';
import { useTheme } from '../theme/useTheme';
import { fmtCallDuration } from './CallVisuals';

type Parsed = { group: boolean; seconds: number; answered: boolean };

/** Разбирает `call:group:123:1`. Неизвестный формат → null (обычное системное сообщение). */
export function parseCallEvent(event?: string): Parsed | null {
  if (!event || !event.startsWith('call')) return null;
  const [, scope, sec, joined] = event.split(':');
  if (event === 'call') return { group: false, seconds: 0, answered: false };
  if (scope !== 'direct' && scope !== 'group') return null;
  return { group: scope === 'group', seconds: Math.max(0, Number(sec) || 0), answered: joined === '1' };
}

const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

export function CallHistoryCard({ item, info }: { item: ViewMessage; info: Parsed }) {
  const theme = useTheme();
  const pathname = usePathname();
  const chatId = React.useMemo(() => {
    const m = /^\/chat\/([^/?#]+)/.exec(pathname ?? '');
    return m ? decodeURIComponent(m[1]) : '';
  }, [pathname]);

  const missed = !info.group && !item.mine && !info.answered;
  const title = info.group
    ? 'Групповой звонок'
    : missed
      ? 'Пропущенный звонок'
      : item.mine
        ? 'Исходящий звонок'
        : 'Входящий звонок';
  const tone = missed ? theme.danger : info.group ? theme.accent : theme.success;
  const icon: keyof typeof Ionicons.glyphMap = info.group ? 'people' : missed ? 'call-outline' : item.mine ? 'arrow-up' : 'arrow-down';
  // Длительность показываем только у состоявшегося разговора: у неотвеченного
  // секунды — это время гудков, а не разговор.
  const subtitle = [info.answered ? fmtCallDuration(info.seconds) : 'Без ответа', fmtTime(item.createdAt)].join(' · ');

  const callBack = () => {
    if (!chatId) return;
    const store = useCallStore.getState();
    if (store.session) {
      // Не обрываем текущий звонок ради кнопки: просто возвращаем к нему.
      store.setMinimized(false);
      useStore.getState().pushToast({ kind: 'info', message: 'Вы уже в звонке' });
      return;
    }
    store.openCall({
      chatId,
      chatType: info.group ? 'group' : 'direct',
      joinId: '',
      title: info.group ? 'Групповой звонок' : 'Аудиозвонок',
      mesh: false,
    });
  };

  return (
    <View style={{ alignItems: 'center', marginVertical: 4, paddingHorizontal: 12 }}>
      <View
        style={{
          width: '100%',
          maxWidth: 560,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 11,
          paddingVertical: 10,
          paddingHorizontal: 12,
          borderRadius: 18,
          backgroundColor: theme.surfaceElevated,
          borderWidth: 1,
          borderColor: theme.line,
        }}
      >
        <View style={{ width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center', backgroundColor: missed ? theme.dangerSoft : theme.successSoft }}>
          <Ionicons name={icon} size={19} color={tone} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={{ color: tone, fontSize: 14.5, fontWeight: '800' }}>{title}</Text>
          <Text numberOfLines={1} style={{ color: theme.textSecondary, fontSize: 12, marginTop: 1 }}>{subtitle}</Text>
        </View>
        {chatId ? (
          <Pressable
            onPress={callBack}
            accessibilityRole="button"
            accessibilityLabel="Перезвонить"
            style={({ pressed }) => ({
              flexDirection: 'row',
              alignItems: 'center',
              gap: 5,
              paddingHorizontal: 11,
              paddingVertical: 7,
              borderRadius: 999,
              backgroundColor: pressed ? theme.accentSoft : 'transparent',
              borderWidth: 1,
              borderColor: theme.accent,
            })}
          >
            <Ionicons name="call" size={14} color={theme.accent} />
            <Text style={{ color: theme.accent, fontSize: 12.5, fontWeight: '800' }}>Перезвонить</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}
