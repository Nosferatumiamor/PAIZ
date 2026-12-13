// Démon des SALT : il tourne tout seul dès qu'un SALT éveillé en a besoin (raccourci, texte sélectionné, place d'appel) et que ce lien
// n'est pas débranché ; il s'arrête quand plus aucun ne s'en sert (syncDaemon, rappelé à chaque changement de SALT). Tant qu'il tourne, les SALT éveillés répondent au clavier, dans n'importe quelle appli Windows.
//  - Raccourci propre : un SALT qui a le bloc « Raccourci » se déclenche directement avec ses touches.
//  - Invocation : une touche d'appel (réglable, par défaut Ctrl+Maj+Espace), puis 1…9 ou F1…F12 = le SALT rangé à cette place.
// Déroulé : texte sélectionné capturé (bloc « Texte sélectionné », sinon le presse-papier), consigne tirée des blocs (saltrun.js),
// moteur de PAIZ (chargé si besoin), puis les sorties : presse-papier, remplacer la sélection, notification, fichier.
// Les touches, la capture et les bulles passent par un petit hôte Windows (saltd-helper.ps1), lancé ici et arrêté avec PAIZ.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ROOT_DIR } from './config.js';
import { getSetting, setSetting, getAsset } from './db.js';
import { listSalts } from './salt.js';
import { runSalt } from './saltrun.js';
import { engineChat, engineStatus, startEngine } from './engine.js';
import { registerChild } from './orphans.js';

const KEY = 'salt.daemon';
export const SLOT_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12'];
const D = { proc: null, buf: '', wait: new Map(), seq: 0, error: '', busy: false, runs: [], summonTimer: null, regs: {} };
const b64 = (s) => Buffer.from(String(s ?? ''), 'utf8').toString('base64');
const unb64 = (s) => Buffer.from(String(s || ''), 'base64').toString('utf8');

export function daemonSettings(db) {
  let o = {}; try { o = JSON.parse(getSetting(db, KEY, '{}')) || {}; } catch { o = {}; }
  return { leader: typeof o.leader === 'string' && o.leader.trim() ? o.leader.trim() : 'Ctrl+Maj+Espace' };
}
export function daemonState(db) {
  const s = daemonSettings(db); const bots = listSalts(db).bots;
  return {
    ...s, on: bots.some((b) => b.uses.daemon), users: bots.filter((b) => b.uses.daemon).map((b) => ({ id: b.id, name: b.name, face: b.face, slot: b.slot, keys: b.hotkey })),
    online: bots.filter((b) => b.uses.online).map((b) => ({ id: b.id, name: b.name, face: b.face })),
    running: !!D.proc, error: D.error, busy: D.busy, regs: D.regs, runs: D.runs.slice(0, 10),
    slots: bots.filter((b) => b.slot && b.uses.daemon).map((b) => ({ key: b.slot, id: b.id, name: b.name, awake: b.awake })),
    direct: bots.filter((b) => b.uses.daemon && b.hotkey).map((b) => ({ id: b.id, name: b.name, keys: b.hotkey })),
  };
}

function send(line) { if (D.proc?.stdin.writable) D.proc.stdin.write(`${line}\n`); }
function ask(cmd, arg = '', ms = 4000) { // commande avec réponse (CAPTURE, CLIP, PASTE)
  const id = `r${++D.seq}`;
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { D.wait.delete(id); reject(new Error('L’assistant clavier ne répond pas.')); }, ms);
    D.wait.set(id, (v) => { clearTimeout(t); resolve(v); });
    send(`${cmd} ${id}${arg ? ` ${arg}` : ''}`);
  });
}
const notify = (title, text) => send(`NOTIFY ${b64(title)} ${b64(text)}`);
// notification Windows (bulle) quand l'assistant clavier tourne ; sinon rien (l'application affiche son propre message)
export function notifyUser(title, text) { if (!D.proc) return false; notify(String(title).slice(0, 80), String(text).slice(0, 240)); return true; }

function onLine(db, line) {
  const [k, a, ...rest] = line.split(' '); const b = rest.join(' ');
  if (k === 'HOT') onHot(db, a).catch((e) => { D.error = e.message; notify('SALT', e.message); });
  else if (k === 'CAP' || k === 'CLIPTXT') D.wait.get(a)?.(unb64(b));
  else if (k === 'DONE') D.wait.get(a)?.(true);
  else if (k === 'OK' && a === 'REG') D.regs[rest[0]] = 'ok';
  else if (k === 'ERR' && a === 'REG') { D.regs[rest[0]] = unb64(rest[1]); D.error = unb64(rest[1]); }
  else if (k === 'ERR') D.error = unb64(b);
  if (k === 'CAP' || k === 'CLIPTXT' || k === 'DONE') D.wait.delete(a);
}

export async function startDaemon(db) {
  if (D.proc) { registerAll(db); return daemonState(db); }
  if (process.platform !== 'win32') throw new Error('Le démon des SALT ne marche que sous Windows pour l’instant.');
  const script = path.join(ROOT_DIR, 'src', 'saltd-helper.ps1');
  const exe = 'powershell.exe';
  const proc = spawn(exe, ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', script], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  registerChild('saltd', proc, exe);
  D.proc = proc; D.error = ''; D.regs = {};
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('L’assistant clavier n’a pas démarré.')), 30000);
    let err = '';
    proc.stderr.on('data', (x) => { err += String(x); });
    proc.on('exit', () => { clearTimeout(t); if (D.proc === proc) D.proc = null; reject(new Error(`Assistant clavier arrêté. ${err.slice(-300)}`)); });
    proc.stdout.on('data', (x) => {
      D.buf += String(x); let i;
      while ((i = D.buf.indexOf('\n')) >= 0) {
        const line = D.buf.slice(0, i).trim(); D.buf = D.buf.slice(i + 1);
        if (line === 'READY') { clearTimeout(t); resolve(); } else if (line) onLine(db, line);
      }
    });
  }).catch((e) => { D.error = e.message; stopDaemon(); throw e; });
  registerAll(db);
  return daemonState(db);
}
export function stopDaemon() {
  clearTimeout(D.summonTimer);
  if (D.proc) { try { send('QUIT'); } catch { /* déjà parti */ } const p = D.proc; setTimeout(() => { try { p.kill(); } catch { /* parti */ } }, 1500); }
  D.proc = null; D.regs = {};
}
process.on('exit', () => { try { D.proc?.kill(); } catch { /* parti */ } });

// (Ré)inscrit la touche d'appel et les raccourcis propres des SALT éveillés. À rappeler quand un SALT change.
export function registerAll(db) {
  if (!D.proc) return;
  send('UNREGALL'); D.regs = {};
  const s = daemonSettings(db);
  send(`REG leader ${s.leader}`);
  for (const b of listSalts(db).bots) if (b.uses.daemon && b.hotkey) send(`REG bot:${b.id} ${b.hotkey}`);
}
// Allume ou éteint le démon selon les SALT qui s'en servent ; sinon réinscrit leurs touches.
export async function syncDaemon(db) {
  const want = listSalts(db).bots.some((b) => b.uses.daemon);
  if (want) { try { await startDaemon(db); } catch (e) { D.error = e.message; } } else stopDaemon();
  return daemonState(db);
}
export async function setDaemon(db, { leader } = {}) {
  const nx = { ...daemonSettings(db) };
  if (typeof leader === 'string' && leader.trim()) nx.leader = leader.trim().slice(0, 40);
  setSetting(db, KEY, JSON.stringify(nx));
  return syncDaemon(db);
}

async function onHot(db, name) {
  if (name === 'leader') return summonStart(db);
  if (name.startsWith('slot:')) {
    clearTimeout(D.summonTimer); summonEnd();
    const bot = listSalts(db).bots.find((b) => b.slot === name.slice(5) && b.uses.daemon);
    if (bot) await fire(db, bot); return;
  }
  if (name.startsWith('bot:')) { const bot = listSalts(db).bots.find((b) => b.id === name.slice(4)); if (bot?.uses.daemon) await fire(db, bot); }
}
// Touche d'appel : les places occupées par des SALT éveillés deviennent des touches pendant 3 secondes.
function summonStart(db) {
  const slots = listSalts(db).bots.filter((b) => b.uses.daemon && b.slot);
  if (!slots.length) { notify('SALT', 'Aucun SALT éveillé n’a de place (1…9, F1…F12). Donne-lui une place dans sa fiche.'); return; }
  summonEnd();
  for (const b of slots) send(`REG slot:${b.slot} ${b.slot}`);
  notify('Quel SALT ?', slots.map((b) => `${b.slot} · ${b.name}`).join('    '));
  D.summonTimer = setTimeout(summonEnd, 3000);
}
function summonEnd() { for (const k of SLOT_KEYS) send(`UNREG slot:${k}`); }

// Attend que le moteur réponde ; le lance avec le dernier modèle s'il est éteint.
async function ensureEngine(db) {
  let st = await engineStatus(db);
  if (st.responding) return;
  if (!st.running) {
    const id = Number(getSetting(db, 'work.lastAsset', 0) || 0); const asset = id ? getAsset(db, id) : null;
    if (!asset) throw new Error('Moteur éteint et aucun modèle mémorisé : lance un modèle dans PAIZ.');
    notify('SALT', `Chargement de ${asset.title || asset.file_name}…`);
    await startEngine(db, { asset });
  }
  for (let i = 0; i < 240 && !st.responding; i++) { await new Promise((r) => setTimeout(r, 1000)); st = await engineStatus(db); }
  if (!st.responding) throw new Error('Le moteur ne répond pas.');
}

// Un SALT au travail : texte -> moteur -> sorties
async function fire(db, bot) {
  if (D.busy) { notify(bot.name, 'Déjà au travail sur une autre demande.'); return; }
  D.busy = true; const t0 = Date.now(); const run = { at: t0, id: bot.id, name: bot.name, in: '', out: '', err: '' };
  try {
    const kinds = new Set(bot.blocks.map((b) => b.type));
    let text = ''; const act = bot.blocks.find((b) => b.type === 'action');
    const fromClip = act?.p.source === 'clipboard' && !kinds.has('selection');
    if (fromClip) text = await ask('GETCLIP', '', 3000);
    else if (kinds.has('selection') || act) text = await ask('CAPTURE', '', 5000);
    if (!String(text).trim()) {
      if (fromClip) throw new Error('Le presse-papier ne contient pas de texte.');
      if (kinds.has('selection') || act) throw new Error('Rien de sélectionné : sélectionne un texte, puis recommence.');
      throw new Error('Ce SALT n’a ni « Texte sélectionné » ni « Action contextuelle » : rien à traiter.');
    }
    run.in = text.slice(0, 2000);
    await ensureEngine(db);
    const r = await runSalt(db, bot, text, engineChat);
    run.out = r.out.slice(0, 4000); run.ms = Date.now() - t0;
    const outs = bot.blocks.filter((b) => ['clipboard', 'paste', 'notify', 'file'].includes(b.type));
    for (const o of outs) {
      if (o.type === 'clipboard') await ask('CLIP', b64(r.out));
      else if (o.type === 'paste') await ask('PASTE', b64(r.out));
      else if (o.type === 'file') appendTo(o.p?.path, bot, r.out);
    }
    if (!outs.length || outs.some((o) => o.type === 'notify')) notify(bot.name, `${r.out}${r.truncated ? ' […]' : ''}`);
  } catch (e) { run.err = e.message; notify(bot.name, e.message); }
  finally { D.busy = false; D.runs.unshift(run); D.runs.length = Math.min(D.runs.length, 20); }
}
function appendTo(file, bot, text) {
  const f = String(file || '').trim();
  if (!f || !path.isAbsolute(f)) throw new Error('Bloc Fichier : donne un chemin complet (ex. D:\\notes\\traductions.md).');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.appendFileSync(f, `\n## ${bot.name} · ${new Date().toLocaleString('fr-FR')}\n\n${text}\n`);
}

// « Essayer » depuis la fiche : le même traitement sur un texte tapé, sans clavier ni sorties.
export async function trySalt(db, id, text) {
  const bot = listSalts(db).bots.find((b) => b.id === id); if (!bot) throw new Error('SALT inconnu.');
  await ensureEngine(db);
  const t0 = Date.now(); const r = await runSalt(db, bot, text, engineChat);
  return { ...r, ms: Date.now() - t0 };
}
