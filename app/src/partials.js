// Ménage automatique des téléchargements cassés : un « .part » (ou .tmp, .crdownload…) abandonné ne sert à rien et peut peser des dizaines de Go.
// PAIZ garde un partiel quelques jours pour pouvoir reprendre le téléchargement ; passé ce délai, et si aucun téléchargement en cours ne
// l'utilise, il est effacé tout seul (effacement direct : la corbeille garderait la place). Chaque effacement est écrit au journal du ménage.
//
// Où PAIZ cherche : ses dossiers suivis, les dossiers où il a lui-même téléchargé (même hors écurie : assistant de démarrage, projets) et ~/.cache.
// Réglages : menage.autoPartials (true par défaut), menage.partialDays (3 par défaut, entre 1 et 60).
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { listRoots, logEvent, getSetting, setSetting, getAsset } from './db.js';
import { listJobs, TRANSFER_PART } from './jobs.js';
import { fullHashFile } from './util.js';
import { DATA_DIR } from './config.js';

export const PARTIAL_RE = /\.(tmp|part|partial|incomplete|crdownload|download|aria2)$/i;
const MIN_BYTES = 1024 * 1024; // en dessous : fichiers temporaires d'applis, pas des modèles
const SKIP_DIR = new Set(['node_modules', '.git', '$recycle.bin', 'system volume information', '.mdisp-trash', '_paiz']);
const DIRS_KEY = 'downloads.dirs';
const home = () => process.env.PAIZ_FAKE_HOME || os.homedir();
const norm = (p) => path.resolve(p).toLowerCase();

const jget = (db, k, fb) => { try { const v = getSetting(db, k, null); return v == null ? fb : JSON.parse(v); } catch { return fb; } };

export function partialsConfig(db) {
  const on = jget(db, 'menage.autoPartials', true) !== false;
  const days = Math.min(60, Math.max(1, Number(jget(db, 'menage.partialDays', 3)) || 3));
  return { on, days };
}
export function setPartialsConfig(db, { on, days } = {}) {
  if (on !== undefined) setSetting(db, 'menage.autoPartials', JSON.stringify(on !== false));
  if (days !== undefined) setSetting(db, 'menage.partialDays', JSON.stringify(Math.min(60, Math.max(1, Number(days) || 3))));
  return partialsConfig(db);
}

// retenu à chaque téléchargement : un dossier hors écurie (C:\PAIZ\Ready, un projet…) est ainsi surveillé lui aussi
export function rememberDownloadDir(db, dir) {
  const list = jget(db, DIRS_KEY, []).filter((d) => typeof d === 'string' && norm(d) !== norm(dir));
  list.unshift(path.resolve(dir));
  setSetting(db, DIRS_KEY, JSON.stringify(list.slice(0, 50)));
}

// partiels utilisés par un téléchargement en cours : jamais touchés, quel que soit leur âge
function busyDirs() {
  return new Set(listJobs().filter((j) => j.type === 'download' && j.status === 'running' && j.meta?.dir).map((j) => norm(j.meta.dir)));
}
const transferRunning = () => listJobs().some((j) => /transfer/.test(j.type) && j.status === 'running');
// copie de PAIZ en cours d'écriture (voir TRANSFER_PART dans jobs.js) : sans transfert en cours, c'est le reste d'un transfert coupé
const isTransferPart = (name) => name.toLowerCase().endsWith(TRANSFER_PART);

async function walk(dir, visit, depth, budget) {
  let ents; try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    if (--budget.n <= 0) return;
    const full = path.join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) { if (depth > 0 && !SKIP_DIR.has(e.name.toLowerCase())) await walk(full, visit, depth - 1, budget); }
    else if (PARTIAL_RE.test(e.name)) await visit(full);
  }
}

// liste des partiels abandonnés (plus vieux que `days` jours, hors téléchargement en cours)
export async function findStalePartials(db, { days = partialsConfig(db).days, now = Date.now() } = {}) {
  const bases = [
    ...listRoots(db).filter((r) => r.enabled !== 0).map((r) => ({ dir: r.path, depth: 8 })),
    ...jget(db, DIRS_KEY, []).map((d) => ({ dir: d, depth: 2 })),
    { dir: path.join(home(), '.cache'), depth: 8 },
  ];
  const busy = busyDirs(); const moving = transferRunning(); const seen = new Set(); const out = []; const budget = { n: 400000 };
  const limit = now - days * 86400_000;
  for (const b of bases) {
    if (typeof b.dir !== 'string' || !fs.existsSync(b.dir)) continue;
    await walk(b.dir, async (full) => {
      const k = norm(full); if (seen.has(k)) return; seen.add(k);
      if (busy.has(norm(path.dirname(full)))) return;
      let st; try { st = await fsp.stat(full); } catch { return; }
      const mine = isTransferPart(full);
      if (mine ? (moving || st.mtimeMs > now - 10 * 60_000) : (st.size < MIN_BYTES || st.mtimeMs > limit)) return; // reste de transfert PAIZ : pas de délai de reprise
      out.push({ path: full, size: st.size, mtime: st.mtimeMs });
    }, b.depth, budget);
  }
  return out.sort((a, b) => b.size - a.size);
}

// efface les partiels abandonnés ; renvoie ce qui a été fait (rien si le réglage est coupé, sauf force)
export async function sweepPartials(db, { force = false, now = Date.now() } = {}) {
  const cfg = partialsConfig(db);
  if (!cfg.on && !force) return { skipped: true, removed: [], bytes: 0, failed: [] };
  const removed = []; const failed = [];
  for (const p of await findStalePartials(db, { days: cfg.days, now })) {
    try {
      await fsp.rm(p.path, { force: true, maxRetries: 2 });
      removed.push(p);
      logEvent(db, 'menage', null, { path: p.path, kind: 'partial-auto', size: p.size, permanent: true });
      try { fs.appendFileSync(path.join(DATA_DIR, 'menage-journal.jsonl'), JSON.stringify({ at: new Date(now).toISOString(), kind: 'partial-auto', path: p.path, size: p.size, permanent: true }) + '\n'); } catch { /* journal facultatif */ }
    } catch (e) { failed.push({ path: p.path, error: e.code || e.message }); }
  }
  const bytes = removed.reduce((n, p) => n + p.size, 0);
  if (removed.length) console.log(`Ménage : ${removed.length} téléchargement(s) abandonné(s) effacé(s), ${(bytes / 1e9).toFixed(1)} Go rendus.`);
  return { skipped: false, removed, bytes, failed };
}

// Contrôle des déplacements passés : un modèle déplacé ne doit plus exister à son ancienne adresse. Si l'ancien fichier est encore là
// (retrait raté, programme qui le gardait ouvert, ancienne version de PAIZ…), il est comparé EN ENTIER à l'exemplaire rangé :
// identique → effacé (aucune donnée perdue, l'exemplaire rangé a les mêmes octets) ; différent → laissé et signalé.
// Même chose pour « Libérer » (la copie active retirée ne doit plus exister).
export async function auditTransfers(db, { apply = true, limit = 2000 } = {}) {
  if (transferRunning()) return { skipped: true, cleaned: [], kept: [], bytes: 0 };
  const rows = db.prepare("SELECT asset_id, type, detail FROM events WHERE type IN ('move','liberate') ORDER BY id DESC LIMIT ?").all(limit);
  const cleaned = []; const kept = []; const seen = new Set();
  for (const r of rows) {
    let d; try { d = JSON.parse(r.detail || '{}'); } catch { continue; }
    const old = r.type === 'move' ? d.from : d.removed;
    if (typeof old !== 'string' || seen.has(norm(old))) continue; seen.add(norm(old));
    if (r.type === 'move' && d.mode === 'rename') continue; // renommage : atomique, rien ne peut rester
    if (!fs.existsSync(old)) continue;
    const a = r.asset_id != null ? getAsset(db, r.asset_id) : null;
    const keep = r.type === 'liberate' ? (d.keptCopy && fs.existsSync(d.keptCopy) ? d.keptCopy : null) : (a && fs.existsSync(a.abs_path) ? a.abs_path : null);
    // l'ancienne adresse a pu être réutilisée (modèle rappelé au même endroit) : alors c'est la fiche elle-même, on n'y touche pas
    if (!keep || norm(keep) === norm(old)) continue;
    if (db.prepare("SELECT 1 FROM assets WHERE abs_path = ? COLLATE NOCASE AND state = 'present'").get(old)) continue; // un autre modèle catalogué vit là maintenant
    let so, sk; try { so = fs.statSync(old); sk = fs.statSync(keep); } catch { continue; }
    if (!so.isFile() || so.size !== sk.size) { kept.push({ path: old, keep, why: 'taille différente' }); continue; }
    const same = (await fullHashFile(old)) === (await fullHashFile(keep));
    if (!same) { kept.push({ path: old, keep, why: 'contenu différent' }); continue; }
    if (!apply) { cleaned.push({ path: old, keep, size: so.size, planned: true }); continue; }
    try {
      await fsp.rm(old, { force: true, maxRetries: 2 });
      cleaned.push({ path: old, keep, size: so.size });
      logEvent(db, 'menage', r.asset_id ?? null, { path: old, kind: 'move-leftover', keep, size: so.size, permanent: true });
      try { fs.appendFileSync(path.join(DATA_DIR, 'menage-journal.jsonl'), JSON.stringify({ at: new Date().toISOString(), kind: 'move-leftover', path: old, keep, size: so.size, permanent: true }) + '\n'); } catch { /* journal facultatif */ }
    } catch (e) { kept.push({ path: old, keep, why: `effacement impossible : ${e.code || e.message}` }); }
  }
  const bytes = cleaned.reduce((n, c) => n + c.size, 0);
  if (apply && cleaned.length) console.log(`Ménage : ${cleaned.length} ancien(s) emplacement(s) resté(s) après déplacement effacé(s), ${(bytes / 1e9).toFixed(1)} Go rendus.`);
  return { skipped: false, cleaned, kept, bytes };
}

// Fichiers abîmés dans les dossiers suivis, restes des anciennes versions de PAIZ (copie écrite directement sous le vrai nom,
// « nom (2) » créé au lieu de reconnaître l'exemplaire déjà là) :
//  1. GGUF tronqué : plus court que le début de son dernier tensor (lu dans son propre en-tête) → inutilisable, effacé ;
//  2. copies numérotées « nom (N).ext » d'un même fichier dans le même dossier : contenu comparé EN ENTIER, une seule copie gardée
//     (celle du catalogue, sinon celle sans numéro, sinon le plus petit numéro). Un contenu différent n'est jamais touché.
const NUMBERED = /^(.*) \((\d+)\)(\.[a-z0-9]+)$/i;
const ggufCache = new Map(); // chemin|taille|date → résultat : l'en-tête n'est relu que si le fichier a changé
export async function auditDamaged(db, { apply = true } = {}) {
  if (transferRunning()) return { skipped: true, removed: [], kept: [], bytes: 0 };
  const { ggufCompleteness } = await import('./detect.js');
  const removed = []; const kept = []; const budget = { n: 400000 };
  const catalogued = new Map(db.prepare("SELECT id, abs_path FROM assets WHERE state = 'present'").all().map((r) => [norm(r.abs_path), r.id]));
  const drop = async (p, size, why, extra = {}) => {
    if (!apply) { removed.push({ path: p, size, why, planned: true, ...extra }); return; }
    try {
      await fsp.rm(p, { force: true, maxRetries: 2 });
      const id = catalogued.get(norm(p)); if (id != null) db.prepare('DELETE FROM assets WHERE id = ?').run(id);
      removed.push({ path: p, size, why, ...extra });
      logEvent(db, 'menage', id ?? null, { path: p, kind: why, size, permanent: true, ...extra });
      try { fs.appendFileSync(path.join(DATA_DIR, 'menage-journal.jsonl'), JSON.stringify({ at: new Date().toISOString(), kind: why, path: p, size, permanent: true, ...extra }) + '\n'); } catch { /* journal facultatif */ }
    } catch (e) { kept.push({ path: p, why: `effacement impossible : ${e.code || e.message}` }); }
  };
  const dirs = new Map(); // dossier → fichiers
  for (const r of listRoots(db).filter((x) => x.enabled !== 0 && fs.existsSync(x.path))) {
    const stack = [[r.path, 8]];
    while (stack.length) {
      const [dir, depth] = stack.pop(); let ents; try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
      for (const e of ents) {
        if (--budget.n <= 0) break;
        const full = path.join(dir, e.name);
        if (e.isSymbolicLink()) continue;
        if (e.isDirectory()) { if (depth > 0 && !SKIP_DIR.has(e.name.toLowerCase())) stack.push([full, depth - 1]); continue; }
        if (PARTIAL_RE.test(e.name)) continue; // les partiels sont l'affaire de sweepPartials
        (dirs.get(dir) || dirs.set(dir, []).get(dir)).push(e.name);
      }
    }
  }
  const gone = new Set();
  // 1. GGUF tronqués
  for (const [dir, names] of dirs) for (const name of names) {
    if (!/\.gguf$/i.test(name)) continue;
    const full = path.join(dir, name); let st; try { st = await fsp.stat(full); } catch { continue; }
    const key = `${norm(full)}|${st.size}|${st.mtimeMs}`;
    let res = ggufCache.get(key); if (res === undefined) { res = await ggufCompleteness(full).catch(() => null); ggufCache.set(key, res); }
    if (res?.truncated) { await drop(full, st.size, 'gguf-truncated', { expected: res.minSize }); gone.add(norm(full)); }
  }
  // 2. copies numérotées identiques
  for (const [dir, names] of dirs) {
    const groups = new Map();
    for (const name of names) {
      if (gone.has(norm(path.join(dir, name)))) continue;
      const m = name.match(NUMBERED); const base = m ? `${m[1]}${m[3]}` : name;
      (groups.get(base.toLowerCase()) || groups.set(base.toLowerCase(), []).get(base.toLowerCase())).push({ name, n: m ? Number(m[2]) : 0 });
    }
    for (const g of groups.values()) {
      if (g.length < 2 || !g.some((x) => x.n > 0)) continue;
      const files = []; for (const x of g) { const full = path.join(dir, x.name); try { files.push({ ...x, full, size: (await fsp.stat(full)).size }); } catch { /* disparu */ } }
      const bySize = new Map(); for (const f of files) (bySize.get(f.size) || bySize.set(f.size, []).get(f.size)).push(f);
      for (const same of bySize.values()) {
        if (same.length < 2) continue;
        const hashes = new Map(); for (const f of same) { const h = await fullHashFile(f.full).catch(() => null); if (h) (hashes.get(h) || hashes.set(h, []).get(h)).push(f); }
        for (const twins of hashes.values()) {
          if (twins.length < 2) continue;
          twins.sort((a, b) => (catalogued.has(norm(b.full)) - catalogued.has(norm(a.full))) || a.n - b.n);
          for (const f of twins.slice(1)) await drop(f.full, f.size, 'numbered-copy', { keep: twins[0].full });
        }
      }
    }
  }
  const bytes = removed.reduce((n, r) => n + r.size, 0);
  if (apply && removed.length) console.log(`Ménage : ${removed.length} fichier(s) abîmé(s) ou copie(s) en double effacé(s), ${(bytes / 1e9).toFixed(1)} Go rendus.`);
  return { skipped: false, removed, kept, bytes };
}

// au démarrage (une minute après, pour ne pas gêner le lancement) puis toutes les 6 heures
let timer = null;
export function startPartialSweeper(db) {
  if (timer) return;
  const run = () => {
    sweepPartials(db).catch((e) => console.log('Ménage des partiels : ' + (e.message || e)))
      .then(() => auditTransfers(db)).catch((e) => console.log('Contrôle des déplacements : ' + (e.message || e)))
      .then(() => auditDamaged(db)).catch((e) => console.log('Contrôle des fichiers abîmés : ' + (e.message || e)));
  };
  setTimeout(run, 60_000).unref?.();
  timer = setInterval(run, 6 * 3600_000); timer.unref?.();
}
