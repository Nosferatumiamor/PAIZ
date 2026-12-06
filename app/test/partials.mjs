// Ménage automatique des téléchargements abandonnés : un .part trop vieux est effacé tout seul, jamais un récent ni un en cours.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'paiz-partials-'));
process.env.PAIZ_HOME = path.join(TMP, 'home');
process.env.PAIZ_FAKE_HOME = path.join(TMP, 'user');
const put = (p, mb, ageDays) => {
  fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, Buffer.alloc(mb * 1024 * 1024, 1));
  const t = new Date(Date.now() - ageDays * 86400_000); fs.utimesSync(p, t, t);
};
const act = path.join(TMP, 'llm'); const ready = path.join(TMP, 'Ready'); const busy = path.join(TMP, 'busy'); const cache = path.join(process.env.PAIZ_FAKE_HOME, '.cache');
put(path.join(act, 'gemma', 'gemma.gguf.part'), 3, 10);       // abandonné dans un dossier suivi
put(path.join(act, 'qwen.gguf.part'), 3, 1);                  // récent : gardé pour reprise
put(path.join(act, 'vrai.gguf'), 3, 30);                      // un vrai modèle, jamais touché
put(path.join(act, 'petit.tmp'), 0, 30);                      // trop petit : fichier d'appli, ignoré
put(path.join(ready, 'gemma-4.gguf.part'), 3, 10);            // dossier de téléchargement hors écurie
put(path.join(busy, 'en-cours.gguf.part'), 3, 10);            // un téléchargement en cours l'utilise
put(path.join(cache, 'hf', 'x.safetensors.incomplete'), 2, 9); // cache Hugging Face

const { openDb, addRoot } = await import('../src/db.js');
const { startJob } = await import('../src/jobs.js');
const P = await import('../src/partials.js');
const db = openDb();
addRoot(db, { name: 'llm', path: act, role: 'active' });
P.rememberDownloadDir(db, ready);
P.rememberDownloadDir(db, busy);
let release; const hold = new Promise((r) => { release = r; });
startJob('download', 'test', { dir: busy }, () => hold);

assert.deepEqual(P.partialsConfig(db), { on: true, days: 3 }, 'actif par défaut, 3 jours');
const stale = (await P.findStalePartials(db)).map((x) => path.basename(x.path)).sort();
assert.deepEqual(stale, ['gemma-4.gguf.part', 'gemma.gguf.part', 'x.safetensors.incomplete']);
console.log('  ✔ partiels abandonnés trouvés (dossier suivi, dossier de téléchargement, cache), récents et en cours exclus');

P.setPartialsConfig(db, { on: false });
assert.equal((await P.sweepPartials(db)).skipped, true, 'coupé : rien ne part');
assert.ok(fs.existsSync(path.join(act, 'gemma', 'gemma.gguf.part')));
P.setPartialsConfig(db, { on: true });

const r = await P.sweepPartials(db);
assert.equal(r.removed.length, 3); assert.equal(r.failed.length, 0);
assert.ok(!fs.existsSync(path.join(act, 'gemma', 'gemma.gguf.part')) && !fs.existsSync(path.join(ready, 'gemma-4.gguf.part')));
for (const keep of [path.join(act, 'qwen.gguf.part'), path.join(act, 'vrai.gguf'), path.join(busy, 'en-cours.gguf.part')]) assert.ok(fs.existsSync(keep), `gardé : ${keep}`);
const journal = fs.readFileSync(path.join(process.env.PAIZ_HOME, 'menage-journal.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
assert.equal(journal.filter((j) => j.kind === 'partial-auto').length, 3);
console.log('  ✔ effacés tout seuls et notés au journal ; modèle, partiel récent et téléchargement en cours intacts');

release();
assert.equal(P.setPartialsConfig(db, { days: 500 }).days, 60, 'délai borné');
db.close?.();
