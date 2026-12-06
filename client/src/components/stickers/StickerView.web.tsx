/** Веб: WebP через <img>, Lottie/dotLottie через @lottiefiles/dotlottie-react. */
import React from 'react';
import { Text, View } from 'react-native';
import { DotLottieReact } from '@lottiefiles/dotlottie-react';
import type { StickerInfo } from '../../data/api';
import { loadStickerBytes } from '../../data/stickers';

/** animate: анимация играет зацикленно только при animate=true, иначе — первый кадр. */
export function StickerView({ sticker, size = 160, animate = false, bytes }: { sticker: StickerInfo; size?: number; animate?: boolean; bytes?: Uint8Array }) {
  type Player = { play: () => void; pause: () => void; setFrame?: (n: number) => void; totalFrames?: number; isLoaded?: boolean; addEventListener?: (t: string, f: () => void) => void };
  const player = React.useRef<Player | null>(null);
  const animateRef = React.useRef(animate);
  animateRef.current = animate;
  /** Статичный кадр берём из середины: нулевой у многих Lottie пустой (прозрачный). */
  const applyState = React.useCallback(() => {
    const p = player.current;
    if (!p) return;
    if (animateRef.current) p.play();
    else {
      p.pause();
      p.setFrame?.(Math.floor((p.totalFrames ?? 0) * 0.4));
    }
  }, []);
  React.useEffect(() => { applyState(); }, [animate, applyState]);
  const [url, setUrl] = React.useState<string | null>(null);
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    let alive = true;
    let created: string | null = null;
    setUrl(null);
    setFailed(false);
    void (bytes ? Promise.resolve(bytes) : loadStickerBytes(sticker.objectId, sticker.key))
      .then((b) => {
        const mime = sticker.format === 'webp' ? 'image/webp' : sticker.format === 'lottie' ? 'application/json' : 'application/zip';
        created = URL.createObjectURL(new Blob([b as BlobPart], { type: mime }));
        if (alive) setUrl(created);
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
      if (created) URL.revokeObjectURL(created);
    };
  }, [sticker, bytes]);

  if (failed || !url) {
    return (
      <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }} accessibilityLabel={`Стикер ${sticker.emoji}`}>
        <Text style={{ fontSize: size * 0.45, opacity: failed ? 1 : 0.5 }}>{sticker.emoji}</Text>
      </View>
    );
  }
  if (sticker.format === 'webp') {
    return React.createElement('img', { src: url, alt: `Стикер ${sticker.emoji}`, style: { width: size, height: size, objectFit: 'contain' } });
  }
  return (
    <View style={{ width: size, height: size }}>
      <DotLottieReact src={url} autoplay={animate} loop dotLottieRefCallback={(d) => {
        player.current = d as never;
        const pl = d as unknown as Player | null;
        if (pl?.isLoaded) applyState();
        else pl?.addEventListener?.('load', applyState);
      }} style={{ width: size, height: size }} />
    </View>
  );
}
