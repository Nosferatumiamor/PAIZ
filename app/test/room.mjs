// Salon à plusieurs bots : journal (vraie vie de bot) qui respecte la confidentialité des projets, note cachée
// (consigne de rôle = pas de souvenirs, sujets à éviter), meneur dont les choix sont filtrés (jamais celui qui vient de parler).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'paiz-room-'));
process.env.PAIZ_HOME = path.join(TMP, 'home');
const { openDb } = await import('../src/db.js');
const P = await import('../src/projects.js');
const R = await import('../src/room.js');
const db = openDb();

P.patchProject(db, 'D:\\jeu', { name: 'Jeu Pacman' });
P.patchProject(db, 'D:\\perso', { privacy: 'prive' });
P.patchProject(db, 'D:\\taf', { privacy: 'discret' });
R.logTurn(db, { bot: 'hal', dir: 'D:\\jeu', sid: 's1', title: 'Les fantômes' });
R.logTurn(db, { bot: 'hal', dir: 'D:\\perso', sid: 's2', title: 'Lettre à ma sœur' });
R.logTurn(db, { bot: 'hal', dir: 'D:\\taf', sid: 's3', title: 'Contrat client X' });
const seen = R.journalOf(db, 'hal', { fromDir: 'D:\\jdr' });
assert.equal(seen.length, 2, 'le projet privé ne sort pas'); assert.ok(seen.some((e) => e.project === 'Jeu Pacman' && e.title === 'Les fantômes'));
assert.ok(seen.some((e) => e.project === 'un autre projet' && !e.title), 'le projet discret reste vague');
assert.equal(R.journalOf(db, 'hal', { all: true }).length, 3, 'sa fiche montre tout (c’est toi qui regardes)');

let n = R.prepTurn(db, { bot: 'hal', dir: 'D:\\jdr', sid: 'j1', others: ['lea'] }).note;
assert.match(n, /Tu es HAL/); assert.match(n, /Jeu Pacman/); assert.doesNotMatch(n, /sœur|Contrat/);
n = R.prepTurn(db, { bot: 'hal', dir: 'D:\\jdr', sid: 'j1', others: ['lea'], room: { brief: 'Partie de JDR médiéval', avoid: { hal: 'la physique' } } }).note;
assert.match(n, /JDR médiéval/); assert.match(n, /\(HRP\)/); assert.match(n, /la physique/); assert.doesNotMatch(n, /Pacman/, 'en jeu de rôle, pas de souvenirs hors sujet');
assert.ok(R.journalOf(db, 'hal', { all: true }).some((e) => e.sid === 'j1'), 'chaque tour s’inscrit au journal');

const fake = (txt) => async () => ({ text: txt, ms: 1 });
const msgs = [{ who: 'user', text: 'Salut' }, { who: 'lea', text: 'Coucou !' }];
let r = await R.nextSpeaker(db, { msgs, present: ['lea', 'hal'] }, fake('{"next":"lea","why":"x","reactions":[{"bot":"lea","emoji":"👍"},{"bot":"hal","emoji":"🤖"}]}'));
assert.equal(r.next, '', 'jamais celui qui vient de parler'); assert.deepEqual(r.reactions, [{ bot: 'hal', emoji: '🤖' }]);
r = await R.nextSpeaker(db, { msgs, present: ['lea', 'hal'] }, fake('bla {"next":"hal","why":"désaccord"} bla'));
assert.equal(r.next, 'hal'); assert.equal(r.why, 'désaccord');
r = await R.nextSpeaker(db, { msgs, present: ['lea', 'hal'] }, fake('pas du json')); assert.equal(r.next, '');
r = await R.nextSpeaker(db, { msgs, present: ['lea'] }, fake('{"next":"hal"}')); assert.equal(r.next, '', 'seul bot : pas de meneur');
console.log('  ✔ salon : journal et confidentialité, note de rôle, meneur filtré');
