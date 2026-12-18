/**
 * Старый экран админки заменён отдельным админ-SPA: на web он встраивается
 * через iframe на /admin-web, на native открывается в WebView.
 * Маршрут /admin оставлен редиректом, чтобы старые ссылки и диплинки не ломались.
 */
import React from 'react';
import { Redirect } from 'expo-router';

export default function AdminRedirect() {
  return <Redirect href={'/admin-web' as never} />;
}
