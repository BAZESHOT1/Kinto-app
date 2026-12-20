/**
 * История правок одного сообщения (только автору: endpoint Hub это проверяет).
 *
 * Снимки предыдущих версий приходят непрозрачными (prev_header + inline/object
 * + nonce) и расшифровываются здесь тем же путём, что и обычные сообщения:
 * синтетический Envelope → decryptEnvelopeAuto (server-ключ по keyVersion из
 * prev_header либо E2E-ключ устройства). Hub содержимого не видит ни в одном
 * из режимов шифрования.
 *
 * v1 — только текст: версии с медиа показываем заглушкой «Медиа» (с подписью,
 * если она была), openMessageFile для них сознательно не используем.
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
import * as api from '../../data/api';
import { humanError } from '../../data/queries';
import { decryptEnvelopeAuto } from '../../data/messaging';
import { formatSentAt } from './MessageActionSheet';
import { LottieLoader } from '../lottie/LottieLoader';

interface DecryptedVersion {
  text: string;
  media: boolean;
  failed: boolean;
}

function parseHeader(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value) as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function HistorySheet({
  visible,
  chatId,
  messageId,
  currentText,
  currentKind,
  encryption,
  onClose,
}: {
  visible: boolean;
  chatId: string;
  messageId: string;
  /** Текст текущей версии (уже расшифрован пузырём). */
  currentText?: string;
  currentKind?: string;
  encryption?: 'server' | 'e2e';
  onClose: () => void;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const myUsername = useStore((s) => s.session?.username ?? '');
  const myUserId = useStore((s) => s.session?.userId ?? '');

  const [versions, setVersions] = React.useState<api.MessageEditVersion[]>([]);
  const [decrypted, setDecrypted] = React.useState<Record<string, DecryptedVersion>>({});
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<unknown>(null);
  const [reloadTick, setReloadTick] = React.useState(0);

  const open = visible && Boolean(messageId);

  async function decryptVersion(v: api.MessageEditVersion): Promise<DecryptedVersion> {
    const header = parseHeader(v.header);
    const env: api.Envelope = {
      id: messageId,
      seq: 0,
      chatId,
      kind: v.kind === 'media' ? 'media' : 'text',
      objectId: v.objectId ?? null,
      ...(v.inlineB64 ? { envelopeB64: v.inlineB64 } : {}),
      nonce: v.nonce || (typeof header.nonce === 'string' ? header.nonce : ''),
      header: v.header,
      scheme: v.scheme,
      keyVersion: v.keyVersion ?? undefined,
      createdAt: v.createdAt,
      senderUserId: myUserId,
      senderUsername: myUsername,
      senderDeviceId: '',
      replyTo: null,
    };
    const chatStub = { id: chatId, encryption: encryption === 'e2e' ? 'e2e' : 'server' } as unknown as api.Chat;
    const vm = await decryptEnvelopeAuto(env, chatStub, myUsername);
    const media = Boolean(vm.file || (vm.files && vm.files.length > 0));
    if (vm.failed) return { text: '', media, failed: true };
    return { text: media ? vm.caption ?? 'Медиа' : vm.text ?? '', media, failed: false };
  }

  React.useEffect(() => {
    if (!open) return undefined;
    let alive = true;
    setLoading(true);
    setError(null);
    setVersions([]);
    setDecrypted({});
    void (async () => {
      try {
        const list = await api.api.messageEdits(chatId, messageId);
        if (!alive) return;
        setVersions(list);
        setLoading(false);
        const entries = await Promise.all(
          list.map(async (v) => {
            try {
              return [v.id, await decryptVersion(v)] as const;
            } catch {
              return [v.id, { text: '', media: false, failed: true }] as const;
            }
          }),
        );
        if (alive) setDecrypted(Object.fromEntries(entries));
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
    // decryptVersion берёт актуальные myUsername/myUserId/encryption из замыкания открытия.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, chatId, messageId, reloadTick]);

  const currentBody = currentText && currentText.trim() ? currentText : currentKind === 'media' ? 'Медиа' : '…';

  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.root}>
        <Pressable
          style={[StyleSheet.absoluteFill, { backgroundColor: theme.overlay }]}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Закрыть историю изменений"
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
                История изменений
              </Text>
              <Text style={{ color: theme.textSecondary, fontSize: 12, marginTop: 1 }} numberOfLines={1}>
                Предыдущие версии видны только вам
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

          <ScrollView style={styles.list} contentContainerStyle={{ paddingVertical: 6, gap: 8 }} showsVerticalScrollIndicator={false}>
            {/* Текущая версия — всегда сверху и подсвечена. */}
            <View
              style={[styles.version, { backgroundColor: theme.accentSoft, borderColor: theme.accent }]}
              accessibilityLabel={`Текущая версия: ${currentBody}`}
            >
              <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '700' }}>Текущая версия</Text>
              <Text style={{ color: theme.textPrimary, fontSize: 14.5, lineHeight: 20, marginTop: 3 }}>{currentBody}</Text>
            </View>

            {loading ? (
              <View style={styles.state}>
                <LottieLoader size={56} />
                <Text style={{ color: theme.textSecondary, fontSize: 13 }}>Загружаем версии…</Text>
              </View>
            ) : error ? (
              <View style={styles.state}>
                <Text style={{ color: theme.danger, fontSize: 13, textAlign: 'center' }}>{humanError(error)}</Text>
                <Pressable
                  onPress={() => setReloadTick((t) => t + 1)}
                  accessibilityRole="button"
                  accessibilityLabel="Повторить загрузку истории"
                  style={({ pressed }) => [styles.retry, { borderColor: theme.line, backgroundColor: pressed ? theme.surfacePressed : theme.surface }]}
                >
                  <Text style={{ color: theme.accent, fontSize: 12.5, fontWeight: '700' }}>Повторить</Text>
                </Pressable>
              </View>
            ) : versions.length === 0 ? (
              <View style={styles.state}>
                <Ionicons name="time-outline" size={26} color={theme.textDisabled} />
                <Text style={{ color: theme.textSecondary, fontSize: 13.5, fontWeight: '600' }}>Правок пока нет</Text>
                <Text style={{ color: theme.textDisabled, fontSize: 12, textAlign: 'center' }}>
                  История хранится для правок, сделанных после её появления.
                </Text>
              </View>
            ) : (
              versions.map((v) => {
                const dec = decrypted[v.id];
                const body = !dec ? 'Расшифровываем…' : dec.failed ? 'Не удалось расшифровать версию' : dec.text || '…';
                return (
                  <View
                    key={v.id}
                    style={[styles.version, { backgroundColor: theme.surface, borderColor: theme.line }]}
                    accessibilityLabel={`Версия, заменена ${formatSentAt(v.createdAt)}: ${body}`}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      {dec?.media ? <Ionicons name="image-outline" size={13} color={theme.textSecondary} /> : null}
                      <Text style={{ color: theme.textSecondary, fontSize: 12, fontWeight: '700' }}>
                        {`Изменено ${formatSentAt(v.createdAt)}`}
                      </Text>
                    </View>
                    <Text style={{ color: dec?.failed ? theme.textSecondary : theme.textPrimary, fontSize: 14.5, lineHeight: 20, marginTop: 3 }}>
                      {body}
                    </Text>
                  </View>
                );
              })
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
  list: { maxHeight: 480, minHeight: 120, marginTop: 4 },
  version: { borderRadius: 14, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 10 },
  state: { alignItems: 'center', gap: 8, paddingVertical: 26, paddingHorizontal: 18 },
  retry: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 6 },
});
