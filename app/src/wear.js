// Usure des SSD : lire n'use pas un SSD, écrire si. PAIZ compte donc ce qu'il ÉCRIT lui-même (téléchargements, copies entre disques,
// versions légères) par disque et par jour, et prévient avant les écritures évitables :
//  - un même modèle qui fait des allers-retours entre deux disques (chaque trajet réécrit tout le fichier) ;
//  - un disque qui serait rempli à plus de 90 % (un SSD presque plein écrit davantage en interne et ralentit).
// Les déplacements sur un même disque sont de simples renommages : 0 octet écrit, jamais comptés.
import { getSetting, setSetting } from './db.js';
import { freeSpace, volumeOf } from './util.js';

const KEY = 'wear.writes';             // { "C:": { "2026-12-10": { download: n, move: n, copy: n, quantize: n } } }
const KEEP_DAYS = 400;
// Place libre minimale à garder, en Go et non en pourcentage (88 % d'un disque de 2 To laisse 240 Go, largement assez) :
// 5 % de la taille du disque, mais au moins 20 Go et au plus 50 Go. En dessous, le SSD a moins de place pour répartir
// ses écritures et son cache rapide rétrécit : il s'use plus vite et ralentit.
const GB = 1024 ** 3;
export const minFree = (total) => Math.min(50 * GB, Math.max(20 * GB, 0.05 * total));
export const TRIP_DAYS = 14;            // fenêtre des allers-retours
export const TRIP_WARN = 2;             // à partir de 2 trajets entre disques dans la fenêtre

const load = (db) => { try { return JSON.parse(getSetting(db, KEY, '{}')) || {}; } catch { return {}; } };
const today = () => new Date().toISOString().slice(0, 10);
const vol = (p) => String(volumeOf(p) || '?').toUpperCase();

export function recordWrite(db, targetPath, bytes, kind) {
  if (!bytes || bytes <= 0) return;
  try {
    const all = load(db);
    const v = vol(targetPath); const d = today();
    const days = all[v] || (all[v] = {});
    const row = days[d] || (days[d] = {});
    row[kind] = (row[kind] || 0) + Number(bytes);
    const cut = new Date(Date.now() - KEEP_DAYS * 86400000).toISOString().slice(0, 10);
    for (const k of Object.keys(days)) if (k < cut) delete days[k];
    setSetting(db, KEY, JSON.stringify(all));
  } catch { /* le compteur ne doit jamais faire échouer un transfert */ }
}

// Totaux par disque : 30 derniers jours, depuis le début du suivi, et détail par type.
export function writeSummary(db) {
  const all = load(db);
  const cut30 = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
  return Object.entries(all).map(([volume, days]) => {
    let total = 0; let last30 = 0; const byKind = {}; let since = null;
    for (const [d, row] of Object.entries(days)) {
      if (!since || d < since) since = d;
      for (const [k, n] of Object.entries(row)) { total += n; byKind[k] = (byKind[k] || 0) + n; if (d >= cut30) last30 += n; }
    }
    return { volume, total, last30, byKind, since };
  }).sort((a, b) => b.last30 - a.last30);
}

// Trajets entre DEUX disques d'un modèle dans la fenêtre (les renommages sur un même disque n'écrivent rien et ne comptent pas).
export function crossTrips(db, assetId, days = TRIP_DAYS) {
  const since = new Date(Date.now() - days * 86400000).toISOString();
  const rows = db.prepare("SELECT detail FROM events WHERE type = 'move' AND asset_id = ? AND at >= ?").all(Number(assetId), since);
  return rows.filter((r) => { try { return JSON.parse(r.detail || '{}').mode === 'copy+delete'; } catch { return false; } }).length;
}

// Avertissements avant d'écrire `bytes` sur le disque de `destPath` pour ces modèles. Ne bloque rien : l'utilisateur décide.
export async function writeWarnings(db, { assetIds = [], destPath, bytes = 0, sizeOf = () => 0 }) {
  const out = [];
  if (!bytes) return out; // renommage sur le même disque : rien à écrire
  for (const id of assetIds) {
    const n = crossTrips(db, id);
    if (n >= TRIP_WARN) out.push({ kind: 'trips', assetId: id, trips: n, message: `Ce modèle a déjà changé de disque ${n} fois ces ${TRIP_DAYS} derniers jours (chaque trajet réécrit ${humanGo(sizeOf(id))}). Les SSD s'usent à l'écriture : si tu t'en sers souvent, laisse-le sur le disque rapide.` });
  }
  const sp = await freeSpace(destPath);
  if (sp?.total) {
    const left = sp.free - bytes; const keep = minFree(sp.total);
    if (left < keep) out.push({ kind: 'full', freeAfter: left, keep, message: `Après ce transfert, il ne restera que ${humanGo(Math.max(0, left))} libres sur ${vol(destPath)}. Un SSD presque plein s'use plus vite (il a moins de place pour répartir ses écritures) et ralentit : garde au moins ${humanGo(keep)} libres sur ce disque.` });
  }
  return out;
}

// Remplissage des disques suivis (roots) : un SSD au-delà de 90 % est signalé.
export async function fillLevels(paths) {
  const seen = new Map();
  for (const p of paths) {
    const v = vol(p); if (seen.has(v)) continue;
    const sp = await freeSpace(p); if (!sp?.total) continue;
    const used = 1 - sp.free / sp.total;
    seen.set(v, { volume: v, free: sp.free, total: sp.total, used, keep: minFree(sp.total), full: sp.free < minFree(sp.total) });
  }
  return [...seen.values()];
}

function humanGo(n) { return n ? `${(n / 1024 ** 3).toFixed(1).replace('.', ',')} Go` : 'tout le fichier'; }
