# -*- coding: utf-8 -*-
"""RPR 2.0 - baixador de vídeos públicos do Instagram, TikTok, YouTube e outros sites.
Criado por Raimundo Pedro Ribeiro - Sousa, Paraíba, Brasil.

No PC:       python servidor.py            (abre o navegador sozinho)
No celular:  python servidor.py --celular  (libera para o Wi-Fi de casa)
Na internet: a Render define RENDER=true e PORT, nada mais precisa ser feito.
"""
import copy
import io
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unicodedata
import urllib.parse
import urllib.request
import uuid
import webbrowser
import zipfile
from collections import defaultdict, deque
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import imageio_ffmpeg
import yt_dlp
from flask import Flask, abort, jsonify, request, send_file, send_from_directory
from werkzeug.exceptions import HTTPException
from yt_dlp.networking import Request

VERSAO = "2.0"
AQUI = Path(__file__).resolve().parent
ONLINE = bool(os.environ.get("RENDER") or os.environ.get("RPR_ONLINE"))
CELULAR = "--celular" in sys.argv and not ONLINE
PORTA = int(os.environ.get("PORT", 7717))

# Limites: folgados no PC, apertados no servidor grátis
MB = 1024 * 1024
MAX_ENVIO = (60 if ONLINE else 1500) * MB
MAX_VIDEO = (150 if ONLINE else 2000) * MB
MAX_LINKS = 5 if ONLINE else 20
JUNTOS = 1 if ONLINE else 3
VIDA = 20 * 60 if ONLINE else 60 * 60          # tempo que o arquivo pronto fica guardado
FILA_MAXIMA = 12 if ONLINE else 100
PARADO_DESLIGA = 30 * 60                       # no PC, desliga sozinho sem nenhuma aba aberta

def pasta_de_trabalho():
    """No PC fica junto do programa: o Python da loja da Microsoft desvia o que é gravado em AppData."""
    if ONLINE:
        return Path(tempfile.mkdtemp(prefix="rpr_"))
    casa = AQUI.parent / "RPR_temporarios"
    casa.mkdir(exist_ok=True)
    for velha in casa.glob("rpr_*"):                     # sobras de quando o PC foi desligado no meio
        if time.time() - velha.stat().st_mtime > 86400:
            shutil.rmtree(velha, ignore_errors=True)
    return Path(tempfile.mkdtemp(prefix="rpr_", dir=casa))


TRABALHO = pasta_de_trabalho()
SEM_JANELA = {"creationflags": 0x08000000} if os.name == "nt" else {}

app = Flask(__name__, static_folder=None)
app.config["MAX_CONTENT_LENGTH"] = MAX_ENVIO + MB
app.json.ensure_ascii = False

analises, tarefas = {}, {}
trava = threading.Lock()
operarios = ThreadPoolExecutor(JUNTOS)
ultimo_sinal = time.time()


class Aviso(Exception):
    """Erro com texto pronto para mostrar à pessoa."""


class Cancelado(Exception):
    pass


# ---------------------------------------------------------------- ffmpeg
def preparar_ffmpeg():
    """Copia o ffmpeg com o nome simples, que é o que o yt-dlp procura."""
    destino = TRABALHO / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg")
    shutil.copy2(imageio_ffmpeg.get_ffmpeg_exe(), destino)
    os.chmod(destino, 0o755)
    return str(destino)


FFMPEG = preparar_ffmpeg()
# só abre vídeo/áudio de verdade e só arquivo local: um arquivo malicioso não faz o ffmpeg ler outra coisa
ENTRADA = ["-protocol_whitelist", "file", "-format_whitelist", "mov,matroska,avi,mp3,wav,ogg,aac,flac"]


def sondar(arquivo):
    """Duração, tamanho da imagem e codecs, lidos do próprio ffmpeg."""
    r = subprocess.run([FFMPEG, "-hide_banner", *ENTRADA, "-i", str(arquivo)],
                       capture_output=True, stdin=subprocess.DEVNULL, timeout=60, **SEM_JANELA)
    s = r.stderr.decode("utf-8", "replace")
    d = re.search(r"Duration: (\d+):(\d+):([\d.]+)", s)
    v = re.search(r"Stream #.*?Video: (\w+)(?!.*attached pic).*?(\d{2,5})x(\d{2,5})", s)
    a = re.search(r"Stream #.*?Audio: (\w+)", s)
    if not d or not (v or a):
        raise Aviso("Este arquivo não é um vídeo que o RPR consiga abrir. Use MP4, MOV, WEBM, MKV ou AVI.")
    return {
        "duracao": int(d[1]) * 3600 + int(d[2]) * 60 + float(d[3]),
        "video": v[1] if v else None, "l": int(v[2]) if v else 0, "a": int(v[3]) if v else 0,
        "audio": a[1] if a else None,
    }


def rodar_ffmpeg(t, args, duracao, de=0.0, ate=1.0):
    """Roda o ffmpeg contando o progresso entre 'de' e 'ate'."""
    p = subprocess.Popen([FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-nostats",
                          "-progress", "pipe:1", *map(str, args)],
                         stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                         text=True, encoding="utf-8", errors="replace", **SEM_JANELA)
    fim = deque(maxlen=8)
    try:
        for linha in p.stdout:
            if t["cancelar"]:
                raise Cancelado
            m = re.match(r"out_time_us=(\d+)", linha)
            if m and duracao:
                t["progresso"] = de + (ate - de) * min(1, int(m[1]) / 1e6 / duracao)
            elif "=" not in linha:
                fim.append(linha.strip())
        if p.wait() != 0:
            print("ffmpeg:", " | ".join(fim), file=sys.stderr)
            raise Aviso("Não deu para converter este vídeo. Tente a opção original, sem conversão.")
    finally:
        if p.poll() is None:
            p.kill()
        p.stdout.close()
        p.wait()


X264 = ["-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-threads", "2" if ONLINE else "0"]
PAR = "scale=trunc(iw/2)*2:trunc(ih/2)*2"       # o H.264 só aceita medidas pares


def converter(t, origem, pasta, nome, acao, inicio, fim, parte):
    """Aplica a ação pedida e devolve o caminho do arquivo final."""
    info = sondar(origem)
    total = info["duracao"]
    inicio = max(0.0, inicio or 0.0)
    fim = min(total, fim) if fim else total
    if fim - inicio < 0.3:
        raise Aviso(f"O corte ficou vazio. Este vídeo tem {total:.0f} segundos; confira o início e o fim.")
    cortado = inicio > 0.05 or fim < total - 0.15
    dur = fim - inicio
    corte = ["-ss", f"{inicio:.3f}", "-t", f"{dur:.3f}"] if cortado else []
    base = [*ENTRADA, *corte, "-i", origem]
    t["etapa"] = "Convertendo" if not cortado else "Cortando"
    t["progresso"] = 0

    if acao == "mp3":
        if not info["audio"]:
            raise Aviso("Este vídeo não tem som, então não há o que salvar em MP3.")
        saida = pasta / f"{nome}.mp3"
        rodar_ffmpeg(t, [*base, "-vn", "-c:a", "libmp3lame", "-q:a", "0", saida], dur)
        return saida

    if not info["video"]:
        raise Aviso("Este arquivo só tem som. Escolha a opção MP3.")

    som = ["-c:a", "aac", "-b:a", "192k"]
    h264 = info["video"] == "h264"

    if not cortado and (acao == "original" or (acao == "compativel" and h264 and str(origem).endswith(".mp4"))):
        saida = pasta / f"{nome}{Path(origem).suffix or '.mp4'}"
        if Path(origem) != saida:
            shutil.move(origem, saida)
        return saida

    if acao == "leve":
        limite = 15.5 * MB
        saida = pasta / f"{nome}_leve.mp4"
        if not cortado and h264 and Path(origem).stat().st_size < limite and str(origem).endswith(".mp4"):
            shutil.move(origem, saida)
            return saida
        k = 0.93
        for volta in range(3):
            taxa = min(2800, limite * 8 / 1000 / dur * k - 96)
            if taxa < 150:
                raise Aviso("Este vídeo é longo demais para caber em 16 MB. Corte um trecho ou divida em partes.")
            lado = 720 if taxa > 700 else 480
            escala = (f"scale='if(gt(iw,ih),-2,min({lado},trunc(iw/2)*2))':"
                      f"'if(gt(iw,ih),min({lado},trunc(ih/2)*2),-2)'")
            rodar_ffmpeg(t, [*base, "-map", "0:v:0", "-map", "0:a:0?", "-vf", escala, *X264,
                             "-b:v", f"{taxa:.0f}k", "-maxrate", f"{taxa * 1.2:.0f}k", "-bufsize", f"{taxa * 2:.0f}k",
                             "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", saida], dur)
            if saida.stat().st_size <= 16 * MB:
                return saida
            k *= 0.8
        raise Aviso("Não consegui deixar este vídeo com menos de 16 MB. Corte um trecho menor.")

    if acao == "partes":
        rodar_ffmpeg(t, [*base, "-map", "0:v:0", "-map", "0:a:0?", "-vf", PAR, *X264, "-crf", "20", *som,
                         "-force_key_frames", f"expr:gte(t,n_forced*{parte})",
                         "-f", "segment", "-segment_time", parte, "-reset_timestamps", "1",
                         "-segment_start_number", "1", "-segment_format_options", "movflags=+faststart",
                         pasta / "parte_%02d.mp4"], dur, 0, 0.96)
        partes = sorted(pasta.glob("parte_*.mp4"))
        if len(partes) == 1:
            return partes[0].rename(pasta / f"{nome}.mp4")
        saida = pasta / f"{nome}_{len(partes)}_partes.zip"
        with zipfile.ZipFile(saida, "w", zipfile.ZIP_STORED) as z:
            for p in partes:
                z.write(p, f"{nome}_{p.name}")
        return saida

    # "compativel", ou o original com corte: H.264 + AAC, abre em qualquer aparelho
    saida = pasta / f"{nome}{'_corte' if cortado else ''}.mp4"
    if saida == Path(origem):
        saida = pasta / f"{nome}_ok.mp4"
    rodar_ffmpeg(t, [*base, "-map", "0:v:0", "-map", "0:a:0?", "-vf", PAR, *X264, "-crf", "18", *som,
                     "-movflags", "+faststart", saida], dur)
    return saida


# ---------------------------------------------------------------- sites aceitos
class Calado:
    def debug(self, m): pass
    def info(self, m): pass
    def warning(self, m): print("yt-dlp aviso:", m, file=sys.stderr)
    def error(self, m): print("yt-dlp erro:", m, file=sys.stderr)


# nome na tela, endereços, extratores do yt-dlp que podem ser usados. Fora desta lista o RPR não abre nada.
SITES = [
    ("Instagram", r"instagram\.com|instagr\.am", ["Instagram"]),
    ("TikTok", r"tiktok\.com", ["TikTok", "vm.tiktok"]),
    ("YouTube", r"youtube\.com|youtu\.be", ["youtube"]),
    ("Facebook", r"facebook\.com|fb\.watch|fb\.com", ["facebook", "facebook:reel", "FacebookRedirectURL"]),
    ("X", r"twitter\.com|x\.com", ["twitter", "twitter:amplify"]),
    ("Pinterest", r"pinterest\.[a-z.]{2,6}|pin\.it", ["Pinterest"]),
    ("Reddit", r"reddit\.com|redd\.it", ["Reddit"]),
    ("Vimeo", r"vimeo\.com", ["vimeo"]),
    ("Dailymotion", r"dailymotion\.com|dai\.ly", ["dailymotion"]),
    ("Twitch", r"clips\.twitch\.tv|twitch\.tv", ["twitch:clips"]),
    ("Snapchat", r"snapchat\.com", ["SnapchatSpotlight"]),
    ("LinkedIn", r"linkedin\.com", ["LinkedIn"]),
    ("Bluesky", r"bsky\.app", ["Bluesky"]),
    ("Tumblr", r"tumblr\.com", ["Tumblr"]),
    ("Likee", r"likee\.video", ["likee"]),
    ("SoundCloud", r"soundcloud\.com", ["soundcloud"]),
]
COM_ARROBA = {"Instagram", "TikTok", "X"}
ACEITOS = "Instagram, TikTok, YouTube, Facebook, X, Pinterest, Dailymotion e outros"


def motor_js():
    """O YouTube exige um programa de JavaScript para liberar os endereços dos vídeos."""
    achado = shutil.which("deno", path=str(Path(sys.executable).parent)) or shutil.which("deno")
    return {"deno": {"path": achado}} if achado else {"deno": {}}


def ydl(extratores=("Instagram",), **extra):
    return yt_dlp.YoutubeDL({
        "quiet": True, "noprogress": True, "logger": Calado(), "cachedir": False,
        "socket_timeout": 25, "retries": 3, "fragment_retries": 3, "extractor_retries": 1,
        "allowed_extractors": [re.escape(x) for x in extratores], "ignore_no_formats_error": True,
        "noplaylist": True, "playlistend": 10, "js_runtimes": motor_js(),
        "ffmpeg_location": FFMPEG, "color": "no_color", **extra})


CODIGO = re.compile(r"/(?:p|tv|reels?)/([A-Za-z0-9_-]{5,60})(?:/|$)")
LINK = re.compile(r"(?:https?://)?((?:[a-z0-9-]+\.)+[a-z]{2,10})(?:/[^\s\"'<>]*)", re.I)


def achar_site(host):
    host = (host or "").lower()
    return next((x for x in SITES if re.fullmatch(rf"(?:[a-z0-9-]+\.)*(?:{x[1]})", host)), None)


def seguir(url, nome):
    """Abre um link encurtado e devolve o endereço final, desde que continue no mesmo site."""
    with ydl() as y:
        final = y.urlopen(Request(url)).url
    u = urllib.parse.urlparse(final)
    site = achar_site(u.hostname)
    if not site or site[0] != nome or re.search(r"/(login|share)\b", u.path):
        raise Aviso("Não consegui abrir este link curto. Abra o vídeo e copie o link dele.")
    return u


def limpar_link(texto):
    """Aceita o texto colado do jeito que vier e devolve (site, endereço certo da publicação)."""
    achou = next(((m, x) for m in LINK.finditer(str(texto or "")) if (x := achar_site(m[1]))), None)
    if not achou:
        raise Aviso(f"Não reconheci este link. O RPR aceita {ACEITOS}. Abra o vídeo, toque em Compartilhar e em Copiar link.")
    m, site = achou
    nome = site[0]
    u = urllib.parse.urlparse(re.sub(r"^http://", "https://", m[0] if "://" in m[0] else "https://" + m[0]))
    host = u.hostname.lower()
    if nome == "Instagram":
        return site, link_do_instagram(u)
    if nome == "YouTube":
        return site, link_do_youtube(u)
    if host in ("pin.it", "fb.watch", "redd.it", "vm.tiktok.com", "vt.tiktok.com") or u.path.startswith(("/share/", "/t/")) \
            or (nome == "Reddit" and "/s/" in u.path):
        u = seguir(urllib.parse.urlunparse(u._replace(fragment="")), nome)
        host = u.hostname.lower()
    if nome == "TikTok":                                     # o yt-dlp só reconhece o endereço completo, com www
        u, host = u._replace(path=u.path.replace("/photo/", "/video/")), "www.tiktok.com"
    if u.path in ("", "/"):
        raise Aviso(f"Este link é da página inicial do {nome}. Abra o vídeo e copie o link dele.")
    consulta = u.query if nome == "Facebook" else ""
    return site, urllib.parse.urlunparse(("https", host, u.path, "", consulta, ""))


def link_do_youtube(u):
    v = (urllib.parse.parse_qs(u.query).get("v") or [""])[0]
    if not v:
        c = re.search(r"^/(?:shorts|live|embed|v)/([\w-]{11})" if "youtu.be" not in u.hostname else r"^/([\w-]{11})", u.path)
        v = c[1] if c else ""
    if not re.fullmatch(r"[\w-]{11}", v):
        raise Aviso("Este link do YouTube é de um canal, de uma lista ou de outra página. Abra o vídeo e copie o link dele.")
    return f"https://www.youtube.com/watch?v={v}"


def link_do_instagram(u):
    if u.path.startswith("/share/"):
        with ydl() as y:
            final = y.urlopen(Request("https://www.instagram.com" + u.path)).url
        u = urllib.parse.urlparse(final)
        if not re.fullmatch(r"(www\.)?instagram\.com", u.hostname or "") or u.path.startswith("/share/"):
            raise Aviso("Não consegui abrir este link de compartilhamento. Abra a publicação e copie o link dela.")
    if u.path.startswith("/stories/"):
        raise Aviso("Stories só abrem para quem está logado no Instagram, e o RPR não usa login. "
                    "Use o link de um Reel ou de uma publicação.")
    c = CODIGO.search(u.path)
    if not c or "/reels/audio/" in u.path:
        raise Aviso("Este link é de um perfil ou de outra página. Abra o vídeo e copie o link dele.")
    return f"https://www.instagram.com/p/{c[1]}/"


def traduzir_erro(e, site="Instagram"):
    s = str(e).lower()
    artigo = "A" if site == "Twitch" else "O"
    if "not a bot" in s or ("sign in to confirm" in s and "age" not in s) or (
            ONLINE and site == "YouTube" and ("no video formats" in s or "requested format" in s)):
        return ("O YouTube não está aceitando pedidos deste site agora, porque ele funciona num servidor. "
                "Baixe este vídeo pelo aplicativo RPR no Android." if ONLINE else
                "O YouTube pediu uma confirmação para esta internet. Espere algumas horas e tente de novo.")
    if any(x in s for x in ("rate-limit", "429", "too many requests", "redirected to the login", "ip address is blocked")):
        return (f"{artigo} {site} está pedindo para esperar, porque recebeu muitos pedidos deste endereço de internet. "
                "Tente de novo daqui a alguns minutos.")
    if "drm" in s:
        return "Este vídeo tem proteção contra cópia, e o RPR não baixa vídeo protegido."
    if any(x in s for x in ("live event", "is live", "premieres in", "will begin")):
        return "Esta transmissão ao vivo ainda não terminou. Tente quando ela acabar e o vídeo ficar gravado."
    if any(x in s for x in ("no video could be found", "no video", "there's no video")):
        return "Não achei vídeo nesta publicação."
    if any(x in s for x in ("who follow this account", "private", "members-only", "join this channel")):
        return "Esta publicação é de uma conta privada ou só para assinantes. O RPR só baixa o que é público."
    if any(x in s for x in ("restricted", "confirm your age", "nsfw", "logged-in", "logged in", "authentication")):
        return f"{artigo} {site} só mostra este vídeo para quem está logado (conteúdo restrito). O RPR não usa login."
    if "in your country" in s or "geo" in s:
        return "Este vídeo não está liberado no país onde o servidor do RPR funciona." if ONLINE else "Este vídeo não está liberado no seu país."
    if any(x in s for x in ("login", "log in", "empty media", "not granting", "404", "not found", "unavailable", "removed", "403")):
        return (f"{artigo} {site} não liberou esta publicação. Ela pode ser privada, ter sido apagada ou só abrir com "
                "login. Confira se o link abre numa janela anônima do navegador.")
    if any(x in s for x in ("timed out", "timeout", "resolve", "connection", "network", "getaddrinfo", "unreachable")):
        return f"Não consegui falar com {artigo.lower()} {site}. Confira a internet e tente de novo."
    if "larger than max" in s or "max-filesize" in s:
        return f"Este vídeo passa do limite de {MAX_VIDEO // MB} MB deste site. Escolha uma qualidade menor."
    if "no suitable extractor" in s or "unsupported url" in s:
        return f"Este link não abre direto num vídeo. Abra o vídeo no {site} e copie o link dele."
    return (f"{artigo} {site} respondeu de um jeito que o RPR não entendeu. " +
            ("Tente de novo mais tarde." if ONLINE else
             "Feche e abra o RPR para ele se atualizar e tente de novo."))


def e_h264(f):
    return (f.get("vcodec") or "").lower().startswith(("avc", "h264"))


def tamanho(f, dur):
    if not f:
        return 0
    return f.get("filesize") or f.get("filesize_approx") or int((f.get("tbr") or 0) * 125 * (dur or 0))


def espiar(item, instagram=True):
    """O Instagram não informa a duração nem as medidas do arquivo pronto (imagem e som juntos).
    Lê só o começo desse arquivo para descobrir."""
    fs = [f for f in item.get("formats") or [] if f.get("url") and not f.get("width")
          and f.get("vcodec") != "none" and f.get("protocol") in ("https", "http", None)]
    if not fs:
        return
    f = fs[0] if instagram else fs[-1]                    # o yt-dlp põe a melhor versão no fim da lista
    amostra = TRABALHO / f"amostra_{uuid.uuid4().hex}.mp4"
    try:
        with ydl() as y:
            carregar_cookies(y, [f])
            cab = {"Referer": "https://www.instagram.com/"} if instagram else dict(f.get("http_headers") or {})
            r = y.urlopen(Request(f["url"], headers={**cab, "Range": f"bytes=0-{MB // 2}"}))
            amostra.write_bytes(r.read(MB // 2 + 1))
            total = re.search(r"/(\d+)$", r.headers.get("Content-Range") or "")
            r.close()
        m = sondar(amostra)
        f.update(width=m["l"], height=m["a"], vcodec=m["video"] or f.get("vcodec"),
                 acodec=m["audio"] or "none", filesize=int(total[1]) if total else None)
        item["duration"] = item.get("duration") or m["duracao"]
    except Exception as e:                                # sem isso o download funciona igual, só com menos detalhes
        print("não deu para medir:", repr(e), file=sys.stderr)
    finally:
        amostra.unlink(missing_ok=True)


def carregar_cookies(y, formatos):
    """Alguns sites (TikTok) só entregam o arquivo a quem mostra o cookie recebido na busca."""
    for f in formatos:
        if f.get("cookies"):
            try:
                y._load_cookies(f["cookies"], autoscope=False)
            except Exception as e:
                print("cookie:", repr(e), file=sys.stderr)


def montar_opcoes(item):
    """Uma opção por resolução; se a melhor versão não for H.264, avisa que alguns aparelhos não abrem."""
    fs = [f for f in item.get("formats") or [] if f.get("url") and not f.get("has_drm") and f.get("protocol") != "mhtml"
          and not (f.get("vcodec") == "none" and f.get("acodec") == "none")]
    fs = [f for f in fs if "watermark" not in str(f.get("format_note") or "").lower()] or fs
    audios = [f for f in fs if f.get("vcodec") == "none"]
    audio = max(audios, key=lambda f: (f.get("language_preference") or -1, "drc" not in str(f.get("format_id")),
                                       f.get("ext") in ("m4a", "mp4", "mp3"), f.get("abr") or f.get("tbr") or 0), default=None)
    videos = [f for f in fs if f.get("vcodec") != "none"]
    dur = item.get("duration")
    por_lado = {}
    for ordem, f in enumerate(videos):
        lado = min(f.get("width") or 0, f.get("height") or 0) or f.get("height") or 0
        # sem codec informado = arquivo pronto do site, que é H.264
        universal = e_h264(f) or f.get("vcodec") in (None, "")
        nota = (universal, f.get("language_preference") or -1, not str(f.get("protocol") or "").startswith("m3u8"),
                f.get("tbr") or 0, f.get("acodec") != "none", ordem)
        if lado not in por_lado or nota > por_lado[lado][0]:
            por_lado[lado] = (nota, f, universal)
    if len(por_lado) > 1:
        por_lado.pop(0, None)                             # versão sem medida só interessa se for a única
        por_lado = {k: v for k, v in por_lado.items() if k >= 240} or por_lado
    saida = []
    for lado, (_, f, universal) in sorted(por_lado.items(), reverse=True):
        junta = audio if f.get("acodec") == "none" else None
        bytes_ = tamanho(f, dur) + tamanho(junta, dur) if tamanho(f, dur) else 0
        saida.append({
            "lado": lado, "largura": f.get("width") or 0, "altura": f.get("height") or 0,
            "universal": universal, "bytes": bytes_, "_formatos": [f] + ([junta] if junta else []),
        })
    if ONLINE:                                            # só oferece o que cabe no servidor grátis
        saida = [o for o in saida if o["bytes"] <= MAX_VIDEO] or saida[-1:]
    if len(saida) > 6:                                    # o YouTube tem até 144p: as menores só atrapalham a escolha
        saida = [o for o in saida if o["lado"] >= 360][:6] or saida[:6]
    for i, o in enumerate(saida):
        o["id"] = i
    tem_som = bool(audio) or any(f.get("acodec") not in ("none",) for f in videos)
    return saida, tem_som, audio


PESADOS = ("automatic_captions", "subtitles", "heatmap", "chapters", "requested_subtitles", "storyboards")


def analisar(url, site):
    nome, _, extratores = site
    insta = nome == "Instagram"
    # foto só existe como publicação no Instagram; nos outros, ficar sem vídeo é erro e precisa aparecer
    with ydl(extratores, ignore_no_formats_error=insta) as y:
        info = y.sanitize_info(y.extract_info(url, download=False))
    entradas = [e for e in (info.get("entries") or [info]) if e]
    if any(e.get("is_live") for e in entradas):
        raise Aviso("Esta transmissão ao vivo ainda não terminou. Tente quando ela acabar e o vídeo ficar gravado.")
    with ThreadPoolExecutor(4) as ajudantes:
        list(ajudantes.map(lambda e: espiar(e, insta), entradas))
    itens = []
    for e in entradas:
        for k in PESADOS:
            e.pop(k, None)
        opcoes, som, audio = montar_opcoes(e)
        capas = sorted((c for c in e.get("thumbnails") or [] if c.get("url")),
                       key=lambda c: (c.get("width") or 0) * (c.get("height") or 0), reverse=True)
        enderecos = [c["url"] for c in capas]
        if e.get("thumbnail"):                            # no YouTube a maior da lista às vezes não existe
            enderecos.insert(0 if not insta else len(enderecos), e["thumbnail"])
        tipo = "video" if opcoes else "som" if audio else "foto"
        if opcoes or audio or enderecos:
            padrao = next((o["id"] for o in opcoes if o["universal"]), 0) if not insta else 0
            itens.append({"tipo": tipo, "duracao": e.get("duration") or 0, "som": som, "opcoes": opcoes, "padrao": padrao,
                          "_audio": audio, "_capas": enderecos[:6], "_info": e})
    if not itens:
        raise Aviso("Não achei vídeo nem foto nesta publicação.")
    e0 = entradas[0]
    autor = info.get("channel") or info.get("uploader") or e0.get("channel") or e0.get("uploader") or ""
    if nome in ("TikTok", "X"):
        autor = info.get("uploader_id") if nome == "X" else info.get("uploader") or autor
    titulo = info.get("title") or e0.get("title") or ""
    return {"codigo": CODIGO.search(url)[1] if insta else str(info.get("id") or e0.get("id") or "video"), "link": url,
            "site": nome, "arroba": nome in COM_ARROBA,
            "autor": autor or "", "nome": info.get("uploader") or "", "_titulo": "" if insta else titulo,
            "legenda": (info.get("description") or e0.get("description") or "") if insta or nome == "TikTok" else titulo,
            "curtidas": info.get("like_count"), "comentarios": info.get("comment_count"),
            "quando": info.get("timestamp"), "itens": itens}


def publico(d):
    """Tira os campos internos (começados com _) antes de mandar para a tela."""
    if isinstance(d, dict):
        return {k: publico(v) for k, v in d.items() if not k.startswith("_")}
    return [publico(x) for x in d] if isinstance(d, list) else d


def nome_simples(*partes):
    s = "_".join(str(p) for p in partes if p)
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode()
    return re.sub(r"_[-_]+|[-_]+_", "_", re.sub(r"[^A-Za-z0-9_-]+", "_", s)).strip("_-")[:90] or "RPR"


def baixar_bytes(url):
    cab = {"Referer": "https://www.instagram.com/"} if re.search(r"^https://[^/]*(cdninstagram\.com|fbcdn\.net)/", url) else {}
    with ydl() as y:
        return y.urlopen(Request(url, headers=cab)).read(25 * MB)


def pegar_capa(item):
    if not item["_capas"]:
        raise Aviso("Esta publicação não tem capa.")
    if "_capa_bytes" not in item:
        falha = None
        for url in item["_capas"]:
            try:
                b = baixar_bytes(url)
                tipo_imagem(b)
                item["_capa_bytes"] = b
                break
            except Exception as e:
                falha = e
        else:
            raise falha
    return item["_capa_bytes"]


def tipo_imagem(b):
    if b[:3] == b"\xff\xd8\xff":
        return "jpg", "image/jpeg"
    if b[:4] == b"RIFF" and b[8:12] == b"WEBP":
        return "webp", "image/webp"
    if b[:4] == b"\x89PNG":
        return "png", "image/png"
    if b[4:12] in (b"ftypheic", b"ftypheix", b"ftypmif1"):
        return "heic", "image/heic"
    raise Aviso("O Instagram não mandou a imagem. Tente de novo.")


# ---------------------------------------------------------------- tarefas
def nova_tarefa(funcao, *args, **dados):
    with trava:
        if sum(x["estado"] in ("fila", "andando") for x in tarefas.values()) >= FILA_MAXIMA:
            raise Aviso("Tem muita gente baixando agora. Espere um minuto e tente de novo.")
        tid = uuid.uuid4().hex
        pasta = TRABALHO / tid
        pasta.mkdir()
        t = tarefas[tid] = {"id": tid, "estado": "fila", "etapa": "Na fila", "progresso": 0, "erro": "",
                            "arquivo": None, "pasta": pasta, "criada": time.time(), "cancelar": False, **dados}

    def executar():
        try:
            if t["cancelar"]:
                raise Cancelado
            t["estado"] = "andando"
            arq = Path(funcao(t, *args))
            for sobra in pasta.iterdir():
                if sobra != arq:
                    sobra.unlink(missing_ok=True)
            t.update(arquivo=arq, nome=arq.name, bytes=arq.stat().st_size, progresso=1, etapa="Pronto",
                     estado="pronto")
        except Exception as e:
            if t["cancelar"]:
                t.update(estado="cancelado", etapa="Cancelado")
            else:
                if not isinstance(e, Aviso):
                    print("erro na tarefa:", repr(e), file=sys.stderr)
                t.update(estado="erro", etapa="Erro",
                         erro=str(e) if isinstance(e, Aviso) else traduzir_erro(e, t.get("site") or "Instagram"))
            shutil.rmtree(pasta, ignore_errors=True)

    operarios.submit(executar)
    return t


def baixar_do_site(t, analise, n, pedido):
    item = analise["itens"][n]
    pasta = t["pasta"]
    acao = pedido["acao"]
    varios = len(analise["itens"]) > 1
    nome = nome_simples("RPR", analise["_titulo"][:50] or analise["autor"], analise["codigo"], n + 1 if varios else "")
    if acao == "foto" or item["tipo"] == "foto":
        t["etapa"] = "Baixando a imagem"
        b = pegar_capa(item)
        arq = pasta / f"{nome}.{tipo_imagem(b)[0]}"
        arq.write_bytes(b)
        return arq

    if item["tipo"] == "som":                           # publicação que só tem música
        acao, opcao = "mp3", {"lado": 0, "_formatos": [item["_audio"]]}
    else:
        opcao = item["opcoes"][min(max(0, pedido["opcao"]), len(item["opcoes"]) - 1)]
        if acao in ("leve", "partes") and not opcao["universal"]:      # já vai diminuir: parte de um que não precisa converter
            opcao = next((o for o in item["opcoes"] if o["universal"] and o["lado"] <= 1080), opcao)
    formatos = copy.deepcopy(opcao["_formatos"])
    if acao == "mp3":                                   # para MP3 basta a faixa de som, se vier separada
        formatos = [copy.deepcopy(item["_audio"])] if item["_audio"] else formatos[1:] or formatos
    info = {k: v for k, v in item["_info"].items()
            if not k.startswith("requested_") and k not in ("format", "format_id", "url", "ext", "filepath", "comments",
                                                            "playlist", "playlist_index", "thumbnails", "thumbnail")}
    info = {**copy.deepcopy(info), "formats": formatos}
    pesos = [max(1, tamanho(f, item["duracao"])) for f in formatos]
    vistos = []
    direto = acao == "original" and not pedido["inicio"] and not pedido["fim"]
    teto = 1.0 if direto else 0.6

    def andamento(d):
        if t["cancelar"]:
            raise Cancelado
        f = d.get("filename")
        if f not in vistos:
            vistos.append(f)
        i = min(len(vistos) - 1, len(pesos) - 1)
        tot = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
        baixado = d.get("downloaded_bytes") or 0
        if baixado > MAX_VIDEO:
            raise Aviso(f"Este vídeo passa do limite de {MAX_VIDEO // MB} MB deste site.")
        parte = 1 if d["status"] == "finished" else (baixado / tot if tot else 0)
        t["etapa"] = "Baixando"
        t["progresso"] = min(0.98, (sum(pesos[:i]) + pesos[i] * parte) / sum(pesos)) * teto
        t["velocidade"] = d.get("speed") or 0

    formato = "bv+ba" if len(formatos) == 2 else "b/bv/ba"
    extratores = next(x[2] for x in SITES if x[0] == analise["site"])
    with ydl(extratores, format=formato, outtmpl={"default": str(pasta / "bruto.%(ext)s")}, merge_output_format="mp4",
             progress_hooks=[andamento], max_filesize=MAX_VIDEO, overwrites=True,
             postprocessor_args={"merger": ["-movflags", "+faststart"]}) as y:
        carregar_cookies(y, formatos)
        y.process_ie_result(info, download=True)
    bruto = next((p for p in pasta.iterdir() if p.stem == "bruto" and p.suffix not in (".part", ".ytdl")), None)
    if not bruto:
        raise Aviso("O download não terminou. Tente de novo; se repetir, busque o link outra vez.")
    lado = f"{opcao['lado']}p" if opcao["lado"] and acao not in ("mp3", "leve") else ""
    return converter(t, bruto, pasta, nome_simples(nome, lado), acao, pedido["inicio"], pedido["fim"], pedido["parte"])


ACOES = {"original", "compativel", "mp3", "leve", "partes", "foto"}


def ler_pedido(d):
    def segundos(v):
        try:
            v = float(v or 0)
            return v if 0 <= v < 86400 else 0.0
        except (TypeError, ValueError):
            return 0.0
    try:
        opcao, parte = int(d.get("opcao") or 0), int(d.get("parte") or 60)
    except (TypeError, ValueError):
        opcao, parte = 0, 60
    acao = d.get("acao") if d.get("acao") in ACOES else "original"
    return {"acao": acao, "opcao": opcao, "parte": min(600, max(10, parte)),
            "inicio": segundos(d.get("inicio")), "fim": segundos(d.get("fim"))}


# ---------------------------------------------------------------- proteção e limites
visitas = defaultdict(deque)


def limite(nome, quantos, segundos):
    if not ONLINE:
        return
    # na hospedagem, quem fala com o RPR é o intermediário; o visitante de verdade vem nestes cabeçalhos
    quem = (request.headers.get("CF-Connecting-IP") or request.headers.get("X-Forwarded-For", "").split(",")[0]
            or request.remote_addr or "").strip()
    fila, agora = visitas[(nome, quem)], time.time()
    while fila and fila[0] < agora - segundos:
        fila.popleft()
    if len(fila) >= quantos:
        raise Aviso("Você fez muitos pedidos seguidos. Espere alguns minutos e tente de novo.")
    fila.append(agora)


@app.before_request
def so_do_proprio_site():
    """Outro site aberto no navegador não pode dar ordens ao RPR."""
    origem = request.headers.get("Origin")
    if request.method == "POST" and origem and urllib.parse.urlparse(origem).netloc != request.host:
        abort(403)


@app.after_request
def cabecalhos(r):
    r.headers["X-Content-Type-Options"] = "nosniff"
    r.headers["X-Frame-Options"] = "SAMEORIGIN"
    r.headers["Referrer-Policy"] = "no-referrer"
    r.headers["Content-Security-Policy"] = (
        "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; "
        "style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'self'")
    return r


@app.errorhandler(Exception)
def deu_erro(e):
    if isinstance(e, Aviso):
        return jsonify(erro=str(e), **({"detalhe": e.detalhe} if hasattr(e, "detalhe") else {})), 400
    if isinstance(e, HTTPException):
        if e.code == 413:
            return jsonify(erro=f"O arquivo passa do limite de {MAX_ENVIO // MB} MB."), 413
        return (jsonify(erro=e.description), e.code) if request.path.startswith("/api/") else e
    print("erro:", repr(e), file=sys.stderr)
    return jsonify(erro=traduzir_erro(e)), 502


# ---------------------------------------------------------------- páginas e API
@app.get("/")
@app.get("/receber")                                    # "Compartilhar" do celular chega aqui
def inicio():
    r = send_from_directory(AQUI / "site", "index.html")
    r.headers["Cache-Control"] = "no-cache"
    return r


@app.get("/<path:arq>")
def arquivos(arq):
    r = send_from_directory(AQUI / "site", arq)
    r.headers["Cache-Control"] = "public, max-age=604800" if arq.startswith(("lib/", "fontes/")) else "no-cache"
    return r


@app.get("/api/saude")
def saude():
    global ultimo_sinal
    ultimo_sinal = time.time()
    return jsonify(app="RPR", versao=VERSAO, online=ONLINE, motor=yt_dlp.version.__version__,
                   max_envio=MAX_ENVIO // MB, max_links=MAX_LINKS, guarda=VIDA // 60,
                   rede=f"http://{ip_da_casa()}:{PORTA}" if CELULAR else "")


@app.get("/api/qr")
def qr():
    if not CELULAR:
        abort(404)
    import segno
    b = io.BytesIO()
    segno.make(f"http://{ip_da_casa()}:{PORTA}").save(b, kind="svg", scale=6, border=2, dark="#0e1240", light="#fff")
    return app.response_class(b.getvalue(), mimetype="image/svg+xml")


@app.post("/api/analisar")
def api_analisar():
    limite("analisar", 25, 600)
    site = None
    try:
        site, url = limpar_link((request.get_json(silent=True) or {}).get("url"))
        return responder_analise(site, url)
    except (Aviso, HTTPException):
        raise
    except Exception as e:
        print("erro na busca:", site and site[0], repr(e)[:400], file=sys.stderr)
        aviso = Aviso(traduzir_erro(e, site[0] if site else "site"))
        aviso.detalhe = re.sub(r"\s+", " ", str(e))[:300]
        raise aviso from e


def responder_analise(site, url):
    with trava:
        velha = next((a for a in analises.values() if a["link"] == url and time.time() - a["_criada"] < 900), None)
    if velha:
        return jsonify(para_o_aparelho(velha))
    a = analisar(url, site)
    a.update(id=uuid.uuid4().hex, _criada=time.time())
    with trava:
        analises[a["id"]] = a
        while len(analises) > 200:
            analises.pop(next(iter(analises)))
    return jsonify(para_o_aparelho(a))


def e_apple():
    """iPhone, iPad e Mac tocam só o som dos vídeos em VP9. O iPad e o iPhone em "site para computador" se dizem Mac."""
    return bool(re.search(r"iPhone|iPad|iPod|Macintosh", request.headers.get("User-Agent", "")))


def para_o_aparelho(a):
    """Na Apple, mostra só as versões que abrem lá; se não houver nenhuma, o RPR converte na hora de baixar."""
    d = publico(a)
    if e_apple():
        d["apple"] = True
        for item in d["itens"]:
            item["opcoes"] = [o for o in item["opcoes"] if o["universal"]] or item["opcoes"]
            item["padrao"] = item["opcoes"][0]["id"] if item["opcoes"] else 0
    return d


def ajustar_para_apple(item, pedido):
    opcoes = item["opcoes"]
    if not opcoes or opcoes[min(max(0, pedido["opcao"]), len(opcoes) - 1)]["universal"]:
        return
    serve = next((o for o in opcoes if o["universal"]), None)
    if serve:
        pedido["opcao"] = serve["id"]
    elif pedido["acao"] == "original":
        pedido["acao"] = "compativel"


def achar_analise(aid, n):
    a = analises.get(str(aid))
    if not a or not 0 <= n < len(a["itens"]):
        raise Aviso("Esta busca venceu. Cole o link e busque de novo.")
    return a


@app.get("/api/capa/<aid>/<int:n>")
def api_capa(aid, n):
    b = pegar_capa(achar_analise(aid, n)["itens"][n])
    r = app.response_class(b, mimetype=tipo_imagem(b)[1])
    r.headers["Cache-Control"] = "private, max-age=1800"
    return r


@app.post("/api/baixar")
def api_baixar():
    limite("baixar", 30, 600)
    d = request.get_json(silent=True) or {}
    try:
        n = int(d.get("item") or 0)
    except (TypeError, ValueError):
        n = 0
    a = achar_analise(d.get("id"), n)
    pedido = ler_pedido(d)
    if e_apple():
        ajustar_para_apple(a["itens"][n], pedido)
    return jsonify(id=nova_tarefa(baixar_do_site, a, n, pedido, site=a["site"])["id"])


@app.post("/api/ferramenta")
def api_ferramenta():
    limite("ferramenta", 10, 600)
    f = request.files.get("arquivo")
    if not f or not f.filename:
        raise Aviso("Escolha um vídeo primeiro.")
    pedido = ler_pedido(request.form)
    if pedido["acao"] == "foto":
        raise Aviso("Esta opção só existe para publicações do Instagram.")
    ext = Path(f.filename).suffix.lower()
    if not re.fullmatch(r"\.\w{2,5}", ext):
        ext = ".mp4"
    nome = nome_simples("RPR", Path(f.filename).stem)
    guardado = TRABALHO / f"envio_{uuid.uuid4().hex}{ext}"
    f.save(guardado)

    def fazer(t):
        try:
            origem = t["pasta"] / f"bruto{ext}"
            shutil.move(guardado, origem)
            return converter(t, origem, t["pasta"], nome, pedido["acao"], pedido["inicio"], pedido["fim"], pedido["parte"])
        finally:
            guardado.unlink(missing_ok=True)
    try:
        return jsonify(id=nova_tarefa(fazer)["id"])
    except Aviso:
        guardado.unlink(missing_ok=True)
        raise


def achar_tarefa(tid):
    t = tarefas.get(tid)
    if not t:
        raise Aviso("Este arquivo já foi apagado do servidor. Baixe de novo.")
    return t


@app.get("/api/tarefa/<tid>")
def api_tarefa(tid):
    global ultimo_sinal
    ultimo_sinal = time.time()
    t = achar_tarefa(tid)
    return jsonify({k: t.get(k) for k in ("id", "estado", "etapa", "progresso", "erro", "nome", "bytes", "velocidade")})


@app.post("/api/cancelar/<tid>")
def api_cancelar(tid):
    achar_tarefa(tid)["cancelar"] = True
    return jsonify(ok=True)


@app.get("/api/arquivo/<tid>")
def api_arquivo(tid):
    t = achar_tarefa(tid)
    if t["estado"] != "pronto":
        raise Aviso("O arquivo ainda não está pronto.")
    return send_file(t["arquivo"], as_attachment="ver" not in request.args, download_name=t["nome"], conditional=True)


@app.post("/api/zip")
def api_zip():
    ids = (request.get_json(silent=True) or {}).get("ids") or []
    prontas = [t for i in ids[:50] if isinstance(i, str) and (t := tarefas.get(i)) and t["estado"] == "pronto"]
    if not prontas:
        raise Aviso("Nenhum vídeo pronto para juntar.")

    def juntar(t):
        t["etapa"] = "Juntando"
        saida, usados = t["pasta"] / f"RPR_{len(prontas)}_videos.zip", set()
        with zipfile.ZipFile(saida, "w", zipfile.ZIP_STORED) as z:
            for i, p in enumerate(prontas):
                nome = p["nome"] if p["nome"] not in usados else f"{i + 1}_{p['nome']}"
                usados.add(nome)
                z.write(p["arquivo"], nome)
                t["progresso"] = (i + 1) / len(prontas)
        return saida
    return jsonify(id=nova_tarefa(juntar)["id"])


# ---------------------------------------------------------------- vida do programa
def faxina():
    while True:
        time.sleep(30)
        agora = time.time()
        with trava:
            for tid, t in list(tarefas.items()):
                if t["estado"] not in ("fila", "andando") and agora - t["criada"] > VIDA:
                    shutil.rmtree(t["pasta"], ignore_errors=True)
                    tarefas.pop(tid)
            for aid, a in list(analises.items()):
                if agora - a["_criada"] > 3600:
                    analises.pop(aid)
            for k in [k for k, f in visitas.items() if not f or f[-1] < agora - 900]:
                visitas.pop(k, None)
            ocupado = any(t["estado"] in ("fila", "andando") for t in tarefas.values())
        if not ONLINE and not CELULAR and not ocupado and agora - ultimo_sinal > PARADO_DESLIGA:
            encerrar()


def encerrar():
    shutil.rmtree(TRABALHO, ignore_errors=True)
    os._exit(0)


def ip_da_casa():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("8.8.8.8", 80))
        return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        s.close()


def rpr_na_porta(porta):
    """'livre', 'rpr' (já aberto) ou 'ocupada' (outro programa)."""
    with socket.socket() as s:
        s.settimeout(0.5)
        if s.connect_ex(("127.0.0.1", porta)) != 0:
            return "livre"
    try:
        abridor = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with abridor.open(f"http://127.0.0.1:{porta}/api/saude", timeout=3) as r:
            return "rpr" if json.load(r).get("app") == "RPR" else "ocupada"
    except Exception:
        return "ocupada"


def atualizar_motor():
    """No PC, a cada 2 dias busca a versão nova do yt-dlp (o Instagram muda sempre). Vale na próxima abertura."""
    marca = Path(sys.prefix) / "rpr_atualizado.txt"
    if sys.prefix == sys.base_prefix or (marca.exists() and time.time() - marca.stat().st_mtime < 2 * 86400):
        return
    r = subprocess.run([sys.executable.replace("pythonw", "python"), "-m", "pip", "install", "-q", "-U",
                        "yt-dlp[default,curl-cffi]"], capture_output=True, stdin=subprocess.DEVNULL, **SEM_JANELA)
    if r.returncode == 0:
        marca.write_text(time.strftime("%d/%m/%Y"))


def principal():
    global PORTA
    if sys.stdout is None or sys.stderr is None:        # aberto pelo atalho, sem janela preta
        sys.stdout = sys.stderr = open(os.devnull, "w", encoding="utf-8")
    if not ONLINE:
        while (situacao := rpr_na_porta(PORTA)) != "livre":
            if situacao == "rpr" and not CELULAR:
                webbrowser.open(f"http://127.0.0.1:{PORTA}")
                shutil.rmtree(TRABALHO, ignore_errors=True)
                return
            PORTA += 1
        threading.Thread(target=atualizar_motor, daemon=True).start()
        if "--sem-navegador" not in sys.argv:
            threading.Timer(1.2, webbrowser.open, [f"http://127.0.0.1:{PORTA}"]).start()
    threading.Thread(target=faxina, daemon=True).start()
    if CELULAR:
        print(f"\n  RPR ligado. No celular, no mesmo Wi-Fi, abra:  http://{ip_da_casa()}:{PORTA}"
              "\n  Para desligar, feche esta janela.\n")
    from waitress import serve
    try:
        serve(app, host="0.0.0.0" if ONLINE or CELULAR else "127.0.0.1", port=PORTA, threads=12,
              max_request_body_size=MAX_ENVIO + MB, ident="RPR",
              clear_untrusted_proxy_headers=not ONLINE)
    finally:
        shutil.rmtree(TRABALHO, ignore_errors=True)


if __name__ == "__main__":
    principal()
