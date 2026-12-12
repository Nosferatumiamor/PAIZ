// Salons : un fil de discussion vit toujours dans un salon, et un salon a toujours au moins un bot.
// Un salon créé depuis un bot n'a pas besoin qu'on choisisse un dossier : PAIZ lui en crée un dans ses données
// (DATA_DIR/salons/<nom>). Un salon peut aussi être lié à un dossier existant (projet de code).
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';
import { patchProject, listProjects } from './projects.js';
import { getSetting, setSetting } from './db.js';

export const salonsRoot = () => path.join(DATA_DIR, 'salons');
const safe = (n) => String(n || '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 60) || 'Salon';

export function newSalon(db, { name, bots } = {}) {
  const list = [...new Set((Array.isArray(bots) ? bots : [bots]).map((b) => String(b || '').trim()).filter(Boolean))];
  if (!list.length) throw new Error('Un salon commence avec au moins un bot.');
  const base = safe(name); fs.mkdirSync(salonsRoot(), { recursive: true });
  let dir = path.join(salonsRoot(), base); let i = 2;
  while (fs.existsSync(dir)) dir = path.join(salonsRoot(), `${base} ${i++}`);
  fs.mkdirSync(dir, { recursive: true });
  patchProject(db, dir, { name: path.basename(dir), touch: true });
  for (const b of list) patchProject(db, dir, { addBot: b });
  return { dir, name: path.basename(dir) };
}
// le salon Test : toujours là, avec l'assistant ; recréé s'il a disparu
export function testSalon(db) {
  const dir = path.join(salonsRoot(), 'Test');
  const fresh = !fs.existsSync(dir); fs.mkdirSync(dir, { recursive: true });
  const known = listProjects(db).projects.find((p) => path.resolve(p.dir).toLowerCase() === dir.toLowerCase());
  if (fresh || !known) { patchProject(db, dir, { name: 'Test', touch: !known }); patchProject(db, dir, { addBot: 'assistant' }); }
  if (!getSetting(db, 'salons.test')) setSetting(db, 'salons.test', dir);
  return { dir, name: 'Test' };
}
