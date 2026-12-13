// Salons : création depuis un bot (dossier dans les données de PAIZ), jamais vide, salon Test avec l'assistant.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import assert from 'node:assert/strict';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'paiz-salons-')); process.env.PAIZ_HOME = tmp; process.env.PAIZ_SALONS = path.join(tmp, 'Documents', 'Salons');
const { openDb } = await import('../src/db.js');
const { newSalon, testSalon } = await import('../src/salons.js');
const { listProjects } = await import('../src/projects.js');
const db = openDb();
assert.throws(() => newSalon(db, { name: 'Vide', bots: [] }), /au moins un bot/);
const a = newSalon(db, { name: 'Soirée JDR', bots: ['hal', 'lea'] });
assert.ok(fs.existsSync(a.dir) && a.dir.startsWith(process.env.PAIZ_SALONS));
const b = newSalon(db, { name: 'Soirée JDR', bots: ['leo'] });
assert.notEqual(a.dir, b.dir); assert.equal(b.name, 'Soirée JDR 2');
const pa = listProjects(db).projects.find((p) => p.dir === a.dir);
assert.deepEqual(pa.bots, ['hal', 'lea']); assert.equal(pa.name, 'Soirée JDR');
assert.equal(newSalon(db, { name: 'a/b:c*?', bots: ['x'] }).name, 'a b c');
const t = testSalon(db); const t2 = testSalon(db);
assert.equal(t.dir, t2.dir);
assert.deepEqual(listProjects(db).projects.find((p) => p.dir === t.dir).bots, ['assistant']);
// salon né dans l'ancien emplacement (données de PAIZ, protégé) : déplacé avec ses fichiers, base sauvegardée
const { patchProject } = await import('../src/projects.js');
const { migrateSalons } = await import('../src/salons.js');
const oldDir = path.join(tmp, 'salons', 'Vieux'); fs.mkdirSync(oldDir, { recursive: true }); fs.writeFileSync(path.join(oldDir, 'note.txt'), 'x');
patchProject(db, oldDir, { name: 'Vieux', addBot: 'hal' });
const mv = migrateSalons(db);
assert.equal(mv.length, 1); assert.ok(mv[0].to.startsWith(process.env.PAIZ_SALONS));
assert.equal(fs.readFileSync(path.join(mv[0].to, 'note.txt'), 'utf8'), 'x');
const pv = listProjects(db).projects.find((p) => p.dir === mv[0].to); assert.deepEqual(pv.bots, ['hal']); assert.equal(pv.name, 'Vieux');
assert.ok(fs.readdirSync(tmp).some((f) => /^dispenser\.avant-salons-/.test(f)), 'sauvegarde de la base avant le déplacement');
assert.equal(migrateSalons(db).length, 0);
// un salon est un dépôt git (sans commit) : c'est ce qui rend « Revenir ici » possible
{ const { spawnSync } = await import('node:child_process'); if (spawnSync('git', ['--version']).status === 0) { const { newSalon } = await import('../src/salons.js'); const g = newSalon(db, { name: 'Git', bots: ['hal'] }); assert.ok(fs.existsSync(path.join(g.dir, '.git')), 'salon = dépôt git'); } }
console.log('salons : ok');
