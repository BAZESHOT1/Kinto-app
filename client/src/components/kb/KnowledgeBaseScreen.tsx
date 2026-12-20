/**
 * Экран Базы знаний Kinto: одна страница для пользователей и админов.
 *
 * ПК: две колонки (оглавление слева, раздел справа).
 * Телефон: один столбец - поиск и список разделов, выбранный раздел открывается
 * отдельно с кнопкой возврата.
 *
 * Доступен БЕЗ регистрации (маршрут /kb исключён из auth-редиректа): это
 * публичная документация. Админская часть (/kb/admin) показывается только
 * администратору.
 *
 * Для агентов: ?raw=1 отдаёт всю базу одним Markdown-текстом, ?s=<id> ведёт
 * на конкретный раздел, id разделов стабильны.
 */
import React, { useMemo, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { useTheme } from '../../theme/useTheme';
import { useIsWide } from '../../theme/useIsWide';
import { useLayoutInsets } from '../../theme/useLayoutInsets';
import { useStore } from '../../state/useStore';
import { DocView } from '../DocView';
import { LottieLoader } from '../lottie/LottieLoader';
import { findKbSection, kbEntries, kbGroups, kbMarkdown, searchKb, type KbEntry, type KbSpace } from '../../docs/kb';

const MONO = Platform.OS === 'web' ? 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' : Platform.OS === 'ios' ? 'Menlo' : 'monospace';

export function KnowledgeBaseScreen({ space }: { space: KbSpace }) {
  const theme = useTheme();
  const wide = useIsWide();
  const insets = useLayoutInsets();
  const router = useRouter();
  const params = useLocalSearchParams<{ s?: string; raw?: string }>();
  const me = useStore((s) => s.me);
  const ready = useStore((s) => s.ready);
  const isAdmin = me?.role === 'admin';
  // Админская база: пока идёт старт - ждём, кто вошёл; после - только админу.
  const adminLoading = space === 'admin' && !ready;
  const accessDenied = space === 'admin' && ready && !isAdmin;
  const entries = useMemo(() => kbEntries(space), [space]);
  const groups = useMemo(() => kbGroups(space), [space]);
  const [query, setQuery] = useState('');
  const [activeId, setActiveId] = useState<string>(() => {
    const fromUrl = params.s ? findKbSection(space, params.s) : null;
    return fromUrl?.section.id ?? entries[0]?.section.id ?? '';
  });
  const [phoneOpen, setPhoneOpen] = useState(Boolean(params.s));
  const [copied, setCopied] = useState(false);
  const raw = params.raw === '1';
  const results = useMemo(() => (query.trim() ? searchKb(space, query) : entries), [space, query, entries]);
  const active = entries.find((e) => e.section.id === activeId) ?? entries[0] ?? null;

  const openSection = (entry: KbEntry) => {
    setActiveId(entry.section.id);
    setPhoneOpen(true);
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('s', entry.section.id);
      url.searchParams.delete('raw');
      window.history.replaceState(null, '', url.toString());
    }
  };

  const copyAll = async () => {
    await Clipboard.setStringAsync(kbMarkdown(space)).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const searchField = (
    <View style={[styles.searchField, { backgroundColor: theme.surface, borderColor: theme.line }]}>
      <Ionicons name="search" size={17} color={theme.textSecondary} />
      <TextInput
        value={query}
        onChangeText={setQuery}
        placeholder="Поиск по базе знаний"
        placeholderTextColor={theme.textDisabled}
        accessibilityLabel="Поиск по базе знаний"
        style={{ flex: 1, color: theme.textPrimary, fontSize: 15, paddingVertical: 10 }}
      />
      {query ? (
        <Pressable onPress={() => setQuery('')} accessibilityLabel="Очистить поиск" hitSlop={8}>
          <Ionicons name="close-circle" size={17} color={theme.textSecondary} />
        </Pressable>
      ) : null}
    </View>
  );

  const toc = (
    <ScrollView
      style={wide ? styles.tocWide : undefined}
      contentContainerStyle={{ paddingBottom: 40, gap: 2 }}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
    >
      {groups.map((group) => {
        const items = results.filter((e) => e.group.id === group.id);
        if (!items.length) return null;
        return (
          <View key={group.id} style={{ marginBottom: 6 }}>
            <View style={styles.groupHead}>
              <Ionicons name={group.icon as keyof typeof Ionicons.glyphMap} size={14} color={theme.textSecondary} />
              <Text style={[styles.groupTitle, { color: theme.textSecondary }]}>{group.title}</Text>
            </View>
            {items.map((entry) => {
              const selected = active?.section.id === entry.section.id;
              return (
                <Pressable
                  key={entry.section.id}
                  onPress={() => openSection(entry)}
                  accessibilityRole="button"
                  accessibilityLabel={entry.section.title}
                  accessibilityState={{ selected }}
                  style={({ pressed }) => [
                    styles.tocRow,
                    {
                      backgroundColor: selected ? theme.accentSoft : pressed ? theme.surfacePressed : 'transparent',
                      borderColor: selected ? theme.accent : 'transparent',
                    },
                  ]}
                >
                  <Text
                    numberOfLines={2}
                    style={{
                      color: selected ? theme.accent : theme.textPrimary,
                      fontSize: 13.5,
                      fontWeight: selected ? '800' : '600',
                      flex: 1,
                    }}
                  >
                    {entry.section.title}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        );
      })}
      {!results.length ? (
        <Text style={{ color: theme.textSecondary, fontSize: 13, padding: 12 }}>
          Ничего не найдено. Попробуйте «kmesh», «mini», «bot», «hub».
        </Text>
      ) : null}
    </ScrollView>
  );

  const content = active ? (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={{ paddingBottom: insets.bottom + 60, maxWidth: 860, width: '100%', alignSelf: 'center' }}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
    >
      {!wide ? (
        <Pressable
          onPress={() => setPhoneOpen(false)}
          accessibilityRole="button"
          accessibilityLabel="Все разделы"
          style={({ pressed }) => [styles.backToList, { opacity: pressed ? 0.6 : 1 }]}
        >
          <Ionicons name="chevron-back" size={16} color={theme.accent} />
          <Text style={{ color: theme.accent, fontSize: 13, fontWeight: '700' }}>Все разделы</Text>
        </Pressable>
      ) : null}
      <Text style={[styles.sectionPath, { color: theme.textSecondary }]}>
        {active.group.title} · #{active.section.id}
      </Text>
      <DocView source={active.section.body} />
    </ScrollView>
  ) : null;

  return (
    <View style={{ flex: 1, backgroundColor: theme.background, paddingTop: insets.top }}>
      {/* Верхняя строка как на экранах приложения: назад, заголовок, действия. */}
      <View style={[styles.header, { paddingHorizontal: wide ? 20 : 12 }]}>
        <Pressable
          onPress={() => {
            if (router.canGoBack()) router.back();
            else router.replace('/' as never);
          }}
          accessibilityRole="button"
          accessibilityLabel="Назад"
          hitSlop={8}
          style={({ pressed }) => [styles.iconBtn, { backgroundColor: theme.surface, borderColor: theme.line, opacity: pressed ? 0.6 : 1 }]}
        >
          <Ionicons name="chevron-back" size={22} color={theme.textPrimary} />
        </Pressable>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={[styles.title, { color: theme.textPrimary }]}>
            База знаний
          </Text>
          <Text numberOfLines={1} style={{ color: theme.textSecondary, fontSize: 12 }}>
            {space === 'admin' ? 'Kinto · администраторам' : 'Kinto · пользователям и разработчикам'}
          </Text>
        </View>
        {!accessDenied ? (
          <>
            <Pressable
              onPress={() => {
                router.setParams({ raw: raw ? '' : '1' } as never);
              }}
              accessibilityRole="button"
              accessibilityLabel={raw ? 'Обычный вид' : 'Сырой Markdown для агентов'}
              style={({ pressed }) => [styles.iconBtn, { backgroundColor: raw ? theme.accentSoft : theme.surface, borderColor: raw ? theme.accent : theme.line, opacity: pressed ? 0.6 : 1 }]}
            >
              <Ionicons name={raw ? 'reader-outline' : 'code-slash-outline'} size={19} color={raw ? theme.accent : theme.textPrimary} />
            </Pressable>
            <Pressable
              onPress={() => void copyAll()}
              accessibilityRole="button"
              accessibilityLabel="Скопировать базу знаний"
              style={({ pressed }) => [styles.iconBtn, { backgroundColor: theme.surface, borderColor: theme.line, opacity: pressed ? 0.6 : 1 }]}
            >
              <Ionicons name={copied ? 'checkmark' : 'copy-outline'} size={19} color={copied ? theme.success : theme.textPrimary} />
            </Pressable>
          </>
        ) : null}
      </View>

      {/* Переключатель базы: пользовательская / админская (только админу). */}
      <View style={[styles.spaceRow, { paddingHorizontal: wide ? 20 : 12 }]}>
        <SpacePill label="Пользователям" icon="people-outline" active={space === 'user'} onPress={() => router.replace('/kb' as never)} theme={theme} />
        {isAdmin ? (
          <SpacePill label="Админам" icon="shield-outline" active={space === 'admin'} onPress={() => router.replace('/kb/admin' as never)} theme={theme} />
        ) : null}
        <View style={{ flex: 1 }} />
        <Text style={{ color: theme.textDisabled, fontSize: 11 }}>v{entries.length} разделов</Text>
      </View>

      {adminLoading ? (
        <View style={styles.denied}>
          <LottieLoader size={84} />
        </View>
      ) : accessDenied ? (
        <View style={styles.denied}>
          <Ionicons name="lock-closed-outline" size={34} color={theme.textSecondary} />
          <Text style={{ color: theme.textPrimary, fontSize: 16, fontWeight: '800' }}>Только для администраторов</Text>
          <Text style={{ color: theme.textSecondary, fontSize: 13, textAlign: 'center', maxWidth: 360 }}>
            Войдите под аккаунтом администратора, чтобы открыть админскую базу знаний. Пользовательская документация доступна всем.
          </Text>
          <Pressable
            onPress={() => router.replace('/kb' as never)}
            accessibilityRole="button"
            accessibilityLabel="Открыть пользовательскую базу знаний"
            style={({ pressed }) => [styles.deniedBtn, { backgroundColor: theme.accent, opacity: pressed ? 0.8 : 1 }]}
          >
            <Text style={{ color: theme.onAccent, fontSize: 14, fontWeight: '800' }}>Пользовательская база</Text>
          </Pressable>
        </View>
      ) : raw ? (
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ padding: wide ? 24 : 14, paddingBottom: insets.bottom + 60, maxWidth: 900, width: '100%', alignSelf: 'center' }}
          showsVerticalScrollIndicator={false}
        >
          <View style={[styles.rawHint, { backgroundColor: theme.accentSoft, borderColor: theme.accent }]}>
            <Ionicons name="sparkles-outline" size={15} color={theme.accent} />
            <Text style={{ color: theme.accent, fontSize: 12.5, fontWeight: '700', flex: 1 }}>
              Сырой Markdown для агентов: тот же текст по адресу /kb?raw=1 (и /kb/admin?raw=1).
            </Text>
          </View>
          {Platform.OS === 'web' ? (
            <Pressable
              onPress={() => {
                if (typeof window !== 'undefined') window.open(space === 'admin' ? '/kb-admin.md' : '/kb.md', '_blank');
              }}
              accessibilityRole="link"
              accessibilityLabel="Открыть статический Markdown базы знаний"
              style={({ pressed }) => [
                styles.rawFile,
                { backgroundColor: theme.surface, borderColor: theme.line, opacity: pressed ? 0.7 : 1 },
              ]}
            >
              <Ionicons name="document-text-outline" size={16} color={theme.accent} />
              <Text style={{ color: theme.accent, fontSize: 12.5, fontWeight: '700' }}>
                {space === 'admin' ? '/kb-admin.md' : '/kb.md'}
              </Text>
              <Ionicons name="open-outline" size={14} color={theme.textSecondary} />
            </Pressable>
          ) : null}
          <Text selectable style={{ color: theme.textPrimary, fontFamily: MONO, fontSize: 12.5, lineHeight: 19 }}>
            {kbMarkdown(space)}
          </Text>
        </ScrollView>
      ) : wide ? (
        <View style={[styles.wideBody, { paddingHorizontal: 20 }]}>
          <View style={{ width: 320 }}>
            {searchField}
            {toc}
          </View>
          <View style={[styles.wideDivider, { backgroundColor: theme.line }]} />
          {content}
        </View>
      ) : phoneOpen && active ? (
        <View style={{ flex: 1, paddingHorizontal: 12 }}>{content}</View>
      ) : (
        <View style={{ flex: 1, paddingHorizontal: 12 }}>
          {searchField}
          {toc}
        </View>
      )}
    </View>
  );
}

function SpacePill({
  label,
  icon,
  active,
  onPress,
  theme,
}: {
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  active: boolean;
  onPress: () => void;
  theme: ReturnType<typeof useTheme>;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="tab"
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      style={({ pressed }) => [
        styles.spacePill,
        {
          backgroundColor: active ? theme.accent : theme.surface,
          borderColor: active ? theme.accent : theme.line,
          opacity: pressed ? 0.75 : 1,
        },
      ]}
    >
      <Ionicons name={icon} size={13} color={active ? theme.onAccent : theme.textSecondary} />
      <Text style={{ color: active ? theme.onAccent : theme.textSecondary, fontSize: 12.5, fontWeight: '700' }}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 10, paddingBottom: 6 },
  iconBtn: { width: 40, height: 40, borderRadius: 20, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 18, fontWeight: '800' },
  spaceRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingBottom: 8 },
  spacePill: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 11, paddingVertical: 6, borderRadius: 999, borderWidth: 1 },
  wideBody: { flex: 1, flexDirection: 'row', gap: 16, maxWidth: 1220, width: '100%', alignSelf: 'center', paddingTop: 6 },
  tocWide: { flex: 1 },
  wideDivider: { width: 1, marginVertical: 8 },
  groupHead: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 8, paddingTop: 10, paddingBottom: 4 },
  groupTitle: { fontSize: 11, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.5 },
  tocRow: { paddingHorizontal: 9, paddingVertical: 8, borderRadius: 10, borderLeftWidth: 2 },
  sectionPath: { fontSize: 11.5, fontWeight: '700', marginBottom: 8 },
  backToList: { flexDirection: 'row', alignItems: 'center', gap: 3, paddingVertical: 8 },
  searchField: { flexDirection: 'row', alignItems: 'center', gap: 7, borderRadius: 14, borderWidth: 1, paddingHorizontal: 12, marginBottom: 6 },
  rawHint: { flexDirection: 'row', alignItems: 'center', gap: 7, borderRadius: 12, borderWidth: 1, padding: 10, marginBottom: 10 },
  rawFile: { flexDirection: 'row', alignItems: 'center', gap: 7, borderRadius: 12, borderWidth: 1, padding: 10, marginBottom: 14 },
  denied: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, padding: 24 },
  deniedBtn: { paddingHorizontal: 18, paddingVertical: 11, borderRadius: 14, marginTop: 6 },
});
