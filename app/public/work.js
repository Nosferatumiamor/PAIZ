// Écran « Travail » : sessions OpenCode rangées par dossier, discussion en direct (SSE), contrôles pause / stop / modèle, progression.
// Tout passe par PAIZ : /oc/* = API d'OpenCode (authentification injectée côté serveur), /api/work/* = contrôle du relais et du moteur.
import { modeControlsHtml, wireModeControls, locate } from '/modes.js';
import { initTasksBar } from '/tasksbar.js';
import { askHtml, answerAsk } from '/asks.js';
import { initMemory } from '/memory.js';
import { initHome, switchHtml } from '/home.js';
import { initSaltCard } from '/saltcard.js';
import { getLang, setLang } from '/i18n.js';
import { parseQuote, stripNote, quoteBlock, parseMentions, botOfMsg, tagMsgs, botsInThread, turnText, isTurn, reactsOf, addReacts, avoidAsk, syncMarks } from '/reply.js';
import { mountToolBudget, chooseToolProfile } from '/toolbudget.js';
import { blip, blipSettings, setBlipSettings, VOICES, stopBlips, voiceKeyFor, setVoiceFor } from '/blips.js';
// Une image jointe est ramenée à 1024 px sur son plus grand côté (JPEG) : un modèle de vision la découpe en morceaux,
// plus elle est grande, plus il en a à lire — sur processeur, c'est le gros du temps de l'œil.
const SHRINK_PX = 1024;
function shrink(uri) {
  return new Promise((resolve) => {
    const im = new Image();
    im.onload = () => {
      const k = Math.min(1, SHRINK_PX / Math.max(im.naturalWidth, im.naturalHeight));
      if (k >= 1 && uri.length < 1.5e6) { resolve(uri); return; }
      const c = document.createElement('canvas'); c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k);
      c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
      try { resolve(c.toDataURL('image/jpeg', 0.9)); } catch { resolve(uri); }
    };
    im.onerror = () => resolve(uri);
    im.src = uri;
  });
}
// ---- visage du caractère : 6 jeux de 4 expressions (public/v2/faces), choix gardé par caractère dans ce navigateur
const FACES = [['assistant', 'Le moustachu'], ['leo', 'Léo'], ['lea', 'Léa'], ['hal', 'HAL'], ['blip', 'BLIP'], ['blup', 'BLUP']];
const FACE_LOCKED = {}; // aucun visage imposé : tête, voix et personnalité sont associées à titre indicatif, tout se change
const FACE_DEFAULT = { leo: 'leo', lea: 'lea', hal: 'hal', concis: 'assistant' };
const faceMap = () => { try { return JSON.parse(localStorage.getItem('paiz.faces') || '{}') || {}; } catch { return {}; } };
const faceOf = (id) => {
  if (FACE_LOCKED[id]) return FACE_LOCKED[id];
  const m = faceMap(); if (m[id]) return m[id];
  if (id === 'assistant') { const f = Math.random() < 0.5 ? 'blip' : 'blup'; setFace(id, f); return f; } // tiré au hasard une fois, puis gardé
  return FACE_DEFAULT[id] || 'blip';
};
function setFace(id, f) { try { localStorage.setItem('paiz.faces', JSON.stringify({ ...faceMap(), [id]: f })); } catch { /* stockage indisponible */ } }
let faceExpr = 'normal'; let faceTimer = null;
function paintFace() { const i = document.getElementById('w-face-img'); if (i) i.src = `/v2/faces/${faceOf(S.per?.active || 'assistant')}-${faceExpr}.webp`; }
function mood(expr, ms = 4000) { faceExpr = expr; paintFace(); clearTimeout(faceTimer); faceTimer = setTimeout(() => { faceExpr = 'normal'; paintFace(); }, ms); }
const $ = (s, r = document) => r.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const root = $('#work-body');
if (!root) throw new Error('work: conteneur absent');

async function call(path, method = 'GET', body) {
  const r = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || d.message || `${r.status}`);
  return d;
}
function say(msg, kind = '') {
  const el = document.createElement('div'); el.className = `toast ${kind}`; el.textContent = msg;
  $('#toasts')?.appendChild(el); setTimeout(() => el.remove(), 5000);
}
const copyText = async (t) => { try { await navigator.clipboard.writeText(t); say('Copié.'); } catch { const a = document.createElement('textarea'); a.value = t; document.body.appendChild(a); a.select(); document.execCommand('copy'); a.remove(); say('Copié.'); } };
const mmss = (s) => { s = Math.max(0, Math.round(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const base = (p) => String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;

// Projets (dossiers) connus de l'écran : mémorisés pour apparaître dans la liste même sans session.
const normDir = (d) => String(d || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
const loadProjects = () => { try { const a = JSON.parse(localStorage.getItem('paiz.projects') || '[]'); return Array.isArray(a) ? a.filter((x) => typeof x === 'string') : []; } catch { return []; } };
// Les projets et la corbeille sont gardés dans la base de PAIZ (le navigateur n'en garde qu'une copie de secours) : ils survivent à une réinstallation.
let projLoaded = false;
const syncServer = () => { if (projLoaded) call('/api/work/projects', 'PUT', { projects: S.projects, trash: S.trash }).catch(() => {}); };
const saveProjects = (a) => { try { localStorage.setItem('paiz.projects', JSON.stringify(a)); } catch { /* ignore */ } syncServer(); };
const S = {
  ready: false, sessions: [], cur: null, folder: '', msgs: [], busy: false, execStart: 0, lastOutcome: null,
  st: null, stick: true, es: null, newDir: false,
  projects: loadProjects(), starting: false, startErr: '', startSig: '',
  files: [], timings: [], queue: {}, qOpen: false, hidden: new Set(), ctlSig: '', per: null,
  trash: [], trashOpen: false,
  test: { chat: [], sending: false, max: Number(localStorage.getItem('paiz.bot.max')) || 1200, temp: localStorage.getItem('paiz.bot.temp') != null ? Number(localStorage.getItem('paiz.bot.temp')) : 0.7, sig: '' },
  tabsBy: {}, tab: 'chat', headSig: '',
  meta: new Map(), proj: '', // projet ouvert (dossier) et métadonnées des projets (nom, groupes, fils rangés)
  home: true, // on arrive sur l'écran d'accueil (NEST + projets récents), plus directement sur la discussion
};
// Corbeille des projets : un projet jeté disparaît de la liste (avec ses conversations) mais reste restaurable 7 jours.
// Rien n'est jamais supprimé sur le disque : le dossier du projet n'est pas touché, seules les conversations OpenCode le sont.
const WEEK = 7 * 24 * 3600 * 1000;
const QKEY = 'paiz.queue';
const loadQueue = () => { try { const o = JSON.parse(localStorage.getItem(QKEY) || '{}'); return o && typeof o === 'object' ? o : {}; } catch { return {}; } };
const saveQueue = () => { try { localStorage.setItem(QKEY, JSON.stringify(S.queue)); } catch { /* trop gros : la file reste en mémoire */ } };
S.queue = loadQueue();
const loadTrash = () => { try { const a = JSON.parse(localStorage.getItem('paiz.trash') || '[]'); return Array.isArray(a) ? a.filter((x) => x && typeof x.dir === 'string') : []; } catch { return []; } };
const saveTrash = () => { try { localStorage.setItem('paiz.trash', JSON.stringify(S.trash)); } catch { /* ignore */ } syncServer(); };
S.trash = loadTrash();
const inTrash = (d) => S.trash.some((t) => !t.sid && normDir(t.dir) === normDir(d));
const sessTrashed = (id) => S.trash.some((t) => t.sid === id);
const HKEY = 'paiz.hidden';
const loadHidden = (sid) => { try { return new Set((JSON.parse(localStorage.getItem(HKEY) || '{}')[sid]) || []); } catch { return new Set(); } };
const saveHidden = () => { try { const all = JSON.parse(localStorage.getItem(HKEY) || '{}'); all[S.cur] = [...S.hidden].slice(-300); localStorage.setItem(HKEY, JSON.stringify(all)); } catch { /* ignore */ } };

// ------------------------------------------------------------------ modèle de messages
function fromApi(m) {
  if (m.type === 'user') return { id: m.id, role: 'user', parts: [{ k: 'text', text: m.text || '' }], done: true, nfiles: (m.files || m.payload?.files || []).length };
  if (m.type === 'assistant') {
    const parts = (m.content || []).map((c) => {
      if (c.type === 'text') return { k: 'text', text: c.text };
      if (c.type === 'tool') return { k: 'tool', id: c.id, name: c.name, input: c.state?.input, status: c.state?.status === 'completed' ? 'ok' : c.state?.status === 'error' ? 'err' : 'run', out: c.state?.content?.map((x) => x.text).join('\n') || c.state?.error?.message || '' };
      return null;
    }).filter(Boolean);
    return { id: m.id, role: 'assistant', parts, done: !!m.time?.completed, error: m.error?.message, t0: m.time?.created || 0, t1: m.time?.completed || 0, model: String(m.model?.id || m.modelID || m.model?.modelID || (typeof m.model === 'string' ? m.model : '') || '') };
  }
  return null;
}
async function loadMessages() {
  if (!S.cur) return;
  const id = S.cur;
  const all = []; let cursor = '';
  for (let i = 0; i < 25; i++) {
    const r = await call(`/oc/session/${id}/message?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : '&order=asc'}`);
    all.push(...(r.data || []));
    cursor = r.cursor?.next; if (!cursor || !(r.data || []).length) break;
  }
  if (S.cur !== id) return;
  if (!S.hiddenFor || S.hiddenFor !== id) { S.hidden = loadHidden(id); S.hiddenFor = id; }
  S.msgs = all.map(fromApi).filter(Boolean);
  if (S.pendBot) tagMsgs(S.msgs, S.pendBot.at, S.pendBot.bot);
  S.multi = botsInThread(S.msgs).length > 1; renderCast();
  const idle = [...all].reverse().find((m) => m.type === 'idle');
  S.lastOutcome = idle?.outcome || null;
  renderChat(true);
}
const asst = (id) => S.msgs.find((m) => m.id === id) || (() => { const m = { id, role: 'assistant', parts: [], done: false }; S.msgs.push(m); return m; })();

function onEvent(ev) {
  const d = ev.data || {};
  if (/^session\.(created|renamed|deleted|archived|unarchived|moved)$/.test(ev.type)) { refreshSessions(); return; }
  if (d.sessionID !== S.cur) return;
  switch (ev.type) {
    case 'session.execution.started': S.busy = true; S.execStart = Date.now(); S.lastOutcome = null; renderControls(); break;
    case 'session.execution.succeeded': case 'session.execution.failed': case 'session.execution.interrupted':
      S.busy = false; S.lastOutcome = ev.type.split('.').pop(); mood(S.lastOutcome === 'succeeded' ? 'souriant' : 'mecontent'); renderControls(); loadMessages(); refreshSessions(); renderQueue();
      if (S.lastOutcome === 'succeeded' && (S.queue[S.cur] || []).length) setTimeout(flushQueue, 400);
      else if (S.lastOutcome === 'succeeded') setTimeout(() => meneur(d.sessionID), 900); break;
    case 'session.step.started': { const m = asst(d.assistantMessageID); m.t0 ||= Date.now(); renderChat(); break; }
    case 'session.text.started': { const m = asst(d.assistantMessageID); m.parts.push({ k: 'text', text: '', ord: d.ordinal }); renderChat(); break; }
    case 'session.text.delta': { const m = asst(d.assistantMessageID); let p = m.parts.findLast((x) => x.k === 'text' && x.ord === d.ordinal); if (!p) { p = { k: 'text', text: '', ord: d.ordinal }; m.parts.push(p); } p.text += d.delta; renderChat(); break; }
    case 'session.text.ended': { const m = asst(d.assistantMessageID); const p = m.parts.findLast((x) => x.k === 'text' && x.ord === d.ordinal); if (p && d.text != null) p.text = d.text; renderChat(); break; }
    case 'session.tool.input.started': asst(d.assistantMessageID).parts.push({ k: 'tool', id: d.id, name: d.name, status: 'run', input: null, out: '' }); renderChat(); break;
    case 'session.tool.called': { const t = asst(d.assistantMessageID).parts.find((x) => x.k === 'tool' && x.id === d.id); if (t) t.input = d.input; renderChat(); break; }
    case 'session.tool.success': { const t = asst(d.assistantMessageID).parts.find((x) => x.k === 'tool' && x.id === d.id); if (t) { t.status = 'ok'; t.out = (d.content || []).map((x) => x.text).join('\n'); } renderChat(); break; }
    case 'session.tool.failed': { const t = asst(d.assistantMessageID).parts.find((x) => x.k === 'tool' && x.id === d.id); if (t) { t.status = 'err'; t.out = d.error?.message || ''; } renderChat(); break; }
    case 'session.step.ended': case 'session.step.failed': { const m = asst(d.assistantMessageID); m.done = true; m.t1 ||= Date.now(); if (ev.type.endsWith('failed')) m.error = d.error?.message; renderChat(); break; }
    default: break;
  }
}
function openStream() {
  if (S.es) S.es.close();
  const es = new EventSource('/oc/event');
  es.onmessage = (e) => { try { onEvent(JSON.parse(e.data)); } catch { /* battement de cœur */ } };
  es.onopen = () => { if (S.cur) loadMessages().catch(() => {}); };
  S.es = es;
}

// ------------------------------------------------------------------ rendu
function frame() {
  root.innerHTML = `<div class="w-home" id="w-home"></div><div class="work">
    <aside class="work-side">
      <button class="w-sidefold" id="w-sidefold" title="Rabattre la colonne">«</button>
      <button class="btn primary big hidden" id="w-new">＋ Nouveau projet</button>
      <div id="w-newbox" class="w-newbox hidden"><input class="input" id="w-dir" placeholder="Dossier, ex. D:/005-GIT/mon-projet"><button class="btn" id="w-browse" title="Parcourir les dossiers">📁 Parcourir…</button><button class="btn primary" id="w-dirok">Créer</button></div>
      <div id="w-list" class="w-list"></div>
      <div id="w-trash" class="w-trash"></div>
      <button class="btn ghost w-archbtn" id="w-archbtn" title="Tous les projets et conversations, où ils sont">🗄 Archive</button>
    </aside>
    <section class="work-main">
      <div class="work-head" id="w-head"></div>
      <div class="work-chat-wrap" id="w-wrap"><button class="w-face" id="w-face" title="Caractère du modèle : changer de caractère ou de visage"><img id="w-face-img" alt=""></button><div class="w-rail"><button class="w-railb" id="w-gear" title="Réglages généraux : réponses, moteur, outils, sons">⚙</button><button class="w-railb" id="w-workbtn" title="Work : tâches, to-do, mémoire, outils, jetons">🧰</button></div><div class="w-workpan" id="w-workpan" hidden><div class="w-wph"><b>🧰 Work</b><span class="grow"></span><button class="btn small ghost" id="w-workx" title="Fermer">✕</button></div><div class="w-wpbtns"><button class="btn small w-todo" id="w-todo" title="Bloc-notes du projet : les idées à ne pas oublier">📝 To-do</button><button class="btn small w-todo w-memb" id="w-mem" title="Mémoire : ce que les assistants retiennent du projet et de toi">🧠 Mémoire</button><button class="btn small" id="w-usagebtn" title="Consommation de jetons : local et distant">📊 Jetons</button><button class="btn small w-todo w-tbb" id="w-tbbtn" title="Outils de l'agent : profils d'usage (discussion, code, recherche…) et allègement du prompt">⚖ Outils</button></div><div id="w-tasks" class="w-tasks"></div></div><div class="w-cast" id="w-cast"></div><div class="work-chat" id="w-chat"></div><div class="w-prev hidden" id="w-prev"></div><div class="w-start hidden" id="w-start"></div><div class="w-test hidden" id="w-test"></div><div class="w-hint hidden" id="w-hint">Sélectionne un projet et une session.</div><button class="btn primary w-down hidden" id="w-down">↓ nouveau texte</button></div>
      <div class="w-asks" id="w-asks"></div>
      <div class="w-planbar hidden" id="w-planbar"></div>
      <div class="work-bar" id="w-bar"></div>
      <div class="work-controls" id="w-controls"></div>
      <div class="work-compose"><div class="w-cbox" id="w-drop"><div class="w-reply" id="w-reply" hidden></div><div class="w-at" id="w-at" hidden></div><div class="w-q" id="w-q"></div><div class="w-thumbs" id="w-thumbs"></div><textarea class="input" id="w-text" rows="2" placeholder="Message… (glisse des images ici, ou colle-les)"></textarea><div class="w-cbar"><button class="btn small" id="w-img" title="Joindre des images">🖼 Image</button><button class="btn small" id="w-qtask" title="Mettre ce texte dans la file des tâches du gros modèle local au lieu de le poser dans la discussion">📋 En tâche</button><button class="btn small" id="w-room" title="Salon : ambiance à plusieurs bots, consigne (ex. JDR), sujets à éviter">🎭 Salon</button><button class="btn small" id="w-qplan" title="Faire rédiger un plan par un modèle à partir de cette discussion (il arrive en brouillon dans la barre des tâches)">🗺 Plan</button><input type="file" id="w-file" accept="image/*" multiple hidden><span class="muted small">Entrée = envoyer · Maj+Entrée = nouvelle ligne</span></div></div><button class="btn primary big" id="w-send">Envoyer</button></div>
    </section>
    <div class="care-modal hidden" id="w-del"><div class="care-box"><button class="w-x" id="w-del-x" title="Annuler">✕</button><h2 id="w-del-h"></h2><p class="muted small" id="w-del-p"></p><div class="toolbar" style="justify-content:flex-end;margin-top:16px"><button class="btn big" id="w-del-trash">🗑 Jeter dans la corbeille</button><button class="btn danger big" id="w-del-erase">Effacer</button></div></div></div>
    <div class="care-modal hidden" id="w-per"><div class="care-box w-perbox"><button class="w-x" id="w-per-x" title="Fermer">✕</button><h2>Caractère du modèle</h2>
      <p class="muted small">Un pré-prompt ajouté aux consignes envoyées au modèle, pour toutes les conversations de l'écran Travail, dès le prochain message. Changer le texte fait relire le prompt une fois (un peu plus long).</p>
      <label class="w-sel">Profil <select id="w-per-sel"></select></label>
      <div class="w-faces" id="w-faces">${FACES.map(([f, l]) => `<button class="w-facepick" data-face="${f}" title="${l}"><img src="/v2/faces/${f}-normal.webp" alt=""><span>${l}</span></button>`).join('')}</div>
      <div class="toolbar" style="gap:16px;margin:6px 0"><label class="check" title="Le modèle peut mettre des émojis dans ses réponses"><input type="checkbox" id="w-per-emoji"> Émojis</label><label class="check" title="Une phrase courte lui dit qu’il tourne en local dans PAIZ, sur ta machine"><input type="checkbox" id="w-per-aware"> Sait qu’il tourne dans PAIZ</label><label class="check" title="Autorise le jeu de rôle romantique ou érotique entre adultes, si tu le demandes clairement (tous les caractères)"><input type="checkbox" id="w-per-nsfw"> NSFW</label><label class="check" title="Le modèle connaît l’heure et le jour, remarque une absence ou une longue séance (une ligne courte, ajoutée à la fin de ton message)"><input type="checkbox" id="w-per-time"> Notion du temps</label></div>
      <div class="toolbar" style="gap:12px;margin:0 0 6px"><label class="check" title="Chaque lettre qui s’affiche fait un petit son, comme dans les dialogues des vieux jeux vidéo"><input type="checkbox" id="w-blip-on"> Sons de dialogue</label><label class="w-sel">Voix <select id="w-blip-voice">${Object.entries(VOICES).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('')}</select></label><button class="btn small" id="w-blip-try">Écouter</button></div>
      <input class="input" id="w-per-name" placeholder="Nom du profil">
      <textarea class="input" id="w-per-text" rows="9" placeholder="Ex. : Tu es un relecteur de code sévère mais bienveillant…"></textarea>
      <div class="toolbar" style="margin-top:10px"><button class="btn danger" id="w-per-del">Supprimer</button><span class="grow"></span><button class="btn hidden" id="w-per-new" hidden>Nouveau profil</button><button class="btn primary" id="w-per-apply">Enregistrer et appliquer</button></div></div></div>
    <div class="care-modal hidden" id="w-tb"><div class="care-box w-tbbox"><button class="w-x" id="w-tb-x" title="Fermer">✕</button><div id="w-tb-body"></div></div></div>
    <div class="care-modal hidden" id="w-arch"><div class="care-box w-archbox"><button class="w-x" id="w-arch-x" title="Fermer">✕</button><h2>🗄 Archive des projets</h2><div id="w-arch-body"></div></div></div>
    <div class="care-modal hidden" id="w-modal"><div class="care-box"><h2>Interrompre les opérations ?</h2><div class="toolbar" style="justify-content:flex-end;margin-top:16px"><button class="btn big" id="w-no">Annuler</button><button class="btn danger big" id="w-yes">■ Interrompre</button></div></div></div>
  </div>`;
  $('#w-new').onclick = () => { $('#w-newbox').classList.toggle('hidden'); $('#w-dir').value ||= localStorage.getItem('paiz.workdir') || ''; $('#w-dir').focus(); };
  $('#w-dirok').onclick = () => startProject($('#w-dir').value.trim());
  const fold = (on) => { root.querySelector('.work').classList.toggle('side-off', on); $('#w-sidefold').textContent = on ? '»' : '«'; $('#w-sidefold').title = on ? 'Déplier la colonne' : 'Rabattre la colonne'; localStorage.setItem('paiz.sidefold', on ? '1' : ''); };
  $('#w-sidefold').onclick = () => fold(!root.querySelector('.work').classList.contains('side-off'));
  S.fold = fold;
  fold(localStorage.getItem('paiz.sidefold') === '1');
  $('#w-archbtn').onclick = openArchive;
  $('#w-gear').onclick = (e) => { e.stopPropagation(); openGear(e.currentTarget); };
  $('#w-usagebtn').onclick = openUsage;
  const workOpen = (on) => { $('#w-workpan').hidden = !on; $('#w-workbtn').classList.toggle('on', on); localStorage.setItem('paiz.workpan', on ? '1' : ''); };
  $('#w-workbtn').onclick = () => workOpen($('#w-workpan').hidden); $('#w-workx').onclick = () => workOpen(false);
  workOpen(localStorage.getItem('paiz.workpan') === '1');
  $('#w-tbbtn').onclick = () => { $('#w-tb').classList.remove('hidden'); mountToolBudget($('#w-tb-body')); };
  $('#w-tb-x').onclick = () => $('#w-tb').classList.add('hidden');
  $('#w-arch-x').onclick = () => $('#w-arch').classList.add('hidden');
  $('#w-browse').onclick = async () => {
    const b = $('#w-browse'); b.disabled = true;
    try { const d = await call('/api/pick-folder', 'POST', { start: $('#w-dir').value.trim() }); if (d.path) { $('#w-dir').value = d.path; startProject(d.path); } }
    catch (e) { say(e.message, 'error'); } finally { b.disabled = false; }
  };
  $('#w-dir').onkeydown = (e) => { if (e.key === 'Enter') $('#w-dirok').click(); };
  $('#w-send').onclick = send;
  const addFiles = (list) => {
    for (const f of [...list]) {
      if (!/^image\//.test(f.type)) { say(`« ${f.name} » n'est pas une image.`, 'error'); continue; }
      if (f.size > 12 * 1024 * 1024) { say(`« ${f.name} » dépasse 12 Mo.`, 'error'); continue; }
      const fr = new FileReader(); fr.onload = async () => { S.files.push({ name: f.name || 'image', uri: await shrink(String(fr.result)) }); renderThumbs(); }; fr.readAsDataURL(f);
    }
  };
  $('#w-img').onclick = () => $('#w-file').click();
  $('#w-file').onchange = (e) => { addFiles(e.target.files); e.target.value = ''; };
  const drop = $('#w-drop');
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); addFiles(e.dataTransfer.files); });
  $('#w-text').addEventListener('paste', (e) => { const fs = [...(e.clipboardData?.files || [])].filter((f) => /^image\//.test(f.type)); if (fs.length) { e.preventDefault(); addFiles(fs); } });
  $('#w-thumbs').addEventListener('click', (e) => { const b = e.target.closest('[data-rmf]'); if (b) { S.files.splice(Number(b.dataset.rmf), 1); renderThumbs(); } });
  $('#w-text').onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } };
  mountMention(); mountQuotePick();
  $('#w-room').onclick = (e) => openRoom(e.currentTarget);
  const chat = $('#w-chat');
  chat.addEventListener('scroll', () => {
    if (Date.now() - (S.progAt || 0) < 250) return; // défilement déclenché par PAIZ : ne change pas l'intention de l'utilisateur
    S.stick = chat.scrollTop + chat.clientHeight >= chat.scrollHeight - 28;
    if (S.stick) $('#w-down').classList.add('hidden');
  });
  $('#w-down').onclick = () => { S.stick = true; S.progAt = Date.now(); chat.scrollTop = chat.scrollHeight; $('#w-down').classList.add('hidden'); };
  chat.addEventListener('contextmenu', (e) => { // clic droit sur l'avatar d'un message : retirer ce bot du salon
    const av = e.target.closest('.w-av'); if (!av) return; const am = S.msgs.find((q) => q.id === av.closest('.w-msg').dataset.id); const ab = am && botOfMsg(am.id);
    if (ab && curDir()) { e.preventDefault(); botCtx(e, curDir(), ab); }
  });
  chat.addEventListener('click', (e) => {
    const x = e.target.closest('[data-act="hide"]');
    if (x) { const hm = S.msgs.find((q) => q.id === x.closest('.w-msg').dataset.id); if (S.hiddenFor !== S.cur) { S.hidden = loadHidden(S.cur); S.hiddenFor = S.cur; } if (hm?.hkey) { S.hidden.add(hm.hkey); saveHidden(); } S.rendered = []; renderChat(true); return; }
    const mk = e.target.closest('[data-mktask]'); if (mk) { const mm = S.msgs.find((q) => q.id === mk.closest('.w-msg').dataset.id); const t = mm && taskBlocks(mm)[Number(mk.dataset.mktask)]; if (t) { mk.disabled = true; call('/api/tasks', 'POST', { title: t.title, spec: t.spec, draft: true, source: 'chat', project: sessionDir() || '' }).then(() => { say('Brouillon créé dans la barre des tâches : relis-le avant de le lancer.'); TB?.pollTasks?.(); mk.textContent = '✔ Brouillon créé'; }).catch((er) => { say(er.message, 'error'); mk.disabled = false; }); } return; }
    const rb = e.target.closest('[data-run]'); if (rb) { const rm = S.msgs.find((q) => q.id === rb.closest('.w-msg').dataset.id); const t = rm && runnables(rm)[Number(rb.dataset.run)]; if (t) runFile(t.file); return; }
    const pb = e.target.closest('[data-prev]'); if (pb) { const pm = S.msgs.find((q) => q.id === pb.closest('.w-msg').dataset.id); if (pm) openPreview(pm, Number(pb.dataset.prev)); return; }
    const rw = e.target.closest('[data-rewind]'); if (rw) { rewindTo(rw.closest('.w-msg').dataset.id); return; }
    const rp = e.target.closest('[data-reply]'); if (rp) { const rm = S.msgs.find((q) => q.id === rp.closest('.w-msg').dataset.id); if (rm) startReply(rm, rm.parts.filter((p) => p.k === 'text').map((p) => p.text).join('\n\n')); return; }
    const av = e.target.closest('.w-av'); if (av) { const am = S.msgs.find((q) => q.id === av.closest('.w-msg').dataset.id); const ab = am && botOfMsg(am.id); if (ab) CARD.open(ab); return; }
    const jp = e.target.closest('[data-jump]'); if (jp) { jumpTo(jp.dataset.jump, jp.closest('.w-msg')); return; }
    const b = e.target.closest('[data-copy]'); if (!b) return;
    copyText(b.dataset.copy === 'msg' ? S.msgs.find((m) => m.id === b.closest('.w-msg').dataset.id)?.parts.filter((p) => p.k === 'text').map((p) => p.text).join('\n\n') || '' : b.closest('.w-para').dataset.raw);
  });
  $('#w-per-x').onclick = () => $('#w-per').classList.add('hidden');
  $('#w-per-sel').onchange = (e) => { fillPersona(e.target.value); markFace(); };
  const markFace = () => { const id = $('#w-per-sel').value || S.per?.active; const f = faceOf(id); const locked = !!FACE_LOCKED[id]; document.querySelectorAll('.w-facepick').forEach((b) => { b.classList.toggle('on', b.dataset.face === f); b.disabled = locked && b.dataset.face !== f; b.title = locked ? 'Ce caractère garde son visage' : b.dataset.face; }); const vs = $('#w-blip-voice'); if (vs) vs.value = voiceKeyFor(id); };
  document.querySelectorAll('.w-facepick').forEach((b) => { b.onclick = () => { const id = $('#w-per-sel').value || S.per?.active; if (!id || FACE_LOCKED[id]) return; setFace(id, b.dataset.face); markFace(); paintFace(); }; });
  S.markFace = markFace;
  const perOpt = (k) => async (e) => { try { S.per = await call('/api/work/persona', 'POST', { opts: { [k]: e.target.checked } }); say('Réglage du caractère enregistré (pris en compte au prochain message).'); } catch (er) { say(er.message, 'error'); } };
  $('#w-per-emoji').onchange = perOpt('emoji'); $('#w-per-aware').onchange = perOpt('aware'); $('#w-per-nsfw').onchange = perOpt('nsfw'); $('#w-per-time').onchange = perOpt('time');
  { const b = blipSettings(); $('#w-blip-on').checked = b.on; $('#w-blip-voice').value = voiceKeyFor($('#w-per-sel')?.value || S.per?.active); }
  $('#w-blip-on').onchange = (e) => { setBlipSettings({ on: e.target.checked }); if (!e.target.checked) stopBlips(); renderHead(); };
  $('#w-blip-voice').onchange = (e) => { setVoiceFor($('#w-per-sel')?.value || S.per?.active, e.target.value); blip('Bonjour ! Voici ma voix.', $('#w-per-sel')?.value || S.per?.active, true); };
  $('#w-blip-try').onclick = () => blip('Bonjour ! Voici ma voix, comme dans un vieux jeu.', $('#w-per-sel')?.value || S.per?.active, true);
  $('#w-per-new').onclick = () => { $('#w-per-sel').value = ''; $('#w-per-name').readOnly = false; $('#w-per-text').readOnly = false; $('#w-per-del').disabled = true; $('#w-per-name').value = ''; $('#w-per-text').value = ''; $('#w-per-apply').textContent = 'Enregistrer et appliquer'; $('#w-per-sel').selectedIndex = -1; $('#w-per-name').focus(); };
  $('#w-per-apply').onclick = async () => {
    const id = $('#w-per-sel').value; const p = S.per.profiles.find((x) => x.id === id);
    try {
      const body = p?.builtin ? { active: id } : { save: { id: p ? id : undefined, name: $('#w-per-name').value, text: $('#w-per-text').value }, activate: true };
      S.per = await call('/api/work/persona', 'POST', body);
      say(`Caractère appliqué : ${S.per.profiles.find((x) => x.id === S.per.active)?.name}`);
      $('#w-per').classList.add('hidden'); renderHead(); HOME.reloadSalts();
    } catch (e) { say(e.message, 'error'); }
  };
  $('#w-per-del').onclick = async () => {
    const id = $('#w-per-sel').value; const p = S.per.profiles.find((x) => x.id === id); if (!p || p.builtin || !confirm(`Supprimer le profil « ${p.name} » ?`)) return;
    try { S.per = await call('/api/work/persona', 'POST', { remove: id }); await openPersona(); renderHead(); } catch (e) { say(e.message, 'error'); }
  };
  $('#w-del-x').onclick = () => { delDir = null; delSess = null; $('#w-del').classList.add('hidden'); };
  $('#w-del-trash').onclick = () => { if (delSess) { S.trash.unshift({ sid: delSess.id, title: delSess.title || 'Sans titre', dir: delSess.location?.directory || '', at: Date.now() }); saveTrash(); if (S.cur === delSess.id) { S.cur = null; S.msgs = []; S.rendered = []; const c = $('#w-chat'); if (c) c.innerHTML = ''; renderAll(); } delSess = null; $('#w-del').classList.add('hidden'); renderList(); return; }
    if (delDir) { if (!inTrash(delDir)) { S.trash.unshift({ dir: delDir, at: Date.now() }); saveTrash(); } if (S.folder && normDir(S.folder) === normDir(delDir)) S.folder = ''; } delDir = null; $('#w-del').classList.add('hidden'); renderList(); };
  $('#w-del-erase').onclick = async () => { if (delSess) { const s = delSess; delSess = null; $('#w-del').classList.add('hidden'); await eraseOne(s.id); await refreshSessions(); return; } const d = delDir; delDir = null; $('#w-del').classList.add('hidden'); if (!d) return; dropProject(d); await eraseSessions(d); await refreshSessions(); };
  $('#w-no').onclick = () => $('#w-modal').classList.add('hidden');
  $('#w-yes').onclick = async () => { $('#w-modal').classList.add('hidden'); try { await call('/api/work/stop', 'POST', { sessionID: S.cur }); } catch (e) { say(e.message, 'error'); } poll(); };
}

function renderThumbs() {
  const el = $('#w-thumbs'); if (!el) return;
  el.innerHTML = S.files.map((f, i) => `<span class="w-th"><img src="${esc(f.uri)}" alt=""><button data-rmf="${i}" title="Retirer">✕</button></span>`).join('');
}

// ---- caractère du modèle (pré-prompt)
async function loadPersona() { try { S.per = await call('/api/work/persona'); S.eye = await call('/api/eye').catch(() => S.eye); renderHead(); } catch { /* serveur pas prêt */ } }
function fillPersona(id) {
  const p = S.per.profiles.find((x) => x.id === id) || S.per.profiles[0];
  $('#w-per-sel').value = p.id; $('#w-per-name').value = p.name; $('#w-per-text').value = p.text;
  $('#w-per-name').readOnly = !!p.builtin; $('#w-per-text').readOnly = !!p.builtin; $('#w-per-del').disabled = !!p.builtin;
  $('#w-per-apply').textContent = p.builtin ? 'Appliquer' : 'Enregistrer et appliquer';
}
async function openPersona(pick) {
  await loadPersona(); if (!S.per) return;
  S.markFace?.();
  if ($('#w-per-emoji')) { $('#w-per-emoji').checked = S.per.opts?.emoji !== false; $('#w-per-aware').checked = S.per.opts?.aware !== false; $('#w-per-nsfw').checked = S.per.opts?.nsfw === true; $('#w-per-time').checked = S.per.opts?.time !== false; }
  $('#w-per-sel').innerHTML = S.per.profiles.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}${p.id === S.per.active ? ' (actif)' : ''}</option>`).join('');
  fillPersona(typeof pick === 'string' ? pick : S.per.active);
  $('#w-per').classList.remove('hidden');
}
// ---- fermeture d'un projet : overlay « corbeille ou effacer »
let delDir = null; let delSess = null;
function askRemoveSession(id) {
  const s = S.sessions.find((x) => x.id === id); if (!s) return;
  delSess = s; delDir = null;
  $('#w-del-h').textContent = `Fermer la conversation « ${s.title || 'Sans titre'} » ?`;
  $('#w-del-p').textContent = 'Le dossier du projet n\'est pas touché. Corbeille : la conversation est gardée 7 jours (restaurable). Effacer : elle est supprimée tout de suite.';
  $('#w-del').classList.remove('hidden');
}
function askRemove(dir) {
  delDir = dir;
  const n = S.sessions.filter((s) => normDir(s.location?.directory) === normDir(dir)).length;
  $('#w-del-h').textContent = `Fermer le projet « ${base(dir)} » ?`;
  $('#w-del-p').textContent = `${n} conversation(s). Le dossier sur le disque n'est jamais touché. Corbeille : le projet et ses conversations sont gardés 7 jours (restaurables). Effacer : les conversations sont supprimées tout de suite.`;
  $('#w-del').classList.remove('hidden');
}
async function eraseSessions(dir) {
  const ids = S.sessions.filter((s) => normDir(s.location?.directory) === normDir(dir)).map((s) => s.id);
  for (const id of ids) { try { await call(`/oc/session/${encodeURIComponent(id)}`, 'DELETE'); } catch { /* déjà supprimée */ } }
  if (ids.includes(S.cur)) { S.cur = null; S.folder = ''; S.msgs = []; S.rendered = []; const c = $('#w-chat'); if (c) c.innerHTML = ''; }
}
async function eraseOne(id) {
  try { await call(`/oc/session/${encodeURIComponent(id)}`, 'DELETE'); } catch { /* déjà supprimée */ }
  if (S.cur === id) { S.cur = null; S.folder = ''; S.msgs = []; S.rendered = []; const c = $('#w-chat'); if (c) c.innerHTML = ''; renderAll(); }
}
function dropProject(dir) { S.projects = S.projects.filter((x) => normDir(x) !== normDir(dir)); saveProjects(S.projects); }
async function purgeTrash() {
  const old = S.trash.filter((t) => Date.now() - t.at > WEEK);
  if (!old.length || !S.ready) return;
  for (const t of old) { if (t.sid) await eraseOne(t.sid); else await eraseSessions(t.dir); }
  S.trash = S.trash.filter((t) => Date.now() - t.at <= WEEK); saveTrash();
  await refreshSessions();
}
function renderTrash() {
  const el = $('#w-trash'); if (!el) return;
  if (!S.trash.length) { el.innerHTML = ''; return; } // plus de corbeille : on n'affiche que ce qui y traîne encore
  const days = (t) => Math.max(0, Math.ceil((WEEK - (Date.now() - t.at)) / 86400000));
  el.innerHTML = `<button class="btn ghost w-trash-h" id="w-trash-t">🗑 Corbeille (${S.trash.length}) ${S.trashOpen ? '▾' : '▸'}</button>${S.trashOpen && !S.trash.length ? '<div class="muted small" style="padding:6px 4px">Vide. Les projets et conversations jetés restent ici 7 jours.</div>' : ''}${S.trashOpen ? S.trash.map((t, i) => `<div class="w-trash-i"><span title="${esc(t.dir)}">${t.sid ? '💬 ' + esc(t.title) : '📁 ' + esc(base(t.dir))}</span><span class="muted small">${days(t)} j</span><button class="btn small" data-rest="${i}" title="Remettre dans la liste">Restaurer</button><button class="btn small danger" data-wipe="${i}" title="Effacer définitivement ses conversations">✕</button></div>`).join('') : ''}`;
  $('#w-trash-t').onclick = () => { S.trashOpen = !S.trashOpen; renderTrash(); };
  el.querySelectorAll('[data-rest]').forEach((b) => { b.onclick = () => { const t = S.trash[Number(b.dataset.rest)]; if (!t) return; S.trash.splice(Number(b.dataset.rest), 1); saveTrash(); if (!t.sid && !S.projects.some((x) => normDir(x) === normDir(t.dir))) { S.projects.unshift(t.dir); saveProjects(S.projects); } renderList(); }; });
  el.querySelectorAll('[data-wipe]').forEach((b) => { b.onclick = async () => { const t = S.trash[Number(b.dataset.wipe)]; if (!t || !confirm(t.sid ? `Effacer définitivement la conversation « ${t.title} » ?` : `Effacer définitivement les conversations de « ${base(t.dir)} » ? (le dossier sur le disque n'est pas touché)`)) return; if (t.sid) await eraseOne(t.sid); else await eraseSessions(t.dir); S.trash.splice(Number(b.dataset.wipe), 1); saveTrash(); await refreshSessions(); }; });
}

// Renommer une session : double-clic sur son nom (liste ou en-tête) -> champ de saisie ; Entrée valide, Échap annule.
function renameSession(id, anchor) {
  const s = S.sessions.find((x) => x.id === id); if (!s || !anchor || S.renaming) return;
  S.renaming = true;
  const inp = document.createElement('input'); inp.className = 'input w-rename'; inp.value = s.title || '';
  anchor.style.display = 'none'; anchor.insertAdjacentElement('afterend', inp); inp.focus(); inp.select();
  let done = false;
  const end = async (ok) => {
    if (done) return; done = true;
    const v = inp.value.trim(); inp.remove(); anchor.style.display = ''; S.renaming = false;
    if (ok && v && v !== s.title) { try { await call(`/oc/session/${encodeURIComponent(id)}`, 'PATCH', { title: v }); s.title = v; } catch (e) { say('Renommage impossible : ' + e.message, 'error'); } }
    S.headSig = ''; renderList(); renderHead();
  };
  inp.onkeydown = (e) => { if (e.key === 'Enter') end(true); else if (e.key === 'Escape') end(false); e.stopPropagation(); };
  keepFocus(inp, end);
}
// Une session qui se (re)charge redonne le focus à la zone de saisie : sans cette garde, le champ de renommage se fermait aussitôt.
// On ne valide donc la perte de focus que si l'utilisateur a vraiment cliqué ailleurs.
function keepFocus(inp, end) {
  let down = 0; const md = (e) => { if (e.target !== inp) down = Date.now(); };
  document.addEventListener('mousedown', md, true);
  const stop = () => document.removeEventListener('mousedown', md, true);
  const orig = end;
  inp.addEventListener('blur', () => { if (Date.now() - down < 600) { stop(); orig(true); } else setTimeout(() => { if (inp.isConnected) { inp.focus(); } }, 0); });
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') stop(); });
}
function renameProject(dir, anchor) {
  if (!anchor || S.renaming) return; S.renaming = true;
  const inp = document.createElement('input'); inp.className = 'input w-rename'; inp.value = projName(dir);
  anchor.style.display = 'none'; anchor.insertAdjacentElement('afterend', inp); inp.focus(); inp.select();
  let done = false;
  const end = (ok) => { if (done) return; done = true; const v = inp.value.trim(); inp.remove(); anchor.style.display = ''; S.renaming = false; if (ok) { const a = loadAliases(); if (v && v !== base(dir)) a[normDir(dir)] = v; else delete a[normDir(dir)]; try { localStorage.setItem('paiz.projAlias', JSON.stringify(a)); } catch { /* ok */ } patchMeta(dir, { name: v && v !== base(dir) ? v : '' }); return; } renderList(); };
  inp.onkeydown = (e) => { if (e.key === 'Enter') end(true); else if (e.key === 'Escape') end(false); e.stopPropagation(); };
  keepFocus(inp, end);
}
const loadAliases = () => { try { return JSON.parse(localStorage.getItem('paiz.projAlias') || '{}') || {}; } catch { return {}; } };
const projName = (d) => S.meta.get(normDir(d))?.name || loadAliases()[normDir(d)] || base(d);
// double-clic sur un nom (session ou projet, liste ou en-tête) -> édition sur place
root.addEventListener('dblclick', (e) => {
  const s = e.target.closest('.w-sess'); if (s) { e.preventDefault(); renameSession(s.dataset.id, s); return; }
  const f = e.target.closest('.w-folder > span'); if (f) { e.preventDefault(); renameProject(f.closest('.w-folder').title, f); return; }
  const h = e.target.closest('#w-head [data-tab="chat"] b'); if (h && S.cur) { e.preventDefault(); e.stopPropagation(); renameSession(S.cur, h); }
});
// ---- colonne de gauche : seulement les fils du projet ouvert, rangés en groupes dépliables, plus un groupe « Archives »
// (les fils archivés restent intacts dans OpenCode : on les range, on ne les supprime pas). Les projets se choisissent sur l'accueil.
const curDir = () => sessionDir() || S.proj || '';
const metaOf = (d) => S.meta.get(normDir(d)) || {};
function setMeta(list) { if (Array.isArray(list)) S.meta = new Map(list.map((p) => [normDir(p.dir), p])); }
async function patchMeta(dir, patch) { try { const r = await call('/api/work/projects/meta', 'POST', { dir, ...patch }); setMeta(r.projects); } catch (e) { say(e.message, 'error'); } renderList(); renderCast(); }
const gOpen = (() => { try { return JSON.parse(localStorage.getItem('paiz.gopen') || '{}') || {}; } catch { return {}; } })();
const setGOpen = (k, v) => { gOpen[k] = v; try { localStorage.setItem('paiz.gopen', JSON.stringify(gOpen)); } catch { /* ok */ } };
function renderList() {
  if (S.renaming) return;
  const el = $('#w-list'); if (!el) return;
  const dir = curDir();
  if (!dir) { el.innerHTML = '<div class="w-noproj muted small">Aucun salon ouvert. Choisis-en un sur l’<button class="btn small" data-gohome="1">⌂ Accueil</button></div>'; el.querySelector('[data-gohome]').onclick = () => setHome(true); renderTrash(); return; }
  const m = metaOf(dir); const th = m.threads || {}; const groups = m.groups || [];
  const ss = S.sessions.filter((x) => normDir(x.location?.directory) === normDir(dir) && !sessTrashed(x.id)).sort((a, b) => (b.time?.updated || 0) - (a.time?.updated || 0));
  const known = new Set(groups.map((g) => g.id));
  const by = { _main: [], _arch: [] }; for (const g of groups) by[g.id] = [];
  for (const x of ss) { const t = th[x.id] || {}; (t.archived ? by._arch : known.has(t.group) ? by[t.group] : by._main).push(x); }
  const row = (x) => `<div class="w-srow"><button class="w-sess ${x.id === S.cur ? 'active' : ''}" data-id="${esc(x.id)}" title="${esc(x.title || '')} · double-clic pour renommer">${esc(x.title || 'Sans titre')}</button><span class="w-sacts">${(th[x.id] || {}).archived ? `<button class="w-sx" data-unarch="${esc(x.id)}" title="Sortir des archives">↩</button>` : `<button class="w-sx" data-arch="${esc(x.id)}" title="Envoyer à l’archive (rien n’est supprimé)">⤓</button>`}${S.testDir && normDir(dir) === normDir(S.testDir) ? `<button class="w-sx" data-tosalon="${esc(x.id)}" title="En faire un vrai salon, avec le ou les bots de cette discussion">➜</button>` : ''}<button class="w-sx" data-erase="${esc(x.id)}" title="Supprimer ce fil">✕</button><button class="w-sx w-smenu" data-smenu="${esc(x.id)}" title="Ranger dans un groupe">⋯</button></span></div>`;
  const grp = (id, name, list, opts = {}) => { const open = opts.open; return `<div class="w-grp ${opts.cls || ''}" data-grp="${id}"><div class="w-grph"><button class="w-grpt" data-gtog="${id}">${open ? '▾' : '▸'} ${esc(name)} <span class="muted">${list.length}</span></button>${opts.edit ? `<button class="w-sx w-gx" data-gedit="${id}" title="Renommer ou supprimer le groupe">✎</button>` : ''}</div>${open ? list.map(row).join('') || `<div class="w-gempty muted small">${opts.empty || 'Vide'}</div>` : ''}</div>`; };
  el.innerHTML = `<div class="w-proj"><span class="w-projn" title="${esc(dir)} · clic pour renommer le salon">${esc(projName(dir))}</span><button class="btn small" data-newin="${esc(dir)}" title="Nouveau fil dans ce salon">＋ Fil</button></div>`
    + grp('_main', 'Fils', by._main, { open: gOpen[`${normDir(dir)}|_main`] !== false, empty: 'Aucun fil : « ＋ Fil » pour commencer.' })
    + groups.map((g) => grp(g.id, g.name, by[g.id], { open: g.open !== false, edit: true, empty: 'Range un fil ici avec ⋯' })).join('')
    + `<button class="btn small ghost w-gnew" data-gnew="1">＋ Groupe</button>`
    + grp('_arch', 'Archives', by._arch, { open: gOpen[`${normDir(dir)}|_arch`] === true, cls: 'arch', empty: 'Les fils archivés (forks, historique) sont rangés ici, sans être supprimés.' });
  renderTrash();
  el.querySelectorAll('.w-sess').forEach((b) => { b.onclick = () => { if (S.cur === b.dataset.id && S.tab === 'chat') return; openSession(b.dataset.id); }; });
  el.querySelectorAll('[data-newin]').forEach((b) => { b.onclick = () => { S.cur = null; S.folder = b.dataset.newin; S.proj = b.dataset.newin; S.msgs = []; S.rendered = []; $('#w-chat').innerHTML = ''; S.busy = false; renderAll(); $('#w-text').focus(); }; });
  el.querySelectorAll('[data-gtog]').forEach((b) => { b.onclick = () => {
    const id = b.dataset.gtog;
    if (id === '_main' || id === '_arch') { const k = `${normDir(dir)}|${id}`; setGOpen(k, id === '_arch' ? !gOpen[k] : gOpen[k] === false); renderList(); }
    else patchMeta(dir, { groups: groups.map((g) => (g.id === id ? { ...g, open: g.open === false } : g)) });
  }; });
  el.querySelector('[data-gnew]').onclick = () => { const n = prompt('Nom du nouveau groupe :', 'Nouveau groupe'); if (n && n.trim()) patchMeta(dir, { groups: [...groups, { id: `g${Date.now().toString(36)}`, name: n.trim(), open: true }] }); };
  el.querySelectorAll('[data-gedit]').forEach((b) => { b.onclick = () => {
    const g = groups.find((x) => x.id === b.dataset.gedit); if (!g) return;
    const n = prompt(`Renommer « ${g.name} » (vide = supprimer le groupe ; ses fils reviennent dans « Fils ») :`, g.name); if (n === null) return;
    if (n.trim()) patchMeta(dir, { groups: groups.map((x) => (x.id === g.id ? { ...x, name: n.trim() } : x)) });
    else patchMeta(dir, { groups: groups.filter((x) => x.id !== g.id) });
  }; });
  const titleOf = (id) => S.sessions.find((x) => x.id === id)?.title || 'Sans titre';
  el.querySelectorAll('[data-arch]').forEach((b) => { b.onclick = (e) => { e.stopPropagation(); if (confirm(`Envoyer « ${titleOf(b.dataset.arch)} » à l’archive ?\n\nRien n’est supprimé : il reste dans « Archives », en bas de la liste.`)) patchMeta(dir, { thread: { sid: b.dataset.arch, archived: true } }); }; });
  el.querySelectorAll('[data-unarch]').forEach((b) => { b.onclick = (e) => { e.stopPropagation(); patchMeta(dir, { thread: { sid: b.dataset.unarch, archived: false } }); }; });
  el.querySelectorAll('[data-tosalon]').forEach((b) => { b.onclick = async (e) => { e.stopPropagation(); await testToSalon(b.dataset.tosalon); }; });
  el.querySelectorAll('[data-erase]').forEach((b) => { b.onclick = async (e) => {
    e.stopPropagation(); const id = b.dataset.erase;
    if (!confirm(`Supprimer « ${titleOf(id)} » ?\n\nLa conversation est effacée pour de bon. (Pour la garder sans la voir, utilise ⤓ Archive.)`)) return;
    if (S.cur === id) { S.cur = null; S.msgs = []; S.rendered = []; $('#w-chat').innerHTML = ''; }
    await eraseOne(id); await refreshSessions(); renderAll();
  }; });
  el.querySelectorAll('[data-smenu]').forEach((b) => { b.onclick = (e) => { e.stopPropagation(); threadMenu(b, dir, b.dataset.smenu, groups, th[b.dataset.smenu] || {}); }; });
  el.querySelector('.w-projn').onclick = (e) => { e.preventDefault(); e.stopPropagation(); renameProject(dir, e.currentTarget); };
}
// menu « ⋯ » d'un fil : le ranger dans un groupe, l'archiver (ou le sortir des archives), le fermer (corbeille)
function threadMenu(btn, dir, sid, groups, t) {
  document.querySelector('.w-tmenu')?.remove();
  const m = document.createElement('div'); m.className = 'w-tmenu'; const r = btn.getBoundingClientRect();
  m.style.left = `${Math.min(r.left, innerWidth - 240)}px`; m.style.top = `${r.bottom + 4}px`;
  const opt = (act, label, on) => `<button data-act="${act}" ${on ? 'class="on"' : ''}>${label}</button>`;
  m.innerHTML = `<div class="w-tmh">Ranger dans</div>${opt('g:', 'Fils', !t.group && !t.archived)}${groups.map((g) => opt(`g:${g.id}`, esc(g.name), t.group === g.id && !t.archived)).join('')}`;
  document.body.appendChild(m);
  m.querySelectorAll('[data-act]').forEach((b) => { b.onclick = () => {
    const a = b.dataset.act; m.remove();
    if (a.startsWith('g:')) patchMeta(dir, { thread: { sid, group: a.slice(2), archived: false } });
    else if (a === 'arch') patchMeta(dir, { thread: { sid, archived: true } });
    else if (a === 'unarch') patchMeta(dir, { thread: { sid, archived: false } });
    else if (a === 'close') askRemoveSession(sid);
  }; });
  setTimeout(() => document.addEventListener('mousedown', function off(ev) { if (!ev.target.closest('.w-tmenu')) { m.remove(); document.removeEventListener('mousedown', off); } }), 0);
}

function para(text) {
  text = String(text ?? '').replace(/<|channel>s*thoughts*<channel|>/g, ''); // balises de réflexion de Gemma, parfois au milieu d'un message
  // paragraphes séparés par une ligne vide ; blocs de code ``` gardés entiers
  const out = []; const re = /```[\s\S]*?(```|$)/g; let last = 0; let m;
  const push = (t) => { for (const p of t.split(/\n{2,}/)) if (p.trim()) out.push({ raw: p.replace(/^\n+|\n+$/g, ''), code: false }); };
  while ((m = re.exec(text))) { push(text.slice(last, m.index)); out.push({ raw: m[0], code: true }); last = m.index + m[0].length; }
  push(text.slice(last));
  return out;
}
const inline = (t) => esc(t).replace(/`([^`\n]+)`/g, '<code>$1</code>').replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
function toolLine(p) {
  const i = p.input || {};
  const arg = i.path || i.filePath || i.file || i.command || i.pattern || i.url || i.query || (Object.values(i).find((v) => typeof v === 'string') || '');
  const ico = p.status === 'ok' ? '✓' : p.status === 'err' ? '✗' : '⏳';
  // contenu lisible : chaque champ de l'appel (chemin, contenu du fichier, commande…) avec ses vrais retours à la ligne
  const fields = Object.entries(i).map(([k, v]) => {
    const t = typeof v === 'string' ? v : JSON.stringify(v, null, 2);
    const long = t.length > 30000;
    return `<div class="w-tf"><span class="muted small">${esc(k)}</span><pre>${esc(long ? t.slice(0, 30000) : t)}${long ? `\n… (${t.length - 30000} caractères de plus)` : ''}</pre></div>`;
  }).join('');
  const res = p.out ? `<div class="w-tf"><span class="muted small">résultat</span><pre>${esc(String(p.out).slice(0, 6000))}</pre></div>` : '';
  return `<details class="w-tool ${p.status}"><summary><span class="w-ico">${ico}</span> <b>${esc(p.name)}</b> <span class="muted">${esc(String(arg).slice(0, 110))}</span> <span class="w-arrow muted small" title="Voir le contenu">détails ▸</span></summary>${fields}${res}</details>`;
}
// ---- aperçus : blocs de code web (HTML, SVG) d'un message et fichiers .html/.svg écrits par le modèle
function fences(text) {
  const out = []; const re = /```([\w+-]*)[ \t]*\n([\s\S]*?)```/g; let m;
  while ((m = re.exec(text || ''))) out.push({ lang: m[1].toLowerCase(), code: m[2] });
  return out;
}
const hashStr = (t) => { let h = 5381; for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };
function previewables(m) {
  if (m.role !== 'assistant') return [];
  const out = []; const seen = new Set();
  const add = (title, kind, code) => { const key = hashStr(code); if (code.trim().length < 20 || seen.has(key)) return; seen.add(key); out.push({ key, title, kind, code }); };
  for (const p of m.parts) {
    if (p.k === 'text') for (const f of fences(p.text)) {
      const c = f.code; const t = c.match(/<title>([^<]{1,40})<\/title>/i)?.[1];
      if (/^(html?|svg)$/.test(f.lang) || (!f.lang || f.lang === 'xml') && /^\s*(<!doctype html|<html|<svg)/i.test(c)) add(t || (f.lang === 'svg' || /^\s*<svg/i.test(c) ? 'Aperçu SVG' : 'Aperçu HTML'), /^\s*<svg/i.test(c) ? 'svg' : 'html', c);
    }
    if (p.k === 'tool' && /^(write|create)$/i.test(p.name || '')) {
      const i = p.input || {}; const file = String(i.filePath || i.path || i.file || ''); const c = typeof i.content === 'string' ? i.content : '';
      if (/\.(html?|svg)$/i.test(file)) add(base(file), /\.svg$/i.test(file) ? 'svg' : 'html', c);
    }
  }
  return out;
}
// scripts écrits par le modèle qu'on peut exécuter (Python, Node) : bouton « ▶ Lancer »
const RUNEXT = /\.(py|pyw|js|mjs|cjs)$/i;
// Le modèle propose une tâche de fond avec un bloc ```paiz-task (titre: … / --- / consigne) : l'interface la transforme en brouillon à relire.
function taskBlocks(m) {
  if (m.role !== 'assistant') return [];
  const out = [];
  for (const p of m.parts) if (p.k === 'text') for (const mt of p.text.matchAll(/```paiz-task[^\n]*\n([\s\S]*?)```/g)) {
    const raw = mt[1]; const i = raw.indexOf('\n---'); const head = i >= 0 ? raw.slice(0, i) : ''; const spec = (i >= 0 ? raw.slice(i + 4) : raw).trim();
    const title = (/^\s*titre\s*:\s*(.+)$/im.exec(head || raw) || [])[1]?.trim() || spec.split('\n')[0].slice(0, 60);
    if (spec) out.push({ title: title.slice(0, 120), spec });
  }
  return out;
}
function runnables(m) {
  if (m.role !== 'assistant') return [];
  const out = []; const seen = new Set();
  for (const p of m.parts) if (p.k === 'tool' && /^(write|create)$/i.test(p.name || '') && p.status === 'ok') {
    const i = p.input || {}; const f = String(i.filePath || i.path || i.file || '');
    if (RUNEXT.test(f) && !seen.has(f.toLowerCase())) { seen.add(f.toLowerCase()); out.push({ file: f }); }
  }
  return out;
}
const sessionDir = () => S.sessions.find((x) => x.id === S.cur)?.location?.directory || S.folder || '';
const absOf = (f) => (/^[a-zA-Z]:|^[\\/]/.test(f) ? f : `${sessionDir()}\\${f}`);
const runKey = (f) => absOf(f).replace(/\//g, '\\').toLowerCase();
S.running = new Set(); S.askedRun = new Set();
async function runFile(file) {
  const k = runKey(file);
  try {
    if (S.running.has(k)) { await call('/api/work/run/stop', 'POST', { file: absOf(file) }); S.running.delete(k); say(`${base(file)} arrêté.`); S.rendered = []; renderChat(true); return; }
    if (!S.askedRun.has(k) && !confirm(`Lancer « ${base(file)} » ?\n\nCe programme a été écrit par le modèle et s'exécute sur ton ordinateur avec tes droits, dans le dossier du projet.`)) return;
    S.askedRun.add(k);
    const r = await call('/api/work/run', 'POST', { file, dir: sessionDir() });
    if (r.running) { S.running.add(k); say(`${base(file)} est lancé (fenêtre séparée).`); S.rendered = []; renderChat(true); return; }
    say(r.hint || `${base(file)} s'est arrêté (code ${r.code})${r.output ? ' : ' + r.output.split('\n').slice(-3).join(' | ') : ''}`, r.code === 0 ? '' : 'error');
  } catch (e) { say(e.message, 'error'); }
}
function previewDoc(t) {
  if (/^\s*<(!doctype|html)/i.test(t.code) || t.kind === 'svg') return t.kind === 'svg' ? `<!doctype html><meta charset="utf-8"><body style="margin:0;display:grid;place-items:center;min-height:100vh;background:#fff">${t.code}</body>` : t.code;
  return `<!doctype html><meta charset="utf-8"><body>${t.code}</body>`;
}
function openPreview(m, idx) {
  const t = previewables(m)[idx]; if (!t || !S.cur) return;
  const list = (S.tabsBy[S.cur] ||= []);
  let tab = list.find((x) => x.key === t.key);
  if (!tab) { tab = { id: `pv${Date.now().toString(36)}`, key: t.key, title: t.title, doc: previewDoc(t), fresh: true }; list.push(tab); setTimeout(() => { tab.fresh = false; }, 3200); }
  S.tab = tab.id; S.headSig = ''; renderHead();
}
function syncPrev() {
  const box = $('#w-prev'); const wrap = $('#w-wrap'); if (!box || !wrap) return;
  const tabs = S.tabsBy[S.cur || ''] || []; const active = tabs.find((x) => x.id === S.tab);
  for (const f of [...box.querySelectorAll('iframe')]) if (!tabs.some((x) => x.id === f.dataset.id)) f.remove();
  for (const t of tabs) if (!box.querySelector(`iframe[data-id="${t.id}"]`)) {
    const f = document.createElement('iframe'); f.dataset.id = t.id; f.className = 'w-prev-frame';
    f.setAttribute('sandbox', 'allow-scripts allow-pointer-lock allow-modals allow-forms'); f.setAttribute('allow', 'fullscreen; autoplay; gamepad');
    f.srcdoc = t.doc; box.appendChild(f);
  }
  box.querySelectorAll('iframe').forEach((f) => { f.style.display = active && f.dataset.id === active.id ? '' : 'none'; });
  box.classList.toggle('hidden', !active); wrap.classList.toggle('prev-on', !!active);
}
// bots qu'on peut appeler par @nom : les caractères (sauf « aucun »), nom sans la parenthèse
const botList = () => (S.per?.profiles || []).filter((p) => p.id !== 'aucun').map((p) => ({ id: p.id, name: p.name.replace(/\s*\(.*\)\s*$/, '') }));
const botName = (id) => botList().find((b) => b.id === id)?.name || id;
// couleur stable par bot, pour son nom (comme dans un groupe WhatsApp)
const BOTC = ['#f0a35e', '#7cc7ff', '#b49bff', '#7fe0a8', '#ff8fb1', '#ffd166', '#5fd4d0', '#e9a0ff'];
const botColor = (id) => BOTC[[...String(id)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % BOTC.length];
const groupView = () => S.multi || (S.cur && curDir() ? presentIn(curDir(), S.cur).length > 1 : false);
function msgHtml(m, prev) {
  let quote = null; let who = ''; let avc = '';
  if (m.role === 'user' && isTurn(m.parts[0]?.text)) return `<div class="w-msg w-turn" data-id="${esc(m.id)}">${esc(stripNote(m.parts[0].text))}</div>`;
  if (m.role === 'user' && m.parts[0]?.k === 'text') { const t = stripNote(m.parts[0].text); quote = parseQuote(t); m = { ...m, parts: [{ k: 'text', text: quote ? quote.rest : t }, ...m.parts.slice(1)] }; }
  if (m.role === 'assistant' && groupView()) { // avatar à gauche et nom en tête ; pas répétés quand le même bot enchaîne
    const b = botOfMsg(m.id);
    if (b) {
      const same = prev?.role === 'assistant' && botOfMsg(prev.id) === b;
      avc = same ? ' has-av cont' : ' has-av';
      who = same ? '' : `<img class="w-av" src="/v2/faces/${esc(faceOf(b))}-normal.webp" alt="" title="${esc(botName(b))}"><div class="w-who" style="--bc:${botColor(b)}">${esc(botName(b))}</div>`;
    }
  }
  const rx = m.role === 'assistant' ? reactsOf(m.id) : [];
  const rhtml = rx.length ? `<div class="w-reacts">${rx.map((r) => `<span title="${esc(botName(r.bot))}"><img src="/v2/faces/${esc(faceOf(r.bot))}-normal.webp" alt="">${esc(r.emoji)}</span>`).join('')}</div>` : '';
  const qhtml = quote ? `<button class="w-quote" data-jump="${esc(quote.snippet.slice(0, 80))}" title="Aller au message cité"><b>↩ ${esc(quote.who)}</b><span>${esc(quote.snippet.length > 220 ? quote.snippet.slice(0, 220) + '…' : quote.snippet)}</span></button>` : '';
  const body = m.parts.map((p) => {
    if (p.k === 'tool') return toolLine(p);
    return para(p.text).map((q) => q.code
      ? `<div class="w-para" data-raw="${esc(q.raw)}"><pre>${esc(q.raw.replace(/^```\w*\n?|```$/g, ''))}</pre><button class="w-pc" data-copy="para" title="Copier">⧉</button></div>`
      : `<div class="w-para" data-raw="${esc(q.raw)}"><p>${inline(q.raw).replace(/\n/g, '<br>')}</p><button class="w-pc" data-copy="para" title="Copier">⧉</button></div>`).join('');
  }).join('');
  if (m.hkey && S.hidden.has(m.hkey)) return `<div class="w-msg hid" data-id="${esc(m.id)}" hidden></div>`;
  const hasText = m.parts.some((p) => p.k === 'text' && p.text.trim());
  const live = m.role === 'assistant' && !m.done;
  const tm = m.role === 'assistant' && m.done && m.t0 && m.t1 ? S.timings.filter((x) => x.up >= m.t0 - 4000 && x.end <= m.t1 + 4000 && !x.aborted) : [];
  const sum = (k) => tm.reduce((a, x) => a + x[k], 0);
  const detail = tm.length ? ` · lecture ${mmss(sum('read'))} · écriture ${mmss(sum('write'))}${sum('load') > 1 ? ` · chargement ${mmss(sum('load'))}` : ''}` : '';
  const dur = m.role === 'assistant' && m.done && m.t0 && m.t1 && m.t1 >= m.t0 ? `<span class="w-dur muted" title="Lecture du prompt, écriture de la réponse, puis durée totale (de la demande à la fin)">⏱${detail.replace(/^ · /, ' ')}${detail ? ' · total' : ''} ${mmss((m.t1 - m.t0) / 1000)}</span>` : '';
  const mdl = m.role === 'assistant' && m.done && m.model ? `<span class="w-mdl" title="Modèle qui a écrit ce message : ${esc(m.model)}">${esc(m.model.length > 22 ? m.model.slice(0, 21) + '…' : m.model)}</span>` : '';
  const pv = !live ? previewables(m) : [];
  const rn = !live ? runnables(m) : [];
  const tk = !live ? taskBlocks(m) : [];
  const tkBtns = tk.map((t, i) => `<button class="btn small w-pvbtn" data-mktask="${i}" title="Crée ce brouillon dans la barre des tâches : tu le relis, tu choisis le modèle, puis tu lances">📝 Créer le brouillon : ${esc(t.title.length > 40 ? t.title.slice(0, 39) + '…' : t.title)}</button>`).join('');
  const rnBtns = tkBtns + rn.map((t, i) => `<button class="btn small w-pvbtn" data-run="${i}" title="${S.running.has(runKey(t.file)) ? 'Fermer le programme' : 'Exécuter ce script (fenêtre séparée)'}">${S.running.has(runKey(t.file)) ? '■ Arrêter' : '▶ Lancer'}${rn.length > 1 || pv.length ? ' ' + esc(base(t.file)) : ''}</button>`).join('');
  const pvBtns = pv.map((t, i) => `<button class="btn small w-pvbtn" data-prev="${i}" title="Ouvrir ${esc(t.title)} dans un onglet à côté de la conversation">▶ ${pv.length > 1 ? 'Preview : ' + esc(t.title) : 'Open preview'}</button>`).join('');
  return `<div class="w-msg ${m.role}${live ? ' live' : ''}${avc}" data-id="${esc(m.id)}">${live ? '' : '<button class="w-x" data-act="hide" title="Fermer ce message">✕</button>'}${who}${qhtml}${m.nfiles ? `<div class="muted small">🖼 ${m.nfiles} image(s) jointe(s)</div>` : ''}${body || (live ? '<span class="muted">…</span>' : '')}${rhtml}${m.error ? `<div class="w-err">${esc(/interrupted/i.test(m.error) ? 'Interrompu' : m.error)}</div>` : ''}${(hasText || dur || pvBtns || rnBtns) && !live ? `<div class="w-mc">${hasText ? '<button class="btn small" data-reply="1" title="Répondre à ce message (tu peux aussi sélectionner un bout de texte pour ne citer que lui)">↩ Répondre</button><button class="btn small" data-copy="msg">Copier</button>' : ''}${m.role === 'user' && /^msg_/.test(m.id) ? '<button class="btn small" data-rewind="1" title="Remet les fichiers du salon dans leur état d’avant ce message (y compris ce que le bot a fait dans le terminal) et efface la suite de la discussion. Tu vois la liste avant de confirmer.">↶ Revenir ici</button>' : ''}${pvBtns}${rnBtns}${hasText && m.role === 'assistant' ? '<button class="btn small" data-tomem="1" title="Faire retenir ce message par la mémoire du projet">🧠 Retenir</button><button class="btn small" data-tonote="1" title="Noter ce message dans la To-do du projet">📝 Noter</button><button class="btn small" data-totask="1" title="Envoyer ce texte comme cahier des charges au gros modèle local (file des tâches)">📋 En file</button>' : ''}${dur}${mdl}</div>` : ''}</div>`;
}
let raf = 0;
// Aperçu en direct : OpenCode ne publie le texte d'une étape qu'une fois l'étape finie ; le relais, lui, voit les mots arriver du moteur.
// On affiche donc ce texte au fur et à mesure dans une bulle provisoire, remplacée par le vrai message dès qu'il arrive.
function renderLive() {
  const chat = $('#w-chat'); if (!chat) return;
  let el = chat.querySelector('.w-msg.pv');
  const lv = S.live;
  if (!lv || (!lv.text && !lv.tool)) { if (el) el.remove(); S.liveSaid = 0; S.liveHead = ''; return; }
  // le vrai message arrive déjà en direct avec le même texte : pas d'aperçu en double
  const real = [...S.msgs].reverse().find((m) => m.role === 'assistant' && !m.done);
  const realText = real ? real.parts.filter((p) => p.k === 'text').map((p) => p.text).join('') : '';
  const dupe = lv.text && realText.trim() && lv.text.trim().slice(0, 30) === realText.trim().slice(0, 30);
  // bips au rythme de l'aperçu : c'est lui qui montre les mots pendant l'écriture (le vrai message n'arrive qu'en fin d'étape)
  if (lv.text) {
    if (!lv.text.startsWith(S.liveHead || '')) S.liveSaid = 0; // nouvelle étape : l'aperçu repart de zéro
    if (lv.text.length > (S.liveSaid || 0)) { blip(lv.text.slice(S.liveSaid || 0), S.per?.active); S.liveSaid = lv.text.length; S.liveHead = lv.text.slice(0, 24); S.liveAt = Date.now(); }
  }
  if (dupe) { if (el) el.remove(); return; }
  if (!el) { el = document.createElement('div'); el.className = 'w-msg assistant live pv'; chat.appendChild(el); }
  const body = lv.text ? para(lv.text).map((q) => (q.code ? `<div class="w-para"><pre>${esc(q.raw.replace(/^```\w*\n?|```$/g, ''))}</pre></div>` : `<div class="w-para"><p>${inline(q.raw).replace(/\n/g, '<br>')}</p></div>`)).join('') : '';
  const html = `${body}${lv.tool ? `<div class="muted small">⏳ prépare l'outil <b>${esc(lv.tool)}</b>…</div>` : ''}<div class="muted small">writing…</div>`;
  if (el.dataset.h !== html) { el.dataset.h = html; el.innerHTML = html; if (S.stick) { S.progAt = Date.now(); chat.scrollTop = chat.scrollHeight; } }
}
async function pollLive() {
  if (!root.closest('.view.active') || !S.ready) return;
  try { const r = await call('/api/work/live'); S.live = r.active && r.writing ? r : null; } catch { return; }
  renderLive();
}
setInterval(pollLive, 500);
setInterval(() => { if (S.busy || $('#w-asks')?.dataset.ids) pollAsks(); }, 1500);
// visages des bots : jamais le menu « Enregistrer l'image » du navigateur (les images des réponses, elles, le gardent)
document.addEventListener('contextmenu', (e) => { if (e.target.closest?.('img[src*="/v2/faces/"]')) e.preventDefault(); });
document.addEventListener('click', async (e) => {
  const b = e.target.closest('#w-asks [data-askr]'); if (!b) return;
  const card = b.closest('.w-ask'); const a = (S.asks || []).find((x) => x.id === card?.dataset.askid); if (!a) return;
  try { const d = await answerAsk(b, a, call); say(d === 'reject' ? 'Commande refusée : le bot en est informé.' : d === 'always' ? 'Autorisé, et retenu pour ce salon.' : 'Autorisé pour cette fois.'); } catch (er) { say(er.message, 'error'); }
  $('#w-asks').dataset.ids = ''; pollAsks();
});
async function pollTimings() {
  if (!root.closest('.view.active') || !S.ready) return;
  try { const t = await call('/api/work/timings'); if (t.length !== S.timings.length || t.at(-1)?.end !== S.timings.at(-1)?.end) { S.timings = t; renderChat(true); } } catch { /* serveur pas prêt */ }
}
setInterval(pollTimings, 2500);
// Les bips suivent le texte AFFICHÉ : tout ce qui apparaît dans la conversation (en direct, ou par rechargement) est « dit », une seule fois.
// Au premier affichage d'une session, ce qui s'y trouve déjà est muet. Clé = position du message (stable d'un rechargement à l'autre).
function speakGrowth() {
  if (S.seenFor !== S.cur) { S.seenFor = S.cur; S.seenLen = new Map(); S.seedNext = true; }
  const seed = S.seedNext && S.msgs.length > 0;
  S.msgs.forEach((m, i) => {
    if (m.role !== 'assistant') return;
    m.parts.forEach((p, pi) => {
      if (p.k !== 'text') return;
      const key = `${i}:${pi}`; const len = p.text.length; const from = seed ? len : (S.seenLen.get(key) ?? 0);
      if (len > from && !(Date.now() - (S.liveAt || 0) < 20000)) blip(p.text.slice(from), S.per?.active); // déjà « dit » pendant l'aperçu : pas une 2e fois à l'arrivée du message
      S.seenLen.set(key, len);
    });
  });
  if (S.msgs.length) S.seedNext = false;
}
// ---- salon : réglages du fil (ambiance, consigne, sujets à éviter) et meneur
const roomOf = (dir, sid) => metaOf(dir).threads?.[sid]?.room || {};
// présents dans le salon : bots posés sur le projet, invités dans le fil, ou qui y ont déjà parlé (sauf ceux qu'on a fait sortir)
// ordre des bots du salon (colonne de droite) : celui du haut a le focus et répond quand on ne vise personne
function castOf(dir, sid) {
  const pres = presentIn(dir, sid); const order = (roomOf(dir, sid).order || []).filter((b) => pres.includes(b));
  const rest = pres.filter((b) => !order.includes(b)).sort((a, b) => (a === S.per?.active ? -1 : b === S.per?.active ? 1 : 0));
  return [...order, ...rest];
}
// clic droit sur un visage de bot dans le salon : le retirer du salon (de tous ses fils), ou ouvrir sa fiche
function botCtx(e, dir, bot) {
  document.querySelector('.w-tmenu')?.remove();
  const m = document.createElement('div'); m.className = 'w-tmenu'; m.style.left = `${Math.min(e.clientX, innerWidth - 240)}px`; m.style.top = `${e.clientY}px`;
  m.innerHTML = `<button data-a="at">@ Appeler ${esc(botName(bot))} dans le message</button><button data-a="out">✕ Retirer ${esc(botName(bot))} du salon</button><button data-a="card">⚙ Sa fiche</button>`;
  document.body.appendChild(m);
  m.querySelector('[data-a="at"]').onclick = () => { m.remove(); mentionBot(bot); };
  m.querySelector('[data-a="card"]').onclick = () => { m.remove(); CARD.open(bot); };
  m.querySelector('[data-a="out"]').onclick = async () => {
    m.remove(); const rest = presentIn(dir).filter((b) => b !== bot);
    if (!rest.length) { say('Un salon garde au moins un bot : invites-en un autre avant de retirer celui-ci.', 'error'); return; }
    await patchMeta(dir, { removeBot: bot });
    if (S.per?.active === bot) await useBot(castOf(dir, S.cur)[0] || rest[0]);
    say(`${botName(bot)} quitte le salon.`); S.rendered = []; renderChat(true);
  };
  setTimeout(() => document.addEventListener('mousedown', function off(ev) { if (!ev.target.closest('.w-tmenu')) { m.remove(); document.removeEventListener('mousedown', off); } }), 0);
}
// « @ Appeler » : ajoute @Nom en tête du message (là où PAIZ lit les appels), après ceux déjà présents ; taper @ marche toujours
function mentionBot(bot) {
  const ta = $('#w-text'); if (!ta) return;
  const name = botName(bot); const tag = /^[\p{L}\p{N}_-]+$/u.test(name) ? name : bot;
  const lead = (ta.value.match(/^(\s*@[\p{L}\p{N}_-]+[,:]?\s*)*/u) || [''])[0];
  if (!new RegExp(`@${tag}(?![\\p{L}\\p{N}_-])`, 'iu').test(lead)) ta.value = `${lead.trimEnd()}${lead.trim() ? ' ' : ''}@${tag} ${ta.value.slice(lead.length)}`;
  ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); ta.dispatchEvent(new Event('input', { bubbles: true }));
}
function setFocus(dir, sid, bot) { const c = castOf(dir, sid).filter((b) => b !== bot); patchMeta(dir, { thread: { sid, room: { order: [bot, ...c] } } }); }
function renderCast() {
  const el = $('#w-cast'); if (!el) return;
  const dir = curDir() || S.folder || ''; const sid = S.cur; const cast = dir ? castOf(dir, sid) : []; // sans fil ouvert : les bots du salon quand même
  if (cast.length < 2) { // un seul bot : le grand visage, et le ＋ en dessous pour en inviter d'autres
    $('#w-face')?.classList.remove('hidden'); $('#w-wrap')?.classList.remove('cast-on');
    if (!dir) { el.innerHTML = ''; el.hidden = true; el.dataset.sig = ''; return; }
    if (el.dataset.sig !== 'solo') { el.dataset.sig = 'solo'; el.className = 'w-cast solo'; el.innerHTML = '<button class="w-castadd" id="w-castadd" title="Inviter un bot dans ce salon">＋</button>'; el.querySelector('#w-castadd').onclick = (e) => openInvite(e.currentTarget); }
    el.hidden = false; return;
  }
  el.className = 'w-cast';
  el.hidden = false; $('#w-face')?.classList.add('hidden'); $('#w-wrap')?.classList.add('cast-on'); // à plusieurs, la pile remplace le grand visage
  const sig = cast.join(',') + '|' + S.per?.active; if (el.dataset.sig === sig) return; el.dataset.sig = sig;
  el.innerHTML = cast.map((b, i) => `<button class="w-castb ${i === 0 ? 'focus' : ''}" data-cast="${esc(b)}" title="${esc(botName(b))}${i === 0 ? ' · a le focus : répond quand tu ne vises personne · clic : sa fiche' : ' · clic : lui donner le focus · glisser : changer l’ordre'}"><img src="/v2/faces/${esc(faceOf(b))}-normal.webp" alt="" draggable="false"><span>${esc(botName(b))}</span></button>`).join('') + '<button class="w-castadd" id="w-castadd" title="Inviter un bot dans ce salon">＋</button>';
  el.querySelector('#w-castadd').onclick = (e) => openInvite(e.currentTarget);
  el.querySelectorAll('[data-cast]').forEach((b) => {
    b.oncontextmenu = (e) => { e.preventDefault(); botCtx(e, dir, b.dataset.cast); };
    b.onpointerdown = (e) => { // glisser verticalement pour réordonner ; un simple clic donne le focus
      if (e.button !== 0) return; // clic droit : le menu du bot, sans toucher à son rang
      e.preventDefault(); const y0 = e.clientY; let moved = false; const h = b.offsetHeight + 6;
      const mv = (ev) => { const dy = ev.clientY - y0; if (Math.abs(dy) > 5) moved = true; if (moved) { b.style.transform = `translateY(${dy}px)`; b.classList.add('drag'); } };
      const up = (ev) => {
        removeEventListener('pointermove', mv); removeEventListener('pointerup', up); b.style.transform = ''; b.classList.remove('drag');
        const id = b.dataset.cast; const list = castOf(dir, sid);
        if (!moved) { if (list[0] !== id) { setFocus(dir, sid, id); useBot(id); } else CARD.open(id); return; } // clic sur celui du haut : sa fiche
        const from = list.indexOf(id); const to = Math.max(0, Math.min(list.length - 1, from + Math.round((ev.clientY - y0) / h)));
        list.splice(from, 1); list.splice(to, 0, id);
        patchMeta(dir, { thread: { sid, room: { order: list } } }); useBot(list[0]);
      };
      addEventListener('pointermove', mv); addEventListener('pointerup', up);
    };
  });
}
function presentIn(dir, sid) {
  // les bots appartiennent au salon : ceux qu'on y a posés, plus ceux qui ont déjà parlé dans ses fils (un retrait les enlève partout)
  const m = metaOf(dir); const known = new Set(botList().map((b) => b.id));
  const fromThreads = Object.values(m.threads || {}).flatMap((t) => (t.bots || []).filter((b) => !(t.left || []).includes(b)));
  return [...new Set([...(m.bots || []), ...fromThreads])].filter((b) => known.has(b));
}
const MOOD = { calme: { cap: 0, hour: 0 }, normal: { cap: 1, hour: 6 }, anime: { cap: 2, hour: 12 } };
async function meneur(sid) {
  if (sid !== S.cur || S.busy) return;
  const dir = sessionDir(); if (!dir) return;
  const room = roomOf(dir, sid); const mood = MOOD[room.mood] ? room.mood : 'calme'; const lim = MOOD[mood];
  if (!lim.cap) return;
  await loadMessages();
  const present = presentIn(dir, sid);
  if (present.length < 2) return;
  const t = (S.turn ||= { autos: 0, focus: '', locked: false });
  const log = ((S.autoLog ||= {})[sid] ||= []).filter((x) => Date.now() - x < 3600000); S.autoLog[sid] = log;
  const canSpeak = t.autos < lim.cap && log.length < lim.hour && !(t.locked && mood === 'normal');
  const lastA = [...S.msgs].reverse().find((m) => m.role === 'assistant');
  const msgs = S.msgs.slice(-8).filter((m) => !(m.role === 'user' && isTurn(m.parts[0]?.text))).map((m) => ({ who: m.role === 'user' ? 'user' : (botOfMsg(m.id) || S.per?.active || ''), text: stripNote(parseQuote(m.parts.filter((p) => p.k === 'text').map((p) => p.text).join(' '))?.rest ?? m.parts.filter((p) => p.k === 'text').map((p) => p.text).join(' ')) }));
  let r; try { r = await call('/api/room/next', 'POST', { msgs, present, focus: t.focus, locked: t.locked, room }); } catch { return; }
  if (lastA && r.reactions?.length) { addReacts(lastA.id, r.reactions); renderChat(true); }
  if (!r.next || !canSpeak || sid !== S.cur || S.busy) return;
  t.autos++; log.push(Date.now());
  if (await useBot(r.next)) await sendNow(turnText(botName(r.next), r.why || 'tu as quelque chose de neuf à apporter'), [], false);
}
// le panneau 🎭 Salon : ambiance, consigne, sujets à éviter par bot, confidentialité du projet
// « ＋ » de la colonne des bots : juste la liste des bots existants (visage + nom) ; un clic l'invite dans le salon.
// On ne crée pas de bot ici : ça se fait seulement sur l'accueil (« Nouveau SALT »). Les réglages du salon restent sous 🎭 Salon.
function openInvite(btn) {
  document.querySelector('.w-invpop')?.remove();
  const dir = curDir() || S.folder || ''; if (!dir) return;
  const here = presentIn(dir, S.cur); const list = botList().filter((b) => !here.includes(b.id));
  const el = document.createElement('div'); el.className = 'w-invpop';
  el.innerHTML = `<div class="w-invh">Inviter dans le salon</div>${list.length ? list.map((b) => `<button class="w-invb" data-inv="${esc(b.id)}"><img src="/v2/faces/${esc(faceOf(b.id))}-normal.webp" alt="" draggable="false"><span>${esc(b.name)}</span></button>`).join('') : '<div class="muted small w-inv0">Tous les bots sont déjà là. Un nouveau bot se crée sur l’accueil (Nouveau SALT).</div>'}`;
  document.body.appendChild(el);
  const r = btn.getBoundingClientRect(); el.style.top = `${Math.min(r.top, innerHeight - el.offsetHeight - 10)}px`; el.style.right = `${innerWidth - r.left + 8}px`;
  el.querySelectorAll('[data-inv]').forEach((b) => { b.onclick = async () => { el.remove(); await patchMeta(dir, { addBot: b.dataset.inv }); say(`${botName(b.dataset.inv)} rejoint le salon.`); renderCast(); }; });
  setTimeout(() => document.addEventListener('mousedown', function off(ev) { if (!ev.target.closest('.w-invpop')) { el.remove(); document.removeEventListener('mousedown', off); } }), 0);
}
function openRoom(btn) {
  document.querySelector('.w-roompop')?.remove();
  const dir = curDir(); const sid = S.cur; if (!dir || !sid) { say('Ouvre d’abord un fil.'); return; }
  const room = roomOf(dir, sid); const bots = [...new Set([...presentIn(dir, sid), S.per?.active].filter(Boolean))];
  const pv = metaOf(dir).privacy || 'ouvert';
  const el = document.createElement('div'); el.className = 'w-roompop';
  el.innerHTML = `<h4>🎭 Salon de ce fil</h4>
    <div class="w-rrow"><b>Ambiance</b>${[['calme', 'Calme', 'Seul le bot visé répond'], ['normal', 'Normal', 'Un autre peut ajouter une réplique, s’il a du neuf ; réactions'], ['anime', 'Animé', 'Jusqu’à deux répliques spontanées']].map(([k, l, d]) => `<button class="w-rmood ${(room.mood || 'calme') === k ? 'on' : ''}" data-mood="${k}" title="${esc(d)}">${l}</button>`).join('')}</div>
    <div class="w-rrow"><b>Présents</b>${botList().map((b) => `<button class="w-rbot ${bots.includes(b.id) ? 'on' : ''}" data-rbot="${esc(b.id)}" title="${bots.includes(b.id) ? 'Faire sortir' : 'Inviter'} ${esc(b.name)}"><img src="/v2/faces/${esc(faceOf(b.id))}-normal.webp" alt="">${esc(b.name)}</button>`).join('')}</div>
    <label class="w-rrow col"><b>Consigne du salon</b><textarea class="input" id="w-rbrief" rows="3" placeholder="Ex. : partie de JDR médiéval. Chaque bot joue un personnage et parle en son nom ; aparté hors-jeu seulement entre (HRP).">${esc(room.brief || '')}</textarea></label>
    <div class="w-rrow col"><b>Sujets à éviter</b>${bots.map((b) => `<label class="w-ravoid"><img src="/v2/faces/${esc(faceOf(b))}-normal.webp" alt="">${esc(botName(b))}<input class="input" data-avoid="${esc(b)}" value="${esc(room.avoid?.[b] || '')}" placeholder="rien"></label>`).join('')}<small class="muted">Tu peux aussi le dire dans la discussion : « arrête de parler de… »</small></div>
    <label class="w-rrow"><b>Ce projet, ailleurs</b><select class="input" id="w-rpriv"><option value="ouvert" ${pv === 'ouvert' ? 'selected' : ''}>Ouvert : les bots peuvent en reparler</option><option value="discret" ${pv === 'discret' ? 'selected' : ''}>Discret : en termes vagues</option><option value="prive" ${pv === 'prive' ? 'selected' : ''}>Privé : rien ne sort</option></select></label>
    <div class="w-rrow end"><button class="btn small ghost" id="w-rx">Annuler</button><button class="btn small primary" id="w-rok">Enregistrer</button></div>`;
  document.body.appendChild(el);
  const r = btn.getBoundingClientRect(); el.style.left = `${Math.max(8, Math.min(innerWidth - 440, r.left))}px`; el.style.bottom = `${innerHeight - r.top + 8}px`;
  let mood = room.mood || 'calme';
  el.querySelectorAll('[data-mood]').forEach((b) => { b.onclick = () => { mood = b.dataset.mood; el.querySelectorAll('[data-mood]').forEach((x) => x.classList.toggle('on', x === b)); }; });
  const inv = new Set(bots);
  el.querySelectorAll('[data-rbot]').forEach((b) => { b.onclick = () => { const id = b.dataset.rbot; if (inv.has(id)) inv.delete(id); else inv.add(id); b.classList.toggle('on', inv.has(id)); }; });
  el.querySelector('#w-rx').onclick = () => el.remove();
  el.querySelector('#w-rok').onclick = async () => {
    const avoid = {}; el.querySelectorAll('[data-avoid]').forEach((i) => { avoid[i.dataset.avoid] = i.value; });
    const pr = el.querySelector('#w-rpriv').value; el.remove();
    await patchMeta(dir, { thread: { sid, room: { mood, brief: el.querySelector('#w-rbrief').value, avoid } }, ...(pr !== pv ? { privacy: pr } : {}) });
    for (const b of inv) if (!bots.includes(b)) await patchMeta(dir, { addBot: b });
    for (const b of bots) if (!inv.has(b)) await patchMeta(dir, { removeBot: b });
    say(`Salon : ${mood === 'calme' ? 'calme' : mood === 'normal' ? 'normal' : 'animé'}.`);
  };
}
// ---- répondre à un message : extrait cité au-dessus de la saisie
function startReply(m, snippet) {
  const bot = m.role === 'assistant' ? (botOfMsg(m.id) || S.per?.active || '') : '';
  const sn = stripNote(parseQuote(snippet)?.rest ?? snippet).trim(); if (!sn) return;
  S.reply = { who: m.role === 'assistant' ? botName(bot) || 'Bot' : 'Moi', bot, snippet: sn, id: m.id };
  renderReply(); $('#w-text')?.focus();
}
function renderReply() {
  const el = $('#w-reply'); if (!el) return;
  if (!S.reply) { el.hidden = true; el.innerHTML = ''; return; }
  const r = S.reply;
  el.hidden = false;
  el.innerHTML = `<button class="w-quote" data-rjump="1" title="Voir le message d'origine"><b>↩ ${esc(r.who)}${r.bot ? ` <small>· c’est ${esc(r.who)} qui répondra</small>` : ''}</b><span>${esc(r.snippet.length > 200 ? r.snippet.slice(0, 200) + '…' : r.snippet)}</span></button><button class="w-sx" data-rx="1" title="Ne plus répondre à ce message">✕</button>`;
  el.querySelector('[data-rx]').onclick = () => { S.reply = null; renderReply(); };
  el.querySelector('[data-rjump]').onclick = () => jumpTo(r.snippet.slice(0, 80));
}
function jumpTo(snippet, from) { // saute au message qui contient l'extrait (le plus récent avant celui d'où on part)
  const chat = $('#w-chat'); if (!chat) return;
  const key = String(snippet || '').replace(/…$/, '').trim().slice(0, 60); if (!key) return;
  const all = [...chat.querySelectorAll('.w-msg')]; const stop = from ? all.indexOf(from) : all.length;
  const hit = all.slice(0, stop < 0 ? all.length : stop).reverse().find((el) => el !== from && (el.querySelector('.w-quote') ? [...el.children].filter((c) => !c.classList.contains('w-quote')).map((c) => c.textContent).join(' ') : el.textContent).includes(key));
  if (!hit) { say('Message d’origine introuvable (fermé, ou plus ancien que ce qui est chargé).'); return; }
  S.stick = false; hit.scrollIntoView({ behavior: 'smooth', block: 'center' }); hit.classList.remove('w-flash'); void hit.offsetWidth; hit.classList.add('w-flash');
}
// citer seulement un bout : sélectionner du texte dans un message fait apparaître « ↩ Citer »
function mountQuotePick() {
  const chat = $('#w-chat'); if (!chat || chat.dataset.qp) return; chat.dataset.qp = '1';
  const btn = document.createElement('button'); btn.className = 'btn small primary w-qpick'; btn.textContent = '↩ Citer'; btn.hidden = true; document.body.appendChild(btn);
  let pick = null;
  const hide = () => { pick = null; btn.hidden = true; };
  // seulement après une vraie sélection à la souris, dans le texte d'un message (pas dans un encart de citation)
  chat.addEventListener('mouseup', () => setTimeout(() => {
    const sel = document.getSelection(); const t = sel && !sel.isCollapsed ? sel.toString().trim() : '';
    const a = sel?.anchorNode?.parentElement; const node = a?.closest?.('.w-msg');
    if (!t || !node || !chat.contains(node) || node.classList.contains('live') || a.closest('.w-quote, .w-mc, .w-who') || !node.contains(sel.focusNode)) { hide(); return; }
    const r = sel.getRangeAt(0).getBoundingClientRect(); pick = { id: node.dataset.id, t };
    btn.style.left = `${Math.min(innerWidth - 90, r.right + 6)}px`; btn.style.top = `${Math.max(8, r.top - 34)}px`; btn.hidden = false;
  }, 0));
  document.addEventListener('selectionchange', () => { const sel = document.getSelection(); if (!sel || sel.isCollapsed) hide(); });
  chat.addEventListener('scroll', hide, { passive: true });
  document.addEventListener('mousedown', (e) => { if (e.target !== btn && !chat.contains(e.target)) hide(); });
  btn.onmousedown = (e) => e.preventDefault();
  btn.onclick = () => { const m = pick && S.msgs.find((q) => q.id === pick.id); if (m) startReply(m, pick.t); btn.hidden = true; document.getSelection()?.removeAllRanges(); };
}
// « @ » dans la saisie : liste des bots à appeler
function mountMention() {
  const ta = $('#w-text'); const pop = $('#w-at'); if (!ta || !pop || ta.dataset.at) return; ta.dataset.at = '1';
  let list = []; let idx = 0;
  const close = () => { pop.hidden = true; list = []; };
  const pickAt = (b) => { const v = ta.value; const pos = ta.selectionStart; const start = v.slice(0, pos).search(/@[\p{L}\p{N}_-]*$/u); ta.value = `${v.slice(0, start)}@${b.name} ${v.slice(pos)}`; const c = start + b.name.length + 2; ta.setSelectionRange(c, c); close(); ta.focus(); };
  ta.addEventListener('input', () => {
    const m = ta.value.slice(0, ta.selectionStart).match(/(^|\s)@([\p{L}\p{N}_-]*)$/u); if (!m) { close(); return; }
    const q = m[2].normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    list = botList().filter((b) => b.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().startsWith(q)); idx = 0;
    if (!list.length) { close(); return; }
    pop.innerHTML = `<div class="muted small">Qui doit répondre ? (plusieurs @ = chacun son tour)</div>${list.map((b, i) => `<button data-at="${esc(b.id)}" class="${i === 0 ? 'on' : ''}"><img src="/v2/faces/${esc(faceOf(b.id))}-normal.webp" alt="">${esc(b.name)}</button>`).join('')}`;
    pop.hidden = false;
    pop.querySelectorAll('[data-at]').forEach((x) => { x.onmousedown = (e) => { e.preventDefault(); pickAt(list.find((b) => b.id === x.dataset.at)); }; });
  });
  ta.addEventListener('keydown', (e) => {
    if (pop.hidden || !list.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); idx = (idx + (e.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length; pop.querySelectorAll('[data-at]').forEach((x, i) => x.classList.toggle('on', i === idx)); }
    else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); e.stopImmediatePropagation(); pickAt(list[idx]); }
    else if (e.key === 'Escape') close();
  }, true);
  ta.addEventListener('blur', () => setTimeout(close, 150));
}
function renderChat(force) {
  if (raf && !force) return;
  const run = () => {
    raf = 0;
    const chat = $('#w-chat'); if (!chat) return;
    const wasStick = S.stick;
    speakGrowth();
    chat.querySelector('.w-msg.pv')?.remove();
    // ne rebâtit que les messages modifiés : la sélection de texte ailleurs n'est pas perdue
    S.rendered ||= [];
    // clé STABLE de chaque message (rôle + texte + n-ième occurrence) : les identifiants changent entre l'affichage direct et le rechargement,
    // le contenu non. C'est elle qui garde un message fermé fermé d'une visite à l'autre.
    const seen = new Map();
    for (const q of S.msgs) {
      const sig = `${q.role}|${q.parts.map((p) => (p.k === 'text' ? p.text : p.name)).join(' ').slice(0, 120)}|${(q.error || '').slice(0, 40)}`;
      const n = (seen.get(sig) || 0) + 1; seen.set(sig, n); q.hkey = `${sig}#${n}`;
    }
    S.msgs.forEach((m, i) => {
      const html = msgHtml(m, S.msgs[i - 1]);
      if (S.rendered[i] === html && chat.children[i]) return;
      S.rendered[i] = html;
      if (chat.children[i]) { chat.children[i].insertAdjacentHTML('afterend', html); chat.children[i].remove(); } else chat.insertAdjacentHTML('beforeend', html);
    });
    while (chat.children.length > S.msgs.length) chat.lastChild.remove();
    S.rendered.length = S.msgs.length;
    renderLive();
    if (wasStick) { S.progAt = Date.now(); chat.scrollTop = chat.scrollHeight; }
    else if (S.busy) $('#w-down').classList.remove('hidden');
  };
  if (force) run(); else raf = requestAnimationFrame(run);
}
// Pré-chauffe du salon ouvert, dans la barre du haut à côté des jauges (garde le modèle et le service prêts d'avance)
function renderQuick(s) {
  const q = document.getElementById('v2-quick'); if (!q) return;
  const dir = S.home ? '' : (s?.location?.directory || S.folder || '');
  if (!dir) { if (q.dataset.sig !== '') { q.dataset.sig = ''; q.innerHTML = ''; } return; }
  const on = normDir(dir) === normDir(HOME.preheatDir() || '');
  const sig = `${dir}|${on}`; if (q.dataset.sig === sig) return; q.dataset.sig = sig;
  q.innerHTML = `<label class="v2-qpre" title="Pré-chauffe : garde le service et le modèle prêts d’avance pour ce salon, même au démarrage de PAIZ (un seul salon à la fois). Le premier message répond sans attendre le chargement."><span class="v2-qpt">Pré-chauffe</span> ${switchHtml('v2-qpre', on, on ? 'Couper la pré-chauffe' : 'Pré-chauffer ce salon')}</label>`;
  q.querySelector('#v2-qpre').onclick = async (e) => { const sw = e.currentTarget; sw.classList.toggle('on', !on); sw.disabled = true; await HOME.setPreheat(on ? '' : dir); q.dataset.sig = 'x'; renderQuick(S.sessions.find((x) => x.id === S.cur)); };
}
function renderHead() {
  if (S.renaming) return;
  const s = S.sessions.find((x) => x.id === S.cur);
  const sm = s?.model; const cloud = !!sm && sm.providerID && sm.providerID !== 'paiz';
  const modelBtn = S.cur ? `<button class="btn small ghost w-modelbtn ${cloud ? 'cloud' : ''}" id="w-modelbtn" title="Modèle de cette session : local ou cloud gratuit (OpenCode) ; charger ou décharger le modèle local"><i class="w-engdot ${engState()}"></i>${cloud ? `☁ ${esc(sm.id)}` : `🖥 ${esc(S.st?.engine?.lastAssetName || 'Local')}`} ▾</button>` : '';
  const tabs = S.tabsBy[S.cur || ''] || [];
  if (S.tab !== 'chat' && !tabs.some((x) => x.id === S.tab)) S.tab = 'chat';
  const chatTitle = (S.cur || S.folder ? `<b>${esc(s?.title || 'Nouvelle session')}</b> <span class="muted">${esc(s?.location?.directory || S.folder)}</span>` : (S.st?.oc?.running ? `<b>🧪 Test :</b> ${testModelHtml()} <span class="muted">· aucun projet ni session sélectionné</span>` : '<span class="muted">Sélectionne un projet et une session.</span>'));
  const title = chatTitle;
  // son des voix (bips) : coupure et volume toujours à portée de main
  const snd = blipSettings();
  const sndCtl = `<span class="w-snd" title="Sons des voix (bips pendant que le texte s’affiche)"><button class="w-sndb" id="w-sndb" title="${snd.on ? 'Couper le son des voix' : 'Remettre le son des voix'}">${snd.on ? (snd.vol > 0.5 ? '🔊' : '🔉') : '🔇'}</button><input type="range" id="w-sndv" min="0" max="100" value="${Math.round(snd.vol * 100)}" title="Volume des voix" ${snd.on ? '' : 'disabled'}></span>`;
  const html = `<div class="w-tabs"><button class="w-tab ${S.tab === 'chat' ? 'active' : ''}" data-tab="chat" title="Retour à la conversation">${title}</button>${tabs.map((t) => `<div class="w-tab ${S.tab === t.id ? 'active' : ''} ${t.fresh ? 'new' : ''}" data-tab="${t.id}" title="${esc(t.title)}">🖼 <span class="w-tab-t">${esc(t.title)}</span><button class="w-tab-x" data-closetab="${t.id}" title="Fermer l'aperçu">✕</button></div>`).join('')}<span class="grow"></span>${sndCtl}${modelBtn}</div>`;
  if (html !== S.headSig) {
    S.headSig = html; $('#w-head').innerHTML = html; TB?.refreshTodo?.();
    paintFace();
    if ($('#w-face')) $('#w-face').onclick = () => CARD.open(S.per?.active || 'assistant'); // la fiche SALT (nouvelle), plus l'ancienne
    if ($('#w-face')) $('#w-face').oncontextmenu = (e) => { e.preventDefault(); const d = sessionDir() || S.folder || ''; if (d) botCtx(e, d, S.per?.active || 'assistant'); else CARD.open(S.per?.active || 'assistant'); }; // clic droit : le menu du bot (pas celui du navigateur)
    if ($('#w-modelbtn')) $('#w-modelbtn').onclick = openModelMenu;
    $('#w-sndb').onclick = () => { const on = !blipSettings().on; setBlipSettings({ on }); if (!on) stopBlips(); S.headSig = ''; renderHead(); };
    $('#w-sndv').oninput = (e) => { setBlipSettings({ vol: Number(e.target.value) / 100 }); const b = $('#w-sndb'); if (b) b.textContent = Number(e.target.value) > 50 ? '🔊' : '🔉'; };
    $('#w-sndv').onchange = () => { blip('Volume.', S.per?.active, true); S.headSig = ''; renderHead(); };
    $('#w-head').querySelectorAll('[data-tab]').forEach((el) => { el.onclick = (e) => { const x = e.target.closest('[data-closetab]'); if (x) { S.tabsBy[S.cur || ''] = (S.tabsBy[S.cur || ''] || []).filter((q) => q.id !== x.dataset.closetab); if (S.tab === x.dataset.closetab) S.tab = 'chat'; S.headSig = ''; renderHead(); return; } if (S.tab === el.dataset.tab) return; S.tab = el.dataset.tab; S.headSig = ''; renderHead(); }; });
  }
  renderQuick(s);
  syncPrev();
  window.paizActiveDir = (S.cur || S.folder) ? (s?.location?.directory || S.folder || '') : ''; // lu par l'onglet Découvrir (destination « projet actif »)
  $('#w-hint')?.classList.toggle('hidden', !!(S.cur || S.folder) || testOn());
  $('#w-testbtn')?.classList.toggle('primary', !S.cur && !S.folder);
}
// ---- consommation de jetons (local / distant)
const nf = (n) => Number(n || 0).toLocaleString('fr-FR');
// état du moteur local, affiché dans la pastille du modèle (et son menu : charger / décharger)
function engState() { const e = S.st?.engine; return e?.loading || (e?.running && !e?.responding) ? 'load' : e?.responding ? 'on' : 'off'; }
function engineItem() {
  const st = engState();
  return `<div class="w-mh">Moteur local</div><button class="w-mi w-engmi" id="w-engmi" ${st === 'load' ? 'disabled' : ''}><b>${st === 'on' ? '⏏ Décharger le modèle' : st === 'load' ? '⏳ Chargement…' : '▶ Charger le modèle'}</b><span class="muted small">${st === 'on' ? 'libère la mémoire ; il se recharge au prochain message' : 'prépare le modèle local maintenant, sans attendre le premier message'}</span></button>`;
}
async function openUsage() {
  document.getElementById('w-usage')?.remove();
  const ov = document.createElement('div'); ov.id = 'w-usage'; ov.className = 'w-usage-ov';
  ov.innerHTML = '<div class="w-usage"><div class="w-usage-h"><b>📊 Consommation de jetons</b><span class="grow"></span><button class="btn small ghost" id="wu-x">✕</button></div><div id="wu-body" class="muted" style="padding:14px">Calcul…</div></div>';
  document.body.appendChild(ov); ov.onclick = (e) => { if (e.target === ov) ov.remove(); }; $('#wu-x').onclick = () => ov.remove();
  let u; try { u = await call('/api/work/usage'); } catch (e) { $('#wu-body').innerHTML = `<div class="w-err">${esc(e.message)}</div>`; return; }
  let per = 'today';
  const block = (title, kind, list, tot, note) => `<div class="wu-block ${kind}"><h4>${title}</h4>${list.length ? `<table class="wu-t"><thead><tr><th>Modèle</th><th class="n">Réponses</th><th class="n">Lus (entrée)</th><th class="n">Produits (sortie)</th></tr></thead><tbody>${list.filter((m) => m[per].msgs).map((m) => `<tr><td>${esc(m.name)}</td><td class="n">${nf(m[per].msgs)}</td><td class="n">${nf(m[per].in)}</td><td class="n"><b>${nf(m[per].out + m[per].reasoning)}</b>${m[per].errors ? ` <span class="badge danger" title="Réponses en erreur">${m[per].errors} err.</span>` : ''}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">Rien sur cette période.</td></tr>'}</tbody><tfoot><tr><td>Total ${kind === 'local' ? 'local' : 'distant'}</td><td class="n">${nf(tot[per].msgs)}</td><td class="n">${nf(tot[per].in)}</td><td class="n"><b>${nf(tot[per].out + tot[per].reasoning)}</b></td></tr></tfoot></table>` : '<p class="muted small">Aucune utilisation relevée.</p>'}${note || ''}</div>`;
  const paint = () => {
    $('#wu-body').innerHTML = `<div class="wu-per">${[['today', "Aujourd'hui"], ['week', '7 jours'], ['all', 'Tout']].map(([k, l]) => `<button class="btn small ${per === k ? 'primary' : ''}" data-per="${k}">${l}</button>`).join('')}</div>
      ${block('🖥 Local', 'local', u.local, u.total.local, '')}
      ${block('☁ Distant', 'remote', u.remote, u.total.remote, u.errors.length ? `<div class="muted small" style="margin-top:8px"><b>Dernières erreurs distantes</b> (quota atteint, refus…)${u.errors.map((e) => `<div class="wu-err ${e.exhausted ? 'ex' : ''}">${e.exhausted ? '⛔ <b>Blocage probable (quota)</b> · ' : ''}${new Date(e.t).toLocaleString('fr-FR')} · ${esc(e.model)} · ${esc(e.type)}${e.message ? ` — ${esc(e.message)}` : ''}<br><span>Jetons produits par ce modèle avant : <b>${nf(e.before.h1)}</b> sur 1 h · <b>${nf(e.before.h5)}</b> sur 5 h · <b>${nf(e.before.h24)}</b> sur 24 h <i>(indicatif)</i></span></div>`).join('')}</div>` : '')}
      <details class="wu-hours"><summary>Par heure (24 dernières heures, jetons produits)</summary><table class="wu-t"><thead><tr><th>Heure</th><th class="n">🖥 Local</th><th class="n">☁ Distant</th></tr></thead><tbody>${u.hourly.filter((x) => x.local || x.remote).reverse().map((x) => `<tr><td>${new Date(x.h).toLocaleString('fr-FR', { weekday: 'short', hour: '2-digit' })} h</td><td class="n">${nf(x.local)}</td><td class="n">${nf(x.remote)}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">Rien sur les dernières 24 h.</td></tr>'}</tbody></table></details>
      <p class="muted small">« Produits » = jetons écrits par le modèle (réflexion comprise). Relevé dans les sessions de l'écran Travail, toutes les 10 minutes et à l'ouverture de ce panneau (l'historique horaire est gardé même si une session est effacée)${u.since ? ` depuis le ${new Date(u.since).toLocaleDateString('fr-FR')}` : ''} (${u.sessions} session(s)) : effacer une session efface aussi son décompte. Le mode Test n'est pas compté.</p>`;
    $('#wu-body').querySelectorAll('[data-per]').forEach((b) => { b.onclick = () => { per = b.dataset.per; paint(); }; });
  };
  $('#wu-body').classList.remove('muted'); paint();
}
// ---- modèle de la session : local ou cloud gratuit d'OpenCode, changeable en cours de route
async function openModelMenu(e) {
  e.stopPropagation(); document.getElementById('w-modelmenu')?.remove();
  const s = S.sessions.find((x) => x.id === S.cur); if (!s) return;
  const cur = s.model || { providerID: 'paiz', id: 'local' };
  const m = document.createElement('div'); m.id = 'w-modelmenu'; m.className = 'w-modelmenu'; m.innerHTML = '<div class="muted small" style="padding:8px">Loading OpenCode free cloud models…</div>';
  const r = e.currentTarget.getBoundingClientRect(); m.style.top = `${r.bottom + 6}px`; m.style.right = `${Math.max(8, innerWidth - r.right)}px`;
  document.body.appendChild(m);
  const close = () => { m.remove(); document.removeEventListener('click', away, true); };
  const away = (ev) => { if (!m.contains(ev.target)) close(); };
  setTimeout(() => document.addEventListener('click', away, true), 0);
  let free = []; try { free = (await call('/api/work/models')).free; } catch (err) { m.innerHTML = `<div class="w-err" style="padding:8px">${esc(err.message)}</div>`; return; }
  const LV = { bad: ['🔴', 'données utilisées'], warn: ['🟡', 'conservé / limité'], ok: ['🟢', 'zéro rétention'], unk: ['⚪', 'non précisé'] };
  const item = (prov, id, label, sub, f) => `<button class="w-mi ${cur.providerID === prov && cur.id === id ? 'on' : ''}" data-p="${prov}" data-i="${esc(id)}"${f ? ` title="${esc(f.note)}"` : ''}><b>${label}</b><span class="muted small">${f ? `<span class="w-lv ${f.level}" title="${esc(f.note)}">${LV[f.level][0]} ${LV[f.level][1]}</span>${f.limit ? ` · ${esc(f.limit)}` : ''} · ` : ''}${sub || ''}</span></button>`;
  m.innerHTML = `<div class="w-mh">Modèle de cette session</div>${item('paiz', 'local', '🖥 Local', S.st?.engine?.lastAssetName ? esc(S.st.engine.lastAssetName) : 'ton modèle chargé dans PAIZ')}
    ${engineItem()}<div class="w-mh">☁ OpenCode Free Cloud Models</div>${free.length ? free.map((f) => item('opencode', f.id, esc(f.name), f.context ? `${Math.round(f.context / 1000)}k${f.tools ? '' : ' · sans outils'}` : '', f)).join('') : '<div class="muted small" style="padding:6px 10px">Aucun modèle gratuit disponible.</div>'}
    <div class="warn-box small" style="margin:6px"><span class="badge tw">cloud</span>&nbsp;Les messages et les fichiers lus par l'outil partent chez le fournisseur : 🔴 = données utilisées / journalisées, 🟡 = conservées ou limitées, 🟢 = zéro rétention annoncée (d'après la doc OpenCode, à vérifier). Passe la souris sur un modèle pour le détail.</div>
    <div class="muted small" style="margin:4px 8px 8px">💳 Aucun compte ni clé de paiement OpenCode n'est branché dans PAIZ : ces modèles passent par l'accès public gratuit, aucune facturation n'est possible. Les limites d'usage ne sont pas annoncées par OpenCode (sauf LongCat) : au-delà, attends-toi à un refus temporaire.</div>`;
  if ($('#w-engmi')) $('#w-engmi').onclick = async (ev) => { ev.stopPropagation(); close(); try { await call(engState() === 'on' ? '/api/work/engine/unload' : '/api/work/engine/load', 'POST', {}); } catch (err) { say(err.message, 'error'); } poll(); };
  m.querySelectorAll('.w-mi[data-p]').forEach((b) => { b.onclick = async () => {
    const prov = b.dataset.p; const id = b.dataset.i; close();
    if (prov === 'opencode' && !localStorage.getItem('paiz.cloudOk') && !confirm("Passer cette session sur un modèle cloud gratuit ?\n\nTes messages et les extraits de fichiers lus par le modèle partent sur Internet vers le fournisseur (via OpenCode). Rien ne reste privé sur ta machine pendant ce temps.\n\nTu pourras revenir au modèle local à tout moment (la conversation est conservée).")) return;
    if (prov === 'opencode') { try { localStorage.setItem('paiz.cloudOk', '1'); } catch { /* ignoré */ } }
    try { await call('/api/work/session-model', 'POST', { sessionID: S.cur, providerID: prov, id }); S.headSig = ''; await refreshSessions(); say(prov === 'paiz' ? 'Modèle local : les prochains messages utilisent ton modèle.' : `Modèle cloud « ${id} » : les prochains messages l'utilisent.`); } catch (err) { say(err.message, 'error'); }
  }; });
}
const GEARS = [[0, 'Auto'], [1, '1 😇 Ange'], [2, '2 🙂'], [3, '3 😐'], [4, '4 😠'], [5, '5 😡'], [6, '6 🤬 Ultra']];
const TPROFS = [['auto', '✨ Automatique'], ['chat', '💬 Discussion'], ['code', '⌨️ Code'], ['search', '🔎 Recherche'], ['full', '🧰 Complet']];
// ⚙ réglages généraux (colonne de droite) : ce qui vaut pour tous les bots
const PERMS = [
  ['auto', 'Auto', 'Le bot lance ses commandes seul, sauf celles qui envoient hors de la machine (git push, gh, curl…) ou effacent en masse (rm -r, git reset --hard…) : celles-là attendent ton accord.'],
  ['ask', 'Demander', 'Chaque commande du terminal attend ton accord. Plus sûr, plus lent : à garder pour un dossier précieux.'],
  ['free', 'Libre', 'Rien n’est demandé (les refus absolus restent : système, secrets, formatage…). À réserver aux dossiers jetables.'],
];
// commandes en attente de ton accord dans la discussion ouverte (OpenCode les retient jusqu'à la réponse)
async function pollAsks() {
  const box = $('#w-asks'); if (!box) return;
  if (!S.cur) { box.innerHTML = ''; return; }
  let list = []; try { const r = await call(`/oc/session/${encodeURIComponent(S.cur)}/permission`); list = r.data || r || []; } catch { return; }
  if (!Array.isArray(list)) list = [];
  const ids = list.map((a) => a.id).join(','); if (box.dataset.ids === ids) return; box.dataset.ids = ids;
  const dir = sessionDir() || S.folder || ''; const who = S.per?.profiles?.find((p) => p.id === S.per?.active)?.name || 'Le bot';
  S.asks = list.map((a) => ({ sid: a.sessionID || S.cur, id: a.id, resources: a.resources || [], save: a.save || [], dir }));
  box.innerHTML = S.asks.map((a) => askHtml(a, who, esc)).join('');
  if (S.asks.length) { try { blip('?', S.per?.active, true); } catch { /* sans son */ } }
}
function openGear(btn) {
  const old = document.getElementById('w-gearpop'); if (old) { old.remove(); return; }
  const st = S.st; const T = S.test; const isAuto = locate(st?.engine?.grid, st?.engine?.profile).where === 'auto';
  const s = S.sessions.find((x) => x.id === S.cur); const pdir = s?.location?.directory || S.folder || ''; const pon = !!pdir && normDir(pdir) === normDir(HOME.preheatDir());
  const em = S.eye?.mode || 'demand'; const snd = blipSettings();
  const pop = document.createElement('div'); pop.id = 'w-gearpop'; pop.className = 'w-botpop w-gearpop';
  const row = (lab, ctl, help) => `<div class="w-grow"><label class="w-sel">${lab} ${ctl}</label>${help ? `<div class="muted small">${help}</div>` : ''}</div>`;
  pop.innerHTML = `<div class="w-mh">⚙ Réglages généraux</div><div class="muted small" style="margin:-2px 0 8px">Valables pour tous les bots. Le caractère et le métier de chaque bot se règlent sur sa fiche (clic sur son visage).</div>
    <div class="w-gsec">Réponses</div>
    ${row('Réponse max', `<input class="input" id="wg-max" type="number" min="16" max="8192" value="${esc(T.max)}">`, 'Longueur maximale d’une réponse, en jetons (≈ ¾ de mot).')}
    ${row('Température', `<input class="input" id="wg-temp" type="number" min="0" max="2" step="0.1" value="${esc(T.temp)}">`, '0 = toujours la même réponse, 1 = plus d’imagination.')}
    <div class="w-gsec">Moteur</div>
    ${row('Vitesse', `<select id="wg-gear" ${isAuto ? '' : 'disabled'}>${GEARS.map(([v, l]) => `<option value="${v}" ${Number(st?.engine?.gear ?? 0) === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`, isAuto ? 'Combien de la machine le mode adaptatif peut prendre (le moteur se relance, la conversation est gardée).' : 'Se règle en mode adaptatif (pastille du modèle, en haut).')}
    ${row('Outils de l’agent', `<select id="wg-tprof">${TPROFS.map(([v, l]) => `<option value="${v}" ${(st?.tools?.profile || 'auto') === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`, 'Ce que l’agent a le droit de faire (lire des fichiers, chercher, coder…). Moins d’outils = prompt plus court = réponse qui démarre plus vite. Automatique éteint tout seul les outils qui ne servent jamais.')}
    ${pdir ? row('Pré-chauffe', switchHtml('wg-pre', pon, pon ? 'Couper' : 'Activer'), 'Garde le service et le modèle prêts d’avance pour ce salon, même au démarrage de PAIZ (un seul salon à la fois).') : ''}
    ${row('Œil (images)', `<select id="wg-eye"><option value="live" ${em === 'live' ? 'selected' : ''}>Toujours prêt</option><option value="demand" ${em === 'demand' ? 'selected' : ''}>À la demande</option><option value="off" ${em === 'off' ? 'selected' : ''}>Éteint</option></select>`, 'Le petit modèle qui regarde les images que tu envoies. À la demande : chargé pour une image, déchargé après 10 min.')}
    <div class="w-gsec">Autorisations du terminal</div>
    ${row('Mode', `<select id="wg-perm">${PERMS.map(([v, l]) => `<option value="${v}" ${(st?.permMode || 'auto') === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`, PERMS.find(([v]) => v === (st?.permMode || 'auto'))?.[2] || '')}
    <div class="w-gsec">Confort</div>
    ${row('Sons de dialogue', `${switchHtml('wg-snd', snd.on, snd.on ? 'Couper' : 'Activer')} <input type="range" id="wg-vol" min="0" max="100" value="${Math.round(snd.vol * 100)}" style="width:90px">`, 'Petits bips façon vieux jeux vidéo pendant que le texte s’affiche.')}`;
  document.body.appendChild(pop);
  const r = btn.getBoundingClientRect(); pop.style.top = `${r.top}px`; pop.style.right = `${innerWidth - r.left + 8}px`;
  pop.onclick = (e) => e.stopPropagation();
  setTimeout(() => document.addEventListener('click', function off() { pop.remove(); document.removeEventListener('click', off); }), 0);
  $('#wg-max').onchange = (e) => { T.max = Math.max(16, Number(e.target.value) || 1200); localStorage.setItem('paiz.bot.max', T.max); };
  $('#wg-temp').onchange = (e) => { const v = Number(e.target.value); T.temp = Number.isFinite(v) ? Math.min(2, Math.max(0, v)) : 0.7; localStorage.setItem('paiz.bot.temp', T.temp); };
  $('#wg-gear').onchange = async (e) => { try { await call('/api/work/engine/gear', 'POST', { gear: Number(e.target.value) }); say(`Vitesse : ${GEARS.find(([v]) => v === Number(e.target.value))?.[1]} (le moteur se relance)`); } catch (er) { say(er.message, 'error'); } poll(); };
  $('#wg-tprof').onchange = async (e) => { try { await chooseToolProfile(e.target.value); say(`Outils : profil « ${TPROFS.find(([v]) => v === e.target.value)?.[1]} » (pris en compte à la prochaine requête).`); } catch (er) { say(er.message, 'error'); } poll(); };
  if ($('#wg-pre')) $('#wg-pre').onclick = () => { HOME.setPreheat(pon ? '' : pdir); pop.remove(); };
  $('#wg-perm').onchange = async (e) => { try { const r = await call('/api/work/permmode', 'POST', { mode: e.target.value }); if (S.st) S.st.permMode = r.mode; say(`Autorisations : ${PERMS.find(([v]) => v === r.mode)?.[1]} (pris en compte au prochain message).`); pop.remove(); openGear(btn); } catch (er) { say(er.message, 'error'); } };
  $('#wg-eye').onchange = async (e) => { try { S.eye = await call('/api/eye', 'POST', { mode: e.target.value }); } catch (er) { say(er.message, 'error'); } };
  $('#wg-snd').onclick = () => { const on = !blipSettings().on; setBlipSettings({ on }); if (on) blip('Son activé.', S.per?.active, true); else stopBlips(); pop.remove(); openGear(btn); };
  $('#wg-vol').onchange = (e) => { setBlipSettings({ vol: Number(e.target.value) / 100, on: true }); blip('Volume.', S.per?.active, true); };
}
function renderControls() {
  const st = S.st; const eng = st?.engine; const act = st?.relay?.active; const as = act?.state;
  const paused = !!st?.relay?.paused || as === 'paused' || as === 'memory';
  const loading = !!eng?.loading || (eng?.running && !eng?.responding);
  const crashed = as === 'interrupted';
  const canResume = !act && !S.busy && S.cur && (['failed', 'interrupted'].includes(S.lastOutcome) || (S.msgs.at(-1)?.role === 'user'));
  const pp = crashed ? { l: '↻ Reprendre', t: 'Relancer le moteur : le travail repart de son dernier point de reprise', c: 'primary' }
    : as === 'pausing' ? { l: '⏳ Mise en pause…', t: 'Point de reprise en cours', c: '', d: true }
      : paused ? { l: '▶ Reprendre', t: 'Reprendre exactement là où le travail s\'est arrêté', c: 'primary' }
        : { l: '⏸ Pause', t: 'Mettre en pause avec un point de reprise', c: '' };
  const isAuto = locate(st?.engine?.grid, st?.engine?.profile).where === 'auto';
  const html = `
    <button class="btn big w-play" id="w-pp" title="Mettre en pause avec un point de reprise" ${paused || crashed || as === 'pausing' || !(S.busy || act) ? 'disabled' : ''}>${as === 'pausing' ? '⏳ Mise en pause…' : '⏸ Pause'}</button>
    <button class="btn big danger" id="w-stop" ${S.busy || st?.relay?.active || S.test.sending ? '' : 'disabled'}>■ Stop</button>
    <button class="btn big ${paused || crashed ? 'primary' : ''}" id="w-resume" title="${paused ? 'Reprendre exactement là où le travail s’est arrêté' : crashed ? 'Relancer le moteur : le travail repart de son dernier point de reprise' : 'Relancer le travail interrompu'}" ${paused || crashed || canResume ? '' : 'disabled'}>↻ Reprendre</button>
    <span class="grow"></span>
    ${loading ? '<span class="muted">Chargement du modèle…</span>' : ''}
    ${modeControlsHtml(st?.engine, st?.engine?.profile, { where: 'w-where', how: 'w-mode' })}
    <span class="muted small w-modehelp" title="${esc([st?.engine?.profileInfo?.[st?.engine?.profile]?.desc, st?.engine?.profileInfo?.[st?.engine?.profile]?.conso].filter(Boolean).join(String.fromCharCode(10)))}">${esc([st?.engine?.profileInfo?.[st?.engine?.profile]?.desc, st?.engine?.profileInfo?.[st?.engine?.profile]?.conso].filter(Boolean).join(' · '))}</span>`;
  if (html === S.ctlSig) return; // rien n'a changé : on ne touche pas aux boutons (une liste ouverte reste ouverte)
  S.ctlSig = html; $('#w-controls').innerHTML = html;
  wireModeControls(st?.engine, st?.engine?.profile, { where: 'w-where', how: 'w-mode' }, async (profile) => {
    if (!confirm(`Passer en mode « ${st?.engine?.profileInfo?.[profile]?.label || profile} » recharge le modèle${st?.relay?.active ? ' et interrompt le travail en cours' : ''}. Continuer ?`)) { S.ctlSig = ''; renderControls(); return; }
    try { await call('/api/work/engine/load', 'POST', { profile }); say('Rechargement du modèle…'); } catch (er) { say(er.message, 'error'); } poll();
  });
  $('#w-pp').onclick = async () => {
    try {
      await call('/api/work/pause', 'POST', { paused: true });
    } catch (e) { say(e.message, 'error'); }
    poll();
  };
  $('#w-stop').onclick = () => { if (S.test.sending) { S.test.ac?.abort(); return; } $('#w-modal').classList.remove('hidden'); };
  $('#w-resume').onclick = async () => {
    try {
      if (crashed) { if (!eng?.responding && !eng?.running) { await call('/api/work/engine/load', 'POST', {}); say('Rechargement du modèle, le travail reprendra de son dernier point de reprise…'); } } // le relais se rattache tout seul au même travail
      else if (paused) await call('/api/work/pause', 'POST', { paused: false });
      else await resume();
    } catch (e) { say(e.message, 'error'); }
    poll();
  };
}
function renderBar() {
  const st = S.st; const a = st?.relay?.active; const paused = st?.relay?.paused;
  let label = ''; let pct = 0; let right = '';
  if (paused) { label = 'En pause'; right = st.relay.held ? 'étape suivante retenue' : 'l\'étape en cours se termine'; pct = a ? a.progress : 0; }
  let cls = '';
  if (a) {
    label = paused ? label : (a.phase === 'chargement' ? 'Chargement du modèle en mémoire' : a.phase === 'lecture' ? (a.loaded && a.loadSec ? `Modèle chargé (${mmss(a.loadSec)}) · lecture du prompt` : 'Lecture du prompt') : 'Écriture');
    pct = a.progress;
    right = a.overrun ? `${mmss(a.stepElapsed)} · plus long que prévu (≈ ${mmss(a.stepEstimate)}), toujours en cours` : `${mmss(a.stepElapsed)} / ≈ ${mmss(a.stepEstimate)}${a.phase === 'ecriture' ? ` · ${a.outTok} tok` : ''}`;
    const sec = (v) => (v < 10 ? v.toFixed(1) : Math.round(v)).toString().replace('.', ',');
    const tokens = a.jobN != null ? `${a.jobN} jetons conservés` : '';
    if (a.state === 'pausing') { label = 'Mise en pause… (point de reprise)'; cls = 'pause'; right = ''; }
    else if (a.state === 'paused') { label = 'En pause · point de reprise enregistré'; cls = 'pause'; right = [tokens, a.pausedFor != null ? `depuis ${mmss(a.pausedFor)}` : ''].filter(Boolean).join(' · '); }
    else if (a.state === 'memory') { label = `Interrompu : mémoire critique${a.memFreeMib != null ? ` (${Math.round(a.memFreeMib)} Mo libres)` : ''} · point de reprise enregistré`; cls = 'warn'; right = tokens; }
    else if (a.state === 'interrupted') { label = 'Moteur interrompu · travail conservé, prêt à reprendre'; cls = 'warn'; right = a.interruptedFor != null ? `depuis ${mmss(a.interruptedFor)}` : ''; }
    else if (a.state === 'resuming') { label = 'En reprise…'; cls = 'pause'; right = `${sec(a.resumeWait ?? 0)} s`; }
    else if (a.resumeTook != null || a.engineResume != null) { right += ` · reprise en ${sec(a.engineResume ?? a.resumeTook)} s`; }
  } else if (st?.engine?.loading) { label = st.engine.current?.phase === 'warm' ? 'Préchauffage du prompt (la 1re fois ≈ 20 s)' : 'Chargement du modèle en mémoire'; const el = st.engine.loadElapsed || 0; const es = st.engine.loadEstimate || 120; pct = Math.min(0.95, el / es); right = `${mmss(el)} / ≈ ${mmss(es)}${el > es ? ' · plus long que prévu, toujours en cours' : ''}`; }
  else if (S.busy && !paused) { label = 'Outil en cours…'; pct = 0; right = ''; }
  // Le chargement du modèle (état réel du moteur) prime sur tout le reste, y compris quand OpenCode vient d'envoyer une requête qui attend.
  const engLoading = !!st?.engine?.loading && !paused && !['pausing', 'paused', 'memory', 'interrupted', 'resuming'].includes(a?.state);
  if (engLoading) { label = st.engine.current?.phase === 'warm' ? 'Préchauffage du prompt (la 1re fois ≈ 20 s)' : 'Chargement du modèle en mémoire'; const el = st.engine.loadElapsed || 0; const es = st.engine.loadEstimate || 120; pct = Math.min(0.95, el / es); right = `${mmss(el)} / ≈ ${mmss(es)}${el > es ? ' · plus long que prévu, toujours en cours' : ''}${a ? ' · ta demande attend' : ''}`; cls = ''; }
  const total = S.busy ? `total ${mmss((Date.now() - S.execStart) / 1000)}` : '';
  $('#w-bar').innerHTML = (label || total) ? `<div class="w-barrow ${cls}"><span>${esc(label)}</span><span class="muted">${esc(right)}${right && total ? ' · ' : ''}${esc(total)}</span></div><div class="w-track"><div class="w-fill ${cls} ${a || paused || engLoading || st?.engine?.loading ? '' : 'ind'}" style="width:${Math.round(pct * 100)}%"></div></div>` : '';
}
// Au centre de la discussion, tant que le service (OpenCode…) n'est pas démarré : choix du service + gros bouton.
function renderStart() {
  const el = $('#w-start'); if (!el) return;
  const on = !!S.st?.oc?.running;
  el.classList.toggle('hidden', on);
  if (on) return;
  const lastName = S.st?.engine?.lastAssetName; const engOn = !!S.st?.engine?.running;
  const tprof = S.st?.tools?.profile || 'auto';
  const sig = `${S.starting}|${S.startErr}|${lastName}|${engOn}|${tprof}`;
  if (sig === S.startSig && el.innerHTML) return;
  S.startSig = sig;
  el.innerHTML = `<div class="w-start-box"><select class="input" id="w-svc" title="Service"><option value="opencode">OpenCode</option><option disabled>Claude Code (bientôt)</option><option disabled>OpenClaw (bientôt)</option></select>
    ${lastName && !engOn ? `<label class="check"><input type="checkbox" id="w-autoload" ${autoLoad() ? 'checked' : ''}> Charger aussi le dernier modèle<br><span class="muted small">${esc(lastName)}</span></label>` : ''}
    <div class="w-startprof"><div class="muted small">Que veux-tu faire ? <span title="Moins d'outils proposés au modèle = prompt plus court = réponse plus rapide au démarrage. Tu pourras changer à tout moment, même en pleine session (⚖ Outils).">(modifiable à tout moment)</span></div><div class="tb-profiles">${TPROFS.map(([v, l]) => `<button class="btn small ${v === tprof ? 'primary' : ''}" data-tsp="${v}">${l}</button>`).join('')}</div></div>
    <button class="btn primary big" id="w-startbtn" ${S.starting ? 'disabled' : ''}>${S.starting ? 'Démarrage…' : '▶ Démarrer le service'}</button>${S.startErr ? `<div class="w-err">${esc(S.startErr)}</div>` : ''}</div>`;
  $('#w-startbtn').onclick = startService;
  el.querySelectorAll('[data-tsp]').forEach((b) => { b.onclick = async () => { try { await chooseToolProfile(b.dataset.tsp); S.startSig = ''; await poll(); } catch (er) { say(er.message, 'error'); } }; });
  const al = $('#w-autoload'); if (al) al.onchange = () => { try { localStorage.setItem('paiz.autoload', al.checked ? '1' : '0'); } catch { /* ignore */ } };
}
const autoLoad = () => { try { return localStorage.getItem('paiz.autoload') !== '0'; } catch { return true; } };
async function startService() {
  S.starting = true; S.startErr = ''; renderStart();
  try {
    await call('/api/work/start', 'POST', {}); S.ready = true; openStream(); await refreshSessions(); reopenLatest();
    if (autoLoad() && S.st?.engine?.lastAssetName && !S.st?.engine?.running) { try { await call('/api/work/engine/load', 'POST', {}); } catch (e) { say(e.message, 'error'); } }
  }
  catch (e) { S.startErr = e.message; }
  S.starting = false; await poll(); S.startSig = ''; renderStart();
}
// ---- mode Test : discussion libre avec le modèle chargé quand aucune session n'est ouverte (ex-onglet « Tester » de WeightStream)
const testModelHtml = () => { const e = S.st?.engine; const n = e?.current?.path?.split(/[\\/]/).pop(); return n ? `<code>${esc(n)}</code>` : e?.loading || e?.running ? '<span class="muted">chargement du modèle…</span>' : '<span class="muted">aucun modèle chargé</span>'; };
const testOn = () => !S.cur && !S.folder && !!S.st?.oc?.running;
function openTest() { S.cur = null; S.folder = ''; S.msgs = []; S.rendered = []; const c = $('#w-chat'); if (c) c.innerHTML = ''; S.busy = false; renderAll(); $('#w-text')?.focus(); }
function renderTest() {
  const el = $('#w-test'); if (!el) return;
  const on = testOn(); el.classList.toggle('hidden', !on);
  if (!on) return;
  const eng = S.st?.engine; const T = S.test;
  const dirs = [...new Map([...S.projects, ...S.sessions.map((x) => x.location?.directory).filter(Boolean)].filter((d) => !inTrash(d)).map((d) => [normDir(d), d])).values()];
  const sig = `${T.chat.length}|${T.sending}|${eng?.responding}|${eng?.loading}|${dirs.join(';')}`;
  if (sig === T.sig && el.innerHTML) return;
  T.sig = sig;
  const keep = { proj: $('#wt-proj')?.value };
  el.innerHTML = `<div class="w-test-log" id="wt-log">${T.chat.map((m, i) => `<div class="w-msg ${m.role}"><div class="w-para"><p>${inline(m.content).replace(/\n/g, '<br>')}</p></div>${m.dur ? `<div class="w-mc"><span class="w-dur muted">⏱ ${m.dur.eye ? `œil ${mmss(m.dur.eye / 1000)} · ` : ''}lecture ${mmss(m.dur.read / 1000)} · écriture ${mmss(m.dur.write / 1000)} · total ${mmss(m.dur.total / 1000)}</span></div>` : ''}${m.meta ? `<div class="muted small">${esc(m.meta)}</div>` : ''}${m.role === 'assistant' ? `<div class="w-mc"><button class="btn small" data-wtcopy="${i}" title="Copier ce message">📋 Copier</button>${m.cut ? ` <span class="badge warn">✂ coupée : limite « Réponse max » atteinte</span> <button class="btn small" data-wtmore="${i}">Continuer ▸</button>` : ''}</div>` : ''}</div>`).join('') || '<p class="muted">Écris un message ci-dessous pour tester le modèle chargé. Rien n\'est gardé dans une session.</p>'}${T.sending ? `<div class="w-msg assistant live"><div class="w-para"><p id="wt-livetext">${inline(T.live || '').replace(/\n/g, '<br>')}</p></div><div class="muted small" id="wt-live">⏳ lecture du prompt · 0:00</div></div>` : ''}</div>
    <div class="w-test-foot"><button class="btn small" id="wt-clear" ${T.chat.length ? '' : 'disabled'}>Effacer</button><span class="grow"></span>
      <label class="muted small">Passer en session dans <select class="input" id="wt-proj">${dirs.map((d) => `<option value="${esc(d)}" ${keep.proj === d ? 'selected' : ''}>${esc(base(d))}</option>`).join('') || '<option value="">(crée d\'abord un projet)</option>'}</select></label>
      <button class="btn" id="wt-conv" ${T.chat.length && dirs.length ? '' : 'disabled'} title="Crée une vraie session dans ce projet avec cette conversation, pour que le modèle puisse travailler avec les outils">↗ En faire une session</button></div>`;
  const log = $('#wt-log'); if (log) log.scrollTop = log.scrollHeight;
  el.querySelectorAll('[data-wtcopy]').forEach((b) => { b.onclick = () => copyText(T.chat[Number(b.dataset.wtcopy)]?.content || ''); });
  el.querySelectorAll('[data-wtmore]').forEach((b) => { b.onclick = () => testSend('Continue exactement là où tu t’es arrêté, sans répéter ce qui précède.'); });
  $('#wt-clear').onclick = () => { T.chat = []; renderTest(); };
  $('#wt-conv').onclick = () => testToSession($('#wt-proj').value);
}
async function testSend(text, files = []) {
  const T = S.test; if (T.sending) return;
  const seen = T.chat.filter((m) => m.eye?.length); const recent = new Set(seen.slice(-2));
  const short = (d) => { const s = String(d).split(/(?<=[.!?])\s+/).slice(0, 2).join(' '); return s.length > 320 ? `${s.slice(0, 317)}…` : s; };
  const history = T.chat.map((m) => ({ role: m.role, content: m.eye?.length ? `${m.content}\n${m.eye.map((d) => `[Image vue par l'œil de PAIZ : ${recent.has(m) ? d : short(d)}]`).join('\n')}` : m.content }));
  history.push({ role: 'user', content: files.length ? [{ type: 'text', text }, ...files.map((f) => ({ type: 'image_url', image_url: { url: f.uri } }))] : text });
  T.chat.push({ role: 'user', content: files.length ? `${text}\n[${files.length} image(s) jointe(s)]` : text }); T.sending = true; T.live = ''; T.eyeMs = 0; T.t0 = Date.now(); T.ac = new AbortController(); $('#w-text').value = ''; renderTest(); renderControls();
  const tick = setInterval(() => { const el = $('#wt-live'); if (el) el.textContent = `⏳ ${T.live ? 'écriture' : files.length ? 'l’œil de PAIZ regarde l’image, puis lecture du prompt' : 'lecture du prompt'} · ${mmss((Date.now() - T.t0) / 1000)}`; }, 500);
  try {
    const r = await fetch('/api/engine/chat-stream', { method: 'POST', signal: T.ac.signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: history, maxTokens: T.max, temperature: T.temp }) });
    if (!r.ok) throw new Error(`${r.status}`);
    const dec = new TextDecoder(); let buf = ''; let fin = null;
    for await (const chunk of r.body) {
      buf += dec.decode(chunk, { stream: true }); let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue;
        const o = JSON.parse(line);
        if (o.error) throw new Error(o.error);
        if (o.delta) { T.live += o.delta; blip(o.delta, S.per?.active); const lg = $('#wt-livetext'); if (lg) { lg.innerHTML = inline(T.live).replace(/\n/g, '<br>'); const box = $('#wt-log'); if (box) box.scrollTop = box.scrollHeight; } else renderTest(); }
        if (o.eyeMs != null) { T.eyeMs = o.eyeMs; if (o.eyeText?.length) { const u = [...T.chat].reverse().find((x) => x.role === 'user'); if (u) u.eye = o.eyeText; } }
        if (o.done) fin = o;
      }
    }
    if (!fin) throw new Error('réponse interrompue');
    T.chat.push({ role: 'assistant', content: fin.text || T.live || '(vide)', dur: { eye: T.eyeMs || 0, read: fin.readMs, write: fin.writeMs, total: fin.ms + (T.eyeMs || 0) }, meta: `${fin.tokens} jetons${fin.tps ? ` · ${fin.tps} jetons/s` : ''} · prompt ${fin.promptTokens} jetons`, cut: fin.truncated === true || Number(fin.tokens) >= (Number($('#wt-max')?.value) || T.max) - 1 });
    mood('souriant');
  } catch (e) { if (e.name === 'AbortError') T.chat.push({ role: 'assistant', content: `${T.live || ''}\n\n(réponse interrompue)`.trim() }); else { mood('mecontent'); T.chat.push({ role: 'assistant', content: `${T.live ? T.live + '\n\n' : ''}Erreur : ${e.message}` }); } }
  clearInterval(tick); T.sending = false; T.ac = null; T.live = ''; renderTest(); renderControls();
}
async function testToSession(dir) {
  const T = S.test; if (!dir || !T.chat.length) return;
  const hist = T.chat.map((m) => `${m.role === 'user' ? 'Moi' : 'Toi'} : ${m.content}`).join('\n\n');
  try {
    const sess = await call('/api/work/session', 'POST', { dir, title: `Test : ${T.chat[0].content.slice(0, 40)}` });
    T.chat = []; T.sig = '';
    if (!S.projects.some((x) => normDir(x) === normDir(dir))) { S.projects.unshift(dir); saveProjects(S.projects); }
    S.cur = sess.id; S.folder = ''; S.msgs = []; S.rendered = []; $('#w-chat').innerHTML = '';
    await refreshSessions(); renderAll();
    await sendNow(`Voici la conversation de test que nous venons d'avoir. Continue-la ici, dans le projet, avec tes outils.\n\n${hist}`, [], false);
  } catch (e) { say(e.message, 'error'); }
}

// ---- archive : tous les projets mémorisés, leurs conversations, où ils sont sur le disque
async function openArchive() {
  $('#w-arch').classList.remove('hidden');
  const body = $('#w-arch-body'); body.innerHTML = '<p class="muted">Lecture…</p>';
  let reg; try { reg = await call('/api/work/projects'); } catch (e) { body.innerHTML = `<p class="muted">${esc(e.message)}</p>`; return; }
  const ex = new Map(reg.projects.map((p) => [normDir(p.dir), p]));
  const rows = new Map();
  const row = (d) => { const k = normDir(d); if (!rows.has(k)) rows.set(k, { dir: d, ss: [], at: ex.get(k)?.addedAt || '' }); return rows.get(k); };
  for (const p of reg.projects) row(p.dir);
  for (const x of S.sessions) if (x.location?.directory) row(x.location.directory).ss.push(x);
  const list = [...rows.values()].filter((r) => !inTrash(r.dir));
  const fmt = (t) => { const d = new Date(t); return Number.isNaN(+d) ? '' : d.toLocaleDateString('fr-FR'); };
  body.innerHTML = `<p class="muted small">Mémorisés dans la base de PAIZ (pas dans le navigateur) : ils restent même si l'interface est réinstallée. Les dossiers ne sont jamais supprimés d'ici.</p>
    <div class="w-arch-list">${list.map((r, i) => { const here = fs_exists(ex, r); return `<div class="w-arch-row ${here ? '' : 'gone'}"><div class="grow"><b>📁 ${esc(base(r.dir))}</b> ${here ? '' : '<span class="badge cf-bad">dossier introuvable</span>'}<div class="muted small" title="${esc(r.dir)}">${esc(r.dir)}</div>
      <div class="muted small">${r.ss.length} conversation(s)${r.at ? ` · mémorisé le ${esc(fmt(r.at))}` : ''} <span id="arch-sz-${i}"></span></div>
      ${r.ss.length ? `<details><summary class="muted small">Conversations</summary>${r.ss.map((x) => `<div class="small">💬 ${esc(x.title || 'Sans titre')}</div>`).join('')}</details>` : ''}</div>
      <div class="w-arch-btns"><button class="btn small" data-reveal="${i}" ${here ? '' : 'disabled'}>📂 Ouvrir</button><button class="btn small" data-size="${i}" ${here ? '' : 'disabled'}>⚖ Taille</button><button class="btn small danger" data-close="${i}">Fermer…</button></div></div>`; }).join('') || '<p class="muted">Aucun projet mémorisé.</p>'}</div>`;
  body.querySelectorAll('[data-reveal]').forEach((b) => { b.onclick = () => call('/api/work/projects/reveal', 'POST', { dir: list[Number(b.dataset.reveal)].dir }).catch((e) => say(e.message, 'error')); });
  body.querySelectorAll('[data-size]').forEach((b) => { b.onclick = async () => {
    const i = Number(b.dataset.size); const out = $(`#arch-sz-${i}`); b.disabled = true; out.textContent = '· calcul…';
    try { const z = await call(`/api/work/projects/size?dir=${encodeURIComponent(list[i].dir)}`); out.textContent = `· ${(z.bytes / 1048576).toFixed(z.bytes > 1e9 ? 0 : 1)} Mo, ${z.files} fichiers${z.partial ? ' (au moins)' : ''}`; } catch (e) { out.textContent = `· ${e.message}`; }
    b.disabled = false; }; });
  body.querySelectorAll('[data-close]').forEach((b) => { b.onclick = () => { $('#w-arch').classList.add('hidden'); askRemove(list[Number(b.dataset.close)].dir); }; });
}
const fs_exists = (ex, r) => { const p = ex.get(normDir(r.dir)); return p ? p.exists !== false : true; };
async function loadServerProjects() {
  try {
    const srv = await call('/api/work/projects'); setMeta(srv.projects);
    const have = new Set(S.projects.map(normDir));
    for (const p of srv.projects) if (!have.has(normDir(p.dir))) { S.projects.push(p.dir); have.add(normDir(p.dir)); }
    const th = new Set(S.trash.map((t) => `${t.sid || ''}|${normDir(t.dir)}`));
    for (const t of srv.trash) if (!th.has(`${t.sid || ''}|${normDir(t.dir)}`)) S.trash.push(t);
    projLoaded = true; syncServer();
  } catch { /* serveur pas prêt : la copie du navigateur sert */ }
}
// tout dossier vu dans une session est mémorisé : un projet ne « disparaît » plus
function autoRegister() {
  if (!projLoaded) return;
  let ch = false;
  for (const x of S.sessions) { const d = x.location?.directory; if (d && !inTrash(d) && !S.projects.some((q) => normDir(q) === normDir(d))) { S.projects.push(d); ch = true; } }
  if (ch) saveProjects(S.projects);
}
function renderAll() { renderCast(); renderList(); renderHead(); renderChat(true); renderControls(); renderBar(); renderStart(); renderQueue(); renderTest(); }

// ------------------------------------------------------------------ actions
async function refreshSessions() {
  try { const r = await call('/oc/session?limit=200&order=desc'); S.sessions = r.data || []; autoRegister(); renderList(); renderHead(); renderTest(); if (S.home) HOME.render(true); backfillBots(); } catch { /* serveur pas prêt */ }
  if (!S.purged) { S.purged = true; purgeTrash().catch(() => {}); }
}
// « Revenir ici » : annulation d'OpenCode (instantanés du dossier, terminal compris ; il faut un dépôt git). Préparer = fichiers remis
// dans leur état d'avant ce message ; valider = définitif + la suite de la discussion effacée ; abandonner = le travail du bot revient.
async function rewindTo(mid) {
  if (!S.cur || !mid) return;
  if (S.busy) { say('Attends la fin de la réponse (ou arrête-la) avant de revenir en arrière.', 'error'); return; }
  const base = `/oc/session/${encodeURIComponent(S.cur)}/revert`;
  let r; try { r = await call(`${base}/stage`, 'POST', { messageID: mid }); } catch (e) { say('Retour impossible : ' + e.message, 'error'); return; }
  const d = r?.data || r || {}; const files = (d.files || []).map((f) => f.file || f.path).filter(Boolean);
  const list = files.length ? files.slice(0, 12).map((f) => '  • ' + f).join('\n') + (files.length > 12 ? `\n  … et ${files.length - 12} autre(s)` : '') : '';
  const msg = !d.snapshot
    ? 'Ce dossier n’est pas un dépôt git : PAIZ ne peut pas remettre les fichiers en état, seule la discussion peut revenir en arrière.\n\nEffacer la discussion à partir de ce message ?'
    : files.length ? `Fichiers remis dans leur état d’avant ce message :\n${list}\n\nLa suite de la discussion sera effacée. Confirmer ?` : 'Aucun fichier n’a changé depuis ce message.\n\nEffacer la discussion à partir d’ici ?';
  if (confirm(msg)) {
    try { await call(`${base}/commit`, 'POST', {}); say(files.length ? `Retour fait : ${files.length} fichier(s) remis en état.` : 'Retour fait.'); } catch (e) { say('Retour impossible : ' + e.message, 'error'); }
    openSession(S.cur);
  } else {
    try { await call(base, 'DELETE'); } catch (e) { say('Attention : annulation abandonnée mal terminée (' + e.message + ').', 'error'); }
  }
}
async function openSession(id) {
  try { localStorage.setItem('paiz.lastSession', id); } catch { /* stockage plein */ }
  S.cur = id; S.folder = ''; S.proj = S.sessions.find((x) => x.id === id)?.location?.directory || S.proj; S.stick = true; S.msgs = []; S.rendered = []; $('#w-chat').innerHTML = '';
  renderAll();
  try {
    const act = await call('/oc/session/active'); S.busy = !!(act.data && act.data[id]); if (S.busy) S.execStart = Date.now();
    await loadMessages();
  } catch (e) { say(e.message, 'error'); }
  renderAll();
}
async function startProject(dir) {
  if (!dir) return;
  try { localStorage.setItem('paiz.workdir', dir); } catch { /* ignore */ }
  if (!S.projects.some((x) => normDir(x) === normDir(dir))) { S.projects.unshift(dir); saveProjects(S.projects); }
  S.cur = null; S.folder = dir; S.proj = dir; S.msgs = []; S.rendered = []; $('#w-chat').innerHTML = ''; S.busy = false;
  $('#w-newbox').classList.add('hidden');
  renderAll(); $('#w-text').focus();
}
async function ensureSession(text) {
  if (S.cur) return S.cur;
  if (!S.folder) throw new Error('Choisis d\'abord un projet.');
  const s = await call('/api/work/session', 'POST', { dir: S.folder, title: text.slice(0, 48) });
  S.cur = s.id; S.folder = ''; await refreshSessions();
  return s.id;
}
// ---- file d'attente : les messages tapés pendant que le modèle travaille attendent ici (consultables, retirables), puis partent fusionnés en un seul
function renderQueue() {
  const box = $('#w-q'); if (!box) return;
  const q = S.queue[S.cur] || [];
  if (!q.length) { box.innerHTML = ''; return; }
  const items = q.map((it, i) => `<div class="w-qi"><span class="w-qn">${i + 1}</span><span class="w-qt" title="${esc(it.text)}">${esc(it.text.length > 140 ? it.text.slice(0, 140) + '…' : it.text)}${it.files?.length ? ` 🖼×${it.files.length}` : ''}</span><button class="w-x w-qx" data-qrm="${esc(it.id)}" title="Retirer de la file">✕</button></div>`).join('');
  const note = S.busy ? 'Ils partiront fusionnés en un seul message dès que le modèle aura fini.' : 'Le modèle est libre : tu peux les envoyer maintenant (fusionnés en un seul message).';
  box.innerHTML = `<button class="btn small ghost w-qh" id="w-qtog">⏳ File d'attente (${q.length}) ${S.qOpen ? '▾' : '▸'}</button>${S.qOpen ? `<div class="w-qbody">${items}<div class="muted small">${note}</div><div class="toolbar"><button class="btn small" id="w-qall">Tout vider</button><span class="grow"></span><button class="btn small primary" id="w-qnow" ${S.busy ? 'disabled' : ''}>Envoyer maintenant</button></div></div>` : ''}`;
  $('#w-qtog').onclick = () => { S.qOpen = !S.qOpen; renderQueue(); };
  box.querySelectorAll('[data-qrm]').forEach((b) => { b.onclick = () => { S.queue[S.cur] = (S.queue[S.cur] || []).filter((x) => x.id !== b.dataset.qrm); if (!S.queue[S.cur].length) delete S.queue[S.cur]; saveQueue(); renderQueue(); }; });
  const all = $('#w-qall'); if (all) all.onclick = () => { delete S.queue[S.cur]; saveQueue(); renderQueue(); };
  const now = $('#w-qnow'); if (now) now.onclick = flushQueue;
}
async function flushQueue() {
  const sid = S.cur; const q = S.queue[sid] || [];
  if (!sid || !q.length || S.busy) return;
  if (q[0].bot) { // tour de table : un bot à la fois
    const [it, ...rest] = q; if (rest.length) S.queue[sid] = rest; else delete S.queue[sid]; saveQueue(); renderQueue();
    if (await useBot(it.bot)) await sendNow(it.text, it.files || [], false); return;
  }
  const n = q.findIndex((x) => x.bot); const take = n < 0 ? q : q.slice(0, n);
  if (n < 0) delete S.queue[sid]; else S.queue[sid] = q.slice(n); saveQueue(); renderQueue();
  await sendNow(take.map((x) => x.text).join('\n\n'), take.flatMap((x) => x.files || []), false);
}
async function send(textArg) {
  const ta = $('#w-text'); const files = typeof textArg === 'string' ? [] : S.files.slice();
  let text = (typeof textArg === 'string' ? textArg : ta.value.trim()) || (files.length ? 'Voici une image.' : '');
  if (!text) return;
  // @Nom en tête : ce bot répond (plusieurs = tour de table) ; sinon, en répondant au message d'un bot, c'est lui qui répond
  let bots = []; let after = [];
  if (typeof textArg !== 'string') {
    const pm = parseMentions(text, botList()); bots = pm.bots;
    if (!bots.length && S.reply?.bot) bots = [botList().find((b) => b.id === S.reply.bot)].filter(Boolean);
    const cd = curDir(); const cast = cd && S.cur ? castOf(cd, S.cur) : [];
    if (cast.length > 1) {
      if (bots[0] && cast[0] !== bots[0].id) setFocus(cd, S.cur, bots[0].id); // celui qu'on vise prend le focus (en haut)
      else if (!bots.length && cast[0] !== S.per?.active) await useBot(cast[0]); // personne de visé : c'est le focus qui répond
    }
    if (pm.bots.length) text = pm.text.trim() || text;
    // nouveau tour de l'utilisateur : le focus va au bot visé (verrouillé si @ ou citation), les répliques spontanées repartent de zéro
    S.turn = { autos: 0, focus: bots[0]?.id || S.per?.active || '', locked: !!(bots.length || S.reply) };
    const av = avoidAsk(text); const avBot = bots[0]?.id || S.reply?.bot || botOfMsg([...S.msgs].reverse().find((m) => m.role === 'assistant')?.id) || S.per?.active;
    if (av && avBot && curDir() && S.cur) { const cur = roomOf(curDir(), S.cur).avoid?.[avBot]; patchMeta(curDir(), { thread: { sid: S.cur, room: { avoid: { [avBot]: cur ? `${cur} ; ${av}` : av } } } }); say(`${botName(avBot)} évitera désormais : ${av} (réglable dans 🎭 Salon).`); }
    if (S.reply) { text = quoteBlock(S.reply.who, S.reply.snippet) + text; S.reply = null; renderReply(); }
    after = bots.slice(1);
    if (bots[0] && !(S.cur && S.busy)) { const ok = await useBot(bots[0].id); if (!ok) return; }
  }
  S.afterBots = typeof textArg !== 'string' ? after : []; // les suivants passent ensuite, chacun son tour (file, posée une fois le fil créé)
  if (testOn()) { if (typeof textArg !== 'string') { S.files = []; renderThumbs(); } await testSend(text, files); return; }
  if (typeof textArg !== 'string' && S.cur && S.busy) {  // le modèle travaille : on met en file
    (S.queue[S.cur] ||= []).push({ id: `q${Date.now()}${Math.random().toString(36).slice(2, 5)}`, text, files, ...(bots[0] ? { bot: bots[0].id } : {}) });
    for (const b of after) S.queue[S.cur].push({ id: `q${Date.now()}${Math.random().toString(36).slice(2, 5)}`, text: turnText(b.name), files: [], bot: b.id });
    S.afterBots = [];
    saveQueue(); ta.value = ''; S.files = []; renderThumbs(); S.qOpen = true; renderQueue(); return;
  }
  await sendNow(text, files, typeof textArg !== 'string');
}
// fait parler ce bot (caractère actif) ; renvoie false si ça échoue
async function useBot(id) {
  if (S.per?.active === id) return true;
  try { S.per = await call('/api/work/persona', 'POST', { active: id }); S.headSig = ''; renderHead(); paintFace(); renderCast(); return true; } catch (e) { say(e.message, 'error'); return false; }
}
async function sendNow(text, files, fromComposer) {
  const ta = $('#w-text');
  try {
    // fil à plusieurs bots : une note (jamais affichée) dit au modèle qui il est et que les autres réponses ne sont pas les siennes
    const me = S.per?.active || '';
    S.pendBot = { bot: me, at: Date.now() };
    const id = await ensureSession(stripNote(text));
    if (S.afterBots?.length) {
      for (const b of S.afterBots) (S.queue[id] ||= []).push({ id: `q${Date.now()}${Math.random().toString(36).slice(2, 5)}`, text: turnText(b.name), files: [], bot: b.id });
      S.afterBots = []; saveQueue(); S.qOpen = true;
    }
    S.stick = true;
    // note cachée du salon (qui parle, consigne, sujets à évitér, souvenirs permis) + journal du bot, préparés par le serveur
    if (me) {
      const dir = sessionDir() || S.folder || '';
      const others = [...new Set([...botsInThread(S.msgs), ...(metaOf(dir).threads?.[id]?.bots || [])])].filter((b) => b !== me);
      try { const r = await call('/api/room/prep', 'POST', { bot: me, dir, sid: id, title: S.sessions.find((x) => x.id === id)?.title || '', others, room: roomOf(dir, id) }); text += r.note || ''; } catch { /* sans note : la réponse part quand même */ }
    }
    if (S.carry) { text += S.carry.note; S.carry = null; } // premier message d'un salon né d'une discussion de test : le fil d'avant, en note cachée
    S.msgs.push({ id: `tmp-${Date.now()}`, role: 'user', parts: [{ k: 'text', text }], done: true, nfiles: files.length });
    renderChat(true);
    if (fromComposer) { ta.value = ''; S.files = []; renderThumbs(); }
    S.busy = true; S.execStart = Date.now();
    if (sessionDir()) call('/api/work/projects/meta', 'POST', { dir: sessionDir(), touch: true, ...(S.per?.active ? { addBot: S.per.active } : {}) }).catch(() => {}); // date du projet + bot impliqué (accueil)
    await call('/api/work/prompt', 'POST', { sessionID: id, text, files });
    renderAll();
  } catch (e) { S.busy = false; say(e.message, 'error'); renderControls(); }
}
// « Reprendre » après un plantage : recharge le moteur s'il est tombé, lève la pause, relance la session.
async function resume() {
  try {
    if (!S.st?.engine?.responding) {
      await call('/api/work/engine/load', 'POST', {});
      say('Chargement du modèle…');
      for (let i = 0; i < 600; i++) { await new Promise((r) => setTimeout(r, 1000)); await poll(); if (S.st?.engine?.responding) break; }
    }
    if (S.st?.relay?.paused) await call('/api/work/pause', 'POST', { paused: false });
    await send('Continue là où tu t\'étais arrêté.');
  } catch (e) { say(e.message, 'error'); }
}

async function poll() {
  try { S.st = await call('/api/work/state'); } catch { return; }
  if (!root.closest('.view.active')) return;
  if (S.home) { if (Date.now() - (S.homeAt || 0) > 2500) { S.homeAt = Date.now(); HOME.refresh(); } else HOME.render(); }
  renderControls(); renderBar(); renderStart(); renderHead(); renderTest();
  if (S.running.size) { // un programme lancé d'ici peut avoir été fermé à la main : le bouton « Arrêter » redevient « Lancer »
    try { const r = await call('/api/work/run/state'); const alive = new Set(r.running.map((x) => x.toLowerCase())); const before = S.running.size; S.running = new Set([...S.running].filter((k) => alive.has(k))); if (S.running.size !== before) { S.rendered = []; renderChat(true); } } catch { /* serveur pas prêt */ }
  }
}

// ---- Barre des tâches, plans, To-do : module séparé
const TB = initTasksBar({ root, call, say, esc, nf, copyText, getMsgs: () => S.msgs, getDir: () => sessionDir(), faceOf: (id) => faceOf(id), salonBots: () => (curDir() ? castOf(curDir(), S.cur) : []), activeBot: () => S.per?.active || "assistant", isPaizSalon: (d) => { const t = S.testDir ? normDir(S.testDir).replace(/\\[^\\]+$/, "") : ""; return !!t && normDir(d).startsWith(t + "\\"); } });
const { renderTasks, pollTasks } = TB;
initMemory({ root, call, say, esc, getDir: () => sessionDir(), getMsgs: () => S.msgs });

// ---- écran d'accueil : NEST (SALT) + projets récents
function setHome(on) {
  S.home = !!on; root.dataset.home = S.home ? '1' : ''; document.body.dataset.zen = S.home ? '1' : ''; // accueil épuré : le bandeau du haut s'efface (v2.css)
  window.paizV2?.markNav?.();
  if (S.home) { S.homeAt = Date.now(); HOME.enter(); } else { renderAll(); $('#w-text')?.focus(); }
}
// bouton « Salon » du bandeau : revient à la discussion ouverte ; s'il n'y en a pas (démarrage), rouvre le dernier fil actif
window.paizProject = async () => {
  setHome(false);
  if (S.cur) return;
  if (!S.sessions.length) await refreshSessions();
  const live = S.sessions.filter((x) => !sessTrashed(x.id) && x.location?.directory && !metaOf(x.location.directory).archived && !metaOf(x.location.directory).threads?.[x.id]?.archived);
  const last = live.find((x) => x.id === localStorage.getItem('paiz.lastSession')) || live.sort((a, b) => (b.time?.updated || 0) - (a.time?.updated || 0))[0];
  if (last) openSession(last.id);
};
window.paizHome = () => setHome(true); // appelé par le logo PAIZ du bandeau (v2/shell.js)
// ouvrir un projet : son fil le plus récent, sinon une nouvelle session dans son dossier
// salons d'avant « les bots appartiennent au salon » : aucun bot enregistré, mais des réponses marquées dans leurs fils.
// Une fois par salon, on relit ses fils et on y inscrit les bots qui ont répondu (réponses sans marque : le bot par défaut).
async function backfillBots() {
  if (S.backfilling || !S.marksReady || !S.sessions.length) return; S.backfilling = true;
  let done = {}; try { done = JSON.parse(localStorage.getItem('paiz.botsBackfill') || '{}') || {}; } catch { done = {}; }
  try {
    const known = new Set((S.projects || []).map(normDir)); // seulement les salons connus (pas les dossiers de passage d'OpenCode)
    for (const dir of [...new Set(S.sessions.map((x) => x.location?.directory).filter((d) => d && known.has(normDir(d))))]) {
      const k = normDir(dir); if (done[k]) continue;
      const m = metaOf(dir); if ((m.bots || []).length || Object.values(m.threads || {}).some((t) => (t.bots || []).length)) { done[k] = 1; continue; }
      const found = new Set(); let unmarked = false;
      for (const x of S.sessions.filter((q) => normDir(q.location?.directory) === k).slice(0, 12)) {
        let r; try { r = await call(`/oc/session/${encodeURIComponent(x.id)}/message?limit=200&order=asc`); } catch { continue; }
        for (const msg of (r.data || [])) if (msg.type === 'assistant' || msg.role === 'assistant') { const b = botOfMsg(msg.id); if (b) found.add(b); else unmarked = true; }
      }
      if (!found.size && unmarked && S.per?.active) found.add(S.per.active);
      for (const b of found) await patchMeta(dir, { addBot: b });
      done[k] = 1;
    }
  } finally { try { localStorage.setItem('paiz.botsBackfill', JSON.stringify(done)); } catch { /* ok */ } S.backfilling = false; }
  if (S.home) HOME.render(true); renderCast();
}
// sortie des « limbes » : un salon ouvert sans fil (service pas encore prêt) bascule sur son dernier fil dès que la liste arrive
function reopenLatest() {
  if (S.cur || S.home) return; const dir = S.folder || S.proj; if (!dir) return;
  const th = metaOf(dir).threads || {};
  const ss = S.sessions.filter((x) => normDir(x.location?.directory) === normDir(dir) && !sessTrashed(x.id) && !th[x.id]?.archived).sort((a, b) => (b.time?.updated || 0) - (a.time?.updated || 0));
  if (ss[0]) openSession(ss[0].id);
}
async function openProject(dir) {
  if (!S.sessions.length) await refreshSessions(); // liste pas encore chargée (démarrage) : sinon on ouvrirait une session vide
  const th = metaOf(dir).threads || {};
  const ss = S.sessions.filter((x) => normDir(x.location?.directory) === normDir(dir) && !sessTrashed(x.id) && !th[x.id]?.archived).sort((a, b) => (b.time?.updated || 0) - (a.time?.updated || 0));
  if (inTrash(dir)) { S.trash = S.trash.filter((t) => t.sid || normDir(t.dir) !== normDir(dir)); saveTrash(); }
  call('/api/work/projects/meta', 'POST', { dir, touch: true, ...(metaOf(dir).archived ? { archived: false } : {}) }).catch(() => {}); // rouvrir un salon archivé le ressort
  setHome(false); S.fold?.(false); // ouvrir un salon montre toujours ses fils
  if (ss[0]) openSession(ss[0].id); else startProject(dir);
}
async function newProject() {
  try { const d = await call('/api/pick-folder', 'POST', { start: localStorage.getItem('paiz.workdir') || '' }); if (d.path) { call('/api/work/projects/meta', 'POST', { dir: d.path, touch: true }).catch(() => {}); setHome(false); startProject(d.path); } }
  catch (e) { say(e.message, 'error'); }
}
// une discussion du salon Test devient un vrai salon : ses bots y sont invités, le fil d'avant suit en note cachée, l'original part aux archives du Test
async function testToSalon(sid) {
  if (S.cur !== sid) await openSession(sid);
  const bots = botsInThread(S.msgs); if (!bots.length) bots.push(S.per?.active || 'assistant');
  const title = S.sessions.find((x) => x.id === sid)?.title || 'Nouveau salon';
  const lines = S.msgs.filter((m) => !isTurn(m.parts?.map((p) => p.text).join(''))).slice(-14).map((m) => {
    const who = m.role === 'user' ? 'Moi' : botName(botOfMsg(m.id) || bots[0]);
    return `${who} : ${stripNote(m.parts.filter((p) => p.k === 'text').map((p) => p.text).join('')).replace(/\s+/g, ' ').slice(0, 600)}`;
  });
  const nm = prompt('Nom du nouveau salon :', title.slice(0, 48)); if (nm === null) return;
  const r = await newSalon(bots, nm, { note: `\n\n⟦Ce salon continue une discussion commencée ailleurs. Ce qui s'est dit :\n${lines.join('\n')}⟧` });
  if (r && S.testDir) patchMeta(S.testDir, { thread: { sid, archived: true } });
}
// supprimer un salon : ses conversations sont effacées (le dossier sur le disque n'est jamais touché)
async function eraseSalon(dir) {
  const n = S.sessions.filter((x) => normDir(x.location?.directory) === normDir(dir)).length;
  if (!confirm(`Supprimer le salon « ${projName(dir)} » ?\n\n${n} conversation(s) seront effacées pour de bon. Le dossier sur le disque n'est pas touché.\nPour le garder sans le voir : ⚙ → Archiver.`)) return;
  dropProject(dir); await eraseSessions(dir); await refreshSessions(); say(`Salon « ${projName(dir)} » supprimé.`);
}
// nouveau salon depuis un ou plusieurs bots : PAIZ crée son dossier, le premier bot répond
async function newSalon(bots, name, carry) {
  const first = botList().find((b) => b.id === bots[0]);
  const n = name ?? prompt('Nom du nouveau salon :', first ? `Salon de ${first.name}` : 'Nouveau salon'); if (n === null) return null;
  try {
    const r = await call('/api/salons/new', 'POST', { name: n.trim() || 'Nouveau salon', bots });
    S.projects.unshift(r.dir); saveProjects(S.projects); try { setMeta((await call('/api/work/projects')).projects); } catch { /* liste pas prête */ }
    await useBot(bots[0]); setHome(false); startProject(r.dir);
    if (carry) { S.carry = carry; $('#w-text').value = carry.prompt || ''; }
    say(`Salon « ${r.name} » ouvert avec ${bots.map(botName).join(', ')}.`);
    return r;
  } catch (e) { say(e.message, 'error'); return null; }
}
// « parler avec » un SALT : son caractère devient celui de la discussion, puis on ouvre le projet le plus récent (ou le mode Test)
async function talkTo(id, dir) {
  try { S.per = await call('/api/work/persona', 'POST', { active: id }); await call('/api/salt', 'POST', { id, patch: { awake: true } }); } catch (e) { say(e.message, 'error'); return; }
  S.headSig = ''; renderHead(); paintFace();
  if (dir) openProject(dir); else if (S.testDir) openProject(S.testDir); else setHome(false);
}
const CARD = initSaltCard({
  call, say, esc, FACES, faceOf: (id) => faceOf(id), setFace, VOICES, voiceKeyFor, setVoiceFor, blip,
  onSaved: () => { HOME.reloadSalts(); loadPersona(); },
});
const HOME = initHome({
  el: null, call, say, esc, getS: () => S, faceOf: (id) => faceOf(id), aliasOf: (d) => loadAliases()[normDir(d)],
  inTrash, sessTrashed, openProject, newProject, talkTo, newSalon, eraseSalon, openPersona: (id) => openPersona(id), startService,
  langLabel: () => (getLang() === 'en' ? 'FR' : 'EN'), toggleLang: () => setLang(getLang() === 'en' ? 'fr' : 'en'),
  onPreheat: () => { S.headSig = ''; renderHead(); },
  hasProject: () => !!(S.cur || S.folder), toProject: () => setHome(false),
  openCard: (id) => CARD.open(id), newSalt: (t) => CARD.create(t), saltTemplates: () => CARD.templates(), saltCatalog: () => CARD.catalog(),
});

let started = false; let timer = null; let opening = false;
async function open() {
  if (opening) return; opening = true;
  if (!started) { call('/api/salons/test').then((t) => { S.testDir = t.dir; if (t.moved?.length) { for (const mv of t.moved) S.projects = S.projects.map((x) => (normDir(x) === normDir(mv.from) ? mv.to : x)); S.projects = [...new Set(S.projects)]; saveProjects(S.projects); } /* salons déplacés hors d'AppData */ if (!S.projects.some((x) => normDir(x) === normDir(t.dir))) { S.projects.push(t.dir); saveProjects(S.projects); } HOME.refresh?.(); }).catch(() => {});
    call('/api/room/marks').then((m) => { syncMarks(m, (d) => call('/api/room/marks', 'POST', d).catch(() => {})); S.marksReady = true; backfillBots(); S.multi = botsInThread(S.msgs).length > 1; S.rendered = []; renderChat(true); renderCast(); }).catch(() => {});
    started = true; HOME.loadPreheat(); frame(); HOME.attach($('#w-home')); root.dataset.home = S.home ? '1' : ''; document.body.dataset.zen = S.home ? '1' : ''; window.paizV2?.markNav?.(); renderAll(); renderTasks(); pollTasks(); loadPersona(); loadServerProjects().then(() => { renderList(); autoRegister(); }); }
  try {
    await poll();
    if (S.st?.oc?.running && !S.ready) { S.ready = true; openStream(); await refreshSessions(); reopenLatest(); }
  } catch { /* état indisponible : on réessaiera */ }
  opening = false;
  if (!timer) timer = setInterval(() => { if (root.closest('.view.active')) poll(); }, 1000);
}
const obs = new MutationObserver(() => { if (root.closest('.view.active') && !S.ready) open(); });
obs.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'] });
if (root.closest('.view.active')) open();
