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
let w = await W.writeWarnings(db, { assetIds: [42], destPath: TMP, bytes: 85 * 1024 ** 3, sizeOf: () => 20 * 1024 ** 3 }); // 100 Go - 85 = 15 Go restants < 20 Go
assert.deepEqual(w.map((x) => x.kind).sort(), ['full', 'trips']);
w = await W.writeWarnings(db, { assetIds: [7], destPath: TMP, bytes: 10 * 1024 ** 3 });
assert.equal(w.length, 0, 'petit transfert, modèle sans trajets : aucun avertissement');
assert.equal((await W.writeWarnings(db, { assetIds: [42], destPath: TMP, bytes: 0 })).length, 0, 'renommage : rien à écrire, rien à signaler');
// seuil en Go, pas en % : disque de 2 To rempli à 90 % (200 Go libres) = rien à signaler ; 300 Go : 20 Go ; 4 To : 50 Go
assert.equal(W.minFree(2000 * 1024 ** 3), 50 * 1024 ** 3); assert.equal(W.minFree(300 * 1024 ** 3), 20 * 1024 ** 3); assert.equal(W.minFree(800 * 1024 ** 3), 40 * 1024 ** 3);
process.env.PAIZ_TEST_FREE = String(200 * 1024 ** 3);
assert.equal((await W.writeWarnings(db, { assetIds: [7], destPath: TMP, bytes: 120 * 1024 ** 3 })).length, 0, '80 Go restants : pas d\'alerte');
console.log('  ✔ usure : compteur d\'écritures, allers-retours, disque presque plein');
