/**
 * Единственный QueryClient приложения.
 *
 * Живёт отдельным модулем (а не константой в app/_layout.tsx), чтобы
 * не-экранные слои могли работать с кэшем напрямую: например, выход из
 * аккаунта (data/auth.ts) очищает данные ленты, а не оставляет их
 * следующему пользователю этого устройства.
 */
import { QueryClient } from '@tanstack/react-query';

export const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
});
