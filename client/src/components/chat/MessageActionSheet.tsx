import React from 'react';
import { Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { BlurView } from '../AppBlur';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { MotiView } from 'moti';
import { useTheme } from '../../theme/useTheme';
import { usePerfReduced } from '../../theme/perf';
import type { ViewMessage } from '../../data/messaging';
import type { HoldSlotFrame } from './HoldOverlay';
import { OVERLAY_CARD } from './FloatingActionOverlay';

/** Текст самого меню не выделяется (выделяется только текст сообщения). */
const NO_SELECT = { userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none' } as never;

const hhmm = (d: Date) => d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

/** «сегодня в 21:39», «вчера в 21:39», «12 ноября в 21:39». */
export function formatSentAt(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const now = new Date();
    const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const days = Math.round((startOf(now) - startOf(d)) / 86_400_000);
    if (days === 0) return `сегодня в ${hhmm(d)}`;
    if (days === 1) return `вчера в ${hhmm(d)}`;
    return `${d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })} в ${hhmm(d)}`;
  } catch {
    return '';
  }
}

const ROW_H = 52;
const HEADER_H = 54;

/** Окно редактирования: 48 часов с момента отправки (зеркалит Hub PATCH). */
export const EDIT_WINDOW_MS = 48 * 60 * 60 * 1000;

/** Истекло ли окно правки для сообщения (невалидная дата — не истекло). */
export function editWindowExpired(createdAt: string | undefined | null): boolean {
  if (!createdAt) return false;
  const t = new Date(createdAt).getTime();
  return Number.isFinite(t) && Date.now() - t > EDIT_WINDOW_MS;
}

/**
 * Меню действий по долгому нажатию — в стиле Telegram: стеклянная карточка под сообщением
 * с временем отправки сверху и крупными пунктами (иконка слева). Реакции живут в ReactionPicker.
 */
export function MessageActionSheet({
  message,
  pinned,
  onClose,
  onView,
  onReply,
  onForward,
  onCopy,
  onSaveGif,
  onEdit,
  onDelete,
  onPin,
  onRetry,
  allowCopy = true,
  editAllowed,
  anchor,
  inline = false,
  inlineFrame,
  onLayoutHeight,
  canDeleteAll = false,
  onDeleteMe,
  onDeleteAll,
  canPin = false,
}: {
  message: ViewMessage | null;
  pinned: boolean;
  onClose: () => void;
  /** Открыть просмотр (стикер/GIF) в центральном окне предпросмотра. */
  onView?: () => void;
  onReply: () => void;
  /** Переслать сообщение (нет — пункт скрыт). */
  onForward?: () => void;
  onCopy: () => void;
  /** Для GIF во вложении: добавить в личную коллекцию. */
  onSaveGif?: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onPin: () => void;
  /** Повторить отправку несостоявшегося сообщения. */
  onRetry?: () => void;
  /** Секретный чат: копирование запрещено. */
  allowCopy?: boolean;
  /**
   * Разрешить правку сверх правила «своё сообщение»: пост канала для владельца/админа
   * с правом удаления сообщений. Окно 48 часов действует и здесь.
   */
  editAllowed?: boolean;
  /** Экранные координаты сообщения — меню раскрывается под ним. */
  anchor?: { x: number; y: number; width: number; height: number } | null;
  /** Встроенный режим: меню лежит в потоке оверлея и прокручивается вместе с сообщением. */
  inline?: boolean;
  /** Горизонтальная рамка пузыря и колонки диалога для inline-режима (из HoldOverlay). */
  inlineFrame?: HoldSlotFrame | null;
  onLayoutHeight?: (h: number) => void;
  /** Можно ли удалить сообщение у всех (своё сообщение или права на удаление чужих). */
  canDeleteAll?: boolean;
  /** Удалить только у меня (на всех моих устройствах). */
  onDeleteMe?: () => void;
  /** Удалить у всех. */
  onDeleteAll?: () => void;
  /** Есть право закреплять/откреплять: пункт доступен и для чужих сообщений. */
  canPin?: boolean;
}) {
  const theme = useTheme();
  const perfReduced = usePerfReduced();
  const [deleteStage, setDeleteStage] = React.useState(false);
  React.useEffect(() => { setDeleteStage(false); }, [message?.id]);
  const open = Boolean(message);
  const { width: screenW, height: screenH } = useWindowDimensions();

  React.useEffect(() => {
    if (!open || Platform.OS === 'web') return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => undefined);
  }, [open, message?.id]);

  const failed = Boolean(message?.failed);
  const canRetry = Boolean(onRetry) && failed && Boolean(message?.mine);
  // Править можно текст и медиа (подпись): медиа-конверт при правке переносится
  // в новый объект целиком (см. editMessage в экране чата), поэтому фото не теряется.
  const editableKind = message?.kind === 'text' || message?.kind === 'media';
  const canEditBase =
    Boolean(message?.id) &&
    !failed &&
    !message?.pending &&
    editableKind &&
    (editAllowed ?? Boolean(message?.mine));
  const editExpired = canEditBase && editWindowExpired(message?.createdAt);
  const canEdit = canEditBase && !editExpired;
  const canCopy = allowCopy && Boolean(message?.text);
  // Закрепление доступно при праве pinMessages (в личном чате право есть у всех).
  const pinnableBase = Boolean(message?.id) && message?.kind !== 'system' && !failed && !message?.pending && canPin;

  type Item = { key: string; icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void; danger?: boolean; accent?: boolean; disabled?: boolean; hint?: string; /** Наклон иконки в градусах (булавка Telegram — 45°). */ rotate?: number };
  const items: Item[] = [];
  if (canRetry) items.push({ key: 'retry', icon: 'refresh-circle-outline', label: 'Повторить отправку', onPress: onRetry!, accent: true });
  if (onView) items.push({ key: 'view', icon: 'eye-outline', label: 'Посмотреть', onPress: onView });
  items.push({ key: 'reply', icon: 'arrow-undo-outline', label: 'Ответить', onPress: onReply });
  if (onForward && !failed && !message?.pending) items.push({ key: 'forward', icon: 'arrow-redo-outline', label: 'Переслать', onPress: onForward });
  if (onSaveGif) items.push({ key: 'gif', icon: 'add-circle-outline', label: 'Добавить GIF', onPress: onSaveGif });
  if (canCopy) items.push({ key: 'copy', icon: 'copy-outline', label: 'Скопировать', onPress: onCopy });
  if (canEdit) items.push({ key: 'edit', icon: 'create-outline', label: 'Изменить', onPress: onEdit });
  else if (editExpired) items.push({ key: 'edit', icon: 'create-outline', label: 'Изменить', onPress: onEdit, disabled: true, hint: 'Редактирование доступно 48 часов с момента отправки' });
  if (pinnableBase) items.push({ key: 'pin', icon: 'pin', rotate: 45, label: pinned ? 'Открепить' : 'Закрепить', onPress: onPin });
  const pendingLike = Boolean(message?.pending || failed);
  if (deleteStage) {
    // Подменю «Удалить»: у меня / у всех.
    items.length = 0;
    items.push({ key: 'back', icon: 'chevron-back', label: 'Назад', onPress: () => setDeleteStage(false) });
    items.push({ key: 'del-me', icon: 'eye-off-outline', label: 'Удалить у меня', onPress: onDeleteMe ?? onDelete, danger: true });
    items.push({ key: 'del-all', icon: 'trash-outline', label: 'Удалить у всех', onPress: onDeleteAll ?? onDelete, danger: true });
  } else if (pendingLike) {
    items.push({ key: 'delete', icon: 'close-circle-outline', label: 'Убрать сообщение', onPress: onDelete, danger: true });
  } else if (canDeleteAll && onDeleteAll) {
    // Можно и у всех — «Удалить» открывает подменю.
    items.push({ key: 'delete', icon: 'trash-outline', label: 'Удалить', onPress: () => setDeleteStage(true), danger: true });
  } else {
    // Удалить у всех нельзя (например, чужое сообщение в канале без прав администратора) — только у меня.
    items.push({ key: 'delete', icon: 'eye-off-outline', label: 'Удалить у меня', onPress: onDeleteMe ?? onDelete, danger: true });
  }

  // Горизонталь: край пузыря (своё — правый, чужое — левый), зажатый в колонку
  // диалога. В inline-режиме рамку даёт HoldOverlay: на широком экране это
  // колонка чата, а не всё окно.
  const paneLeft = inlineFrame ? inlineFrame.paneLeft : 0;
  const paneRight = inlineFrame ? Math.min(screenW, inlineFrame.paneRight) : screenW;
  const cardW = Math.min(276, screenW - 24, Math.max(120, paneRight - paneLeft - 24));
  const cardH = HEADER_H + items.length * ROW_H + 12;
  const mine = Boolean(message?.mine);
  const edgeLeft = inlineFrame ? inlineFrame.left : anchor ? anchor.x : 12;
  const edgeRight = inlineFrame ? inlineFrame.right : anchor ? anchor.x + anchor.width : screenW - 12;
  const rawLeft = inlineFrame || anchor ? (mine ? edgeRight - cardW : edgeLeft) : (screenW - cardW) / 2;
  const left = Math.max(paneLeft + 12, Math.min(rawLeft, paneRight - cardW - 12));
  let top = anchor ? anchor.y + anchor.height + 10 : screenH * 0.35;
  // Не помещается снизу — поднимаем меню, чтобы оно целиком было на экране.
  if (top + cardH > screenH - 12) top = Math.max(12, screenH - cardH - 12);

  if (!open || !message) return null;

  const fill = theme.dark ? 'rgba(34,34,38,0.66)' : 'rgba(250,250,252,0.82)';
  const border = theme.dark ? 'rgba(255,255,255,0.10)' : 'rgba(0,0,0,0.06)';
  const divider = theme.dark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.10)';
  const text = theme.dark ? '#FFFFFF' : '#111114';
  const sub = theme.dark ? 'rgba(235,235,245,0.62)' : 'rgba(60,60,67,0.6)';
  // Один слой размытия на холд-меню: его держит оверлей (HoldOverlay). В inline-режиме свой BlurView
  // не рендерим вовсе (фон прозрачный, под ним размытый/затемнённый оверлей); standalone — BlurView
  // как раньше, но в облегчённом режиме качества заменён плотной заливкой glassStrong.
  const showBlur = !inline && !perfReduced;
  const cardBg = perfReduced ? theme.glassStrong : inline ? 'transparent' : undefined;

  return (
    <View
      pointerEvents="box-none"
      style={[
        inline ? { alignSelf: inlineFrame ? 'stretch' : mine ? 'flex-end' : 'flex-start' } : styles.root,
        NO_SELECT,
      ]}
    >
      <MotiView
        from={{ opacity: 0, scale: 0.88, translateY: -8 }}
        animate={{ opacity: 1, scale: 1, translateY: 0 }}
        transition={OVERLAY_CARD.spring}
        style={[
          styles.card,
          inline
            ? {
                borderColor: border,
                width: cardW,
                ...(inlineFrame ? { alignSelf: 'flex-start' as const, marginLeft: left - 12 } : null),
              }
            : { borderColor: border, position: 'absolute' as const, left, top, width: cardW },
          cardBg ? { backgroundColor: cardBg } : null,
        ]}
        onLayout={(e) => onLayoutHeight?.(Math.round(e.nativeEvent.layout.height))}
      >
        {showBlur ? (
          <BlurView
            intensity={Platform.OS === 'web' ? 0 : OVERLAY_CARD.blurIntensity}
            tint={theme.dark ? 'dark' : 'light'}
            style={[StyleSheet.absoluteFill, { backgroundColor: fill }, Platform.OS === 'web' ? ({ backdropFilter: 'blur(40px) saturate(1.8)', WebkitBackdropFilter: 'blur(40px) saturate(1.8)' } as object) : null]}
            pointerEvents="none"
          />
        ) : null}
        {/* Заголовок: статус и время отправки. */}
        <View style={[styles.header, { borderBottomColor: divider }]}>
          <Ionicons
            name={failed ? 'alert-circle' : message.pending ? 'time-outline' : message.mine ? 'checkmark-done' : 'time-outline'}
            size={20}
            color={failed ? theme.danger : sub}
          />
          <Text numberOfLines={1} style={{ color: text, fontSize: 15.5, flex: 1 }}>
            {failed ? 'Не отправлено' : message.pending ? 'Отправляется…' : formatSentAt(message.createdAt)}
          </Text>
        </View>
        {items.map((it) => (
          <Pressable
            key={it.key}
            onPress={it.disabled ? undefined : it.onPress}
            disabled={it.disabled}
            accessibilityRole="button"
            accessibilityLabel={it.hint ? `${it.label}. ${it.hint}` : it.label}
            accessibilityState={{ disabled: Boolean(it.disabled) }}
            style={({ pressed }) => [styles.row, { backgroundColor: pressed && !it.disabled ? (theme.dark ? 'rgba(255,255,255,0.10)' : 'rgba(0,0,0,0.06)') : 'transparent', opacity: it.disabled ? 0.45 : 1 }]}
          >
            <Ionicons
              name={it.icon}
              size={24}
              color={it.danger ? '#FF5A4F' : it.accent ? theme.accent : text}
              style={it.rotate ? { transform: [{ rotate: `${it.rotate}deg` }] } : undefined}
            />
            <View style={{ flex: 1 }}>
              <Text style={{ color: it.danger ? '#FF5A4F' : it.accent ? theme.accent : text, fontSize: 17 }}>{it.label}</Text>
              {it.hint ? <Text style={{ color: sub, fontSize: 11.5, marginTop: 1 }}>{it.hint}</Text> : null}
            </View>
          </Pressable>
        ))}
      </MotiView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { ...StyleSheet.absoluteFillObject },
  card: {
    // Единый пресет карточек hold-меню (OVERLAY_CARD): радиус, обводка, отступ.
    borderRadius: OVERLAY_CARD.radius,
    borderWidth: OVERLAY_CARD.borderWidth,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 12 },
    elevation: 16,
    paddingBottom: OVERLAY_CARD.padding,
  },
  header: {
    height: HEADER_H,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 20,
    borderBottomWidth: StyleSheet.hairlineWidth,
    marginBottom: 4,
  },
  row: { height: ROW_H, flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20 },
});
