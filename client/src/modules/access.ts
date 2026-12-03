/**
 * Вход телефона на модули kMesh.
 *
 * Hub подписывает «пропуск»: чей это телефон и какой у него открытый ключ. Модуль проверяет подпись Hub и просит доказать
 * владение ключом, поэтому вход работает без интернета, а токены аккаунта на модуль не попадают. Для чужих личных модулей
 * к пропуску прикладывается разрешение владельца, тоже подписанное Hub.
 */
import { p256 } from '@noble/curves/p256';
import { sha256 } from '@noble/hashes/sha2';
import { randomBytes } from '../crypto/random';
import { kv } from '../crypto/storage';
import { api, getSession } from '../data/api';

export interface AccessGrant { id: string; mod6: string; netId: number; iat: number; exp: number; sig: string | null }
interface Pass { prefix: string; netId: number; keyId: number; pub: string; iat: number; exp: number; sig: string }
interface Stored { userId: string; priv: string; pass: Pass | null; grants: AccessGrant[]; at: number }

const KEY = 'kl:mesh-pass';
const REFRESH_MS = 12 * 3600_000;

const toHex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const fromHex = (h: string): Uint8Array => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
const ascii = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

const u32 = (...values: number[]): Uint8Array => {
  const out = new Uint8Array(values.length * 4);
  const view = new DataView(out.buffer);
  values.forEach((v, i) => view.setUint32(i * 4, v >>> 0, true));
  return out;
};

let memory: Stored | null = null;
let refreshing: Promise<void> | null = null;

async function load(): Promise<Stored | null> {
  const userId = getSession()?.userId;
  if (!userId) return null;
  if (memory?.userId === userId) return memory;
  try {
    const raw = JSON.parse(String((await kv.get(KEY)) ?? 'null')) as Stored | null;
    if (raw?.userId === userId && raw.priv) return (memory = raw);
  } catch {
    /* запись повреждена — создаём новую */
  }
  return (memory = { userId, priv: toHex(p256.utils.randomPrivateKey()), pass: null, grants: [], at: 0 });
}

/** Обновить пропуск и разрешения с Hub. Без интернета остаются прежние. */
type PassResponse = Awaited<ReturnType<typeof api.kmeshAccessPass>>;
export function refreshAccess(force = false, ask: (pub: string) => Promise<PassResponse> = api.kmeshAccessPass): Promise<void> {
  refreshing ??= (async () => {
    try {
      const st = await load();
      if (!st || (!force && st.pass && Date.now() - st.at < REFRESH_MS)) return;
      const res = await ask(toHex(p256.getPublicKey(fromHex(st.priv), true)));
      memory = { ...st, pass: res.pass, grants: res.grants, at: Date.now() };
      await kv.set(KEY, JSON.stringify(memory));
    } catch {
      /* офлайн */
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

const alive = (g: AccessGrant): boolean => Boolean(g.sig) && (!g.exp || g.exp * 1000 > Date.now());

/** mod6 личных модулей, куда владельцы сейчас пускают этот аккаунт. */
export async function grantedModules(): Promise<Set<string>> {
  return new Set(((await load())?.grants ?? []).filter(alive).map((g) => g.mod6));
}

/** Первый кадр входа: [1][keyId][случайное число телефона]. */
export async function authBegin(): Promise<{ payload: Uint8Array; nonce: Uint8Array } | null> {
  const st = await load();
  const deviceId = getSession()?.deviceId;
  if (!st || !deviceId) return null;
  const h = sha256(ascii(deviceId));
  const nonce = randomBytes(16);
  return { payload: concat(Uint8Array.of(1), h.slice(0, 4), nonce), nonce };
}

/** Ответ на случайное число модуля: пропуск, подпись телефона и разрешение владельца, если есть. */
export async function authAnswer(mod6: string, moduleNonce: Uint8Array, myNonce: Uint8Array): Promise<Uint8Array | null> {
  let st = await load();
  if (!st?.pass) {
    await refreshAccess(true);
    st = await load();
  }
  const pass = st?.pass;
  if (!st || !pass) return null;
  const sig = fromHex(pass.sig);
  const digest = sha256(concat(ascii('KLINTO-AUTH1'), ascii(mod6), moduleNonce, myNonce));
  const proof = p256.sign(digest, fromHex(st.priv)).toCompactRawBytes();
  const grant = st.grants.find((g) => g.mod6 === mod6 && alive(g));
  let tail: Uint8Array = Uint8Array.of(0);
  if (grant?.sig) {
    const gs = fromHex(grant.sig);
    tail = concat(Uint8Array.of(13 + gs.length), u32(grant.netId, grant.iat, grant.exp), Uint8Array.of(gs.length), gs);
  }
  return concat(
    Uint8Array.of(1), ascii(pass.prefix), u32(pass.netId, pass.keyId, pass.iat, pass.exp), fromHex(pass.pub),
    Uint8Array.of(sig.length), sig, proof, tail,
  );
}

/** Уровень доступа, который назначил модуль. */
export type AccessLevel = 'none' | 'guest' | 'owner';
export interface AccessResult { level: AccessLevel; reason: number; isPublic: boolean }

export function parseAuthResult(p: Uint8Array): AccessResult | null {
  if (p.length < 4 || p[0] !== 1) return null;
  return { level: p[1] === 2 ? 'owner' : p[1] === 1 ? 'guest' : 'none', reason: p[2], isPublic: p[3] === 1 };
}

export function accessReasonText(reason: number): string {
  switch (reason) {
    case 2: return 'Это личный модуль. Нужно разрешение владельца.';
    case 3: return 'Срок доступа к модулю истёк.';
    case 4: return 'Владелец отозвал доступ к модулю.';
    case 5: return 'Модуль не принял пропуск. Подключитесь к интернету и повторите.';
    case 6: return 'На модуле нет свободных мест.';
    case 7: return 'Владелец отключил гостевой доступ.';
    default: return 'Чтобы войти на модуль, один раз откройте приложение с интернетом.';
  }
}
