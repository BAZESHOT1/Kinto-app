/**
 * Окно вложений (paperclip).
 *
 * Одна логика для web и native: медиа-сетка с камерой первой плиткой,
 * нижний навбар вкладок (Галерея, Перевод, Файл, Список, Звук, + Опрос для
 * чатов, где он доступен) и экран камеры. Телефон — нижний лист ~70% с
 * ручкой, широкий экран — плавающая панель над композером.
 * Вложения копятся в очередь и уходят в черновик одним onPicked.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { MotiView } from 'moti';
import { useTheme } from '../../theme/useTheme';
import { useIsWide } from '../../theme/useIsWide';
import { useLayoutInsets } from '../../theme/useLayoutInsets';
import { useReducedMotion } from '../useReducedMotion';
import { motion } from '../../theme/motion';
import type { PickedFile } from '../file';
import type { PollDraft } from './PollMessage';
import { AttachTabBar, type AttachTabDef } from './attach/AttachTabBar';
import { CameraScreen } from './attach/CameraScreen';
import { FileTab } from './attach/FileTab';
import { ListTab } from './attach/ListTab';
import { MediaTab } from './attach/MediaTab';
import { PollTab } from './attach/PollTab';
import { TransferTab } from './attach/TransferTab';
import { MAX_ATTACH_FILES, type AttachChatType, type AttachTabId } from './attach/attachTypes';

export type { AttachChatType };

export function AttachmentMenu({
  visible,
  onClose,
  onPicked,
  onError,
  onPollCreate,
  pollDisabled = false,
  pollDisabledHint,
  chatType = 'direct',
}: {
  visible: boolean;
  onClose: () => void;
  onPicked: (files: PickedFile | PickedFile[]) => void;
  /** Ошибка выбора (например, нет доступа к галерее). */
  onError?: (message: string) => void;
  /** Создать опрос (kind='poll'); без обработчика вкладка «Опрос» скрыта. */
  onPollCreate?: (draft: PollDraft) => void | Promise<void>;
  /** E2E-чат/офлайн: опросы недоступны. */
  pollDisabled?: boolean;
  pollDisabledHint?: string;
  /** Тип чата: в группах/каналах у чека есть активации, у опроса — аудитория. */
  chatType?: AttachChatType;
}) {
  const theme = useTheme();
  const wide = useIsWide();
  const reduced = useReducedMotion();
  const insets = useLayoutInsets();
  const { width: windowW, height: windowH } = useWindowDimensions();

  const [tab, setTab] = useState<AttachTabId>('gallery');
  const [queue, setQueue] = useState<PickedFile[]>([]);
  const [cameraOpen, setCameraOpen] = useState(false);

  // Закрытие окна сбрасывает черновик вложений и возвращает на первую вкладку.
  useEffect(() => {
    if (!visible) {
      setQueue([]);
      setCameraOpen(false);
      setTab('gallery');
    }
  }, [visible]);

  const tabs = useMemo<AttachTabDef[]>(() => {
    const list: AttachTabDef[] = [
      { id: 'gallery', label: 'Галерея', icon: 'images-outline' },
      { id: 'transfer', label: 'Перевод', icon: 'swap-horizontal-outline' },
      { id: 'file', label: 'Файл', icon: 'document-outline' },
      { id: 'list', label: 'Список', icon: 'list-outline' },
      { id: 'audio', label: 'Звук', icon: 'musical-notes-outline' },
    ];
    if (onPollCreate) list.push({ id: 'poll', label: 'Опрос', icon: 'stats-chart-outline' });
    return list;
  }, [onPollCreate]);

  const addFiles = (files: PickedFile[]) => {
    if (!files.length) return;
    const room = MAX_ATTACH_FILES - queue.length;
    if (room <= 0) {
      onError?.(`Можно прикрепить не больше ${MAX_ATTACH_FILES} файлов`);
      return;
    }
    if (files.length > room) onError?.(`Добавлено ${room} из ${files.length}: максимум ${MAX_ATTACH_FILES} файлов`);
    setQueue((prev) => [...prev, ...files.slice(0, room)]);
  };

  const removeAt = (index: number) => setQueue((prev) => prev.filter((_, i) => i !== index));

  const attach = () => {
    if (!queue.length) return;
    const files = queue;
    setQueue([]);
    onPicked(files);
    onClose();
  };

  const close = () => {
    setCameraOpen(false);
    onClose();
  };

  const submitPoll = async (draft: PollDraft) => {
    await onPollCreate?.(draft);
    close();
  };

  const showAttachButton = queue.length > 0 && (tab === 'gallery' || tab === 'file' || tab === 'audio' || tab === 'list');

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={close}>
      <View style={[styles.root, wide ? styles.rootWide : styles.rootPhone]}>
        <Pressable
          style={[
            StyleSheet.absoluteFill,
            {
              backgroundColor: wide
                ? theme.dark
                  ? 'rgba(0,0,0,0.38)'
                  : 'rgba(16,24,40,0.20)'
                : theme.overlay,
            },
          ]}
          onPress={close}
          accessibilityRole="button"
          accessibilityLabel="Закрыть окно вложений"
        />
        <MotiView
          from={
            reduced
              ? { opacity: 1 }
              : wide
                ? { opacity: 0, translateY: 10, scale: 0.97 }
                : { opacity: 0, translateY: 28 }
          }
          animate={{ opacity: 1, translateY: 0, scale: 1 }}
          transition={reduced ? { type: 'timing', duration: 0 } : motion.softSpring}
          style={[
            wide ? styles.panelWide : styles.sheet,
            {
              backgroundColor: theme.glassStrong,
              borderColor: theme.glassBorder,
              ...theme.shadow,
              ...(wide
                ? { width: Math.min(420, windowW - 40), maxHeight: Math.min(580, windowH - 150) }
                : {
                    height: Math.round(Math.min(windowH * 0.7, windowH - insets.top - 24)),
                    paddingBottom: Math.max(insets.bottom, 8),
                  }),
            },
          ]}
        >
          {cameraOpen ? (
            <CameraScreen onClose={() => setCameraOpen(false)} onPicked={addFiles} onError={onError} />
          ) : (
            <>
              {!wide ? <View style={[styles.grabber, { backgroundColor: theme.line }]} /> : null}
              <View style={styles.header}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                  <View style={[styles.headerIcon, { backgroundColor: theme.accentSoft }]}>
                    <Ionicons name="attach" size={16} color={theme.accent} />
                  </View>
                  <Text style={{ color: theme.textPrimary, fontSize: 15, fontWeight: '800' }}>Вложение</Text>
                </View>
                <Pressable
                  onPress={close}
                  accessibilityRole="button"
                  accessibilityLabel="Закрыть окно вложений"
                  hitSlop={8}
                  style={({ pressed }) => [styles.closeBtn, { opacity: pressed ? 0.6 : 1 }]}
                >
                  <Ionicons name="close" size={20} color={theme.textSecondary} />
                </Pressable>
              </View>

              <View style={styles.content}>
                <MotiView
                  key={tab}
                  from={reduced ? { opacity: 1 } : { opacity: 0, translateY: 8 }}
                  animate={{ opacity: 1, translateY: 0 }}
                  transition={reduced ? { type: 'timing', duration: 0 } : motion.quick}
                  style={{ flex: 1, minHeight: 0 }}
                >
                  {tab === 'gallery' ? (
                    <MediaTab
                      queue={queue}
                      onAdd={addFiles}
                      onRemove={removeAt}
                      onOpenCamera={() => setCameraOpen(true)}
                      onError={onError}
                    />
                  ) : null}
                  {tab === 'transfer' ? <TransferTab chatType={chatType} onClose={close} /> : null}
                  {tab === 'file' ? (
                    <FileTab
                      title="Файл"
                      hint="Документ, архив, видео — любой файл с устройства"
                      note={`До ${MAX_ATTACH_FILES} файлов · формат любой`}
                      icon="document-text-outline"
                      queueCount={queue.length}
                      onAdd={addFiles}
                      onError={onError}
                    />
                  ) : null}
                  {tab === 'list' ? <ListTab queue={queue} onRemove={removeAt} /> : null}
                  {tab === 'audio' ? (
                    <FileTab
                      title="Звук"
                      hint="Музыка, голосовая запись или любой аудиофайл"
                      note={`MP3, M4A, WAV, OGG и другие · до ${MAX_ATTACH_FILES}`}
                      icon="musical-notes-outline"
                      accept="audio/*"
                      queueCount={queue.length}
                      onAdd={addFiles}
                      onError={onError}
                    />
                  ) : null}
                  {tab === 'poll' && onPollCreate ? (
                    <PollTab
                      disabled={pollDisabled}
                      disabledHint={pollDisabledHint}
                      onSubmit={submitPoll}
                    />
                  ) : null}
                </MotiView>
              </View>

              {showAttachButton ? (
                <MotiView
                  from={reduced ? { opacity: 1 } : { opacity: 0, translateY: 6 }}
                  animate={{ opacity: 1, translateY: 0 }}
                  transition={reduced ? { type: 'timing', duration: 0 } : motion.quick}
                >
                  <Pressable
                    onPress={attach}
                    accessibilityRole="button"
                    accessibilityLabel={`Прикрепить ${queue.length} файлов`}
                    style={({ pressed }) => [
                      styles.attachBtn,
                      { backgroundColor: theme.accent, opacity: pressed ? 0.85 : 1 },
                    ]}
                  >
                    <Ionicons name="arrow-up-circle" size={18} color={theme.onAccent} />
                    <Text style={{ color: theme.onAccent, fontSize: 14, fontWeight: '700' }}>
                      Прикрепить · {queue.length}
                    </Text>
                  </Pressable>
                </MotiView>
              ) : null}

              <AttachTabBar tabs={tabs} active={tab} onSelect={setTab} listCount={queue.length} />
            </>
          )}
        </MotiView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  rootPhone: { justifyContent: 'flex-end', alignItems: 'center' },
  rootWide: { justifyContent: 'flex-end', alignItems: 'flex-end', padding: 20, paddingBottom: 92 },
  sheet: {
    width: '100%',
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    borderWidth: 1,
    borderBottomWidth: 0,
    overflow: 'hidden',
  },
  panelWide: {
    borderRadius: 24,
    borderWidth: 1,
    overflow: 'hidden',
  },
  grabber: { width: 38, height: 4, borderRadius: 2, alignSelf: 'center', marginTop: 8 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingTop: 8,
    paddingBottom: 6,
  },
  headerIcon: { width: 27, height: 27, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  closeBtn: { width: 32, height: 32, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  content: { flex: 1, minHeight: 0, paddingHorizontal: 14 },
  attachBtn: {
    marginHorizontal: 14,
    marginBottom: 8,
    minHeight: 44,
    borderRadius: 13,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },
});
