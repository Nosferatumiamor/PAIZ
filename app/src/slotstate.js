// Conversations gardées sur le moteur llama.cpp officiel (ce que faisaient les « fils endormis » de notre moteur).
// - En marche : llama.cpp garde lui-même les conversations en cours (un emplacement, « slot », par conversation parallèle) et range les
//   autres dans un cache de RAM plafonné (--cache-ram, réglage engine.cacheRamMib) : un PNJ qui reparle retrouve son début de conversation.
// - Au redémarrage du moteur (changement de vitesse ou de mode, slot en plus, arrêt puis relance du même modèle) : PAIZ fait écrire
//   chaque emplacement sur le disque (--slot-save-path) juste avant l'arrêt et le recharge juste après : la conversation repart sans relire
//   son prompt. Écrit seulement à ces moments-là (jamais à chaque message) et plafonné en taille (engine.slotSaveMib) : le SSD est ménagé.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './config.js';
import { getSetting } from './db.js';

export const SLOT_ROOT = () => path.join(DATA_DIR, 'slots');
// un dossier par fichier de modèle (nom + taille) : un état n'est rechargé que dans le modèle qui l'a produit
export function slotDirFor(modelPath) {
  let size = 0; try { size = fs.statSync(modelPath).size; } catch { /* absent */ }
  const key = crypto.createHash('sha1').update(`${path.basename(String(modelPath)).toLowerCase()}|${size}`).digest('hex').slice(0, 16);
  const dir = path.join(SLOT_ROOT(), key);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
export const cacheRamMib = (db) => Math.max(0, Number(getSetting(db, 'engine.cacheRamMib', 1024)) || 0);
export const slotSaveMib = (db) => Math.max(0, Number(getSetting(db, 'engine.slotSaveMib', 4096)));
// Ménager le SSD : au plus engine.slotDayMib écrits par jour (défaut 4 Go), et pas de sauvegarde pour une conversation courte
// (moins de engine.slotMinTokens jetons : la relire coûte quelques secondes, l'écrire coûterait des centaines de Mo).
export const slotDayMib = (db) => Math.max(0, Number(getSetting(db, 'engine.slotDayMib', 4096)));
export const slotMinTokens = (db) => Math.max(0, Number(getSetting(db, 'engine.slotMinTokens', 512)));
const LEDGER = () => path.join(SLOT_ROOT(), 'ecrit-aujourdhui.json');
const today = () => new Date().toISOString().slice(0, 10);
export function writtenToday() {
  try { const j = JSON.parse(fs.readFileSync(LEDGER(), 'utf8')); return j.day === today() ? Number(j.bytes) || 0 : 0; } catch { return 0; }
}
function addWritten(bytes) {
  try { fs.mkdirSync(SLOT_ROOT(), { recursive: true }); fs.writeFileSync(LEDGER(), JSON.stringify({ day: today(), bytes: writtenToday() + bytes })); } catch { /* ignoré */ }
}
// Mesures par modèle (dossier) : octets par jeton d'un état gardé, vitesse de rechargement ; vitesse de lecture du prompt via /metrics
const MEASURES = () => path.join(SLOT_ROOT(), 'mesures.json');
function readMeasures() { try { return JSON.parse(fs.readFileSync(MEASURES(), 'utf8')); } catch { return {}; } }
function noteMeasure(dir, patch) {
  try { const all = readMeasures(); const k = path.basename(dir); all[k] = { ...(all[k] || {}), ...patch }; fs.mkdirSync(SLOT_ROOT(), { recursive: true }); fs.writeFileSync(MEASURES(), JSON.stringify(all)); } catch { /* ignoré */ }
}
async function promptTps(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/metrics`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) return 0;
    const m = (await r.text()).match(/^llamacpp:prompt_tokens_seconds\s+([0-9.eE+-]+)/m);
    return m ? Number(m[1]) || 0 : 0;
  } catch { return 0; }
}
// Garder une conversation seulement si la recharger fait gagner au moins 10 s ET va au moins 3 fois plus vite que la relire
// (comme Janas). Sans mesure encore (premier essai sur ce modèle) : règle simple du nombre de jetons.
export function worthKeeping(tokens, { tps, bpt, rbps, minTokens = 512 }) {
  if (!(tps > 0) || !(bpt > 0) || !(rbps > 0)) return { keep: tokens >= minTokens, why: 'pas encore de mesure' };
  const reread = tokens / tps; const reload = (tokens * bpt) / rbps;
  const keep = reread - reload >= 10 && reread >= 3 * reload;
  return { keep, why: `relire ${reread.toFixed(1)} s contre recharger ${reload.toFixed(1)} s` };
}
async function slotTokens(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/slots`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) return null;
    return new Map((await r.json()).map((x) => [x.id, Number(x.n_prompt_tokens) || 0]));
  } catch { return null; }
}
const fileOf = (i) => `paiz-slot-${i}.bin`;

async function slotCall(port, id, action, filename, timeoutMs = 60000) {
  const r = await fetch(`http://127.0.0.1:${port}/slots/${id}?action=${action}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filename }), signal: AbortSignal.timeout(timeoutMs),
  });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* texte */ }
  if (!r.ok) throw new Error(j?.error?.message || `slot ${id} : ${r.status}`);
  return j || {};
}
// Emplacements occupés (en attente que ceux en cours d'écriture se libèrent, au plus waitMs).
export async function busySlots(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/slots`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) return null;
    return (await r.json()).filter((s) => s.is_processing).map((s) => s.id);
  } catch { return null; }
}
// Écrit les emplacements non vides sur le disque. Renvoie [{ id, file, tokens, bytes }].
export async function saveSlots(port, n, dir, { capMib = 4096, dayMib = 4096, minTokens = 512, log = () => {} } = {}) {
  const out = []; let total = 0;
  const toks = await slotTokens(port); const tps = await promptTps(port); const ms = readMeasures()[path.basename(dir)] || {};
  for (let i = 0; i < n; i++) {
    const file = fileOf(i); const full = path.join(dir, file);
    const nt = toks?.get(i);
    if (nt != null && nt > 0) {
      const w = worthKeeping(nt, { tps, bpt: ms.bpt, rbps: ms.rbps, minTokens });
      if (!w.keep) { log(`[paiz] conversation ${i} non gardée (${nt} jetons, ${w.why}) : plus rapide à relire qu'à écrire sur le SSD.`); continue; }
    }
    if (dayMib > 0 && writtenToday() >= dayMib * 1048576) { log(`[paiz] conversations non gardées : ${dayMib} Mo déjà écrits aujourd'hui (ménagement du SSD).`); break; }
    try {
      const r = await slotCall(port, i, 'save', file);
      const bytes = Number(r.n_written) || (fs.existsSync(full) ? fs.statSync(full).size : 0);
      if (!r.n_saved) { fs.rmSync(full, { force: true }); continue; }
      if (capMib > 0 && total + bytes > capMib * 1048576) { fs.rmSync(full, { force: true }); log(`[paiz] conversation ${i} non gardée : plafond de ${capMib} Mo atteint.`); continue; }
      total += bytes; addWritten(bytes); if (r.n_saved > 0) noteMeasure(dir, { bpt: bytes / r.n_saved }); out.push({ id: i, file, tokens: r.n_saved, bytes });
    } catch (e) { fs.rmSync(full, { force: true }); log(`[paiz] conversation ${i} non gardée : ${e.message}`); }
  }
  return out;
}
// Recharge les états gardés dans le moteur relancé (emplacements en trop ignorés) puis efface les fichiers.
export async function restoreSlots(port, n, dir, { log = () => {} } = {}) {
  let names = []; try { names = fs.readdirSync(dir).filter((f) => /^paiz-slot-\d+\.bin$/.test(f)); } catch { return []; }
  const done = [];
  for (const f of names.sort()) {
    const id = Number(f.match(/\d+/)[0]);
    if (id < n) {
      try {
        const bytes = fs.statSync(path.join(dir, f)).size; const t0 = Date.now();
        const r = await slotCall(port, id, 'restore', f, 120000); const sec = (Date.now() - t0) / 1000;
        if (bytes > 64 * 1048576 && sec > 0) noteMeasure(dir, { rbps: bytes / sec });
        done.push({ id, tokens: r.n_restored || 0 });
      }
      catch (e) { log(`[paiz] conversation ${id} non rechargée : ${e.message}`); }
    }
    fs.rmSync(path.join(dir, f), { force: true });
  }
  return done;
}
// Ménage : états gardés d'autres modèles au-delà du plafond (les plus anciens d'abord).
export function pruneSlotDirs(capMib) {
  const root = SLOT_ROOT(); let dirs = [];
  try { dirs = fs.readdirSync(root).map((d) => path.join(root, d)).filter((d) => fs.statSync(d).isDirectory()); } catch { return; }
  const info = dirs.map((d) => { let bytes = 0; let at = 0; for (const f of fs.readdirSync(d)) { const s = fs.statSync(path.join(d, f)); bytes += s.size; at = Math.max(at, s.mtimeMs); } return { d, bytes, at }; })
    .sort((a, b) => b.at - a.at);
  let total = 0;
  for (const x of info) { total += x.bytes; if (capMib > 0 && total > capMib * 1048576) for (const f of fs.readdirSync(x.d)) fs.rmSync(path.join(x.d, f), { force: true }); }
}
