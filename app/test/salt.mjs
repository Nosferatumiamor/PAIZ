// SALT et métadonnées de projet : les bots partent des caractères, le rangement des fils survit à la sauvegarde de la liste.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'paiz-salt-'));
process.env.PAIZ_HOME = path.join(TMP, 'home');
const { openDb } = await import('../src/db.js');
const P = await import('../src/projects.js');
const SALT = await import('../src/salt.js');
const { savePersona } = await import('../src/persona.js');
const db = openDb();

let s = SALT.listSalts(db);
assert.ok(s.bots.some((b) => b.id === 'lea' && b.face === 'lea' && b.name === 'Léa'), 'Léa devient un SALT avec son visage');
assert.ok(!s.bots.some((b) => b.id === 'aucun'), 'le caractère vide n’est pas un bot');
assert.equal(s.bots.find((b) => b.id === 'assistant').awake, true, 'le caractère actif est éveillé');
s = SALT.patchSalt(db, 'hal', { awake: true, brain: 'mule', output: 'clipboard', hotkey: 'Ctrl+Alt+H', bogus: 1, mission: 'x'.repeat(999) });
const hal = s.bots.find((b) => b.id === 'hal');
assert.equal(hal.awake, true); assert.equal(hal.brain, 'mule'); assert.equal(hal.output, 'clipboard'); assert.equal(hal.mission.length, 300);
assert.throws(() => SALT.patchSalt(db, 'personne', { awake: true }));
const id = savePersona(db, { name: 'Traducteur', text: 'Tu traduis.' });
assert.ok(SALT.listSalts(db).bots.some((b) => b.id === id && b.role === 'Tu traduis'), 'un profil perso devient un SALT');
console.log('  ✔ SALT : bots tirés des caractères, réglages bornés');

const D = 'D:\\proj\\pong';
P.saveProjects(db, { projects: [D] });
P.patchProject(db, D, { name: 'Pong', touch: true, groups: [{ id: 'g1', name: 'Graphismes' }], thread: { sid: 'ses_1', group: 'g1', addBot: 'lea' } });
P.patchProject(db, D, { thread: { sid: 'ses_1', addBot: 'lea' } });
P.patchProject(db, D, { thread: { sid: 'ses_2', archived: true } });
P.saveProjects(db, { projects: [D, 'D:\\autre'] }); // l'interface renvoie la liste des dossiers : les métadonnées doivent rester
const p = P.listProjects(db).projects.find((x) => x.dir === D);
assert.equal(p.name, 'Pong'); assert.ok(p.lastAt); assert.equal(p.groups[0].name, 'Graphismes');
assert.deepEqual(p.threads.ses_1, { group: 'g1', bots: ['lea'] }); assert.equal(p.threads.ses_2.archived, true);
P.patchProject(db, 'D:\\neuf', { touch: true });
assert.ok(P.listProjects(db).projects.some((x) => x.dir === 'D:\\neuf'), 'un projet inconnu est ajouté');
console.log('  ✔ projets : nom, groupes, fils rangés et bots gardés à la sauvegarde de la liste');

const PH = await import('../src/preheat.js');
const { getSetting } = await import('../src/db.js');
assert.equal(PH.getPreheat(db), null);
PH.setPreheat(db, D);
let r = PH.setPreheat(db, 'D:\\autre');
assert.equal(r.preheat.dir, 'D:\\autre'); assert.equal(r.previous.dir, D, 'un seul projet : activer ailleurs retire l’ancien');
assert.equal(String(getSetting(db, 'engine.autoload', 0)), '1');
r = PH.setPreheat(db, '');
assert.equal(r.preheat, null); assert.equal(String(getSetting(db, 'engine.autoload', 1)), '0');
console.log('  ✔ pré-chauffe : un seul projet, coupée partout d’un coup');
P.patchProject(db, D, { addBot: 'lea' }); P.patchProject(db, D, { addBot: 'hal' }); P.patchProject(db, D, { addBot: 'lea' });
assert.deepEqual(P.listProjects(db).projects.find((x) => x.dir === D).bots, ['lea', 'hal'], 'bots posés sans doublon');
P.patchProject(db, D, { removeBot: 'lea' }); P.saveProjects(db, { projects: [D] });
assert.deepEqual(P.listProjects(db).projects.find((x) => x.dir === D).bots, ['hal'], 'retrait, gardé à la sauvegarde');
console.log('  ✔ projets : bots posés et retirés');
const cid = SALT.createSalt(db, { template: 'c4p1' });
let c = SALT.listSalts(db).bots.find((b) => b.id === cid);
assert.equal(c.name, 'C4P1'); assert.equal(c.slot, '1', 'C4P1 prend la place 1'); assert.equal(c.awake, false, 'né endormi : on le réveille, le démon suit'); assert.deepEqual(c.needs, { daemon: true, online: false }); assert.equal(c.uses.daemon, false);
c = SALT.patchSalt(db, cid, { awake: true }).bots.find((b) => b.id === cid); assert.equal(c.uses.daemon, true);
c = SALT.patchSalt(db, cid, { links: { daemon: false } }).bots.find((b) => b.id === cid); assert.equal(c.uses.daemon, false, 'débranché du démon à la carte'); SALT.patchSalt(db, cid, { links: { daemon: true } });
c = SALT.patchSalt(db, cid, { blocks: [...c.blocks, { type: 'hotkey', p: { keys: 'Ctrl+Maj+T' } }] }).bots.find((b) => b.id === cid); assert.equal(c.hotkey, 'Ctrl+Maj+T', 'le raccourci vient du bloc');
SALT.patchSalt(db, 'hal', { slot: '1' }); assert.equal(SALT.listSalts(db).bots.find((b) => b.id === cid).slot, '', 'une place n’a qu’un SALT'); assert.ok(c.blocks.some((x) => x.type === 'translate' && x.p.to === 'swap'));
c = SALT.patchSalt(db, cid, { blocks: [{ type: 'translate', p: { to: 'klingon' } }, { type: 'nope' }, { type: 'brain', p: { model: 'mule' } }] }).bots.find((b) => b.id === cid);
assert.deepEqual(c.blocks.map((x) => x.type), ['translate', 'brain'], 'bloc inconnu ignoré'); assert.equal(c.blocks[0].p.to, 'swap', 'option inconnue -> défaut'); assert.equal(c.brain, 'mule');
assert.throws(() => SALT.deleteSalt(db, 'lea'), /fourni/); SALT.deleteSalt(db, cid);
assert.ok(!SALT.listSalts(db).bots.some((b) => b.id === cid));
console.log('  ✔ SALT : blocs (matérias) validés, modèle C4P1, suppression');
