/** Админка Mini: очередь модерации и переключатель автоодобрения. */
import React from 'react';
import { Pressable, Switch, Text, View } from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as api from '../../data/api';
import { useTheme } from '../../theme/useTheme';

export function MiniPanel() {
  const theme = useTheme();
  const qc = useQueryClient();
  const [status, setStatus] = React.useState('pending');
  const settings = useQuery({ queryKey: ['admin', 'mini', 'settings'], queryFn: () => api.api.adminMiniSettings() });
  const apps = useQuery({ queryKey: ['admin', 'mini', 'apps', status], queryFn: () => api.api.adminMiniApps(status), refetchInterval: 20_000 });
  const review = async (id: string, st: string) => {
    await api.api.adminMiniReview(id, st);
    void qc.invalidateQueries({ queryKey: ['admin', 'mini'] });
  };
  return (
    <View style={{ gap: 12 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 14, borderRadius: 16, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surface }}>
        <View style={{ flex: 1, paddingRight: 10 }}>
          <Text style={{ color: theme.textPrimary, fontWeight: '800' }}>Автоодобрение</Text>
          <Text style={{ color: theme.textSecondary, fontSize: 12 }}>Новые приложения публикуются без проверки</Text>
        </View>
        <Switch
          value={settings.data?.autoApprove === true}
          onValueChange={(v) => void api.api.adminMiniSetAutoApprove(v).then(() => qc.invalidateQueries({ queryKey: ['admin', 'mini', 'settings'] }))}
        />
      </View>
      <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
        {[['pending', 'Очередь'], ['approved', 'Опубликованы'], ['rejected', 'Отклонены'], ['suspended', 'Приостановлены']].map(([k, l]) => (
          <Pressable key={k} onPress={() => setStatus(k!)} style={{ paddingHorizontal: 12, height: 34, borderRadius: 17, justifyContent: 'center', backgroundColor: status === k ? theme.accent : theme.surface }}>
            <Text style={{ color: status === k ? theme.onAccent : theme.textPrimary, fontWeight: '700' }}>{l}</Text>
          </Pressable>
        ))}
      </View>
      {(apps.data?.apps ?? []).map((a) => (
        <View key={a.id} style={{ padding: 14, borderRadius: 16, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surface, gap: 4 }}>
          <Text style={{ color: theme.textPrimary, fontWeight: '800', fontSize: 16 }}>{a.name}</Text>
          <Text style={{ color: theme.textSecondary }}>{a.description || 'Без описания'}</Text>
          <Text style={{ color: theme.textDisabled, fontSize: 12 }}>{a.url}</Text>
          <Text style={{ color: theme.textDisabled, fontSize: 12 }}>Права: {a.scopes.join(', ') || 'нет'}</Text>
          <View style={{ flexDirection: 'row', gap: 16, marginTop: 8 }}>
            {a.status !== 'approved' ? <Pressable onPress={() => void review(a.id, 'approved')}><Text style={{ color: theme.success, fontWeight: '700' }}>Одобрить</Text></Pressable> : null}
            {a.status !== 'rejected' ? <Pressable onPress={() => void review(a.id, 'rejected')}><Text style={{ color: theme.danger, fontWeight: '700' }}>Отклонить</Text></Pressable> : null}
            {a.status === 'approved' ? <Pressable onPress={() => void review(a.id, 'suspended')}><Text style={{ color: theme.warning, fontWeight: '700' }}>Приостановить</Text></Pressable> : null}
          </View>
        </View>
      ))}
      {apps.data && !apps.data.apps.length ? <Text style={{ color: theme.textSecondary }}>Пусто</Text> : null}
    </View>
  );
}
