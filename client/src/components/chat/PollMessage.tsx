/**
 * Опрос в пузыре сообщения (kind='poll') и композер создания.
 *
 * Метаданные берутся из header.poll (ViewMessage.poll): вопрос дублируется в
 * text сообщения, результаты подмешивает Hub в header.poll.results.
 * Голосование: одинарный выбор — тап сразу revote; множественный — тап
 * переключает вариант и сразу отправляет актуальный набор (Hub требует ≥1,
 * поэтому снять единственный выбранный вариант нельзя). После голоса/закрытия
 * показываем пол­осы с процентами; закрытый опрос заморожен.
 */
import React from 'react';
import { Animated, Modal, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useQueryClient } from '@tanstack/react-query';
import * as api from '../../data/api';
import type { PollHeader, PollResults } from '../../data/api';
import type { ViewMessage } from '../../data/messaging';
import { humanError } from '../../data/queries';
import { useTheme } from '../../theme/useTheme';
import { useReducedMotion } from '../useReducedMotion';
import { useStore } from '../../state/useStore';

export interface PollDraft {
  question: string;
  options: string[];
  multiple: boolean;
  anonymous: boolean;
}

function votesWord(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return 'голос';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'голоса';
  return 'голосов';
}

/** Понятный текст ошибок опроса (Hub отдаёт машинные коды). */
export function pollErrorText(err: unknown): string {
  if (err instanceof api.ApiError) {
    switch (err.code) {
      case 'poll_closed': return 'Опрос уже завершён.';
      case 'poll_direct_unsupported': return 'Опросы доступны только в группах и каналах.';
      case 'poll_e2e_unsupported': return 'Опросы недоступны в секретных чатах.';
      case 'not_poll_author': return 'Завершить опрос может автор или администратор чата.';
      case 'poll_origin_gone': return 'Оригинальный опрос больше недоступен.';
      case 'invalid_choices': return 'Выберите корректный вариант.';
      case 'not_a_member': return 'Нужно быть участником чата с оригинальным опросом.';
      case 'no_publish_permission': return 'Нет права публиковать в этом канале.';
      case 'member_muted': return 'Вы заглушены в этом чате.';
      case 'slowmode': return 'Слишком часто: подождите немного.';
      case 'chat_blocked': return 'Чат заблокирован.';
      case 'forward_kind_unsupported': return 'Этот тип сообщений пересылать нельзя.';
      default: break;
    }
  }
  return humanError(err);
}

/**
 * Полосы опросов анимируются 0→pct только при ПЕРВОМ показе за сессию
 * (module Set по ключу poll+option). При ремаунте от рециклинга списка
 * (скролл вверх/вниз) ширина выставляется сразу — без «проигрывания» заново.
 * Изменение pct после первого монтирования (новый голос) по-прежнему анимируется.
 */
const animatedPollBars = new Set<string>();

function PollBar({ pct, selected, track, fill, barKey }: { pct: number; selected: boolean; track: string; fill: string; barKey?: string }) {
  const reduced = useReducedMotion();
  const seenBefore = barKey ? animatedPollBars.has(barKey) : false;
  const width = React.useRef(new Animated.Value(reduced || seenBefore ? pct : 0)).current;
  const mountedRef = React.useRef(false);
  React.useEffect(() => {
    const firstMount = !mountedRef.current;
    mountedRef.current = true;
    if (barKey) {
      if (animatedPollBars.size > 1000) animatedPollBars.clear();
      animatedPollBars.add(barKey);
    }
    if (reduced) {
      width.setValue(pct);
      return;
    }
    if (firstMount && seenBefore) {
      width.setValue(pct);
      return;
    }
    // Нативный драйвер: ниже анимируется только transform.scaleX, не width.
    Animated.timing(width, { toValue: pct, duration: 450, useNativeDriver: true }).start();
  }, [pct, reduced, width, barKey, seenBefore]);
  return (
    <View pointerEvents="none" style={[styles.barTrack, { backgroundColor: track }]}>
      <Animated.View
        style={[
          styles.barFill,
          {
            backgroundColor: fill,
            opacity: selected ? 0.55 : 0.32,
            width: '100%',
            transformOrigin: 'left',
            transform: [{ scaleX: width.interpolate({ inputRange: [0, 100], outputRange: [0, 1] }) }],
          },
        ]}
      />
    </View>
  );
}

export function PollMessage({
  item,
  chatId,
  overlay = false,
}: {
  item: ViewMessage;
  chatId?: string;
  overlay?: boolean;
}) {
  const theme = useTheme();
  const qc = useQueryClient();
  const poll: PollHeader | undefined = item.poll;
  const results = poll?.results;
  const counts = results?.counts ?? [];
  const voters = results?.voters ?? 0;
  const serverChoices = results?.myChoices ?? null;
  const closed = Boolean(poll?.closed || results?.closed);
  const mine = item.mine;
  const activeChat = useStore((s) => s.activeChat);
  // Пересланный опрос живёт статистикой оригинала: свои права зритель
  // получает с Hub (canManage/canVote) при перечитывании header.poll.
  const forwarded = Boolean(poll?.origin);
  const chatAdmin = Boolean(
    !forwarded && activeChat && activeChat.id === chatId && (activeChat.myRole === 'owner' || activeChat.myRole === 'admin'),
  );
  // Автор опроса или админ/владелец чата-оригинала могут завершить опрос.
  const canManage = mine || Boolean(poll?.canManage) || chatAdmin;
  // Голосовать в пересланном опросе можно только будучи участником оригинала.
  const canVote = !forwarded || poll?.canVote === true;

  const [localChoices, setLocalChoices] = React.useState<number[] | null>(serverChoices);
  const serverKey = serverChoices ? serverChoices.join(',') : '';
  const prevServerKey = React.useRef(serverKey);
  React.useEffect(() => {
    if (prevServerKey.current !== serverKey) {
      prevServerKey.current = serverKey;
      setLocalChoices(serverChoices);
    }
  }, [serverKey, serverChoices]);

  const [voting, setVoting] = React.useState(false);
  const [closing, setClosing] = React.useState(false);
  const queueRef = React.useRef<Promise<void>>(Promise.resolve());
  const revertRef = React.useRef<number[] | null>(serverChoices);
  React.useEffect(() => {
    revertRef.current = serverChoices;
  }, [serverChoices]);

  const patchPoll = React.useCallback(
    (next: PollResults) => {
      if (!chatId) return;
      qc.setQueryData<ViewMessage[]>(['messages', chatId], (prev) =>
        Array.isArray(prev)
          ? prev.map((m) => (m.id === item.id && m.poll ? { ...m, poll: { ...m.poll, closed: next.closed, results: next } } : m))
          : prev,
      );
    },
    [chatId, item.id, qc],
  );

  const toastError = React.useCallback((e: unknown, fallback: string) => {
    useStore.getState().pushToast({ kind: 'error', message: pollErrorText(e) || fallback });
  }, []);

  const enqueueVote = React.useCallback(
    (choices: number[]) => {
      if (!chatId) return;
      queueRef.current = queueRef.current.then(async () => {
        setVoting(true);
        try {
          const next = await api.api.votePoll(chatId, item.id, choices);
          patchPoll(next);
          setLocalChoices(next.myChoices);
        } catch (e) {
          setLocalChoices(revertRef.current);
          toastError(e, 'Не удалось проголосовать');
        } finally {
          setVoting(false);
        }
      });
    },
    [chatId, item.id, patchPoll, toastError],
  );

  const closePoll = React.useCallback(async () => {
    if (!chatId || closing) return;
    setClosing(true);
    try {
      const next = await api.api.closePoll(chatId, item.id);
      patchPoll({ ...next, closed: true });
    } catch (e) {
      toastError(e, 'Не удалось завершить опрос');
    } finally {
      setClosing(false);
    }
  }, [chatId, closing, item.id, patchPoll, toastError]);

  if (!poll || !poll.options.length) {
    // Поверхность без header.poll (старые mesh-конверты): показываем хотя бы вопрос.
    return <Text style={{ color: mine && !theme.dark ? theme.onAccent : theme.textPrimary, fontSize: 15.5, lineHeight: 21 }}>{item.text ?? '📊 Опрос'}</Text>;
  }

  const selected = new Set(localChoices ?? serverChoices ?? []);
  const hasVoted = selected.size > 0;
  // Проценты скрыты до голосования, кроме автора/админа. У пересланной
  // копии без права голоса (зритель вне чата-оригинала) показываем статистику:
  // проголосовать он всё равно не сможет.
  const showResults = closed || hasVoted || canManage || (forwarded && !canVote);
  const votingDisabled = closed || overlay || !chatId || item.pending || item.id.startsWith('loc-') || !canVote;
  const onMineLight = mine && !theme.dark;
  const primary = onMineLight ? theme.onAccent : theme.textPrimary;
  const secondary = onMineLight ? 'rgba(26,18,6,0.68)' : theme.dark ? 'rgba(255,255,255,0.62)' : theme.textSecondary;
  const accentBar = onMineLight ? theme.onAccent : theme.accent;
  const track = onMineLight ? 'rgba(255,255,255,0.30)' : theme.accentSoft;
  const question = poll.question || item.text || '';

  const onTapOption = (idx: number) => {
    if (votingDisabled || !poll) return;
    if (!poll.multiple) {
      setLocalChoices([idx]);
      enqueueVote([idx]);
      return;
    }
    const current = Array.from(selected);
    const next = current.includes(idx) ? current.filter((c) => c !== idx) : [...current, idx].sort((a, b) => a - b);
    if (!next.length) return;
    setLocalChoices(next);
    enqueueVote(next);
  };

  const hints = [poll.multiple ? 'Несколько ответов' : null, poll.anonymous ? 'Анонимный опрос' : null].filter(Boolean).join(' · ');

  return (
    <View style={styles.poll}>
      <View style={styles.headRow}>
        <Ionicons name="stats-chart-outline" size={14} color={accentBar} />
        <Text style={[styles.kicker, { color: accentBar }]}>Опрос</Text>
        {forwarded ? (
          <Text style={[styles.closedBadge, { color: secondary }]}>· переслан</Text>
        ) : null}
        {closed ? (
          <Text style={[styles.closedBadge, { color: secondary }]}>· завершён</Text>
        ) : null}
      </View>
      {question ? (
        <Text style={[styles.question, { color: primary }]}>{question}</Text>
      ) : null}
      <View style={styles.options}>
        {poll.options.map((option, idx) => {
          const isMine = selected.has(idx);
          const count = counts[idx] ?? 0;
          const pct = showResults && voters > 0 ? Math.round((count / voters) * 100) : 0;
          return (
            <Pressable
              key={idx}
              onPress={() => onTapOption(idx)}
              disabled={votingDisabled}
              accessibilityRole={poll.multiple ? 'checkbox' : 'radio'}
              accessibilityState={{ checked: isMine, disabled: votingDisabled }}
              accessibilityLabel={`Вариант: ${option}${showResults ? `, ${pct}%` : ''}${isMine ? ', мой выбор' : ''}`}
              style={({ pressed }) => [styles.option, { opacity: pressed && !votingDisabled ? 0.75 : 1 }]}
            >
              {showResults ? <PollBar pct={pct} selected={isMine} track={track} fill={accentBar} barKey={`${item.clientId ?? item.id}:${idx}`} /> : null}
              <View style={styles.optionContent}>
                <Ionicons
                  name={poll.multiple ? (isMine ? 'checkbox' : 'square-outline') : isMine ? 'radio-button-on' : 'radio-button-off'}
                  size={18}
                  color={isMine ? accentBar : secondary}
                />
                <Text style={[styles.optionText, { color: primary, fontWeight: isMine ? '700' : '500' }]} numberOfLines={3}>
                  {option}
                </Text>
                {showResults ? (
                  <Text style={[styles.pct, { color: isMine ? accentBar : secondary }]}>{pct}%</Text>
                ) : null}
                {isMine ? <Ionicons name="checkmark" size={15} color={accentBar} /> : null}
              </View>
            </Pressable>
          );
        })}
      </View>
      <Text style={[styles.footer, { color: secondary }]}>
        {closed
          ? 'Опрос завершён'
          : showResults
            ? voters > 0
              ? `${voters} ${votesWord(voters)}`
              : 'Пока нет голосов'
            : 'Результаты появятся после голосования'}
        {hints ? ` · ${hints}` : ''}
        {voting ? ' · …' : ''}
      </Text>
      {canManage && !closed && !overlay && chatId && !item.pending ? (
        <Pressable
          onPress={() => void closePoll()}
          disabled={closing}
          accessibilityRole="button"
          accessibilityLabel="Завершить опрос"
          hitSlop={6}
          style={({ pressed }) => [styles.closeBtn, { opacity: closing ? 0.5 : pressed ? 0.7 : 1 }]}
        >
          <Ionicons name="close-circle-outline" size={14} color={accentBar} />
          <Text style={[styles.closeText, { color: accentBar }]}>{closing ? 'Завершаем…' : 'Завершить опрос'}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** Композер опроса: вопрос, 2–10 вариантов, «несколько ответов» и «анонимный». */
export function PollComposer({
  visible,
  onClose,
  onSubmit,
}: {
  visible: boolean;
  onClose: () => void;
  onSubmit: (draft: PollDraft) => void | Promise<void>;
}) {
  const theme = useTheme();
  const [question, setQuestion] = React.useState('');
  const [options, setOptions] = React.useState<string[]>(['', '']);
  const [multiple, setMultiple] = React.useState(false);
  const [anonymous, setAnonymous] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const wasVisible = React.useRef(false);

  React.useEffect(() => {
    if (visible && !wasVisible.current) {
      setQuestion('');
      setOptions(['', '']);
      setMultiple(false);
      setAnonymous(false);
      setBusy(false);
    }
    wasVisible.current = visible;
  }, [visible]);

  const filled = options.map((o) => o.trim()).filter(Boolean);
  const valid = question.trim().length > 0 && filled.length >= 2 && filled.length <= 10;

  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true);
    try {
      await onSubmit({ question: question.trim(), options: filled, multiple, anonymous });
      onClose();
    } catch (e) {
      useStore.getState().pushToast({ kind: 'error', message: humanError(e) });
    } finally {
      setBusy(false);
    }
  };

  const setOption = (idx: number, value: string) => setOptions((prev) => prev.map((o, i) => (i === idx ? value : o)));
  const removeOption = (idx: number) => setOptions((prev) => (prev.length > 2 ? prev.filter((_, i) => i !== idx) : prev));
  const addOption = () => setOptions((prev) => (prev.length < 10 ? [...prev, ''] : prev));

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.composerRoot}>
        <Pressable style={[StyleSheet.absoluteFill, { backgroundColor: theme.overlay }]} onPress={onClose} accessibilityRole="button" accessibilityLabel="Закрыть создание опроса" />
        <View
          style={[
            styles.composerPanel,
            { backgroundColor: theme.glassStrong, borderColor: theme.glassBorder, ...theme.shadow },
          ]}
        >
          <View style={[styles.grabber, { backgroundColor: theme.line }]} />
          <Text style={[styles.composerTitle, { color: theme.textPrimary }]}>Опрос</Text>
          <ScrollView style={styles.composerScroll} keyboardShouldPersistTaps="handled">
            <TextInput
              value={question}
              onChangeText={setQuestion}
              placeholder="Вопрос"
              placeholderTextColor={theme.textDisabled}
              multiline
              maxLength={500}
              accessibilityLabel="Вопрос опроса"
              style={[styles.input, { color: theme.textPrimary, borderColor: theme.line, backgroundColor: theme.surface }]}
            />
            {options.map((option, idx) => (
              <View key={idx} style={styles.optionEditRow}>
                <TextInput
                  value={option}
                  onChangeText={(v) => setOption(idx, v)}
                  placeholder={`Вариант ${idx + 1}`}
                  placeholderTextColor={theme.textDisabled}
                  maxLength={200}
                  accessibilityLabel={`Вариант ${idx + 1}`}
                  style={[styles.input, styles.optionInput, { color: theme.textPrimary, borderColor: theme.line, backgroundColor: theme.surface }]}
                />
                {options.length > 2 ? (
                  <Pressable onPress={() => removeOption(idx)} accessibilityRole="button" accessibilityLabel={`Убрать вариант ${idx + 1}`} hitSlop={8} style={styles.removeBtn}>
                    <Ionicons name="close-circle-outline" size={20} color={theme.textSecondary} />
                  </Pressable>
                ) : null}
              </View>
            ))}
            {options.length < 10 ? (
              <Pressable onPress={addOption} accessibilityRole="button" accessibilityLabel="Добавить вариант" style={styles.addRow}>
                <Ionicons name="add-circle-outline" size={18} color={theme.accent} />
                <Text style={{ color: theme.accent, fontSize: 13.5, fontWeight: '600' }}>Добавить вариант</Text>
              </Pressable>
            ) : null}
            <ToggleRow label="Несколько ответов" hint="Можно выбрать больше одного варианта" value={multiple} onValueChange={setMultiple} />
            <ToggleRow label="Анонимный опрос" hint="Голоса участников не показываются" value={anonymous} onValueChange={setAnonymous} />
          </ScrollView>
          <Pressable
            onPress={() => void submit()}
            disabled={!valid || busy}
            accessibilityRole="button"
            accessibilityLabel="Создать опрос"
            accessibilityState={{ disabled: !valid || busy }}
            style={({ pressed }) => [
              styles.submit,
              { backgroundColor: theme.accent, opacity: !valid || busy ? 0.45 : pressed ? 0.85 : 1 },
            ]}
          >
            <Text style={{ color: theme.onAccent, fontSize: 15, fontWeight: '700' }}>{busy ? 'Создаём…' : 'Создать опрос'}</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

function ToggleRow({ label, hint, value, onValueChange }: { label: string; hint: string; value: boolean; onValueChange: (v: boolean) => void }) {
  const theme = useTheme();
  return (
    <View style={styles.toggleRow}>
      <View style={{ flex: 1 }}>
        <Text style={{ color: theme.textPrimary, fontSize: 14, fontWeight: '600' }}>{label}</Text>
        <Text style={{ color: theme.textSecondary, fontSize: 12 }}>{hint}</Text>
      </View>
      <Switch
        value={value}
        onValueChange={onValueChange}
        trackColor={{ false: theme.surfacePressed, true: theme.accent }}
        thumbColor={theme.onAccent}
        accessibilityLabel={label}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  poll: { width: 252, maxWidth: '100%', paddingVertical: 2 },
  headRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 3 },
  kicker: { fontSize: 11.5, fontWeight: '800', letterSpacing: 0.4, textTransform: 'uppercase' },
  closedBadge: { fontSize: 11.5, fontWeight: '600' },
  question: { fontSize: 15.5, lineHeight: 21, fontWeight: '600', marginBottom: 8 },
  options: { gap: 6 },
  option: { borderRadius: 10, overflow: 'hidden', minHeight: 40, justifyContent: 'center' },
  optionContent: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 9, paddingVertical: 8 },
  optionText: { flex: 1, fontSize: 14.5, lineHeight: 19 },
  pct: { fontSize: 12.5, fontWeight: '700' },
  barTrack: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, borderRadius: 10, overflow: 'hidden' },
  barFill: { position: 'absolute', left: 0, top: 0, bottom: 0, borderRadius: 10 },
  footer: { fontSize: 12, marginTop: 7 },
  closeBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 7, paddingVertical: 3 },
  closeText: { fontSize: 12.5, fontWeight: '700' },
  composerRoot: { flex: 1, justifyContent: 'flex-end', alignItems: 'center' },
  composerPanel: {
    width: '100%',
    maxWidth: 520,
    maxHeight: '88%',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderWidth: 1,
    borderBottomWidth: 0,
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 20,
  },
  grabber: { width: 38, height: 4, borderRadius: 2, alignSelf: 'center', marginVertical: 6 },
  composerTitle: { fontSize: 17, fontWeight: '800', marginBottom: 10 },
  composerScroll: { flexGrow: 0 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, marginBottom: 9 },
  optionEditRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  optionInput: { flex: 1 },
  removeBtn: { padding: 4, marginBottom: 9 },
  addRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 6, marginBottom: 4 },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 9 },
  submit: { alignItems: 'center', justifyContent: 'center', borderRadius: 14, paddingVertical: 13, marginTop: 12 },
});
