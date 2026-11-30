#!/usr/bin/env node
/**
 * Собирает страницу карты для нативных приложений в один файл: public/geomap.html + встроенные MapLibre JS/CSS.
 * Так карта открывается и без интернета (на пустом фоне, если подложка ещё не сохранена).
 * Запуск после изменения public/geomap.html:  node scripts/build-geomap-native.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const css = read('public/maplibre/maplibre-gl.css');
const js = read('public/maplibre/maplibre-gl.js').replace(/<\/script/gi, '<\\/script');
let html = read('public/geomap.html');
const cssTag = '<link rel="stylesheet" href="/maplibre/maplibre-gl.css">';
const jsTag = '<script src="/maplibre/maplibre-gl.js"></script>';
if (!html.includes(cssTag) || !html.includes(jsTag)) throw new Error('geomap.html: теги MapLibre не найдены');
html = html.replace(cssTag, () => `<style>${css}</style>`).replace(jsTag, () => `<script>${js}</script>`);
writeFileSync(
  join(root, 'src/components/modules/geomapNativeHtml.ts'),
  `// Сгенерировано scripts/build-geomap-native.mjs — не редактировать вручную.\n// MapLibre GL JS: BSD-3-Clause, см. public/maplibre/LICENSE.txt\nexport const GEOMAP_HTML: string = ${JSON.stringify(html)};\n`,
);
console.log('geomapNativeHtml.ts', html.length);
