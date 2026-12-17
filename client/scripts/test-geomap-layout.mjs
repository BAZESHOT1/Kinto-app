#!/usr/bin/env node
/**
 * Смоук-тест разведения меток на карте: вынимает настоящую функцию spiderfy
 * из public/geomap.html (маркеры @layout-start/@layout-end) и прогоняет её
 * с подставной проекцией map.project/unproject.
 *
 * Запуск: node scripts/test-geomap-layout.mjs
 */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../public/geomap.html', import.meta.url), 'utf8');
const block = /\/\* @layout-start \*\/([\s\S]*?)\/\* @layout-end \*\//.exec(html);
if (!block) throw new Error('geomap.html: маркеры @layout-start/@layout-end не найдены');

const map = {
  project: ([lon, lat]) => ({ x: lon * 1000, y: -lat * 1000 }),
  unproject: ([x, y]) => ({ lng: x / 1000, lat: -y / 1000 }),
};
const ctx = { map, Math };
vm.createContext(ctx);
vm.runInContext(block[1], ctx);
const spiderfy = ctx.spiderfy;
if (typeof spiderfy !== 'function') throw new Error('spiderfy не определилась');

const point = (id, lon, lat) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: { nodeId: id } });
const check = (cond, msg) => { if (!cond) throw new Error(msg); };

// 1. Одна метка не двигается.
const single = spiderfy([point(1, 10, 20)]);
check(single.points.length === 1 && single.legs.length === 0, 'одиночная метка не должна смещаться');
check(single.points[0].geometry.coordinates[0] === 10 && single.points[0].geometry.coordinates[1] === 20, 'одиночная метка изменила координаты');

// 2. Две метки в одной точке разводятся в разные стороны.
const pair = spiderfy([point(2, 10, 20), point(1, 10, 20)]);
check(pair.legs.length === 2, 'для пары нужны две ножки');
const [a, b] = pair.points.map((p) => p.geometry.coordinates);
check(a[0] !== b[0] || a[1] !== b[1], 'метки остались на одном месте');
check(Math.hypot(a[0] - 10, a[1] - 20) > 0 && Math.hypot(b[0] - 10, b[1] - 20) > 0, 'смещение нулевое');

// 3. Детерминированность: повторный вызов даёт тот же порядок (сортировка по nodeId).
const again = spiderfy([point(2, 10, 20), point(1, 10, 20)]);
check(JSON.stringify(again.points) === JSON.stringify(pair.points), 'разведение не детерминировано');

// 4. Восемь меток в одной точке получают восемь разных позиций.
const eight = spiderfy(Array.from({ length: 8 }, (_, i) => point(i + 1, 5, 5)));
const uniq = new Set(eight.points.map((p) => p.geometry.coordinates.map((v) => v.toFixed(6)).join(',')));
check(uniq.size === 8, `ожидали 8 разных позиций, получили ${uniq.size}`);

// 5. Далёкие метки не трогаем.
const far = spiderfy([point(1, 0, 0), point(2, 1, 1)]);
check(far.legs.length === 0, 'далёкие метки не должны разводиться');

console.log('geomap layout: ok (single, pair, deterministic, 8-ring, far)');
