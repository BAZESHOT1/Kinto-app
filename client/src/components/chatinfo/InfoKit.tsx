/**
 * Общий каркас страниц «информация о чате» и «профиль»: верхняя панель, крупная шапка,
 * секции со строками и нижнее меню действий.
 */
import React from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../theme/useTheme';
import { CONTENT_BOTTOM_PAD } from '../../theme/layout';
import { useShellMetrics } from '../AppShell';
import { Wallpaper } from '../Wallpaper';
import { Avatar } from '../Avatar';
import { PressableScale } from '../profile/PressableScale';
import { GlassCard, useGlassSurface } from '../profile/Glass';
import type { AvatarInfo } from '../../data/api';
import { linkify, openLinkSafely } from '../../utils/linkify';

type IconName = keyof typeof Ionicons.glyphMap;

export function InfoPage({
  background,
  onBack,
  right,
  title,
  children,
}: {
  background?: AvatarInfo | null;
  onBack: () => void;
  right?: { label?: string; icon?: IconName; badge?: number; accessibilityLabel: string; onPress: () => void };
  /** Заголовок верхней панели (для вложенных разделов, например «Управление»). */
  title?: string;
  children: React.ReactNode;
}) {
  const theme = useTheme();
  const shell = useShellMetrics();
  const glass = useGlassSurface(20);
  const chip = [glass.surface, styles.chip];
  return (
    <View style={{ flex: 1 }}>
      {background ? (
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            top: -shell.paddingTop,
            left: -shell.paddingLeft,
            right: -shell.paddingRight,
            bottom: 0,
          }}
        >
          <Wallpaper image={background} bleed />
        </View>
      ) : null}
      <ScrollView
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.column}>
          <View style={styles.topBar}>
            <PressableScale
              onPress={onBack}
              accessibilityRole="button"
              accessibilityLabel="Назад"
              hitSlop={8}
              style={chip}
            >
              {glass.backdrop}
              <Ionicons name="chevron-back" size={22} color={theme.textPrimary} />
            </PressableScale>
            <Text style={[styles.topTitle, { color: theme.textPrimary }]} numberOfLines={1}>
              {title ?? ''}
            </Text>
            {right ? (
              <PressableScale
                onPress={right.onPress}
                accessibilityRole="button"
                accessibilityLabel={right.accessibilityLabel}
                hitSlop={8}
                style={chip}
              >
                {glass.backdrop}
                {right.icon ? <Ionicons name={right.icon} size={20} color={theme.textPrimary} /> : null}
                {right.label ? (
                  <Text style={{ color: theme.textPrimary, fontSize: 15, fontWeight: '700' }}>{right.label}</Text>
                ) : null}
                {right.badge ? (
                  <View style={[styles.badge, { backgroundColor: theme.accent }]}>
                    <Text style={{ color: theme.onAccent, fontSize: 10, fontWeight: '800' }}>{right.badge}</Text>
                  </View>
                ) : null}
              </PressableScale>
            ) : (
              <View style={{ width: 40 }} />
            )}
          </View>
          {children}
        </View>
      </ScrollView>
    </View>
  );
}

export function InfoHeader({
  name,
  subtitle,
  subtitleAccent,
  avatar,
  moduleOnline,
  tag,
  locked,
}: {
  name: string;
  subtitle?: string;
  subtitleAccent?: boolean;
  avatar?: AvatarInfo | null;
  moduleOnline?: boolean;
  /** Короткая метка под именем: роль аккаунта, тип чата. */
  tag?: string;
  locked?: boolean;
}) {
  const theme = useTheme();
  // Статичная шапка: scale-въезд аватара 116px стоил layout-кадра на открытии.
  return (
    <View style={styles.header}>
      <Avatar
        name={name || '?'}
        size={116}
        avatar={avatar ?? null}
        moduleOnline={moduleOnline}
        ringSize={3}
      />
      <View style={styles.nameRow}>
        {locked ? <Ionicons name="lock-closed" size={17} color={theme.success} /> : null}
        <Text style={[styles.name, { color: theme.textPrimary }]} numberOfLines={2}>
          {name}
        </Text>
      </View>
      {subtitle ? (
        <Text
          style={{
            color: subtitleAccent ? theme.accent : theme.textSecondary,
            fontSize: 13.5,
            marginTop: 2,
            textAlign: 'center',
          }}
        >
          {subtitle}
        </Text>
      ) : null}
      {tag ? (
        <View style={[styles.tag, { backgroundColor: theme.accentSoft }]}>
          <Text style={{ color: theme.accent, fontSize: 11.5, fontWeight: '700' }}>{tag}</Text>
        </View>
      ) : null}
    </View>
  );
}

export function InfoSection({ title, children }: { title?: string; children: React.ReactNode }) {
  const theme = useTheme();
  const rows = React.Children.toArray(children);
  if (!rows.length) return null;
  return (
    <View style={{ marginTop: 10 }}>
      {title ? <Text style={[styles.sectionTitle, { color: theme.textSecondary }]}>{title}</Text> : null}
      <GlassCard padding={4}>
        {rows.map((row, index) => (
          <View
            key={index}
            style={index ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.line } : undefined}
          >
            {row}
          </View>
        ))}
      </GlassCard>
    </View>
  );
}

/** Строка секции: крупное значение и мелкая подпись под ним. */
export function InfoRow({
  value,
  label,
  icon,
  accent,
  danger,
  trailing,
  trailingText,
  onPress,
  lines = 4,
  linkify: withLinks = false,
}: {
  value: string;
  label?: string;
  icon?: IconName;
  accent?: boolean;
  danger?: boolean;
  trailing?: IconName;
  trailingText?: string;
  onPress?: () => void;
  lines?: number;
  /** Значение — пользовательский текст: URL внутри становится кликабельным. */
  linkify?: boolean;
}) {
  const theme = useTheme();
  const color = danger ? theme.danger : accent ? theme.accent : theme.textPrimary;
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={label ? `${label}: ${value}` : value}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? theme.surfacePressed : 'transparent' }]}
    >
      {icon ? <Ionicons name={icon} size={21} color={danger ? theme.danger : theme.accent} /> : null}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ color, fontSize: 15, lineHeight: 20 }} numberOfLines={lines}>
          {withLinks
            ? linkify(value).map((seg, i) =>
                seg.type === 'link' ? (
                  <Text
                    key={i}
                    onPress={() => openLinkSafely(seg.url)}
                    accessibilityRole="link"
                    style={{ color: theme.accent, textDecorationLine: 'underline' }}
                  >
                    {seg.text}
                  </Text>
                ) : (
                  <React.Fragment key={i}>{seg.text}</React.Fragment>
                ),
              )
            : value}
        </Text>
        {label ? <Text style={{ color: theme.textSecondary, fontSize: 12, marginTop: 1 }}>{label}</Text> : null}
      </View>
      {trailingText ? <Text style={{ color: theme.textSecondary, fontSize: 13 }}>{trailingText}</Text> : null}
      {trailing ? <Ionicons name={trailing} size={17} color={theme.textSecondary} /> : null}
    </Pressable>
  );
}

export interface SheetAction {
  key: string;
  icon: IconName;
  label: string;
  danger?: boolean;
  onPress: () => void;
}

export function ActionSheet({
  visible,
  actions,
  onClose,
}: {
  visible: boolean;
  actions: SheetAction[];
  onClose: () => void;
}) {
  const theme = useTheme();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Закрыть меню">
        <View style={[styles.sheet, { backgroundColor: theme.surfaceElevated, borderColor: theme.line }]}>
          <ScrollView bounces={false}>
            {actions.map((action) => (
              <Pressable
                key={action.key}
                onPress={() => {
                  onClose();
                  // iOS не открывает следующее модальное окно, пока не закрылось предыдущее.
                  if (Platform.OS === 'ios') setTimeout(action.onPress, 350);
                  else action.onPress();
                }}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.sheetRow,
                  { backgroundColor: pressed ? theme.surfacePressed : 'transparent' },
                ]}
              >
                <Ionicons name={action.icon} size={21} color={action.danger ? theme.danger : theme.accent} />
                <Text
                  style={{
                    color: action.danger ? theme.danger : theme.textPrimary,
                    fontSize: 16,
                    fontWeight: '600',
                    flex: 1,
                  }}
                >
                  {action.label}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingHorizontal: 12, paddingTop: 8, paddingBottom: CONTENT_BOTTOM_PAD },
  column: { width: '100%', maxWidth: 640, alignSelf: 'center' },
  topBar: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  topTitle: { flex: 1, textAlign: 'center', fontSize: 16, fontWeight: '700' },
  chip: {
    minWidth: 40,
    height: 40,
    paddingHorizontal: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
  },
  badge: {
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  header: { alignItems: 'center', paddingBottom: 14 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 10, paddingHorizontal: 16 },
  name: { fontSize: 23, fontWeight: '800', textAlign: 'center', flexShrink: 1 },
  tag: { marginTop: 7, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3 },
  sectionTitle: {
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.6,
    marginLeft: 14,
    marginBottom: 6,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 13,
    paddingHorizontal: 12,
    paddingVertical: 10,
    minHeight: 50,
    borderRadius: 14,
  },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end', padding: 12 },
  sheet: {
    borderRadius: 22,
    overflow: 'hidden',
    borderWidth: 1,
    width: '100%',
    maxWidth: 480,
    maxHeight: '80%',
    alignSelf: 'center',
  },
  sheetRow: { flexDirection: 'row', alignItems: 'center', gap: 13, paddingHorizontal: 18, paddingVertical: 15 },
});
