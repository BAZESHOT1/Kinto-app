/**
 * Приватность: кто может приглашать в группы/каналы и список заблокированных.
 * Данные — GET /v1/me и GET /v1/me/blocked, без локальных заглушек.
 */
import { isGeoEnabled, setGeoEnabled } from '../../../src/geo/geoCollector';
import React from 'react';
import { ActivityIndicator, Alert, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { MotiView } from 'moti';
import { useTheme } from '../../../src/theme/useTheme';
import { motion } from '../../../src/theme/motion';
import { useReducedMotion } from '../../../src/components/useReducedMotion';
import {
  GlassCard,
  SettingsPage,
  SettingsRow,
  SettingsSection,
} from '../../../src/components/settings/SettingsUI';
import { EmptyState } from '../../../src/components/EmptyState';
import { SettingsRowsSkeleton } from '../../../src/components/skeletons/PageSkeletons';
import { Avatar } from '../../../src/components/Avatar';
import { Btn } from '../../../src/components/Btn';
import {
  useBlockedUsers,
  useSetBlock,
  useMe,
  useUpdateProfile,
  humanError,
} from '../../../src/data/queries';
import { useStore } from '../../../src/state/useStore';
import { ApiError, downloadMyExport } from '../../../src/data/api';
import { useDataSaverActive, useDataSaverMode, useDataSaverStore, type DataSaverMode } from '../../../src/data/dataSaver';

/** Кто может добавлять пользователя в группы и каналы напрямую. */
type InvitePrivacy = 'everyone' | 'shared' | 'chat' | 'nobody';

const INVITE_OPTIONS: { value: InvitePrivacy; title: string; subtitle: string }[] = [
  { value: 'everyone', title: 'Все', subtitle: 'Любой пользователь может добавить вас без подтверждения' },
  { value: 'shared', title: 'Только из общих групп', subtitle: 'Участники групп, где вы состоите' },
  { value: 'chat', title: 'С кем есть личный чат', subtitle: 'Только те, с кем вы уже переписывались' },
  { value: 'nobody', title: 'Никто', subtitle: 'Вас нельзя добавить в группу или канал напрямую' },
];

type CallPrivacy = 'everyone' | 'chats' | 'nobody';
const CALL_OPTIONS: { value: CallPrivacy; title: string; subtitle: string }[] = [
  { value: 'everyone', title: 'Все', subtitle: 'Вам может позвонить любой пользователь' },
  { value: 'chats', title: 'С кем есть чат', subtitle: 'Только те, с кем у вас есть личный чат' },
  { value: 'nobody', title: 'Никто', subtitle: 'Звонки в личных чатах отключены: вам предложат написать сообщение' },
];

function GeoConsentSection() {
  const theme = useTheme();
  const [on, setOn] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [note, setNote] = React.useState('');
  React.useEffect(() => {
    let alive = true;
    void isGeoEnabled().then((v) => { if (alive) setOn(v); });
    return () => { alive = false; };
  }, []);
  const toggle = async () => {
    setBusy(true);
    setNote('');
    const res = await setGeoEnabled(!on);
    if (res.ok) setOn(!on);
    else setNote(res.reason ?? 'Не удалось изменить настройку');
    setBusy(false);
  };
  return (
    <SettingsSection title="Коллективная карта модулей" delay={160}>
      <GlassCard>
        <SettingsRow
          icon="map-outline"
          title="Участвовать в коллективной карте"
          subtitle={on ? 'Включено: пока приложение открыто' : 'Выключено'}
          disabled={busy}
          onPress={() => void toggle()}
          right={<Ionicons name={on ? 'toggle' : 'toggle-outline'} size={26} color={on ? theme.accent : theme.textDisabled} />}
        />
        <View style={{ paddingHorizontal: 12, paddingBottom: 12, gap: 6 }}>
          <Text style={{ color: theme.textSecondary, fontSize: 12.5, lineHeight: 18 }}>
            Если геопозиция разрешена устройству, приложение иногда (не чаще раза в 20 секунд, только пока оно открыто и подключён ваш модуль) берёт
            примерную геопозицию телефона и сопоставляет её с уровнем сигнала (RSSI) услышанных модулей. Эти измерения хранятся
            на сервере до 14 дней и нужны только для оценки положения и зоны покрытия стационарных узлов.
          </Text>
          <Text style={{ color: theme.textSecondary, fontSize: 12.5, lineHeight: 18 }}>
            Фоновое отслеживание не включается. Положение носимых модулей другим пользователям не показывается. При
            выключении ваши измерения удаляются.
          </Text>
          {note ? <Text style={{ color: theme.danger, fontSize: 12.5 }}>{note}</Text> : null}
        </View>
      </GlassCard>
    </SettingsSection>
  );
}

const DATA_SAVER_OPTIONS: { value: DataSaverMode; title: string; subtitle: string }[] = [
  { value: 'auto', title: 'Автоматически', subtitle: 'Только на мобильной сети и при медленном соединении' },
  { value: 'on', title: 'Всегда', subtitle: 'Фото и анимации грузятся только по нажатию' },
  { value: 'off', title: 'Никогда', subtitle: 'Медиа загружается всегда, как раньше' },
];

/** Экономия трафика: режим автозагрузки медиа (src/data/dataSaver.ts). Трёхпозиционный переключатель режима. */
function DataSaverSection() {
  const theme = useTheme();
  const mode = useDataSaverMode();
  const saverActive = useDataSaverActive();
  const setSaverMode = useDataSaverStore((s) => s.setMode);
  return (
    <SettingsSection
      title="Экономия трафика"
      delay={170}
      right={
        <Text style={{ color: theme.textDisabled, fontSize: 12, maxWidth: '55%', textAlign: 'right' }} numberOfLines={1}>
          {saverActive ? 'Сейчас активна' : 'Сейчас не активна'}
        </Text>
      }
    >
      <GlassCard>
        {DATA_SAVER_OPTIONS.map((option, index) => {
          const selected = mode === option.value;
          return (
            <Pressable
              key={option.value}
              onPress={() => setSaverMode(option.value)}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              accessibilityLabel={`${option.title}. ${option.subtitle}`}
              style={({ pressed }) => [
                styles.inviteRow,
                {
                  backgroundColor: selected ? theme.accentSoft : pressed ? theme.surfacePressed : 'transparent',
                  borderTopColor: theme.line,
                  borderTopWidth: index === 0 ? 0 : StyleSheet.hairlineWidth,
                },
              ]}
            >
              <View style={[styles.radio, { borderColor: selected ? theme.accent : theme.line, backgroundColor: selected ? theme.accent : 'transparent' }]}>
                {selected ? <Ionicons name="checkmark" size={14} color={theme.onAccent} /> : null}
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ color: theme.textPrimary, fontSize: 14.5, fontWeight: '600' }} numberOfLines={1}>
                  {option.title}
                </Text>
                <Text style={{ color: theme.textSecondary, fontSize: 12, marginTop: 1.5 }} numberOfLines={2}>
                  {option.subtitle}
                </Text>
              </View>
            </Pressable>
          );
        })}
      </GlassCard>
      <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17, marginTop: 8, paddingHorizontal: 4 }}>
        При активной экономии фото, альбомы и анимации не загружаются сами: вместо них — заглушка, картинка грузится
        по нажатию. Следующее голосовое в очереди не докачивается без нажатия, а видео, как и раньше, открываются
        только по нажатию. Уже загруженное медиа остаётся на месте, аватарки не затрагиваются.
      </Text>
    </SettingsSection>
  );
}

/**
 * Сохранение экспортного JSON — по образцу saveToDevice (src/data/files.ts):
 * web — скачивание blob через anchor, нативные — файл в кэше expo-file-system.
 * expo-sharing в проекте нет, поэтому нативно показываем путь (как saveToDevice).
 */
async function saveExportFile(filename: string, text: string): Promise<void> {
  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
  if (Platform.OS === 'web') {
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = safeName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    return;
  }
  const mod: any = await import('expo-file-system');
  const dir = mod.cacheDirectory ?? '';
  const path = `${dir}${safeName}`;
  await mod.writeAsStringAsync(path, text, { encoding: mod.EncodingType?.UTF8 ?? 'utf8' });
  Alert.alert('Данные экспортированы', `Сохранено в кэше устройства:\n${path}`);
}

function ExportDataSection() {
  const theme = useTheme();
  const pushToast = useStore((s) => s.pushToast);
  const [busy, setBusy] = React.useState(false);

  async function onExport() {
    if (busy) return;
    setBusy(true);
    try {
      const { text, filename } = await downloadMyExport();
      await saveExportFile(filename, text);
      pushToast({ kind: 'success', message: 'Данные экспортированы' });
    } catch (e: unknown) {
      if (e instanceof ApiError && e.code === 'export_too_large') {
        const count = (e.details as { count?: number } | undefined)?.count;
        pushToast({
          kind: 'error',
          message: count
            ? `Экспорт слишком большой: ${count} сообщений (лимит 100 000)`
            : 'Экспорт слишком большой: больше 100 000 сообщений',
        });
      } else {
        pushToast({ kind: 'error', message: humanError(e) });
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsSection title="Мои данные" delay={180}>
      <GlassCard>
        <SettingsRow
          icon="download-outline"
          title="Экспортировать мои данные"
          subtitle="JSON со всеми вашими чатами и сообщениями"
          disabled={busy}
          onPress={() => void onExport()}
          right={busy ? <ActivityIndicator size="small" color={theme.accent} /> : undefined}
        />
      </GlassCard>
    </SettingsSection>
  );
}

export default function PrivacyScreen() {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const blocked = useBlockedUsers();
  const setBlock = useSetBlock();
  const me = useMe();
  const updateProfile = useUpdateProfile();
  const pushToast = useStore((s) => s.pushToast);
  const [showInfo, setShowInfo] = React.useState(false);
  const [pendingInvite, setPendingInvite] = React.useState<InvitePrivacy | null>(null);

  const rows = blocked.data ?? [];
  const invitePrivacy =
    ((me.data as unknown as { invitePrivacy?: InvitePrivacy } | undefined)?.invitePrivacy as InvitePrivacy | undefined) ?? null;

  async function unblock(username: string) {
    try {
      await setBlock.mutateAsync({ username, blocked: false });
      pushToast({ kind: 'success', message: `@${username} разблокирован` });
    } catch (e: unknown) {
      pushToast({ kind: 'error', message: humanError(e) });
    }
  }

  async function chooseInvite(value: InvitePrivacy) {
    if (value === invitePrivacy || updateProfile.isPending) return;
    setPendingInvite(value);
    try {
      // invitePrivacy появится в контракте patchMe параллельно — приводим тип локально.
      await updateProfile.mutateAsync({ invitePrivacy: value } as unknown as { displayName?: string; bio?: string });
      pushToast({ kind: 'success', message: 'Настройка приглашений сохранена' });
    } catch (e: unknown) {
      pushToast({ kind: 'error', message: humanError(e) });
    } finally {
      setPendingInvite(null);
    }
  }

  return (
    <SettingsPage title="Приватность" subtitle="Приглашения, блокировки и как это работает">
      <SettingsSection
        title="Приглашения в группы и каналы"
        delay={0}
        right={me.isLoading ? undefined : invitePrivacy ? <SettingsInviteBadge value={invitePrivacy} /> : null}
      >
        {me.isLoading ? (
          <GlassCard>
            <SettingsRowsSkeleton rows={4} size={34} />
          </GlassCard>
        ) : me.isError ? (
          <GlassCard>
            <View style={{ padding: 14, gap: 8 }}>
              <Text style={{ color: theme.danger, fontSize: 13 }}>{humanError(me.error)}</Text>
              <Btn title="Повторить" size="s" variant="ghost" onPress={() => void me.refetch()} />
            </View>
          </GlassCard>
        ) : (
          <>
            <GlassCard>
              {INVITE_OPTIONS.map((option, index) => {
                const selected = invitePrivacy === option.value;
                const saving = pendingInvite === option.value;
                const disabled = updateProfile.isPending;
                return (
                  <MotiView
                    key={option.value}
                    from={reduced ? { opacity: 1 } : { opacity: 0, translateY: 6 }}
                    animate={{ opacity: 1, translateY: 0 }}
                    transition={
                      reduced
                        ? { type: 'timing', duration: 0 }
                        : { ...motion.spring, delay: Math.min(index, 10) * motion.staggerStepMs }
                    }
                  >
                    <Pressable
                      onPress={() => void chooseInvite(option.value)}
                      disabled={disabled}
                      accessibilityRole="radio"
                      accessibilityState={{ selected, disabled }}
                      accessibilityLabel={`${option.title}. ${option.subtitle}`}
                      style={({ pressed }) => [
                        styles.inviteRow,
                        {
                          backgroundColor: selected
                            ? theme.accentSoft
                            : pressed
                              ? theme.surfacePressed
                              : 'transparent',
                          borderTopColor: theme.line,
                          borderTopWidth: index === 0 ? 0 : StyleSheet.hairlineWidth,
                          opacity: disabled && !saving ? 0.6 : 1,
                        },
                      ]}
                    >
                      <View
                        style={[
                          styles.radio,
                          {
                            borderColor: selected ? theme.accent : theme.line,
                            backgroundColor: selected ? theme.accent : 'transparent',
                          },
                        ]}
                      >
                        {selected ? <Ionicons name="checkmark" size={14} color={theme.onAccent} /> : null}
                      </View>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={{ color: theme.textPrimary, fontSize: 14.5, fontWeight: '600' }} numberOfLines={1}>
                          {option.title}
                        </Text>
                        <Text style={{ color: theme.textSecondary, fontSize: 12, marginTop: 1.5 }} numberOfLines={2}>
                          {option.subtitle}
                        </Text>
                      </View>
                      {saving ? <ActivityIndicator size="small" color={theme.accent} /> : null}
                    </Pressable>
                  </MotiView>
                );
              })}
            </GlassCard>
            <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17, marginTop: 8, paddingHorizontal: 4 }}>
              Кто может добавлять вас в группы и каналы напрямую без вашего подтверждения. Приглашения от остальных
              будут отклонены.
            </Text>
          </>
        )}
      </SettingsSection>

      <SettingsSection title="Кто может мне звонить" delay={60}>
        <GlassCard>
          {CALL_OPTIONS.map((option, index) => {
            const current = (me.data as unknown as { callPrivacy?: CallPrivacy } | undefined)?.callPrivacy ?? 'everyone';
            const selected = current === option.value;
            return (
              <Pressable
                key={option.value}
                onPress={() => {
                  if (selected || updateProfile.isPending) return;
                  updateProfile
                    .mutateAsync({ callPrivacy: option.value } as unknown as { displayName?: string })
                    .then(() => pushToast({ kind: 'success', message: 'Настройка звонков сохранена' }))
                    .catch((e: unknown) => pushToast({ kind: 'error', message: humanError(e) }));
                }}
                accessibilityRole="radio"
                accessibilityState={{ selected }}
                accessibilityLabel={`${option.title}. ${option.subtitle}`}
                style={({ pressed }) => [
                  styles.inviteRow,
                  {
                    backgroundColor: selected ? theme.accentSoft : pressed ? theme.surfacePressed : 'transparent',
                    borderTopColor: theme.line,
                    borderTopWidth: index === 0 ? 0 : StyleSheet.hairlineWidth,
                  },
                ]}
              >
                <View style={[styles.radio, { borderColor: selected ? theme.accent : theme.line, backgroundColor: selected ? theme.accent : 'transparent' }]}>
                  {selected ? <Ionicons name="checkmark" size={14} color={theme.onAccent} /> : null}
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={{ color: theme.textPrimary, fontSize: 14.5, fontWeight: '600' }} numberOfLines={1}>{option.title}</Text>
                  <Text style={{ color: theme.textSecondary, fontSize: 12, marginTop: 1.5 }} numberOfLines={2}>{option.subtitle}</Text>
                </View>
              </Pressable>
            );
          })}
        </GlassCard>
        <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17, marginTop: 8, paddingHorizontal: 4 }}>
          Если звонить вам нельзя, звонящий увидит: «Пользователю нельзя позвонить, лучше напишите сообщение».
        </Text>
      </SettingsSection>

      <SettingsSection title="Заблокированные пользователи" delay={120} right={<Text style={{ color: theme.textDisabled, fontSize: 12 }}>{rows.length}</Text>}>
        {blocked.isLoading ? (
          <GlassCard>
            <SettingsRowsSkeleton rows={4} size={42} />
          </GlassCard>
        ) : blocked.isError ? (
          <GlassCard>
            <View style={{ padding: 14, gap: 8 }}>
              <Text style={{ color: theme.danger, fontSize: 13 }}>{humanError(blocked.error)}</Text>
              <Btn title="Повторить" size="s" variant="ghost" onPress={() => void blocked.refetch()} />
            </View>
          </GlassCard>
        ) : rows.length === 0 ? (
          <View style={{ minHeight: 220 }}>
            <EmptyState
              icon="ban-outline"
              title="Никого не заблокировали"
              subtitle="Заблокировать пользователя можно на его странице профиля."
            />
          </View>
        ) : (
          <GlassCard>
            {rows.map((u, index) => {
              const pending = setBlock.isPending && setBlock.variables?.username === u.username;
              return (
                <MotiView
                  key={u.userId}
                  from={reduced ? { opacity: 0 } : { opacity: 0, translateY: 6 }}
                  animate={{ opacity: 1, translateY: 0 }}
                  transition={
                    reduced
                      ? { type: 'timing', duration: 0 }
                      : { ...motion.spring, delay: Math.min(index, 10) * motion.staggerStepMs }
                  }
                >
                  <View style={[styles.row, { borderBottomColor: theme.line }]}>
                    <Avatar name={u.displayName || u.username} size={42} hasModule={false} hasNode={false} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={{ color: theme.textPrimary, fontSize: 14, fontWeight: '600' }} numberOfLines={1}>
                        {u.displayName || u.username}
                      </Text>
                      <Text style={{ color: theme.textSecondary, fontSize: 12, marginTop: 1 }} numberOfLines={1}>
                        @{u.username} · с {new Date(u.blockedAt).toLocaleDateString('ru-RU')}
                      </Text>
                    </View>
                    <Btn
                      title="Разблокировать"
                      size="s"
                      variant="ghost"
                      loading={pending}
                      onPress={() => void unblock(u.username)}
                      accessibilityLabel={`Разблокировать @${u.username}`}
                    />
                  </View>
                </MotiView>
              );
            })}
          </GlassCard>
        )}
      </SettingsSection>

      <GeoConsentSection />

      <DataSaverSection />

      <ExportDataSection />

      <SettingsSection title="Как это работает" delay={200}>
        <GlassCard>
          <SettingsRow
            icon="information-circle-outline"
            title="Как работает блокировка"
            subtitle="Коротко о последствиях"
            onPress={() => setShowInfo((v) => !v)}
            right={<Ionicons name={showInfo ? 'chevron-up' : 'chevron-down'} size={16} color={theme.textDisabled} />}
          />
          {showInfo ? (
            <View style={{ paddingHorizontal: 10, paddingBottom: 12, gap: 6 }}>
              <Text style={{ color: theme.textSecondary, fontSize: 12.5, lineHeight: 18 }}>
                Заблокированный пользователь не может писать вам и начинать новые чаты. Существующая переписка скрывается
                из списка чатов, но история на устройстве не удаляется.
              </Text>
              <Text style={{ color: theme.textSecondary, fontSize: 12.5, lineHeight: 18 }}>
                Блокировка не влияет на общие групповые чаты, где вы оба участники, и не уведомляет пользователя.
              </Text>
            </View>
          ) : null}
        </GlassCard>
      </SettingsSection>
    </SettingsPage>
  );
}

/** Компактная подпись текущего режима приглашений в шапке секции. */
function SettingsInviteBadge({ value }: { value: InvitePrivacy }) {
  const theme = useTheme();
  const label = INVITE_OPTIONS.find((option) => option.value === value)?.title ?? '';
  if (!label) return null;
  return (
    <Text style={{ color: theme.textDisabled, fontSize: 12, maxWidth: '55%', textAlign: 'right' }} numberOfLines={1}>
      {label}
    </Text>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 10,
    paddingVertical: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  inviteRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    paddingHorizontal: 10,
    paddingVertical: 11,
    minHeight: 48,
  },
  radio: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
