/**
 * Прогрев декодированных картинок в memory-кэше expo-image.
 *
 * Avatar и медиа чата держат в JS-LRU исходный data-URI, а expo-image поверх
 * этого держит собственный memory/disk-кэш декодированных битмапов. При
 * повторном монтировании <Image> с тем же URI bitmap берётся из памяти, но
 * первый кадр всё равно ждёт декод; prefetch делает этот декод заранее.
 *
 * Только `cachePolicy: 'memory'`: data-URI не нужно лишний раз писать на диск
 * (он и так лежит в постоянном кэше аватаров/медиа). Ошибки глушим — прогрев
 * не критичен, а дубли схлопываются через dedupe (один prefetch на URI).
 */
import { Image } from 'expo-image';
import { dedupe } from './lru';

const inflight = new Map<string, Promise<boolean>>();

/**
 * Заранее декодировать URI в память expo-image. Можно передавать смесь
 * строк/null (удобно для «соседей» в лентах и lightbox). Ничего не грузит
 * из сети сверх того, что уже запросил сам URI: для data-URI сети нет.
 */
export function preloadUris(uris: ReadonlyArray<string | null | undefined>): void {
  for (const uri of uris) {
    if (!uri) continue;
    void dedupe(inflight, uri, () => Image.prefetch(uri, { cachePolicy: 'memory' })).catch(() => false);
  }
}

/**
 * Под давлением памяти: отпустить очередь прогрева. Сами нативные prefetch
 * не отменяются (expo-image не даёт отмены), но JS больше не держит их
 * промисы, а новые прогревы не дедуплицируются со старыми.
 */
export function clearPreloadQueue(): void {
  inflight.clear();
}
