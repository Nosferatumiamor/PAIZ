// Répondre à un message et @bots : citation en tête (aller-retour), note jamais affichée, mentions sans accents ni casse.
import assert from 'node:assert/strict';
globalThis.localStorage = { m: {}, getItem(k) { return this.m[k] ?? null; }, setItem(k, v) { this.m[k] = String(v); } };
const R = await import('../public/reply.js');
const q = R.quoteBlock('Léa', 'Ligne un\nligne deux');
const p = R.parseQuote(R.stripNote(q + 'Ma réponse' + R.multiNote('HAL', ['Léa'])));
assert.deepEqual(p, { who: 'Léa', snippet: 'Ligne un\nligne deux', rest: 'Ma réponse' });
assert.equal(R.parseQuote('Bonjour'), null);
const bots = [{ id: 'lea', name: 'Léa' }, { id: 'hal', name: 'HAL' }];
const m = R.parseMentions('@lea @HAL: on en pense quoi ?', bots);
assert.deepEqual(m.bots.map((b) => b.id), ['lea', 'hal']); assert.equal(m.text, 'on en pense quoi ?');
assert.equal(R.parseMentions('@personne salut', bots).bots.length, 0, 'nom inconnu : rien');
assert.equal(R.multiNote('HAL', []), '', 'seul dans le fil : pas de note');
const msgs = [{ id: 'a1', role: 'assistant', t0: 1000 }, { id: 'a2', role: 'assistant', t0: 5000 }];
R.tagMsgs(msgs, 4000, 'hal'); assert.equal(R.botOfMsg('a2'), 'hal'); assert.equal(R.botOfMsg('a1'), '', 'les réponses d’avant ne changent pas de bot');
R.tagMsgs([{ id: 'a3', role: 'assistant', t0: 9000 }], 8000, 'lea'); assert.deepEqual(R.botsInThread([...msgs, { id: 'a3' }]).sort(), ['hal', 'lea']);
console.log('  ✔ réponses : citation aller-retour, note cachée, @bots, bot de chaque réponse');
