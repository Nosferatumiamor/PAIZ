// Salons : création depuis un bot (dossier dans les données de PAIZ), jamais vide, salon Test avec l'assistant.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import assert from 'node:assert/strict';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'paiz-salons-')); process.env.PAIZ_HOME = tmp;
const { openDb } = await import('../src/db.js');
const { newSalon, testSalon } = await import('../src/salons.js');
const { listProjects } = await import('../src/projects.js');
const db = openDb();
assert.throws(() => newSalon(db, { name: 'Vide', bots: [] }), /au moins un bot/);
const a = newSalon(db, { name: 'Soirée JDR', bots: ['hal', 'lea'] });
assert.ok(fs.existsSync(a.dir) && a.dir.startsWith(path.join(tmp, 'salons')));
const b = newSalon(db, { name: 'Soirée JDR', bots: ['leo'] });
assert.notEqual(a.dir, b.dir); assert.equal(b.name, 'Soirée JDR 2');
const pa = listProjects(db).projects.find((p) => p.dir === a.dir);
assert.deepEqual(pa.bots, ['hal', 'lea']); assert.equal(pa.name, 'Soirée JDR');
assert.equal(newSalon(db, { name: 'a/b:c*?', bots: ['x'] }).name, 'a b c');
const t = testSalon(db); const t2 = testSalon(db);
assert.equal(t.dir, t2.dir);
assert.deepEqual(listProjects(db).projects.find((p) => p.dir === t.dir).bots, ['assistant']);
console.log('salons : ok');
