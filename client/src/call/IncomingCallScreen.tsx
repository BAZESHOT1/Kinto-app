/**
 * Полноэкранный входящий звонок в стиле iOS: размытая аватарка на фоне,
 * имя, тип звонка, «Принять»/«Отклонить» и быстрый ответ сообщением в чат
 * (звонок при этом отклоняется). Если пользователь уже в звонке — «Занято»:
 * принять нельзя, остаётся отклонить или ответить сообщением.
 */
import React from 'react';
import { KeyboardAvoidingView, Platform, Pressable, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { MotiView } from 'moti';
import type { EdgeInsets } from 'react-native-safe-area-context';
import { Avatar } from '../components/Avatar';
import { Glass } from '../components/Glass';
import { PressableScale } from '../components/chat/PressableScale';
import type { Theme } from '../theme/theme';
import type { IncomingCall } from './callStore';
import { sendQuickReply } from '../push/quickReply';
import { CallBackdrop, CallRoundButton } from './CallVisuals';

const PRESETS = ['Не могу говорить', 'Перезвоню'];

export function IncomingCallScreen({
  incoming,
  busy,
  theme,
  insets,
  onAccept,
  onDecline,
}: {
  incoming: IncomingCall;
  /** Уже идёт другой звонок: показываем «Занято», принять нельзя. */
  busy: boolean;
  theme: Theme;
  insets: EdgeInsets;
  onAccept: () => void;
  onDecline: () => void;
}) {
  const [replyOpen, setReplyOpen] = React.useState(false);
  const [text, setText] = React.useState('');
  const [sending, setSending] = React.useState(false);
  const canReply = Boolean(incoming.chatId);

  const send = async (value?: string) => {
    const body = (value ?? text).trim();
    if (!body || sending) return;
    setSending(true);
    try {
      if (incoming.chatId) await sendQuickReply(incoming.chatId, body);
    } finally {
      setSending(false);
      // Отправка могла не удаться (нет сети) — sendQuickReply сохранит текст черновиком,
      // а звонок всё равно отклоняем: держать рингтон из-за сообщения нельзя.
      onDecline();
    }
  };

  return (
    <View style={{ flex: 1 }}>
      <CallBackdrop name={incoming.fromName} theme={theme} dim={0.5} />
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <View style={{ flex: 1, paddingTop: insets.top + 14, paddingBottom: insets.bottom + 18, paddingHorizontal: 24 }}>
          <View style={{ alignItems: 'center', gap: 4 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Ionicons name="lock-closed" size={11} color={theme.textSecondary} />
              <Text style={{ color: theme.textSecondary, fontSize: 12, fontWeight: '700', letterSpacing: 0.4 }}>
                KINTO · {incoming.kind === 'group' ? 'ГРУППОВОЙ ЗВОНОК' : 'ВХОДЯЩИЙ ЗВОНОК'}
              </Text>
            </View>
            {busy ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: theme.dangerSoft, paddingHorizontal: 12, paddingVertical: 5, borderRadius: 999, marginTop: 8 }}>
                <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: theme.danger }} />
                <Text style={{ color: theme.danger, fontSize: 12.5, fontWeight: '800' }}>Занято · вы уже в звонке</Text>
              </View>
            ) : null}
          </View>

          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 14 }}>
            <View style={{ alignItems: 'center', justifyContent: 'center' }}>
              <MotiView
                from={{ scale: 0.9, opacity: 0.45 }}
                animate={{ scale: 1.28, opacity: 0 }}
                transition={{ type: 'timing', duration: 1600, loop: true }}
                style={{ position: 'absolute', width: 150, height: 150, borderRadius: 75, backgroundColor: theme.success }}
              />
              <Avatar name={incoming.fromName} size={128} />
            </View>
            <Text numberOfLines={2} style={{ color: theme.textPrimary, fontSize: 31, fontWeight: '800', textAlign: 'center', letterSpacing: -0.4 }}>
              {incoming.fromName}
            </Text>
            <Text style={{ color: theme.textSecondary, fontSize: 15, fontWeight: '600' }}>
              {incoming.kind === 'group' ? 'Групповой аудиозвонок' : 'Аудиозвонок'}
            </Text>
          </View>

          {replyOpen && canReply ? (
            <Glass
              radius={22}
              priority="high"
              fill={theme.dark ? 'rgba(14,14,22,0.78)' : 'rgba(255,255,255,0.9)'}
              style={{ padding: 12, gap: 10, marginBottom: 14 }}
            >
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TextInput
                  value={text}
                  onChangeText={setText}
                  onSubmitEditing={() => void send()}
                  placeholder="Короткий ответ в чат…"
                  placeholderTextColor={theme.textDisabled}
                  maxLength={200}
                  autoFocus
                  returnKeyType="send"
                  style={{
                    flex: 1,
                    color: theme.textPrimary,
                    fontSize: 15,
                    borderRadius: 14,
                    paddingHorizontal: 12,
                    paddingVertical: 10,
                    backgroundColor: theme.dark ? 'rgba(255,255,255,0.08)' : 'rgba(16,24,40,0.05)',
                  }}
                />
                <PressableScale
                  onPress={() => void send()}
                  disabled={!text.trim() || sending}
                  pressedScale={0.9}
                  accessibilityRole="button"
                  accessibilityLabel="Отправить ответ и отклонить звонок"
                  containerStyle={{ opacity: text.trim() && !sending ? 1 : 0.45 }}
                >
                  <View style={{ width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.accent }}>
                    <Ionicons name="send" size={18} color={theme.onAccent} />
                  </View>
                </PressableScale>
              </View>
              <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
                {PRESETS.map((p) => (
                  <Pressable
                    key={p}
                    onPress={() => void send(p)}
                    accessibilityRole="button"
                    style={{ paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surfaceElevated }}
                  >
                    <Text style={{ color: theme.textPrimary, fontSize: 12.5, fontWeight: '600' }}>{p}</Text>
                  </Pressable>
                ))}
              </View>
            </Glass>
          ) : null}

          <View style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-evenly', paddingTop: 8 }}>
            <View style={{ alignItems: 'center', gap: 8 }}>
              <CallRoundButton icon="call" label="Отклонить" onPress={onDecline} theme={theme} danger size={70} />
              <Text style={{ color: theme.textSecondary, fontSize: 12, fontWeight: '600' }}>Отклонить</Text>
            </View>
            {canReply ? (
              <View style={{ alignItems: 'center', gap: 8 }}>
                <CallRoundButton
                  icon="chatbubble-ellipses"
                  label="Ответить сообщением"
                  onPress={() => setReplyOpen((v) => !v)}
                  theme={theme}
                  active={replyOpen}
                  size={62}
                />
                <Text style={{ color: theme.textSecondary, fontSize: 12, fontWeight: '600' }}>Сообщением</Text>
              </View>
            ) : null}
            <View style={{ alignItems: 'center', gap: 8, opacity: busy ? 0.45 : 1 }}>
              <CallRoundButton
                icon="call"
                label={busy ? 'Занято' : 'Принять'}
                onPress={onAccept}
                disabled={busy}
                theme={theme}
                success
                size={70}
              />
              <Text style={{ color: busy ? theme.textSecondary : theme.success, fontSize: 12, fontWeight: '700' }}>{busy ? 'Занято' : 'Принять'}</Text>
            </View>
          </View>
        </View>
      </KeyboardAvoidingView>
    </View>
  );
}
