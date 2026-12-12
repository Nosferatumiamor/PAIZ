// SALT (Salticid Agent for Local Tasks) : petits bots mono-tâche réunis dans le NEST de l'écran d'accueil.
// Un SALT part d'un caractère existant (persona.js : Léa, Léo, HAL… et les profils perso) ; ce module ne garde que ce qui s'y ajoute
// (mission, cerveau, mode, outils, raccourci, destination, éveil), dans la clé `salt.bots` des réglages : { [idDuCaractère]: {...} }.
// Un caractère supprimé fait disparaître son SALT ; ses réglages restent en base (inoffensifs) au cas où il reviendrait.
import { getSetting, setSetting } from './db.js';
import { listPersonas } from './persona.js';

const KEY = 'salt.bots';
// rôle par défaut des caractères fournis (une ligne, affichée sous le nom)
const ROLE = {
  assistant: 'Aide au code et aux questions',
  concis: 'Réponses courtes, sans détour',
  leo: 'Ami pour discuter',
  lea: 'Amie pour discuter',
  hal: 'Constats froids et exacts',
};
const FACE = { assistant: 'assistant', concis: 'assistant', leo: 'leo', lea: 'lea', hal: 'hal' };
export const BRAINS = ['dialogue', 'mule']; // dialogue = Gemma (modèle de discussion), mule = Qwen coder (gros travaux)
export const OUTPUTS = ['chat', 'notify', 'clipboard', 'file'];

function readAll(db) { try { const o = JSON.parse(getSetting(db, KEY, '{}')); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch { return {}; } }

export function listSalts(db) {
  const { profiles, active } = listPersonas(db); const meta = readAll(db);
  const bots = profiles.filter((p) => p.id !== 'aucun').map((p) => {
    const m = meta[p.id] || {};
    return {
      id: p.id, name: p.name.replace(/\s*\(.*\)\s*$/, ''), persona: p.id, builtin: !!p.builtin,
      role: m.mission || ROLE[p.id] || (String(p.text || '').split(/[.!?\n]/)[0].slice(0, 70) || 'Caractère perso'),
      mission: m.mission || '', face: m.face || FACE[p.id] || 'assistant',
      brain: BRAINS.includes(m.brain) ? m.brain : 'dialogue', mode: m.mode || 'auto', tools: m.tools || 'auto',
      hotkey: m.hotkey || '', output: OUTPUTS.includes(m.output) ? m.output : 'chat',
      awake: m.awake !== undefined ? !!m.awake : p.id === active, speaking: p.id === active,
    };
  });
  return { bots, active };
}

const STR = { mission: 300, face: 40, mode: 40, tools: 40, hotkey: 40 };
export function patchSalt(db, id, patch = {}) {
  if (!listSalts(db).bots.some((b) => b.id === id)) throw new Error('SALT inconnu.');
  const all = readAll(db); const m = { ...(all[id] || {}) };
  for (const [k, n] of Object.entries(STR)) if (typeof patch[k] === 'string') m[k] = patch[k].trim().slice(0, n);
  if (BRAINS.includes(patch.brain)) m.brain = patch.brain;
  if (OUTPUTS.includes(patch.output)) m.output = patch.output;
  if (typeof patch.awake === 'boolean') m.awake = patch.awake;
  all[id] = m; setSetting(db, KEY, JSON.stringify(all));
  return listSalts(db);
}
