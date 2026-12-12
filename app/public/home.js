// Écran d'accueil de « Discuter » : le NEST (les SALT, petits bots mono-tâche) en haut, la grille des projets récents en dessous,
// et une recherche de projets. Il remplace l'arrivée directe sur la discussion ; work.js garde tout le reste (fils, discussion, tâches).
// Données : /api/salt (bots tirés des caractères), /api/work/projects (projets + métadonnées), sessions OpenCode et file des tâches.
const DAY = 86400000;
export function initHome(ctx) {
  const { call, say, esc, getS, faceOf, openProject, newProject, openPersona, startService } = ctx;
  let el = ctx.el;
  const H = { salts: null, meta: new Map(), tasks: [], q: '', drop: false, all: false, sig: '' };
  const norm = (d) => String(d || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
  const base = (p) => String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;

  async function load() {
    const [s, p, t] = await Promise.all([call('/api/salt').catch(() => null), call('/api/work/projects').catch(() => null), call('/api/tasks').catch(() => null)]);
    if (s) H.salts = s;
    if (p) H.meta = new Map(p.projects.map((x) => [norm(x.dir), x]));
    if (t) H.tasks = t.tasks || [];
  }
  const nameOf = (dir) => H.meta.get(norm(dir))?.name || ctx.aliasOf?.(dir) || base(dir);
  // projets connus (hors corbeille), avec fils, date de dernière activité et bots impliqués, du plus récent au plus ancien
  function projects() {
    const S = getS(); const rows = new Map();
    const row = (d) => { const k = norm(d); if (!rows.has(k)) { const m = H.meta.get(k) || {}; rows.set(k, { dir: d, ss: [], at: Date.parse(m.lastAt || m.addedAt || 0) || 0, bots: new Set() }); } return rows.get(k); };
    for (const d of S.projects) if (!ctx.inTrash(d)) row(d);
    for (const x of S.sessions) { const d = x.location?.directory; if (!d || ctx.inTrash(d) || ctx.sessTrashed(x.id)) continue; const r = row(d); r.ss.push(x); r.at = Math.max(r.at, x.time?.updated || 0); }
    for (const r of rows.values()) {
      const th = H.meta.get(norm(r.dir))?.threads || {};
      for (const x of r.ss) for (const b of th[x.id]?.bots || []) r.bots.add(b);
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

  // ------------------------------------------------------------ NEST
  function saltState(b) {
    const S = getS(); const run = H.tasks.find((t) => t.status === 'running');
    const act = S.st?.relay?.active;
    if (b.speaking && (act || run)) {
      const pct = run && run.maxTokens ? Math.min(97, Math.round((run.outTok / run.maxTokens) * 100)) : null;
      const what = run ? `Tâche : ${run.title}` : act?.phase === 'ecriture' ? 'Écrit une réponse' : act?.phase === 'chargement' ? 'Charge le modèle' : 'Lit la demande';
      return { k: 'work', label: 'Au travail', what, pct };
    }
    if (b.awake) return { k: 'awake', label: b.speaking ? 'Éveillé · en discussion' : 'Éveillé' };
    return { k: 'sleep', label: 'Endormi' };
  }
  function saltCard(b) {
    const st = saltState(b);
    const expr = st.k === 'work' ? 'souriant' : 'normal';
    const bar = st.k === 'work' ? `<div class="h-track" title="${esc(st.what)}"><div class="h-fill ${st.pct == null ? 'ind' : ''}" style="width:${st.pct ?? 35}%"></div></div><div class="h-what">${esc(st.what)}</div>` : '';
    const key = b.hotkey ? `<span class="h-key ${b.awake ? 'on' : ''}" title="${b.awake ? 'Raccourci actif' : 'Raccourci inactif tant que le SALT dort'}">⌨ ${esc(b.hotkey)}</span>` : '';
    return `<div class="h-salt ${st.k}" data-salt="${esc(b.id)}">
      <button class="h-face" data-talk="${esc(b.id)}" title="Parler avec ${esc(b.name)}"><img src="/v2/faces/${esc(faceOf(b.id, b.face))}-${expr}.webp" alt="">${st.k === 'sleep' ? '<span class="h-zz">z<small>z</small></span>' : ''}</button>
      <div class="h-sname">${esc(b.name)}</div>
      <div class="h-role" title="${esc(b.role)}">${esc(b.role)}</div>
      <div class="h-state"><i></i>${esc(st.label)}${key}</div>${bar}
      <div class="h-sbtns"><button class="btn small" data-wake="${esc(b.id)}">${b.awake ? 'Endormir' : 'Réveiller'}</button><button class="btn small ghost" data-setup="${esc(b.id)}" title="Caractère, visage et voix">⚙</button></div>
    </div>`;
  }

  // ------------------------------------------------------------ projets
  function projCard(r) {
    const S = getS(); const bots = [...r.bots].slice(0, 5);
    const n = S.st?.oc?.running ? `${r.live} fil${r.live > 1 ? 's' : ''}` : '';
    return `<button class="h-proj" data-open="${esc(r.dir)}" title="${esc(r.dir)}">
      <div class="h-pthumb"><span>${esc(nameOf(r.dir).slice(0, 1).toUpperCase())}</span></div>
      <div class="h-ptitle">${esc(nameOf(r.dir))}</div>
      <div class="h-pmeta">${esc(when(r.at))}${n ? ` · ${n}` : ''}</div>
      <div class="h-pbots">${bots.map((b) => `<img src="/v2/faces/${esc(faceOf(b))}-normal.webp" alt="" title="${esc(H.salts?.bots.find((x) => x.id === b)?.name || b)}">`).join('')}</div>
    </button>`;
  }
  function dropHtml(list) {
    const q = H.q.trim().toLowerCase();
    let rows; let foot = '';
    if (H.all) rows = list.slice().sort((a, b) => b.at - a.at);
    else if (q) rows = list.filter((r) => nameOf(r.dir).toLowerCase().includes(q) || r.dir.toLowerCase().includes(q));
    else rows = list.slice(0, 10);
    if (!H.all) foot = `<button class="h-dall" data-all="1">Tous les projets (${list.length}), du plus récent au plus ancien</button>`;
    const head = H.all ? '<div class="h-dh">Tous les projets</div>' : q ? '' : '<div class="h-dh">10 projets récents</div>';
    return head + (rows.map((r) => `<button class="h-ditem" data-open="${esc(r.dir)}"><b>${esc(nameOf(r.dir))}</b><span>${esc(when(r.at))}</span><small>${esc(r.dir)}</small></button>`).join('') || '<div class="h-dnone">Aucun projet ne porte ce nom.</div>') + foot;
  }

  function render(force) {
    const S = getS(); if (!el) return;
    const list = projects(); const bots = H.salts?.bots || [];
    const sig = JSON.stringify([bots, list.map((r) => [r.dir, r.at, r.live, [...r.bots]]), H.tasks.map((t) => [t.id, t.status, t.outTok]), S.st?.relay?.active?.phase || '', !!S.st?.oc?.running, H.q, H.drop, H.all]);
    if (!force && sig === H.sig) return; H.sig = sig;
    const keepFocus = document.activeElement?.id === 'h-q'; const pos = keepFocus ? document.activeElement.selectionStart : 0;
    el.innerHTML = `<div class="h-home">
      <section class="h-nest">
        <div class="h-sec"><h2>NEST</h2><span class="h-sub">Tes SALT : de petits bots qui ne font qu'une chose, réveillés quand tu en as besoin.</span></div>
        <div class="h-salts">${bots.map(saltCard).join('')}<button class="h-salt h-new" id="h-newsalt"><span class="h-plus">＋</span><div class="h-sname">Nouveau SALT</div><div class="h-role">Un caractère, une mission</div></button></div>
      </section>
      <section class="h-projs">
        <div class="h-sec"><h2>Projets récents</h2><span class="v2-grow"></span>
          <div class="h-search"><input class="input" id="h-q" placeholder="Chercher un projet…" autocomplete="off" value="${esc(H.q)}">${H.drop ? `<div class="h-drop">${dropHtml(list)}</div>` : ''}</div></div>
        ${S.st && !S.st.oc?.running ? '<div class="h-svc">Le service de discussion est arrêté : le nombre de fils s\'affichera une fois démarré. <button class="btn small primary" id="h-start">▶ Démarrer</button></div>' : ''}
        <div class="h-pgrid"><button class="h-proj h-pnew" id="h-newproj"><div class="h-pthumb"><span>＋</span></div><div class="h-ptitle">Nouveau projet</div><div class="h-pmeta">Choisir un dossier</div></button>${list.slice(0, 11).map(projCard).join('')}</div>
      </section></div>`;
    const qi = el.querySelector('#h-q');
    if (keepFocus) { qi.focus(); qi.setSelectionRange(pos, pos); }
    qi.onfocus = () => { if (!H.drop) { H.drop = true; render(true); } };
    qi.oninput = () => { H.q = qi.value; H.all = false; H.drop = true; render(true); };
    qi.onkeydown = (e) => { if (e.key === 'Escape') { H.drop = false; H.q = ''; H.all = false; qi.blur(); render(true); } else if (e.key === 'Enter') { const f = el.querySelector('.h-drop [data-open]'); if (f) f.click(); } };
    el.querySelector('#h-newproj').onclick = newProject;
    el.querySelector('#h-newsalt').onclick = () => openPersona(null);
    el.querySelector('#h-start')?.addEventListener('click', startService);
    el.querySelectorAll('[data-all]').forEach((b) => { b.onmousedown = (e) => e.preventDefault(); b.onclick = () => { H.all = true; render(true); el.querySelector('#h-q')?.focus(); }; });
    el.querySelectorAll('[data-open]').forEach((b) => { b.onmousedown = (e) => e.preventDefault(); b.onclick = () => { H.drop = false; H.all = false; openProject(b.dataset.open); }; });
    el.querySelectorAll('[data-wake]').forEach((b) => { b.onclick = async () => { const bot = bots.find((x) => x.id === b.dataset.wake); try { H.salts = await call('/api/salt', 'POST', { id: bot.id, patch: { awake: !bot.awake } }); say(bot.awake ? `${bot.name} s'endort.` : `${bot.name} est réveillé.`); } catch (er) { say(er.message, 'error'); } render(true); }; });
    el.querySelectorAll('[data-setup]').forEach((b) => { b.onclick = () => openPersona(b.dataset.setup); });
    el.querySelectorAll('[data-talk]').forEach((b) => { b.onclick = () => ctx.talkTo(b.dataset.talk, list[0]?.dir || ''); });
  }
  document.addEventListener('mousedown', (e) => { if (H.drop && el?.isConnected && !e.target.closest('.h-search')) { H.drop = false; H.all = false; render(true); } });
  let busy = false;
  async function refresh() { if (busy) return; busy = true; try { await load(); render(); } finally { busy = false; } }
  return { attach: (node) => { el = node; refresh(); }, render, refresh, reloadSalts: async () => { H.salts = await call('/api/salt').catch(() => H.salts); render(true); } };
}
