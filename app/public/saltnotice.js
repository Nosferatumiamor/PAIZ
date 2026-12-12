// Rappel en surimpression quand un SALT se réveille et branche quelque chose hors de PAIZ :
// le démon clavier (il tourne tant qu'un SALT éveillé s'en sert) ou Internet (recherche en ligne).
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function wakeNotice(bot, dm, face) {
  if (!bot?.uses || (!bot.uses.daemon && !bot.uses.online)) return;
  document.querySelector('.sn-ov')?.remove();
  const how = [bot.slot ? `<b>${esc(dm?.leader || 'Ctrl+Maj+Espace')}</b> puis <b>${esc(bot.slot)}</b>` : '', bot.hotkey ? `<b>${esc(bot.hotkey)}</b>` : ''].filter(Boolean).join(' ou ');
  const lines = [];
  if (bot.uses.daemon) lines.push(`<li><span class="sn-ic">⌨</span><span><b>Démon clavier allumé.</b> ${esc(bot.name)} répond dans toutes tes applis Windows${how ? ` : sélectionne un texte, puis ${how}` : ''}. Il s’éteint tout seul quand plus aucun SALT ne s’en sert.</span></li>`);
  if (bot.uses.online) lines.push(`<li><span class="sn-ic">🌐</span><span><b>En ligne.</b> ${esc(bot.name)} peut chercher sur Internet : ce qu’il cherche part sur le réseau.</span></li>`);
  const ov = document.createElement('div'); ov.className = 'sn-ov';
  ov.innerHTML = `<div class="sn-card" role="dialog"><img src="/v2/faces/${esc(face || 'assistant')}-souriant.webp" alt=""><div><h3>${esc(bot.name)} est réveillé</h3><ul>${lines.join('')}</ul>
    <p class="muted small">Tu peux le débrancher à la carte sur sa fiche, ou en bas à droite de l’accueil.</p><button class="btn primary small" id="sn-ok">Compris</button></div></div>`;
  document.body.appendChild(ov);
  const close = () => { ov.classList.add('out'); setTimeout(() => ov.remove(), 220); };
  ov.querySelector('#sn-ok').onclick = close; ov.onclick = (e) => { if (e.target === ov) close(); };
  ov.querySelector('#sn-ok').focus();
}
