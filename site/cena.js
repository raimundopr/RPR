// O símbolo RPR em 3D: a perna do P é uma seta que baixa o vídeo para dentro da bandeja.
import * as T from './lib/three.module.min.js';
import { RoomEnvironment } from './lib/RoomEnvironment.js';
import { RoundedBoxGeometry } from './lib/RoundedBoxGeometry.js';

const LARG = 7.28;
const EXTRUDA = { depth: .62, bevelEnabled: true, bevelThickness: .1, bevelSize: .07, bevelOffset: -.05, bevelSegments: 4, curveSegments: 20 };

function furo(x) {
  const h = new T.Path();
  h.moveTo(x + .72, 1.68); h.lineTo(x + 1.13, 1.68);
  h.absarc(x + 1.13, 2.025, .345, -Math.PI / 2, Math.PI / 2, false);
  h.lineTo(x + .72, 2.37); h.closePath();
  return h;
}
function formaR() {
  const s = new T.Shape();
  s.moveTo(0, 0); s.lineTo(.72, 0); s.lineTo(.72, 1.02); s.lineTo(.93, 1.02); s.lineTo(1.42, 0); s.lineTo(2.26, 0);
  s.lineTo(1.62, 1.225); s.absarc(1.15, 2.05, .95, -1.053, Math.PI / 2, false);
  s.lineTo(0, 3); s.closePath(); s.holes.push(furo(0));
  return s;
}
function formaP() {
  const s = new T.Shape();
  s.moveTo(0, -.55); s.lineTo(-.64, -.55); s.lineTo(.36, -1.75); s.lineTo(1.36, -.55); s.lineTo(.72, -.55);
  s.lineTo(.72, 1.1); s.lineTo(1.15, 1.1); s.absarc(1.15, 2.05, .95, -Math.PI / 2, Math.PI / 2, false);
  s.lineTo(0, 3); s.closePath(); s.holes.push(furo(0));
  return s;
}

export function criarSimbolo(cores) {
  const plastico = c => new T.MeshPhysicalMaterial({ color: c, roughness: .34, clearcoat: .7, clearcoatRoughness: .22 });
  const mLetra = plastico(cores.letra), mP = plastico(cores.p), mBandeja = plastico(cores.letra);
  const g = new T.Group(), letras = new T.Group(), bandeja = new T.Group();
  const gR = new T.ExtrudeGeometry(formaR(), EXTRUDA), gP = new T.ExtrudeGeometry(formaP(), EXTRUDA);
  const p = new T.Mesh(gP, mP);
  [[new T.Mesh(gR, mLetra), 0], [p, 2.62], [new T.Mesh(gR, mLetra), 5.02]].forEach(([m, x]) => {
    m.position.set(x - LARG / 2, 0, -.31); letras.add(m);
  });
  const peca = (w, h, d, x, y) => { const m = new T.Mesh(new RoundedBoxGeometry(w, h, d, 4, .1), mBandeja); m.position.set(x, y, 0); bandeja.add(m); };
  const fundo = 1.9;
  peca(LARG, .53, fundo, 0, -2.935);
  peca(.53, 1.9, fundo, -LARG / 2 + .265, -2.25); peca(.53, 1.9, fundo, LARG / 2 - .265, -2.25);
  g.add(letras, bandeja);
  g.traverse(o => { if (o.isMesh) { o.castShadow = o.receiveShadow = true; } });
  return { g, letras, bandeja, p, pintar(c) { mLetra.color.set(c.letra); mBandeja.color.set(c.letra); mP.color.set(c.p); } };
}

export function luzes(cena, render) {
  const pm = new T.PMREMGenerator(render);
  cena.environment = pm.fromScene(new RoomEnvironment(), .04).texture;
  cena.environmentIntensity = .5;
  const sol = new T.DirectionalLight(0xfff4dd, 2.3);
  sol.position.set(-5, 9, 11);
  cena.add(sol, new T.HemisphereLight(0xffffff, 0xffb700, .55));
  return sol;
}

const cores = () => {
  const s = getComputedStyle(document.documentElement);
  return { letra: s.getPropertyValue('--letra').trim(), p: s.getPropertyValue('--p').trim(), noite: document.documentElement.dataset.tema === 'noite' };
};

export function iniciarCena(tela) {
  const calmo = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const render = new T.WebGLRenderer({ canvas: tela, alpha: true, antialias: true, powerPreference: 'high-performance' });
  render.shadowMap.enabled = true;
  render.shadowMap.type = T.PCFSoftShadowMap;
  render.toneMapping = T.NoToneMapping;
  const cena = new T.Scene(), cam = new T.PerspectiveCamera(26, 1, .1, 100);
  cam.position.z = 24;
  const sol = luzes(cena, render);
  sol.castShadow = true;
  sol.shadow.mapSize.set(1024, 1024); sol.shadow.radius = 7; sol.shadow.bias = -.0006; sol.shadow.normalBias = .03;
  Object.assign(sol.shadow.camera, { left: -9, right: 9, top: 9, bottom: -9, near: 1, far: 34 });

  const palco = new T.Group(), gira = new T.Group();
  cena.add(palco); palco.add(gira);
  const sim = criarSimbolo(cores());
  gira.add(sim.g);
  const mParede = new T.ShadowMaterial({ color: 0x7a3b00, opacity: .3 });
  const parede = new T.Mesh(new T.PlaneGeometry(60, 40), mParede);
  parede.position.z = -2.7; parede.receiveShadow = true; palco.add(parede);

  // roda de videozinhos em volta do símbolo
  const roda = new T.Group(); gira.add(roda);
  const gMini = new RoundedBoxGeometry(.8, 1.42, .16, 4, .08);
  const tri = new T.Shape(); tri.moveTo(-.13, -.19); tri.lineTo(-.13, .19); tri.lineTo(.2, 0); tri.closePath();
  const gTri = new T.ExtrudeGeometry(tri, { depth: .05, bevelEnabled: true, bevelSize: .03, bevelThickness: .03, bevelSegments: 2 });
  const tons = ['#ffffff', '#F2401F', '#18A05E', '#ffffff', '#2230E0', '#F2401F', '#ffffff', '#18A05E', '#2230E0'];
  const minis = tons.map((c, i) => {
    const m = new T.Mesh(gMini, new T.MeshPhysicalMaterial({ color: c, roughness: .4, clearcoat: .6 }));
    const t = new T.Mesh(gTri, new T.MeshStandardMaterial({ color: c === '#ffffff' ? '#F2401F' : '#ffffff', roughness: .5 }));
    t.position.z = .08; m.add(t); m.castShadow = true;
    m.userData = { a: i / tons.length * Math.PI * 2, h: Math.sin(i * 2.4) * .75 };
    roda.add(m); return m;
  });

  // os 10 blocos que caem na bandeja conforme baixa
  const N = 10, larguraUtil = LARG - 1.06 - .12, passoBloco = larguraUtil / N;
  const gBloco = new RoundedBoxGeometry(passoBloco - .07, .62, .5, 3, .07);
  const blocos = Array.from({ length: N }, (_, i) => {
    const b = new T.Mesh(gBloco, new T.MeshPhysicalMaterial({ color: '#FF7A1A', roughness: .35, clearcoat: .8 }));
    b.position.set(-larguraUtil / 2 + passoBloco * (i + .5), 9, .62);
    b.userData = { v: 0, chao: -2.35, caiu: false }; b.castShadow = b.receiveShadow = true; b.visible = false;
    gira.add(b); return b;
  });

  // o vídeo encontrado, em pé dentro da bandeja
  const quadro = new T.Group(); quadro.visible = false; gira.add(quadro);
  let miolo = null;
  function vestirQuadro(img) {
    const prop = Math.min(1.35, Math.max(.52, img.width / img.height));
    let h = 5.3, w = h * prop; if (w > 5.6) { w = 5.6; h = w / prop; }
    quadro.traverse(o => { o.geometry?.dispose(); o.material?.map?.dispose(); o.material?.dispose(); });
    quadro.clear();
    const corpo = new T.Mesh(new RoundedBoxGeometry(w + .24, h + .24, .32, 5, .15), new T.MeshPhysicalMaterial({ color: '#ffffff', roughness: .3, clearcoat: .8 }));
    corpo.castShadow = true;
    const tex = new T.Texture(img); tex.colorSpace = T.SRGBColorSpace; tex.anisotropy = 4; tex.needsUpdate = true;
    const r = .1, s = new T.Shape();
    s.moveTo(-w / 2 + r, -h / 2); s.lineTo(w / 2 - r, -h / 2); s.quadraticCurveTo(w / 2, -h / 2, w / 2, -h / 2 + r); s.lineTo(w / 2, h / 2 - r);
    s.quadraticCurveTo(w / 2, h / 2, w / 2 - r, h / 2); s.lineTo(-w / 2 + r, h / 2); s.quadraticCurveTo(-w / 2, h / 2, -w / 2, h / 2 - r); s.lineTo(-w / 2, -h / 2 + r); s.quadraticCurveTo(-w / 2, -h / 2, -w / 2 + r, -h / 2);
    const g = new T.ShapeGeometry(s, 6), pos = g.attributes.position, uv = g.attributes.uv;
    for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / w + .5, pos.getY(i) / h + .5);
    miolo = new T.Mesh(g, new T.MeshBasicMaterial({ map: tex, toneMapped: false })); miolo.position.z = .165;
    quadro.add(corpo, miolo);
    quadro.userData.base = -2.67 + h / 2 + .12;
  }

  let modo = 'parado', prog = 0, alvoY = 0, alvoX = 0, girX = 0, girY = 0, puxa = null, sobra = 0, tempo = 0, veloc = .16, pulo = 0;
  const pos = { z: 0, y: 0, e: 1 };
  let w = 0, h = 0, estreita = false;

  function medir() {
    w = tela.clientWidth; h = tela.clientHeight;
    if (!w || !h) return;
    render.setPixelRatio(Math.min(devicePixelRatio, nitidez)); render.setSize(w, h, false);
    estreita = innerWidth <= 1080;
    const main = document.querySelector('main').getBoundingClientRect();
    const de = estreita ? 0 : main.right + 10, livre = w - de;
    const cx = de + livre / 2, cy = h * (estreita ? .52 : .54);
    cam.aspect = w / h;
    cam.setViewOffset(w, h, w / 2 - cx, h / 2 - cy, w, h);
    cam.updateProjectionMatrix();
    const px = h / (2 * Math.tan(cam.fov * Math.PI / 360) * cam.position.z);   // pixels por unidade
    const e = Math.min(livre * .84 / px / 8.6, h * (estreita ? .68 : .7) / px / 6.6);
    palco.scale.setScalar(Math.max(.01, e));
    parede.scale.setScalar(1 / Math.max(.2, e));
    acordar();
  }

  const amolece = (a, b, k, dt) => a + (b - a) * (1 - Math.exp(-k * dt));
  function passo(dt) {
    tempo += dt;
    const temQuadro = quadro.visible;
    if (!puxa) { sobra *= Math.exp(-1.6 * dt); if (Math.abs(sobra) < .0005) sobra = 0; }
    girY = amolece(girY, alvoY + sobra + (temQuadro ? -.1 : -.34), 5, dt);
    girX = amolece(girX, alvoX + .1, 5, dt);
    gira.rotation.set(girX, girY, 0);

    const k = calmo ? 60 : 4.5;
    pos.z = amolece(pos.z, temQuadro ? -1.5 : 0, k, dt);
    pos.y = amolece(pos.y, temQuadro ? .55 : 0, k, dt);
    sim.letras.position.set(0, pos.y, pos.z);
    // a seta do P trabalha enquanto busca ou baixa
    const trabalha = modo === 'buscando' || modo === 'baixando';
    pulo = amolece(pulo, trabalha && !calmo ? 1 : 0, 6, dt);
    sim.p.position.y = -Math.pow(Math.abs(Math.sin(tempo * 4.2)), 3) * .42 * pulo;

    veloc = amolece(veloc, calmo ? 0 : modo === 'buscando' ? 1.9 : modo === 'baixando' ? .5 : .16, 3, dt);
    roda.rotation.y += veloc * dt;
    const raio = 4.35;
    minis.forEach((m, i) => {
      const { a, h: alt } = m.userData;
      m.position.set(Math.sin(a) * raio, alt + .6 + Math.sin(tempo * .9 + i) * .12 * (calmo ? 0 : 1), Math.cos(a) * raio * .5);
      m.rotation.y = a * .9 - roda.rotation.y * .85;
      // some quando passa na frente do vídeo ou das letras
      const z = Math.cos(a + roda.rotation.y);
      const tam = Math.min(1, 1 - (z - .1) * 5);
      m.visible = tam > .15; if (m.visible) m.scale.setScalar(tam);
    });

    if (temQuadro) {
      const u = quadro.userData;
      u.y = amolece(u.y, u.base, calmo ? 60 : 5.5, dt); u.r = amolece(u.r, 0, calmo ? 60 : 3.6, dt);
      quadro.position.set(0, u.y, -.12); quadro.rotation.y = u.r;
    }
    blocos.forEach((b, i) => {
      const u = b.userData, deve = prog >= (i + 1) / N - .001 && (modo === 'baixando' || modo === 'pronto');
      if (deve && !b.visible) { b.visible = true; b.position.y = calmo ? u.chao : 6; u.v = 0; }
      if (!b.visible) return;
      if (modo === 'parado' || modo === 'achou' || modo === 'buscando') { b.visible = false; return; }
      if (b.position.y > u.chao || u.v) {
        u.v -= 34 * dt; b.position.y += u.v * dt;
        if (b.position.y <= u.chao) { b.position.y = u.chao; u.v = Math.abs(u.v) > 2.2 ? -u.v * .3 : 0; }
      }
    });
    render.render(cena, cam);
  }

  let nitidez = 1.75, id = 0, antes = 0, lentos = 0, ativos = 0;
  function laco(t) {
    id = 0;
    const dt = Math.min(.05, (t - antes) / 1000 || .016);
    // placa de vídeo fraca: baixa a nitidez e tira a sombra
    if (t - antes > 34 && t - antes < 400) { if (++lentos === 40 && nitidez > 1) { nitidez = 1; render.shadowMap.enabled = false; sol.castShadow = false; medir(); } } else lentos = Math.max(0, lentos - 1);
    antes = t; passo(dt);
    if (calmo && --ativos <= 0) return;
    id = requestAnimationFrame(laco);
  }
  function acordar() { ativos = 90; if (!id && !document.hidden && naTela) { antes = performance.now(); id = requestAnimationFrame(laco); } }
  let naTela = true;
  new IntersectionObserver(e => { naTela = e[0].isIntersecting; if (naTela) acordar(); else { cancelAnimationFrame(id); id = 0; } }).observe(tela);
  document.addEventListener('visibilitychange', () => { if (document.hidden) { cancelAnimationFrame(id); id = 0; } else acordar(); });
  addEventListener('resize', medir);

  addEventListener('pointermove', e => {
    if (puxa) { sobra = puxa.s + (e.clientX - puxa.x) * .009; alvoX = Math.max(-.35, Math.min(.5, puxa.ax + (e.clientY - puxa.y) * .004)); }
    else if (!calmo && e.pointerType === 'mouse') { alvoY = (e.clientX / innerWidth - .5) * .42; alvoX = (e.clientY / innerHeight - .5) * .2; }
    if (puxa || !calmo) acordar();
  });
  tela.addEventListener('pointerdown', e => { puxa = { x: e.clientX, y: e.clientY, s: sobra, ax: alvoX }; tela.setPointerCapture(e.pointerId); });
  const solta = () => { puxa = null; };
  tela.addEventListener('pointerup', solta); tela.addEventListener('pointercancel', solta);
  tela.addEventListener('webglcontextlost', e => { e.preventDefault(); cancelAnimationFrame(id); id = 0; });
  tela.addEventListener('webglcontextrestored', acordar);

  function pintar() {
    const c = cores(); sim.pintar(c);
    mParede.color.set(c.noite ? 0x04062b : 0x7a3b00); mParede.opacity = c.noite ? .5 : .3;
    acordar();
  }
  pintar(); medir();

  return {
    medir, pintar,
    modo(m, p = 0) { modo = m; prog = p; if (m === 'parado') quadro.visible = false; acordar(); },
    mostrar(url) {
      const img = new Image();
      img.onload = () => {
        vestirQuadro(img);
        Object.assign(quadro.userData, { y: calmo ? quadro.userData.base : 9, r: calmo ? 0 : -2.6 });
        quadro.visible = true; acordar();
      };
      img.src = url;
    },
  };
}
