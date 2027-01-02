// Onde o site guarda o que foi baixado.
// No computador com Chrome ou Edge: numa pasta de verdade, que a pessoa escolhe uma vez.
// Nos outros navegadores: uma cópia dentro do próprio site, porque eles não deixam uma página ver a pasta Downloads.
const DE_VERDADE = 'showDirectoryPicker' in window && matchMedia('(pointer:fine)').matches;
const TETO = 700 * 1048576;
const banco = new Promise((ok, ruim) => {
  const r = indexedDB.open('rpr-pasta', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('fichas', { keyPath: 'id' }); r.result.createObjectStore('dados'); r.result.createObjectStore('ajustes'); };
  r.onsuccess = () => ok(r.result); r.onerror = () => ruim(r.error);
});
banco.catch(() => {});
async function bd(loja, modo, fn) {
  const t = (await banco).transaction(loja, modo), q = fn(t.objectStore(loja));
  return new Promise((ok, ruim) => { t.oncomplete = () => ok(q?.result); t.onerror = t.onabort = () => ruim(t.error || q?.error); });
}
const TIPOS = { mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska', avi: 'video/x-msvideo', mp3: 'audio/mpeg', m4a: 'audio/mp4', jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', zip: 'application/zip' };
const tipoDe = n => TIPOS[n.split('.').pop().toLowerCase()] || '';
const plural = (n, um, varios) => n > 1 ? `${n} ${varios}` : um;

// ---------------------------------------------------------------- pasta de verdade
let pasta = null, lida = false;
async function lembrada() { if (!lida) { lida = true; pasta = await bd('ajustes', 'readonly', s => s.get('pasta')).catch(() => null) || null; } return pasta; }
const liberada = async () => !!(await lembrada()) && (await pasta.queryPermission({ mode: 'readwrite' })) === 'granted';
async function escolherPasta() {
  const d = await window.showDirectoryPicker({ id: 'rpr', mode: 'readwrite', startIn: 'videos' });
  pasta = d.name.toLowerCase() === 'rpr' ? d : await d.getDirectoryHandle('RPR', { create: true });
  await bd('ajustes', 'readwrite', s => s.put(pasta, 'pasta'));
}
async function nomeLivre(dir, nome) {
  const p = nome.lastIndexOf('.'), a = p < 0 ? nome : nome.slice(0, p), b = p < 0 ? '' : nome.slice(p);
  for (let n = 1; ; n++) { const t = n > 1 ? `${a} (${n})${b}` : nome; try { await dir.getFileHandle(t); } catch (e) { if (e.name === 'NotFoundError') return t; throw e; } }
}
async function gravarEm(dir, nome, corpo) {
  const livre = await nomeLivre(dir, nome), h = await dir.getFileHandle(livre, { create: true }), w = await h.createWritable();
  try { if (corpo instanceof Blob) { await w.write(corpo); await w.close(); } else await corpo.pipeTo(w); }
  catch (e) { await w.abort?.().catch(() => {}); await dir.removeEntry(livre).catch(() => {}); throw e; }
  return h;
}

// ---------------------------------------------------------------- cópia dentro do site
async function guardarCopia(nome, blob) {
  const f = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7), nome, tipo: tipoDe(nome) || blob.type, bytes: blob.size, quando: Date.now() };
  if (f.bytes > TETO / 2) return;
  const todas = (await bd('fichas', 'readonly', s => s.getAll())).sort((a, b) => a.quando - b.quando);
  let soma = f.bytes + todas.reduce((s, x) => s + x.bytes, 0);
  while (soma > TETO && todas.length) { const v = todas.shift(); soma -= v.bytes; await tirar(v); }   // o original continua em Downloads
  const dados = await blob.arrayBuffer();                               // o Safari perde blobs guardados; bytes puros, não
  await bd('dados', 'readwrite', s => s.put(dados, f.id));
  await bd('fichas', 'readwrite', s => s.put(f));
}
const tirar = async f => { await bd('fichas', 'readwrite', s => s.delete(f.id)); await bd('dados', 'readwrite', s => s.delete(f.id)); };
const lerCopia = async f => new File([await bd('dados', 'readonly', s => s.get(f.id))], f.nome, { type: f.tipo });
const arquivo = x => x.h ? x.h.getFile() : lerCopia(x);
function baixarPeloNavegador(b, nome) {
  const u = URL.createObjectURL(b), a = Object.assign(document.createElement('a'), { href: u, download: nome });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 60000);
}

/** Chamado no toque do botão Baixar: o navegador só renova a permissão da pasta durante um clique. */
export async function acordar() {
  if (!DE_VERDADE || !(await lembrada()) || await liberada()) return;
  await pasta.requestPermission({ mode: 'readwrite' }).catch(() => {});
}
/** Salva na pasta do RPR. Devolve o texto do aviso, ou null quando quem chama deve usar o download comum. */
export async function salvarNaPasta(url, nome) {
  if (DE_VERDADE) {
    if (!(await liberada().catch(() => false))) return null;
    try {
      const r = await fetch(url);
      if (!r.ok) return null;
      await gravarEm(pasta, nome, r.body);
      return `Salvo na pasta ${pasta.name}`;
    } catch (e) { console.warn('pasta:', e); return null; }
  }
  fetch(url).then(r => r.ok ? r.blob() : null).then(b => b && guardarCopia(nome, b)).catch(e => console.warn('cópia:', e));
  return null;
}

export const fonte = (el, abrirTocador) => ({
  async preparo(refazer) {
    if (!DE_VERDADE) {
      const e = await navigator.storage?.estimate?.().catch(() => null);
      return { ok: true, topo: [el('p', { className: 'miudo' }, `Cópias do que você baixou neste navegador, para achar e mandar na hora.${e?.usage > 5e6 ? ` Ocupam ${Math.round(e.usage / 1048576)} MB.` : ''}`)] };
    }
    const tecla = (t, fn) => el('button', { type: 'button', className: 'tecla', onclick: async () => { try { await fn(); } catch (e) { if (e.name !== 'AbortError') console.warn(e); } refazer(); } }, t);
    if (!(await lembrada())) return { ok: false, topo: [el('p', {}, 'Escolha uma vez onde guardar os vídeos, por exemplo a pasta Vídeos. O RPR cria ali uma pasta chamada RPR e passa a salvar tudo nela.'), tecla('Escolher a pasta', escolherPasta)] };
    if (!(await liberada())) return { ok: false, topo: [el('p', {}, `Seus vídeos estão na pasta ${pasta.name}. O navegador pede sua permissão de novo a cada visita.`), tecla('Abrir pasta', () => pasta.requestPermission({ mode: 'readwrite' }))] };
    return { ok: true, topo: [el('p', { className: 'miudo' }, `Pasta ${pasta.name} do seu computador. O que você baixar cai aqui.`), el('button', { type: 'button', className: 'linkinho', onclick: async () => { try { await escolherPasta(); } catch { /* desistiu */ } refazer(); } }, 'Trocar de pasta')] };
  },
  async listar() {
    if (!DE_VERDADE) return (await bd('fichas', 'readonly', s => s.getAll())).sort((a, b) => b.quando - a.quando);
    const l = [];
    for await (const h of pasta.values()) {
      if (h.kind !== 'file' || !tipoDe(h.name)) continue;
      const f = await h.getFile(); l.push({ id: h.name, nome: h.name, tipo: tipoDe(h.name), bytes: f.size, quando: f.lastModified, h });
    }
    return l.sort((a, b) => b.quando - a.quando);
  },
  async mini(x) {
    if (x.tipo.startsWith('image')) return URL.createObjectURL(await arquivo(x));
    if (!x.tipo.startsWith('video') || x.bytes > 200e6) return '';
    const v = Object.assign(document.createElement('video'), { muted: true, preload: 'metadata', playsInline: true }), u = URL.createObjectURL(await arquivo(x));
    return new Promise(ok => {
      const fim = r => { clearTimeout(t); v.removeAttribute('src'); v.load(); URL.revokeObjectURL(u); ok(r); }, t = setTimeout(() => fim(''), 6000);
      v.onerror = () => fim(''); v.onloadeddata = () => { v.currentTime = Math.min(1, v.duration / 3 || 0); };
      v.onseeked = () => { if (!v.videoWidth) return fim(''); const e = 160 / Math.max(v.videoWidth, v.videoHeight), c = Object.assign(document.createElement('canvas'), { width: v.videoWidth * e, height: v.videoHeight * e }); c.getContext('2d').drawImage(v, 0, 0, c.width, c.height); v.onseeked = v.onerror = null; fim(c.toDataURL('image/jpeg', .8)); };
      v.src = u;
    });
  },
  async abrir(x) { abrirTocador(URL.createObjectURL(await arquivo(x)), x.tipo); },
  async enviar(l) {
    const fs = await Promise.all(l.map(arquivo));
    if (!navigator.canShare?.({ files: fs })) throw new Error('Este navegador não envia arquivos. Use Copiar e mande pelo aplicativo que quiser.');
    try { await navigator.share({ files: fs }); } catch (e) { if (e.name === 'AbortError') return false; if (e.name === 'NotAllowedError') throw new Error('Toque em Enviar para de novo.'); throw new Error('Este navegador não conseguiu enviar. Mande um arquivo por vez.'); }
  },
  async copiar(l) {
    if (!DE_VERDADE) { for (const x of l) baixarPeloNavegador(await arquivo(x), x.nome); return plural(l.length, 'Arquivo copiado para Downloads', 'arquivos copiados para Downloads'); }
    const d = await destino(); if (!d) return false;
    for (const x of l) await gravarEm(d, x.nome, await arquivo(x));
    return plural(l.length, `Copiado para ${d.name}`, `arquivos copiados para ${d.name}`);
  },
  async recortar(l) {
    if (!DE_VERDADE) { for (const x of l) { baixarPeloNavegador(await arquivo(x), x.nome); await tirar(x); } return plural(l.length, 'Arquivo movido para Downloads', 'arquivos movidos para Downloads'); }
    const d = await destino(); if (!d) return false;
    for (const x of l) { const h = await gravarEm(d, x.nome, await arquivo(x)); if ((await h.getFile()).size === x.bytes) await pasta.removeEntry(x.nome); }
    return plural(l.length, `Movido para ${d.name}`, `arquivos movidos para ${d.name}`);
  },
  async excluir(l) { for (const x of l) x.h ? await pasta.removeEntry(x.nome) : await tirar(x); },
});
async function destino() {
  let d;
  try { d = await window.showDirectoryPicker({ id: 'rpr-destino', mode: 'readwrite' }); } catch (e) { if (e.name === 'AbortError') return null; throw e; }
  if (await d.isSameEntry(pasta)) throw new Error('Essa já é a pasta do RPR. Escolha outra.');
  return d;
}
