// Archive des projets de l'écran Travail : mémorisés dans la base de PAIZ (pas dans le navigateur), localisables, avec taille à la demande.
// Les conversations OpenCode, elles, vivent déjà dans le dossier de données de PAIZ ; ici on garde la liste des dossiers de travail et la corbeille.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { getSetting, setSetting } from './db.js';

const KEY = 'work.projects';
const norm = (d) => String(d || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();

function read(db) {
  try { const o = JSON.parse(getSetting(db, KEY, '{}')); return { projects: Array.isArray(o.projects) ? o.projects : [], trash: Array.isArray(o.trash) ? o.trash : [] }; } catch { return { projects: [], trash: [] }; }
}
const write = (db, o) => setSetting(db, KEY, JSON.stringify(o));

export function listProjects(db) {
  const o = read(db);
  return { projects: o.projects.map((p) => ({ ...p, exists: fs.existsSync(p.dir) })), trash: o.trash };
}

// body : { projects?: [dir], trash?: [{dir,sid?,title?,at}] } — remplace la liste (en gardant la date d'ajout de chaque projet)
export function saveProjects(db, body = {}) {
  const old = read(db); const byKey = new Map(old.projects.map((p) => [norm(p.dir), p]));
  const now = new Date().toISOString(); const seen = new Set(); const projects = [];
  for (const d of Array.isArray(body.projects) ? body.projects : old.projects.map((p) => p.dir)) {
    const dir = String(typeof d === 'string' ? d : d?.dir || '').trim(); const k = norm(dir);
    if (!dir || seen.has(k)) continue; seen.add(k);
    const prev = byKey.get(k) || {};
    projects.push({ ...pickMeta(prev), dir, addedAt: prev.addedAt || now }); // le nom, les groupes et les fils rangés suivent le projet
  }
  const trash = Array.isArray(body.trash) ? body.trash.filter((t) => t && typeof t.dir === 'string').slice(0, 500) : old.trash;
  write(db, { projects, trash });
  return listProjects(db);
}

// ---- métadonnées d'un projet (écran d'accueil, colonne des fils) : nom affiché, dernière activité, groupes, rangement des fils.
// Elles vivent dans la même clé que la liste des projets ; un projet inconnu est ajouté. Rien n'est jamais supprimé d'une session OpenCode ici.
const META = ['name', 'lastAt', 'groups', 'threads', 'bots', 'privacy', 'archived'];
function pickMeta(p) { const o = {}; for (const k of META) if (p[k] !== undefined) o[k] = p[k]; return o; }
const cleanId = (v) => String(v || '').replace(/[^\w.-]/g, '').slice(0, 80);
export function patchProject(db, dir, patch = {}) {
  const d = String(dir || '').trim(); if (!d) throw new Error('Projet sans dossier.');
  const o = read(db); let p = o.projects.find((x) => norm(x.dir) === norm(d));
  if (!p) { p = { dir: d, addedAt: new Date().toISOString() }; o.projects.unshift(p); }
  if (typeof patch.name === 'string') { const n = patch.name.trim().slice(0, 80); if (n) p.name = n; else delete p.name; }
  if (['ouvert', 'discret', 'prive'].includes(patch.privacy)) { if (patch.privacy === 'ouvert') delete p.privacy; else p.privacy = patch.privacy; } // ce que les bots peuvent en raconter ailleurs
  if (patch.touch) p.lastAt = new Date().toISOString();
  if ('archived' in patch) { if (patch.archived) p.archived = true; else delete p.archived; } // salon rangé aux archives : plus sur l'accueil, rien de supprimé
  if (Array.isArray(patch.groups)) p.groups = patch.groups.filter((g) => g && cleanId(g.id)).slice(0, 50).map((g) => ({ id: cleanId(g.id), name: String(g.name || 'Groupe').slice(0, 60), open: g.open !== false }));
  // bots posés sur le projet (glisser-déposer depuis le NEST) : liste explicite, sans doublon
  if (patch.addBot) { const b = cleanId(patch.addBot); if (b) p.bots = [...new Set([...(p.bots || []), b])].slice(0, 24); }
  if (patch.removeBot) {
    const rb = cleanId(patch.removeBot); p.bots = (p.bots || []).filter((b) => b !== rb); if (!p.bots.length) delete p.bots;
    for (const t of Object.values(p.threads || {})) if (t.bots?.includes(rb)) { t.bots = t.bots.filter((b) => b !== rb); t.left = [...new Set([...(t.left || []), rb])]; } // il quitte aussi les fils du salon
  }
  const t = patch.thread;
  if (t && cleanId(t.sid)) {
    const th = (p.threads ||= {}); const e = (th[cleanId(t.sid)] ||= {});
    if ('group' in t) { if (t.group) e.group = cleanId(t.group); else delete e.group; }
    if ('archived' in t) { if (t.archived) e.archived = true; else delete e.archived; }
    if (t.room && typeof t.room === 'object') { // salon : ambiance, consigne (ex. JDR), sujets à éviter par bot
      const r = t.room; const o = { ...(e.room || {}) };
      if (['calme', 'normal', 'anime'].includes(r.mood)) o.mood = r.mood;
      if (typeof r.brief === 'string') o.brief = r.brief.slice(0, 1500);
      if (Array.isArray(r.order)) o.order = [...new Set(r.order.map(cleanId).filter(Boolean))].slice(0, 12); // ordre des bots du salon : le premier a le focus
      if (r.avoid && typeof r.avoid === 'object') { o.avoid = { ...(o.avoid || {}) }; for (const [b, v] of Object.entries(r.avoid)) { const k = cleanId(b); if (!k) continue; const s = String(v || '').trim().slice(0, 300); if (s) o.avoid[k] = s; else delete o.avoid[k]; } }
      e.room = o;
    }
    if (t.removeBot) { e.bots = (e.bots || []).filter((b) => b !== cleanId(t.removeBot)); e.left = [...new Set([...(e.left || []), cleanId(t.removeBot)])]; }
    if (t.addBot) { e.left = (e.left || []).filter((b) => b !== cleanId(t.addBot)); if (!e.left.length) delete e.left; }
    if (t.addBot) { const b = cleanId(t.addBot); e.bots = [...new Set([...(e.bots || []), b])].slice(-12); }
  }
  write(db, o);
  return listProjects(db);
}

// taille d'un dossier de projet (parcours borné : 12 s / 300 000 fichiers), pour un futur ménage
export async function folderSize(dir) {
  if (!dir || !fs.existsSync(dir)) throw new Error('Dossier introuvable.');
  const t0 = Date.now(); let bytes = 0; let files = 0; let partial = false;
  const stack = [dir];
  while (stack.length) {
    if (Date.now() - t0 > 12000 || files > 300000) { partial = true; break; }
    const d = stack.pop(); let ents;
    try { ents = await fsp.readdir(d, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) { try { bytes += (await fsp.stat(p)).size; files++; } catch { /* fichier disparu */ } }
    }
  }
  return { bytes, files, partial };
}

export function revealFolder(dir) {
  if (!dir || !fs.existsSync(dir)) throw new Error('Dossier introuvable.');
  if (process.platform === 'win32') spawn('explorer.exe', [path.resolve(dir)], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
  else spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [dir], { detached: true, stdio: 'ignore' }).unref();
}

// Déplace un dossier de projet (salon) dans la liste : son nom, ses bots, ses fils rangés suivent. Rien n'est supprimé.
export function moveProjectDir(db, from, to) {
  const o = read(db); const p = o.projects.find((x) => norm(x.dir) === norm(from)); if (!p) return false;
  const dup = o.projects.find((x) => norm(x.dir) === norm(to)); if (dup && dup !== p) o.projects.splice(o.projects.indexOf(dup), 1);
  p.dir = to; write(db, o); return true;
}
