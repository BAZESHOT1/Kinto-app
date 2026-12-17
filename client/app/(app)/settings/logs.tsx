/** Журнал приложения: просмотр, фильтры ([ble], [kmesh]…), сбои и отправка отчёта в поддержку. */
import React from 'react';
import { Alert, Platform, Pressable, Share, StyleSheet, Text, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { useQueryClient } from '@tanstack/react-query';
import { useTheme } from '../../../src/theme/useTheme';
import { GlassCard, SettingsPage, SettingsSection } from '../../../src/components/settings/SettingsUI';
import {
  clearAppLog,
  formatLogLine,
  getAppLog,
  subscribeAppLog,
  type LogEntry,
} from '../../../src/debug/appLog';
import {
  buildDiagnosticBundle,
  clearCrashLog,
  formatCrashEntry,
  getCrashLog,
  subscribeCrashLog,
} from '../../../src/diagnostics/crashLog';
import { useChats } from '../../../src/data/queries';
import { sendMessage } from '../../../src/data/messaging';
import { useStore } from '../../../src/state/useStore';
import type { Chat } from '../../../src/data/api';

type Filter = 'all' | 'ble' | 'kmesh' | 'module' | 'errors';

const FILTERS: Array<{ key: Filter; label: string }> = [
  { key: 'all', label: 'Все' },
  { key: 'ble', label: 'BLE' },
  { key: 'kmesh', label: 'KMesh' },
  { key: 'module', label: 'Модуль' },
  { key: 'errors', label: 'Ошибки' },
];

function matches(entry: LogEntry, filter: Filter): boolean {
  const t = entry.text.toLowerCase();
  switch (filter) {
    case 'ble':
      return t.includes('[ble]');
    case 'kmesh':
      return t.includes('[kmesh]');
    case 'module':
      return t.includes('[module]') || t.includes('[msg]');
    case 'errors':
      return entry.level === 'error' || entry.level === 'warn';
    default:
      return true;
  }
}

function supportChatId(chats: Chat[] | undefined): string | undefined {
  return chats?.find((c) => c.type === 'support')?.id;
}

/** Memo-строка журнала: FlashList рециклит ячейки, фильтр не перерисовывает всё. */
const LogLine = React.memo(function LogLine({ entry, color }: { entry: LogEntry; color: string }) {
  return (
    <Text selectable style={[styles.line, { color }]}>
      {formatLogLine(entry)}
    </Text>
  );
});

export default function LogsScreen() {
  const theme = useTheme();
  const [, bump] = React.useReducer((n: number) => n + 1, 0);
  const [filter, setFilter] = React.useState<Filter>('all');
  const [sending, setSending] = React.useState(false);
  const qc = useQueryClient();
  const chatsQuery = useChats();
  const pushToast = useStore((s) => s.pushToast);
  React.useEffect(() => {
    const unsubLog = subscribeAppLog(bump);
    const unsubCrash = subscribeCrashLog(bump);
    return () => {
      unsubLog();
      unsubCrash();
    };
  }, []);

  const all = getAppLog();
  const rows = all.filter((e) => matches(e, filter)).slice(-400);
  const crashes = getCrashLog();
  const recentCrashes = [...crashes].reverse().slice(0, 10);
  const color = React.useCallback(
    (level: LogEntry['level']) =>
      level === 'error' ? '#e5484d' : level === 'warn' ? '#e0a100' : theme.textSecondary,
    [theme.textSecondary],
  );
  const renderLog = React.useCallback(
    ({ item }: { item: LogEntry }) => <LogLine entry={item} color={color(item.level)} />,
    [color],
  );
  const keyLog = React.useCallback((entry: LogEntry, index: number) => `${entry.at}-${index}`, []);
  const typeLog = React.useCallback((entry: LogEntry) => entry.level, []);

  const share = () => {
    const text = all.filter((e) => matches(e, filter)).map(formatLogLine).join('\n');
    void Share.share({ message: text || 'Журнал пуст', title: 'Журнал Kinto' }).catch(() => undefined);
  };

  /** Отчёт в поддержку: обычный текст сообщения в служебный чат поддержки (без вложений). */
  const sendReport = React.useCallback(async () => {
    if (sending) return;
    setSending(true);
    try {
      let supportId = supportChatId(chatsQuery.data);
      if (!supportId) {
        const fresh = await chatsQuery.refetch().catch(() => null);
        supportId =
          supportChatId(fresh?.data) ??
          qc.getQueriesData<Chat[]>({ queryKey: ['chats'] }).map(([, data]) => supportChatId(data)).find(Boolean);
      }
      if (!supportId) {
        pushToast({ kind: 'error', message: 'Служба поддержки недоступна' });
        return;
      }
      const state = useStore.getState();
      const username = state.me?.username ?? state.session?.username ?? '';
      const sent = await sendMessage(supportId, { text: buildDiagnosticBundle() }, 'text', username);
      if ((sent as { failed?: boolean }).failed) {
        pushToast({ kind: 'error', message: 'Не удалось отправить отчёт — проверьте связь и попробуйте ещё раз' });
        return;
      }
      pushToast({ kind: 'success', message: 'Отчёт отправлен в поддержку' });
      void qc.invalidateQueries({ queryKey: ['chats'] });
      void qc.invalidateQueries({ queryKey: ['messages', supportId] });
    } catch {
      pushToast({ kind: 'error', message: 'Не удалось отправить отчёт — проверьте связь и попробуйте ещё раз' });
    } finally {
      setSending(false);
    }
    // chatsQuery.data намеренно не в зависимостях: отсутствующий чат поддержки
    // добираем refetch-ом в день отправки, а не пересобираем обработчик.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sending, qc, pushToast]);

  const confirmSendReport = () => {
    const logCount = Math.min(20, getAppLog().length);
    const crashCount = getCrashLog().length;
    const text = `Отправить в чат поддержки отчёт о работе приложения?\n\nВ него войдёт: записей журнала — ${logCount}, сбоев — ${crashCount}. Токены, ключи и содержимое чатов туда не попадают.`;
    if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.confirm === 'function') {
      if (window.confirm(text)) void sendReport();
      return;
    }
    Alert.alert('Отправить отчёт в поддержку', text, [
      { text: 'Отмена', style: 'cancel' },
      { text: 'Отправить', onPress: () => void sendReport() },
    ]);
  };

  return (
    <SettingsPage title="Журнал" subtitle={`Строк в памяти: ${all.length}`}>
      <SettingsSection title="Фильтр" delay={0}>
        <View style={styles.chips}>
          {FILTERS.map((f) => (
            <Pressable
              key={f.key}
              onPress={() => setFilter(f.key)}
              accessibilityRole="button"
              accessibilityLabel={`Фильтр журнала: ${f.label}`}
              accessibilityState={{ selected: filter === f.key }}
              style={[
                styles.chip,
                {
                  borderColor: theme.glassBorder,
                  backgroundColor: filter === f.key ? theme.accent : theme.glass,
                },
              ]}
            >
              <Text style={{ color: filter === f.key ? '#fff' : theme.textPrimary, fontSize: 13, fontWeight: '600' }}>
                {f.label}
              </Text>
            </Pressable>
          ))}
        </View>
        <View style={[styles.chips, { marginTop: 8 }]}>
          <Pressable onPress={share} accessibilityRole="button" accessibilityLabel="Поделиться журналом" style={[styles.chip, { borderColor: theme.glassBorder, backgroundColor: theme.glass }]}>
            <Text style={{ color: theme.textPrimary, fontSize: 13, fontWeight: '600' }}>Поделиться</Text>
          </Pressable>
          <Pressable
            onPress={() => clearAppLog()}
            accessibilityRole="button"
            accessibilityLabel="Очистить журнал"
            style={[styles.chip, { borderColor: theme.glassBorder, backgroundColor: theme.glass }]}
          >
            <Text style={{ color: theme.textPrimary, fontSize: 13, fontWeight: '600' }}>Очистить</Text>
          </Pressable>
        </View>
      </SettingsSection>

      <SettingsSection title={`Сбои (${crashes.length})`} delay={20}>
        <GlassCard>
          <View style={{ padding: 10 }}>
            {recentCrashes.length === 0 ? (
              <Text style={{ color: theme.textDisabled, fontSize: 12.5 }}>Сбоев не зафиксировано.</Text>
            ) : (
              recentCrashes.map((entry, index) => (
                <Text key={`${entry.ts}-${index}`} selectable numberOfLines={2} style={[styles.line, { color: theme.danger }]}>
                  {formatCrashEntry(entry)}
                </Text>
              ))
            )}
            {crashes.length > 0 ? (
              <View style={[styles.chips, { marginTop: 8 }]}>
                <Pressable
                  onPress={() => clearCrashLog()}
                  accessibilityRole="button"
                  accessibilityLabel="Очистить список сбоев"
                  style={[styles.chip, { borderColor: theme.glassBorder, backgroundColor: theme.glass }]}
                >
                  <Text style={{ color: theme.textPrimary, fontSize: 13, fontWeight: '600' }}>Очистить сбои</Text>
                </Pressable>
              </View>
            ) : null}
          </View>
        </GlassCard>
        <Pressable
          onPress={confirmSendReport}
          disabled={sending}
          accessibilityRole="button"
          accessibilityLabel="Отправить отчёт в поддержку"
          accessibilityState={{ disabled: sending, busy: sending }}
          style={({ pressed }) => [
            styles.sendButton,
            { backgroundColor: theme.accent, opacity: sending || pressed ? 0.75 : 1 },
          ]}
        >
          <Text style={{ color: theme.onAccent, fontSize: 14, fontWeight: '700' }}>
            {sending ? 'Отправка…' : 'Отправить отчёт в поддержку'}
          </Text>
        </Pressable>
        <Text style={{ color: theme.textDisabled, fontSize: 11.5, marginTop: 8, lineHeight: 16 }}>
          В чат поддержки уйдёт текст: версия, платформа, тема, флаги транспорта, последние сбои и строки журнала. Токены, ключи и содержимое чатов не отправляются.
        </Text>
      </SettingsSection>

      <SettingsSection title={`Записи (${rows.length})`} delay={40}>
        <GlassCard>
          <View style={{ height: 520 }}>
            <FlashList
              data={rows}
              renderItem={renderLog}
              keyExtractor={keyLog}
              getItemType={typeLog}
              estimatedItemSize={17}
              contentContainerStyle={{ padding: 10 }}
              nestedScrollEnabled
              showsVerticalScrollIndicator={false}
              ListEmptyComponent={
                <Text style={{ color: theme.textDisabled, fontSize: 12.5 }}>Записей нет.</Text>
              }
            />
          </View>
        </GlassCard>
      </SettingsSection>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 8 },
  line: { fontSize: 11, lineHeight: 15, fontFamily: 'monospace', marginBottom: 2 },
  sendButton: { marginTop: 10, borderRadius: 999, paddingVertical: 12, paddingHorizontal: 18, alignItems: 'center', justifyContent: 'center' },
});
