#!/usr/bin/env node
// Banc de référence de la « version boostée » (Docs/BOOST_2026-12.md) : mêmes conditions avant et après chaque chantier.
// Lance ws_npc_server sur un modèle avec un profil, envoie un prompt FROID fixe (~2 500 jetons, réponse gloutonne), et relève :
// vitesse de lecture du prompt, vitesse de génération, pic de VRAM (nvidia-smi, moins le niveau d'avant), pic de mémoire privée
// du moteur, empreinte du texte (doit rester identique d'une version à l'autre : sinon ce n'est plus « sans perte »).
//
//   node engine/scripts/bench-ref.mjs --model C:\...\x.gguf [--profile dialogue] [--gen 256] [--exe ...] [--runs 1] [--tag avant]
//   llama.cpp officiel : --engine up --exe ...\llama-server.exe --extra "-cmoe --moe-cache-mib 4000"
//
// Résultats ajoutés en une ligne JSON dans engine/reports/boost/bench.jsonl. Un dossier de données neuf à chaque essai
// (aucun état de prompt réutilisé) ; le dossier est effacé à la fin.
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const MODEL = opt('model'); if (!MODEL || !fs.existsSync(MODEL)) { console.error('usage : --model <fichier.gguf> [--profile dialogue] [--gen 256]'); process.exit(2); }
const EXE = opt('exe', path.join(ROOT, 'build-llama', 'bin', 'ws_npc_server.exe'));
const GEN = Number(opt('gen', 256)); const RUNS = Number(opt('runs', 1)); const TAG = opt('tag', '');
const PORT = Number(opt('port', 8799)); const CTX = Number(opt('ctx', 8192));
const PROFILES = { // repris de app/src/engine.js (mêmes réglages que PAIZ)
  eco: ['--ws-ram-mib', '700', '--cache-mib', '512'], leger: ['--ws-ram-mib', '700', '--cache-mib', '1500'],
  normal: ['--ws-ram-mib', '3000', '--cache-mib', '1024'], dialogue: ['--ws-ram-mib', '700', '--cache-mib', '4000'],
  vif: ['--ws-ram-mib', '700', '--cache-mib', '5000'], rapide: ['--ws-ram-mib', '700', '--cache-mib', '7000'],
  discret: ['--ws-ram-mib', '4000', '--cache-mib', '700'], confort: ['--ws-ram-mib', '8000', '--cache-mib', '5120'],
};
const ENGINE = opt('engine', 'ws'); const EXTRA = String(opt('extra', '')).split(' ').filter(Boolean);
const PROFILE = ENGINE === 'up' ? `up ${EXTRA.join(' ')}` : opt('profile', 'dialogue'); const profArgs = ENGINE === 'up' ? [] : (PROFILES[PROFILE] || PROFILE.split(' '));

// Prompt fixe : un vrai fichier de code du dépôt (stable, versionné) + une consigne. ~2 500 jetons.
const src = fs.readFileSync(path.join(ROOT, 'src', 'ExpertStore.cpp'), 'utf8').slice(0, 9000);
const PROMPT = `Voici un fichier C++ :\n\n${src}\n\nExplique en français, de façon structurée, ce que fait ce fichier, puis propose trois améliorations concrètes.`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const vramUsed = () => { try { return Number(execFileSync('nvidia-smi', ['--query-gpu=memory.used', '--format=csv,noheader,nounits'], { encoding: 'utf8' }).trim().split('\n')[0]); } catch { return null; } };
const privMib = (pid) => { try { return Math.round(Number(execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).PrivateMemorySize64`], { encoding: 'utf8' }).trim()) / 1048576); } catch { return null; } };

async function once(run) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paiz-bench-'));
  const vram0 = vramUsed();
  const argv = ENGINE === 'up' ? ['-m', MODEL, '--port', String(PORT), '-c', String(CTX), '-ngl', '99', '-np', '1', '--no-webui', ...EXTRA]
    : ['-m', MODEL, '--port', String(PORT), '-c', String(CTX), '--slots', '1', '--data-dir', dataDir, ...profArgs, ...EXTRA];
  const p = spawn(EXE, argv, { cwd: path.dirname(EXE), windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let errTail = ''; p.stderr.on('data', (d) => { errTail = (errTail + d).slice(-4000); });
  let vramPeak = 0; let privPeak = 0; const avail0 = os.freemem(); let availMin = avail0;
  // garde-fou : si la RAM disponible de la machine tombe sous 2 Go, on arrête le moteur (un PC à court de RAM peut se figer)
  let lowMem = false;
  const poll = setInterval(() => { const v = vramUsed(); if (v) vramPeak = Math.max(vramPeak, v); const fm = os.freemem(); availMin = Math.min(availMin, fm);
    if (fm < 2 * 1024 ** 3 && !lowMem) { lowMem = true; console.error(`RAM disponible ${Math.round(fm / 1048576)} Mo : moteur arrêté`); p.kill(); } }, 500);
  const pollPriv = setInterval(() => { const m = privMib(p.pid); if (m) privPeak = Math.max(privPeak, m); }, 2000);
  const t0 = Date.now();
  try {
    for (;;) { // prêt ?
      if (p.exitCode != null) throw new Error(`moteur arrêté (code ${p.exitCode}) : ${errTail.slice(-600)}`);
      try { const r = await fetch(`http://127.0.0.1:${PORT}/health`); if (r.ok) break; } catch { /* pas encore */ }
      if (Date.now() - t0 > 600000) throw new Error('moteur pas prêt après 10 min'); await sleep(1000);
    }
    const loadS = (Date.now() - t0) / 1000;
    const tq = Date.now();
    const r = await fetch(`http://127.0.0.1:${PORT}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: PROMPT }], max_tokens: GEN, temperature: 0, top_k: 1, seed: 1, stream: false, chat_template_kwargs: { enable_thinking: false } }) });
    if (lowMem) throw new Error('arrêté : RAM disponible < 2 Go');
    const j = await r.json(); const wall = (Date.now() - tq) / 1000;
    const msg = j.choices?.[0]?.message || {}; const text = (msg.reasoning_content ? `[réflexion] ${msg.reasoning_content}\n` : '') + (msg.content ?? '');
    const u = j.usage || {}; const tm = j.timings || {};
    const promptTok = u.prompt_tokens ?? tm.prompt_n; const genTok = u.completion_tokens ?? tm.predicted_n;
    return { tag: TAG, run, at: new Date().toISOString(), model: path.basename(MODEL), profile: PROFILE, exe: path.basename(EXE),
      loadS: +loadS.toFixed(1), promptTok, genTok, promptTps: tm.prompt_ms ? +(promptTok / (tm.prompt_ms / 1000)).toFixed(1) : null,
      genTps: tm.predicted_ms ? +(genTok / (tm.predicted_ms / 1000)).toFixed(2) : null, wallS: +wall.toFixed(1),
      vramDeltaMib: vram0 != null ? vramPeak - vram0 : null, privPeakMib: privPeak, ramDropMib: Math.round((avail0 - availMin) / 1048576), textSha: crypto.createHash('sha256').update(text).digest('hex').slice(0, 16),
      draftN: tm.draft_n, draftOk: tm.draft_n_accepted, textHead: text.slice(0, 120) };
  } finally {
    clearInterval(poll); clearInterval(pollPriv);
    if (ENGINE !== 'up') try { await fetch(`http://127.0.0.1:${PORT}/api/stop`, { method: 'POST' }); } catch { /* déjà arrêté */ }
    await sleep(1500); if (p.exitCode == null) p.kill();
    await sleep(1000); fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
}

const outDir = path.join(ROOT, 'reports', 'boost'); fs.mkdirSync(outDir, { recursive: true });
for (let i = 1; i <= RUNS; i++) {
  const res = await once(i);
  fs.appendFileSync(path.join(outDir, 'bench.jsonl'), JSON.stringify(res) + '\n');
  console.log(JSON.stringify(res));
}
