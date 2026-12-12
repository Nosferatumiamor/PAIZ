// Répondre à un message (façon WhatsApp) et discuter à plusieurs bots dans un même fil.
// - « ↩ » sur un message, ou sur un bout de texte sélectionné dedans : un extrait cité s'accroche au-dessus de la zone de saisie.
// - L'extrait part avec le message, en tête, sous forme de citation (« > ») : le modèle sait à quoi on répond.
// - Dans la conversation, la citation s'affiche en encart ; un clic saute au message d'origine.
// - @Nom en tête du message : c'est ce bot qui répond (plusieurs @ = tour de table, chacun son tour).
// - Chaque réponse retient quel bot l'a écrite (stockage local) : dans un fil à plusieurs, son visage et son nom s'affichent.
const QHEAD = '> ↩ ';
const NOTE_RE = /\n*⟦[^⟧]*⟧\s*$/; // note pour le modèle (qui parle, qui a parlé) : envoyée, jamais affichée

export function parseQuote(text) {
  const t = String(text || '');
  if (!t.startsWith(QHEAD)) return null;
  const lines = t.split('\n'); const who = lines[0].slice(QHEAD.length).trim(); let i = 1; const q = [];
  while (i < lines.length && lines[i].startsWith('>')) { q.push(lines[i].replace(/^>\s?/, '')); i++; }
  return { who, snippet: q.join('\n').replace(/^«\s*|\s*»$/g, ''), rest: lines.slice(i).join('\n').replace(/^\n+/, '') };
}
export const stripNote = (text) => String(text || '').replace(NOTE_RE, '');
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

// Qui a écrit chaque réponse : { [idMessage]: idBot }, gardé dans le navigateur.
const KEY = 'paiz.msgbot';
const readMap = () => { try { return JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { return {}; } };
export function botOfMsg(id) { return readMap()[id] || ''; }
export function tagMsgs(msgs, sinceMs, bot) { // les réponses écrites depuis l'envoi appartiennent à ce bot
  if (!bot) return false; const map = readMap(); let ch = false;
  for (const m of msgs) if (m.role === 'assistant' && !map[m.id] && !String(m.id).startsWith('tmp') && (m.t0 || 0) >= sinceMs - 1500) { map[m.id] = bot; ch = true; }
  if (ch) { const ks = Object.keys(map); if (ks.length > 4000) for (const k of ks.slice(0, ks.length - 4000)) delete map[k]; localStorage.setItem(KEY, JSON.stringify(map)); }
  return ch;
}
export function botsInThread(msgs) { const map = readMap(); return [...new Set(msgs.map((m) => map[m.id]).filter(Boolean))]; }

// Note jointe au message quand plusieurs bots partagent le fil : le modèle sait qui il est et que les autres réponses ne sont pas de lui.
export function multiNote(me, others) {
  if (!others.length) return '';
  return `\n\n⟦Discussion à plusieurs bots. Tu es ${me}. Les réponses précédentes peuvent venir de ${others.join(', ')} : ce ne sont pas les tiennes, ne les reprends pas à ton compte. Réponds en ton nom, sans signer.⟧`;
}
export const turnText = (name) => `@${name}, à toi : ton avis sur ce qui vient d’être dit.`;
