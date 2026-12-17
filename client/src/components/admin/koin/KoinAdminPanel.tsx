/**
 * Админ → Koin: экономический конфиг и управление балансами пользователей.
 * Вкладки «Пользователи» и «Экономика»; деньги двигает только Hub (ledger),
 * панель показывает суммы в KOIN и предупреждает о последствиях настроек.
 */
import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../../theme/useTheme';
import { KoinUsersPanel } from './KoinUsersPanel';
import { KoinEconomyPanel } from './KoinEconomyPanel';

type SubTab = 'users' | 'economy';

const TABS: { id: SubTab; label: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { id: 'users', label: 'Пользователи', icon: 'people-outline' },
  { id: 'economy', label: 'Экономика', icon: 'options-outline' },
];

export function KoinAdminPanel() {
  const theme = useTheme();
  const [tab, setTab] = useState<SubTab>('users');
  return (
    <View>
      <View
        style={{
          flexDirection: 'row',
          gap: 4,
          padding: 4,
          borderRadius: 14,
          borderWidth: 1,
          borderColor: theme.glassBorder,
          backgroundColor: theme.glass,
          marginBottom: 12,
        }}
      >
        {TABS.map((item) => {
          const active = tab === item.id;
          return (
            <Pressable
              key={item.id}
              onPress={() => setTab(item.id)}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              accessibilityLabel={`Koin: ${item.label}`}
              style={({ pressed }) => ({
                flex: 1,
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                paddingVertical: 8,
                borderRadius: 10,
                backgroundColor: active ? theme.accentSoft : pressed ? theme.surfacePressed : 'transparent',
              })}
            >
              <Ionicons name={item.icon} size={15} color={active ? theme.accent : theme.textSecondary} />
              <Text style={{ color: active ? theme.accent : theme.textSecondary, fontSize: 12.5, fontWeight: '700' }}>
                {item.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {tab === 'users' ? <KoinUsersPanel /> : <KoinEconomyPanel />}
    </View>
  );
}
