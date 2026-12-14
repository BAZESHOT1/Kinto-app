import React from 'react';
import { Stack } from 'expo-router';

/** Группа экранов авторизации: без шапки, прозрачна — виден единый корневой фон (theme.background + NeonBackground в app/_layout.tsx). */
export default function AuthLayout() {
  return <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: 'transparent' } }} />;
}
