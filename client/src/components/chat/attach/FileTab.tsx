/**
 * Вкладки «Файл» и «Звук»: одна карточка выбора с разным accept.
 * Web — скрытый <input type="file">, native — expo-document-picker.
 */
import React from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { MotiView } from 'moti';
import { useTheme } from '../../../theme/useTheme';
import { useReducedMotion } from '../../useReducedMotion';
import { motion } from '../../../theme/motion';
import type { PickedFile } from '../../file';
import { MAX_ATTACH_FILES } from './attachTypes';
import { pickNativeDocuments, readWebInput } from './helpers';
import { WebInput } from './WebInput';

export function FileTab({
  title,
  hint,
  note,
  icon,
  accept,
  queueCount,
  onAdd,
  onError,
}: {
  title: string;
  hint: string;
  note: string;
  icon: keyof typeof Ionicons.glyphMap;
  /** MIME-фильтр: 'audio/*' для «Звука», undefined для любого файла. */
  accept?: string;
  queueCount: number;
  onAdd: (files: PickedFile[]) => void;
  onError?: (message: string) => void;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const web = Platform.OS === 'web';
  const [busy, setBusy] = React.useState(false);
  const full = queueCount >= MAX_ATTACH_FILES;
  // Вкладка «Файл» не сжимает вложение: фото/видео здесь - именно файл.
  const addAsFiles = (files: PickedFile[]) => onAdd(files.map((f) => ({ ...f, asFile: true })));

  const pick = async () => {
    if (full) {
      onError?.(`Максимум ${MAX_ATTACH_FILES} файлов`);
      return;
    }
    if (web) {
      inputRef.current?.click();
      return;
    }
    if (busy) return;
    setBusy(true);
    try {
      const files = await pickNativeDocuments(accept, Math.max(1, MAX_ATTACH_FILES - queueCount));
      if (files.length) addAsFiles(files);
    } catch (e) {
      onError?.(e instanceof Error ? e.message : 'Не удалось открыть выбор файлов');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.root}>
      <MotiView
        from={reduced ? { opacity: 1 } : { opacity: 0, translateY: 10 }}
        animate={{ opacity: 1, translateY: 0 }}
        transition={reduced ? { type: 'timing', duration: 0 } : motion.softSpring}
        style={[
          styles.card,
          { backgroundColor: theme.surface, borderColor: theme.line },
        ]}
      >
        <View style={[styles.iconWrap, { backgroundColor: theme.accentSoft }]}>
          <Ionicons name={icon} size={30} color={theme.accent} />
        </View>
        <Text style={[styles.title, { color: theme.textPrimary }]}>{title}</Text>
        <Text style={[styles.hint, { color: theme.textSecondary }]}>{hint}</Text>
        <Pressable
          onPress={() => void pick()}
          disabled={busy || full}
          accessibilityRole="button"
          accessibilityLabel={title}
          accessibilityState={{ disabled: busy || full }}
          style={({ pressed }) => [
            styles.button,
            { backgroundColor: theme.accent, opacity: busy || full ? 0.5 : pressed ? 0.85 : 1 },
          ]}
        >
          {busy ? (
            <Ionicons name="hourglass-outline" size={17} color={theme.onAccent} />
          ) : (
            <Ionicons name={web ? 'cloud-upload-outline' : 'folder-open-outline'} size={17} color={theme.onAccent} />
          )}
          <Text style={{ color: theme.onAccent, fontSize: 14, fontWeight: '700' }}>
            {full ? `Лимит ${MAX_ATTACH_FILES} файлов` : web ? 'Выбрать на компьютере' : 'Выбрать файлы'}
          </Text>
        </Pressable>
        <Text style={[styles.note, { color: theme.textDisabled }]}>{note}</Text>
      </MotiView>
      {web ? (
        <WebInput
          ref={inputRef}
          type="file"
          accept={accept}
          multiple
          hidden
          onChange={() => void readWebInput(inputRef.current).then((files) => files.length && addAsFiles(files))}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0, justifyContent: 'center' },
  card: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 20,
    alignItems: 'center',
    gap: 8,
  },
  iconWrap: { width: 58, height: 58, borderRadius: 18, alignItems: 'center', justifyContent: 'center', marginBottom: 2 },
  title: { fontSize: 16, fontWeight: '800' },
  hint: { fontSize: 12.5, lineHeight: 17, textAlign: 'center' },
  button: {
    marginTop: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: 13,
    minHeight: 44,
  },
  note: { fontSize: 10.5, textAlign: 'center', marginTop: 2 },
});
