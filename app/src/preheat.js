// Pré-chauffe : UN seul projet à la fois peut demander que PAIZ prépare la discussion d'avance (service OpenCode lancé et modèle chargé,
// maintenant puis à chaque démarrage de PAIZ). L'activer sur un projet la retire de l'autre ; la couper (accueil ou discussion) fait la même chose.
// Le chargement au démarrage réutilise le réglage existant engine.autoload (dernier modèle utilisé).
import { getSetting, setSetting } from './db.js';

const KEY = 'work.preheat';
export function getPreheat(db) {
  try { const o = JSON.parse(getSetting(db, KEY, 'null')); return o && typeof o.dir === 'string' && o.dir ? { dir: o.dir, at: o.at || null } : null; } catch { return null; }
}
// dir = dossier du projet, ou '' / null pour couper. Renvoie l'état et l'ancien projet (pour le message à l'utilisateur).
export function setPreheat(db, dir) {
  const before = getPreheat(db); const d = String(dir || '').trim();
  if (d) { setSetting(db, KEY, JSON.stringify({ dir: d, at: new Date().toISOString() })); setSetting(db, 'engine.autoload', 1); }
  else { setSetting(db, KEY, 'null'); setSetting(db, 'engine.autoload', 0); }
  return { preheat: getPreheat(db), previous: before };
}
