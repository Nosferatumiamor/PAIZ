// SALT (Salticid Agent for Local Tasks) : petits bots mono-tâche réunis dans le NEST de l'écran d'accueil.
// Un SALT part d'un caractère existant (persona.js : Léa, Léo, HAL… et les profils perso) ; ce module ne garde que ce qui s'y ajoute
// (mission, cerveau, mode, outils, raccourci, destination, éveil), dans la clé `salt.bots` des réglages : { [idDuCaractère]: {...} }.
// Un caractère supprimé fait disparaître son SALT ; ses réglages restent en base (inoffensifs) au cas où il reviendrait.
import { getSetting, setSetting } from './db.js';
import { listPersonas, savePersona, removePersona } from './persona.js';

const KEY = 'salt.bots';
// rôle par défaut des caractères fournis (une ligne, affichée sous le nom)
const ROLE = {
  assistant: 'Aide au code et aux questions',
  concis: 'Réponses courtes, sans détour',
  leo: 'Ami pour discuter',
  lea: 'Amie pour discuter',
  hal: 'Constats froids et exacts',
};
const TALK_DEF = { hal: 0, concis: 1, leo: 3, lea: 2, assistant: 1 }; // bavardage par défaut des caractères fournis
const FACE = { assistant: 'assistant', concis: 'assistant', leo: 'leo', lea: 'lea', hal: 'hal' };
export const BRAINS = ['dialogue', 'mule']; // dialogue = Gemma (modèle de discussion), mule = Qwen coder (gros travaux)
export const OUTPUTS = ['chat', 'notify', 'clipboard', 'file'];

// ---- Blocs de fonction (« matérias ») : ce qu'on enchâsse dans un SALT pour lui donner son métier.
// kind : fonction (vert, ce qu'il fait), declencheur (bleu, quand il se réveille), sortie (jaune, où va le résultat), cerveau (violet, avec quoi il pense).
// Ce module ne fait que décrire et ranger la configuration ; l'exécution (raccourci global, capture de sélection…) viendra avec le démon des SALT.
const LANGS = [['auto', 'Détecter'], ['fr', 'Français'], ['en', 'Anglais'], ['es', 'Espagnol'], ['de', 'Allemand'], ['it', 'Italien'], ['ja', 'Japonais'], ['zh', 'Chinois']];
export const BLOCKS = [
  { type: 'translate', kind: 'fonction', icon: '🌐', label: 'Traduction', desc: 'Traduit le texte reçu.', params: [
    { k: 'from', label: 'De', type: 'select', options: LANGS, def: 'auto' },
    { k: 'to', label: 'Vers', type: 'select', options: LANGS.slice(1).concat([['swap', 'Français ⇄ Anglais']]), def: 'swap' },
    { k: 'style', label: 'Style', type: 'select', options: [['fidele', 'Fidèle'], ['naturel', 'Naturel'], ['formel', 'Formel']], def: 'naturel' }] },
  { type: 'summarize', kind: 'fonction', icon: '📝', label: 'Résumé', desc: 'Résume le texte reçu.', params: [
    { k: 'size', label: 'Longueur', type: 'select', options: [['ligne', 'Une ligne'], ['court', 'Court'], ['points', 'Points clés']], def: 'court' }] },
  { type: 'correct', kind: 'fonction', icon: '✏️', label: 'Correction', desc: "Corrige l'orthographe et la grammaire, sans changer le sens.", params: [] },
  { type: 'websearch', kind: 'fonction', icon: '🔎', label: 'Recherche en ligne', desc: 'Peut chercher sur le web (Exa) avant de répondre. Tes requêtes partent sur Internet.', params: [
    { k: 'max', label: 'Résultats', type: 'select', options: [['3', '3'], ['5', '5'], ['10', '10']], def: '5' }] },
  { type: 'explain', kind: 'fonction', icon: '💡', label: 'Explication', desc: 'Explique simplement ce qu’on lui donne (texte, code, erreur).', params: [] },
  { type: 'code', kind: 'fonction', icon: '⌨️', label: 'Code', desc: 'Peut lire et modifier les fichiers du projet (outils OpenCode).', params: [] },
  { type: 'custom', kind: 'fonction', icon: '✨', label: 'Consigne libre', desc: 'Une consigne à toi, ajoutée à sa mission.', params: [
    { k: 'text', label: 'Consigne', type: 'text', def: '' }] },
  { type: 'hotkey', kind: 'declencheur', icon: '⌨', label: 'Raccourci', desc: 'Un raccourci clavier rien qu’à lui (seulement quand il est éveillé). Sinon, la touche d’appel puis sa place suffit.', params: [
    { k: 'keys', label: 'Touches', type: 'keys', def: 'Ctrl+Maj+T' }] },
  { type: 'action', kind: 'declencheur', icon: '🎯', label: 'Action contextuelle', desc: 'Le bouton de ton choix : il prend ce que tu as sous la main (sélection ou presse-papier) et s’y met, dans n’importe quelle appli.', params: [
    { k: 'keys', label: 'Bouton', type: 'keys', def: 'Ctrl+Maj+Espace' },
    { k: 'source', label: 'Il prend', type: 'select', options: [['selection', 'Le texte sélectionné'], ['clipboard', 'Le presse-papier']], def: 'selection' }] },
  { type: 'selection', kind: 'declencheur', icon: '🖱', label: 'Texte sélectionné', desc: 'Il reçoit le texte sélectionné dans n’importe quelle appli.', params: [] },
  { type: 'mention', kind: 'declencheur', icon: '@', label: 'Mention @', desc: 'On l’appelle dans une discussion avec @nom.', params: [] },
  { type: 'online', kind: 'acces', icon: '📡', label: 'Connecté au net', desc: 'Il a le droit d’aller sur Internet (recherche, lecture de pages). Sans elle, il reste chez toi : rien ne sort de la machine.', params: [
    { k: 'scope', label: 'Jusqu’où', type: 'select', options: [['search', 'Recherche seulement'], ['read', 'Recherche + lecture des pages']], def: 'search' }] },
  { type: 'notify', kind: 'sortie', icon: '🔔', label: 'Notification', desc: 'Le résultat s’affiche en notification.', params: [] },
  { type: 'paste', kind: 'sortie', icon: '↩', label: 'Remplacer la sélection', desc: 'Le résultat remplace le texte sélectionné, là où il était.', params: [] },
  { type: 'clipboard', kind: 'sortie', icon: '📋', label: 'Presse-papier', desc: 'Le résultat est copié, prêt à coller.', params: [] },
  { type: 'file', kind: 'sortie', icon: '📄', label: 'Fichier', desc: 'Le résultat est ajouté à un fichier.', params: [
    { k: 'path', label: 'Fichier', type: 'text', def: '' }] },
  { type: 'chat', kind: 'sortie', icon: '💬', label: 'Discussion', desc: 'Il répond dans la discussion.', params: [] },
  { type: 'brain', kind: 'cerveau', icon: '🧠', label: 'Cerveau', desc: 'Le modèle qui pense : Gemma pour le dialogue, Qwen (« mule ») pour les gros travaux.', params: [
    { k: 'model', label: 'Modèle', type: 'select', options: [['dialogue', 'Dialogue (Gemma)'], ['mule', 'Mule (Qwen coder)']], def: 'dialogue' }] },
  { type: 'speed', kind: 'cerveau', icon: '⚡', label: 'Vitesse', desc: 'Sobre ou rapide : le mode du moteur quand ce SALT travaille.', params: [
    { k: 'mode', label: 'Mode', type: 'select', options: [['auto', 'Automatique'], ['eco', 'Sobre'], ['normal', 'Normal'], ['rapide', 'Rapide']], def: 'auto' }] },
];
export const SLOTS = 8;
export const SLOTS_OK = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12']; // places d'invocation
const BYTYPE = new Map(BLOCKS.map((b) => [b.type, b]));
export const KINDS = ['fonction', 'declencheur', 'acces', 'sortie', 'cerveau'];
function cleanBlocks(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, SLOTS).map((x) => {
    const def = BYTYPE.get(x?.type); if (!def) return null;
    const p = {};
    for (const d of def.params) {
      const v = String(x.p?.[d.k] ?? d.def).slice(0, d.type === 'text' ? 400 : 40);
      p[d.k] = d.type === 'select' && !d.options.some(([o]) => o === v) ? d.def : v;
    }
    return { type: def.type, p };
  }).filter(Boolean);
}
// Modèles de SALT prêts à l'emploi : un caractère + des blocs déjà enchâssés
// Chaque modèle montre un mélange de matérias qui marche, avec une phrase (pitch) qui dit pourquoi : on comprend en regardant.
export const TEMPLATES = [
  { id: 'c4p1', name: 'C4P1', face: 'blip', role: 'Traducteur', slot: '1',
    pitch: 'Sélection + Traduction + Presse-papier : tu sélectionnes, tu l’appelles, la traduction est prête à coller.',
    text: 'Tu es C4P1, un traducteur. Tu rends seulement la traduction, en gardant le ton, la mise en forme et les noms propres.',
    blocks: [{ type: 'selection' }, { type: 'translate', p: { from: 'auto', to: 'swap', style: 'naturel' } }, { type: 'clipboard' }, { type: 'notify' }, { type: 'brain', p: { model: 'dialogue' } }] },
  { id: 'plume', name: 'Plume', face: 'lea', role: 'Correctrice sur place', slot: '2',
    pitch: 'Sélection + Correction + Remplacer : le texte se corrige là où il est, sans copier-coller.',
    text: 'Tu es Plume, une correctrice discrète. Tu corriges sans réécrire : le style de l’auteur reste le sien.',
    blocks: [{ type: 'selection' }, { type: 'correct' }, { type: 'paste' }, { type: 'brain', p: { model: 'dialogue' } }] },
  { id: 'digest', name: 'Digest', face: 'hal', role: 'Résume ce que tu copies', slot: '3',
    pitch: 'Action contextuelle (presse-papier) + Résumé + Fichier : chaque résumé s’ajoute à ton carnet de notes.',
    text: 'Tu es Digest. Tu vas à l’essentiel : qui, quoi, ce qu’il faut retenir.',
    blocks: [{ type: 'action', p: { keys: 'Ctrl+Maj+R', source: 'clipboard' } }, { type: 'summarize', p: { size: 'points' } }, { type: 'notify' }, { type: 'file', p: { path: '' } }, { type: 'brain', p: { model: 'dialogue' } }] },
  { id: 'prof', name: 'Prof', face: 'leo', role: 'Explique ce que tu ne comprends pas', slot: '4',
    pitch: 'Sélection + Explication + Notification : une erreur, un mot, un bout de code… l’explication s’affiche à côté.',
    text: 'Tu es Prof, patient et clair. Tu expliques avec des mots simples et un exemple si ça aide.',
    blocks: [{ type: 'selection' }, { type: 'explain' }, { type: 'notify' }, { type: 'brain', p: { model: 'dialogue' } }] },
  { id: 'fouine', name: 'Fouine', face: 'blup', role: 'Cherche sur Internet pour toi',
    pitch: 'Connecté au net + Recherche en ligne + Mention @ : appelle-le dans une discussion, il revient avec ses sources.',
    text: 'Tu es Fouine, un chercheur. Tu cites tes sources et tu dis quand tu n’es pas sûr.',
    blocks: [{ type: 'mention' }, { type: 'online', p: { scope: 'read' } }, { type: 'websearch', p: { max: '5' } }, { type: 'chat' }, { type: 'brain', p: { model: 'dialogue' } }] },
  { id: 'mule', name: 'Mule', face: 'assistant', role: 'Gros travaux de code',
    pitch: 'Code + Mention @ + Cerveau Mule : il lit et modifie les fichiers du projet avec le modèle de code.',
    text: 'Tu es Mule, un développeur méthodique. Tu lis avant d’écrire et tu expliques ce que tu as changé.',
    blocks: [{ type: 'mention' }, { type: 'code' }, { type: 'chat' }, { type: 'brain', p: { model: 'mule' } }, { type: 'speed', p: { mode: 'normal' } }] },
  { id: 'vierge', name: 'Nouveau SALT', face: 'blup', role: '', pitch: 'Un caractère, des emplacements vides : compose ton propre mélange.', text: '', blocks: [{ type: 'chat' }, { type: 'brain', p: { model: 'dialogue' } }] },
];
// Crée un SALT : un caractère perso + ses réglages. Renvoie son identifiant.
export function createSalt(db, { template = 'vierge', name } = {}) {
  const t = TEMPLATES.find((x) => x.id === template) || TEMPLATES.at(-1);
  const id = savePersona(db, { name: String(name || t.name).slice(0, 60), text: t.text });
  const all = readAll(db); const taken = Object.values(all).some((m) => m.slot === t.slot);
  all[id] = { face: t.face, mission: t.role, blocks: cleanBlocks(t.blocks), awake: false, ...(t.slot && !taken ? { slot: t.slot } : {}) }; setSetting(db, KEY, JSON.stringify(all));
  return id;
}
export function deleteSalt(db, id) {
  const b = listSalts(db).bots.find((x) => x.id === id);
  if (!b) throw new Error('SALT inconnu.');
  if (b.builtin) throw new Error('Un caractère fourni ne se supprime pas (tu peux l’endormir).');
  removePersona(db, id);
  const all = readAll(db); delete all[id]; setSetting(db, KEY, JSON.stringify(all));
}

function readAll(db) { try { const o = JSON.parse(getSetting(db, KEY, '{}')); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch { return {}; } }

// Ce dont un SALT a besoin hors de PAIZ, d'après ses blocs : le démon clavier (raccourci, sélection, place d'appel) et Internet
// (recherche en ligne). Chaque lien peut être débranché à la carte (links.daemon / links.online = false) sans toucher aux blocs.
const DAEMON_BLOCKS = ['hotkey', 'action', 'selection', 'paste']; const ONLINE_BLOCKS = ['online', 'websearch'];
function needsOf(blocks, slot) { const t = new Set(blocks.map((b) => b.type)); return { daemon: !!slot || DAEMON_BLOCKS.some((x) => t.has(x)), online: ONLINE_BLOCKS.some((x) => t.has(x)) }; }
const hk = (m) => cleanBlocks(m.blocks).find((x) => x.type === 'hotkey' || x.type === 'action')?.p.keys || ''; // le raccourci vient du bloc Raccourci
export function listSalts(db) {
  const { profiles, active } = listPersonas(db); const meta = readAll(db);
  const bots = profiles.filter((p) => p.id !== 'aucun').map((p) => {
    const m = meta[p.id] || {};
    return {
      id: p.id, name: p.name.replace(/\s*\(.*\)\s*$/, ''), persona: p.id, builtin: !!p.builtin,
      role: m.mission || ROLE[p.id] || (String(p.text || '').split(/[.!?\n]/)[0].slice(0, 70) || 'Caractère perso'),
      mission: m.mission || '', face: m.face || FACE[p.id] || 'assistant', voice: m.voice || '', text: p.text,
      brain: cleanBlocks(m.blocks).find((x) => x.type === 'brain')?.p.model || (BRAINS.includes(m.brain) ? m.brain : 'dialogue'), mode: m.mode || 'auto', tools: m.tools || 'auto',
      hotkey: hk(m) || m.hotkey || '', output: OUTPUTS.includes(m.output) ? m.output : 'chat', blocks: cleanBlocks(m.blocks),
      slot: SLOTS_OK.includes(m.slot) ? m.slot : '', talk: [0, 1, 2, 3].includes(m.talk) ? m.talk : (TALK_DEF[p.id] ?? 2),
      awake: m.awake !== undefined ? !!m.awake : p.id === active, speaking: p.id === active,
    };
  }).map((b) => {
    const needs = needsOf(b.blocks, b.slot); const links = { daemon: meta[b.id]?.links?.daemon !== false, online: meta[b.id]?.links?.online !== false };
    return { ...b, needs, links, uses: { daemon: b.awake && needs.daemon && links.daemon, online: b.awake && needs.online && links.online } };
  });
  return { bots, active };
}

const STR = { mission: 300, face: 40, mode: 40, tools: 40, hotkey: 40, voice: 40 };
export function patchSalt(db, id, patch = {}) {
  if (!listSalts(db).bots.some((b) => b.id === id)) throw new Error('SALT inconnu.');
  const all = readAll(db); const m = { ...(all[id] || {}) };
  for (const [k, n] of Object.entries(STR)) if (typeof patch[k] === 'string') m[k] = patch[k].trim().slice(0, n);
  if (BRAINS.includes(patch.brain)) m.brain = patch.brain;
  if (OUTPUTS.includes(patch.output)) m.output = patch.output;
  if (typeof patch.awake === 'boolean') m.awake = patch.awake;
  if ([0, 1, 2, 3].includes(patch.talk)) m.talk = patch.talk; // bavardage en groupe : 0 réservé … 3 bavard
  if (Array.isArray(patch.blocks)) m.blocks = cleanBlocks(patch.blocks);
  if (patch.links && typeof patch.links === 'object') { m.links = { ...(m.links || {}) }; for (const k of ['daemon', 'online']) if (typeof patch.links[k] === 'boolean') m.links[k] = patch.links[k]; }
  if (typeof patch.slot === 'string' && (patch.slot === '' || SLOTS_OK.includes(patch.slot))) { // une place n'appartient qu'à un SALT
    if (patch.slot) for (const o of Object.values(all)) if (o.slot === patch.slot) delete o.slot;
    if (patch.slot) m.slot = patch.slot; else delete m.slot;
  }
  all[id] = m; setSetting(db, KEY, JSON.stringify(all));
  return listSalts(db);
}
