/**
 * Общие части магазина Mini: строки приложений, полки, заголовки секций,
 * фильтр-чипы, недавние запросы и скелетоны загрузки.
 *
 * Визуальный язык: тёмные/светлые токены Kinto, скругления squircle,
 * оранжевый акцент; иерархия и «полки» — в духе App Store.
 */
import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { MotiView } from 'moti';
import { MINI_CATEGORY_LIST, type MiniApp } from '../../data/api';
import { toggleMiniAdded, useMiniAdded } from '../../state/miniAdded';
import { toggleMiniFavorite, useMiniFavorites } from '../../state/miniHome';
import { motion } from '../../theme/motion';
import { useMotionScale } from '../../theme/perf';
import { useTheme } from '../../theme/useTheme';
import { SkeletonBlock } from '../skeletons/Skeleton';
import { AppIcon } from './AppIcon';

export const catLabel = (id: string) => MINI_CATEGORY_LIST.find((c) => c.id === id)?.label ?? 'Другое';

/** Чип статуса своего приложения: опубликованным и чужим (без статуса) чип не нужен. */
export const ownedStatusLabel = (status?: string): string | null =>
  status === 'pending' ? 'На модерации'
  : status === 'rejected' ? 'Отклонено'
  : status === 'suspended' ? 'Приостановлено'
  : null;

/**
 * Появление секции/карточки со stagger-задержкой. При reduced motion
 * (системная настройка или режим «Скорость») анимация сводится к мгновенному fade.
 */
export function Reveal({ index = 0, children, style }: { index?: number; children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  const scale = useMotionScale();
  return (
    <MotiView
      from={scale ? { opacity: 0, translateY: 12 } : { opacity: 0 }}
      animate={{ opacity: 1, translateY: 0 }}
      transition={scale ? { ...motion.spring, delay: Math.min(index, 8) * motion.staggerStepMs } : { type: 'timing', duration: 0 }}
      style={style}
    >
      {children}
    </MotiView>
  );
}

/** Заголовок секции с шевроном: тап открывает полный список (лист или другой экран). */
export function SectionHeader({ title, subtitle, onPress, actionLabel }: { title: string; subtitle?: string; onPress?: () => void; actionLabel?: string }) {
  const theme = useTheme();
  const body = (
    <View style={styles.sectionHead}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ color: theme.textPrimary, fontSize: 21, fontWeight: '800', letterSpacing: -0.3 }} numberOfLines={1}>{title}</Text>
        {subtitle ? <Text style={{ color: theme.textSecondary, fontSize: 13, marginTop: 1 }} numberOfLines={1}>{subtitle}</Text> : null}
      </View>
      {onPress ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
          {actionLabel ? <Text style={{ color: theme.textSecondary, fontSize: 13, fontWeight: '600' }}>{actionLabel}</Text> : null}
          <Ionicons name="chevron-forward" size={18} color={theme.textSecondary} />
        </View>
      ) : null}
    </View>
  );
  if (!onPress) return body;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`${title}: открыть все`} hitSlop={6}>
      {body}
    </Pressable>
  );
}

/** Фильтр-чип категории или сортировки; vertical — строка бокового списка на ПК. */
export function FilterChip({ label, icon, count, active, small, vertical, onPress }: {
  label: string;
  icon?: string;
  count?: number;
  active: boolean;
  small?: boolean;
  vertical?: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  if (vertical) {
    return (
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ selected: active }}
        style={({ pressed }) => ({
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
          paddingHorizontal: 12,
          minHeight: 40,
          borderRadius: 13,
          backgroundColor: active ? theme.accentSoft : pressed ? theme.surfacePressed : 'transparent',
        })}
      >
        {icon ? <Ionicons name={icon as never} size={18} color={active ? theme.accent : theme.textSecondary} /> : null}
        <Text style={{ flex: 1, color: active ? theme.accent : theme.textPrimary, fontWeight: active ? '800' : '600', fontSize: 14 }} numberOfLines={1}>{label}</Text>
        {count ? <Text style={{ color: active ? theme.accent : theme.textDisabled, fontSize: 12, fontWeight: '700' }}>{count}</Text> : null}
      </Pressable>
    );
  }
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: small ? 11 : 14,
        minHeight: small ? 30 : 38,
        paddingVertical: 4,
        borderRadius: 19,
        backgroundColor: active ? theme.accent : pressed ? theme.surfacePressed : theme.surface,
        borderWidth: 1,
        borderColor: active ? theme.accent : theme.line,
      })}
    >
      {icon ? <Ionicons name={icon as never} size={16} color={active ? theme.onAccent : theme.textSecondary} /> : null}
      <Text style={{ color: active ? theme.onAccent : theme.textPrimary, fontWeight: '700', fontSize: small ? 12.5 : 14 }}>{label}</Text>
      {count ? <Text style={{ color: active ? theme.onAccent : theme.textDisabled, fontSize: 12 }}>{count}</Text> : null}
    </Pressable>
  );
}

/** Кнопка «Добавить» / «Добавлено»: приложение попадает в «Мои приложения». */
export function AddButton({ app, onDark = false }: { app: MiniApp; onDark?: boolean }) {
  const theme = useTheme();
  const added = useMiniAdded().some((a) => a.id === app.id);
  return (
    <Pressable
      onPress={(e) => {
        e.stopPropagation();
        toggleMiniAdded(app);
      }}
      accessibilityRole="button"
      accessibilityLabel={added ? `Убрать ${app.name} из моих` : `Добавить ${app.name}`}
      style={{ height: 36, paddingHorizontal: 16, borderRadius: 18, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6,
        backgroundColor: onDark ? 'rgba(255,255,255,0.22)' : theme.surface, borderWidth: 1, borderColor: onDark ? 'rgba(255,255,255,0.45)' : theme.line }}
    >
      <Ionicons name={added ? 'checkmark' : 'add'} size={16} color={onDark ? '#fff' : theme.textPrimary} />
      <Text style={{ color: onDark ? '#fff' : theme.textPrimary, fontWeight: '700' }}>{added ? 'Добавлено' : 'Добавить'}</Text>
    </Pressable>
  );
}

/** Звезда «Избранного»: переключает приложение в sg:mini-favorites-v1, запуск карточки не трогает. */
export function FavoriteStar({ app, compact }: { app: MiniApp; compact?: boolean }) {
  const theme = useTheme();
  const fav = useMiniFavorites().includes(app.id);
  const size = compact ? 26 : 36;
  return (
    <Pressable
      onPress={(e) => {
        e.stopPropagation();
        toggleMiniFavorite(app.id);
      }}
      accessibilityRole="button"
      accessibilityState={{ selected: fav }}
      accessibilityLabel={fav ? `Убрать ${app.name} из избранного` : `Добавить ${app.name} в избранное`}
      hitSlop={8}
      style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}
    >
      <Ionicons name={fav ? 'star' : 'star-outline'} size={compact ? 17 : 22} color={fav ? theme.accent : theme.textDisabled} />
    </Pressable>
  );
}

/** Кнопка «О приложении» (ⓘ): открывает детальный лист; запуск карточки не трогает. */
export function InfoButton({ app, onInfo, compact }: { app: MiniApp; onInfo: (a: MiniApp) => void; compact?: boolean }) {
  const theme = useTheme();
  const size = compact ? 26 : 36;
  return (
    <Pressable
      onPress={(e) => {
        e.stopPropagation();
        onInfo(app);
      }}
      accessibilityRole="button"
      accessibilityLabel={`Подробнее о приложении ${app.name}`}
      hitSlop={8}
      style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}
    >
      <Ionicons name="information-circle-outline" size={compact ? 18 : 22} color={theme.textSecondary} />
    </Pressable>
  );
}

/** Строка приложения: иконка, название, категория, описание, действия и кнопка запуска. */
export function AppRow({ app, onOpen, width, onInfo, rank, compact }: {
  app: MiniApp;
  onOpen: (a: MiniApp) => void;
  width?: number;
  onInfo?: (a: MiniApp) => void;
  rank?: number;
  compact?: boolean;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={() => onOpen(app)}
      accessibilityRole="button"
      accessibilityLabel={`Открыть ${app.name}`}
      style={({ pressed }) => ({
        width,
        flexDirection: 'row',
        gap: 12,
        alignItems: 'center',
        padding: 10,
        borderRadius: 18,
        backgroundColor: pressed ? theme.surfacePressed : theme.surface,
        borderWidth: 1,
        borderColor: theme.line,
      })}
    >
      {rank ? <Text style={{ width: 22, textAlign: 'center', color: theme.textDisabled, fontSize: 16, fontWeight: '800' }}>{rank}</Text> : null}
      <AppIcon app={app} size={compact ? 46 : 56} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ color: theme.textPrimary, fontSize: compact ? 15 : 16, fontWeight: '700' }} numberOfLines={1}>{app.name}</Text>
        <Text style={{ color: theme.textDisabled, fontSize: 11, marginTop: 1 }} numberOfLines={1}>
          {catLabel(app.category)}{app.status && app.status !== 'approved' ? ` · ${ownedStatusLabel(app.status)}` : ''}
        </Text>
        {!compact ? <Text style={{ color: theme.textSecondary, fontSize: 13, marginTop: 2 }} numberOfLines={2}>{app.description || 'Без описания'}</Text> : null}
      </View>
      <View style={{ alignItems: 'flex-end', gap: 2 }}>
        <View style={{ height: 30, paddingHorizontal: 13, borderRadius: 15, backgroundColor: theme.accentSoft, alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ color: theme.accent, fontWeight: '800', fontSize: 12.5 }}>Открыть</Text>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <FavoriteStar app={app} compact />
          {onInfo ? <InfoButton app={app} onInfo={onInfo} compact /> : null}
        </View>
      </View>
    </Pressable>
  );
}

/**
 * Горизонтальная полка или сетка на широком экране.
 * grid: 2/3 колонки (ПК), иначе горизонтальный скролл (телефон).
 */
export function Shelf({ title, subtitle, apps, onOpen, onInfo, onSeeAll, grid }: {
  title: string;
  subtitle?: string;
  apps: MiniApp[];
  onOpen: (a: MiniApp) => void;
  onInfo?: (a: MiniApp) => void;
  onSeeAll?: () => void;
  grid?: 2 | 3;
}) {
  if (!apps.length) return null;
  return (
    <View style={{ gap: 10 }}>
      <SectionHeader title={title} subtitle={subtitle} onPress={onSeeAll} />
      {grid ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
          {apps.map((a) => (
            <View key={a.id} style={{ flexBasis: grid === 3 ? '31.5%' : '48.5%', flexGrow: 0, minWidth: 250 }}>
              <AppRow app={a} onOpen={onOpen} onInfo={onInfo} />
            </View>
          ))}
        </View>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10 }}>
          {apps.map((a) => <AppRow key={a.id} app={a} onOpen={onOpen} width={300} onInfo={onInfo} />)}
        </ScrollView>
      )}
    </View>
  );
}

/** Ранжированный список (1, 2, 3…): рекомендации и топы. limit обрезает домашнюю версию. */
export function RankedList({ title, subtitle, apps, onOpen, onInfo, onSeeAll, limit }: {
  title: string;
  subtitle?: string;
  apps: MiniApp[];
  onOpen: (a: MiniApp) => void;
  onInfo?: (a: MiniApp) => void;
  onSeeAll?: () => void;
  limit?: number;
}) {
  if (!apps.length) return null;
  const list = limit ? apps.slice(0, limit) : apps;
  return (
    <View style={{ gap: 10 }}>
      <SectionHeader title={title} subtitle={subtitle} onPress={onSeeAll} />
      <View style={{ gap: 8 }}>
        {list.map((a, i) => <AppRow key={a.id} app={a} rank={i + 1} compact onOpen={onOpen} onInfo={onInfo} />)}
      </View>
    </View>
  );
}

/** Недавние поисковые запросы: чипсы под полем поиска + очистка истории. */
export function RecentSearches({ items, onPick, onClear }: { items: string[]; onPick: (term: string) => void; onClear: () => void }) {
  const theme = useTheme();
  if (!items.length) return null;
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Text style={{ color: theme.textSecondary, fontSize: 12, fontWeight: '700', letterSpacing: 0.4, textTransform: 'uppercase' }}>Недавние запросы</Text>
        <Pressable onPress={onClear} accessibilityRole="button" accessibilityLabel="Очистить историю поиска" hitSlop={8}>
          <Text style={{ color: theme.textSecondary, fontSize: 13, fontWeight: '600' }}>Очистить</Text>
        </Pressable>
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {items.map((term) => (
          <Pressable
            key={term}
            onPress={() => onPick(term)}
            accessibilityRole="button"
            accessibilityLabel={`Искать: ${term}`}
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 6, height: 34, paddingHorizontal: 12, borderRadius: 17, backgroundColor: pressed ? theme.surfacePressed : theme.surface, borderWidth: 1, borderColor: theme.line })}
          >
            <Ionicons name="time-outline" size={14} color={theme.textSecondary} />
            <Text style={{ color: theme.textPrimary, fontSize: 13, fontWeight: '600' }} numberOfLines={1}>{term}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

/** Скелетон витрины: баннер, чипсы, карточки подборок и строки. */
export function StoreSkeleton() {
  return (
    <View style={{ gap: 18 }} accessibilityLabel="Загрузка магазина">
      <SkeletonBlock height={190} radius={24} />
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {[72, 96, 82, 66].map((w, i) => <SkeletonBlock key={i} width={w} height={34} radius={17} />)}
      </View>
      <View style={{ flexDirection: 'row', gap: 10 }}>
        {[0, 1, 2].map((i) => (
          <View key={i} style={{ flex: 1, gap: 8 }}>
            <SkeletonBlock height={118} radius={20} />
            <SkeletonBlock width="70%" height={13} radius={6} />
          </View>
        ))}
      </View>
      {[0, 1, 2].map((i) => <SkeletonBlock key={i} height={76} radius={18} />)}
    </View>
  );
}

/** Скелетон результатов поиска. */
export function ResultsSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <View style={{ gap: 8 }} accessibilityLabel="Идёт поиск">
      {Array.from({ length: rows }).map((_, i) => <SkeletonBlock key={i} height={72} radius={18} />)}
    </View>
  );
}

const styles = StyleSheet.create({
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
});
