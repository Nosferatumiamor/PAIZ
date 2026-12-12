// Répondre à un message (façon WhatsApp) et discuter à plusieurs bots dans un même fil.
// - « ↩ » sur un message, ou sur un bout de texte sélectionné dedans : un extrait cité s'accroche au-dessus de la zone de saisie.
// - L'extrait part avec le message, en tête, sous forme de citation (« > ») : le modèle sait à quoi on répond.
// - Dans la conversation, la citation s'affiche en encart ; un clic saute au message d'origine.
// - @Nom en tête du message : c'est ce bot qui répond (plusieurs @ = tour de table, chacun son tour).
// - Chaque réponse retient quel bot l'a écrite (stockage local) : dans un fil à plusieurs, son visage et son nom s'affichent.
const QHEAD = '> ↩ ';
const NOTE_RE = /\n*⟦[^⟧]*⟧/g; // notes pour le modèle (qui parle, consigne, souvenirs) : envoyées, jamais affichées

export function parseQuote(text) {
  const t = String(text || '');
  if (!t.startsWith(QHEAD)) return null;
  const lines = t.split('\n'); const who = lines[0].slice(QHEAD.length).trim(); let i = 1; const q = [];
  while (i < lines.length && lines[i].startsWith('>')) { q.push(lines[i].replace(/^>\s?/, '')); i++; }
  return { who, snippet: q.join('\n').replace(/^«\s*|\s*»$/g, ''), rest: lines.slice(i).join('\n').replace(/^\n+/, '') };
}
export const stripNote = (text) => String(text || '').replace(NOTE_RE, '').trimEnd();
export function quoteBlock(who, snippet) {
  const s = String(snippet || '').trim().replace(/\s+\n/g, '\n'); const short = s.length > 400 ? `${s.slice(0, 400)}…` : s;
  return `${QHEAD}${who}\n${short.split('\n').map((l, i, a) => `> ${i === 0 ? '« ' : ''}${l}${i === a.length - 1 ? ' »' : ''}`).join('\n')}\n\n`;
}
// « @Léa @HAL ma question » -> { bots: [lea, hal], text: 'ma question' } ; les noms sont comparés sans accents ni casse
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
export function parseMentions(text, bots) {
  let t = String(text || ''); const found = [];
  for (;;) {
    const m = t.match(/^\s*@([\p{L}\p{N}_-]+)[,:]?\s*/u); if (!m) break;
    const b = bots.find((x) => norm(x.name) === norm(m[1]) || norm(x.id) === norm(m[1])); if (!b) break;
    if (!found.includes(b)) found.push(b); t = t.slice(m[0].length);
  }
  return { bots: found, text: t };
}

// Qui a écrit chaque réponse : { [idMessage]: idBot }. Copie locale ; la base (/api/room/marks) fait foi, voir syncMarks.
let sink = null; // envoie au serveur ce qui vient d'être noté
export function syncMarks(server, send) {
  sink = send;
  const who = { ...(server?.who || {}), ...readMap() }; localStorage.setItem(KEY, JSON.stringify(who));
  let r = {}; try { r = JSON.parse(localStorage.getItem('paiz.reacts') || '{}') || {}; } catch { r = {}; }
  localStorage.setItem('paiz.reacts', JSON.stringify({ ...(server?.reacts || {}), ...r }));
  const sw = server?.who || {}; const missing = Object.fromEntries(Object.entries(readMap()).filter(([k]) => !sw[k])); // ce que seul ce navigateur savait
  const sr = server?.reacts || {}; const missR = Object.fromEntries(Object.entries(r).filter(([k]) => !sr[k]));
  if (Object.keys(missing).length || Object.keys(missR).length) send({ who: missing, reacts: missR });
}
const KEY = 'paiz.msgbot';
const readMap = () => { try { return JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { return {}; } };
export function botOfMsg(id) { return readMap()[id] || ''; }
export function tagMsgs(msgs, sinceMs, bot) { // les réponses écrites depuis l'envoi appartiennent à ce bot
  if (!bot) return false; const map = readMap(); let ch = false; const add = {};
  for (const m of msgs) if (m.role === 'assistant' && !map[m.id] && !String(m.id).startsWith('tmp') && (m.t0 || 0) >= sinceMs - 1500) { map[m.id] = bot; add[m.id] = bot; ch = true; }
  if (ch) sink?.({ who: add });
  if (ch) { const ks = Object.keys(map); if (ks.length > 4000) for (const k of ks.slice(0, ks.length - 4000)) delete map[k]; localStorage.setItem(KEY, JSON.stringify(map)); }
  return ch;
}
export function botsInThread(msgs) { const map = readMap(); return [...new Set(msgs.map((m) => map[m.id]).filter(Boolean))]; }

// Note jointe au message quand plusieurs bots partagent le fil : le modèle sait qui il est et que les autres réponses ne sont pas de lui.
export function multiNote(me, others) {
  if (!others.length) return '';
  return `\n\n⟦Discussion à plusieurs bots. Tu es ${me}. Les réponses précédentes peuvent venir de ${others.join(', ')} : ce ne sont pas les tiennes, ne les reprends pas à ton compte. Réponds en ton nom, sans signer.⟧`;
}
export const turnText = (name, why = '') => `↪ ${name} prend la parole.${why ? `\n\n⟦Le meneur te donne la parole : ${why}. Sois bref, apporte du neuf, ne répète pas ce qui a été dit.⟧` : '\n\n⟦Tour de table : donne ton avis sur ce qui précède, en apportant du neuf.⟧'}`;
export const isTurn = (text) => /^↪ /.test(String(text || ''));
// réactions (emoji) posées par les bots sur un message : { [idMessage]: [{ bot, emoji }] }
const RKEY = 'paiz.reacts';
export function reactsOf(id) { try { return (JSON.parse(localStorage.getItem(RKEY) || '{}') || {})[id] || []; } catch { return []; } }
export function addReacts(id, list) {
  if (!id || !list?.length) return; let o = {}; try { o = JSON.parse(localStorage.getItem(RKEY) || '{}') || {}; } catch { o = {}; }
  const cur = o[id] || []; for (const r of list) if (!cur.some((x) => x.bot === r.bot)) cur.push(r); o[id] = cur.slice(0, 8);
  sink?.({ reacts: { [id]: list } });
  const ks = Object.keys(o); if (ks.length > 3000) for (const k of ks.slice(0, ks.length - 3000)) delete o[k];
  localStorage.setItem(RKEY, JSON.stringify(o));
}
// « arrête de parler de X » : le sujet à éviter, ou ''
export function avoidAsk(text) {
  const m = String(text || '').match(/(?:arr[êe]te|cesse|[ée]vite)\s+de\s+(?:nous\s+|me\s+)?(?:parler|ramener|revenir sur|causer|bassiner avec)\s+(?:de\s+la\s+|de\s+l['’]|du\s+|des\s+|de\s+|avec\s+)?([^.!?\n]{2,60})/i);
  return m ? m[1].trim().replace(/[,;:]+$/, '') : '';
}
