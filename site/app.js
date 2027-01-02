import { iniciarPasta } from './pasta.js';
import { acordar, salvarNaPasta, fonte } from './guarda.js';
const $ = (s, p = document) => p.querySelector(s);
const $$ = (s, p = document) => [...p.querySelectorAll(s)];
const guarda = {
  ler(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  por(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* navegador sem espaço ou bloqueado */ } },
};
function el(tag, props = {}, ...filhos) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k in e && k !== 'list' && k !== 'form') e[k] = v;
    else e.setAttribute(k, v);
  }
  e.append(...filhos.filter(f => f != null && f !== false));
  return e;
}
const tempo = s => { s = Math.round(s); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const peso = b => !b ? '' : b < 1e6 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1048576).toFixed(b < 1e7 ? 1 : 0).replace('.', ',')} MB`;
const numero = n => new Intl.NumberFormat('pt-BR', { notation: 'compact' }).format(n);

let apaga;
function recado(t) { const r = $('#recado'); r.textContent = t; r.hidden = false; clearTimeout(apaga); apaga = setTimeout(() => r.hidden = true, 3500); }
async function copiar(t, ok) {
  try { await navigator.clipboard.writeText(t); }
  catch {
    const a = el('textarea', { value: t }); a.style.position = 'fixed'; document.body.append(a); a.select(); document.execCommand('copy'); a.remove();
  }
  recado(ok);
}

const SEM_REDE = 'Não consegui falar com o RPR. Se ele está no seu PC, abra de novo pelo atalho; se está na internet, confira sua conexão.';
async function api(caminho, dados) {
  let r;
  try {
    r = await fetch(caminho, dados === undefined ? {} : dados instanceof FormData ? { method: 'POST', body: dados }
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(dados) });
  } catch { throw new Error(SEM_REDE); }
  let j;
  try { j = await r.json(); } catch { throw new Error('O servidor está acordando ou ocupado. Espere um minuto e tente de novo.'); }
  if (!r.ok) throw new Error(j.erro || 'Algo deu errado. Tente de novo.');
  return j;
}
const dorme = ms => new Promise(r => setTimeout(r, ms));

// ------------------------------------------------------------ cena 3D
let cena = null;
import('./cena.js').then(m => { cena = m.iniciarCena($('#cena')); })
  .catch(e => { console.warn('Sem 3D neste aparelho:', e); $('#cena').remove(); });

$('#tema').onclick = () => {
  const novo = document.documentElement.dataset.tema === 'noite' ? 'dia' : 'noite';
  document.documentElement.dataset.tema = novo;
  try { localStorage.setItem('rpr-tema', novo); } catch { /* sem memória */ }
  corDaBarra(); cena?.pintar();
};
const corDaBarra = () => { $('meta[name=theme-color]').content = getComputedStyle(document.documentElement).getPropertyValue('--campo').trim(); };
corDaBarra();

// ------------------------------------------------------------ páginas
const PAGINAS = ['baixar', 'varios', 'arquivo', 'pasta', 'historico', 'ajuda'];
function navegar() {
  const p = PAGINAS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'baixar';
  PAGINAS.forEach(x => { $('#p-' + x).hidden = x !== p; });
  $$('.topo a:not(.marca)').forEach(a => a.getAttribute('href') === '#' + p ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'));
  if (p === 'historico') listarHistorico();
  if (p === 'pasta') pasta.atualizar();
  scrollTo(0, 0);
  cena?.medir();
}

// ------------------------------------------------------------ tarefa: progresso, salvar, assistir
const aberto = new Set();      // tarefas em andamento, para avisar antes de fechar a página
addEventListener('beforeunload', e => { if (aberto.size) e.preventDefault(); });

async function salvar(id, nome, calado) {
  const onde = await salvarNaPasta('/api/arquivo/' + id, nome);
  if (!onde) { const a = el('a', { href: '/api/arquivo/' + id, download: nome }); document.body.append(a); a.click(); a.remove(); }
  if (!calado) recado(onde || 'Arquivo salvo em Downloads');
}

async function acompanhar(alvo, pedir, { aoAndar, salvarSozinho = true, compacto = false } = {}) {
  const marca = {}; aberto.add(marca);
  const etapa = el('span', {}, 'Começando'), pct = el('span'), barra = el('i');
  let id = null, parou = false;
  const cancela = el('button', { type: 'button', className: 'linkinho', onclick: () => { parou = true; if (id) api('/api/cancelar/' + id, {}).catch(() => {}); } }, 'Cancelar');
  const trilho = el('div', { className: 'barra', role: 'progressbar', 'aria-label': 'Progresso', 'aria-valuemin': 0, 'aria-valuemax': 100 }, barra);
  alvo.replaceChildren(el('div', { className: 'entre' }, etapa, pct), trilho, cancela);
  const mostra = (p, texto) => {
    const n = Math.round(p * 100);
    etapa.textContent = texto; pct.textContent = n ? n + '%' : ''; barra.style.transform = `scaleX(${p})`; trilho.setAttribute('aria-valuenow', n);
    aoAndar?.(p);
  };
  try {
    ({ id } = await pedir(mostra));
    let falhas = 0;
    for (;;) {
      if (parou) await api('/api/cancelar/' + id, {}).catch(() => {});
      let t;
      try { t = await api('/api/tarefa/' + id); falhas = 0; } catch (e) { if (++falhas > 4) throw e; await dorme(1200); continue; }
      if (t.estado === 'erro') throw new Error(t.erro);
      if (t.estado === 'cancelado') { alvo.replaceChildren(el('p', { className: 'miudo' }, 'Download cancelado.')); aoAndar?.(null); return null; }
      if (t.estado === 'pronto') {
        mostra(1, 'Pronto');
        const video = /\.(mp4|webm|mov|mp3)$/i.test(t.nome);
        const podeEnviar = navigator.canShare && matchMedia('(pointer:coarse)').matches && t.bytes < 100e6;
        alvo.replaceChildren(
          el('p', { className: 'nome-arq' }, `${t.nome} (${peso(t.bytes)})`),
          el('div', { className: 'linha' },
            el('button', { type: 'button', className: 'tecla mini', onclick: () => salvar(t.id, t.nome) }, salvarSozinho ? 'Salvar de novo' : 'Salvar'),
            video && el('button', { type: 'button', className: 'tecla clara mini', onclick: () => assistir(t.id) }, t.nome.endsWith('.mp3') ? 'Ouvir' : 'Assistir'),
            el('a', { className: 'tecla clara mini', href: '#pasta' }, 'Abrir pasta'),
            podeEnviar && el('button', { type: 'button', className: 'tecla clara mini', onclick: e => enviar(t, e.currentTarget) }, 'Compartilhar')));
        if (salvarSozinho) await salvar(t.id, t.nome, compacto);
        return t;
      }
      mostra(t.progresso, t.etapa + (t.etapa === 'Baixando' && t.velocidade ? `, ${peso(t.velocidade)} por segundo` : ''));
      await dorme(350);
    }
  } catch (e) {
    alvo.replaceChildren(el('p', { className: 'erro', role: 'alert' }, e.message)); aoAndar?.(null); return null;
  } finally { aberto.delete(marca); }
}
async function enviar(t, botao) {
  botao.disabled = true;
  try {
    const b = await (await fetch('/api/arquivo/' + t.id)).blob(), f = new File([b], t.nome, { type: b.type });
    if (!navigator.canShare({ files: [f] })) throw 0;
    await navigator.share({ files: [f] });
  } catch (e) { if (e?.name !== 'AbortError') recado('Este navegador não deixou compartilhar. Use Salvar e envie pelo aplicativo.'); }
  botao.disabled = false;
}
const tocador = $('#tocador');
function tocar(url, tipo = '') {
  const v = $('video', tocador), i = $('img', tocador), foto = tipo.startsWith('image');
  v.hidden = foto; i.hidden = !foto;
  if (foto) i.src = url; else v.src = url;
  tocador.showModal(); if (!foto) v.play().catch(() => {});
}
const assistir = id => tocar(`/api/arquivo/${id}?ver=1`);
const pasta = iniciarPasta($('#pasta'), fonte(el, tocar), { el, peso, recado });
$('button', tocador).onclick = () => tocador.close();
tocador.addEventListener('click', e => { if (e.target === tocador) tocador.close(); });
tocador.addEventListener('close', () => { const v = $('video', tocador); v.pause(); for (const x of [v, $('img', tocador)]) { if (x.src.startsWith('blob:')) URL.revokeObjectURL(x.src); x.removeAttribute('src'); } v.load(); });

// ------------------------------------------------------------ painel "o que salvar" (Baixar e Editar usam o mesmo)
let sorteio = 0;
function radios(titulo, itens, marcado, aoMudar) {
  const nome = 'r' + ++sorteio;
  return el('fieldset', {}, el('legend', {}, titulo), el('div', { className: 'escolhas' }, ...itens.map(([v, t, s]) =>
    el('label', {}, el('input', { type: 'radio', name: nome, value: v, checked: v === marcado, onchange: () => aoMudar(v) }), t, s && el('small', {}, s)))));
}

function painel(alvo, { opcoes = [], padrao = 0, duracao = 0, som = true, instagram, foto, soSom, site, apple }, aoBaixar) {
  const est = { acao: soSom ? 'mp3' : 'original', opcao: opcoes.some(o => o.id === padrao) ? padrao : opcoes[0]?.id ?? 0, parte: 60, inicio: 0, fim: 0 };
  const tarefa = el('div', { className: 'tarefa' });
  const botao = el('button', { type: 'button', className: 'tecla larga', onclick: async () => {
    botao.disabled = true;
    await acordar();
    await aoBaixar({ ...est, fim: est.fim && est.fim < duracao ? est.fim : 0 }, tarefa);
    botao.disabled = false;
  } }, instagram ? 'Baixar' : 'Editar e salvar');
  if (foto) { botao.textContent = 'Baixar foto'; alvo.replaceChildren(botao, tarefa); return; }

  const mudo = instagram && !som ? el('p', { className: 'dica' }, `${site} entregou este vídeo sem som. Ele pode ter sido publicado assim, ou a música é protegida e não foi liberada para este site.`) : null;
  const partes = radios('Tamanho de cada parte', [['30', '30 segundos'], ['60', '1 minuto'], ['90', '1 minuto e meio']], '60', v => { est.parte = +v; });
  const dica = el('p', { className: 'dica' });
  const qualidade = opcoes.length ? radios('Qualidade', opcoes.map((o, i) => [String(o.id), o.lado ? o.lado + 'p' : 'Única',
    [i === 0 && (apple ? 'abre no iPhone' : 'a maior'), peso(o.bytes)].filter(Boolean).join(', ')]), String(est.opcao), v => { est.opcao = +v; atualiza(); }) : null;
  const corte = duracao > 1 ? montarCorte(duracao, est) : null;

  function atualiza() {
    partes.hidden = est.acao !== 'partes';
    if (qualidade) qualidade.hidden = est.acao === 'mp3' || est.acao === 'foto';
    if (corte) corte.hidden = est.acao === 'foto';
    const o = opcoes.find(x => x.id === est.opcao);
    dica.hidden = !(instagram && !apple && est.acao === 'original' && o && !o.universal);
    dica.textContent = 'Nesta qualidade o vídeo vem num formato que o WhatsApp e alguns aparelhos não abrem. Se for enviar para alguém, escolha “Abre em tudo”.';
  }
  const acoes = soSom ? [['mp3', 'Só o som', 'MP3'], instagram && ['foto', 'Capa', 'a imagem']].filter(Boolean) : [
    ['original', instagram ? 'Vídeo original' : 'Só cortar', instagram ? 'sem perder nada' : 'escolha o trecho abaixo'],
    !apple && ['compativel', 'Abre em tudo', 'MP4 comum'],
    som && ['mp3', 'Só o som', 'MP3'],
    ['leve', 'Para WhatsApp', 'até 16 MB'],
    ['partes', 'Para Status', 'dividido em partes'],
    instagram && ['foto', 'Capa', 'a imagem'],
  ].filter(Boolean);
  alvo.replaceChildren(...[mudo, radios('O que salvar', acoes, est.acao, v => { est.acao = v; atualiza(); }), qualidade, partes, dica, corte, botao, tarefa].filter(Boolean));
  if (corte && !instagram) corte.open = true;
  atualiza();
}

function montarCorte(dur, est) {
  const faz = (rotulo, valor) => {
    const i = el('input', { type: 'range', min: 0, max: dur, step: .1, value: valor }), o = el('output', {}, tempo(valor));
    return { i, o, l: el('label', {}, rotulo, i, o) };
  };
  const a = faz('Começa em', 0), b = faz('Termina em', dur);
  // o passo de 0,1 pode parar antes do fim real: encostado na ponta conta como "até o fim"
  const muda = quem => {
    let i = +a.i.value, f = +b.i.value;
    if (f - i < 1) { if (quem === a) i = Math.max(0, f - 1); else f = Math.min(dur, i + 1); a.i.value = i; b.i.value = f; }
    est.inicio = i; est.fim = f > dur - .15 ? 0 : f;
    a.o.textContent = tempo(i); b.o.textContent = tempo(f);
    resumo.textContent = i > 0 || est.fim ? `Cortar um trecho (${tempo(f - i)} de ${tempo(dur)})` : 'Cortar um trecho';
  };
  a.i.oninput = () => muda(a); b.i.oninput = () => muda(b);
  const resumo = el('summary', {}, 'Cortar um trecho');
  return el('details', { className: 'corte' }, resumo, a.l, b.l);
}

// ------------------------------------------------------------ Baixar
let buscaAtual = 0;
$('#busca').onsubmit = e => { e.preventDefault(); buscar($('#link').value); };
$('#colar').onclick = async () => {
  try {
    const t = (await navigator.clipboard.readText()).trim();
    if (!t) return recado('Não há nada copiado');
    $('#link').value = t;
    if (/\.[a-z]{2,}\//i.test(t)) buscar(t);
  } catch { $('#link').focus(); recado(matchMedia('(pointer:coarse)').matches ? 'Segure o dedo no campo e escolha Colar' : 'Clique no campo e cole com Ctrl + V'); }
};
$('#link').addEventListener('paste', () => setTimeout(() => { if (/^\s*https?:\/\/[^\s/]+\/\S{3,}/i.test($('#link').value)) buscar($('#link').value); }));

async function buscar(url) {
  const vez = ++buscaAtual, erro = $('#erro-busca'), res = $('#resultado'), b = $('#buscar');
  erro.hidden = true; res.replaceChildren();
  if (!url.trim()) { erro.textContent = 'Cole o link do vídeo primeiro.'; erro.hidden = false; $('#link').focus(); return; }
  b.disabled = true; b.textContent = 'Buscando'; cena?.modo('parado'); cena?.modo('buscando');
  const demora = setTimeout(() => recado('O site está demorando a responder, aguarde'), 12000);
  try {
    const a = await api('/api/analisar', { url });
    if (vez !== buscaAtual) return;
    $('#link').value = a.link;
    mostrarResultado(a);
  } catch (e) {
    if (vez !== buscaAtual) return;
    erro.textContent = e.message; erro.hidden = false; cena?.modo('parado');
  } finally { clearTimeout(demora); if (vez === buscaAtual) { b.disabled = false; b.textContent = 'Buscar'; } }
}

const perfil = a => a.autor ? (a.arroba === false ? '' : '@') + a.autor : '';
function mostrarResultado(a) {
  const corpo = el('div'), foto = el('img', { alt: '' });
  const capa = i => `/api/capa/${a.id}/${i}`;
  const legenda = el('p', { className: 'leg' }, a.legenda || 'Sem legenda');
  const nums = [a.curtidas != null && a.curtidas >= 0 && numero(a.curtidas) + ' curtidas', a.quando && new Date(a.quando * 1000).toLocaleDateString('pt-BR')].filter(Boolean).join(', ');
  function escolher(i) {
    const it = a.itens[i];
    $$('.tira button', caixa).forEach((b, j) => b.setAttribute('aria-pressed', i === j));
    foto.src = capa(i);
    cena?.modo('achou'); cena?.mostrar(capa(i));
    painel(corpo, { opcoes: it.opcoes, padrao: it.padrao, duracao: it.duracao, som: it.som, instagram: true, foto: it.tipo === 'foto', soSom: it.tipo === 'som', site: a.site, apple: a.apple }, async (p, alvo) => {
      const t = await acompanhar(alvo, () => api('/api/baixar', { id: a.id, item: i, ...p }), { aoAndar: v => v === null ? cena?.modo('achou') : cena?.modo(v >= 1 ? 'pronto' : 'baixando', v) });
      if (t) anotar(a, foto);
    });
  }
  const tira = a.itens.length > 1 && el('div', { className: 'tira', role: 'group', 'aria-label': 'Itens da publicação' }, ...a.itens.map((it, i) =>
    el('button', { type: 'button', 'aria-label': `${it.tipo === 'foto' ? 'Foto' : it.tipo === 'som' ? 'Som' : 'Vídeo'} ${i + 1}`, onclick: () => escolher(i) },
      el('img', { src: capa(i), alt: '', loading: 'lazy' }), el('span', {}, it.tipo === 'foto' ? 'Foto' : tempo(it.duracao)))));
  const caixa = el('div', { className: 'placa' },
    el('div', { className: 'quem' }, foto, el('div', { className: 'corpo' },
      el('b', {}, perfil(a) || 'Publicação do ' + a.site), nums && el('div', { className: 'miudo' }, nums), legenda,
      a.legenda && el('button', { type: 'button', className: 'linkinho', onclick: e => { const ab = legenda.classList.toggle('aberta'); e.target.textContent = ab ? 'Ver menos' : 'Ver tudo'; } }, 'Ver tudo'),
      a.legenda && el('button', { type: 'button', className: 'linkinho', onclick: () => copiar(a.legenda, 'Legenda copiada') }, 'Copiar legenda'))),
    tira, corpo);
  $('#resultado').replaceChildren(caixa);
  escolher(0);
  if (caixa.getBoundingClientRect().top > innerHeight * .6) caixa.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
}

// ------------------------------------------------------------ Vários links
let config = { max_links: 20, max_envio: 1500, online: false, guarda: 60 };
$('#f-varios').onsubmit = async e => {
  e.preventDefault();
  const erro = $('#erro-varios'), lista = $('#lista-varios'), botao = $('#f-varios button');
  const links = [...new Set($('#links').value.split(/\s+/).filter(x => /\.[a-z]{2,}\//i.test(x)))];
  erro.hidden = true;
  const falha = !links.length ? 'Cole pelo menos um link.' : links.length > config.max_links ? `São ${links.length} links. O limite é ${config.max_links} por vez.` : '';
  if (falha) { erro.textContent = falha; erro.hidden = false; return; }
  botao.disabled = true; lista.replaceChildren(); await acordar();
  const acao = $('#v-acao').value, feitos = [];
  const linhas = links.map(l => { const alvo = el('div', { className: 'tarefa' }, el('p', { className: 'miudo' }, 'Na fila')); const nome = el('p', { className: 'nome-arq' }, l.replace(/^https?:\/\/(www\.)?/, '').split('?')[0]); lista.append(el('div', { className: 'placa item-lista' }, nome, alvo)); return { l, alvo, nome }; });
  for (const [n, x] of linhas.entries()) {
    try {
      x.alvo.replaceChildren(el('p', { className: 'miudo' }, 'Buscando'));
      const a = await api('/api/analisar', { url: x.l });
      if (a.autor) x.nome.textContent = perfil(a) + (a.itens.length > 1 ? `, ${a.itens.length} itens` : '');
      x.alvo.replaceChildren();
      for (const [i, it] of a.itens.entries()) {
        const alvo = el('div'); x.alvo.append(alvo); cena?.mostrar(`/api/capa/${a.id}/${i}`);
        const t = await acompanhar(alvo, () => api('/api/baixar', { id: a.id, item: i, acao: it.tipo === 'foto' ? 'foto' : acao }),
          { salvarSozinho: false, compacto: true, aoAndar: p => cena?.modo('baixando', (n + (p ?? 0)) / linhas.length) });
        if (t) feitos.push(t);
      }
      const mini = el('img', { src: `/api/capa/${a.id}/0` });
      await mini.decode().catch(() => {}); anotar(a, mini);
    } catch (err) { x.alvo.replaceChildren(el('p', { className: 'erro', role: 'alert' }, err.message)); }
  }
  cena?.modo(feitos.length ? 'pronto' : 'parado', 1);
  botao.disabled = false;
  if (feitos.length > 1) {
    const alvo = el('div', { className: 'tarefa' });
    lista.append(el('button', { type: 'button', className: 'tecla larga', onclick: async ev => { ev.target.disabled = true; await acompanhar(alvo, () => api('/api/zip', { ids: feitos.map(t => t.id) })); ev.target.disabled = false; } }, `Salvar os ${feitos.length} num ZIP`), alvo);
  } else if (feitos.length) salvar(feitos[0].id, feitos[0].nome);
};

// ------------------------------------------------------------ Editar um vídeo do aparelho
const solta = $('#solta');
['dragover', 'dragenter'].forEach(n => addEventListener(n, e => { e.preventDefault(); solta.classList.add('em'); }));
['dragleave', 'drop'].forEach(n => addEventListener(n, e => { e.preventDefault(); solta.classList.remove('em'); }));
addEventListener('drop', e => { const f = e.dataTransfer?.files[0]; if (f) { location.hash = 'arquivo'; abrirArquivo(f); } });
$('#arq').onchange = e => { if (e.target.files[0]) abrirArquivo(e.target.files[0]); };

function medirVideo(f) {
  return new Promise(ok => {
    const v = el('video', { muted: true, preload: 'metadata' }), u = URL.createObjectURL(f);
    const fim = r => { clearTimeout(t); ok(r); };
    const t = setTimeout(() => fim({ duracao: 0 }), 5000);
    v.onerror = () => fim({ duracao: 0 });
    v.onloadedmetadata = () => { if (!v.videoWidth) return fim({ duracao: isFinite(v.duration) ? v.duration : 0 }); v.currentTime = Math.min(1, v.duration / 3); };
    v.onseeked = () => {
      const e = Math.min(1, 900 / Math.max(v.videoWidth, v.videoHeight)), c = el('canvas', { width: v.videoWidth * e, height: v.videoHeight * e });
      c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
      fim({ duracao: isFinite(v.duration) ? v.duration : 0, l: v.videoWidth, a: v.videoHeight, capa: c.toDataURL('image/jpeg', .85) });
      v.onseeked = v.onerror = null; v.removeAttribute('src'); v.load(); URL.revokeObjectURL(u);
    };
    v.src = u;
  });
}
async function abrirArquivo(f) {
  const alvo = $('#opcoes-arquivo');
  $('#arq-nome').textContent = f.name; $('#arq-info').textContent = peso(f.size);
  if (f.size > config.max_envio * 1048576) { alvo.replaceChildren(el('p', { className: 'erro', role: 'alert' }, `O arquivo passa do limite de ${config.max_envio} MB.`)); return; }
  const m = await medirVideo(f);
  $('#arq-info').textContent = [peso(f.size), m.duracao && tempo(m.duracao), m.l && `${m.l} x ${m.a}`].filter(Boolean).join(', ');
  cena?.modo('achou'); if (m.capa) cena?.mostrar(m.capa);
  painel(alvo, { duracao: m.duracao }, (p, t) => {
    const d = new FormData(); d.append('arquivo', f); for (const [k, v] of Object.entries(p)) d.append(k, v);
    return acompanhar(t, mostra => mandar(d, mostra), { aoAndar: v => v === null ? cena?.modo('achou') : cena?.modo(v >= 1 ? 'pronto' : 'baixando', v) });
  });
}
// XHR porque o fetch não informa o progresso do envio
const mandar = (d, mostra) => new Promise((ok, ruim) => {
  const x = new XMLHttpRequest(); x.open('POST', '/api/ferramenta');
  x.upload.onprogress = e => mostra(e.loaded / e.total * .99, 'Enviando o vídeo');
  x.onload = () => { try { const j = JSON.parse(x.responseText); x.status < 400 ? ok(j) : ruim(new Error(j.erro)); } catch { ruim(new Error('O servidor não aceitou o arquivo. Tente um vídeo menor.')); } };
  x.onerror = () => ruim(new Error(SEM_REDE)); x.send(d);
});

// ------------------------------------------------------------ Histórico
function anotar(a, img) {
  let mini = '';
  try { if (img?.naturalWidth) { const c = el('canvas', { width: 92, height: 120 }), e = Math.max(92 / img.naturalWidth, 120 / img.naturalHeight); c.getContext('2d').drawImage(img, (92 - img.naturalWidth * e) / 2, (120 - img.naturalHeight * e) / 2, img.naturalWidth * e, img.naturalHeight * e); mini = c.toDataURL('image/jpeg', .7); } } catch { /* sem miniatura */ }
  const h = guarda.ler('rpr-historico', []).filter(x => x.link !== a.link);
  h.unshift({ link: a.link, autor: a.autor, arroba: a.arroba, legenda: (a.legenda || '').slice(0, 140), em: Date.now(), mini });
  guarda.por('rpr-historico', h.slice(0, 80));
}
function listarHistorico() {
  const tudo = guarda.ler('rpr-historico', []), f = $('#h-filtro').value.toLowerCase();
  const h = tudo.filter(x => (x.autor + ' ' + x.legenda).toLowerCase().includes(f));
  $('#h-limpar').disabled = !tudo.length;
  $('#h-lista').replaceChildren(...(h.length ? h.map(x => el('li', {}, el('img', { src: x.mini || 'icones/rpr-64.png', alt: '' }),
    el('div', {}, el('b', {}, perfil(x) || 'Publicação'), el('p', {}, x.legenda || x.link), el('p', {}, new Date(x.em).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }))),
    el('button', { type: 'button', className: 'tecla clara mini', onclick: () => { location.hash = 'baixar'; $('#link').value = x.link; buscar(x.link); } }, 'Abrir')))
    : [el('li', {}, tudo.length ? 'Nada encontrado com esse texto.' : 'Os vídeos que você baixar aparecem aqui, para baixar de novo com um clique.')]));
}
$('#h-filtro').oninput = listarHistorico;
$('#h-limpar').onclick = e => {
  const b = e.currentTarget;
  if (b.dataset.certeza) { guarda.por('rpr-historico', []); delete b.dataset.certeza; b.textContent = 'Apagar tudo'; listarHistorico(); return; }
  b.dataset.certeza = 1; b.textContent = 'Clique de novo para apagar'; setTimeout(() => { delete b.dataset.certeza; b.textContent = 'Apagar tudo'; }, 4000);
};

// ------------------------------------------------------------ começo
async function conferir() {
  try {
    config = await api('/api/saude');
    $('#max-links').textContent = `(até ${config.max_links})`;
    if (config.rede) { $('#celular').hidden = false; $('#rede').textContent = config.rede; $('#celular img').src = '/api/qr'; }
  } catch (e) { const x = $('#erro-busca'); x.textContent = e.message; x.hidden = false; }
}
setInterval(() => { if (!config.online) fetch('/api/saude').catch(() => {}); }, 60000);   // diz ao programa do PC que ainda há uma aba aberta

let convite = null;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); convite = e; $('#instalar').hidden = false; });
$('#instalar').onclick = async () => { convite?.prompt(); await convite?.userChoice; $('#instalar').hidden = true; };
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

addEventListener('hashchange', navegar);
navegar();
conferir();
if (location.pathname === '/receber') {          // chegou pelo Compartilhar do celular
  const q = new URLSearchParams(location.search), link = [q.get('url'), q.get('texto'), q.get('titulo')].filter(Boolean).join(' ');
  history.replaceState(null, '', '/#baixar');
  if (link) { $('#link').value = link; buscar(link); }
}
