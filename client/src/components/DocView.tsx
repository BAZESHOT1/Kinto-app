/** Просмотр документации: упрощённый Markdown (#, ##, ###, списки «- », блоки ```, `код`) и кнопка-модалка. */
import React from 'react';
import { Modal, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { useTheme } from '../theme/useTheme';
import { Btn } from './Btn';

const MONO = Platform.OS === 'web' ? 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' : Platform.OS === 'ios' ? 'Menlo' : 'monospace';

function Inline({ text, color, code }: { text: string; color: string; code: string }) {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).filter(Boolean);
  return (
    <Text style={{ color, fontSize: 14.5, lineHeight: 22 }}>
      {parts.map((p, i) =>
        p.startsWith('`') ? <Text key={i} style={{ fontFamily: MONO, color: code, fontSize: 13.5 }}>{p.slice(1, -1)}</Text>
          : p.startsWith('**') ? <Text key={i} style={{ fontWeight: '800' }}>{p.slice(2, -2)}</Text>
            : <Text key={i}>{p}</Text>,
      )}
    </Text>
  );
}

export function DocView({ source }: { source: string }) {
  const theme = useTheme();
  const blocks = React.useMemo(() => {
    const out: { t: 'h1' | 'h2' | 'h3' | 'p' | 'li' | 'code'; text: string }[] = [];
    const lines = source.replace(/\r/g, '').split('\n');
    let i = 0;
    while (i < lines.length) {
      const l = lines[i]!;
      if (l.startsWith('```')) {
        const buf: string[] = [];
        i += 1;
        while (i < lines.length && !lines[i]!.startsWith('```')) buf.push(lines[i++]!);
        i += 1;
        out.push({ t: 'code', text: buf.join('\n') });
        continue;
      }
      if (l.startsWith('#### ')) out.push({ t: 'h3', text: l.slice(5) });
      else if (l.startsWith('### ')) out.push({ t: 'h3', text: l.slice(4) });
      else if (l.startsWith('## ')) out.push({ t: 'h2', text: l.slice(3) });
      else if (l.startsWith('# ')) out.push({ t: 'h1', text: l.slice(2) });
      else if (l.startsWith('- ') || l.startsWith('* ')) out.push({ t: 'li', text: l.slice(2) });
      // Нумерованные списки и цитаты рендерим тем же пунктом: цифра/маркер
      // остаётся в тексте и читается агентами как обычный Markdown.
      else if (/^\d+\.\s/.test(l)) out.push({ t: 'li', text: l });
      else if (l.startsWith('> ')) out.push({ t: 'p', text: l.slice(2) });
      else if (/^---+$/.test(l.trim())) out.push({ t: 'p', text: '────────' });
      else if (l.trim()) out.push({ t: 'p', text: l });
      i += 1;
    }
    return out;
  }, [source]);
  return (
    <View style={{ gap: 10 }}>
      {blocks.map((b, i) => {
        if (b.t === 'h1') return <Text key={i} style={{ color: theme.textPrimary, fontSize: 24, fontWeight: '800', marginTop: 12 }}>{b.text}</Text>;
        if (b.t === 'h2') return <Text key={i} style={{ color: theme.textPrimary, fontSize: 18, fontWeight: '800', marginTop: 14 }}>{b.text}</Text>;
        if (b.t === 'h3') return <Text key={i} style={{ color: theme.textPrimary, fontSize: 15.5, fontWeight: '700', marginTop: 8 }}>{b.text}</Text>;
        if (b.t === 'li') {
          return (
            <View key={i} style={{ flexDirection: 'row', gap: 8, paddingLeft: 6 }}>
              <Text style={{ color: theme.textSecondary }}>•</Text>
              <View style={{ flex: 1 }}><Inline text={b.text} color={theme.textPrimary} code={theme.accent} /></View>
            </View>
          );
        }
        if (b.t === 'code') {
          return (
            <View key={i} style={{ borderRadius: 12, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.line }}>
              <Pressable onPress={() => void Clipboard.setStringAsync(b.text)} accessibilityLabel="Скопировать код" hitSlop={8} style={{ position: 'absolute', right: 8, top: 8, zIndex: 2 }}>
                <Ionicons name="copy-outline" size={16} color={theme.textDisabled} />
              </Pressable>
              <ScrollView horizontal showsHorizontalScrollIndicator>
                <Text selectable style={{ fontFamily: MONO, fontSize: 12.5, lineHeight: 19, color: theme.textPrimary, padding: 12, paddingRight: 32 }}>{b.text}</Text>
              </ScrollView>
            </View>
          );
        }
        return <Inline key={i} text={b.text} color={theme.textPrimary} code={theme.accent} />;
      })}
    </View>
  );
}

/** Кнопка, открывающая документацию в полноэкранном окне. */
export function DocButton({ title, source, variant = 'ghost' }: { title: string; source: string; variant?: 'ghost' | 'primary' }) {
  const theme = useTheme();
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <Btn title={title} variant={variant as never} onPress={() => setOpen(true)} />
      <Modal visible={open} animationType="slide" onRequestClose={() => setOpen(false)}>
        <View style={{ flex: 1, backgroundColor: theme.background }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14, borderBottomWidth: 1, borderBottomColor: theme.line }}>
            <Pressable onPress={() => setOpen(false)} accessibilityRole="button" accessibilityLabel="Закрыть документацию"
              style={{ width: 42, height: 42, borderRadius: 21, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.line, alignItems: 'center', justifyContent: 'center' }}>
              <Ionicons name="close" size={22} color={theme.textPrimary} />
            </Pressable>
            <Text style={{ color: theme.textPrimary, fontSize: 17, fontWeight: '800', flex: 1 }} numberOfLines={1}>{title}</Text>
          </View>
          <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 60, maxWidth: 900, alignSelf: 'center', width: '100%' }}>
            <DocView source={source} />
          </ScrollView>
        </View>
      </Modal>
    </>
  );
}
