import React from 'react';
import { Image as RNImage, Text, View } from 'react-native';
import { miniImageUrl, type MiniApp } from '../../data/api';
import { useTheme } from '../../theme/useTheme';

/** Иконка приложения: загруженная или буква на цветном фоне. */
export function AppIcon({ app, size }: { app: Pick<MiniApp, 'name' | 'iconUrl'>; size: number }) {
  const theme = useTheme();
  const uri = miniImageUrl(app.iconUrl);
  if (uri) return <RNImage source={{ uri }} style={{ width: size, height: size, borderRadius: size * 0.24, backgroundColor: theme.surface }} />;
  return (
    <View style={{ width: size, height: size, borderRadius: size * 0.24, backgroundColor: theme.accentSoft, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ color: theme.accent, fontWeight: '800', fontSize: size * 0.42 }}>{(app.name || '?').slice(0, 1).toUpperCase()}</Text>
    </View>
  );
}
