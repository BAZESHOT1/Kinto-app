/**
 * Подсказка @упоминаний над композером (Telegram-style).
 *
 * Один модуль держит и разметку плавающей панели, и логику токена:
 *  - `findMentionToken` находит активный @token у каретки: только если @ стоит
 *    в начале текста или после пробельного символа, поэтому a@b.com подсказку
 *    не открывает;
 *  - `useMentionSuggest` следит за кареткой (onSelectionChange), собирает
 *    кандидатов (сначала участники чата по префиксу, затем глобальный поиск
 *    Hub при запросе от 2 символов) и вставляет @username с пробелом;
 *  - `MentionSuggest` рисует стеклянную карточку с FlashList: аватар, имя,
 *    @username и бейдж бота.
 *
 * Вставка возвращает каретку через `selection` проп TextInput: после набора
 * он сбрасывается, чтобы не управлять курсором постоянно (это ломает IME).
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { Ionicons } from '@expo/vector-icons';
import { useQuery } from '@tanstack/react-query';
import { Avatar } from '../Avatar';
import { Glass } from '../Glass';
import { useTheme } from '../../theme/useTheme';
import { LottieLoader } from '../lottie/LottieLoader';
import * as api from '../../data/api';
import type { AvatarInfo, ChatMember } from '../../data/api';

/** Высота строки: фиксированная, FlashList измеряет список по ней. */
export const MENTION_ROW_H = 52;
/** Высота панели: ~5 строк, дальше список скроллится. */
const MENTION_MAX_H = 280;
const MENTION_MEMBER_LIMIT = 24;
const MENTION_TOTAL_LIMIT = 40;
/** Сколько совпавших участников считается «достаточно», чтобы не искать глобально. */
const MENTION_LOCAL_ENOUGH = 5;
/**
 * Задержка скрытия панели после blur поля ввода. На вебе mousedown по строке
 * подсказки уводит фокус из TextInput раньше, чем успевает клик: за это время
 * нажатие внутри панели отменяет скрытие (keepOpen), а выбор закрывает её сам.
 */
const MENTION_BLUR_HIDE_MS = 180;

export interface MentionCandidate {
  /** Уникальный ключ строки: member/user + id. */
  key: string;
  username: string;
  displayName?: string;
  avatar?: AvatarInfo | null;
  moduleOnline?: boolean;
  isBot?: boolean;
  source: 'member' | 'global';
}

export interface MentionToken {
  /** Индекс символа @. */
  start: number;
  /** Конец слова после каретки (заменяется целиком). */
  end: number;
  /** Набранное после @ (без самого символа). */
  query: string;
}

/**
 * Активный @token у каретки. Никаких совпадений внутри слова: перед @ должен
 * стоять пробел/начало строки, хвост ограничен символами username.
 */
export function findMentionToken(text: string, caret: number): MentionToken | null {
  const pos = Math.max(0, Math.min(caret, text.length));
  const before = text.slice(0, pos);
  const match = /(^|\s)@([A-Za-z0-9_]*)$/.exec(before);
  if (!match) return null;
  const query = match[2];
  // Длиннее реального username быть не может — это уже не упоминание.
  if (query.length > 32) return null;
  const start = pos - query.length - 1;
  let end = pos;
  while (end < text.length && /[A-Za-z0-9_]/.test(text[end])) end += 1;
  return { start, end, query };
}

/** Заменить @token на @username + пробел; вернуть новый текст и позицию каретки. */
export function insertMention(text: string, token: MentionToken, username: string): { text: string; caret: number } {
  const insert = `@${username} `;
  return {
    text: text.slice(0, token.start) + insert + text.slice(token.end),
    caret: token.start + insert.length,
  };
}

/** Простой debounce значения: глобальный поиск не дёргается на каждую букву. */
export function useDebouncedValue<T>(value: T, delayMs = 220): T {
  const [debounced, setDebounced] = React.useState(value);
  React.useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

type Selection = { start: number; end: number };

type SelectionChangeEvent = { nativeEvent: { selection: Selection } };

export interface MentionSuggestState {
  visible: boolean;
  candidates: MentionCandidate[];
  activeIndex: number;
  loading: boolean;
  setActiveIndex: (index: number) => void;
  pick: (candidate?: MentionCandidate) => void;
  /** Нажатие началось внутри панели: отменяет отложенное скрытие по blur. */
  keepOpen: () => void;
}

export interface MentionController {
  /** Значение пропа selection: задано только на кадр восстановления каретки. */
  selection?: Selection;
  onChangeText: (next: string) => void;
  onSelectionChange: (event: SelectionChangeEvent) => void;
  onFocus: () => void;
  onBlur: () => void;
  /** true — событие клавиши уже обработано подсказкой (нужно сделать return). */
  handleKeyPress: (event: unknown) => boolean;
  suggest: MentionSuggestState;
}

/**
 * Состояние автоподсказки упоминаний для композера чата.
 * `setText` вызывающего остаётся единственным владельцем текста, `inputRef`
 * нужен, чтобы вернуть фокус после выбора.
 */
export function useMentionSuggest({
  text,
  setText,
  members,
  myUsername,
  enabled = true,
  inputRef,
}: {
  text: string;
  setText: (next: string) => void;
  members: ChatMember[];
  myUsername?: string;
  enabled?: boolean;
  inputRef?: React.RefObject<{ focus: () => void } | null>;
}): MentionController {
  const [caret, setCaret] = React.useState<number | null>(null);
  const [focused, setFocused] = React.useState(false);
  const [dismissed, setDismissed] = React.useState(false);
  const [activeIndex, setActiveIndex] = React.useState(0);
  const [forcedSelection, setForcedSelectionState] = React.useState<Selection | null>(null);
  /**
   * Последний известный @token. Ref, а не state: на вебе клик по строке может
   * прийти уже после blur, когда вычисленный в этом рендере token стал null,
   * а вставить упоминание всё равно нужно.
   */
  const tokenRef = React.useRef<MentionToken | null>(null);
  /** Каретка, которой мы управляем после вставки: источник истины для пропа selection. */
  const forcedSelectionRef = React.useRef<Selection | null>(null);
  /** Таймер отложенного скрытия панели по blur (см. MENTION_BLUR_HIDE_MS). */
  const blurHideTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const setForcedSelection = React.useCallback((next: Selection | null) => {
    forcedSelectionRef.current = next;
    setForcedSelectionState(next);
  }, []);

  const cancelBlurHide = React.useCallback(() => {
    if (blurHideTimer.current) {
      clearTimeout(blurHideTimer.current);
      blurHideTimer.current = null;
    }
  }, []);

  // Токен живёт только пока поле в фокусе и подсказка не закрыта Escape.
  const token = React.useMemo(
    () => (enabled && focused && !dismissed ? findMentionToken(text, caret ?? text.length) : null),
    [enabled, focused, dismissed, text, caret],
  );
  tokenRef.current = token;

  // Участники текущего чата: фильтр по префиксу после @, регистр не важен.
  const memberMatches = React.useMemo(() => {
    const query = (token?.query ?? '').toLowerCase();
    const out: ChatMember[] = [];
    for (const m of members) {
      if (query && !m.username.toLowerCase().startsWith(query)) continue;
      out.push(m);
      if (out.length >= MENTION_MEMBER_LIMIT) break;
    }
    return out;
  }, [members, token?.query]);

  const debouncedQuery = useDebouncedValue(token?.query ?? '', 220);
  const globalSearch = useQuery({
    queryKey: ['mention-users', debouncedQuery],
    queryFn: () => api.api.searchUsers(debouncedQuery),
    // Глобальный поиск — только если участников мало или они не совпали.
    enabled: Boolean(token) && debouncedQuery.length >= 2 && memberMatches.length < MENTION_LOCAL_ENOUGH,
    staleTime: 30_000,
    retry: 0,
  });

  const candidates = React.useMemo(() => {
    const query = (token?.query ?? '').toLowerCase();
    const seen = new Set<string>();
    const out: MentionCandidate[] = [];
    const push = (candidate: MentionCandidate) => {
      const key = candidate.username.toLowerCase();
      if (!candidate.username || seen.has(key)) return;
      seen.add(key);
      out.push(candidate);
    };
    for (const m of memberMatches) {
      push({
        key: `member:${m.userId}`,
        username: m.username,
        displayName: m.displayName,
        avatar: m.avatar ?? null,
        moduleOnline: m.moduleOnline,
        isBot: api.isBotFlag(m),
        source: 'member',
      });
    }
    for (const u of globalSearch.data ?? []) {
      // Глобальные результаты добавляем только когда участников мало:
      // кэш прошлого запроса не должен подмешиваться к полному списку чата.
      if (memberMatches.length >= MENTION_LOCAL_ENOUGH) break;
      // Данные могли прийти под прошлый (debounced) запрос — сверяем с текущим.
      if (query && !u.username.toLowerCase().startsWith(query)) continue;
      if (myUsername && u.username === myUsername) continue;
      push({
        key: `user:${u.id}`,
        username: u.username,
        displayName: u.displayName,
        avatar: u.avatar ?? null,
        moduleOnline: u.moduleOnline,
        isBot: api.isBotFlag(u),
        source: 'global',
      });
      if (out.length >= MENTION_TOTAL_LIMIT) break;
    }
    return out;
  }, [memberMatches, globalSearch.data, token?.query, myUsername]);

  // Новый запрос — снова первая строка; пришедшие результаты не должны
  // оставить индекс за пределами списка.
  React.useEffect(() => {
    setActiveIndex(0);
  }, [token?.query]);
  React.useEffect(() => {
    setActiveIndex((index) => (index >= candidates.length ? Math.max(0, candidates.length - 1) : index));
  }, [candidates.length]);

  // Каретку вернули на кадр вставки и снова отпустили: управлять selection
  // постоянно нельзя (на нативе ломает IME и выделение).
  React.useEffect(() => {
    if (!forcedSelection) return undefined;
    const timer = setTimeout(() => setForcedSelection(null), 80);
    return () => clearTimeout(timer);
  }, [forcedSelection, setForcedSelection]);

  const onChangeText = React.useCallback(
    (next: string) => {
      setDismissed(false);
      setText(next);
    },
    [setText],
  );

  const onSelectionChange = React.useCallback(
    (event: SelectionChangeEvent) => {
      const selection = event.nativeEvent.selection;
      // После вставки кареткой управляем мы: событие с устаревшей позицией
      // (приходит до применения пропа selection) не должно ни сдвинуть каретку,
      // ни переоткрыть панель на куске только что вставленного username.
      const forced = forcedSelectionRef.current;
      if (forced) {
        if (selection.start !== forced.start || selection.end !== forced.end) return;
        // Каретка уже на месте — отпускаем управление selection сразу,
        // не дожидаясь таймера (пока пользователь не начал печатать).
        setForcedSelection(null);
      }
      setCaret((prev) => (prev === selection.end ? prev : selection.end));
    },
    [setForcedSelection],
  );

  const onFocus = React.useCallback(() => {
    cancelBlurHide();
    setFocused(true);
  }, [cancelBlurHide]);

  const onBlur = React.useCallback(() => {
    // Не скрываем мгновенно: на вебе mousedown по подсказке уводит фокус из
    // TextInput до клика, и панель успела бы размонтироваться под курсором.
    cancelBlurHide();
    blurHideTimer.current = setTimeout(() => {
      blurHideTimer.current = null;
      setFocused(false);
      setForcedSelection(null);
    }, MENTION_BLUR_HIDE_MS);
  }, [cancelBlurHide, setForcedSelection]);

  // Хук размонтировали с висящим таймером — чистим, чтобы не трогать state после unmount.
  React.useEffect(() => () => cancelBlurHide(), [cancelBlurHide]);

  const pick = React.useCallback(
    (candidate?: MentionCandidate) => {
      const chosen = candidate ?? candidates[activeIndex];
      // Токен из ref, а не из рендера: на вебе клик приходит после blur.
      const current = tokenRef.current;
      if (!chosen || !current) return;
      cancelBlurHide();
      const next = insertMention(text, current, chosen.username);
      setText(next.text);
      setCaret(next.caret);
      setForcedSelection({ start: next.caret, end: next.caret });
      // Панель закрывается сразу и до следующего ввода: в новом тексте после
      // @username стоит пробел, поэтому token больше не находится.
      setDismissed(true);
      inputRef?.current?.focus();
    },
    [activeIndex, cancelBlurHide, candidates, inputRef, setForcedSelection, setText, text],
  );

  const handleKeyPress = React.useCallback(
    (event: unknown): boolean => {
      if (!token || candidates.length === 0) return false;
      const native = (event as { nativeEvent?: { key?: string; shiftKey?: boolean } }).nativeEvent;
      const key = native?.key;
      const prevent = () => (event as { preventDefault?: () => void }).preventDefault?.();
      if (key === 'ArrowDown') {
        prevent();
        setActiveIndex((index) => (index + 1) % candidates.length);
        return true;
      }
      if (key === 'ArrowUp') {
        prevent();
        setActiveIndex((index) => (index - 1 + candidates.length) % candidates.length);
        return true;
      }
      if (key === 'Escape') {
        prevent();
        setDismissed(true);
        return true;
      }
      if (key === 'Enter' && !native?.shiftKey) {
        prevent();
        pick();
        return true;
      }
      return false;
    },
    [candidates.length, pick, token],
  );

  // Панель «ищем» видна сразу после 2 символов: пока debounce/fetch не
  // завершились. Когда поиск отработал и ничего не нашёл, подсказка гаснет.
  const query = token?.query ?? '';
  const searchPending =
    Boolean(token) &&
    query.length >= 2 &&
    memberMatches.length < MENTION_LOCAL_ENOUGH &&
    (debouncedQuery !== query || globalSearch.isFetching);

  return {
    selection: forcedSelection ?? undefined,
    onChangeText,
    onSelectionChange,
    onFocus,
    onBlur,
    handleKeyPress,
    suggest: {
      visible: Boolean(token) && (candidates.length > 0 || searchPending),
      candidates,
      activeIndex,
      loading: searchPending || globalSearch.isFetching,
      setActiveIndex,
      pick,
      keepOpen: cancelBlurHide,
    },
  };
}

/**
 * Плавающая панель над композером: Glass-карточка, FlashList со строками
 * участников/пользователей. Якорь и safe-area обеспечивает родитель:
 * панель стоит в той же колонке, что и поле ввода, над ним.
 */
export function MentionSuggest({
  candidates,
  activeIndex,
  loading = false,
  onPick,
  onActiveIndexChange,
  onPressStart,
}: {
  candidates: MentionCandidate[];
  activeIndex: number;
  loading?: boolean;
  onPick: (candidate: MentionCandidate) => void;
  onActiveIndexChange?: (index: number) => void;
  /**
   * Нажатие началось на строке. Нужен, чтобы отменить отложенное скрытие
   * панели по blur поля ввода (веб: mousedown уводит фокус раньше клика).
   */
  onPressStart?: () => void;
}) {
  const theme = useTheme();
  const rows = Math.max(1, Math.min(candidates.length, 5));
  const listHeight = Math.min(MENTION_MAX_H, rows * MENTION_ROW_H + 8);

  return (
    <Glass
      radius={18}
      intensity={72}
      priority="high"
      style={styles.panel}
      accessibilityLabel="Подсказки упоминаний"
    >
      <FlashList
        data={candidates}
        extraData={activeIndex}
        keyExtractor={(candidate) => candidate.key}
        estimatedItemSize={MENTION_ROW_H}
        keyboardShouldPersistTaps="always"
        showsVerticalScrollIndicator={false}
        style={{ height: listHeight }}
        contentContainerStyle={styles.listContent}
        ListEmptyComponent={
          loading ? (
            <View style={styles.loadingRow}>
              <LottieLoader size={36} />
              <Text style={{ color: theme.textSecondary, fontSize: 13 }}>Ищем людей…</Text>
            </View>
          ) : null
        }
        renderItem={({ item, index }) => {
          const active = index === activeIndex;
          const name = item.displayName || item.username;
          return (
            <Pressable
              onPress={() => onPick(item)}
              onPressIn={(event) => {
                // Веб/мышь: гасим mousedown по строке, иначе TextInput теряет
                // фокус до клика и панель размонтируется под курсором. Тач не
                // трогаем: preventDefault на touchstart сломал бы прокрутку
                // списка. На нативе preventDefault нет — optional chaining.
                const type = (event as { nativeEvent?: { type?: string } }).nativeEvent?.type;
                if (type === 'mousedown') {
                  (event as { preventDefault?: () => void }).preventDefault?.();
                }
                onPressStart?.();
                onActiveIndexChange?.(index);
              }}
              accessibilityRole="button"
              accessibilityLabel={`Упомянуть @${item.username}${item.displayName ? `, ${item.displayName}` : ''}${item.isBot ? ', бот' : ''}`}
              style={({ pressed }) => [
                styles.row,
                { backgroundColor: active ? theme.accentSoft : pressed ? theme.surfacePressed : 'transparent' },
              ]}
            >
              <Avatar name={name} size={34} avatar={item.avatar ?? null} moduleOnline={item.moduleOnline} />
              <View style={styles.rowText}>
                <Text numberOfLines={1} style={[styles.name, { color: theme.textPrimary }]}>
                  {name}
                </Text>
                <Text numberOfLines={1} style={[styles.username, { color: theme.textSecondary }]}>
                  @{item.username}
                </Text>
              </View>
              {item.isBot ? (
                <View style={[styles.botBadge, { backgroundColor: theme.accentSoft }]}>
                  <Ionicons name="hardware-chip-outline" size={11} color={theme.accent} />
                  <Text style={{ color: theme.accent, fontSize: 10.5, fontWeight: '800' }}>бот</Text>
                </View>
              ) : null}
            </Pressable>
          );
        }}
      />
    </Glass>
  );
}

const styles = StyleSheet.create({
  panel: {
    marginHorizontal: 12,
    marginBottom: 6,
    overflow: 'hidden',
  },
  listContent: { paddingVertical: 4 },
  row: {
    height: MENTION_ROW_H,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
  },
  rowText: { flex: 1, minWidth: 0 },
  name: { fontSize: 14.5, fontWeight: '700' },
  username: { fontSize: 12, marginTop: 1 },
  botBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 2.5,
  },
  loadingRow: {
    height: MENTION_ROW_H,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
  },
});
