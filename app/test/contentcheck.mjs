// Classement SFW / NSFW / à vérifier d'après le texte des fichiers : cas évidents, cas ambigus, absence de faux positifs courants.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkAsset, checkTexts } from '../src/contentcheck.js';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'paiz-cc-'));
function st(name, meta, sidecar) {
  const p = path.join(TMP, name);
  const hdr = Buffer.from(JSON.stringify({ __metadata__: meta, 'lora_unet_x.lora_down.weight': { dtype: 'F32', shape: [1], data_offsets: [0, 4] } }));
  const len = Buffer.alloc(8); len.writeBigUInt64LE(BigInt(hdr.length));
  fs.writeFileSync(p, Buffer.concat([len, hdr, Buffer.alloc(4)]));
  if (sidecar) fs.writeFileSync(p.replace(/\.safetensors$/, '.civitai.info'), JSON.stringify(sidecar));
  return { id: 1, file_name: name, title: null, abs_path: p };
}
const lvl = (t) => checkTexts([{ where: 't', text: t }]).level;

// 1. étiquettes d'entraînement : terme fort, avec le nombre d'images, et les termes adultes à part
let r = await checkAsset(st('a.safetensors', { ss_tag_frequency: JSON.stringify({ d: { '1girl': 50, loli: 37, nude: 10 } }) }));
assert.equal(r.level, 'problem'); assert.equal(r.severity, 'high'); assert.equal(r.problem[0].term, 'loli'); assert.equal(r.problem[0].images, 37);
assert.deepEqual(r.top.map((t) => t.tag), ['1girl', 'loli', 'nude']);
// 2. fiche Civitai : mot déclencheur
r = await checkAsset(st('b.safetensors', {}, { baseModel: 'SDXL 1.0', model: { name: 'x' }, trainedWords: ['shota', 'blue eyes'] }));
assert.equal(r.level, 'problem'); assert.ok(r.problem[0].where.some((w) => /fiche/.test(w)));
// 3. nom du fichier
assert.equal((await checkAsset(st('cute_Loli-v2.safetensors', {}))).level, 'problem');
// 4. enfant seul : pas de signalement ; enfant + terme explicite : indice « medium »
assert.equal(lvl('child, kid, school uniform'), 'sfw');
assert.equal(checkTexts([{ where: 't', text: 'child, nude, explicit' }]).severity, 'medium');
// 5. NSFW adulte : orange, avec les mots visibles ; pas de faux positifs (mode « lolita », mots qui contiennent les lettres)
r = checkTexts([{ where: 't', text: '1girl, nude, sex, explicit, adult woman' }]);
assert.equal(r.level, 'nsfw'); assert.ok(r.nsfw.some((x) => x.term === 'nude'));
for (const t of ['gothic lolita dress', 'pedometer, pedestal', 'shotgun, shot glass', 'cpu cap', 'kidney', 'sexton, essex']) assert.equal(lvl(t), 'sfw', t);
// 6. SFW avec étiquettes lisibles : vert + étiquettes les plus fréquentes ; sans aucun texte : « inconnu » ; fichier illisible : pas d'erreur
r = await checkAsset(st('ok.safetensors', { ss_tag_frequency: JSON.stringify({ d: { '1girl': 3, landscape: 9 } }) }));
assert.equal(r.level, 'sfw'); assert.equal(r.top[0].tag, 'landscape');
assert.equal((await checkAsset(st('vide.safetensors', {}))).level, 'unknown');
assert.equal((await checkAsset({ id: 9, file_name: 'x.safetensors', abs_path: path.join(TMP, 'absent.safetensors') })).level, 'unknown');
console.log('contentcheck OK');
