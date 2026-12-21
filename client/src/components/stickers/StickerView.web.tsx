/** Веб: WebP через <img>, Lottie/dotLottie через @lottiefiles/dotlottie-react. Грузится и рисуется только в области видимости. */
import React from 'react';
import { Text, View } from 'react-native';
import { DotLottieReact } from '@lottiefiles/dotlottie-react';
import type { StickerInfo } from '../../data/api';
import { BlockedMark } from './BlockedMark';
import { StickerSkeleton, usePlaySlot } from './stickerRuntime';
import { loadStickerBytes, peekStickerBytes } from '../../data/stickers';
import { useEffectiveReduceMotion } from '../../theme/perf';

/**
 * Рендерер dotLottie (canvas) иногда вызывает setFrame/_render при нулевом размере холста и бросает
 * «Failed to construct 'ImageData': The source width is zero». Это асинхронная ошибка — React ErrorBoundary её не видит,
 * поэтому гасим именно её глобально (остальные ошибки не трогаем).
 */
const isImageDataZero = (m: unknown): boolean => typeof m === 'string' && m.includes('ImageData') && /width is zero|height is zero|IndexSizeError/i.test(m);
if (typeof window !== 'undefined' && !(window as unknown as { __stkErrGuard?: boolean }).__stkErrGuard) {
  (window as unknown as { __stkErrGuard?: boolean }).__stkErrGuard = true;
  window.addEventListener('error', (e) => {
    if (isImageDataZero(e.message) || isImageDataZero((e.error as Error | undefined)?.message)) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  });
  window.addEventListener('unhandledrejection', (e) => {
    if (isImageDataZero((e.reason as Error | undefined)?.message)) e.preventDefault();
  });
}

/** Локальный предохранитель: сбой рендера Lottie не ломает экран, показывается эмодзи. */
class LottieGuard extends React.Component<{ fallback: React.ReactNode; children: React.ReactNode }, { bad: boolean }> {
  state = { bad: false };
  static getDerivedStateFromError() { return { bad: true }; }
  componentDidCatch() { /* тихо: стикер заменяется эмодзи */ }
  render() { return this.state.bad ? this.props.fallback : this.props.children; }
}

type Player = { play: () => void; pause: () => void; setFrame?: (n: number) => void; totalFrames?: number; isLoaded?: boolean; addEventListener?: (t: string, f: () => void) => void; removeEventListener?: (t: string, f: () => void) => void };

/** animate: анимация играет зацикленно только при animate=true (и если есть свободный слот), иначе — статичный кадр. */
export function StickerView({ sticker, size = 160, animate = false, bytes, playOnce = false }: { sticker: StickerInfo; size?: number; animate?: boolean; bytes?: Uint8Array; playOnce?: boolean }) {
  const { objectId, key, format, emoji } = sticker;
  const blocked = !!sticker.blocked;
  const [node, setNode] = React.useState<HTMLElement | null>(null);
  const [inView, setInView] = React.useState(typeof IntersectionObserver === 'undefined');
  const [sized, setSized] = React.useState(0);

  // Видимость (с запасом 200px) и положительный размер контейнера.
  React.useEffect(() => {
    if (!node) return undefined;
    const measure = () => setSized(node.clientWidth > 0 && node.clientHeight > 0 ? node.clientWidth : 0);
    measure();
    let io: IntersectionObserver | undefined;
    let ro: ResizeObserver | undefined;
    if (typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver((es) => { const e = es[es.length - 1]; if (e) setInView(e.isIntersecting); }, { rootMargin: '200px' });
      io.observe(node);
    }
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(measure);
      ro.observe(node);
    }
    return () => { io?.disconnect(); ro?.disconnect(); };
  }, [node]);

  const cached = !!bytes || !!peekStickerBytes(objectId);
  const [url, setUrl] = React.useState<string | null>(null);
  /** Lottie-данные передаём плееру напрямую: blob:-адрес запрещён CSP сайта (connect-src), fetch по нему падает. */
  const [animData, setAnimData] = React.useState<string | ArrayBuffer | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [wantLoad, setWantLoad] = React.useState(false);
  if (inView && !wantLoad) setWantLoad(true); // грузим при первом появлении и не отменяем

  React.useEffect(() => { setUrl(null); setAnimData(null); setFailed(false); }, [objectId, key, format]);

  React.useEffect(() => {
    if (blocked || !wantLoad) return undefined;
    let alive = true;
    let created: string | null = null;
    void (bytes ? Promise.resolve(bytes) : loadStickerBytes(objectId, key))
      .then((b) => {
        if (!alive) return;
        if (format === 'webp') {
          created = URL.createObjectURL(new Blob([b as BlobPart], { type: 'image/webp' }));
          setUrl(created);
        } else {
          // Формат определяем по содержимому, а не по полю: zip (PK) = dotLottie, иначе JSON.
          const zip = b.length > 3 && b[0] === 0x50 && b[1] === 0x4b;
          setAnimData(zip ? (b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer) : new TextDecoder().decode(b));
        }
      })
      .catch(() => { if (alive) setFailed(true); });
    return () => {
      alive = false;
      if (created) URL.revokeObjectURL(created);
    };
  }, [blocked, wantLoad, objectId, key, format, bytes]);

  const reduced = useEffectiveReduceMotion();
  const wantsPlay = !reduced && (animate || playOnce) && inView && sized > 0;
  const slot = usePlaySlot(wantsPlay && !playOnce);
  const shouldPlay = playOnce ? wantsPlay : slot;

  const player = React.useRef<Player | null>(null);
  const stateRef = React.useRef({ shouldPlay, playOnce, size: sized > 0 });
  stateRef.current = { shouldPlay, playOnce, size: sized > 0 };
  const applyState = React.useCallback(() => {
    const p = player.current;
    const st = stateRef.current;
    if (!p || !st.size) return; // не трогаем рендерер, пока холст не измерен
    try {
      if (st.playOnce && st.shouldPlay) {
        p.setFrame?.(0); // один проход с начала, остановка на последнем кадре
        p.play();
      } else if (st.shouldPlay) p.play();
      else {
        p.pause();
        // Статичный кадр из середины: нулевой у многих Lottie пустой.
        p.setFrame?.(Math.floor((p.totalFrames ?? 0) * 0.4));
      }
    } catch { /* холст ещё нулевого размера или плеер уничтожен */ }
  }, []);
  React.useEffect(() => { applyState(); }, [shouldPlay, playOnce, sized, applyState]);
  React.useEffect(() => () => {
    const p = player.current;
    player.current = null;
    try { p?.pause(); } catch { /* уже уничтожен */ }
  }, []);

  const box = { width: size, height: size };
  const emojiBox = (
    <View style={{ ...box, alignItems: 'center', justifyContent: 'center' }} accessibilityLabel={`Стикер ${emoji}`}>
      <Text style={{ fontSize: size * 0.45 }}>{emoji}</Text>
    </View>
  );
  if (blocked) return <BlockedMark size={size} />;
  if (failed) return emojiBox;

  const ready = format === 'webp' ? !!url : animData !== null;
  let body: React.ReactNode;
  if (!ready) {
    // Скелетон только если файла ещё нет в кэше; у закэшированных — пустое место (без мигания).
    body = !cached ? <StickerSkeleton size={size} /> : <View style={box} />;
  } else if (format === 'webp') {
    body = React.createElement('img', { src: url ?? undefined, alt: `Стикер ${emoji}`, style: { width: size, height: size, objectFit: 'contain' } });
  } else if (!inView || sized <= 0) {
    body = <View style={box} />; // холст не создаём вне экрана и при нулевом размере
  } else {
    body = (
      <LottieGuard fallback={emojiBox}>
        <DotLottieReact key={objectId} data={animData ?? undefined} autoplay={shouldPlay} loop={!playOnce} dotLottieRefCallback={(d) => {
          const pl = d as unknown as Player | null;
          if (pl === player.current) return;
          player.current = pl;
          if (!pl) return;
          // load может прийти дважды (конструктор + эффект data у dotlottie-react): каждый раз возвращаем нужное состояние.
          pl.addEventListener?.('load', applyState);
          pl.addEventListener?.('loadError', () => setFailed(true));
          if (pl.isLoaded) applyState();
        }} style={{ width: size, height: size }} />
      </LottieGuard>
    );
  }
  return (
    <View ref={(r) => setNode((r as unknown as HTMLElement | null) ?? null)} style={box}>
      {body}
    </View>
  );
}
