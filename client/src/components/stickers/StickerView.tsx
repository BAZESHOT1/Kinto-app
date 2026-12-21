/** Показ стикера: WebP как картинка, Lottie/dotLottie — анимация. Пока файл грузится или не показывается — эмодзи-ассоциация. */
import React from 'react';
import { Text, View } from 'react-native';
import { Image } from 'expo-image';
import LottieView from 'lottie-react-native';
import type { StickerInfo } from '../../data/api';
import { BlockedMark } from './BlockedMark';
import { loadStickerBytes, loadStickerDataUri, peekStickerBytes } from '../../data/stickers';
import { StickerSkeleton, usePlaySlot } from './stickerRuntime';
import { utf8Decode } from '../../crypto/core';
import { useEffectiveReduceMotion } from '../../theme/perf';

/**
 * animate: Lottie играет зацикленно только при animate=true (видимый стикер в диалоге или удержание в панели);
 * иначе показывается первый кадр.
 */
export function StickerView({ sticker, size = 160, animate = false, bytes, playOnce = false }: { sticker: StickerInfo; size?: number; animate?: boolean; bytes?: Uint8Array; playOnce?: boolean }) {
  const lottie = React.useRef<LottieView | null>(null);
  // «Уменьшение движения» и режим «Скорость»: анимация не играет, остаётся статичный кадр.
  const reduced = useEffectiveReduceMotion();
  // Лимит одновременно играющих анимаций: остальные показывают статичный кадр. Ленивая загрузка — за счёт виртуализации списков (FlatList монтирует только видимое).
  const slot = usePlaySlot(animate && !playOnce && !reduced);
  const play = !reduced && (playOnce || slot);
  const cached = !!bytes || !!peekStickerBytes(sticker.objectId);
  const [uri, setUri] = React.useState<string | null>(null);
  const [json, setJson] = React.useState<object | null>(null);
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    let alive = true;
    setUri(null);
    setJson(null);
    setFailed(false);
    if (sticker.blocked) return () => undefined;
    void (async () => {
      try {
        if (sticker.format === 'webp') {
          const u = bytes ? `data:image/webp;base64,${(await import('../../crypto/core')).toB64(bytes)}` : await loadStickerDataUri(sticker);
          if (alive) setUri(u);
        } else if (sticker.format === 'lottie') {
          const b = bytes ?? (await loadStickerBytes(sticker.objectId, sticker.key));
          if (alive) setJson(JSON.parse(utf8Decode(b)));
        } else {
          // dotLottie: на мобильных пишем во временный файл, веб использует StickerView.web.
          const FS = await import('expo-file-system');
          const { toB64 } = await import('../../crypto/core');
          const b = bytes ?? (await loadStickerBytes(sticker.objectId, sticker.key));
          const path = `${FS.cacheDirectory}stk-${sticker.id}.lottie`;
          await FS.writeAsStringAsync(path, toB64(b), { encoding: FS.EncodingType.Base64 });
          if (alive) setUri(path);
        }
      } catch {
        if (alive) setFailed(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, [sticker, bytes]);

  React.useEffect(() => {
    // playOnce: один проход анимации с начала, остановка на последнем кадре; иначе — как раньше.
    // При reduced motion play=false — не играем даже один проход, остаётся статичный кадр.
    if (playOnce && play) {
      lottie.current?.reset();
      lottie.current?.play();
    } else if (play) lottie.current?.play();
    else lottie.current?.pause();
  }, [play, playOnce, json, uri]);

  if (sticker.blocked) return <BlockedMark size={size} />;
  const box = { width: size, height: size, alignItems: 'center' as const, justifyContent: 'center' as const };
  if (!failed && !uri && !json && !sticker.blocked) {
    return cached ? <View style={box} /> : <StickerSkeleton size={size} />;
  }
  if (failed || (!uri && !json)) {
    return (
      <View style={box} accessibilityLabel={`Стикер ${sticker.emoji}`}>
        <Text style={{ fontSize: size * 0.45, opacity: failed ? 1 : 0.5 }}>{sticker.emoji}</Text>
      </View>
    );
  }
  if (sticker.format === 'webp' && uri) {
    return <Image source={{ uri }} style={{ width: size, height: size }} contentFit="contain" accessibilityLabel={`Стикер ${sticker.emoji}`} />;
  }
  return (
    <View style={box} accessibilityLabel={`Стикер ${sticker.emoji}`}>
      <LottieView ref={lottie} source={(json ?? { uri: uri! }) as never} autoPlay={play} loop={!playOnce} progress={play ? undefined : 0.4} style={{ width: size, height: size }} />
    </View>
  );
}
