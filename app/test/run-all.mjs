// Lance toute la suite, un test après l'autre, et efface après chacun les dossiers temporaires qu'il a laissés
// (la plupart des tests créent un dossier temporaire sans le nettoyer ; certains pèsent plusieurs Go).
// On ne touche qu'aux dossiers NOUVEAUX apparus pendant le test et portant un nom de test (paiz-*, mdisp-test-*, .paiz-*, .xfer-*).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8').replace(/^﻿/, ''));
const tests = [...String(pkg.scripts['test:chain']).matchAll(/node (test\/\S+\.mjs)/g)].map((m) => m[1]);
const only = process.argv[2]; // npm test -- groups : un seul test
const SPOTS = [...new Set([os.tmpdir(), os.homedir(), here])];
const MINE = /^(\.?paiz|mdisp-test|\.xfer)/;
const list = (d) => { try { return new Set(fs.readdirSync(d)); } catch { return new Set(); } };

let failed = 0; let freed = 0;
for (const t of tests) {
  if (only && !t.includes(only)) continue;
  const before = SPOTS.map(list);
  const r = spawnSync(process.execPath, [t], { cwd: root, stdio: 'inherit' });
  SPOTS.forEach((d, i) => {
    for (const n of list(d)) {
      if (before[i].has(n) || !MINE.test(n)) continue;
      try { fs.rmSync(path.join(d, n), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); freed++; } catch { /* verrouillé : restera */ }
    }
  });
  if (r.status !== 0) { failed++; console.error(`✘ ${t} (code ${r.status})`); break; }
}
console.log(failed ? '\nÉCHEC' : `\nTous les tests passent (${freed} dossier(s) temporaire(s) nettoyé(s)).`);
process.exit(failed ? 1 : 0);
