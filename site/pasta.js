// Tela "Pasta": a mesma no site e no aplicativo. Quem entrega os arquivos e faz as ações é a "fonte".
const ICONES = { enviar: 'i-enviar', copiar: 'i-copiar', recortar: 'i-recortar', excluir: 'i-excluir' };
const SVG = 'http://www.w3.org/2000/svg';
export function icone(id) {
  const s = document.createElementNS(SVG, 'svg'), u = document.createElementNS(SVG, 'use');
  u.setAttribute('href', '#' + id); s.append(u); s.setAttribute('aria-hidden', 'true'); return s;
}
export function iniciarPasta(raiz, fonte, { el, peso, recado }) {
  let lista = [], marcados = new Set(), ocupada = false;
  const topo = el('div', { className: 'pasta-topo' }), corpo = el('ul', { className: 'pasta-lista' }), barra = el('div', { className: 'acoes' });
  const conta = el('p', { className: 'acoes-conta', role: 'status' });
  const botoes = {};
  for (const [acao, rotulo] of [['enviar', 'Enviar para'], ['copiar', 'Copiar'], ['recortar', 'Recortar'], ['excluir', 'Excluir']]) {
    botoes[acao] = el('button', { type: 'button', className: 'acao ' + acao, onclick: () => agir(acao) }, icone(ICONES[acao]), rotulo);
  }
  barra.append(conta, el('div', { className: 'acoes-teclas' }, ...Object.values(botoes)));
  raiz.replaceChildren(topo, corpo, barra);

  const certeza = el('dialog', { className: 'certeza' });
  raiz.append(certeza);
  function perguntar(texto, sim) {
    return new Promise(ok => {
      const fim = v => { certeza.onclose = null; certeza.close?.(); ok(v); };
      certeza.replaceChildren(el('p', {}, texto), el('div', { className: 'linha centro' },
        el('button', { type: 'button', className: 'tecla clara', onclick: () => fim(false) }, 'Cancelar'),
        el('button', { type: 'button', className: 'tecla coral', onclick: () => fim(true) }, sim)));
      certeza.onclose = () => ok(false);
      if (certeza.showModal) certeza.showModal(); else ok(window.confirm(texto));
    });
  }

  function pintarBarra() {
    const n = marcados.size;
    barra.hidden = !lista.length;
    conta.textContent = n ? `${n} ${n > 1 ? 'marcados' : 'marcado'}` : 'Toque num arquivo para marcar';
    Object.values(botoes).forEach(b => { b.disabled = !n || ocupada; });
  }
  function linha(x) {
    const mini = el('span', { className: 'mini-foto' }, icone(x.tipo.startsWith('audio') ? 'i-som' : x.tipo.startsWith('image') ? 'i-foto' : 'i-filme'));
    if (!x.tipo.startsWith('audio') && fonte.mini) {
      Promise.resolve(fonte.mini(x)).then(u => { if (u) { const i = el('img', { alt: '' }); i.onload = () => mini.append(i); i.src = u; } }).catch(() => {});
    }
    const caixa = el('input', { type: 'checkbox', checked: marcados.has(x.id), onchange: e => { e.target.checked ? marcados.add(x.id) : marcados.delete(x.id); li.classList.toggle('sim', e.target.checked); pintarBarra(); } });
    const li = el('li', { className: marcados.has(x.id) ? 'sim' : '' },
      el('label', {}, caixa, mini, el('span', { className: 'pasta-nome' }, el('b', {}, x.nome),
        el('small', {}, [peso(x.bytes), x.quando && new Date(x.quando).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })].filter(Boolean).join(', ')))),
      el('button', { type: 'button', className: 'tecla clara mini', onclick: () => fonte.abrir(x) }, x.tipo.startsWith('audio') ? 'Ouvir' : x.tipo.startsWith('image') ? 'Ver' : 'Assistir'));
    return li;
  }
  async function atualizar() {
    const pronta = await fonte.preparo(atualizar);                 // pode pedir que a pessoa escolha a pasta antes
    topo.replaceChildren(...pronta.topo);
    lista = pronta.ok ? await fonte.listar().catch(e => { recado(e.message || 'Não consegui ler a pasta'); return []; }) : [];
    marcados = new Set([...marcados].filter(id => lista.some(x => x.id === id)));
    corpo.replaceChildren(...(lista.length ? lista.map(linha) : pronta.ok ? [el('li', { className: 'vazia' }, 'Ainda não há nada aqui. O que você baixar aparece nesta pasta.')] : []));
    if (lista.length > 1) topo.append(el('button', { type: 'button', className: 'linkinho', onclick: () => { const todos = marcados.size === lista.length; marcados = new Set(todos ? [] : lista.map(x => x.id)); corpo.replaceChildren(...lista.map(linha)); pintarBarra(); } }, 'Marcar ou desmarcar todos'));
    pintarBarra();
  }
  async function agir(acao) {
    const alvo = lista.filter(x => marcados.has(x.id)), n = alvo.length, s = n > 1;
    if (!n || ocupada) return;
    if (acao === 'excluir' && !(await perguntar(s ? `Excluir ${n} arquivos? Não dá para desfazer.` : `Excluir “${alvo[0].nome}”? Não dá para desfazer.`, 'Excluir'))) return;
    ocupada = true; pintarBarra();
    try {
      const r = await fonte[acao](alvo);
      if (r !== false) {                                          // false = a pessoa desistiu na hora de escolher
        if (acao !== 'enviar') marcados.clear();
        if (typeof r === 'string') recado(r);
        else if (acao === 'excluir') recado(s ? `${n} arquivos excluídos` : 'Arquivo excluído');
      }
    } catch (e) { recado(e.message || 'Não deu certo. Tente de novo.'); }
    ocupada = false;
    await atualizar();
  }
  return { atualizar };
}
