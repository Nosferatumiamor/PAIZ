// Second moteur (llama.cpp récent) : choix selon l'architecture, traduction des modes en plafond de RAM, arguments, message clair si absent.
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'paiz-stock-'));
process.env.PAIZ_HOME = path.join(tmp, 'home');
process.env.WS_STOCK_HOME = path.join(tmp, 'no-stock'); process.env.WS_OFFICIAL_HOME = path.join(tmp, 'no-official'); // dossier vide : le moteur secondaire est « absent »
const { openDb, setSetting } = await import('../src/db.js');
const S = await import('../src/stockengine.js');
const E = await import('../src/engine.js');
const db = openDb();

// faux GGUF : en-tête minimal avec general.architecture
function fakeGguf(file, arch) {
  const str = (s) => { const b = Buffer.from(s, 'utf8'); const l = Buffer.alloc(8); l.writeBigUInt64LE(BigInt(b.length)); return Buffer.concat([l, b]); };
  const head = Buffer.alloc(24); head.write('GGUF', 0, 'latin1'); head.writeUInt32LE(3, 4); head.writeBigUInt64LE(0n, 8); head.writeBigUInt64LE(1n, 16);
  const t = Buffer.alloc(4); t.writeUInt32LE(8);
  fs.writeFileSync(file, Buffer.concat([head, str('general.architecture'), t, str(arch), Buffer.alloc(64)]));
}
const ink = path.join(tmp, 'ink.gguf'); fakeGguf(ink, 'inkling2_loop');
const gem = path.join(tmp, 'gem.gguf'); fakeGguf(gem, 'gemma4');
assert.equal(await S.isStockModel(db, ink), true, 'Inkling va sur le second moteur');
assert.equal(await S.isStockModel(db, gem), false, 'Gemma reste sur notre moteur');
assert.equal(await S.isStockModel(db, path.join(tmp, 'absent.gguf')), false);
setSetting(db, 'engine.stockArchs', 'gemma4, autre'); // architectures ajoutées par réglage
assert.equal(await S.isStockModel(db, gem), true);
setSetting(db, 'engine.stockArchs', '');

// chaque mode de PAIZ se traduit en palier ; les sobres plafonnent la RAM, aucun ne remplit la VRAM (pas d'offload des opérations)
for (const name of Object.keys(E.PROFILES)) {
  const p = S.stockPlan(name);
  assert.ok(['sobre', 'equilibre', 'libre'].includes(p.tier), name);
}
assert.equal(S.stockPlan('eco').capMib, 4096);
assert.equal(S.stockPlan('normal').capMib, 8192);
assert.equal(S.stockPlan('confort').capMib, 0);
const args = S.stockArgs(db, { model: 'C:/m/ink.gguf', port: 8770, ctx: 16384, slots: 1 });
assert.ok(args.includes('--cpu-moe') && args.includes('--no-op-offload'));
assert.equal(args[args.indexOf('-np') + 1], '1');
assert.ok(args.includes('--reasoning-budget'), 'réflexion coupée par défaut');
setSetting(db, 'engine.stockReasoning', 'on');
assert.ok(!S.stockArgs(db, { model: 'm', port: 1, ctx: 1, slots: 1 }).includes('--reasoning-budget'));

// moteur secondaire absent : message clair, et le moteur habituel n'est pas touché
await assert.rejects(() => E.startEngine(db, { asset: { id: 1, abs_path: ink, file_name: 'ink.gguf' }, profile: 'normal' }), /moteur secondaire/);
assert.equal((await E.engineStatus(db)).current, null);
// un modèle ordinaire garde le message de notre moteur
setSetting(db, 'engine.exe', path.join(tmp, 'ws_npc_server.exe'));
await assert.rejects(() => E.startEngine(db, { asset: { id: 2, abs_path: gem, file_name: 'gem.gguf' }, profile: 'normal' }), /ws_npc_server introuvable/);
console.log('stock-engine : OK');

// moteur officiel par défaut (11/12/2026) : lecture directe, cache d'experts par mode, garde-fou de RAM
assert.equal(S.backendChoice(db), 'officiel');
setSetting(db, 'engine.backend', 'weightstream'); assert.equal(S.backendChoice(db), 'weightstream'); setSetting(db, 'engine.backend', 'officiel');
const oa = S.officialArgs(db, { model: 'C:/m/gem.gguf', port: 8770, ctx: 16384, slots: 1, profile: 'dialogue' });
for (const x of ['-cmoe', '--no-webui']) assert.ok(oa.includes(x), x);
assert.equal(oa[oa.indexOf('-lm') + 1], 'mmap', 'jamais le mode par défaut (épinglage en RAM)');
assert.equal(oa[oa.indexOf('--moe-cache-mib') + 1], '4000');
assert.equal(S.officialPlan('eco').cacheMib, 512);
assert.ok(S.officialPlan('rapide').cacheMib > S.officialPlan('leger').cacheMib);
assert.equal(S.officialPlan('inconnu').cacheMib, S.officialPlan('normal').cacheMib);
assert.equal(S.OFFICIAL_ENV.LLAMA_MOE_CACHE_DIRECT_IO, '1');
for (const name of Object.keys(E.PROFILES)) assert.ok(S.officialPlan(name).cacheMib > 0, name);
assert.equal(S.ramGuardMib(db), 2048);
// cache de conversations en RAM plafonné, sauvegarde des conversations, vitesse = taille du cache (redémarrage éclair)
assert.equal(oa[oa.indexOf('--cache-ram') + 1], '1024', 'jamais les 8 Go par défaut de llama.cpp');
assert.ok(!oa.includes('--slot-save-path'));
const og = S.officialArgs(db, { model: 'C:/m/gem.gguf', port: 8770, ctx: 16384, slots: 2, profile: 'partage', gear: 6, slotDir: 'C:/d/slots', cacheRam: 512 });
assert.equal(og[og.indexOf('--moe-cache-mib') + 1], String(S.OFFICIAL_GEARS[6]));
assert.equal(og[og.indexOf('--slot-save-path') + 1], 'C:/d/slots');
assert.equal(og[og.indexOf('--cache-ram') + 1], '512');
assert.equal(S.officialArgs(db, { model: 'm', port: 1, ctx: 1, profile: 'partage', gear: 0 })[S.officialArgs(db, { model: 'm', port: 1, ctx: 1, profile: 'partage', gear: 0 }).indexOf('--moe-cache-mib') + 1], String(S.officialPlan('partage').cacheMib));
assert.equal((await E.engineStatus(db)).backend, 'officiel');
console.log('stock-engine (officiel par défaut) : OK');
const es = E.setEngineSettings(db, { backend: 'weightstream', ramGuardMib: 4096 });
assert.equal(es.backend, 'weightstream'); assert.equal(es.ramGuardMib, 4096);
assert.throws(() => E.setEngineSettings(db, { backend: 'autre' }), /inconnu/);
E.setEngineSettings(db, { backend: 'officiel', ramGuardMib: 2048 });
console.log('stock-engine (réglages moteur) : OK');
