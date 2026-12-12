import { wakeNotice } from './saltnotice.js';
// Fiche d'un SALT : identité (visage, nom, mission, voix), caractère (le pré-prompt), et son « métier » fait de blocs de fonction
// qu'on enchâsse dans des emplacements, comme des matérias : vert = ce qu'il fait, bleu = quand il se réveille, jaune = où va le résultat,
// violet = avec quoi il pense. Un clic sur un bloc de la réserve l'enchâsse dans le premier emplacement libre ; un clic sur un bloc enchâssé
// ouvre ses réglages ; ✕ le retire. Données : /api/salt (+ /api/salt/blocks), /api/work/persona pour le texte des caractères perso.
// raccourcis proposés : faciles à faire d'une main et rarement pris par les autres applis
const KEYSUG = ['Ctrl+Maj+Espace', 'Alt+²', 'Ctrl+Maj+T', 'Ctrl+Maj+R', 'Alt+Q', 'F8', 'F9', 'Pause'];
const KINDS = [['fonction', 'Fonctions', 'Ce qu’il fait'], ['declencheur', 'Déclencheurs', 'Quand il se réveille'], ['acces', 'Accès', 'Ce qu’il a le droit de toucher'], ['sortie', 'Sorties', 'Où va le résultat'], ['cerveau', 'Cerveau', 'Avec quoi il pense']];

let audio = null;
function pop(up = true) { // petit « plop » au moment d'enchâsser (WebAudio, aucun fichier)
  try {
    audio ||= new AudioContext(); const t = audio.currentTime; const o = audio.createOscillator(); const g = audio.createGain();
    o.type = 'triangle'; o.frequency.setValueAtTime(up ? 420 : 520, t); o.frequency.exponentialRampToValueAtTime(up ? 880 : 240, t + 0.09);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.12, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
    o.connect(g).connect(audio.destination); o.start(t); o.stop(t + 0.15);
  } catch { /* pas de son : tant pis */ }
}

export function initSaltCard(ctx) {
  const { call, say, esc } = ctx;
  let cat = null; let D = null; let bot = null; let sel = -1; let ov = null;

  async function open(id) {
    try { cat ||= await call('/api/salt/blocks'); const all = await call('/api/salt'); bot = all.bots.find((b) => b.id === id); } catch (e) { say(e.message, 'error'); return; }
    if (!bot) { say('SALT introuvable.', 'error'); return; }
    D = { name: bot.name, mission: bot.mission || '', text: bot.text || '', face: ctx.faceOf(bot.id), voice: ctx.voiceKeyFor(bot.id), talk: bot.talk ?? 2, hist: null, awake: bot.awake, links: { ...(bot.links || { daemon: true, online: true }) }, slot: bot.slot || '', tryText: '', tryOut: null, blocks: bot.blocks.map((b) => ({ type: b.type, p: { ...b.p } })) };
    sel = D.blocks.length ? 0 : -1;
    ov?.remove(); ov = document.createElement('div'); ov.className = 'care-modal sc-ov'; document.body.appendChild(ov);
    ov.addEventListener('mousedown', (e) => { if (e.target === ov) close(); });
    paint();
  }
  const close = () => { ov?.remove(); ov = null; };
  const def = (t) => cat.blocks.find((b) => b.type === t);
  const gem = (b, i, extra = '') => { const d = def(b.type); return `<span class="sc-gem k-${d.kind} ${extra}" data-gi="${i}" title="${esc(d.label)}"><i>${d.icon}</i></span>`; };

  // ce que le SALT branche hors de PAIZ, d'après ses blocs (même règle que le serveur) : démon clavier, Internet
  function linksHtml() {
    const t = new Set(D.blocks.map((b) => b.type));
    const need = { daemon: !!D.slot || ['hotkey', 'selection', 'paste'].some((x) => t.has(x)), online: t.has('websearch') };
    const pill = (k, ic, label, why) => `<button class="sc-link ${D.links[k] ? 'on' : ''}" data-link="${k}" title="${esc(why)} · clic pour ${D.links[k] ? 'débrancher' : 'brancher'}"><i>${ic}</i>${label}<small>${!D.links[k] ? 'débranché' : D.awake ? 'branché' : 'au réveil'}</small></button>`;
    return need.daemon || need.online ? `<div class="sc-links">${need.daemon ? pill('daemon', '⌨', 'Démon', 'Ses raccourcis, la sélection ou sa place d’appel passent par le démon clavier') : ''}${need.online ? pill('online', '🌐', 'En ligne', 'Son bloc Recherche en ligne a besoin d’Internet') : ''}</div>` : '';
  }
  function paint() {
    const builtin = bot.builtin;
    const slots = Array.from({ length: cat.slots }, (_, i) => {
      const b = D.blocks[i];
      return b ? `<button class="sc-slot full ${i === sel ? 'sel' : ''}" data-slot="${i}" title="${esc(def(b.type).label)} : clic pour régler">${gem(b, i, i === D.justAdded ? 'pop' : '')}<span class="sc-sl">${esc(def(b.type).label)}</span><b class="sc-rm" data-rm="${i}" title="Retirer">✕</b></button>`
        : `<div class="sc-slot"><span class="sc-hole"></span></div>`;
    }).join('');
    D.justAdded = -1;
    const cur = D.blocks[sel]; const cd = cur && def(cur.type);
    const editor = cur ? `<div class="sc-edit k-${cd.kind}"><div class="sc-eh"><span class="sc-gem k-${cd.kind}"><i>${cd.icon}</i></span><div><b>${esc(cd.label)}</b><div class="muted small">${esc(cd.desc)}</div></div></div>
      ${cd.params.map((p) => `<label class="sc-param"><span>${esc(p.label)}</span>${p.type === 'select'
        ? `<select class="input" data-pk="${p.k}">${p.options.map(([v, l]) => `<option value="${esc(v)}" ${cur.p[p.k] === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`
        : p.type === 'keys' ? `<span class="sc-keys"><input class="input" data-pk="${p.k}" value="${esc(cur.p[p.k] || '')}" placeholder="Clique ici puis appuie sur les touches…" readonly><span class="sc-ksug">${KEYSUG.map((k) => `<button data-ksug="${esc(k)}" data-kfor="${p.k}" class="${cur.p[p.k] === k ? 'on' : ''}">${esc(k)}</button>`).join('')}</span></span>`
        : `<input class="input" data-pk="${p.k}" value="${esc(cur.p[p.k] || '')}">`}</label>`).join('') || '<div class="muted small">Rien à régler : il marche tel quel.</div>'}</div>`
      : '<div class="sc-edit empty muted small">Choisis des blocs dans la réserve ci-dessous : chacun donne une capacité à ton SALT. Clique un bloc enchâssé pour le régler.</div>';
    const pal = KINDS.map(([k, l, sub]) => `<div class="sc-kind"><div class="sc-kh"><span class="sc-dot k-${k}"></span><b>${l}</b><span class="muted small">${sub}</span></div><div class="sc-pal">${cat.blocks.filter((b) => b.kind === k).map((b) => `<button class="sc-pick" data-add="${b.type}" title="${esc(b.desc)}"><span class="sc-gem k-${k}"><i>${b.icon}</i></span><span>${esc(b.label)}</span></button>`).join('')}</div></div>`).join('');
    ov.innerHTML = `<div class="care-box sc-box"><button class="w-x" data-close="1" title="Fermer">✕</button>
      <div class="sc-top">
        <div class="sc-facewrap"><button class="sc-face" id="sc-face" title="Changer de visage"><img src="/v2/faces/${esc(D.face)}-normal.webp" alt=""><span>▾</span></button><div class="sc-facepop" id="sc-facepop" hidden>${ctx.FACES.map(([f, l]) => `<button data-face="${f}" class="${f === D.face ? 'on' : ''}" title="${esc(l)}"><img src="/v2/faces/${f}-normal.webp" alt=""><span>${esc(l)}</span></button>`).join('')}</div></div>
        <div class="sc-id"><input class="input sc-name" id="sc-name" value="${esc(D.name)}" ${builtin ? 'readonly title="Nom d’un caractère fourni"' : ''} placeholder="Nom"><input class="input" id="sc-mission" value="${esc(D.mission)}" placeholder="Sa mission, en une ligne (ex. : traduire ce que je sélectionne)"></div>
        <label class="sc-slotpick" title="Touche d'appel du démon, puis cette touche : le SALT se met au travail">Place <select class="input" id="sc-place"><option value="">—</option>${['1', '2', '3', '4', '5', '6', '7', '8', '9', 'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12'].map((k) => `<option ${k === D.slot ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
        ${linksHtml()}
        <label class="sc-awake">${D.awake ? 'Éveillé' : 'Endormi'} <button class="z-switch ${D.awake ? 'on' : ''}" id="sc-awake" role="switch" aria-checked="${D.awake}"><i></i></button></label>
      </div>
      <div class="sc-cols">
        <section class="sc-perso"><h3>Caractère</h3>
          <textarea class="input" id="sc-text" rows="9" ${builtin ? 'readonly' : ''} placeholder="Qui il est, comment il parle…">${esc(D.text)}</textarea>
          ${builtin ? '<div class="muted small">Caractère fourni : son texte ne change pas. Crée un nouveau SALT pour écrire le tien.</div>' : ''}
          <div class="sc-try"><b>Essayer</b><textarea class="input" id="sc-trytext" rows="3" placeholder="Colle un texte : le SALT le traite comme s'il venait d'une sélection (rien n'est copié ni collé).">${esc(D.tryText)}</textarea>
            <div class="sc-tryrow"><button class="btn small" id="sc-trygo">▶ Essayer</button><span class="muted small" id="sc-tryinfo">${D.tryOut ? esc(D.tryOut.info) : 'Avec les blocs tels qu’ils sont ici (enregistre d’abord si tu les as changés).'}</span></div>
            ${D.tryOut ? `<div class="sc-tryout ${D.tryOut.err ? 'err' : ''}">${esc(D.tryOut.text)}</div>` : ''}</div>
          <div class="sc-voice"><label class="w-sel" title="En groupe : réservé = ne parle que si on le sollicite ; bavard = saute volontiers dans la discussion">En groupe <select class="input" id="sc-talk">${['Réservé', 'Discret', 'Normal', 'Bavard'].map((l, i) => `<option value="${i}" ${i === D.talk ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>
          <div class="sc-try"><b>Son histoire</b><div class="sc-hist">${D.hist == null ? '<span class="muted">…</span>' : D.hist.length ? D.hist.slice(0, 30).map((e) => `<div><small>${new Date(e.at).toLocaleDateString('fr-FR')}</small><span>${esc(e.project)}${e.title ? ` · ${esc(e.title)}` : ''}${e.privacy === 'prive' ? ' 🔒' : e.privacy === 'discret' ? ' 🤫' : ''}</span></div>`).join('') : '<span class="muted">Pas encore de passé : son histoire s’écrit au fil des projets où il travaille.</span>'}</div></div>
          <div class="sc-voice"><label class="w-sel">Voix <select class="input" id="sc-voice">${Object.entries(ctx.VOICES).map(([k, v]) => `<option value="${k}" ${k === D.voice ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}</select></label><button class="btn small" id="sc-try">Écouter</button></div>
        </section>
        <section class="sc-mat"><h3>Métier <span class="muted small">${D.blocks.length}/${cat.slots} emplacements</span></h3>
          <div class="sc-slots">${slots}</div>
          ${editor}
          <div class="sc-res">${pal}</div>
        </section>
      </div>
      <div class="sc-foot">${builtin ? '' : '<button class="btn danger" id="sc-del">Supprimer ce SALT</button>'}<span class="grow"></span><span class="muted small">Les blocs décrivent son métier ; leur exécution (raccourci, sélection…) arrive avec le démon des SALT.</span><button class="btn" data-close="1">Annuler</button><button class="btn primary" id="sc-save">Enregistrer</button></div>
    </div>`;
    const $ = (q) => ov.querySelector(q);
    ov.querySelectorAll('[data-close]').forEach((b) => { b.onclick = close; });
    const keep = () => { D.name = $('#sc-name').value; D.mission = $('#sc-mission').value; D.text = $('#sc-text').value; };
    $('#sc-face').onclick = (e) => { e.stopPropagation(); $('#sc-facepop').hidden = !$('#sc-facepop').hidden; };
    ov.querySelectorAll('[data-face]').forEach((b) => { b.onclick = () => { keep(); D.face = b.dataset.face; paint(); }; });
    ov.addEventListener('click', (e) => { const fp = ov.querySelector('#sc-facepop'); if (fp && !fp.hidden && !e.target.closest('.sc-facewrap')) fp.hidden = true; });
    $('#sc-awake').onclick = () => { keep(); D.awake = !D.awake; if (D.awake) D.links = { daemon: true, online: true }; paint(); };
    ov.querySelectorAll('[data-link]').forEach((b) => { b.onclick = () => { keep(); D.links[b.dataset.link] = !D.links[b.dataset.link]; paint(); }; });
    $('#sc-voice').onchange = (e) => { D.voice = e.target.value; };
    $('#sc-talk').onchange = (e) => { D.talk = Number(e.target.value); };
    if (D.hist == null) { D.hist = []; call(`/api/bots/journal?bot=${encodeURIComponent(bot.id)}`).then((r) => { D.hist = r.journal || []; keep(); paint(); }).catch(() => {}); }
    $('#sc-place').onchange = (e) => { D.slot = e.target.value; };
    $('#sc-trytext').oninput = (e) => { D.tryText = e.target.value; };
    $('#sc-trygo').onclick = async () => {
      keep(); const b = $('#sc-trygo'); b.disabled = true; $('#sc-tryinfo').textContent = 'Le SALT travaille… (le modèle se charge s’il était éteint)';
      try { const r = await call('/api/salt/try', 'POST', { id: bot.id, text: D.tryText }); D.tryOut = { text: r.out, info: `${(r.ms / 1000).toFixed(1).replace('.', ',')} s · ${r.tokens} jetons${r.truncated ? ' · coupé' : ''}` }; }
      catch (e) { D.tryOut = { text: e.message, err: true, info: 'Échec' }; }
      paint();
    };
    $('#sc-try').onclick = () => { ctx.setVoiceFor(bot.id, D.voice); ctx.blip(`Bonjour, je suis ${D.name}.`, bot.id, true); };
    ov.querySelectorAll('[data-add]').forEach((b) => { b.onclick = () => {
      keep(); if (D.blocks.length >= cat.slots) { say('Plus d’emplacement libre : retire d’abord un bloc.', 'error'); return; }
      const d = def(b.dataset.add); const p = {}; for (const x of d.params) p[x.k] = x.def;
      D.blocks.push({ type: d.type, p }); sel = D.blocks.length - 1; D.justAdded = sel; pop(true); paint();
    }; });
    ov.querySelectorAll('[data-slot]').forEach((b) => { b.onclick = (e) => {
      keep(); const rm = e.target.closest('[data-rm]');
      if (rm) { D.blocks.splice(Number(rm.dataset.rm), 1); sel = Math.min(sel, D.blocks.length - 1); pop(false); paint(); return; }
      sel = Number(b.dataset.slot); paint();
    }; });
    ov.querySelectorAll('[data-ksug]').forEach((b) => { b.onclick = (e) => { e.preventDefault(); if (D.blocks[sel]) { D.blocks[sel].p[b.dataset.kfor] = b.dataset.ksug; paint(); } }; });
    ov.querySelectorAll('[data-pk]').forEach((inp) => {
      const set = () => { if (D.blocks[sel]) D.blocks[sel].p[inp.dataset.pk] = inp.value; };
      inp.onchange = set; inp.oninput = set;
      if (inp.dataset.pk === 'keys') inp.onkeydown = (e) => { // capture du raccourci : on appuie sur les touches
        e.preventDefault(); if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return;
        const k = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Maj', e.metaKey && 'Win', e.key === ' ' ? 'Espace' : e.key.length === 1 ? e.key.toUpperCase() : e.key].filter(Boolean).join('+');
        inp.value = k; set();
      };
    });
    $('#sc-del')?.addEventListener('click', async () => {
      if (!confirm(`Supprimer le SALT « ${D.name} » ? Son caractère et ses blocs disparaissent.`)) return;
      try { await call('/api/salt', 'POST', { remove: bot.id }); say(`${D.name} a quitté le NEST.`); close(); ctx.onSaved(); } catch (e) { say(e.message, 'error'); }
    });
    $('#sc-save').onclick = async () => {
      keep();
      try {
        if (!bot.builtin) await call('/api/work/persona', 'POST', { save: { id: bot.id, name: D.name, text: D.text } });
        const r = await call('/api/salt', 'POST', { id: bot.id, patch: { mission: D.mission, face: D.face, voice: D.voice, awake: D.awake, talk: D.talk, links: D.links, blocks: D.blocks, slot: D.slot } });
        const nb = r.bots.find((x) => x.id === bot.id);
        if (nb && ((nb.uses.daemon && !bot.uses?.daemon) || (nb.uses.online && !bot.uses?.online))) setTimeout(() => wakeNotice(nb, r.daemon, D.face), 250);
        ctx.setFace(bot.id, D.face); ctx.setVoiceFor(bot.id, D.voice);
        say(`${D.name} : fiche enregistrée.`); close(); ctx.onSaved();
      } catch (e) { say(e.message, 'error'); }
    };
  }
  // « Nouveau SALT » : vierge, ou d'après un modèle (C4P1, le traducteur)
  async function create(template) {
    try { const r = await call('/api/salt', 'POST', { create: { template } }); ctx.setFace(r.created, (cat ||= await call('/api/salt/blocks')).templates.find((t) => t.id === template)?.face || 'blup'); ctx.onSaved(); open(r.created); } catch (e) { say(e.message, 'error'); }
  }
  async function templates() { cat ||= await call('/api/salt/blocks'); return cat.templates; }
  async function catalog() { cat ||= await call('/api/salt/blocks'); return cat; }
  return { open, create, templates, catalog };
}
