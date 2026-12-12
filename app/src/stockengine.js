import os from 'node:os';
// Moteur llama.cpp officiel récent (llama-server). Depuis le 11/12/2026 c'est le moteur PAR DÉFAUT de PAIZ (réglage engine.backend :
// « officiel », ou « weightstream » pour revenir à notre moteur ws_npc_server). Mesures (engine/Docs/BOOST_2026-12.md, Gemma 4 26B,
// RTX 3060, machine chargée) : en lecture directe du disque (`-lm mmap` + LLAMA_MOE_CACHE_DIRECT_IO=1) il prend aussi peu de RAM que
// notre moteur (3-4 Go), génère aussi vite ou plus vite, avec 2-3 Go de VRAM de moins. JAMAIS avec ses réglages par défaut sous
// Windows : il épingle alors en RAM jusqu'à la moitié de la mémoire (machine à 1,8 Go libres, probable cause d'un plantage du PC).
// Reprise d'une réponse coupée, conversations gardées et vitesse : refaites par PAIZ au-dessus de ce moteur (proxy.js « officialStream »,
// slotstate.js, setEngineGear : redémarrage éclair). Inkling 2 (`inkling2_loop`) garde ses réglages mesurés à part (ci-dessous).
// Réglages mesurés le 25/11/2026 sur Inkling 2 Mini (Q4, 16,6 Go ; RTX 3060 12 Go ; 32 Go de RAM ; modèle sur NVMe) :
//  - `--cpu-moe` : les experts (97 % du modèle) restent en RAM, mappés depuis le SSD (pages récupérables par Windows) ;
//  - `--no-op-offload` : sans lui, llama.cpp réserve ≈ 7 Go de VRAM de calcul pour envoyer les experts au GPU ; avec, la VRAM tombe de
//    ≈ 10 Go à ≈ 3,3 Go pour la même vitesse de génération (≈ 7 tok/s) ; coût : le prompt se lit au processeur (≈ 18 tok/s) ;
//  - plafond dur de RAM (ws_run_capped) : sans plafond 7 tok/s (16,5 Go de pages mappées) ; 8 Go ≈ 4 tok/s ; 4 Go ≈ 3,5 tok/s.
//    ATTENTION : c'est un plafond du working set du processus. Windows garde les pages retirées dans son cache de fichiers (68 Mo lus
//    sur le SSD pendant toute une génération à 4 Go, mesuré) : le ralentissement vient des défauts de page, pas du SSD, et la RAM de la
//    machine n'est pas libérée tant qu'aucun autre programme ne la réclame (le cache est alors rendu). Ce n'est PAS une machine à 4 Go.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { getSetting } from './db.js';
import { findEngineDir } from './enginedir.js';
import { readGgufHeader } from './detect.js';

export const STOCK_ARCHS = ['inkling2_loop']; // réglages Inkling (mesurés le 25/11) ; // réglage engine.stockArchs (liste séparée par des virgules) pour en ajouter

export function stockConfig(db) {
  const engineDir = process.env.WS_HOME || getSetting(db, 'engine.dir', null) || findEngineDir() || 'D:\\005-GIT\\PAIZ\\engine';
  const dir = process.env.WS_STOCK_HOME || getSetting(db, 'engine.stockDir', null) || path.join(engineDir, 'stock-llama');
  return {
    dir,
    exe: path.join(dir, process.platform === 'win32' ? 'llama-server.exe' : 'llama-server'),
    capExe: path.join(engineDir, 'build-llama', 'bin', 'ws_run_capped.exe'),
    reasoning: String(getSetting(db, 'engine.stockReasoning', 'off')) === 'on', // Inkling réfléchit très longuement : coupé par défaut
  };
}

/** Moteur par défaut : notre compilation de llama.cpp officiel (engine\llama-official, scripts\build-llama-official.ps1, avec nos ajouts) ;
 *  à défaut, le llama.cpp téléchargé du moteur secondaire (sans nos ajouts : le préchargement du fichier entier reste). */
export function officialConfig(db) {
  const c = stockConfig(db);
  const engineDir = process.env.WS_HOME || getSetting(db, 'engine.dir', null) || findEngineDir() || 'D:\\005-GIT\\PAIZ\\engine';
  const dir = process.env.WS_OFFICIAL_HOME || getSetting(db, 'engine.officialDir', null) || path.join(engineDir, 'llama-official');
  const exe = path.join(dir, process.platform === 'win32' ? 'llama-server.exe' : 'llama-server');
  return fs.existsSync(exe) ? { ...c, dir, exe, patched: true } : { ...c, patched: false };
}

/** Architecture Inkling (réglages à part) ? (architecture lue dans l'en-tête GGUF) */
export async function isStockModel(db, absPath) {
  let arch = null;
  try { arch = (await readGgufHeader(absPath))?.arch || null; } catch { /* fichier illisible */ }
  if (!arch) return false;
  const extra = String(getSetting(db, 'engine.stockArchs', '')).split(',').map((s) => s.trim()).filter(Boolean);
  return [...STOCK_ARCHS, ...extra].includes(arch);
}

/** Moteur choisi : 'officiel' (défaut) ou 'weightstream' (réglage engine.backend). */
export const backendChoice = (db) => (String(getSetting(db, 'engine.backend', 'officiel')).toLowerCase().startsWith('w') ? 'weightstream' : 'officiel');

// Modes de PAIZ sur le moteur officiel : taille du cache d'experts en VRAM (--moe-cache-mib) et taille des paquets de lecture du prompt
// (-b/-ub : plus gros = prompt plus rapide, mais tampon de VRAM plus gros, réservé en permanence). Les experts restent sur le SSD / dans
// le cache de fichiers de Windows (lecture directe) : la RAM prise reste ≈ 3-4 Go quel que soit le mode.
// Mesuré (Gemma 4 26B, lecture directe, machine chargée) : cache 1,5 Go → 3,7 tok/s, VRAM +4,8 Go ; 4 Go → 9,6 tok/s, +7,3 Go.
export const OFFICIAL_TIERS = {
  eco: { cacheMib: 512, ub: 512 },
  cpu: { cacheMib: 512, ub: 512 },
  discret: { cacheMib: 700, ub: 512 },
  leger: { cacheMib: 1500, ub: 2048 },
  ram8: { cacheMib: 1500, ub: 2048 },
  normal: { cacheMib: 2500, ub: 2048 },
  partage: { cacheMib: 2500, ub: 2048 },
  paliers: { cacheMib: 2500, ub: 2048 },
  fond: { cacheMib: 1500, ub: 2048 },
  extralight: { cacheMib: 3000, ub: 2048 },
  dialogue: { cacheMib: 4000, ub: 2048 },
  vif: { cacheMib: 5000, ub: 2048 },
  confort: { cacheMib: 5120, ub: 2048 },
  tache: { cacheMib: 7000, ub: 2048 },
  rapide: { cacheMib: 7000, ub: 4096 },
};
export const officialPlan = (profile) => {
  const t = OFFICIAL_TIERS[profile] || OFFICIAL_TIERS.normal;
  return { tier: profile in OFFICIAL_TIERS ? profile : 'normal', ...t, capMib: 0, label: `cache d'experts ${(t.cacheMib / 1024).toFixed(1).replace('.', ',')} Go en VRAM, lecture directe du disque` };
};
// Lecture directe des experts (pas de projection du fichier en RAM, pas d'épinglage) : obligatoire, voir plus haut.
// LLAMA_NO_PREFETCH : notre ajout à llama.cpp (sans effet sur un llama.cpp non modifié) : pas de préchargement du fichier entier au démarrage.
export const OFFICIAL_ENV = { LLAMA_MOE_CACHE_DIRECT_IO: '1', LLAMA_NO_PREFETCH: '1' };
// Étage RAM du cache d'experts (notre patch de llama.cpp, Docs/BOOST_2026-12.md §10) : les experts déjà lus restent en RAM, dans une
// limite fixe ; sous le plancher de RAM libre de la machine (3 Go) l'étage rend de la place tout seul. Taille par mode, bornée par la RAM
// libre au lancement. Exclusif (pas de doublon VRAM/RAM) pour les modèles bien plus gros que VRAM + RAM : mesuré meilleur sur Qwen 48 Go, moins bon sur Gemma.
export const RAM_TIER_FLOOR_MIB = 3072;
const TIER_MAX = { eco: 0, cpu: 0, discret: 0, leger: 1500, normal: 3000, extralight: 4000, dialogue: 8000, vif: 8000, ram8: 8000,
  confort: 10000, partage: 8000, paliers: 12000, tache: 12000, fond: 16000, rapide: 16000 };
export function officialRamTier(db, profile, cacheMib, freeMib = Math.round(os.freemem() / 1048576), modelMib = 0) {
  const set = getSetting(db, 'engine.ramTierMib', 'auto');
  let mib = set === 'auto' || set == null ? (TIER_MAX[profile] ?? 4000) : Math.max(0, Number(set) || 0);
  // le moteur lui-même prend ≈ 3,5 Go ; on laisse le plancher + 1 Go de marge à la machine
  mib = Math.max(0, Math.min(mib, Math.floor((freeMib - 3500 - RAM_TIER_FLOOR_MIB - 1024) / 500) * 500));
  if (mib < 500) return { mib: 0, exclusive: false, env: {}, args: [] };
  // Par défaut (engine.expertRam = 'cpu') : la RAM sert au processeur, qui calcule lui-même les experts qu'il a déjà en RAM
  // (BOOST_2026-12.md §11 bis : Qwen x3 au 3e tour avec 8 Go, Gemma égal ou mieux que l'étage avec moins de RAM).
  // 'tier' : ancien étage RAM entre le disque et la VRAM (texte identique à la version tout-carte).
  if (getSetting(db, 'engine.expertRam', 'cpu') !== 'tier') {
    return { mib, cpu: true, exclusive: false, args: ['--moe-cache-cpu-share', '0.5'],
      env: { LLAMA_MOE_CPU_RAM_MIB: String(mib), LLAMA_MOE_CPU_RESIDENT: '1', LLAMA_MOE_RAM_FLOOR_MIB: String(RAM_TIER_FLOOR_MIB) } };
  }
  // exclusif seulement pour un modèle bien plus gros que VRAM + RAM réunies (Qwen 48 Go : gagnant ; Gemma 16 Go : l'inclusif gagne)
  const exclusive = mib > cacheMib && modelMib > 2 * (mib + cacheMib);
  return { mib, exclusive, args: [], env: { LLAMA_MOE_RAM_MIB: String(mib), LLAMA_MOE_RAM_EXCLUSIVE: exclusive ? '1' : '0', LLAMA_MOE_RAM_FLOOR_MIB: String(RAM_TIER_FLOOR_MIB) } };
}
// Vitesse (1 à 6) sur ce moteur : taille du cache d'experts en VRAM, appliquée par un redémarrage éclair (conversations gardées, voir slotstate.js).
export const OFFICIAL_GEARS = { 1: 512, 2: 1500, 3: 2500, 4: 4000, 5: 5000, 6: 7000 };
export function officialArgs(db, { model, port, ctx, slots, profile, gear = 0, slotDir = null, cacheRam = 1024 }) {
  const c = officialConfig(db); const p = officialPlan(profile);
  const cacheMib = OFFICIAL_GEARS[gear] || p.cacheMib;
  const a = ['-m', model, '--host', '127.0.0.1', '--port', String(port), '-c', String(ctx), '-np', String(slots || 1), '-ngl', '99',
    '-cmoe', '-lm', 'mmap', '--moe-cache-mib', String(cacheMib), '-b', String(p.ub), '-ub', String(p.ub), '--no-webui',
    // cache de conversations en RAM plafonné (llama.cpp prend 8 Go par défaut : contraire à la sobriété)
    '--cache-ram', String(cacheRam), '--metrics'];
  if (slotDir) a.push('--slot-save-path', slotDir);
  if (!c.reasoning) a.push('--reasoning-budget', '0');
  return a;
}

/** Garde-fou : RAM disponible de la machine en dessous de laquelle PAIZ arrête le moteur (réglage engine.ramGuardMib, 0 = désactivé). */
export const ramGuardMib = (db) => Math.max(0, Number(getSetting(db, 'engine.ramGuardMib', 2048)) || 0);

// Les modes de PAIZ gardent leurs noms ; sur ce moteur ils se traduisent en plafond de RAM (la VRAM reste basse dans tous les cas).
export const STOCK_TIERS = {
  sobre: { capMib: 4096, label: 'RAM plafonnée à 4 Go', tps: 3.5 },
  equilibre: { capMib: 8192, label: 'RAM plafonnée à 8 Go', tps: 4 },
  libre: { capMib: 0, label: 'RAM libre (le fichier se mappe en entier)', tps: 7 },
};
const TIER_OF = {
  eco: 'sobre', leger: 'sobre', dialogue: 'sobre', discret: 'sobre', cpu: 'sobre',
  normal: 'equilibre', partage: 'equilibre', paliers: 'equilibre',
  confort: 'libre', ram8: 'libre', vif: 'libre', rapide: 'libre', tache: 'libre', fond: 'libre',
};
export const stockTier = (profile) => TIER_OF[profile] || 'equilibre';
export const stockPlan = (profile) => ({ tier: stockTier(profile), ...STOCK_TIERS[stockTier(profile)] });

export function stockArgs(db, { model, port, ctx, slots }) {
  const c = stockConfig(db);
  const a = ['-m', model, '--host', '127.0.0.1', '--port', String(port), '-c', String(ctx), '-np', String(slots || 1), '-ngl', '99', '--cpu-moe', '--no-op-offload'];
  if (!c.reasoning) a.push('--reasoning-budget', '0', '--reasoning-effort', 'minimal');
  return a;
}

/** Arrête un moteur lancé par PAIZ avec tous ses enfants (ws_run_capped ne tue pas son enfant). */
export function killTree(proc) {
  if (!proc || !proc.pid || proc.exitCode !== null) return;
  if (process.platform === 'win32') { try { spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, timeout: 10000 }); } catch { /* déjà arrêté */ } }
  else { try { proc.kill(); } catch { /* déjà arrêté */ } }
}

export const stockMissingMessage = (c) => `Ce modèle a besoin du moteur llama.cpp officiel (moteur secondaire), introuvable : ${c.exe}. Installe-le avec engine\\scripts\\fetch-stock-llama.ps1 (dépôt PAIZ), ou indique son dossier dans le réglage engine.stockDir.`;
