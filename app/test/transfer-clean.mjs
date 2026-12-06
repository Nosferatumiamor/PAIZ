// Un déplacement doit être RÉEL : la copie s'écrit sous un nom provisoire, la source disparaît vraiment, rien ne reste derrière.
//  - entre deux disques : aucun « .paiz.part » ni ancienne adresse après coup ;
//  - source verrouillée par un programme : la copie est retirée, le modèle reste à sa place (jamais deux exemplaires) ;
//  - exemplaire identique déjà rangé : pas de « nom (2) », la source est simplement retirée ;
//  - contrôle des anciens déplacements : un ancien emplacement resté identique est effacé, un différent est gardé.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'paiz-xclean-'));
const here = path.dirname(fileURLToPath(import.meta.url));
const OTHER = fs.mkdtempSync(path.join(here, '.xfer-'));
process.env.PAIZ_HOME = path.join(TMP, 'home');
process.env.PAIZ_FAKE_HOME = path.join(TMP, 'user');
const a = path.join(TMP, 'a'); const b = path.join(OTHER, 'b');
const put = (p, mb, seed) => { fs.mkdirSync(path.dirname(p), { recursive: true }); const d = Buffer.alloc(mb * 1024 * 1024); for (let i = 0; i < d.length; i += 4096) d[i] = (i / 4096 + seed) % 251; fs.writeFileSync(p, d); };
put(path.join(a, 'un.gguf'), 4, 1);
put(path.join(a, 'verrou.gguf'), 4, 2);
put(path.join(a, 'deja.gguf'), 4, 3);
fs.mkdirSync(b, { recursive: true });
fs.copyFileSync(path.join(a, 'deja.gguf'), path.join(b, 'deja.gguf')); // même contenu déjà rangé, même adresse relative

const { openDb, addRoot, getAssetByPath, getAsset, logEvent } = await import('../src/db.js');
const { scanPath } = await import('../src/scanner.js');
const { startTransferJob, getJob, TRANSFER_PART } = await import('../src/jobs.js');
const P = await import('../src/partials.js');
const db = openDb();
const ra = addRoot(db, { name: 'a', path: a, role: 'active' });
const rb = addRoot(db, { name: 'b', path: b, role: 'store' });
await scanPath(db, { dir: a, rootId: ra.id });
const wait = async (id) => { for (let i = 0; i < 600; i++) { const j = getJob(id); if (j.status !== 'running') return j; await new Promise((r) => setTimeout(r, 100)); } };
const move = async (name) => wait(startTransferJob(db, { assetId: getAssetByPath(db, path.join(a, name)).id, toRoot: rb.id, mode: 'move' }).id);
const leftovers = (dir) => fs.readdirSync(dir, { recursive: true }).filter((f) => String(f).endsWith(TRANSFER_PART));
const cleanup = () => fs.rmSync(OTHER, { recursive: true, force: true });

if (path.parse(a).root.toLowerCase() === path.parse(b).root.toLowerCase()) { console.log('  (même volume : test inter-disques ignoré)'); cleanup(); process.exit(0); }

// 1. déplacement normal entre deux disques
let j = await move('un.gguf');
assert.equal(j.status, 'done', j.error);
assert.ok(!fs.existsSync(path.join(a, 'un.gguf')) && fs.existsSync(path.join(b, 'un.gguf')));
assert.deepEqual(leftovers(b), [], 'aucun fichier provisoire laissé');
console.log('  ✔ déplacement inter-disques : copie sous nom provisoire, renommée après vérification, source retirée');

// 2. source ouverte en exclusif par un « programme » : échec propre, pas de doublon
if (process.platform === 'win32') {
  const lockPath = path.join(a, 'verrou.gguf');
  const lock = spawn('powershell', ['-NoProfile', '-Command', `$f=[IO.File]::Open('${lockPath.replace(/'/g, "''")}','Open','Read','Read'); 'LOCKED'; Start-Sleep 30; $f.Close()`], { windowsHide: true });
  await new Promise((r) => lock.stdout.on('data', (d) => { if (String(d).includes('LOCKED')) r(); }));
  j = await move('verrou.gguf');
  lock.kill();
  assert.equal(j.status, 'error'); assert.match(j.error, /n'a pas pu être retirée/);
  assert.ok(fs.existsSync(lockPath), 'le modèle est resté à sa place');
  assert.ok(!fs.existsSync(path.join(b, 'verrou.gguf')), 'la copie a été retirée : pas deux exemplaires');
  assert.deepEqual(leftovers(b), []);
  assert.equal(getAsset(db, getAssetByPath(db, lockPath).id).root_id, ra.id, 'la fiche dit la vérité');
  console.log('  ✔ source verrouillée : copie retirée, modèle intact, fiche juste');
}

// 3. exemplaire identique déjà rangé
j = await move('deja.gguf');
assert.equal(j.status, 'done', j.error); assert.equal(j.result.alreadyThere, true);
assert.ok(!fs.existsSync(path.join(a, 'deja.gguf')));
assert.ok(!fs.readdirSync(b).some((f) => /\(\d+\)/.test(f)), 'pas de « nom (2) »');
console.log('  ✔ déjà rangé à l’identique : pas de doublon, source retirée');

// 4. contrôle des anciens déplacements (ex. version précédente de PAIZ qui n'avait pas retiré la source)
const moved = getAssetByPath(db, path.join(b, 'un.gguf'));
fs.copyFileSync(path.join(b, 'un.gguf'), path.join(a, 'un.gguf'));          // ancienne adresse revenue, identique
put(path.join(a, 'autre.gguf'), 4, 9);                                       // ancienne adresse avec un AUTRE contenu
logEvent(db, 'move', moved.id, { from: path.join(a, 'autre.gguf'), to: path.join(b, 'un.gguf'), mode: 'copy+delete' });
const dry = await P.auditTransfers(db, { apply: false });
assert.equal(dry.cleaned.length, 1); assert.ok(fs.existsSync(path.join(a, 'un.gguf')), 'simple contrôle : rien effacé');
const r = await P.auditTransfers(db);
assert.equal(r.cleaned.length, 1); assert.equal(r.kept.length, 1);
assert.ok(!fs.existsSync(path.join(a, 'un.gguf')), 'ancien emplacement identique effacé');
assert.ok(fs.existsSync(path.join(a, 'autre.gguf')), 'contenu différent : gardé');
assert.ok(fs.existsSync(path.join(b, 'un.gguf')), 'l’exemplaire rangé est intact');
console.log('  ✔ contrôle des déplacements : ancien emplacement identique effacé, différent gardé');

// 5. reste de transfert coupé : retrouvé par le ménage sans attendre le délai de reprise
const stub = path.join(b, `coupe.gguf${TRANSFER_PART}`); put(stub, 2, 4); const t = new Date(Date.now() - 3600_000); fs.utimesSync(stub, t, t);
assert.ok((await P.findStalePartials(db)).some((x) => x.path === stub));
assert.equal((await P.sweepPartials(db)).removed.length, 1); assert.ok(!fs.existsSync(stub));
console.log('  ✔ copie provisoire d’un transfert coupé : effacée au ménage suivant');
// 6. fichiers abîmés hérités : GGUF tronqué et copies numérotées identiques
const gguf = (n) => { // GGUF minimal valide : 1 tensor dont les données commencent à l'octet 0 de la zone de données et font n octets
  const name = Buffer.from('t'); const h = Buffer.alloc(4 + 4 + 8 + 8 + 8 + name.length + 4 + 8 + 4 + 8);
  let o = 0; h.write('GGUF', o); o += 4; h.writeUInt32LE(3, o); o += 4; h.writeBigUInt64LE(1n, o); o += 8; h.writeBigUInt64LE(0n, o); o += 8;
  h.writeBigUInt64LE(BigInt(name.length), o); o += 8; name.copy(h, o); o += name.length; h.writeUInt32LE(1, o); o += 4; h.writeBigUInt64LE(BigInt(n), o); o += 8; h.writeUInt32LE(0, o); o += 4; h.writeBigUInt64LE(0n, o);
  const start = Math.ceil(h.length / 32) * 32; return Buffer.concat([h, Buffer.alloc(start - h.length), Buffer.alloc(n, 7)]);
};
const lib = path.join(b, 'LLM'); fs.mkdirSync(lib, { recursive: true });
const full = gguf(1024 * 1024);
// tronqué : l'en-tête annonce le dernier tensor à un offset au-delà de la fin du fichier
const trunc = Buffer.from(full); trunc.writeBigUInt64LE(10_000_000n, trunc.indexOf('t') + 1 + 4 + 8 + 4);
fs.writeFileSync(path.join(lib, 'm.gguf'), trunc);
fs.writeFileSync(path.join(lib, 'm (2).gguf'), full); fs.writeFileSync(path.join(lib, 'm (3).gguf'), full); // deux copies identiques
fs.writeFileSync(path.join(lib, 'm (4).gguf'), Buffer.concat([full, Buffer.from('x')]));                // contenu différent
const { ggufCompleteness } = await import('../src/detect.js');
assert.equal((await ggufCompleteness(path.join(lib, 'm (2).gguf'))).truncated, false);
assert.equal((await ggufCompleteness(path.join(lib, 'm.gguf'))).truncated, true);
const plan = await P.auditDamaged(db, { apply: false });
assert.equal(plan.removed.length, 2); assert.ok(fs.existsSync(path.join(lib, 'm.gguf')), 'simple contrôle : rien effacé');
const done6 = await P.auditDamaged(db);
assert.deepEqual(fs.readdirSync(lib).sort(), ['m (2).gguf', 'm (4).gguf'], 'tronqué et copie en double effacés ; contenu différent gardé');
assert.deepEqual(done6.removed.map((r) => r.why).sort(), ['gguf-truncated', 'numbered-copy']);
console.log('  ✔ fichiers abîmés : GGUF tronqué effacé, copie numérotée identique effacée, contenu différent gardé');
cleanup();
