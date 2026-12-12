#!/usr/bin/env node
// Balayage VRAM x RAM x calcul processeur du moteur llama.cpp officiel (Docs/BOOST_2026-12.md §9).
// Pour chaque réglage : chargement, puis 3 requêtes à la suite sur la même conversation de code (prompt froid ~2 500 jetons puis deux
// relances courtes), 128 jetons écrits chacune, température 0. On relève la vitesse d'écriture de chaque requête (la 3e = régime établi,
// le cache de fichiers de Windows s'étant rempli), la lecture du prompt, la VRAM ajoutée, la mémoire privée du moteur et la baisse de la
// RAM disponible (le cache de fichiers de Windows n'y compte pas : il est rendu dès qu'un programme en a besoin).
//   node engine/scripts/sweep-ram.mjs --model C:\...\x.gguf --tag qwen [--caches 1500,4000,6800] [--shares 0,0.25,0.5]
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const MODEL = opt('model'); const TAG = opt('tag', path.basename(MODEL || ''));
const EXE = opt('exe', path.join(ROOT, 'llama-official', 'llama-server.exe'));
const PORT = Number(opt('port', 8799)); const GEN = Number(opt('gen', 128));
const CACHES = opt('caches', '1500,4000,6800').split(',').map(Number);
const SHARES = opt('shares', '0.25,0.5').split(',').map(Number).filter((x) => x > 0);
const SHARE_AT = Number(opt('share-at', 4000));
const UB = String(opt('ub', 2048));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const vramUsed = () => { try { return Number(execFileSync('nvidia-smi', ['--query-gpu=memory.used', '--format=csv,noheader,nounits'], { encoding: 'utf8' }).trim().split('\n')[0]); } catch { return null; } };
const privMib = (pid) => { try { return Math.round(Number(execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).PrivateMemorySize64`], { encoding: 'utf8' }).trim()) / 1048576); } catch { return null; } };
const src = fs.readFileSync(path.join(ROOT, 'src', 'ExpertStore.cpp'), 'utf8').slice(0, 9000);
const TURNS = [
  `Voici un fichier C++ :\n\n${src}\n\nExplique en français, de façon structurée, ce que fait ce fichier.`,
  'Propose trois améliorations concrètes de ce code, avec un exemple de code pour la première.',
  'Écris un petit test unitaire pour la fonction la plus importante.',
];

async function one(io, cacheMib, share, ramMib = 0, excl = 0, cpuRam = 0, resident = 1) {
  const env = { ...process.env, LLAMA_NO_PREFETCH: '1', LLAMA_MOE_CACHE_DIRECT_IO: io === 'direct' ? '1' : '0', LLAMA_MOE_RAM_MIB: String(ramMib), LLAMA_MOE_RAM_EXCLUSIVE: String(excl), LLAMA_MOE_CPU_RAM_MIB: String(cpuRam), LLAMA_MOE_CPU_RESIDENT: String(resident) };
  const argv = ['-m', MODEL, '--host', '127.0.0.1', '--port', String(PORT), '-c', '8192', '-np', '1', '-ngl', '99', '-cmoe', '-lm', 'mmap',
    '--moe-cache-mib', String(cacheMib), '-b', UB, '-ub', UB, '--no-webui', '--cache-ram', '1024', '--reasoning-budget', '0'];
  if (share > 0) argv.push('--moe-cache-cpu-share', String(share));
  const vram0 = vramUsed(); const avail0 = os.freemem();
  const p = spawn(EXE, argv, { cwd: path.dirname(EXE), env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let errTail = ''; let shrinks = 0; p.stderr.on('data', (d) => { errTail = (errTail + d).slice(-6000); shrinks += (String(d).match(/tier reduced/g) || []).length; });
  let vramPeak = 0; let privPeak = 0; let availMin = avail0; let lowMem = false;
  const poll = setInterval(() => { const v = vramUsed(); if (v) vramPeak = Math.max(vramPeak, v); const fm = os.freemem(); availMin = Math.min(availMin, fm);
    if (fm < 2 * 1024 ** 3 && !lowMem) { lowMem = true; console.error(`RAM disponible ${Math.round(fm / 1048576)} Mo : moteur arrêté`); p.kill(); } }, 500);
  const pollPriv = setInterval(() => { const m = privMib(p.pid); if (m) privPeak = Math.max(privPeak, m); }, 2000);
  const t0 = Date.now(); const row = { tag: TAG, io, cacheMib, share, ramMib, excl, cpuRam, resident, ub: Number(UB), at: new Date().toISOString() };
  try {
    for (;;) {
      if (p.exitCode != null) throw new Error(`moteur arrêté (code ${p.exitCode}) : ${errTail.slice(-500)}`);
      try { const r = await fetch(`http://127.0.0.1:${PORT}/health`); if (r.ok) break; } catch { /* pas encore */ }
      if (Date.now() - t0 > 600000) throw new Error('pas prêt après 10 min'); await sleep(1000);
    }
    row.loadS = +((Date.now() - t0) / 1000).toFixed(1);
    const msgs = []; const gen = []; let sha = crypto.createHash('sha256');
    for (const q of TURNS) {
      msgs.push({ role: 'user', content: q });
      const r = await fetch(`http://127.0.0.1:${PORT}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: msgs, max_tokens: GEN, temperature: 0, top_k: 1, seed: 1, chat_template_kwargs: { enable_thinking: false } }) });
      if (lowMem) throw new Error('arrêté : RAM disponible < 2 Go');
      const j = await r.json(); const tm = j.timings || {}; const text = j.choices?.[0]?.message?.content ?? '';
      msgs.push({ role: 'assistant', content: text }); sha.update(text);
      { const td = path.join(ROOT, 'reports', 'boost', 'textes'); fs.mkdirSync(td, { recursive: true }); fs.appendFileSync(path.join(td, `${TAG}-c${cacheMib}-s${share}-r${ramMib}x${excl}-cpu${cpuRam}-res${resident}.txt`), `=== tour ${gen.length + 1} ===\n${text}\n\n`); }
      gen.push(+(tm.predicted_n / (tm.predicted_ms / 1000)).toFixed(2));
      if (!row.promptTps) { row.promptTok = tm.prompt_n; row.promptTps = +(tm.prompt_n / (tm.prompt_ms / 1000)).toFixed(1); }
    }
    // 4e requête : une NOUVELLE longue question (autre partie du fichier), l'étage RAM étant rempli : vitesse de lecture d'un prompt « tiède »
    { const src2 = fs.readFileSync(path.join(ROOT, 'src', 'ExpertStore.cpp'), 'utf8').slice(9000, 18000);
      const r = await fetch(`http://127.0.0.1:${PORT}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: `Résume ce code :\n\n${src2}` }], max_tokens: 16, temperature: 0, cache_prompt: false, chat_template_kwargs: { enable_thinking: false } }) });
      const tm = (await r.json()).timings || {}; row.prompt2Tok = tm.prompt_n; row.prompt2Tps = +(tm.prompt_n / (tm.prompt_ms / 1000)).toFixed(1); }
    Object.assign(row, { gen1: gen[0], gen2: gen[1], gen3: gen[2], vramMib: vramPeak - vram0, privMib: privPeak, availDropMib: Math.round((avail0 - availMin) / 1048576), sha: sha.digest('hex').slice(0, 12) });
    const m = errTail.match(/direct I\/O (on|off)/); if (m) row.directIo = m[1];
    { const cm = [...errTail.matchAll(/CPU experts: (\d+)\/(\d+) MiB in the working set, ([0-9.]+)% new \((\d+)\/(\d+)\), (\d+) taken out/g)].pop(); if (cm) Object.assign(row, { cpuWsMib: +cm[1], cpuNewPct: +cm[3], cpuTrims: +cm[6] }); }
    if (shrinks) row.tierShrinks = shrinks; const tr = [...errTail.matchAll(/tier reduced to (\d+) MiB/g)].pop(); if (tr) row.tierLastCapMib = Number(tr[1]);
    const tl = [...errTail.matchAll(/RAM tier: [^\n]*hit rate ([\d.]+)%/g)].pop(); if (tl) row.tierHit = Number(tl[1]);
  } catch (e) { row.error = e.message.slice(0, 300); }
  finally { clearInterval(poll); clearInterval(pollPriv); if (p.exitCode == null) p.kill(); await sleep(2500); }
  return row;
}

const out = path.join(ROOT, 'reports', 'boost'); fs.mkdirSync(out, { recursive: true });
const plan = [];
const RAMS = opt('rams', null); const PLAN = opt('plan', null);
if (PLAN) { // liste explicite : [[cache, part CPU, étage RAM, exclusif, budget CPU], ...]
  for (const [c, s, r, x, cr, rs] of JSON.parse(PLAN)) plan.push(['direct', c, s, r || 0, x || 0, cr || 0, rs ?? 1]);
} else if (RAMS) { // étage RAM (notre ajout à llama.cpp) : lecture directe, tailles de RAM x inclusif/exclusif
  for (const c of CACHES) for (const r of RAMS.split(',').map(Number)) for (const x of (r > 0 ? opt('excl', '0,1').split(',').map(Number) : [0])) plan.push(['direct', c, 0, r, x]);
} else {
  for (const io of ['direct', 'wincache']) for (const c of CACHES) plan.push([io, c, 0]);
  for (const io of ['direct', 'wincache']) for (const s of SHARES) plan.push([io, SHARE_AT, s]);
}
for (const [io, c, s, r, x, cr, rs] of plan) {
  const row = await one(io, c, s, r, x, cr, rs);
  fs.appendFileSync(path.join(out, 'sweep.jsonl'), JSON.stringify(row) + '\n');
  console.log(JSON.stringify(row));
}
