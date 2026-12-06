/** Окно согласия: показывает только те права, о которых нужно спросить; username и почту отказать нельзя. */
import React from 'react';
import { Modal, Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { MINI_SCOPES } from '../../data/api';
import { useTheme } from '../../theme/useTheme';

export interface ConsentRequest {
  appName: string;
  origin: string;
  scopes: string[];
  /** Новые права (приложение расширило запрос) — подсказка в заголовке. */
  isUpdate: boolean;
}

export function ConsentSheet({ request, onDone }: {
  request: ConsentRequest | null;
  /** allow/deny — решение пользователя; null — отмена (приложение не открывается / запрос отклонён). */
  onDone: (result: { allow: string[]; deny: string[] } | null) => void;
}) {
  const theme = useTheme();
  const [on, setOn] = React.useState<Record<string, boolean>>({});
  React.useEffect(() => {
    if (request) setOn(Object.fromEntries(request.scopes.map((s) => [s, true])));
  }, [request]);
  if (!request) return null;
  const meta = (id: string) => MINI_SCOPES.find((m) => m.id === id);
  const submit = () => onDone({
    allow: request.scopes.filter((s) => meta(s)?.locked || on[s]),
    deny: request.scopes.filter((s) => !meta(s)?.locked && !on[s]),
  });
  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => onDone(null)}>
      <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center', padding: 20 }} onPress={() => onDone(null)}>
        <Pressable onPress={() => undefined} style={{ width: '100%', maxWidth: 420, borderRadius: 22, padding: 20, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.line }}>
          <Text style={{ color: theme.textPrimary, fontSize: 20, fontWeight: '800' }}>{request.appName}</Text>
          <Text style={{ color: theme.textSecondary, fontSize: 12, marginTop: 4 }}>{request.origin}</Text>
          <Text style={{ color: theme.textPrimary, fontWeight: '700', marginTop: 14 }}>
            {request.isUpdate ? 'Приложение запрашивает новые разрешения:' : 'Приложение запрашивает доступ:'}
          </Text>
          <View style={{ marginTop: 10, gap: 10 }}>
            {request.scopes.map((s) => {
              const m = meta(s);
              const locked = Boolean(m?.locked);
              const checked = locked || Boolean(on[s]);
              return (
                <Pressable key={s} disabled={locked} onPress={() => setOn((o) => ({ ...o, [s]: !o[s] }))}
                  accessibilityRole="checkbox" accessibilityState={{ checked, disabled: locked }}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 10, opacity: locked ? 0.8 : 1 }}>
                  <Ionicons name={locked ? 'lock-closed' : checked ? 'checkbox' : 'square-outline'} size={22} color={checked ? theme.accent : theme.textSecondary} />
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: theme.textPrimary }}>{m?.label ?? s}</Text>
                    {m?.hint ? <Text style={{ color: theme.textSecondary, fontSize: 12 }}>{m.hint}</Text> : null}
                  </View>
                </Pressable>
              );
            })}
          </View>
          <Text style={{ color: theme.textDisabled, fontSize: 12, marginTop: 14 }}>
            Приложение не получает доступ к вашему аккаунту и переписке. От запрещённых данных Kinto отклоняет запросы приложения; изменить решение можно в любой момент.
          </Text>
          <View style={{ flexDirection: 'row', gap: 10, marginTop: 16 }}>
            <Pressable onPress={() => onDone(null)} accessibilityRole="button" style={{ flex: 1, height: 48, borderRadius: 14, backgroundColor: theme.surfacePressed, alignItems: 'center', justifyContent: 'center' }}>
              <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>Отмена</Text>
            </Pressable>
            <Pressable onPress={submit} accessibilityRole="button" style={{ flex: 1.4, height: 48, borderRadius: 14, backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center' }}>
              <Text style={{ color: theme.onAccent, fontWeight: '800' }}>Продолжить</Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
