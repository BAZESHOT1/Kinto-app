/**
 * «Уведомления и звук»: звуки интерфейса, вибрация, уведомления о заявках
 * и управление приглушёнными чатами. Настройки хранятся на устройстве (kv).
 */
import React from 'react';
import { DeviceEventEmitter, Platform, Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../../src/theme/useTheme';
import { useIsWide } from '../../../src/theme/useIsWide';
import {
  GlassCard,
  SettingsPage,
  SettingsRow,
  SettingsSection,
  SettingsToggle,
} from '../../../src/components/settings/SettingsUI';
import { SettingsRowsSkeleton } from '../../../src/components/skeletons/PageSkeletons';
import { useChats, useMe, useUpdateProfile } from '../../../src/data/queries';
import { api } from '../../../src/data/api';
import { kv } from '../../../src/crypto/storage';
import { useStore, type ModuleNotify } from '../../../src/state/useStore';
import { ensureWebPushPermission, requestWebPushPermission } from '../../../src/push';
import { PUSH_SOUND_KEY, PUSH_VIBRATION_KEY } from '../../../src/push/pushPrefs';

/** Читает булеву настройку из localStorage/AsyncStorage. */
function useStoredToggle(
  key: string,
  eventName: string,
  defaultValue = true,
): [boolean, (v: boolean) => void] {
  const [value, setValue] = React.useState(defaultValue);

  React.useEffect(() => {
    let alive = true;
    void kv
      .get(key)
      .then((raw) => {
        if (alive) setValue(raw === null ? defaultValue : raw !== '0');
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [key]);

  const set = React.useCallback(
    (v: boolean) => {
      setValue(v);
      void kv.set(key, v ? '1' : '0').catch(() => undefined);
      // Внешние слушатели (useHaptics/useSounds) узнают об изменении сразу.
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        try {
          window.dispatchEvent(new Event(eventName));
        } catch {
          /* событие не критично */
        }
      } else {
        try {
          DeviceEventEmitter.emit(eventName);
        } catch {
          /* событие не критично */
        }
      }
    },
    [eventName],
  );

  return [value, set];
}

const MODULE_NOTIFY_OPTIONS: Array<{ key: ModuleNotify; icon: keyof typeof Ionicons.glyphMap; title: string; subtitle: string }> = [
  { key: 'all', icon: 'notifications-outline', title: 'Включить', subtitle: 'Уведомления системы и внутри приложения' },
  { key: 'inapp', icon: 'albums-outline', title: 'В приложении', subtitle: 'Только окна и подсказки внутри приложения' },
  { key: 'requests', icon: 'key-outline', title: 'Только запросы', subtitle: 'Внутри приложения: запрос доступа к частному модулю' },
  { key: 'off', icon: 'notifications-off-outline', title: 'Выключить полностью', subtitle: 'Не сообщать о модулях совсем' },
];

export default function NotificationsScreen() {
  const theme = useTheme();
  // На ПК вибрации нет — строку настроек показываем только на смартфоне.
  const wide = useIsWide();
  const chats = useChats();
  const mutedChats = useStore((s) => s.mutedChats);
  const toggleMuted = useStore((s) => s.toggleMuted);

  const moduleNotify = useStore((s) => s.moduleNotify);
  const setModuleNotify = useStore((s) => s.setModuleNotify);

  const [sounds, setSounds] = useStoredToggle('sg:sounds', 'sg-sounds-changed');
  const [haptics, setHaptics] = useStoredToggle('sg:haptics', 'sg-haptics-changed');
  const [requests, setRequests] = useStoredToggle('sg:notify-requests', 'sg-notify-requests-changed');
  const [hideContent, setHideContent] = useStoredToggle(
    'sg:notify-hide-content',
    'sg-notify-hide-content-changed',
    false,
  );
  // Групповые звонки: push и карточка внутри приложения отключаются на сервере (PATCH /v1/me).
  const meQuery = useMe();
  const updateMe = useUpdateProfile();
  const meExt = meQuery.data as unknown as { notifyGroupCalls?: boolean; notifyGroupCallsInApp?: boolean } | undefined;
  const groupCallsPush = meExt?.notifyGroupCalls !== false;
  const groupCallsInApp = meExt?.notifyGroupCallsInApp !== false;
  const setGroupCalls = React.useCallback(
    (patch: { notifyGroupCalls?: boolean; notifyGroupCallsInApp?: boolean }) => {
      void updateMe.mutateAsync(patch as unknown as { displayName?: string }).catch(() => undefined);
    },
    [updateMe],
  );
  const [pushStatus, setPushStatus] = React.useState<string>('не запрошено');
  React.useEffect(() => {
    if (Platform.OS !== 'web' || typeof Notification === 'undefined') return;
    setPushStatus(Notification.permission);
  }, []);
  const enableWebPush = React.useCallback(() => {
    void requestWebPushPermission().then((permission) => {
      setPushStatus(permission === 'unsupported' ? 'unsupported' : permission);
      if (permission === 'granted') void ensureWebPushPermission().catch(() => undefined);
    }).catch(() => undefined);
  }, []);

  const [pushSound, setPushSound] = useStoredToggle(PUSH_SOUND_KEY, 'sg-notify-push-sound-changed', true);
  const [pushVibration, setPushVibration] = useStoredToggle(PUSH_VIBRATION_KEY, 'sg-notify-push-vibration-changed', true);
  // Поля, которые пользователь уже трогал на этом экране: серверная подгрузка их не затирает.
  const pushPrefsTouched = React.useRef(new Set<string>());
  React.useEffect(() => {
    let alive = true;
    void api
      .getPushPreferences()
      .then((prefs) => {
        if (!alive || !prefs) return;
        const touched = pushPrefsTouched.current;
        if (!touched.has('hideContent')) setHideContent(prefs.hideContent === true);
        if (!touched.has('sound')) setPushSound(prefs.sound !== false);
        if (!touched.has('vibration')) setPushVibration(prefs.vibration !== false);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
    // Сеттеры useStoredToggle стабильны; эффект — один раз при монтировании.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Оптимистично ставим значение, синхронизируем с сервером (именно он формирует
  // push) и откатываем локальное зеркало при ошибке запроса.
  const applyPushPref = React.useCallback(
    (
      field: 'hideContent' | 'sound' | 'vibration',
      value: boolean,
      previous: boolean,
      apply: (v: boolean) => void,
    ) => {
      pushPrefsTouched.current.add(field);
      apply(value);
      void api.setPushPreferences({ [field]: value }).catch(() => {
        apply(previous);
        pushPrefsTouched.current.delete(field);
      });
    },
    [],
  );

  const changeHideContent = React.useCallback(
    (value: boolean) => applyPushPref('hideContent', value, hideContent, setHideContent),
    [applyPushPref, hideContent, setHideContent],
  );
  const changePushSound = React.useCallback(
    (value: boolean) => applyPushPref('sound', value, pushSound, setPushSound),
    [applyPushPref, pushSound, setPushSound],
  );
  const changePushVibration = React.useCallback(
    (value: boolean) => applyPushPref('vibration', value, pushVibration, setPushVibration),
    [applyPushPref, pushVibration, setPushVibration],
  );

  const chatTitles = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const c of chats.data ?? []) map.set(c.id, c.title);
    return map;
  }, [chats.data]);

  return (
    <SettingsPage title="Уведомления и звук" subtitle="Звуки, вибрация, заявки и приглушённые чаты">
      {/* ------------------------------------------------------- звуки ---- */}
      <SettingsSection title="Звук и отклик" delay={0}>
        <GlassCard>
          <SettingsToggle
            icon="volume-medium-outline"
            title="Звуки интерфейса"
            subtitle="Клики отправки и мягкий сигнал входящих"
            value={sounds}
            onValueChange={setSounds}
          />
          {!wide ? (
            <SettingsToggle
              icon="phone-portrait-outline"
              title="Вибрация (haptics)"
              subtitle="Тактильный отклик на поддерживаемых устройствах"
              value={haptics}
              onValueChange={setHaptics}
            />
          ) : null}
          <SettingsToggle
            icon="mail-unread-outline"
            title="Заявки и приглашения"
            subtitle="Сообщать о новых заявках в группы и приглашениях"
            value={requests}
            onValueChange={setRequests}
          />
        </GlassCard>
        <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17, marginTop: 8, paddingHorizontal: 4 }}>
          Настройки применяются на этом устройстве. Звук можно отключить отдельно для каждого чата ниже.
        </Text>
      </SettingsSection>

      {/* ------------------------------------------------ push-контент ----- */}
      <SettingsSection title="Push-уведомления" delay={30}>
        <GlassCard>
          {Platform.OS === 'web' ? (
            <SettingsRow
              icon="notifications-outline"
              title="Включить уведомления в браузере"
              subtitle={`Статус: ${pushStatus}. На iOS добавить Kinto на главный экран (PWA).`}
              onPress={enableWebPush}
            />
          ) : null}
          <SettingsToggle
            icon="eye-off-outline"
            title="Скрывать текст в уведомлениях"
            subtitle="Отправитель и текст → «Kinto · Новое сообщение»"
            value={hideContent}
            onValueChange={changeHideContent}
          />
          <SettingsToggle
            icon="volume-medium-outline"
            title="Звук уведомлений"
            subtitle="Системный звук при входящих push-уведомлениях"
            value={pushSound}
            onValueChange={changePushSound}
          />
          <SettingsToggle
            icon="phone-portrait-outline"
            title="Вибрация уведомлений"
            subtitle="Вибрация при входящих push-уведомлениях на телефоне"
            value={pushVibration}
            onValueChange={changePushVibration}
          />
        </GlassCard>
        <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17, marginTop: 8, paddingHorizontal: 4 }}>
          {hideContent
            ? 'Текст и имя отправителя не показываются на экране блокировки и в шторке.'
            : 'Уведомления показывают отправителя, группу/канал и текст сообщения.'}{' '}
          В секретных (E2E) чатах отправитель и текст скрываются всегда, независимо от этой настройки.
        </Text>
      </SettingsSection>

      <SettingsSection title="Групповые звонки" delay={45}>
        <GlassCard>
          <SettingsToggle
            icon="call-outline"
            title="Push о групповых звонках"
            subtitle="Системное уведомление, когда в группе начинается звонок"
            value={groupCallsPush}
            onValueChange={(v) => setGroupCalls({ notifyGroupCalls: v })}
          />
          <SettingsToggle
            icon="albums-outline"
            title="Карточка звонка в приложении"
            subtitle="Показывать входящий групповой звонок поверх экрана"
            value={groupCallsInApp}
            onValueChange={(v) => setGroupCalls({ notifyGroupCallsInApp: v })}
          />
        </GlassCard>
        <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17, marginTop: 8, paddingHorizontal: 4 }}>
          Личные звонки это не затрагивает. Присоединиться к идущему звонку можно из самого чата.
        </Text>
      </SettingsSection>

      <SettingsSection title="Модули kMesh" delay={52}>
        <GlassCard>
          {MODULE_NOTIFY_OPTIONS.map((o) => (
            <SettingsRow
              key={o.key}
              icon={o.icon}
              title={o.title}
              subtitle={o.subtitle}
              onPress={() => setModuleNotify(o.key)}
              right={moduleNotify === o.key ? <Ionicons name="checkmark-circle" size={22} color={theme.accent} /> : <Ionicons name="ellipse-outline" size={22} color={theme.textDisabled} />}
            />
          ))}
        </GlassCard>
        <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17, marginTop: 8, paddingHorizontal: 4 }}>
          О подключении и отключении модулей. Постоянное уведомление Android о работе kMesh в фоне требует сама система.
        </Text>
      </SettingsSection>

      {/* --------------------------------------------- приглушённые чаты -- */}
      <SettingsSection
        title="Приглушённые чаты"
        delay={60}
        right={<Text style={{ color: theme.textDisabled, fontSize: 12 }}>{mutedChats.length}</Text>}
      >
        <GlassCard>
          {chats.isLoading ? (
            <SettingsRowsSkeleton rows={3} />
          ) : mutedChats.length === 0 ? (
            <View style={{ alignItems: 'center', paddingVertical: 24, gap: 8, paddingHorizontal: 16 }}>
              <Ionicons name="notifications-off-outline" size={26} color={theme.textDisabled} />
              <Text style={{ color: theme.textPrimary, fontSize: 14.5, fontWeight: '600' }}>
                Пока нет приглушённых чатов
              </Text>
              <Text style={{ color: theme.textSecondary, fontSize: 12.5, textAlign: 'center', lineHeight: 18 }}>
                Отключить звук можно в меню чата. Приглушённые чаты не показывают бейдж непрочитанных.
              </Text>
            </View>
          ) : (
            mutedChats.map((id, index) => (
              <SettingsRow
                key={id}
                icon="notifications-off-outline"
                title={chatTitles.get(id) ?? `Чат ${id.slice(0, 6)}`}
                subtitle="Уведомления отключены"
                delay={index * 30}
                onPress={() => toggleMuted(id)}
                right={
                  <View
                    style={{
                      borderWidth: 1,
                      borderColor: theme.accent,
                      backgroundColor: theme.accentSoft,
                      borderRadius: 999,
                      paddingHorizontal: 9,
                      paddingVertical: 4,
                    }}
                  >
                    <Text style={{ color: theme.accent, fontSize: 11.5, fontWeight: '700' }}>Со звуком</Text>
                  </View>
                }
              />
            ))
          )}
        </GlassCard>
        <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17, marginTop: 8, paddingHorizontal: 4 }}>
          «Со звуком» возвращает уведомления чату. Список хранится локально и не синхронизируется с сервером.
        </Text>
      </SettingsSection>
    </SettingsPage>
  );
}
