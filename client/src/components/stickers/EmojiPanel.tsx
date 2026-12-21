/** Панель под полем ввода: эмодзи, стикеры, GIF — с поиском. */
import React from 'react';
import { Animated, Easing, FlatList, PanResponder, Pressable, ScrollView, Text, TextInput, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as api from '../../data/api';
import type { GifInfo, StickerInfo } from '../../data/api';
import { EMOJI_CATEGORIES, searchEmoji } from '../../data/emoji';
import { invalidateStickerInfo, loadStickerBytes, loadStickerDataUri, peekStickerDataUri, uploadStickerFile } from '../../data/stickers';
import { frequentStickers, recordStickerUse } from '../../state/stickerUse';
import { useTheme } from '../../theme/useTheme';
import { useStore } from '../../state/useStore';
import { StickerView } from './StickerView';
import { BlockedMark, BLOCKED_TEXT } from './BlockedMark';
import { pickFiles } from './pickFiles';
import { ConfirmDialog } from '../chat/ConfirmDialog';
import { useMe } from '../../data/queries';
import { useReducedMotion } from '../useReducedMotion';

type Tab = 'emoji' | 'stickers' | 'gif';

/**
 * Фиксированная высота телефонного слота панели (audit item 6): родительский
 * экран ([id].tsx) резервирует в paddingBottom списка ровно эту высоту один
 * раз при открытии/закрытии; внутри слота панель только СДВИГАЕТСЯ
 * transform: translateY — никакой анимации высоты и per-frame layout списка.
 */
export const EMOJI_PANEL_SLOT_H = 330;

export function EmojiPanel({
  onEmoji,
  onSticker,
  onGif,
  variant = 'phone',
  onClose,
}: {
  onEmoji: (e: string) => void;
  onSticker: (s: StickerInfo) => void;
  /** Отправить GIF: байты расшифрованного файла. */
  onGif: (g: GifInfo, bytes: Uint8Array) => void;
  /** phone — выезжающая панель с растяжением; side — постоянная колонка справа от диалога (ПК). */
  variant?: 'phone' | 'side';
  onClose?: () => void;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const [tab, setTab] = React.useState<Tab>('emoji');
  const [q, setQ] = React.useState('');
  const [debounced, setDebounced] = React.useState('');
  // При открытии пикера кэш данных стикеров сбрасывается: свежие блокировки видны сразу.
  React.useEffect(() => { invalidateStickerInfo(); }, []);
  React.useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);

  /* Телефон (audit item 6): панель занимает ФИКСИРОВАННЫЙ слот EMOJI_PANEL_SLOT_H
   * (высота слота у родителя меняется один раз при открытии/закрытии), а появление
   * и drag-to-close — только transform: translateY внутри overflow-hidden слота.
   * Высоту ничего не анимирует: layout/паддинги списка не меняются покадрово.
   * Прежнее «растяжение почти на весь экран» убрано сознательно — оно и было
   * источником per-frame смены высоты композера. */
  const panelH = EMOJI_PANEL_SLOT_H;
  const slideY = React.useRef(new Animated.Value(reduced ? 0 : panelH)).current;
  const contentY = React.useRef(0);
  const closeRef = React.useRef(onClose);
  closeRef.current = onClose;
  React.useEffect(() => {
    if (variant !== 'phone') return undefined;
    if (reduced) {
      slideY.setValue(0);
      return undefined;
    }
    Animated.spring(slideY, { toValue: 0, damping: 24, stiffness: 240, mass: 0.9, useNativeDriver: true }).start();
    return undefined;
  }, [variant, reduced, slideY]);
  /** Запоминаем позицию списка (без setState: прокрутка не вызывает перерисовок). */
  const onScroll = React.useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    contentY.current = e.nativeEvent.contentOffset.y;
  }, []);
  /**
   * Drag-to-close только вниз: во время драга меняется лишь translateY (0..panelH),
   * на отпускании — snap к открытому состоянию (0) или уезжание вниз (panelH) + onClose.
   * Содержимое перехватывает жест вниз только у самого верха своего списка.
   */
  const closing = React.useRef(false);
  const settle = React.useCallback((offset: number, vy: number) => {
    if (closing.current) return;
    // Скорость (px/мс, вниз > 0) смещает проекцию: быстрый бросок закрывает и при коротком пути.
    const projected = offset + vy * 150;
    if (projected > panelH * 0.4) {
      closing.current = true;
      slideY.stopAnimation();
      Animated.timing(slideY, { toValue: panelH, duration: 180, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start(({ finished }) => {
        closing.current = false;
        if (finished) closeRef.current?.();
      });
      return;
    }
    Animated.spring(slideY, { toValue: 0, damping: 24, stiffness: 240, mass: 0.9, useNativeDriver: true }).start();
  }, [slideY, panelH]);
  const makeSlidePan = React.useCallback((isHandle: boolean) => {
    let startY = 0;
    let dy0 = 0;
    const current = (g: { dy: number }) => Math.max(0, Math.min(panelH, startY + (g.dy - dy0)));
    return PanResponder.create({
      onStartShouldSetPanResponder: () => isHandle,
      onMoveShouldSetPanResponder: (_e, g) => isHandle && Math.abs(g.dy) > 3,
      onMoveShouldSetPanResponderCapture: (_e, g) => {
        if (isHandle) return false;
        if (g.dy <= 0 || Math.abs(g.dy) < 8 || Math.abs(g.dy) < Math.abs(g.dx) * 1.4) return false;
        return contentY.current <= 0;
      },
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (_e, g) => {
        slideY.stopAnimation((v) => { startY = v; });
        dy0 = g.dy;
      },
      onPanResponderMove: (_e, g) => slideY.setValue(current(g)),
      onPanResponderRelease: (_e, g) => settle(current(g), g.vy),
      onPanResponderTerminate: (_e, g) => settle(current(g), 0),
    });
  }, [slideY, settle, panelH]);
  const pan = React.useMemo(() => makeSlidePan(true), [makeSlidePan]);
  const bodyPan = React.useMemo(() => makeSlidePan(false), [makeSlidePan]);
  const scrollEnabled = true;

  const [hold, setHold] = React.useState<StickerInfo | null>(null);
  const pickSticker = React.useCallback((s: StickerInfo) => {
    if (s.blocked) {
      useStore.getState().pushToast({ kind: 'error', message: BLOCKED_TEXT });
      return;
    }
    recordStickerUse(s);
    onSticker(s);
  }, [onSticker]);

  const tabs: [Tab, string][] = [['emoji', 'Эмодзи'], ['stickers', 'Стикеры'], ['gif', 'GIF']];
  const Wrapper: React.ElementType = variant === 'phone' ? Animated.View : View;
  const wrapperStyle =
    variant === 'phone'
      ? { height: panelH, transform: [{ translateY: slideY }], borderTopWidth: 1, borderTopColor: theme.line, backgroundColor: theme.background, borderTopLeftRadius: 20, borderTopRightRadius: 20, overflow: 'hidden' as const }
      : { flex: 1, backgroundColor: theme.background };
  return (
    <Wrapper style={wrapperStyle}>
      {variant === 'phone' ? (
        <View {...pan.panHandlers} style={{ alignItems: 'center', paddingTop: 8, paddingBottom: 4 }} accessibilityLabel="Потяните вниз, чтобы закрыть">
          <View style={{ width: 40, height: 5, borderRadius: 3, backgroundColor: theme.textDisabled }} />
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', paddingHorizontal: 8 }}>
        {tabs.map(([k, l]) => (
          <Pressable key={k} onPress={() => { setTab(k); setQ(''); contentY.current = 0; }} accessibilityRole="tab" accessibilityState={{ selected: tab === k }} style={{ flex: 1, alignItems: 'center', paddingVertical: 10, borderBottomWidth: 2, borderBottomColor: tab === k ? theme.accent : 'transparent' }}>
            <Text style={{ color: tab === k ? theme.accent : theme.textSecondary, fontWeight: '700' }}>{l}</Text>
          </Pressable>
        ))}
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, margin: 8, paddingHorizontal: 12, height: 38, borderRadius: 12, backgroundColor: theme.surface }}>
        <Ionicons name="search" size={16} color={theme.textSecondary} />
        <TextInput value={q} onChangeText={setQ} placeholder={tab === 'emoji' ? 'Поиск эмодзи' : tab === 'stickers' ? 'Поиск стикеров и наборов' : 'Поиск GIF'} placeholderTextColor={theme.textSecondary} style={{ flex: 1, color: theme.textPrimary, fontSize: 14 }} />
      </View>
      <View style={{ flex: 1 }} {...(variant === 'phone' ? bodyPan.panHandlers : {})}>
        {tab === 'emoji' ? <EmojiTab q={debounced} onPick={onEmoji} onScroll={onScroll} scrollEnabled={scrollEnabled} /> : null}
        {tab === 'stickers' ? <StickersTab q={debounced} onPick={pickSticker} onHold={setHold} onScroll={onScroll} scrollEnabled={scrollEnabled} /> : null}
        {tab === 'gif' ? <GifTab q={debounced} onPick={onGif} onScroll={onScroll} scrollEnabled={scrollEnabled} /> : null}
      </View>
      <HoldPreview sticker={hold} />
    </Wrapper>
  );
}

type ScrollCb = (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
type Common = { onScroll: ScrollCb; scrollEnabled: boolean };

function EmojiTab({ q, onPick, onScroll, scrollEnabled }: { q: string; onPick: (e: string) => void } & Common) {
  const theme = useTheme();
  const found = q ? searchEmoji(q) : null;
  const cell = (e: string) => (
    <Pressable key={e} onPress={() => onPick(e)} accessibilityLabel={e} style={{ width: '12.5%', alignItems: 'center', paddingVertical: 5 }}>
      <Text style={{ fontSize: 26 }}>{e}</Text>
    </Pressable>
  );
  return (
    <ScrollView onScroll={onScroll} scrollEnabled={scrollEnabled} scrollEventThrottle={32} contentContainerStyle={{ paddingHorizontal: 8, paddingBottom: 16 }}>
      {found ? (
        found.length ? <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>{found.map(cell)}</View> : <Text style={{ color: theme.textSecondary, textAlign: 'center', marginTop: 24 }}>Ничего не найдено</Text>
      ) : (
        EMOJI_CATEGORIES.map((c) => (
          <View key={c.id}>
            <Text style={{ color: theme.textSecondary, fontSize: 12, fontWeight: '700', marginTop: 8, marginBottom: 2 }}>{c.label}</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>{c.items.map(cell)}</View>
          </View>
        ))
      )}
    </ScrollView>
  );
}

/** Стикер в списке: без анимации; удержание пальца показывает увеличенную анимированную копию по центру окна. */
function StickerCell({ s, onPick, onHold }: { s: StickerInfo; onPick: (s: StickerInfo) => void; onHold: (s: StickerInfo | null) => void }) {
  return (
    <Pressable
      onPress={() => onPick(s)}
      onLongPress={() => (s.blocked ? undefined : onHold(s))}
      onPressOut={() => onHold(null)}
      delayLongPress={220}
      style={{ width: '25%', alignItems: 'center', padding: 4 }}
    >
      <StickerView sticker={s} size={68} />
    </Pressable>
  );
}

/** Кружок набора: аватарка — его первый стикер. */
function PackCircle({ sticker, onPress, label }: { sticker?: StickerInfo; onPress: () => void; label: string }) {
  const theme = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label}
      style={{ width: 46, height: 46, borderRadius: 23, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.line, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
      {sticker ? <StickerView sticker={sticker} size={34} /> : <Ionicons name="images-outline" size={20} color={theme.textSecondary} />}
    </Pressable>
  );
}

/** Популярный набор: первый стикер подгружается отдельно. */
function PopularPackCircle({ id, title, onPress }: { id: string; title: string; onPress: () => void }) {
  const pack = useQuery({ queryKey: ['stickers', 'pack', id], queryFn: () => api.api.stickerPack(id), staleTime: 10 * 60_000 });
  return <PackCircle sticker={pack.data?.stickers[0]} onPress={onPress} label={`Набор ${title}`} />;
}

function StickersTab({ q, onPick, onHold, onScroll, scrollEnabled }: { q: string; onPick: (s: StickerInfo) => void; onHold: (s: StickerInfo | null) => void } & Common) {
  const theme = useTheme();
  const qc = useQueryClient();
  const mine = useQuery({ queryKey: ['stickers', 'mine'], queryFn: () => api.api.stickerMine() });
  const myName = useMe().data?.username;
  const popular = useQuery({ queryKey: ['stickers', 'popular'], queryFn: () => api.api.stickerSearchPacks(''), staleTime: 5 * 60_000 });
  const found = useQuery({ queryKey: ['stickers', 'search', q], queryFn: () => api.api.stickerSearch(q), enabled: Boolean(q) });
  const packs = useQuery({ queryKey: ['stickers', 'packs', q], queryFn: () => api.api.stickerSearchPacks(q), enabled: Boolean(q) });
  const scroller = React.useRef<ScrollView | null>(null);
  const sectionY = React.useRef<Record<string, number>>({});
  const frequent = React.useMemo(() => frequentStickers(8), [mine.data]);
  const [removing, setRemoving] = React.useState<{ id: string; title: string } | null>(null);
  const [removeBusy, setRemoveBusy] = React.useState(false);

  if (q) {
    const items = found.data?.stickers ?? [];
    const pk = packs.data?.packs ?? [];
    return (
      <ScrollView onScroll={onScroll} scrollEnabled={scrollEnabled} scrollEventThrottle={32} contentContainerStyle={{ paddingHorizontal: 8, paddingBottom: 16 }}>
        {pk.length ? <Text style={{ color: theme.textSecondary, fontSize: 12, fontWeight: '700', marginBottom: 4 }}>Наборы</Text> : null}
        {pk.map((p) => (
          <View key={p.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6 }}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: theme.textPrimary, fontWeight: '700' }} numberOfLines={1}>{p.title}</Text>
              <Text style={{ color: theme.textSecondary, fontSize: 12 }} numberOfLines={1}>{p.description || `${p.count} стикеров · @${p.ownerUsername}`}</Text>
            </View>
            <Pressable onPress={() => router.push(`/sticker/${p.slug}` as never)}><Text style={{ color: theme.accent, fontWeight: '700' }}>Открыть</Text></Pressable>
          </View>
        ))}
        {items.length ? <Text style={{ color: theme.textSecondary, fontSize: 12, fontWeight: '700', marginTop: 6 }}>Стикеры</Text> : null}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
          {items.map((s) => <StickerCell key={s.id} s={s} onPick={onPick} onHold={onHold} />)}
        </View>
        {!items.length && !pk.length ? <Text style={{ color: theme.textSecondary, textAlign: 'center', marginTop: 24 }}>{found.isLoading ? 'Поиск…' : 'Ничего не найдено'}</Text> : null}
      </ScrollView>
    );
  }

  const packsMine = mine.data?.packs ?? [];
  const mineIds = new Set(packsMine.map((p) => p.id));
  const popularPacks = (popular.data?.packs ?? []).filter((p) => !mineIds.has(p.id)).slice(0, 10);
  const scrollTo = (key: string) => scroller.current?.scrollTo({ y: Math.max(0, (sectionY.current[key] ?? 0) - 4), animated: true });

  return (
    <View style={{ flex: 1 }}>
      {/* Ряд наборов: «+», добавленные наборы, затем популярные. */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, minHeight: 54 }} contentContainerStyle={{ paddingHorizontal: 8, paddingVertical: 4, gap: 8, alignItems: 'center' }}>
        <Pressable onPress={() => router.push('/sticker-new' as never)} accessibilityRole="button" accessibilityLabel="Создать стикерпак"
          style={{ width: 46, height: 46, borderRadius: 23, backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center' }}>
          <Ionicons name="add" size={26} color={theme.onAccent} />
        </Pressable>
        {packsMine.map((p) => <PackCircle key={p.id} sticker={p.stickers[0]} label={`Набор ${p.title}`} onPress={() => scrollTo(p.id)} />)}
        {popularPacks.map((p) => <PopularPackCircle key={p.id} id={p.id} title={p.title} onPress={() => router.push(`/sticker/${p.slug}` as never)} />)}
      </ScrollView>
      <ScrollView ref={scroller} onScroll={onScroll} scrollEnabled={scrollEnabled} scrollEventThrottle={32} contentContainerStyle={{ paddingHorizontal: 8, paddingBottom: 16 }}>
        {frequent.length ? (
          <View>
            <Text style={{ color: theme.textSecondary, fontSize: 12, fontWeight: '700', marginTop: 6 }}>Часто используемые</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
              {frequent.map((s) => <StickerCell key={`f-${s.id}`} s={s} onPick={onPick} onHold={onHold} />)}
            </View>
          </View>
        ) : null}
        {packsMine.map((p) => (
          <View key={p.id} onLayout={(e) => { sectionY.current[p.id] = e.nativeEvent.layout.y; }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 8 }}>
              <Text style={{ color: theme.textSecondary, fontSize: 12, fontWeight: '700', flex: 1 }} numberOfLines={1}>{p.title}</Text>
              {myName && p.ownerUsername === myName ? (
                <Pressable onPress={() => router.push(`/sticker/${p.slug}` as never)} hitSlop={8} accessibilityLabel="Управлять набором" style={{ marginRight: 12 }}>
                  <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '700' }}>Управлять</Text>
                </Pressable>
              ) : null}
              <Pressable onPress={() => setRemoving(p)} hitSlop={8} accessibilityLabel="Убрать набор">
                <Ionicons name="close" size={16} color={theme.textDisabled} />
              </Pressable>
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
              {p.stickers.map((s) => <StickerCell key={s.id} s={s} onPick={onPick} onHold={onHold} />)}
            </View>
          </View>
        ))}
        {!packsMine.length ? <Text style={{ color: theme.textSecondary, textAlign: 'center', marginTop: 16 }}>У вас пока нет стикерпаков. Выберите популярный набор в ряду сверху или создайте свой.</Text> : null}
      </ScrollView>
      <ConfirmDialog
        visible={removing !== null}
        title="Убрать стикерпак?"
        message={`«${removing?.title ?? ''}» исчезнет из ваших наборов. Вернуть его можно по ссылке или через поиск.`}
        confirmLabel="Убрать"
        busy={removeBusy}
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          if (!removing) return;
          setRemoveBusy(true);
          void api.api.stickerRemovePack(removing.id)
            .then(() => qc.invalidateQueries({ queryKey: ['stickers', 'mine'] }))
            .finally(() => { setRemoveBusy(false); setRemoving(null); });
        }}
      />
    </View>
  );
}

/** Увеличенная анимированная копия удерживаемого стикера: по центру окна поверх всего, плавно появляется и возвращается. */
function HoldPreview({ sticker }: { sticker: StickerInfo | null }) {
  const [shown, setShown] = React.useState<StickerInfo | null>(null);
  const t = React.useRef(new Animated.Value(0)).current;
  React.useEffect(() => {
    if (sticker) {
      setShown(sticker);
      Animated.spring(t, { toValue: 1, damping: 16, stiffness: 220, mass: 0.8, useNativeDriver: true }).start();
    } else if (shown) {
      Animated.timing(t, { toValue: 0, duration: 160, useNativeDriver: true }).start(({ finished }) => {
        if (finished) setShown(null);
      });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sticker]);
  if (!shown) return null;
  return (
    <Animated.View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.35)', opacity: t, zIndex: 50 }}>
      <Animated.View style={{ transform: [{ scale: t.interpolate({ inputRange: [0, 1], outputRange: [0.35, 1] }) }] }}>
        <StickerView sticker={shown} size={220} animate />
      </Animated.View>
    </Animated.View>
  );
}

function GifThumb({ g, onPress }: { g: GifInfo; onPress: () => void }) {
  // MIME подменяем у готового data-URI: байты GIF-панели приходят как webp-контейнер.
  const asMime = React.useCallback(
    (u: string) => u.replace('image/webp', g.mime.startsWith('image/') ? g.mime : 'image/gif'),
    [g.mime],
  );
  // Синхронный хит кэша: повторный монтаж плитки рисует GIF сразу, без мигания.
  const [uri, setUri] = React.useState<string | null>(() => {
    const hit = peekStickerDataUri(g.objectId);
    return hit ? asMime(hit) : null;
  });
  React.useEffect(() => {
    if (g.blocked) return undefined;
    let alive = true;
    const hit = peekStickerDataUri(g.objectId);
    if (hit) {
      setUri(asMime(hit));
      return () => { alive = false; };
    }
    void loadStickerDataUri({ objectId: g.objectId, key: g.key, format: 'webp' }).then((u) => alive && setUri(asMime(u))).catch(() => undefined);
    return () => { alive = false; };
    // Объект g пересоздаётся при обновлении списка: зависимости — стабильные поля.
  }, [g.objectId, g.key, g.blocked, asMime]);
  return (
    <Pressable onPress={g.blocked ? () => useStore.getState().pushToast({ kind: 'error', message: BLOCKED_TEXT }) : onPress} style={{ width: '33.33%', padding: 3 }}>
      {g.blocked ? <BlockedMark size={90} hint={false} /> : uri ? <Image source={{ uri }} style={{ width: '100%', aspectRatio: 1, borderRadius: 10 }} contentFit="cover" /> : <View style={{ width: '100%', aspectRatio: 1, borderRadius: 10, backgroundColor: '#1C1C1E' }} />}
    </Pressable>
  );
}

function GifTab({ q, onPick, onScroll, scrollEnabled }: { q: string; onPick: (g: GifInfo, bytes: Uint8Array) => void } & Common) {
  const theme = useTheme();
  const qc = useQueryClient();
  const gifs = useQuery({ queryKey: ['gifs', 'mine', q], queryFn: () => api.api.gifMine(q) });
  const [busy, setBusy] = React.useState(false);
  const add = async () => {
    setBusy(true);
    try {
      for (const f of await pickFiles(['image/gif', 'image/webp'], true)) {
        if (f.bytes.length > 8 * 1024 * 1024) continue;
        const up = await uploadStickerFile(f.bytes);
        await api.api.gifAdd({ objectId: up.objectId, key: up.key, mime: f.mime === 'image/webp' ? 'image/webp' : 'image/gif', tags: f.name.replace(/\.[^.]+$/, '') });
      }
      await qc.invalidateQueries({ queryKey: ['gifs'] });
    } finally {
      setBusy(false);
    }
  };
  const list = gifs.data?.gifs ?? [];
  return (
    <FlatList
      onScroll={onScroll}
      scrollEnabled={scrollEnabled}
      scrollEventThrottle={32}
      data={list}
      numColumns={3}
      keyExtractor={(g) => g.id}
      contentContainerStyle={{ paddingHorizontal: 8, paddingBottom: 16 }}
      ListHeaderComponent={
        <Pressable onPress={() => void add()} disabled={busy} accessibilityRole="button" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8 }}>
          <Ionicons name="cloud-upload-outline" size={20} color={theme.accent} />
          <Text style={{ color: theme.accent, fontWeight: '700' }}>{busy ? 'Загрузка…' : 'Загрузить GIF'}</Text>
        </Pressable>
      }
      ListEmptyComponent={<Text style={{ color: theme.textSecondary, textAlign: 'center', marginTop: 16 }}>В коллекции пусто. Загрузите GIF или добавьте полученный в чате.</Text>}
      renderItem={({ item }) => <GifThumb g={item} onPress={() => void loadStickerBytes(item.objectId, item.key).then((b) => onPick(item, b))} />}
    />
  );
}
