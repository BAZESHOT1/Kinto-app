import React from 'react';
import { Stack } from 'expo-router';

/**
 * Группа экранов авторизации: без шапки, прозрачна — виден единый корневой фон
 * (theme.background + NeonBackground в app/_layout.tsx). Переход между
 * login/register/verify — спокойный fade: auth-поток не должен «прыгать».
 */
export default function AuthLayout() {
  return (
    <Stack
      screenOptions={{
        headerShown: false,
        animation: 'fade',
        contentStyle: { backgroundColor: 'transparent' },
      }}
    />
  );
}
