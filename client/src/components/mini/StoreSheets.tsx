/**
 * Листы магазина Mini: детали приложения (статус модерации, права, запуск)
 * и полный список секции («Открыть все» у полки).
 */
import React from 'react';
import { Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { MINI_SCOPES, type MiniApp } from '../../data/api';
import { useIsWide } from '../../theme/useIsWide';
import { useTheme } from '../../theme/useTheme';
import { AppIcon } from './AppIcon';
import { AddButton, AppRow, FavoriteStar, catLabel } from './StoreParts';

/** Верхняя «ручка» листа. */
function SheetHandle() {
  const theme = useTheme();
  return <View style={{ alignSelf: 'center', width: 36, height: 4, borderRadius: 2, backgroundColor: theme.line, marginBottom: 12 }} />;
}

/**
 * Детальный лист приложения (кнопка ⓘ на карточке): иконка, название, описание,
 * заявленные права (поле scopes есть в payload магазина Hub) и запуск.
 * Издателя Hub в payload не публикует — показываем только если поле когда-нибудь появится.
 */
export function MiniDetailSheet({ app, onClose, onLaunch }: { app: MiniApp | null; onClose: () => void; onLaunch: (a: MiniApp) => void }) {
  const theme = useTheme();
  const wide = useIsWide();
  if (!app) return null;
  const publisher = (app as MiniApp & { publisher?: unknown }).publisher;
  const scopeMeta = (id: string) => MINI_SCOPES.find((m) => m.id === id);
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'flex-end', alignItems: 'center' }} onPress={onClose}>
        <Pressable
          onPress={() => undefined}
          style={{
            width: '100%',
            maxWidth: 560,
            backgroundColor: theme.surface,
            borderTopLeftRadius: 26,
            borderTopRightRadius: 26,
            borderBottomLeftRadius: wide ? 26 : 0,
            borderBottomRightRadius: wide ? 26 : 0,
            borderWidth: 1,
            borderColor: theme.line,
            padding: 20,
            paddingBottom: wide ? 24 : 32,
            marginBottom: wide ? 24 : 0,
            maxHeight: '88%',
          }}
        >
          <SheetHandle />
          <ScrollView showsVerticalScrollIndicator={false}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
              <AppIcon app={app} size={64} />
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text style={{ color: theme.textPrimary, fontSize: 20, fontWeight: '800' }} numberOfLines={2}>{app.name}</Text>
                <Text style={{ color: theme.textSecondary, fontSize: 13 }}>{catLabel(app.category)}{app.launches > 0 ? ` · запусков: ${app.launches}` : ''}</Text>
              </View>
              <FavoriteStar app={app} />
            </View>
            <Text style={{ color: theme.textSecondary, fontSize: 14, lineHeight: 20, marginTop: 14 }}>
              {app.description || 'Без описания'}
            </Text>
            {typeof publisher === 'string' && publisher ? (
              <Text style={{ color: theme.textSecondary, fontSize: 13, marginTop: 10 }}>Разработчик: {publisher}</Text>
            ) : null}
            {app.status ? (
              <View style={{ marginTop: 14, padding: 12, borderRadius: 14, borderWidth: 1, borderColor: app.status === 'pending' ? theme.line : theme.danger, backgroundColor: theme.surfacePressed, gap: 4 }}>
                <Text style={{ color: app.status === 'approved' ? theme.success : app.status === 'pending' ? theme.textPrimary : theme.danger, fontWeight: '800' }}>
                  {app.status === 'pending' ? 'На модерации' : app.status === 'rejected' ? 'Отклонено модератором' : app.status === 'suspended' ? 'Приостановлено' : 'Опубликовано в магазине'}
                </Text>
                {app.status === 'pending' ? (
                  <Text style={{ color: theme.textSecondary, fontSize: 13, lineHeight: 18 }}>
                    Приложение видно только вам — в разделе «Мои приложения» и в кабинете разработчика. Другим пользователям оно появится в магазине после проверки администратора. Протестировать его можно из кабинета разработчика («Тест»).
                  </Text>
                ) : null}
                {app.status === 'rejected' ? (
                  <Text style={{ color: theme.textSecondary, fontSize: 13, lineHeight: 18 }}>
                    {app.reviewNote ? `Комментарий модератора: ${app.reviewNote}` : 'Исправьте замечания модератора и обновите приложение в кабинете разработчика — оно снова уйдёт на проверку.'}
                  </Text>
                ) : null}
                {app.reviewNote && app.status !== 'rejected' ? (
                  <Text style={{ color: theme.textSecondary, fontSize: 13, lineHeight: 18 }}>Комментарий модератора: {app.reviewNote}</Text>
                ) : null}
              </View>
            ) : null}
            <Text style={{ color: theme.textPrimary, fontWeight: '700', marginTop: 18 }}>Приложение запрашивает доступ:</Text>
            {app.scopes.length ? (
              <View style={{ gap: 10, marginTop: 10 }}>
                {app.scopes.map((s) => {
                  const m = scopeMeta(s);
                  return (
                    <View key={s} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
                      <Ionicons name="shield-checkmark-outline" size={19} color={theme.accent} style={{ marginTop: 1 }} />
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: theme.textPrimary }}>{m?.label ?? s}{m?.locked ? ' · обязательно' : ''}</Text>
                        {m?.hint ? <Text style={{ color: theme.textSecondary, fontSize: 12 }}>{m.hint}</Text> : null}
                      </View>
                    </View>
                  );
                })}
              </View>
            ) : (
              <Text style={{ color: theme.textSecondary, fontSize: 13, marginTop: 8 }}>Приложение не запрашивает доступ к данным профиля.</Text>
            )}
          </ScrollView>
          <View style={{ flexDirection: 'row', gap: 10, marginTop: 18 }}>
            <AddButton app={app} />
            <Pressable
              onPress={() => onLaunch(app)}
              accessibilityRole="button"
              accessibilityLabel={app.status && app.status !== 'approved' ? `Открыть кабинет разработчика: ${app.name}` : `Запустить ${app.name}`}
              style={({ pressed }) => ({ flex: 1, height: 48, borderRadius: 24, backgroundColor: pressed ? theme.surfacePressed : theme.accent, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6 })}
            >
              <Ionicons name={app.status && app.status !== 'approved' ? 'code-slash-outline' : 'play'} size={16} color={theme.onAccent} />
              <Text style={{ color: theme.onAccent, fontWeight: '800', fontSize: 15 }}>{app.status && app.status !== 'approved' ? 'В кабинет разработчика' : 'Запустить'}</Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

/** Полный список секции, открытый по шеврону у полки. */
export function SectionSheet({ title, subtitle, apps, onClose, onOpen, onInfo }: {
  title: string;
  subtitle?: string;
  apps: MiniApp[];
  onClose: () => void;
  onOpen: (a: MiniApp) => void;
  onInfo: (a: MiniApp) => void;
}) {
  const theme = useTheme();
  const wide = useIsWide();
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'flex-end', alignItems: 'center' }} onPress={onClose}>
        <Pressable
          onPress={() => undefined}
          style={{
            width: '100%',
            maxWidth: 560,
            backgroundColor: theme.surface,
            borderTopLeftRadius: 26,
            borderTopRightRadius: 26,
            borderBottomLeftRadius: wide ? 26 : 0,
            borderBottomRightRadius: wide ? 26 : 0,
            borderWidth: 1,
            borderColor: theme.line,
            padding: 16,
            paddingBottom: wide ? 20 : 28,
            marginBottom: wide ? 24 : 0,
            maxHeight: '82%',
            gap: 10,
          }}
        >
          <SheetHandle />
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ color: theme.textPrimary, fontSize: 20, fontWeight: '800' }} numberOfLines={1}>{title}</Text>
              <Text style={{ color: theme.textSecondary, fontSize: 13, marginTop: 1 }} numberOfLines={1}>{subtitle ? `${subtitle} · ` : ''}{apps.length} шт.</Text>
            </View>
            <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Закрыть" hitSlop={8} style={{ width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.surfacePressed }}>
              <Ionicons name="close" size={18} color={theme.textSecondary} />
            </Pressable>
          </View>
          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingBottom: 8 }}>
            {apps.map((a) => <AppRow key={a.id} app={a} onOpen={onOpen} onInfo={onInfo} />)}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
