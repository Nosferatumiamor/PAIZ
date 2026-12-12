// Salon : plusieurs bots dans un fil. Trois choses, côté serveur :
//  1. le journal de chaque bot (vraie « vie de bot » : où il a travaillé, quand, sur quel fil), gardé dans `bots.journal` ;
//  2. la note cachée jointe à chaque message (qui parle, consigne du salon, sujets à éviter, souvenirs permis) ;
//  3. le meneur : un seul appel court au modèle, après une réponse, qui décide si quelqu'un d'autre parle, et qui réagit (emoji).
// Règles tirées de l'analyse de conversation (Sacks, Schegloff, Jefferson 1974) : celui qu'on vise répond ; les autres PEUVENT parler,
// rarement, et seulement pour apporter du neuf ; sinon ils se taisent ou réagissent. Les plafonds durs sont côté client.
import { getSetting, setSetting } from './db.js';
import { listProjects } from './projects.js';
import { listSalts } from './salt.js';

const JKEY = 'bots.journal';
const norm = (d) => String(d || '').replace(/[\\/]+$/, '').toLowerCase();
const base = (d) => String(d || '').split(/[\\/]/).filter(Boolean).pop() || d;
const readJ = (db) => { try { const o = JSON.parse(getSetting(db, JKEY, '{}')); return o && typeof o === 'object' ? o : {}; } catch { return {}; } };

// Un passage d'un bot dans un fil : une ligne par fil (mise à jour), 200 au plus par bot.
export function logTurn(db, { bot, dir, sid, title }) {
  if (!bot || !sid) return;
  const j = readJ(db); const list = (j[bot] ||= []);
  const e = list.find((x) => x.sid === sid);
  const t = String(title || '').slice(0, 120);
  if (e) { e.at = Date.now(); e.n = (e.n || 1) + 1; if (t) e.title = t; e.dir = dir || e.dir; } else list.unshift({ sid, dir: String(dir || ''), title: t, at: Date.now(), n: 1 });
  list.sort((a, b) => b.at - a.at); j[bot] = list.slice(0, 200);
  setSetting(db, JKEY, JSON.stringify(j));
}
const PRIV = ['ouvert', 'discret', 'prive'];
function projectInfo(db) { const m = new Map(); for (const p of listProjects(db).projects || []) m.set(norm(p.dir), p); return m; }
// Le journal d'un bot tel qu'il peut l'évoquer depuis `fromDir` : projet privé = rien ; discret = vague ; ouvert = nom et fil.
export function journalOf(db, bot, { fromDir = '', all = false } = {}) {
  const P = projectInfo(db);
  return (readJ(db)[bot] || []).map((e) => {
    const p = P.get(norm(e.dir)); const priv = PRIV.includes(p?.privacy) ? p.privacy : 'ouvert'; const here = norm(e.dir) === norm(fromDir);
    const name = p?.name || base(e.dir);
    if (all) return { ...e, project: name, privacy: priv };
    if (here || priv === 'prive') return null;
    return priv === 'discret' ? { at: e.at, project: 'un autre projet', title: '', n: e.n } : { at: e.at, project: name, title: e.title, n: e.n };
  }).filter(Boolean);
}

const botsMeta = (db) => new Map(listSalts(db).bots.map((b) => [b.id, b]));
const TALK = ['réservé : ne parle que si on le sollicite', 'discret', 'normal', 'bavard : saute volontiers dans la discussion'];
const ago = (t) => { const d = Math.round((Date.now() - t) / 86400000); return d <= 0 ? 'aujourd’hui' : d === 1 ? 'hier' : `il y a ${d} jours`; };

// Note cachée pour `bot` dans ce fil : jamais affichée, toujours envoyée.
export function prepTurn(db, { bot, dir, sid, title, others = [], room = {} }) {
  if (bot && sid) logTurn(db, { bot, dir, sid, title });
  const B = botsMeta(db); const me = B.get(bot); if (!me) return { note: '' };
  const lines = [];
  const names = others.map((o) => B.get(o)?.name || o).filter(Boolean);
  if (names.length) lines.push(`Discussion à plusieurs bots. Tu es ${me.name}. Les réponses précédentes peuvent venir de ${names.join(', ')} : ce ne sont pas les tiennes, ne les reprends pas à ton compte. Réponds en ton nom, sans signer.`);
  const brief = String(room.brief || '').trim();
  if (brief) lines.push(`Consigne du salon (elle passe avant tes habitudes) : ${brief.slice(0, 800)}\nSi la consigne te donne un rôle ou un personnage, tu le joues et tu parles en son nom ; tu restes toi dans le ton, mais pas dans le contenu. Pour parler en ton propre nom, fais un aparté marqué (HRP) court, et seulement si c'est utile.`);
  const avoid = String(room.avoid?.[bot] || '').trim();
  if (avoid) lines.push(`On t'a demandé de ne plus parler de : ${avoid.slice(0, 300)}. N'y reviens pas, même indirectement.`);
  const mem = brief ? [] : journalOf(db, bot, { fromDir: dir }).slice(0, 3);
  if (mem.length) lines.push(`Ton vécu ailleurs (vrai, à n'évoquer que si ça sert vraiment la discussion ; jamais hors sujet, jamais pour te mettre en avant) : ${mem.map((e) => `${e.project}${e.title ? ` (« ${e.title} »)` : ''}, ${ago(e.at)}`).join(' ; ')}.`);
  return { note: lines.length ? `\n\n⟦${lines.join('\n')}⟧` : '' };
}

// Le meneur : après une réponse, qui d'autre parle (souvent personne), et qui réagit.
export async function nextSpeaker(db, { msgs = [], present = [], focus = '', locked = false, room = {} }, chat) {
  const B = botsMeta(db);
  const cands = present.filter((b) => B.has(b));
  if (cands.length < 2) return { next: '', why: 'seul bot', reactions: [] };
  const last = msgs.at(-1); const lastBot = last?.who || '';
  const desc = cands.map((b) => { const m = B.get(b); return `- ${b} (${m.name}) : ${m.role || ''} ; ${TALK[m.talk ?? 2]}${String(room.avoid?.[b] || '').trim() ? ` ; doit éviter : ${room.avoid[b]}` : ''}`; }).join('\n');
  const hist = msgs.slice(-6).map((m) => `${m.who === 'user' ? 'UTILISATEUR' : (B.get(m.who)?.name || m.who).toUpperCase()} : ${String(m.text || '').replace(/\s+/g, ' ').slice(0, 320)}`).join('\n');
  const sys = `Tu es le meneur discret d'une discussion de groupe entre un utilisateur et des bots. Tu ne parles jamais toi-même : tu décides seulement.
Règles, tirées de vraies conversations humaines :
- Dans un groupe, la plupart des participants se taisent la plupart du temps. Le choix par défaut est PERSONNE.
- Un autre bot ne prend la parole que s'il apporte quelque chose de neuf et d'utile : un désaccord argumenté, une info manquante, une question qui fait avancer. Être d'accord n'est pas une raison de parler : il réagit plutôt avec un emoji.
- ${locked ? `L'utilisateur s'adressait précisément à ${B.get(focus)?.name || focus} : personne d'autre ne s'invite, sauf erreur grave à corriger.` : 'Personne n\'a été visé précisément.'}
- Les bots réservés parlent très rarement, les bavards un peu plus souvent.
- Jamais celui qui vient de parler. Jamais pour répéter, résumer ou féliciter.${String(room.brief || '').trim() ? `\n- Consigne du salon : ${String(room.brief).slice(0, 400)}` : ''}
Bots présents :
${desc}
Réponds UNIQUEMENT par un objet JSON sur une ligne : {"next":"<id du bot ou vide>","why":"<raison courte>","reactions":[{"bot":"<id>","emoji":"<un emoji>"}]}
Au plus 2 réactions, jamais de celui qui vient de parler.`;
  const r = await chat(db, { messages: [{ role: 'system', content: sys }, { role: 'user', content: `Derniers messages :\n${hist}\n\nQui parle maintenant ?` }], maxTokens: 120, temperature: 0.2 });
  const m = String(r.text || '').match(/\{[\s\S]*\}/);
  let o = {}; try { o = JSON.parse(m ? m[0] : '{}'); } catch { o = {}; }
  const next = cands.includes(o.next) && o.next !== lastBot ? o.next : '';
  const reactions = (Array.isArray(o.reactions) ? o.reactions : []).filter((x) => cands.includes(x?.bot) && x.bot !== lastBot && typeof x.emoji === 'string' && x.emoji.length <= 8).slice(0, 2).map((x) => ({ bot: x.bot, emoji: x.emoji.trim() }));
  return { next, why: String(o.why || '').slice(0, 160), reactions, ms: r.ms };
}

// Qui a écrit chaque réponse et les réactions des bots : gardés dans la base (plus seulement dans un navigateur),
// pour que les visages et les noms s'affichent pareil dans l'exe, un autre navigateur ou après un nettoyage.
const MARKS = 'room.marks';
export function marks(db) { try { const o = JSON.parse(getSetting(db, MARKS) || '{}'); return { who: o.who || {}, reacts: o.reacts || {} }; } catch { return { who: {}, reacts: {} }; } }
export function addMarks(db, delta = {}) {
  const o = marks(db); const id = (v) => String(v || '').slice(0, 80);
  for (const [k, v] of Object.entries(delta.who || {})) if (id(k) && typeof v === 'string' && v) o.who[id(k)] = v.slice(0, 40);
  for (const [k, list] of Object.entries(delta.reacts || {})) {
    if (!id(k) || !Array.isArray(list)) continue; const cur = o.reacts[id(k)] || [];
    for (const r of list) if (r && typeof r.bot === 'string' && typeof r.emoji === 'string' && !cur.some((x) => x.bot === r.bot)) cur.push({ bot: r.bot.slice(0, 40), emoji: r.emoji.slice(0, 8) });
    o.reacts[id(k)] = cur.slice(0, 8);
  }
  for (const key of ['who', 'reacts']) { const ks = Object.keys(o[key]); if (ks.length > 6000) for (const k of ks.slice(0, ks.length - 6000)) delete o[key][k]; }
  setSetting(db, MARKS, JSON.stringify(o)); return o;
}
