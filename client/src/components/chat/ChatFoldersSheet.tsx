/**
 * Полный редактор папок чатов (телефон и ПК).
 *
 * Открывается из меню ⋯ шапки списка чатов и удержанием пилюли папки.
 * Два экрана в одном листе:
 *  - список папок: мастер-переключатель строки пилюль, видимость, порядок,
 *    создание своей папки;
 *  - редактор своей папки: название, иконка, правила (типы/непрочитанные/без
 *    звука) и явный выбор чатов с поиском.
 * Изменения уходят в onChange сразу (store + локальное зеркало + /me),
 * «Сохранить» в редакторе фиксирует папку; удаление двухшаговое.
 */
import React, { useEffect, useMemo, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../theme/useTheme';
import { FloatingActionOverlay, OVERLAY_CARD, type OverlayFrame } from './FloatingActionOverlay';
import { useHaptics } from '../useHaptics';
import { useReducedMotion } from '../useReducedMotion';
import { copyText } from '../../utils/clipboard';
import { useStore } from '../../state/useStore';
import {
  ALL_FOLDER_ID,
  FOLDER_ICON_CHOICES,
  STANDARD_FOLDERS,
  createFolder,
  decodeFolderShare,
  encodeFolderShare,
  folderIcon,
  folderLabel,
  matchFolder,
  MAX_FOLDERS,
  type ChatFolder,
  type ChatFoldersConfig,
  type FolderChatType,
  type FolderSharePayload,
} from '../../state/chatFolders';

export interface FolderChatOption {
  id: string;
  title: string;
  type: FolderChatType;
  unread: number;
  muted: boolean;
}

const TYPE_OPTIONS: { key: FolderChatType; label: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { key: 'direct', label: 'Личные', icon: 'person-outline' },
  { key: 'group', label: 'Группы', icon: 'people-outline' },
  { key: 'channel', label: 'Каналы', icon: 'megaphone-outline' },
  { key: 'saved', label: 'Избранное', icon: 'bookmark-outline' },
  { key: 'support', label: 'Поддержка', icon: 'help-buoy-outline' },
];

export function ChatFoldersSheet({
  visible,
  anchor,
  config,
  chats,
  counts,
  initialFolderId,
  initialImport,
  onChange,
  onClose,
}: {
  visible: boolean;
  /** Рамка вызвавшего контрола (строка «Папки чатов» / пилюля папки) в координатах окна. */
  anchor?: OverlayFrame | null;
  config: ChatFoldersConfig;
  chats: FolderChatOption[];
  /** Сколько чатов подходит под каждую папку (id → число). */
  counts: Record<string, number>;
  /** Какая папка открыта по удержанию (null — просто список). */
  initialFolderId?: string | null;
  /** Код/ссылка папки из deep link: сразу открыть импорт с заполненным полем. */
  initialImport?: string | null;
  onChange: (next: ChatFoldersConfig) => void;
  onClose: () => void;
}) {
  const theme = useTheme();
  const haptics = useHaptics();
  const reduced = useReducedMotion();
  const pushToast = useStore((s) => s.pushToast);
  /** null — список папок; иначе редактируемая копия (ещё не применённая). */
  const [editing, setEditing] = useState<ChatFolder | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [query, setQuery] = useState('');
  const [deleteArmed, setDeleteArmed] = useState(false);
  /** Папка, для которой открыт экран «Поделиться» (возврат — в редактор). */
  const [shareTarget, setShareTarget] = useState<ChatFolder | null>(null);
  /** Открыт экран импорта; raw/parsed/error — состояние поля и превью. */
  const [importOpen, setImportOpen] = useState(false);
  const [importRaw, setImportRaw] = useState('');
  const [importPreview, setImportPreview] = useState<FolderSharePayload | null>(null);
  const [importError, setImportError] = useState('');

  // Открытие по удержанию пилюли: своя папка сразу открывает редактор.
  useEffect(() => {
    if (!visible) {
      setEditing(null);
      setQuery('');
      setDeleteArmed(false);
      setShareTarget(null);
      setImportOpen(false);
      setImportRaw('');
      setImportPreview(null);
      setImportError('');
      return;
    }
    if (!initialFolderId) return;
    const folder = config.folders.find((f) => f.id === initialFolderId);
    if (folder?.kind === 'custom') {
      setEditing({ ...folder });
      setIsNew(false);
    }
  }, [visible, initialFolderId]);

  // Deep link с кодом папки: открыть импорт и сразу показать превью.
  useEffect(() => {
    if (!visible || !initialImport) return;
    setEditing(null);
    setShareTarget(null);
    setImportOpen(true);
    setImportRaw(initialImport);
    const parsed = decodeFolderShare(initialImport);
    setImportPreview(parsed);
    setImportError(parsed ? '' : 'Код папки не распознан');
  }, [visible, initialImport]);

  const totalChats = chats.length;
  const update = (next: ChatFoldersConfig) => {
    haptics.tap();
    onChange(next);
  };
  const patchFolder = (id: string, patch: Partial<ChatFolder>) => {
    update({ ...config, folders: config.folders.map((f) => (f.id === id ? { ...f, ...patch } : f)) });
  };
  const moveFolder = (id: string, dir: -1 | 1) => {
    const list = [...config.folders];
    const idx = list.findIndex((f) => f.id === id);
    const next = idx + dir;
    if (idx < 0 || next < 0 || next >= list.length) return;
    [list[idx], list[next]] = [list[next], list[idx]];
    update({ ...config, folders: list });
  };
  const startCreate = () => {
    haptics.tap();
    setEditing(createFolder());
    setIsNew(true);
    setQuery('');
    setDeleteArmed(false);
  };
  const saveEditing = () => {
    if (!editing) return;
    const title = editing.title?.trim() || 'Новая папка';
    const nextFolder: ChatFolder = { ...editing, title };
    const exists = config.folders.some((f) => f.id === nextFolder.id);
    update({
      ...config,
      folders: exists ? config.folders.map((f) => (f.id === nextFolder.id ? nextFolder : f)) : [...config.folders, nextFolder],
    });
    setEditing(null);
    setIsNew(false);
  };
  const deleteEditing = () => {
    if (!editing) return;
    if (!deleteArmed) {
      setDeleteArmed(true);
      haptics.tap();
      return;
    }
    update({ ...config, folders: config.folders.filter((f) => f.id !== editing.id) });
    setEditing(null);
    setDeleteArmed(false);
  };

  /* -------------------------------------------------- шаринг и импорт папок ---
   * Папка уезжает самодостаточным кодом (chatFolders.encodeFolderShare):
   * правила на момент шаринга разворачиваются в явные chatIds, чтобы
   * получатель увидел тот же набор чатов. Сервер ничего не хранит. */

  const chatTitleById = useMemo(() => new Map(chats.map((c) => [c.id, c.title])), [chats]);

  /** Явные chatIds + всё, что папка накрывает правилами на этом устройстве. */
  const effectiveChatIds = (folder: ChatFolder): string[] => {
    const ids = new Set(folder.chatIds ?? []);
    for (const c of chats) {
      if (matchFolder(folder, { id: c.id, type: c.type, unread: c.unread, muted: c.muted })) ids.add(c.id);
    }
    return [...ids];
  };

  const shareCode = useMemo(() => (shareTarget ? encodeFolderShare(shareTarget) : ''), [shareTarget]);
  /** Длинный код не влезает в сообщение/QR — предупреждаем и всё равно даём текст. */
  const shareCodeLong = shareCode.length > 1500;

  const openShare = (folder: ChatFolder) => {
    haptics.tap();
    setShareTarget({ ...folder, chatIds: effectiveChatIds(folder) });
  };

  const copyShareCode = async () => {
    if (!shareCode) return;
    const ok = await copyText(shareCode);
    haptics.tap();
    pushToast(
      ok
        ? { kind: 'success', message: 'Код папки скопирован' }
        : { kind: 'error', message: 'Не удалось скопировать код' },
    );
  };

  const shareFolderViaOs = async () => {
    if (!shareCode || !shareTarget) return;
    const title = `Папка «${folderLabel(shareTarget)}» в Kinto`;
    const message = `${title}\n${shareCode}`;
    try {
      if (Platform.OS === 'web') {
        const nav = typeof navigator !== 'undefined'
          ? (navigator as Navigator & { share?: (data: { title?: string; text?: string }) => Promise<void> })
          : null;
        if (nav?.share) {
          await nav.share({ title, text: message });
          return;
        }
      } else {
        await Share.share({ title, message });
        return;
      }
    } catch {
      // Пользователь закрыл системный шеринг — это не ошибка и не повод копировать.
      return;
    }
    await copyShareCode();
  };

  const openImport = (raw = '') => {
    haptics.tap();
    setEditing(null);
    setShareTarget(null);
    setImportOpen(true);
    setImportRaw(raw);
    setImportPreview(null);
    setImportError('');
  };

  const checkImport = () => {
    const parsed = decodeFolderShare(importRaw);
    if (!parsed) {
      setImportPreview(null);
      setImportError('Не удалось прочитать код папки');
      return;
    }
    setImportError('');
    setImportPreview(parsed);
    haptics.tap();
  };

  const importFolder = () => {
    if (!importPreview) return;
    if (config.folders.length >= MAX_FOLDERS) {
      pushToast({ kind: 'error', message: 'Достигнут лимит папок' });
      return;
    }
    const base = createFolder();
    const folder: ChatFolder = {
      ...base,
      title: importPreview.title,
      icon: importPreview.icon ?? base.icon,
      // Дубликаты chat id схлопываются: один чат не появляется в папке дважды.
      chatIds: [...new Set(importPreview.chatIds)],
    };
    update({ ...config, folders: [...config.folders, folder] });
    setImportOpen(false);
    setImportRaw('');
    setImportPreview(null);
    setImportError('');
    haptics.tap();
    pushToast({ kind: 'success', message: `Папка «${folderLabel(folder)}» импортирована` });
  };

  const filteredChats = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q ? chats.filter((c) => c.title.toLowerCase().includes(q)) : chats;
    return [...list].sort((a, b) => a.title.localeCompare(b.title, 'ru'));
  }, [chats, query]);

  const toggleChat = (id: string) => {
    if (!editing) return;
    const ids = editing.chatIds ?? [];
    haptics.tap();
    setEditing({ ...editing, chatIds: ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id] });
  };
  const toggleType = (type: FolderChatType) => {
    if (!editing) return;
    const types = editing.rules?.types ?? [];
    haptics.tap();
    setEditing({
      ...editing,
      rules: {
        ...editing.rules,
        types: types.includes(type) ? types.filter((t) => t !== type) : [...types, type],
      },
    });
  };

  return (
    <FloatingActionOverlay
      visible={visible}
      anchor={anchor}
      onClose={onClose}
      label="Папки чатов"
      backdropLabel="Закрыть настройки папок"
      maxWidth={560}
    >
      <View
        style={[
          styles.sheet,
          theme.shadow,
          {
            backgroundColor: theme.surface,
            borderColor: theme.line,
          },
        ]}
      >
          {shareTarget ? (
            <>
              <View style={styles.headRow}>
                <Pressable
                  onPress={() => {
                    haptics.tap();
                    setShareTarget(null);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="Назад к папке"
                  hitSlop={8}
                  style={({ pressed }) => [styles.iconBtn, { opacity: pressed ? 0.6 : 1 }]}
                >
                  <Ionicons name="chevron-back" size={22} color={theme.textPrimary} />
                </Pressable>
                <Text style={[styles.title, { color: theme.textPrimary }]}>Поделиться папкой</Text>
                <Pressable
                  onPress={onClose}
                  accessibilityRole="button"
                  accessibilityLabel="Закрыть"
                  hitSlop={8}
                  style={({ pressed }) => [styles.iconBtn, { opacity: pressed ? 0.6 : 1 }]}
                >
                  <Ionicons name="close" size={22} color={theme.textPrimary} />
                </Pressable>
              </View>

              <ScrollView style={{ flexShrink: 1 }} showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 12 }}>
                <View style={[styles.folderCard, { backgroundColor: theme.surfacePressed, borderColor: theme.line }]}>
                  <View style={[styles.folderIcon, { backgroundColor: theme.accentSoft }]}>
                    <Ionicons name={folderIcon(shareTarget) as keyof typeof Ionicons.glyphMap} size={18} color={theme.accent} />
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={{ color: theme.textPrimary, fontSize: 15, fontWeight: '800' }}>
                      {folderLabel(shareTarget)}
                    </Text>
                    <Text style={{ color: theme.textSecondary, fontSize: 11.5, marginTop: 1 }}>
                      {shareTarget.chatIds?.length ?? 0} чатов · код самодостаточный
                    </Text>
                  </View>
                </View>

                <Text style={[styles.sectionLabel, { color: theme.textSecondary }]}>Код или ссылка</Text>
                <TextInput
                  value={shareCode}
                  editable={false}
                  multiline
                  selectTextOnFocus
                  accessibilityLabel="Код папки"
                  style={[
                    styles.codeBox,
                    { backgroundColor: theme.surfacePressed, borderColor: theme.line, color: theme.textPrimary },
                  ]}
                />
                {shareCodeLong ? (
                  <Text style={{ color: theme.warning, fontSize: 12, lineHeight: 16 }}>
                    Код длинный ({shareCode.length} символов) — короткая ссылка или QR не получатся.
                    Скопируйте код и отправьте его текстом (или файлом .txt).
                  </Text>
                ) : null}

                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <Pressable
                    onPress={() => void copyShareCode()}
                    accessibilityRole="button"
                    accessibilityLabel="Копировать код папки"
                    style={({ pressed }) => [
                      styles.actionBtn,
                      { backgroundColor: theme.surfacePressed, borderColor: theme.line, opacity: pressed ? 0.75 : 1 },
                    ]}
                  >
                    <Ionicons name="copy-outline" size={16} color={theme.textPrimary} />
                    <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '700' }}>Копировать</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => void shareFolderViaOs()}
                    accessibilityRole="button"
                    accessibilityLabel="Поделиться через системное меню"
                    style={({ pressed }) => [
                      styles.actionBtn,
                      { backgroundColor: theme.accent, borderColor: theme.accent, opacity: pressed ? 0.8 : 1 },
                    ]}
                  >
                    <Ionicons name="share-social-outline" size={16} color={theme.onAccent} />
                    <Text style={{ color: theme.onAccent, fontSize: 13.5, fontWeight: '800' }}>Поделиться</Text>
                  </Pressable>
                </View>

                <Text style={{ color: theme.textSecondary, fontSize: 11.5, lineHeight: 16, paddingHorizontal: 4 }}>
                  Получатель откроет «Папки чатов» → «Импорт папки» и вставит код. Ссылка klinto://…
                  открывает импорт сразу, если приложение установлено.
                </Text>
              </ScrollView>
            </>
          ) : importOpen ? (
            <>
              <View style={styles.headRow}>
                <Pressable
                  onPress={() => {
                    haptics.tap();
                    setImportOpen(false);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="Назад к папкам"
                  hitSlop={8}
                  style={({ pressed }) => [styles.iconBtn, { opacity: pressed ? 0.6 : 1 }]}
                >
                  <Ionicons name="chevron-back" size={22} color={theme.textPrimary} />
                </Pressable>
                <Text style={[styles.title, { color: theme.textPrimary }]}>Импорт папки</Text>
                <Pressable
                  onPress={onClose}
                  accessibilityRole="button"
                  accessibilityLabel="Закрыть"
                  hitSlop={8}
                  style={({ pressed }) => [styles.iconBtn, { opacity: pressed ? 0.6 : 1 }]}
                >
                  <Ionicons name="close" size={22} color={theme.textPrimary} />
                </Pressable>
              </View>

              <ScrollView
                style={{ flexShrink: 1 }}
                showsVerticalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={{ gap: 12 }}
              >
                <Text style={{ color: theme.textSecondary, fontSize: 12.5, lineHeight: 18 }}>
                  Вставьте код или ссылку, которой с вами поделились. Папка создастся заново, дубликаты чатов
                  схлопнутся.
                </Text>
                <TextInput
                  value={importRaw}
                  onChangeText={(t) => {
                    setImportRaw(t);
                    if (importPreview || importError) {
                      setImportPreview(null);
                      setImportError('');
                    }
                  }}
                  multiline
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder="klinto://chats?folder=… или код"
                  placeholderTextColor={theme.textDisabled}
                  accessibilityLabel="Код папки для импорта"
                  style={[
                    styles.importInput,
                    { backgroundColor: theme.surfacePressed, borderColor: theme.line, color: theme.textPrimary },
                  ]}
                />
                <Pressable
                  onPress={checkImport}
                  disabled={!importRaw.trim()}
                  accessibilityRole="button"
                  accessibilityLabel="Проверить код папки"
                  style={({ pressed }) => [
                    styles.actionBtn,
                    {
                      backgroundColor: theme.surfacePressed,
                      borderColor: theme.line,
                      opacity: !importRaw.trim() ? 0.45 : pressed ? 0.75 : 1,
                    },
                  ]}
                >
                  <Ionicons name="eye-outline" size={16} color={theme.textPrimary} />
                  <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '700' }}>Проверить код</Text>
                </Pressable>

                {importError ? (
                  <Text style={{ color: theme.danger, fontSize: 12.5, fontWeight: '700' }}>{importError}</Text>
                ) : null}

                {importPreview ? (
                  <View style={[styles.importPreview, { borderColor: theme.line }]}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <View style={[styles.folderIcon, { backgroundColor: theme.accentSoft }]}>
                        <Ionicons
                          name={(importPreview.icon ?? 'folder-outline') as keyof typeof Ionicons.glyphMap}
                          size={16}
                          color={theme.accent}
                        />
                      </View>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text numberOfLines={1} style={{ color: theme.textPrimary, fontSize: 14.5, fontWeight: '800' }}>
                          {importPreview.title}
                        </Text>
                        <Text style={{ color: theme.textSecondary, fontSize: 11.5, marginTop: 1 }}>
                          {importPreview.chatIds.length} чатов
                        </Text>
                      </View>
                    </View>
                    {importPreview.chatIds.length ? (
                      <View style={{ gap: 4, marginTop: 9 }}>
                        {importPreview.chatIds.slice(0, 6).map((id) => (
                          <View key={id} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <Ionicons name="chatbubble-outline" size={12} color={theme.textSecondary} />
                            <Text numberOfLines={1} style={{ flex: 1, color: theme.textPrimary, fontSize: 12.5 }}>
                              {chatTitleById.get(id) ?? 'Чат не найден на этом устройстве'}
                            </Text>
                          </View>
                        ))}
                        {importPreview.chatIds.length > 6 ? (
                          <Text style={{ color: theme.textSecondary, fontSize: 11.5 }}>
                            и ещё {importPreview.chatIds.length - 6}
                          </Text>
                        ) : null}
                      </View>
                    ) : null}
                    <Pressable
                      onPress={importFolder}
                      accessibilityRole="button"
                      accessibilityLabel="Импортировать папку"
                      style={({ pressed }) => [
                        styles.actionBtn,
                        {
                          marginTop: 12,
                          backgroundColor: theme.accent,
                          borderColor: theme.accent,
                          opacity: pressed ? 0.8 : 1,
                        },
                      ]}
                    >
                      <Ionicons name="download-outline" size={16} color={theme.onAccent} />
                      <Text style={{ color: theme.onAccent, fontSize: 13.5, fontWeight: '800' }}>Импортировать папку</Text>
                    </Pressable>
                  </View>
                ) : null}
              </ScrollView>
            </>
          ) : editing ? (
            <>
              <View style={styles.headRow}>
                <Pressable
                  onPress={() => {
                    haptics.tap();
                    setEditing(null);
                    setIsNew(false);
                    setDeleteArmed(false);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="Назад к папкам"
                  hitSlop={8}
                  style={({ pressed }) => [styles.iconBtn, { opacity: pressed ? 0.6 : 1 }]}
                >
                  <Ionicons name="chevron-back" size={22} color={theme.textPrimary} />
                </Pressable>
                <Text style={[styles.title, { color: theme.textPrimary }]}>
                  {isNew ? 'Новая папка' : 'Настроить папку'}
                </Text>
                <Pressable
                  onPress={saveEditing}
                  accessibilityRole="button"
                  accessibilityLabel="Сохранить папку"
                  hitSlop={8}
                  style={({ pressed }) => [
                    styles.saveBtn,
                    { backgroundColor: theme.accent, opacity: pressed ? 0.8 : 1 },
                  ]}
                >
                  <Ionicons name="checkmark" size={18} color={theme.onAccent} />
                </Pressable>
              </View>

              <ScrollView style={{ flexShrink: 1 }} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 14 }}>
                <View style={{ gap: 6 }}>
                  <Text style={[styles.sectionLabel, { color: theme.textSecondary }]}>Название</Text>
                  <TextInput
                    value={editing.title ?? ''}
                    onChangeText={(t) => setEditing({ ...editing, title: t })}
                    placeholder="Например, Работа"
                    placeholderTextColor={theme.textDisabled}
                    maxLength={48}
                    accessibilityLabel="Название папки"
                    style={[
                      styles.input,
                      {
                        backgroundColor: theme.surfacePressed,
                        borderColor: theme.line,
                        color: theme.textPrimary,
                      },
                    ]}
                  />
                </View>

                <View style={{ gap: 6 }}>
                  <Text style={[styles.sectionLabel, { color: theme.textSecondary }]}>Иконка</Text>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                    {FOLDER_ICON_CHOICES.map((icon) => {
                      const active = (editing.icon ?? 'folder-outline') === icon;
                      return (
                        <Pressable
                          key={icon}
                          onPress={() => {
                            haptics.tap();
                            setEditing({ ...editing, icon });
                          }}
                          accessibilityRole="button"
                          accessibilityLabel={`Иконка ${icon}`}
                          accessibilityState={{ selected: active }}
                          style={[
                            styles.iconChoice,
                            {
                              backgroundColor: active ? theme.accentSoft : theme.surfacePressed,
                              borderColor: active ? theme.accent : theme.line,
                            },
                          ]}
                        >
                          <Ionicons name={icon as keyof typeof Ionicons.glyphMap} size={19} color={active ? theme.accent : theme.textSecondary} />
                        </Pressable>
                      );
                    })}
                  </ScrollView>
                </View>

                <View style={{ gap: 6 }}>
                  <Text style={[styles.sectionLabel, { color: theme.textSecondary }]}>Автоматически включать</Text>
                  <View style={styles.wrapRow}>
                    {TYPE_OPTIONS.map((t) => {
                      const active = (editing.rules?.types ?? []).includes(t.key);
                      return (
                        <Pressable
                          key={t.key}
                          onPress={() => toggleType(t.key)}
                          accessibilityRole="button"
                          accessibilityLabel={t.label}
                          accessibilityState={{ selected: active }}
                          style={[
                            styles.ruleChip,
                            {
                              backgroundColor: active ? theme.accentSoft : theme.surfacePressed,
                              borderColor: active ? theme.accent : theme.line,
                            },
                          ]}
                        >
                          <Ionicons name={t.icon} size={13} color={active ? theme.accent : theme.textSecondary} />
                          <Text style={{ color: active ? theme.accent : theme.textSecondary, fontSize: 12.5, fontWeight: '700' }}>
                            {t.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                  <SwitchRow
                    icon="mail-unread-outline"
                    label="Только непрочитанные"
                    hint="В папку попадут чаты с новыми сообщениями"
                    value={Boolean(editing.rules?.unreadOnly)}
                    onValueChange={(v) => setEditing({ ...editing, rules: { ...editing.rules, unreadOnly: v } })}
                  />
                  <SwitchRow
                    icon="notifications-off-outline"
                    label="Только без звука"
                    hint="Только приглушённые чаты"
                    value={Boolean(editing.rules?.mutedOnly)}
                    onValueChange={(v) => setEditing({ ...editing, rules: { ...editing.rules, mutedOnly: v } })}
                  />
                </View>

                <View style={{ gap: 6 }}>
                  <View style={styles.selectionHead}>
                    <Text style={[styles.sectionLabel, { color: theme.textSecondary }]}>Чаты вручную</Text>
                    <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '800' }}>
                      {editing.chatIds?.length ?? 0} / {totalChats}
                    </Text>
                  </View>
                  <View
                    style={[
                      styles.searchField,
                      { backgroundColor: theme.surfacePressed, borderColor: theme.line },
                    ]}
                  >
                    <Ionicons name="search" size={16} color={theme.textSecondary} />
                    <TextInput
                      value={query}
                      onChangeText={setQuery}
                      placeholder="Найти чат"
                      placeholderTextColor={theme.textDisabled}
                      accessibilityLabel="Поиск чата для папки"
                      style={{ flex: 1, color: theme.textPrimary, fontSize: 14, paddingVertical: 8 }}
                    />
                    {query ? (
                      <Pressable onPress={() => setQuery('')} accessibilityLabel="Очистить поиск" hitSlop={6}>
                        <Ionicons name="close-circle" size={16} color={theme.textSecondary} />
                      </Pressable>
                    ) : null}
                  </View>
                  <ScrollView
                    nestedScrollEnabled
                    showsVerticalScrollIndicator={false}
                    style={[styles.chatListBox, { borderColor: theme.line }]}
                  >
                    {filteredChats.length ? (
                      filteredChats.map((c) => {
                        const checked = Boolean(editing.chatIds?.includes(c.id));
                        return (
                          <Pressable
                            key={c.id}
                            onPress={() => toggleChat(c.id)}
                            accessibilityRole="checkbox"
                            accessibilityLabel={c.title}
                            accessibilityState={{ checked }}
                            style={({ pressed }) => [
                              styles.chatRow,
                              { borderBottomColor: theme.line, opacity: pressed ? 0.7 : 1 },
                            ]}
                          >
                            <View style={[styles.chatDot, { backgroundColor: checked ? theme.accent : theme.surfacePressed }]}>
                              <Ionicons
                                name={checked ? 'checkmark' : c.type === 'group' ? 'people-outline' : c.type === 'channel' ? 'megaphone-outline' : 'person-outline'}
                                size={12}
                                color={checked ? theme.onAccent : theme.textSecondary}
                              />
                            </View>
                            <Text numberOfLines={1} style={{ flex: 1, color: theme.textPrimary, fontSize: 14, fontWeight: '600' }}>
                              {c.title}
                            </Text>
                            {c.unread > 0 ? (
                              <View style={[styles.countBadge, { backgroundColor: theme.accentSoft }]}>
                                <Text style={{ color: theme.accent, fontSize: 10, fontWeight: '800' }}>{c.unread > 99 ? '99+' : c.unread}</Text>
                              </View>
                            ) : null}
                          </Pressable>
                        );
                      })
                    ) : (
                      <Text style={{ color: theme.textSecondary, fontSize: 13, padding: 14, textAlign: 'center' }}>
                        Ничего не найдено
                      </Text>
                    )}
                  </ScrollView>
                </View>

                <Pressable
                  onPress={() => openShare({ ...editing, title: editing.title?.trim() || 'Новая папка' })}
                  accessibilityRole="button"
                  accessibilityLabel="Поделиться папкой"
                  style={({ pressed }) => [
                    styles.shareBtn,
                    { backgroundColor: theme.surfacePressed, borderColor: theme.line, opacity: pressed ? 0.75 : 1 },
                  ]}
                >
                  <Ionicons name="share-social-outline" size={16} color={theme.accent} />
                  <Text style={{ color: theme.textPrimary, fontSize: 14, fontWeight: '800' }}>
                    Поделиться папкой
                  </Text>
                </Pressable>

                {!isNew ? (
                  <Pressable
                    onPress={deleteEditing}
                    accessibilityRole="button"
                    accessibilityLabel={deleteArmed ? 'Подтвердить удаление папки' : 'Удалить папку'}
                    style={({ pressed }) => [
                      styles.deleteBtn,
                      { backgroundColor: theme.dangerSoft, borderColor: theme.danger, opacity: pressed ? 0.75 : 1 },
                    ]}
                  >
                    <Ionicons name="trash-outline" size={16} color={theme.danger} />
                    <Text style={{ color: theme.danger, fontSize: 14, fontWeight: '800' }}>
                      {deleteArmed ? 'Нажмите ещё раз, чтобы удалить' : 'Удалить папку'}
                    </Text>
                  </Pressable>
                ) : null}
              </ScrollView>
            </>
          ) : (
            <>
              <View style={styles.headRow}>
                <Text style={[styles.title, { color: theme.textPrimary }]}>Папки чатов</Text>
                <Pressable
                  onPress={onClose}
                  accessibilityRole="button"
                  accessibilityLabel="Закрыть"
                  hitSlop={8}
                  style={({ pressed }) => [styles.iconBtn, { opacity: pressed ? 0.6 : 1 }]}
                >
                  <Ionicons name="close" size={22} color={theme.textPrimary} />
                </Pressable>
              </View>

              <ScrollView style={{ flexShrink: 1 }} showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 4 }}>
                <SwitchRow
                  icon="folder-open-outline"
                  label="Показывать папки"
                  hint="Строка пилюль над списком чатов"
                  value={config.enabled}
                  onValueChange={(enabled) => update({ ...config, enabled })}
                />

                <View style={[styles.listBox, { borderColor: theme.line }]}>
                  <FolderRow
                    icon="chatbubbles-outline"
                    label="Все"
                    count={counts[ALL_FOLDER_ID] ?? totalChats}
                    hideable={false}
                  />
                  {config.folders.map((f, idx) => (
                    <FolderRow
                      key={f.id}
                      icon={folderIcon(f)}
                      label={folderLabel(f)}
                      count={counts[f.id] ?? 0}
                      hidden={Boolean(f.hidden)}
                      disabled={!config.enabled}
                      onToggleHidden={() => patchFolder(f.id, { hidden: !f.hidden })}
                      onEdit={
                        f.kind === 'custom'
                          ? () => {
                              haptics.tap();
                              setEditing({ ...f });
                              setIsNew(false);
                              setQuery('');
                              setDeleteArmed(false);
                            }
                          : undefined
                      }
                      onUp={idx > 0 ? () => moveFolder(f.id, -1) : undefined}
                      onDown={idx < config.folders.length - 1 ? () => moveFolder(f.id, 1) : undefined}
                    />
                  ))}
                </View>

                <Pressable
                  onPress={startCreate}
                  accessibilityRole="button"
                  accessibilityLabel="Создать папку"
                  style={({ pressed }) => [
                    styles.createBtn,
                    {
                      backgroundColor: theme.surfacePressed,
                      borderColor: theme.line,
                      opacity: pressed ? 0.75 : 1,
                    },
                  ]}
                >
                  <Ionicons name="add-circle-outline" size={19} color={theme.accent} />
                  <Text style={{ color: theme.textPrimary, fontSize: 14.5, fontWeight: '700' }}>Создать папку</Text>
                </Pressable>

                <Pressable
                  onPress={() => openImport()}
                  accessibilityRole="button"
                  accessibilityLabel="Импорт папки"
                  style={({ pressed }) => [
                    styles.createBtn,
                    {
                      backgroundColor: theme.surfacePressed,
                      borderColor: theme.line,
                      opacity: pressed ? 0.75 : 1,
                    },
                  ]}
                >
                  <Ionicons name="download-outline" size={19} color={theme.accent} />
                  <Text style={{ color: theme.textPrimary, fontSize: 14.5, fontWeight: '700' }}>Импорт папки</Text>
                </Pressable>

                <Text style={{ color: theme.textSecondary, fontSize: 11.5, lineHeight: 16, paddingHorizontal: 4, marginTop: 2 }}>
                  Настройка синхронизируется между устройствами. Удерживайте пилюлю папки над списком чатов, чтобы
                  быстро её настроить.
                </Text>
              </ScrollView>
            </>
          )}
      </View>
    </FloatingActionOverlay>
  );
}

/** Строка папки в списке: иконка, подпись, счётчик, видимость, порядок, правка. */
function FolderRow({
  icon,
  label,
  count,
  hidden,
  hideable = true,
  disabled,
  onToggleHidden,
  onEdit,
  onUp,
  onDown,
}: {
  icon: string;
  label: string;
  count: number;
  hidden?: boolean;
  hideable?: boolean;
  disabled?: boolean;
  onToggleHidden?: () => void;
  onEdit?: () => void;
  onUp?: () => void;
  onDown?: () => void;
}) {
  const theme = useTheme();
  return (
    <View style={[styles.folderRow, { borderBottomColor: theme.line }]}>
      <View style={[styles.folderIcon, { backgroundColor: theme.accentSoft }]}>
        <Ionicons name={icon as keyof typeof Ionicons.glyphMap} size={16} color={theme.accent} />
      </View>
      <Pressable
        onPress={onEdit}
        disabled={!onEdit}
        accessibilityRole={onEdit ? 'button' : undefined}
        accessibilityLabel={onEdit ? `Настроить папку ${label}` : label}
        style={{ flex: 1, minWidth: 0 }}
      >
        <Text numberOfLines={1} style={{ color: hidden ? theme.textSecondary : theme.textPrimary, fontSize: 14.5, fontWeight: '700' }}>
          {label}
        </Text>
        <Text style={{ color: theme.textSecondary, fontSize: 11.5, marginTop: 1 }}>
          {count} {count === 1 ? 'чат' : count < 5 && count > 0 ? 'чата' : 'чатов'}
        </Text>
      </Pressable>
      {onUp ? (
        <Pressable onPress={onUp} accessibilityLabel={`Поднять папку ${label}`} hitSlop={4} style={styles.miniBtn}>
          <Ionicons name="chevron-up" size={17} color={theme.textSecondary} />
        </Pressable>
      ) : null}
      {onDown ? (
        <Pressable onPress={onDown} accessibilityLabel={`Опустить папку ${label}`} hitSlop={4} style={styles.miniBtn}>
          <Ionicons name="chevron-down" size={17} color={theme.textSecondary} />
        </Pressable>
      ) : null}
      {hideable ? (
        <Pressable
          onPress={onToggleHidden}
          disabled={disabled}
          accessibilityRole="switch"
          accessibilityLabel={`Показывать папку ${label}`}
          accessibilityState={{ checked: !hidden, disabled: Boolean(disabled) }}
          hitSlop={4}
          style={[styles.miniBtn, { opacity: disabled ? 0.4 : 1 }]}
        >
          <Ionicons name={hidden ? 'eye-off-outline' : 'eye-outline'} size={18} color={hidden ? theme.textSecondary : theme.accent} />
        </Pressable>
      ) : (
        <View style={styles.miniBtn}>
          <Ionicons name="lock-closed-outline" size={14} color={theme.textDisabled} />
        </View>
      )}
      {onEdit ? (
        <Pressable onPress={onEdit} accessibilityLabel={`Изменить папку ${label}`} hitSlop={4} style={styles.miniBtn}>
          <Ionicons name="pencil-outline" size={17} color={theme.textSecondary} />
        </Pressable>
      ) : null}
    </View>
  );
}

/** Строка с переключателем (в стиле настроек). */
function SwitchRow({
  icon,
  label,
  hint,
  value,
  disabled,
  onValueChange,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  hint?: string;
  value: boolean;
  disabled?: boolean;
  onValueChange?: (v: boolean) => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={disabled || !onValueChange ? undefined : () => onValueChange(!value)}
      disabled={disabled || !onValueChange}
      accessibilityRole="switch"
      accessibilityState={{ checked: value, disabled: Boolean(disabled || !onValueChange) }}
      accessibilityLabel={`${label}: ${value ? 'включено' : 'выключено'}`}
      style={({ pressed }) => [styles.switchRow, { opacity: disabled ? 0.45 : pressed ? 0.7 : 1 }]}
    >
      <Ionicons name={icon} size={17} color={theme.accent} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: theme.textPrimary, fontSize: 14, fontWeight: '600' }}>
          {label}
        </Text>
        {hint ? (
          <Text numberOfLines={1} style={{ color: theme.textSecondary, fontSize: 11.5, marginTop: 1 }}>
            {hint}
          </Text>
        ) : null}
      </View>
      <View
        style={[
          styles.switch,
          { backgroundColor: value ? theme.accent : theme.surfacePressed, borderColor: value ? theme.accent : theme.line },
        ]}
      >
        <View style={[styles.knob, { backgroundColor: value ? theme.onAccent : theme.textSecondary, alignSelf: value ? 'flex-end' : 'flex-start' }]} />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  sheet: {
    // Тот же пресет карточки, что у меню удержания сообщения/чата (OVERLAY_CARD).
    borderRadius: OVERLAY_CARD.radius,
    borderWidth: OVERLAY_CARD.borderWidth,
    paddingHorizontal: OVERLAY_CARD.padding + 4,
    paddingTop: OVERLAY_CARD.padding + 2,
    paddingBottom: OVERLAY_CARD.padding + 4,
    flexShrink: 1,
    minHeight: 0,
    overflow: 'hidden',
  },
  headRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6, marginBottom: 4 },
  title: { flex: 1, fontSize: 17, fontWeight: '800' },
  iconBtn: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  saveBtn: { width: 34, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  listBox: { borderWidth: 1, borderRadius: 16, overflow: 'hidden', marginTop: 4 },
  folderRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, paddingVertical: 9, borderBottomWidth: StyleSheet.hairlineWidth },
  folderIcon: { width: 32, height: 32, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  miniBtn: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 46, paddingVertical: 6, paddingHorizontal: 4 },
  switch: { width: 38, height: 22, borderRadius: 999, borderWidth: 1, padding: 2, justifyContent: 'center', flexShrink: 0 },
  knob: { width: 16, height: 16, borderRadius: 9 },
  createBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 44, borderRadius: 14, borderWidth: 1, marginTop: 8 },
  shareBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, minHeight: 44, borderRadius: 14, borderWidth: 1, marginTop: 2 },
  folderCard: { flexDirection: 'row', alignItems: 'center', gap: 9, padding: 10, borderRadius: 14, borderWidth: 1 },
  codeBox: { minHeight: 88, maxHeight: 150, borderRadius: 12, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 9, fontSize: 12.5, lineHeight: 17 },
  importInput: { minHeight: 96, maxHeight: 160, borderRadius: 12, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 9, fontSize: 13, lineHeight: 18 },
  importPreview: { borderWidth: 1, borderRadius: 14, padding: 12 },
  actionBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 42, borderRadius: 14, borderWidth: 1, paddingHorizontal: 12 },
  sectionLabel: { fontSize: 12, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.4 },
  input: { height: 44, borderRadius: 12, borderWidth: 1, paddingHorizontal: 12, fontSize: 15 },
  iconChoice: { width: 40, height: 40, borderRadius: 12, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  wrapRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  ruleChip: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 999, borderWidth: 1 },
  selectionHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  searchField: { flexDirection: 'row', alignItems: 'center', gap: 7, borderRadius: 12, borderWidth: 1, paddingHorizontal: 10 },
  chatListBox: { borderWidth: 1, borderRadius: 14, overflow: 'hidden', maxHeight: 260 },
  chatRow: { flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 10, paddingVertical: 9, borderBottomWidth: StyleSheet.hairlineWidth },
  chatDot: { width: 24, height: 24, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  countBadge: { minWidth: 20, height: 18, borderRadius: 9, paddingHorizontal: 5, alignItems: 'center', justifyContent: 'center' },
  deleteBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, minHeight: 44, borderRadius: 14, borderWidth: 1, marginTop: 2 },
});
