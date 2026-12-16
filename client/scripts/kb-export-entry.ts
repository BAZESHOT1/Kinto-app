/**
 * Экспорт Базы знаний в статические файлы для агентов и внешних читателей:
 * public/kb.md, public/kb-admin.md и public/llms.txt.
 *
 * Запускается esbuild'ом (npm run export:kb) перед web-сборкой. Источник тот же,
 * что у экрана /kb, поэтому файлы не расходятся с интерфейсом.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { kbMarkdown } from '../src/docs/kb';

const out = process.argv[2] ?? 'public';
mkdirSync(out, { recursive: true });

writeFileSync(`${out}/kb.md`, kbMarkdown('user'), 'utf8');
writeFileSync(`${out}/kb-admin.md`, kbMarkdown('admin'), 'utf8');
writeFileSync(
  `${out}/llms.txt`,
  [
    '# Kinto',
    '',
    'Kinto is a messenger that works over the internet (Hub) and over its own mesh network (kMesh).',
    'Clients: iOS, Android, web, Windows (Electron), mini apps, and wearable modules.',
    '',
    'Documentation for agents:',
    '- /kb.md - user and developer knowledge base (kMesh user API, Mini Apps API, Bots API, Client API, how it all works)',
    '- /kb-admin.md - admin and operator knowledge base (Hub, cluster, database, deploy, releases, moderation)',
    '- /kb - human-readable knowledge base (public, no login required)',
    '- /kb/admin - admin knowledge base (requires an administrator account)',
    '',
    'All Markdown files are generated from the same source as the in-app knowledge base.',
    '',
  ].join('\n'),
  'utf8',
);
console.log(`knowledge base exported to ${out}`);
