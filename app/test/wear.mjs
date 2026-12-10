// Usure SSD : compteur des écritures de PAIZ, allers-retours entre disques, disque presque plein.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'paiz-wear-'));
process.env.PAIZ_HOME = path.join(TMP, 'home');
const { openDb, logEvent } = await import('../src/db.js');
const W = await import('../src/wear.js');
const db = openDb();

W.recordWrite(db, 'C:\\m\\a.gguf', 10 * 1024 ** 3, 'download');
W.recordWrite(db, 'C:\\m\\b.gguf', 5 * 1024 ** 3, 'move');
W.recordWrite(db, 'F:\\r\\a.gguf', 7, 'move');
W.recordWrite(db, 'C:\\m\\c.gguf', 0, 'move'); // rien écrit (renommage) : ignoré
const s = W.writeSummary(db);
const c = s.find((x) => x.volume === 'C:');
assert.equal(c.total, 15 * 1024 ** 3); assert.equal(c.last30, c.total); assert.equal(c.byKind.download, 10 * 1024 ** 3);
assert.equal(s.find((x) => x.volume === 'F:').total, 7);

// allers-retours : seuls les trajets entre deux disques comptent
logEvent(db, 'move', 42, { mode: 'copy+delete' }); logEvent(db, 'move', 42, { mode: 'rename' }); logEvent(db, 'move', 42, { mode: 'copy+delete' });
assert.equal(W.crossTrips(db, 42), 2);
process.env.PAIZ_TEST_FREE = String(100 * 1024 ** 3);
let w = await W.writeWarnings(db, { assetIds: [42], destPath: TMP, bytes: 95 * 1024 ** 3, sizeOf: () => 20 * 1024 ** 3 });
assert.deepEqual(w.map((x) => x.kind).sort(), ['full', 'trips']);
w = await W.writeWarnings(db, { assetIds: [7], destPath: TMP, bytes: 10 * 1024 ** 3 });
assert.equal(w.length, 0, 'petit transfert, modèle sans trajets : aucun avertissement');
assert.equal((await W.writeWarnings(db, { assetIds: [42], destPath: TMP, bytes: 0 })).length, 0, 'renommage : rien à écrire, rien à signaler');
console.log('  ✔ usure : compteur d\'écritures, allers-retours, disque presque plein');
