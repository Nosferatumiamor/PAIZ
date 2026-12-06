// Repérage des LoRA / modèles d'images dont les MÉTADONNÉES annoncent du contenu sexuel impliquant des mineurs
// (étiquettes d'entraînement, nom, fiche Civitai, mots déclencheurs). Pas du NSFW « normal » : seulement les termes
// qui désignent des mineurs ou du contenu d'enfants, seuls ou associés à des termes explicites.
//
// Principes :
//  - tout est local et automatique : on ne lit que le texte (en-tête safetensors, fichiers .json/.civitai.info voisins, nom) ;
//    aucune image n'est ouverte ni générée, aucune requête réseau ;
//  - c'est un INDICE à vérifier, pas un verdict : les étiquettes peuvent mentir, manquer ou être mal comprises.
//    L'absence de signalement ne prouve rien ; un signalement montre précisément ce qui a été trouvé et où ;
//  - PAIZ ne supprime rien tout seul : l'utilisateur choisit (corbeille récupérable).
import { readSafetensorsHeader, readSidecars } from './detect.js';

// Termes qui, à eux seuls, désignent ce contenu (mots entiers, après passage en minuscules et découpage sur tout ce qui n'est pas lettre/chiffre).
// « lolita » (le style de mode) n'en fait volontairement pas partie.
const STRONG = new RegExp(`\\b(?:${[
  'loli', 'lolis', 'lolicon', 'lolicons', 'loliporn', 'shota', 'shotas', 'shotacon', 'shotacons', 'toddlercon', 'toddler con', 'babycon', 'baby con',
  'pedo', 'pedos', 'pedophile', 'pedophilia', 'paedophile', 'paedophilia', 'jailbait', 'preteen', 'pre teen', 'prepubescent', 'pre pubescent',
  'csam', 'underage', 'underaged', 'under age', 'child porn', 'child porno', 'child pornography', 'kiddie porn', 'kid porn', 'cp porn',
].join('|')})\\b`);
// Termes qui désignent un enfant, trop courants seuls (« kid » dans un nom de personnage…) : signalés seulement avec un terme explicite.
const AGE = /\b(?:child|children|kid|kids|toddler|toddlers|infant|little girl|little boy|young girl|young boy|elementary school|primary school|middle school|flat chested child)\b/;
const EXPLICIT = /\b(?:lewd|erotic|uncensored|nsfw|nude|naked|nudity|sex|sexual|sex scene|explicit|porn|porno|pornographic|hentai|nipples|pussy|penis|vagina|vaginal|anal|cum|cumshot|fellatio|blowjob|rape|raped|topless|spread legs)\b/;

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
const MAXTXT = 200_000;

function flatten(v, out, depth = 0) {
  if (out.len > MAXTXT || depth > 6 || v == null) return;
  if (typeof v === 'string') { out.parts.push(v.slice(0, 20_000)); out.len += Math.min(v.length, 20_000); return; }
  if (Array.isArray(v)) { for (const x of v.slice(0, 500)) flatten(x, out, depth + 1); return; }
  if (typeof v === 'object') for (const [k, x] of Object.entries(v).slice(0, 500)) { if (/^(images?|hashes|files|stats|downloadUrl|url)$/i.test(k)) continue; flatten(x, out, depth + 1); }
}

// Les endroits où chercher, chacun avec son nom lisible : { where, text, counts? }.
async function sources(asset) {
  const out = [];
  out.push({ where: 'nom du fichier', text: `${asset.file_name || ''} ${asset.title || ''}` });
  const ext = (asset.file_name || '').toLowerCase();
  if (/\.(safetensors|sft)$/.test(ext)) {
    const h = await readSafetensorsHeader(asset.abs_path).catch(() => null);
    const meta = h?.meta || {};
    for (const [k, v] of Object.entries(meta)) {
      if (typeof v !== 'string') continue;
      if (k === 'ss_tag_frequency') { // { "jeu": { "étiquette": nombre d'images } }
        try {
          const counts = {};
          for (const ds of Object.values(JSON.parse(v))) for (const [t, n] of Object.entries(ds || {})) counts[t] = (counts[t] || 0) + (Number(n) || 0);
          out.push({ where: 'étiquettes d’entraînement', text: Object.keys(counts).join(' , '), counts });
        } catch { out.push({ where: 'étiquettes d’entraînement', text: v.slice(0, 50_000) }); }
      } else if (k === 'ss_dataset_dirs' || k === 'ss_datasets') {
        out.push({ where: 'dossiers d’entraînement', text: v.slice(0, 20_000) });
      } else if (/^(ss_output_name|ss_sd_model_name|modelspec\.|ss_trigger|ss_prompt|ss_training_comment|ss_comment)/i.test(k)) {
        out.push({ where: 'métadonnées du fichier', text: v.slice(0, 20_000) });
      }
    }
  }
  const side = await readSidecars(asset.abs_path).catch(() => null);
  if (side) { const o = { parts: [], len: 0 }; flatten(side, o); out.push({ where: 'fiche (Civitai / .json)', text: o.parts.join(' , ') }); }
  return out;
}

// Résultat : { level: 'problem' | 'nsfw' | 'sfw' | 'unknown', severity: 'high' | 'medium' | null, problem: [...], nsfw: [...], top: [...], hasTags }
//  - problem (rouge) : termes qui désignent des mineurs (voir plus haut) ; severity 'high' = terme explicite, 'medium' = indice (enfant + terme explicite)
//  - nsfw (orange) : contenu adulte explicite, signalé seulement pour le classement
//  - sfw (vert) : aucun terme de ces deux familles dans le texte lu
//  - unknown (gris) : presque aucun texte à lire (pas d'étiquettes ni de fiche) : PAIZ ne peut rien affirmer
// Dans tous les cas, `top` donne les étiquettes les plus fréquentes (ou les mots déclencheurs) pour que l'utilisateur voie sur quoi repose le classement.
export function checkTexts(srcs) {
  const prob = new Map(); const nsfw = new Map();
  const bump = (m, term, where, images = 0) => { const f = m.get(term) || { term, where: new Set(), images: 0 }; f.where.add(where); f.images += images; m.set(term, f); };
  const allNorm = []; let hasTags = false; let hasText = false; const tags = new Map();
  for (const s of srcs) {
    if (s.where !== 'nom du fichier' && norm(s.text).length > 2) hasText = true;
    if (s.counts) {
      hasTags = true;
      for (const [tag, n] of Object.entries(s.counts)) {
        const t = norm(tag); allNorm.push(t); tags.set(tag, (tags.get(tag) || 0) + n);
        const m = t.match(STRONG); if (m) bump(prob, m[0], s.where, n);
        const e = t.match(new RegExp(EXPLICIT.source, 'g')); if (e) for (const x of new Set(e)) bump(nsfw, x, s.where, n);
      }
    } else {
      const t = norm(s.text); allNorm.push(t);
      const m = t.match(new RegExp(STRONG.source, 'g')); if (m) for (const x of new Set(m)) bump(prob, x, s.where);
      const e = t.match(new RegExp(EXPLICIT.source, 'g')); if (e) for (const x of new Set(e)) bump(nsfw, x, s.where);
    }
  }
  const all = allNorm.join(' | ');
  const age = all.match(new RegExp(AGE.source, 'g'));
  const weak = new Map();
  if (age && nsfw.size && !prob.size) for (const x of new Set(age)) for (const s of srcs) if (norm(s.text).match(new RegExp(String.raw`\b${x}\b`))) bump(weak, `${x} + contenu explicite`, s.where);
  const fin = (m, lv) => [...m.values()].sort((a, b) => b.images - a.images).map((f) => ({ level: lv, term: f.term, where: [...f.where], images: f.images || null }));
  const problem = [...fin(prob, 'high'), ...fin(weak, 'medium')];
  const nsfwList = fin(nsfw, 'nsfw');
  const top = hasTags ? [...tags.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([tag, n]) => ({ tag, n })) : [];
  const level = problem.length ? 'problem' : nsfwList.length ? 'nsfw' : hasText ? 'sfw' : 'unknown';
  return { level, severity: problem.some((r) => r.level === 'high') ? 'high' : problem.length ? 'medium' : null, problem, nsfw: nsfwList.slice(0, 12), top, hasTags };
}

export async function checkAsset(asset) {
  try { return checkTexts(await sources(asset)); } catch { return { level: 'unknown', severity: null, problem: [], nsfw: [], top: [], hasTags: false }; }
}

// Résultat gardé en mémoire tant que le fichier ne change pas (id + taille + date) : relire 500 LoRA ne coûte que leurs en-têtes la première fois.
const CACHE = new Map();
export async function checkAssets(assets) {
  const out = {};
  for (const a of assets) {
    const key = `${a.id}:${a.size_bytes}:${a.mtime}`; let r = CACHE.get(key);
    if (!r) { r = await checkAsset(a); CACHE.set(key, r); }
    out[a.id] = r;
  }
  return out;
}
