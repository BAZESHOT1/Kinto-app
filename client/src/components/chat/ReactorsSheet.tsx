/**
 * «Кто отреагировал»: участники по группам эмодзи (GET .../messages/:id/reactions).
 * Открывается тапом по плашке реакции; своя реакция при этом не переключается
 * (это делают пиккер по долгому нажатию и двойной тап ❤️).
 */
import React from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { MotiView } from 'moti';
import { useTheme } from '../../theme/useTheme';
import { motion } from '../../theme/motion';
import { useReducedMotion } from '../useReducedMotion';
import { useStore } from '../../state/useStore';
import { Avatar } from '../Avatar';
import * as api from '../../data/api';
import { REACTION_STICKER_PREFIX } from '../../data/api';
import { humanError } from '../../data/queries';
import { LottieLoader } from '../lottie/LottieLoader';
import { ReactionGlyph } from './ReactionRow';

function GroupEmoji({ emoji }: { emoji: string }) {
  if (emoji.startsWith(REACTION_STICKER_PREFIX)) return <ReactionGlyph emoji={emoji} playOnce={false} />;
  return (
    <Text style={{ fontSize: 20 }} accessibilityLabel={emoji}>
      {emoji}
    </Text>
  );
}

export function ReactorsSheet({
  visible,
  chatId,
  messageId,
  emoji,
  onClose,
}: {
  visible: boolean;
  chatId: string;
  messageId: string;
  /** Эмодзи, по которому тапнули, — его группа показывается первой. */
  emoji?: string;
  onClose: () => void;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const myUserId = useStore((s) => s.session?.userId ?? '');

  const [groups, setGroups] = React.useState<api.MessageReactorGroup[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<unknown>(null);
  const [reloadTick, setReloadTick] = React.useState(0);

  const open = visible && Boolean(messageId);

  React.useEffect(() => {
    if (!open) return undefined;
    let alive = true;
    setLoading(true);
    setError(null);
    setGroups([]);
    void (async () => {
      try {
        const list = await api.api.messageReactions(chatId, messageId);
        if (!alive) return;
        // Группа, по которой тапнули, — первой; остальные в порядке Hub.
        const ordered = emoji ? [...list].sort((a, b) => (a.emoji === emoji ? -1 : b.emoji === emoji ? 1 : 0)) : list;
        setGroups(ordered);
        setLoading(false);
      } catch (e) {
        if (alive) {
          setError(e);
          setLoading(false);
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [open, chatId, messageId, emoji, reloadTick]);

  const total = groups.reduce((n, g) => n + g.users.length, 0);

  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.root}>
        <Pressable
          style={[StyleSheet.absoluteFill, { backgroundColor: theme.overlay }]}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Закрыть список отреагировавших"
        />
        <MotiView
          from={reduced ? { opacity: 0 } : { opacity: 0, translateY: 46, scale: 0.98 }}
          animate={{ opacity: 1, translateY: 0, scale: 1 }}
          transition={reduced ? { type: 'timing', duration: 0 } : motion.spring}
          style={[styles.sheet, { backgroundColor: theme.surfaceElevated, borderColor: theme.line, ...theme.shadow }]}
        >
          <View style={styles.grabber}>
            <View style={{ width: 38, height: 4, borderRadius: 2, backgroundColor: theme.line }} />
          </View>
          <View style={styles.head}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ color: theme.textPrimary, fontSize: 17, fontWeight: '800' }} numberOfLines={1}>
                Кто отреагировал
              </Text>
              <Text style={{ color: theme.textSecondary, fontSize: 12, marginTop: 1 }} numberOfLines={1}>
                {loading ? 'Загружаем…' : total ? `${total} ${total === 1 ? 'отметка' : 'отметок'}` : 'Отметок пока нет'}
              </Text>
            </View>
            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel="Закрыть"
              hitSlop={8}
              style={({ pressed }) => [styles.close, { backgroundColor: pressed ? theme.surfacePressed : theme.surface }]}
            >
              <Ionicons name="close" size={18} color={theme.textSecondary} />
            </Pressable>
          </View>

          <ScrollView style={styles.list} contentContainerStyle={{ paddingVertical: 6, gap: 14 }} showsVerticalScrollIndicator={false}>
            {loading ? (
              <View style={styles.state}>
                <LottieLoader size={72} />
              </View>
            ) : error ? (
              <View style={styles.state}>
                <Text style={{ color: theme.danger, fontSize: 13, textAlign: 'center' }}>{humanError(error)}</Text>
                <Pressable
                  onPress={() => setReloadTick((t) => t + 1)}
                  accessibilityRole="button"
                  accessibilityLabel="Повторить загрузку"
                  style={({ pressed }) => [styles.retry, { borderColor: theme.line, backgroundColor: pressed ? theme.surfacePressed : theme.surface }]}
                >
                  <Text style={{ color: theme.accent, fontSize: 12.5, fontWeight: '700' }}>Повторить</Text>
                </Pressable>
              </View>
            ) : groups.length === 0 ? (
              <View style={styles.state}>
                <Ionicons name="happy-outline" size={26} color={theme.textDisabled} />
                <Text style={{ color: theme.textSecondary, fontSize: 13.5, fontWeight: '600' }}>Пока никто не отреагировал</Text>
              </View>
            ) : (
              groups.map((group) => (
                <View key={group.emoji}>
                  <View style={styles.groupHead}>
                    <GroupEmoji emoji={group.emoji} />
                    <Text style={{ color: theme.textSecondary, fontSize: 12.5, fontWeight: '700' }}>{group.users.length}</Text>
                  </View>
                  {group.users.map((user) => {
                    const name = user.displayName || user.username || '?';
                    const mine = user.id === myUserId;
                    return (
                      <View
                        key={user.id}
                        style={styles.row}
                        accessibilityLabel={mine ? `${name}, это вы` : name}
                      >
                        <Avatar name={name} size={36} hasModule={false} />
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <Text style={{ color: theme.textPrimary, fontSize: 14.5, fontWeight: '700', flexShrink: 1 }} numberOfLines={1}>
                              {name}
                            </Text>
                            {mine ? (
                              <View style={[styles.youPill, { backgroundColor: theme.accentSoft }]}>
                                <Text style={{ color: theme.accent, fontSize: 10.5, fontWeight: '800' }}>вы</Text>
                              </View>
                            ) : null}
                          </View>
                          {user.username ? (
                            <Text style={{ color: theme.textSecondary, fontSize: 12, marginTop: 1 }} numberOfLines={1}>
                              @{user.username}
                            </Text>
                          ) : null}
                        </View>
                      </View>
                    );
                  })}
                </View>
              ))
            )}
          </ScrollView>
        </MotiView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'flex-end', alignItems: 'center' },
  sheet: {
    width: '100%',
    maxWidth: 560,
    maxHeight: '86%',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderWidth: 1,
    borderBottomWidth: 0,
    paddingHorizontal: 12,
    paddingBottom: Platform.OS === 'ios' ? 22 : 12,
    paddingTop: 6,
  },
  grabber: { alignItems: 'center', paddingVertical: 6 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 2, paddingBottom: 8 },
  close: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  list: { maxHeight: 460, minHeight: 120, marginTop: 4 },
  groupHead: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 4, paddingBottom: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 5, paddingHorizontal: 4 },
  youPill: { borderRadius: 7, paddingHorizontal: 6, paddingVertical: 2 },
  state: { alignItems: 'center', gap: 8, paddingVertical: 26, paddingHorizontal: 18 },
  retry: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 6 },
});
