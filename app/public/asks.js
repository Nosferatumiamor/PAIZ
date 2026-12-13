// Cartes « le bot veut lancer une commande » : OpenCode met la commande en attente (mode d'autorisation auto / demander),
// PAIZ la montre ici et renvoie ta réponse. Servi à la discussion et à la barre des tâches.
// ask = { sid, id, resources[], save[], dir } ; who = nom du bot
export function askHtml(ask, who, esc) {
  const cmd = (ask.resources || []).join('\n');
  const net = /(^|\n)\s*(git push|gh |npm publish|curl |wget |Invoke-|iwr |irm |scp |ssh |rsync |ftp )/i.test(cmd);
  return `<div class="w-ask" data-asksid="${esc(ask.sid)}" data-askid="${esc(ask.id)}">
    <div class="w-ask-h">🔐 <b>${esc(who || 'Le bot')}</b> veut lancer ${net ? '<span class="w-ask-net">(envoi hors de la machine)</span>' : ''} :</div>
    <pre class="w-ask-cmd">${esc(cmd)}</pre>
    <div class="w-ask-b"><button class="btn small primary" data-askr="once">Autoriser une fois</button><button class="btn small" data-askr="always" title="Ces commandes (même forme) passeront sans demander dans ce salon : ${esc((ask.save || []).join(' · '))}">Toujours dans ce salon</button><button class="btn small danger" data-askr="reject">Refuser</button></div>
  </div>`;
}
// Clic sur un bouton d'une carte : réponse à OpenCode (« toujours » = motif mémorisé pour ce salon, puis accepté)
export async function answerAsk(btn, ask, call) {
  const decision = btn.dataset.askr;
  const card = btn.closest('.w-ask'); card?.querySelectorAll('button').forEach((b) => { b.disabled = true; });
  if (decision === 'always' && ask.dir && ask.save?.length) await call('/api/work/always', 'POST', { dir: ask.dir, patterns: ask.save });
  await call(`/oc/session/${encodeURIComponent(ask.sid)}/permission/${encodeURIComponent(ask.id)}/reply`, 'POST', decision === 'reject' ? { decision: 'reject', message: 'Refusé par l’utilisateur : ne relance pas cette commande, propose autre chose ou demande-lui.' } : { decision });
  card?.remove();
  return decision;
}
