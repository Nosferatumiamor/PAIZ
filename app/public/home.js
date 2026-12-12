import { wakeNotice } from './saltnotice.js';
// Écran d'accueil de « Discuter », version épurée : PAIZ au centre, les SALT (petits bots mono-tâche) qui flottent en une rangée,
// la grille des projets récents, une recherche, et l'interrupteur de pré-chauffe en bas à droite (UN projet à la fois).
// Le bandeau du haut disparaît ici (body[data-zen]) ; la charge machine et la pastille moteur se rangent en bas à gauche (v2.css).
// Données : /api/salt, /api/work/projects, /api/work/preheat, sessions OpenCode et file des tâches.
const DAY = 86400000;
export const norm = (d) => String(d || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
// petit interrupteur à bascule (rond qui glisse) : partagé avec l'en-tête de la discussion
export function switchHtml(id, on, title) { return `<button class="z-switch ${on ? 'on' : ''}" id="${id}" role="switch" aria-checked="${on}" title="${title}"><i></i></button>`; }

export function initHome(ctx) {
  const { call, say, esc, getS, faceOf, openProject, newProject, startService } = ctx;
  let el = ctx.el;
  const H = { salts: null, meta: new Map(), tasks: [], pre: null, sel: '', q: '', drop: false, all: false, sig: '' };
  const base = (p) => String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;

  async function load() {
    const [s, p, t, ph, dm] = await Promise.all([call('/api/salt').catch(() => null), call('/api/work/projects').catch(() => null), call('/api/tasks').catch(() => null), call('/api/work/preheat').catch(() => null), call('/api/saltd').catch(() => null)]);
    if (dm) H.dm = dm;
    if (s) H.salts = s;
    if (p) H.meta = new Map(p.projects.map((x) => [norm(x.dir), x]));
    if (t) H.tasks = t.tasks || [];
    if (ph) H.pre = ph.preheat;
  }
  const nameOf = (dir) => H.meta.get(norm(dir))?.name || ctx.aliasOf?.(dir) || base(dir);
  function projects() {
    const S = getS(); const rows = new Map();
    const row = (d) => { const k = norm(d); if (!rows.has(k)) { const m = H.meta.get(k) || {}; rows.set(k, { dir: d, ss: [], at: Date.parse(m.lastAt || m.addedAt || 0) || 0, bots: new Set() }); } return rows.get(k); };
    for (const d of S.projects) if (!ctx.inTrash(d)) row(d);
    for (const x of S.sessions) { const d = x.location?.directory; if (!d || ctx.inTrash(d) || ctx.sessTrashed(x.id)) continue; const r = row(d); r.ss.push(x); r.at = Math.max(r.at, x.time?.updated || 0); }
    for (const r of rows.values()) {
      const m = H.meta.get(norm(r.dir)) || {}; const th = m.threads || {};
      for (const b of m.bots || []) r.bots.add(b); // bots posés sur le projet (glisser-déposer)
      r.live = r.ss.filter((x) => !th[x.id]?.archived).length;
    }
    return [...rows.values()].sort((a, b) => b.at - a.at);
  }
  const when = (t) => {
    if (!t) return 'jamais ouvert';
    const d = new Date(t); const now = new Date(); const days = Math.floor((new Date(now.toDateString()) - new Date(d.toDateString())) / DAY);
    const hm = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    return days <= 0 ? `aujourd'hui, ${hm}` : days === 1 ? `hier, ${hm}` : days < 7 ? `il y a ${days} jours` : d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
  };

  // ------------------------------------------------------------ pré-chauffe (un seul projet)
  const preDir = () => H.pre?.dir || '';
  async function setPreheat(dir) {
    try {
      const r = await call('/api/work/preheat', 'POST', { dir: dir || '' }); H.pre = r.preheat;
      if (r.preheat) say(`Pré-chauffe : ${nameOf(r.preheat.dir)}${r.previous && norm(r.previous.dir) !== norm(r.preheat.dir) ? ` (retirée de ${nameOf(r.previous.dir)})` : ''}. Le modèle se prépare.`);
      else say('Pré-chauffe coupée : rien ne se charge au démarrage.');
      if (r.note) say(r.note);
    } catch (e) { say(e.message, 'error'); }
    render(true); ctx.onPreheat?.();
  }

  // ------------------------------------------------------------ NEST : une rangée de bots qui flottent
  function saltState(b) {
    const S = getS(); const run = H.tasks.find((t) => t.status === 'running'); const act = S.st?.relay?.active;
    if (b.speaking && (act || run)) {
      const pct = run && run.maxTokens ? Math.min(97, Math.round((run.outTok / run.maxTokens) * 100)) : null;
      const what = run ? `Tâche : ${run.title}` : act?.phase === 'ecriture' ? 'Écrit une réponse' : act?.phase === 'chargement' ? 'Charge le modèle' : 'Lit la demande';
      return { k: 'work', label: 'Au travail', what, pct };
    }
    if (b.awake) return { k: 'awake', label: b.speaking ? 'Éveillé · en discussion' : 'Éveillé' };
    return { k: 'sleep', label: 'Endormi' };
  }
  function pebble(b, i) {
    const st = saltState(b);
    const key = b.hotkey ? `<span class="h-key ${b.uses?.daemon ? 'on' : ''}" title="${b.uses?.daemon ? 'Raccourci actif' : 'Raccourci inactif (SALT endormi ou débranché du démon)'}">⌨ ${esc(b.hotkey)}</span>` : '';
    const tipD = `Démon clavier : ${b.uses?.daemon ? 'branché. Il répond dans toutes tes applis' : b.links?.daemon ? 'se branchera à son réveil' : 'débranché'}${b.slot ? ` (touche d’appel puis ${b.slot})` : ''}${b.hotkey ? ` · raccourci ${b.hotkey}` : ''}`;
    const tipO = `En ligne : ${b.uses?.online ? 'branché. Il peut chercher sur Internet' : b.links?.online ? 'se branchera à son réveil' : 'débranché'}`;
    const links = `${b.needs?.daemon ? `<span class="z-link ${b.uses.daemon ? 'on' : ''}" data-tip="${esc(tipD)}">⌨</span>` : ''}${b.needs?.online ? `<span class="z-link ${b.uses.online ? 'on' : ''}" data-tip="${esc(tipO)}">🌐</span>` : ''}`;
    return `<div class="z-peb ${st.k}" style="--d:${(i * 0.7) % 4}s">
      <button class="z-face" data-bot="${esc(b.id)}" title="${esc(b.name)} : clic = sa fiche · clic maintenu = le poser sur un projet"><img src="/v2/faces/${esc(faceOf(b.id))}-${st.k === 'work' ? 'souriant' : 'normal'}.webp" alt="">${st.k === 'sleep' ? '<span class="h-zz">z<small>z</small></span>' : ''}</button>
      <div class="z-pname"><i></i>${esc(b.name)}</div>${links ? `<div class="z-links">${links}</div>` : ''}
      ${st.k === 'work' ? `<div class="h-track" title="${esc(st.what)}"><div class="h-fill ${st.pct == null ? 'ind' : ''}" style="width:${st.pct ?? 35}%"></div></div>` : ''}
      <div class="z-more"><div class="z-role">${esc(b.role)}</div><div class="z-st">${esc(st.label)}${st.k === 'work' ? ` · ${esc(st.what)}` : ''}${key}</div>
        <div class="z-btns"><button class="btn small primary" data-talk="${esc(b.id)}">Parler</button><button class="btn small" data-wake="${esc(b.id)}">${b.awake ? 'Endormir' : 'Réveiller'}</button><button class="btn small ghost" data-setup="${esc(b.id)}" title="Caractère, visage et voix">⚙</button></div></div>
    </div>`;
  }

  // ------------------------------------------------------------ projets
  function projCard(r) {
    const S = getS(); const bots = [...r.bots].slice(0, 8); const sel = norm(r.dir) === norm(H.sel); const hot = norm(r.dir) === norm(preDir());
    const n = S.st?.oc?.running ? ` · ${r.live} fil${r.live > 1 ? 's' : ''}` : '';
    return `<div class="z-proj ${sel ? 'sel' : ''} ${hot ? 'hot' : ''}" data-pick="${esc(r.dir)}" title="${esc(r.dir)}" tabindex="0">
      ${hot ? '<span class="z-hot" title="Projet en pré-chauffe">♨</span>' : ''}
      <div class="z-ptitle">${esc(nameOf(r.dir))}</div>
      <div class="z-pmeta">${esc(when(r.at))}${n}</div>
      <div class="z-pfoot"><div class="z-pbots">${bots.map((b) => `<img src="/v2/faces/${esc(faceOf(b))}-normal.webp" alt="" draggable="false" data-pbot="${esc(b)}" data-from="${esc(r.dir)}" title="${esc(H.salts?.bots.find((x) => x.id === b)?.name || b)} : glisser hors du projet pour l'enlever, sur un autre pour l'y déplacer">`).join('')}</div><button class="btn small primary z-open" data-open="${esc(r.dir)}">Ouvrir</button></div>
    </div>`;
  }
  function dropHtml(list) {
    const q = H.q.trim().toLowerCase(); let rows;
    if (H.all) rows = list.slice().sort((a, b) => b.at - a.at);
    else if (q) rows = list.filter((r) => nameOf(r.dir).toLowerCase().includes(q) || r.dir.toLowerCase().includes(q));
    else rows = list.slice(0, 10);
    const foot = H.all ? '' : `<button class="h-dall" data-all="1">Tous les projets (${list.length}), du plus récent au plus ancien</button>`;
    const head = H.all ? '<div class="h-dh">Tous les projets</div>' : q ? '' : '<div class="h-dh">10 projets récents</div>';
    return head + (rows.map((r) => `<button class="h-ditem" data-open="${esc(r.dir)}"><b>${esc(nameOf(r.dir))}</b><span>${esc(when(r.at))}</span><small>${esc(r.dir)}</small></button>`).join('') || '<div class="h-dnone">Aucun projet ne porte ce nom.</div>') + foot;
  }

  function render(force) {
    const S = getS(); if (!el || H.drag) return; // pas de redessin pendant un glisser-déposer
    const list = projects(); const bots = H.salts?.bots || [];
    if (!H.sel || !list.some((r) => norm(r.dir) === norm(H.sel))) H.sel = (preDir() && list.find((r) => norm(r.dir) === norm(preDir()))?.dir) || list[0]?.dir || '';
    const sig = JSON.stringify([bots, list.map((r) => [r.dir, r.at, r.live, [...r.bots]]), H.tasks.map((t) => [t.id, t.status, t.outTok]), S.st?.relay?.active?.phase || '', !!S.st?.oc?.running, H.q, H.drop, H.all, H.sel, preDir(), H.dm]);
    if (!force && sig === H.sig) return; H.sig = sig;
    const keepFocus = document.activeElement?.id === 'h-q'; const pos = keepFocus ? document.activeElement.selectionStart : 0;
    const selName = H.sel ? nameOf(H.sel) : ''; const on = !!H.sel && norm(H.sel) === norm(preDir());
    el.innerHTML = `<div class="z-home${H.shown ? '' : ' first'}">
      <header class="z-hero"><img class="z-logo" src="/v2/logo.webp" alt=""><h1 class="z-title">PA<b>IZ</b></h1>
        <nav class="z-nav"><button class="on" title="Accueil : bots et projets" aria-current="page">Accueil</button><button data-proj="1" title="Revenir à la dernière discussion ouverte">Projet</button><button data-go="models">Modèles</button><button data-go="tools">Outils</button><button data-go="care">Ménage</button><button data-go="settings">Réglages</button><button data-lang="1" title="Language / Langue">${ctx.langLabel?.() || 'FR'}</button></nav></header>
      <section class="z-nest" aria-label="NEST">
        <div class="z-row">${bots.map(pebble).join('')}<div class="z-peb z-new"><button class="z-face" id="h-newsalt" title="Nouveau SALT : un caractère, une mission"><span>＋</span></button><div class="z-pname">Nouveau SALT</div></div></div>
      </section>
      <section class="z-projs">
        <div class="z-phead"><h2>Projets</h2><span class="v2-grow"></span>
          <div class="h-search"><input class="input" id="h-q" placeholder="Chercher un projet…" autocomplete="off" value="${esc(H.q)}">${H.drop ? `<div class="h-drop">${dropHtml(list)}</div>` : ''}</div></div>
        ${S.st && !S.st.oc?.running ? '<div class="h-svc">Le service de discussion est arrêté : le nombre de fils s\'affichera une fois démarré. <button class="btn small" id="h-start">▶ Démarrer</button></div>' : ''}
        <div class="z-pgrid"><button class="z-proj z-pnew" id="h-newproj"><span class="z-plus">＋</span><div class="z-ptitle">Nouveau projet</div><div class="z-pmeta">Choisir un dossier</div></button>${list.slice(0, 11).map(projCard).join('')}</div>
      </section>
      <div class="z-corner">
      ${H.dm?.users?.length ? `<div class="z-preheat z-daemon"><span class="z-prel"><b>⌨ Démon clavier</b><small>${H.dm.running ? `touche d’appel <button class="z-leader" id="h-leader" title="Changer la touche d'appel">${esc(H.dm.leader)}</button> puis la place${H.dm.error ? ` · <span class="z-warn" title="${esc(H.dm.error)}">⚠</span>` : ''}` : (H.dm.error ? `<span class="z-warn">${esc(H.dm.error)}</span>` : 'démarrage…')}</small></span><span class="z-chips">${H.dm.users.map((u) => `<button class="z-chip" data-unlink="daemon:${esc(u.id)}" title="Débrancher ${esc(u.name)} du démon (le démon s’éteint si plus personne ne s’en sert)"><img src="/v2/faces/${esc(faceOf(u.id))}-normal.webp" alt="">${u.slot ? `<i>${esc(u.slot)}</i>` : ''}<b>✕</b></button>`).join('')}</span></div>` : ''}
      ${H.dm?.online?.length ? `<div class="z-preheat z-daemon"><span class="z-prel"><b>🌐 En ligne</b><small>recherches sur Internet</small></span><span class="z-chips">${H.dm.online.map((u) => `<button class="z-chip" data-unlink="online:${esc(u.id)}" title="Couper l’accès Internet de ${esc(u.name)}"><img src="/v2/faces/${esc(faceOf(u.id))}-normal.webp" alt=""><b>✕</b></button>`).join('')}</span></div>` : ''}
      ${H.sel ? `<div class="z-preheat"><span class="z-prel"><b>Pré-chauffe</b><small>${on ? `prête pour ${esc(selName)}` : preDir() ? `sur ${esc(nameOf(preDir()))} · basculer vers ${esc(selName)}` : esc(selName)}</small></span>${switchHtml('h-pre', on, on ? 'Couper la pré-chauffe' : `Pré-chauffer ${selName} (un seul projet à la fois)`)}</div>` : ''}
      </div>
    </div>`;
    H.shown = true;
    const qi = el.querySelector('#h-q');
    if (keepFocus) { qi.focus(); qi.setSelectionRange(pos, pos); }
    qi.onfocus = () => { if (!H.drop) { H.drop = true; render(true); } };
    qi.oninput = () => { H.q = qi.value; H.all = false; H.drop = true; render(true); };
    qi.onkeydown = (e) => { if (e.key === 'Escape') { H.drop = false; H.q = ''; H.all = false; qi.blur(); render(true); } else if (e.key === 'Enter') { el.querySelector('.h-drop [data-open]')?.click(); } };
    el.querySelector('#h-newproj').onclick = newProject;
    el.querySelector('#h-newsalt').onclick = async (e) => { // « Nouveau SALT » : vierge ou d'après un modèle
      e.stopPropagation(); document.querySelector('.z-tpl')?.remove();
      const r = e.currentTarget.getBoundingClientRect(); const ts = await ctx.saltTemplates().catch(() => []); // la position avant l'attente : currentTarget s'efface ensuite
      const m = document.createElement('div'); m.className = 'z-tpl'; m.style.left = `${Math.min(r.left + r.width / 2, innerWidth - 210)}px`; m.style.top = `${r.bottom + 8}px`;
      const cat = await ctx.saltCatalog().catch(() => null); const kindOf = (t) => cat?.blocks.find((b) => b.type === t);
      const gems = (t) => (t.blocks || []).map((x) => { const d = kindOf(x); return d ? `<span class="sc-gem mini k-${d.kind}" title="${esc(d.label)}"><i>${d.icon}</i></span>` : ''; }).join('');
      m.innerHTML = `<div class="z-tplh"><b>Nouveau SALT</b><small>Choisis un mélange tout prêt : tu pourras changer ses matérias ensuite.</small></div>` + ts.map((t) => `<button data-tpl="${esc(t.id)}"><img src="/v2/faces/${esc(t.face)}-normal.webp" alt=""><span><b>${esc(t.id === 'vierge' ? 'SALT vierge' : t.name)} <em>${esc(t.role || '')}</em></b><span class="z-gems">${gems(t)}</span><small>${esc(t.pitch || '')}</small></span></button>`).join('');
      document.body.appendChild(m);
      m.querySelectorAll('[data-tpl]').forEach((b) => { b.onclick = () => { m.remove(); ctx.newSalt(b.dataset.tpl); }; });
      setTimeout(() => document.addEventListener('mousedown', function off(ev) { if (!ev.target.closest('.z-tpl')) { m.remove(); document.removeEventListener('mousedown', off); } }), 0);
    };
    el.querySelector('#h-start')?.addEventListener('click', startService);
    el.querySelector('#h-pre')?.addEventListener('click', () => setPreheat(on ? '' : H.sel));
    el.querySelectorAll('[data-unlink]').forEach((b) => { b.onclick = async () => {
      const [what, id] = b.dataset.unlink.split(':'); const bot = bots.find((x) => x.id === id);
      try { const r = await call('/api/salt', 'POST', { id, patch: { links: { [what]: false } } }); H.salts = r; H.dm = r.daemon || H.dm; say(what === 'daemon' ? `${bot?.name || id} débranché du démon${H.dm?.on ? '' : ' · le démon s’éteint'}.` : `${bot?.name || id} n’a plus accès à Internet.`); } catch (e) { say(e.message, 'error'); }
      render(true);
    }; });
    el.querySelector('#h-leader')?.addEventListener('click', async () => {
      const v = prompt('Touche d’appel des SALT (ex. Ctrl+Maj+Espace, Alt+², Ctrl+Alt+S) :', H.dm?.leader || ''); if (!v) return;
      try { H.dm = await call('/api/saltd', 'POST', { leader: v }); if (H.dm.regs?.leader && H.dm.regs.leader !== 'ok') say(H.dm.regs.leader, 'error'); else say(`Touche d’appel : ${H.dm.leader}`); } catch (e) { say(e.message, 'error'); }
      render(true);
    });
    el.querySelectorAll('[data-go]').forEach((b) => { b.onclick = () => leave(() => window.paizV2?.setGroup(b.dataset.go)); });
    el.querySelector('[data-proj]')?.addEventListener('click', () => leave(() => ctx.toProject?.()));
    el.querySelector('[data-lang]').onclick = () => ctx.toggleLang?.();
    el.querySelectorAll('[data-all]').forEach((b) => { b.onmousedown = (e) => e.preventDefault(); b.onclick = () => { H.all = true; render(true); el.querySelector('#h-q')?.focus(); }; });
    el.querySelectorAll('[data-open]').forEach((b) => { b.onmousedown = (e) => e.preventDefault(); b.onclick = (e) => { e.stopPropagation(); H.drop = false; H.all = false; openProject(b.dataset.open); }; });
    // une case de projet se sélectionne au clic (pour la pré-chauffe) ; double-clic ou « Ouvrir » pour entrer
    el.querySelectorAll('[data-pick]').forEach((c) => {
      c.onclick = () => { if (norm(H.sel) !== norm(c.dataset.pick)) { H.sel = c.dataset.pick; render(true); } };
      c.ondblclick = () => openProject(c.dataset.pick);
      c.onkeydown = (e) => { if (e.key === 'Enter') openProject(c.dataset.pick); };
    });
    el.querySelectorAll('[data-wake]').forEach((b) => { b.onclick = async () => {
      const bot = bots.find((x) => x.id === b.dataset.wake);
      try {
        const r = await call('/api/salt', 'POST', { id: bot.id, patch: { awake: !bot.awake, ...(!bot.awake ? { links: { daemon: true, online: true } } : {}) } }); H.salts = r; H.dm = r.daemon || H.dm;
        say(bot.awake ? `${bot.name} s'endort.` : `${bot.name} est réveillé.`);
        if (!bot.awake) wakeNotice(r.bots.find((x) => x.id === bot.id), H.dm, faceOf(bot.id));
      } catch (er) { say(er.message, 'error'); }
      render(true);
    }; });
    el.querySelectorAll('[data-bot]').forEach((b) => { b.onpointerdown = (e) => grab(e, b.dataset.bot, '', b.querySelector('img')?.src); });
    el.querySelectorAll('[data-pbot]').forEach((b) => { b.onpointerdown = (e) => { e.stopPropagation(); grab(e, b.dataset.pbot, b.dataset.from, b.src); }; b.onclick = (e) => e.stopPropagation(); });
    el.querySelectorAll('[data-setup]').forEach((b) => { b.onclick = () => ctx.openCard(b.dataset.setup); });
    el.querySelectorAll('[data-talk]').forEach((b) => { b.onclick = () => ctx.talkTo(b.dataset.talk, H.sel || list[0]?.dir || ''); });
  }
  // ------------------------------------------------------------ glisser-déposer des bots
  // Depuis le NEST : clic court = fiche du bot ; clic maintenu (ou glissé) = poser sa bulle sur un projet (on peut le poser sur plusieurs).
  // Depuis la bulle d'un projet : glisser sur un autre projet = déplacer (pas de copie) ; lâcher hors des projets = l'enlever.
  function grab(e, bot, from, src) {
    if (e.button !== 0) return; e.preventDefault();
    const x0 = e.clientX; const y0 = e.clientY; let ghost = null; let over = null;
    const start = () => {
      if (H.drag) return; H.drag = { bot, from };
      ghost = document.createElement('img'); ghost.className = 'z-ghost'; ghost.src = src || `/v2/faces/${faceOf(bot)}-normal.webp`; document.body.appendChild(ghost);
      document.body.classList.add('z-dragging'); move({ clientX: x0, clientY: y0 });
      if (from) el.querySelectorAll(`[data-pbot="${CSS.escape(bot)}"][data-from="${CSS.escape(from)}"]`).forEach((i) => i.classList.add('z-leaving'));
    };
    const hold = setTimeout(start, 260);
    const move = (ev) => {
      if (!H.drag) { if (Math.hypot(ev.clientX - x0, ev.clientY - y0) > 6) { clearTimeout(hold); start(); } else return; }
      ghost.style.left = `${ev.clientX}px`; ghost.style.top = `${ev.clientY}px`;
      const t = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('[data-pick]') || null;
      if (t !== over) { over?.classList.remove('z-over'); over = t; over?.classList.add('z-over'); }
      const out = from && !t; ghost.classList.toggle('out', !!out);
    };
    const up = async () => {
      clearTimeout(hold); document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up);
      if (!H.drag) { if (!from) ctx.openCard(bot); return; } // clic court sur un bot du NEST : sa fiche
      ghost?.remove(); document.body.classList.remove('z-dragging'); over?.classList.remove('z-over');
      const to = over?.dataset.pick || ''; H.drag = null;
      const name = H.salts?.bots.find((x) => x.id === bot)?.name || bot;
      try {
        if (to && from && norm(to) === norm(from)) { /* reposé au même endroit */ }
        else if (to) {
          if (from) await call('/api/work/projects/meta', 'POST', { dir: from, removeBot: bot });
          await call('/api/work/projects/meta', 'POST', { dir: to, addBot: bot });
          say(from ? `${name} passe de ${nameOf(from)} à ${nameOf(to)}.` : `${name} rejoint ${nameOf(to)}.`);
        } else if (from) { await call('/api/work/projects/meta', 'POST', { dir: from, removeBot: bot }); say(`${name} quitte ${nameOf(from)}.`); }
      } catch (er) { say(er.message, 'error'); }
      await load(); render(true);
    };
    document.addEventListener('pointermove', move); document.addEventListener('pointerup', up);
  }
  // Sortie de l'accueil : le logo et le titre s'effacent, la ligne de menu monte prendre la place du bandeau, le reste s'estompe ; puis l'écran demandé.
  function leave(go) {
    const home = el?.querySelector('.z-home'); const nav = el?.querySelector('.z-nav');
    if (!home || !nav || matchMedia('(prefers-reduced-motion: reduce)').matches) { go(); return; }
    home.style.setProperty('--lift', `${Math.round(14 - nav.getBoundingClientRect().top)}px`);
    home.classList.remove('first'); home.classList.add('z-leave'); H.drag = { leaving: true }; // bloque les redessins pendant l'animation
    setTimeout(() => { H.drag = null; H.sig = ''; go(); }, 480);
  }
  document.addEventListener('mousedown', (e) => { if (H.drop && el?.isConnected && !e.target.closest('.h-search')) { H.drop = false; H.all = false; render(true); } });
  let busy = false;
  async function refresh() { if (busy) return; busy = true; try { await load(); render(); } finally { busy = false; } }
  return {
    attach: (node) => { el = node; refresh(); }, render, refresh,
    enter: () => { H.shown = false; H.sig = ''; refresh().then(() => render(true)); }, // retour à l'accueil : fondu d'entrée rejoué
    reloadSalts: async () => { H.salts = await call('/api/salt').catch(() => H.salts); render(true); },
    preheatDir: preDir, setPreheat, loadPreheat: async () => { try { H.pre = (await call('/api/work/preheat')).preheat; } catch { /* serveur pas prêt */ } },
  };
}
