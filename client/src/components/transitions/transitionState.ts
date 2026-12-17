/** Состояние переходов: рамка компонента-источника и проигрыватель выхода активного экрана. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

let origin: Rect | null = null;
let originAt = 0;

/** Запомнить рамку компонента, из которого «вырастет» следующий экран. */
export function setTransitionOrigin(rect: Rect): void {
  origin = rect;
  originAt = Date.now();
}

/** Забрать рамку (действует 1.5 с, чтобы старая не попала в чужой переход). */
export function consumeOrigin(): Rect | null {
  const r = origin && Date.now() - originAt < 1500 ? origin : null;
  origin = null;
  return r;
}

/** Измерить компонент и запомнить его рамку; вызывать перед router.push. */
export function captureOrigin(ref: { current: { measureInWindow?: (cb: (x: number, y: number, w: number, h: number) => void) => void } | null }): Promise<void> {
  return new Promise((resolve) => {
    const node = ref.current;
    if (!node?.measureInWindow) return resolve();
    try {
      node.measureInWindow((x, y, w, h) => {
        if (w > 0 && h > 0) setTransitionOrigin({ x, y, w, h });
        resolve();
      });
    } catch {
      resolve();
    }
  });
}

type ExitPlayer = (done: () => void) => void;
const exitPlayers: ExitPlayer[] = [];

/** Зарегистрировать проигрыватель выхода экрана; возвращает функцию снятия (экраны лежат стопкой). */
export function registerExit(fn: ExitPlayer): () => void {
  exitPlayers.push(fn);
  return () => {
    const i = exitPlayers.lastIndexOf(fn);
    if (i >= 0) exitPlayers.splice(i, 1);
  };
}

/** Проиграть анимацию выхода верхнего экрана; false — анимации нет, закрывать сразу. */
export function playExit(done: () => void): boolean {
  const p = exitPlayers[exitPlayers.length - 1];
  if (!p) return false;
  p(done);
  return true;
}

/* ---- переходы между страницами навбара (Mini / Чаты / Настройки) ---- */
let tabDir = 0;
let tabAt = 0;

/** Направление перехода: +1 — новая страница правее (въезжает справа), -1 — левее. */
export function setTabDirection(dir: number): void {
  tabDir = dir;
  tabAt = Date.now();
}

export function consumeTabDirection(): number {
  const d = peekTabDirection();
  tabDir = 0;
  return d;
}

/**
 * То же направление, но без сброса: нужен для стартового значения сдвига
 * в первом рендере вкладки (до отрисовки кадра), чтобы страница не мигнула
 * на месте перед анимацией.
 */
export function peekTabDirection(): number {
  return Date.now() - tabAt < 1000 ? tabDir : 0;
}
