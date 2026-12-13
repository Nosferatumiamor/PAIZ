// Salons : un fil de discussion vit toujours dans un salon, et un salon a toujours au moins un bot.
// Un salon créé depuis un bot n'a pas besoin qu'on choisisse un dossier : PAIZ lui en crée un dans ses données
// (Documents\\PAIZ\\Salons\\<nom>). Un salon peut aussi être lié à un dossier existant (projet de code).
// Pas dans les données de PAIZ (AppData) : c'est un dossier protégé, le modèle n'a pas le droit d'y travailler.
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { DATA_DIR } from './config.js';
import { patchProject, listProjects, moveProjectDir } from './projects.js';
import { getSetting, setSetting } from './db.js';

export const salonsRoot = () => process.env.PAIZ_SALONS ? path.resolve(process.env.PAIZ_SALONS) : path.join(os.homedir(), 'Documents', 'PAIZ', 'Salons');
const oldRoot = () => path.join(DATA_DIR, 'salons'); // premier emplacement (déc. 2026), protégé : les salons qui y sont nés sont déplacés

// Salons nés dans l'ancien emplacement : déplacés (fichiers compris), la base sauvegardée avant. Rend la liste des déplacements.
export function migrateSalons(db) {
  const old = oldRoot().toLowerCase(); const moved = [];
  const todo = listProjects(db).projects.filter((p) => path.resolve(p.dir).toLowerCase().startsWith(old + path.sep));
  if (!todo.length) return moved;
  try { const bak = path.join(DATA_DIR, `dispenser.avant-salons-${new Date().toISOString().slice(0, 10)}.db`); if (!fs.existsSync(bak)) db.exec(`VACUUM INTO '${bak.replace(/'/g, "''")}'`); } catch { /* sauvegarde impossible : on continue, rien n'est détruit */ }
  fs.mkdirSync(salonsRoot(), { recursive: true });
  for (const p of todo) {
    const base = path.basename(p.dir); let to = path.join(salonsRoot(), base); let i = 2;
    while (fs.existsSync(to) && fs.readdirSync(to).length) to = path.join(salonsRoot(), `${base} ${i++}`);
    fs.mkdirSync(to, { recursive: true });
    if (fs.existsSync(p.dir)) { try { fs.cpSync(p.dir, to, { recursive: true, errorOnExist: false, force: false }); fs.rmSync(p.dir, { recursive: true, force: true }); } catch { /* fichier ouvert : l'ancien reste, la copie est faite */ } }
    moveProjectDir(db, p.dir, to);
    if (path.resolve(getSetting(db, 'salons.test', '') || '.').toLowerCase() === path.resolve(p.dir).toLowerCase()) setSetting(db, 'salons.test', to);
    moved.push({ from: p.dir, to });
  }
  try { if (fs.existsSync(oldRoot()) && !fs.readdirSync(oldRoot()).length) fs.rmdirSync(oldRoot()); } catch { /* pas vide */ }
  return moved;
}
const safe = (n) => String(n || '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 60) || 'Salon';

// Un salon est un dépôt git (vide, sans commit) : c'est ce qui permet à OpenCode d'annuler ce que le bot a fait dans ses fichiers,
// terminal compris (« Revenir ici »). Sans git sur la machine : le salon marche, sans annulation possible.
export function gitInit(dir) {
  try { if (!fs.existsSync(path.join(dir, '.git'))) spawnSync('git', ['init', '-q'], { cwd: dir, windowsHide: true, timeout: 15000 }); } catch { /* git absent */ }
  return fs.existsSync(path.join(dir, '.git'));
}
export function newSalon(db, { name, bots } = {}) {
  const list = [...new Set((Array.isArray(bots) ? bots : [bots]).map((b) => String(b || '').trim()).filter(Boolean))];
  if (!list.length) throw new Error('Un salon commence avec au moins un bot.');
  const base = safe(name); fs.mkdirSync(salonsRoot(), { recursive: true });
  let dir = path.join(salonsRoot(), base); let i = 2;
  while (fs.existsSync(dir)) dir = path.join(salonsRoot(), `${base} ${i++}`);
  fs.mkdirSync(dir, { recursive: true }); gitInit(dir);
  patchProject(db, dir, { name: path.basename(dir), touch: true });
  for (const b of list) patchProject(db, dir, { addBot: b });
  return { dir, name: path.basename(dir) };
}
// le salon Test : toujours là, avec l'assistant ; recréé s'il a disparu
export function testSalon(db) {
  const moved = migrateSalons(db);
  const dir = path.join(salonsRoot(), 'Test');
  const fresh = !fs.existsSync(dir); fs.mkdirSync(dir, { recursive: true });
  // tous les salons de PAIZ deviennent des dépôts git (annulation possible), y compris ceux nés avant cette règle
  try { for (const d of fs.readdirSync(salonsRoot(), { withFileTypes: true })) if (d.isDirectory()) gitInit(path.join(salonsRoot(), d.name)); } catch { /* dossier absent */ }
  const known = listProjects(db).projects.find((p) => path.resolve(p.dir).toLowerCase() === dir.toLowerCase());
  if (fresh || !known) { patchProject(db, dir, { name: 'Test', touch: !known }); patchProject(db, dir, { addBot: 'assistant' }); }
  if (!getSetting(db, 'salons.test')) setSetting(db, 'salons.test', dir);
  return { dir, name: 'Test', moved };
}
