/**
 * Глобальные горячие клавиши (web; на native — только смонтированная,
 * но неактивная модалка справки):
 *  - Ctrl/Cmd+K — перейти к чатам и сфокусировать поиск (событие `sg-focus-search`);
 *  - Ctrl/Cmd+1/2/3 — Чаты / Mini / Настройки (порядок ПК-сайдбара AppNavbar:
 *    chats → mini → settings; мобильная капсула идёт mini → chats → settings,
 *    но физической клавиатуры там обычно нет);
 *  - Ctrl/Cmd+N — новый личный чат (/compose?mode=direct, как кнопка «+»);
 *  - «?» (Shift+/) вне полей ввода — справка по клавишам (`sg-open-shortcuts`);
 *  - Esc слоями: закрыть справку → выйти из /mini-app → свернуть поиск чатов
 *    (cancelable-событие `sg-close-search`) → прежний router.back().
 * В input/textarea сочетания не перехватываются, кроме Esc и Ctrl/Cmd+K.
 * Комбинации браузера/ОС (Ctrl+T/W/R …) не трогаем: preventDefault ставим
 * только на своих клавишах (K/N/1/2/3/?/Esc-слои).
 */
import React from 'react';
import { Platform } from 'react-native';
import { router, usePathname } from 'expo-router';
import { ShortcutsHelpModal } from './ShortcutsHelpModal';
import { setTabDirection } from './transitions/transitionState';

/** Событие открытия справки из настроек (строка «Горячие клавиши»). */
export const SG_OPEN_SHORTCUTS_EVENT = 'sg-open-shortcuts';

/** Открыть справку по горячим клавишам (web; на native — no-op). */
export function openShortcutsHelp(): void {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new Event(SG_OPEN_SHORTCUTS_EVENT));
  } catch {
    /* ignore */
  }
}

function isEditable(target: EventTarget | null): boolean {
  const node = target as HTMLElement | null;
  if (!node) return false;
  const tag = node.tagName?.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || node.isContentEditable === true;
}

/** Порядок вкладок ПК-сайдбара — номера Ctrl+1..3 идут по нему же. */
const TAB_ORDER = ['/chats', '/mini', '/settings'];

export function GlobalHotkeys() {
  const pathname = usePathname();
  const pathnameRef = React.useRef(pathname);
  const [modalOpen, setModalOpen] = React.useState(false);
  const modalOpenRef = React.useRef(false);

  React.useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);

  const setModal = React.useCallback((open: boolean) => {
    modalOpenRef.current = open;
    setModalOpen(open);
  }, []);

  React.useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;

    const openShortcuts = () => setModal(true);

    const navigateTab = (href: string) => {
      const current = pathnameRef.current;
      const from = TAB_ORDER.findIndex(
        (h) => current.startsWith(h) || (h === '/chats' && current.startsWith('/chat/')),
      );
      const to = TAB_ORDER.indexOf(href);
      if (from >= 0 && to >= 0 && from !== to) setTabDirection(Math.sign(to - from));
      if (typeof router.navigate === 'function') router.navigate(href as never);
      else router.push(href as never);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      // IME-состав (русский ввод и пр.): клавиши принадлежат браузеру.
      if (e.isComposing || e.repeat) return;

      if (e.key === 'Escape') {
        // Слой 1: справка. stopImmediatePropagation — чтобы тот же Esc не
        // закрыл ещё и слой под модалкой (RN-Web Modal тоже слушает Esc).
        if (modalOpenRef.current) {
          e.preventDefault();
          e.stopImmediatePropagation();
          setModal(false);
          return;
        }
        // Слой 2: открытое мини-приложение — назад в пул MiniAppHost.
        if (pathnameRef.current.startsWith('/mini-app')) {
          e.preventDefault();
          e.stopImmediatePropagation();
          router.back();
          return;
        }
        // Слой 3: поиск чатов. Cancelable-событие: chats.tsx закрывает
        // активный поиск и preventDefault-ит его — dispatch вернёт false.
        try {
          const handled = !window.dispatchEvent(new CustomEvent('sg-close-search', { cancelable: true }));
          if (handled) {
            e.preventDefault();
            e.stopImmediatePropagation();
            return;
          }
        } catch {
          /* ignore — ниже прежний fallback */
        }
        router.back();
        return;
      }

      // «?» — справка; только вне полей ввода и без служебных модификаторов
      // (e.key уже зависит от раскладки: на RU «?» это Shift+7 и т.п.).
      if (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey && !isEditable(e.target)) {
        e.preventDefault();
        setModal(true);
        return;
      }

      const meta = e.metaKey || e.ctrlKey;
      if (!meta) return;

      const key = e.key.toLowerCase();
      if (key === 'k') {
        // Единственная meta-комбинация, работающая и в полях ввода.
        e.preventDefault();
        router.push('/chats' as never);
        // Даём экрану смонтироваться, затем просим сфокусировать поиск.
        setTimeout(() => {
          try {
            window.dispatchEvent(new Event('sg-focus-search'));
          } catch {
            /* ignore */
          }
        }, 60);
        return;
      }

      if (isEditable(e.target)) return;

      if (key === 'n') {
        e.preventDefault();
        router.push('/compose?mode=direct' as never);
      } else if (key === '1') {
        e.preventDefault();
        navigateTab('/chats');
      } else if (key === '2') {
        e.preventDefault();
        navigateTab('/mini');
      } else if (key === '3') {
        e.preventDefault();
        navigateTab('/settings');
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener(SG_OPEN_SHORTCUTS_EVENT, openShortcuts);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener(SG_OPEN_SHORTCUTS_EVENT, openShortcuts);
    };
  }, [setModal]);

  return <ShortcutsHelpModal visible={modalOpen} onClose={() => setModal(false)} />;
}
