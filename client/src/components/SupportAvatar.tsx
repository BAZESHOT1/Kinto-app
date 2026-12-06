import React from 'react';
import { View } from 'react-native';
import { Image } from 'expo-image';
import { useTheme } from '../theme/useTheme';

/** Аватарка чата «Поддержка»: логотип Kinto. */
export function SupportAvatar({ size = 54, radius = 14 }: { size?: number; radius?: number }) {
  const theme = useTheme();
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        backgroundColor: theme.surfacePressed,
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
      }}
    >
      <Image source={require('../../assets/logo.png')} style={{ width: size * 0.7, height: size * 0.7 }} contentFit="contain" />
    </View>
  );
}
