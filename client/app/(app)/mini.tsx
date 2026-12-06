import React from 'react';
import { FlatList, Pressable, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import * as api from '../../src/data/api';
import { type MiniApp } from '../../src/data/api';
import { useTheme } from '../../src/theme/useTheme';
import { TabSlide } from '../../src/components/transitions/TabSlide';
import { Avatar } from '../../src/components/Avatar';

/** Магазин мини-приложений Kinto. */
function MiniScreen() {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const [q, setQ] = React.useState('');
  const [debounced, setDebounced] = React.useState('');
  React.useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  const apps = useQuery({ queryKey: ['mini', 'apps', debounced], queryFn: () => api.api.miniApps(debounced) });
  const cols = width >= 1100 ? 3 : width >= 700 ? 2 : 1;

  // Согласие на права показывается при запуске (и только если оно ещё не получено).
  const open = (a: MiniApp) => router.push({ pathname: '/mini-app', params: { id: a.id } } as never);

  return (
    <View style={{ flex: 1 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 12 }}>
        <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, height: 46, paddingHorizontal: 14, borderRadius: 16, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.line }}>
          <Ionicons name="search" size={18} color={theme.textSecondary} />
          <TextInput
            value={q}
            onChangeText={setQ}
            placeholder="Поиск приложений"
            placeholderTextColor={theme.textSecondary}
            style={{ flex: 1, color: theme.textPrimary, fontSize: 16 }}
            accessibilityLabel="Поиск мини-приложений"
          />
        </View>
        <Pressable
          onPress={() => router.push('/mini-dev' as never)}
          accessibilityRole="button"
          accessibilityLabel="Мои приложения"
          style={{ height: 46, paddingHorizontal: 14, borderRadius: 16, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.line, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6 }}
        >
          <Ionicons name="code-slash-outline" size={18} color={theme.textPrimary} />
          <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>Мои</Text>
        </Pressable>
      </View>

      <FlatList
        key={cols}
        data={apps.data?.apps ?? []}
        numColumns={cols}
        keyExtractor={(a) => a.id}
        contentContainerStyle={{ paddingBottom: 120 }}
        ListEmptyComponent={
          <Text style={{ color: theme.textSecondary, textAlign: 'center', marginTop: 40 }}>
            {apps.isLoading ? 'Загрузка…' : apps.isError ? 'Не удалось загрузить каталог' : 'Приложений пока нет'}
          </Text>
        }
        renderItem={({ item }) => (
          <Pressable
            onPress={() => open(item)}
            accessibilityRole="button"
            accessibilityLabel={`Открыть ${item.name}`}
            style={({ pressed }) => ({ flex: 1 / cols, margin: 5, padding: 14, borderRadius: 18, backgroundColor: pressed ? theme.surfacePressed : theme.surface, borderWidth: 1, borderColor: theme.line, flexDirection: 'row', gap: 12, alignItems: 'center' })}
          >
            <Avatar name={item.name} size={52} radius={14} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ color: theme.textPrimary, fontSize: 17, fontWeight: '700' }} numberOfLines={1}>{item.name}</Text>
              <Text style={{ color: theme.textSecondary, fontSize: 13, marginTop: 2 }} numberOfLines={2}>{item.description || 'Без описания'}</Text>
            </View>
          </Pressable>
        )}
      />

    </View>
  );
}

export default function MiniRoute() {
  return (
    <TabSlide>
      <MiniScreen />
    </TabSlide>
  );
}
