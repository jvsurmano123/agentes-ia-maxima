"""Ferramentas de escultura: formas por campo de distância (SDF), malha lisa e arquivo GLB.

As peças dos bonecos nascem aqui porque a união suave de formas dá o acabamento de boneco de vinil
(mechas de cabelo, dobras de roupa) que primitivas soltas não dão.
"""
import gzip
import json
import struct

import fast_simplification
import numpy as np
from skimage.measure import marching_cubes

V = lambda *a: np.array(a, dtype=np.float32)


# ------------------------------------------------------------------ formas
def elipsoide(p, c, r):
    q = (p - V(*c)) / V(*r)
    k = np.linalg.norm(q, axis=1)
    g = np.linalg.norm(q / V(*r), axis=1) + 1e-9
    return k * (k - 1) / g


def cone(p, a, b, ra, rb, achata=None):
    """Cápsula com raio diferente em cada ponta. `achata` = (eixo, fator) aperta a seção."""
    a, b = V(*a), V(*b)
    if achata is not None:
        eixo, f = V(*achata[0]), achata[1]
        eixo = eixo / np.linalg.norm(eixo)
        m = (a + b) / 2
        p = p + np.outer((p - m) @ eixo, eixo) * (1 / f - 1)
    ab = b - a
    t = np.clip(((p - a) @ ab) / max(float(ab @ ab), 1e-9), 0, 1)
    return np.linalg.norm(p - a - np.outer(t, ab), axis=1) - (ra + (rb - ra) * t)


def caixa(p, c, meia, r=0.01, rot=None):
    q = p - V(*c)
    if rot is not None:
        q = q @ np.asarray(rot, dtype=np.float32)
    q = np.abs(q) - (V(*meia) - r)
    return np.linalg.norm(np.maximum(q, 0), axis=1) + np.minimum(q.max(axis=1), 0) - r


def anel(p, c, rx, rz, tubo, altura=1.0):
    """Anel deitado, elíptico; `altura` estica a seção na vertical."""
    q = p - V(*c)
    k = np.sqrt((q[:, 0] / rx) ** 2 + (q[:, 2] / rz) ** 2)
    d = (k - 1) * min(rx, rz)
    return np.sqrt(d**2 + (q[:, 1] / altura) ** 2) - tubo


def disco(p, c, eixo, raio, meia, r=0.01):
    q = p - V(*c)
    e = V(*eixo) / np.linalg.norm(eixo)
    h = q @ e
    rad = np.linalg.norm(q - np.outer(h, e), axis=1)
    d = np.stack([rad - raio + r, np.abs(h) - meia + r], 1)
    return np.minimum(d.max(1), 0) + np.linalg.norm(np.maximum(d, 0), axis=1) - r


def une(a, b, k=0.0):
    if k <= 0:
        return np.minimum(a, b)
    h = np.maximum(k - np.abs(a - b), 0) / k
    return np.minimum(a, b) - h * h * k * 0.25


def tira(a, b, k=0.0):
    return -une(-a, b, k)


def cruza(a, b, k=0.0):
    return -une(-a, -b, k)


def rotacao(x=0.0, y=0.0, z=0.0):
    cx, sx, cy, sy, cz, sz = np.cos(x), np.sin(x), np.cos(y), np.sin(y), np.cos(z), np.sin(z)
    rx = np.array([[1, 0, 0], [0, cx, -sx], [0, sx, cx]])
    ry = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]])
    rz = np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]])
    return ry @ rx @ rz


def tubo(pontos, raios, k=0.0, achata=None):
    """Mecha, cordão ou fio: vários cones em sequência, calculados só perto de onde passam."""
    def f(p):
        pts = [np.asarray(q, dtype=np.float32) for q in pontos]
        folga = max(raios) + 0.05
        lo = np.min(pts, axis=0) - folga
        hi = np.max(pts, axis=0) + folga
        perto = np.all((p > lo) & (p < hi), axis=1)
        d = np.full(len(p), 1.0, dtype=np.float32)
        # Longe da mecha basta uma distância aproximada que não corte a união.
        fora = ~perto
        d[fora] = np.linalg.norm(np.maximum(np.maximum(lo - p[fora], p[fora] - hi), 0), axis=1) + 0.05
        q = p[perto]
        if len(q):
            m = np.full(len(q), 1.0, dtype=np.float32)
            for i in range(len(pts) - 1):
                m = une(m, cone(q, pts[i], pts[i + 1], raios[i], raios[i + 1], achata), k)
            d[perto] = m
        return d
    return f


# ------------------------------------------------------------------ malha
def malha(f, lo, hi, passo=0.008, tris=2500, oclusao=None):
    """Superfície do campo `f` na caixa `lo..hi`, com normais do próprio campo e sombra de contato por vértice."""
    lo, hi = np.asarray(lo, float), np.asarray(hi, float)
    n = np.ceil((hi - lo) / passo).astype(int) + 1
    eixos = [lo[i] + np.arange(n[i]) * passo for i in range(3)]
    g = np.stack(np.meshgrid(*eixos, indexing="ij"), -1).reshape(-1, 3).astype(np.float32)
    d = np.concatenate([f(x) for x in np.array_split(g, max(1, len(g) // 400000))]).reshape(n)
    v, t, _, _ = marching_cubes(d, 0.0, spacing=(passo,) * 3)
    v = (v + lo).astype(np.float32)
    t = t[:, ::-1].astype(np.int32) if _invertida(v, t, f) else t.astype(np.int32)
    if len(t) > tris:
        v, t = fast_simplification.simplify(v, t, target_reduction=1 - tris / len(t), agg=3)
        v, t = v.astype(np.float32), t.astype(np.int32)
    for _ in range(2):  # volta para a superfície depois de simplificar
        v = v - normais(f, v) * np.clip(f(v), -0.01, 0.01)[:, None]
    nn = normais(f, v)
    campo = oclusao or f
    ao = np.ones(len(v), dtype=np.float32)
    for dist, peso in ((0.02, 0.9), (0.05, 0.8), (0.1, 0.55)):
        ao -= peso * np.clip(dist - campo(v + nn * dist), 0, dist) / dist * 0.5
    return {"v": v, "n": nn, "t": t, "ao": np.clip(ao, 0.25, 1)}


def normais(f, v, e=0.004):
    g = np.stack([f(v + V(*a)) - f(v - V(*a)) for a in ((e, 0, 0), (0, e, 0), (0, 0, e))], 1)
    return (g / (np.linalg.norm(g, axis=1, keepdims=True) + 1e-9)).astype(np.float32)


def _invertida(v, t, f):
    a, b, c = v[t[:, 0]], v[t[:, 1]], v[t[:, 2]]
    face = np.cross(b - a, c - a)
    k = np.linspace(0, len(t) - 1, min(len(t), 400)).astype(int)
    return float(np.sum(face[k] * normais(f, ((a + b + c) / 3)[k]))) < 0


# ------------------------------------------------------------------ ossos
GROSSURA = {"tronco": 0.135, "quadril": 0.11, "coxa": 0.065, "canela": 0.055, "pe": 0.05, "cabeca": 0.2}


def pesos(v, ossos, nomes, permitidos, suave=0.035):
    """Até 4 ossos por vértice, pela distância ao segmento de cada osso."""
    ids = [nomes.index(n) for n in permitidos]
    ds = []
    for n in permitidos:
        a, b = V(*ossos[n][0]), V(*ossos[n][1])
        ab = b - a
        t = np.clip(((v - a) @ ab) / max(float(ab @ ab), 1e-9), 0, 1)
        # Cada osso tem a grossura do corpo em volta dele: sem isso o braço puxa a barra da blusa.
        ds.append(np.linalg.norm(v - a - np.outer(t, ab), axis=1) - GROSSURA.get(n.rstrip("ED"), 0.04))
    ds = np.stack(ds, 1)
    w = np.exp(-(ds - ds.min(1, keepdims=True)) / suave * 1.6)
    # Braço só puxa o que está do ombro para fora: peito, gola e lapela ficam com o tronco.
    if "tronco" in permitidos:
        t = np.clip((np.abs(v[:, 0]) - 0.1) / 0.06, 0, 1)
        for i, n in enumerate(permitidos):
            if "braco" in n or n.startswith("mao"):
                w[:, i] *= t * t * (3 - 2 * t)
    while w.shape[1] < 4:
        w = np.concatenate([w, np.zeros((len(v), 1))], 1)
        ids.append(0)
    ordem = np.argsort(-w, 1)[:, :4]
    w4 = np.take_along_axis(w, ordem, 1)
    w4[w4 < 0.02] = 0
    w4 /= w4.sum(1, keepdims=True)
    return np.array(ids)[ordem].astype(np.uint8), w4.astype(np.float32)


# ------------------------------------------------------------------ arquivo
def gravar_glb(caminho, pecas, extras):
    """GLB com uma malha por peça. Posição em 16 bits e normal em 8 bits (KHR_mesh_quantization)."""
    bin_, vistas, acessos, malhas, nos = bytearray(), [], [], [], []

    def junta(arr, alvo, comp, tipo, normal=False, limites=None):
        while len(bin_) % 4:
            bin_.append(0)
        dados = arr.tobytes()
        passo = arr.shape[1] * arr.itemsize if arr.ndim > 1 else 0
        vista = {"buffer": 0, "byteOffset": len(bin_), "byteLength": len(dados), "target": alvo}
        if alvo == 34962:
            vista["byteStride"] = passo
        vistas.append(vista)
        bin_.extend(dados)
        a = {"bufferView": len(vistas) - 1, "componentType": comp, "count": len(arr), "type": tipo}
        if normal:
            a["normalized"] = True
        if limites:
            a["min"], a["max"] = limites
        acessos.append(a)
        return len(acessos) - 1

    for nome, m in pecas.items():
        v = m["v"]
        centro = (v.max(0) + v.min(0)) / 2
        meia = float(np.abs(v - centro).max()) * 1.0001
        q = np.round((v - centro) / meia * 32767).astype(np.int16)
        q4 = np.concatenate([q, np.zeros((len(q), 1), np.int16)], 1)
        n4 = np.concatenate([np.round(m["n"] * 127).astype(np.int8), np.zeros((len(q), 1), np.int8)], 1)
        cor = np.round(np.repeat(m["ao"][:, None], 4, 1) * 255).astype(np.uint8)
        cor[:, 3] = 255
        at = {
            "POSITION": junta(q4, 34962, 5122, "VEC3", True, ([float(x) / 32767 for x in q.min(0)], [float(x) / 32767 for x in q.max(0)])),
            "NORMAL": junta(n4, 34962, 5120, "VEC3", True),
            "COLOR_0": junta(cor, 34962, 5121, "VEC4", True),
        }
        if "uv" in m:
            at["TEXCOORD_0"] = junta(m["uv"].astype(np.float32), 34962, 5126, "VEC2")
        if "s" in m:  # de que material é cada vértice (móveis)
            at["_SLOT"] = junta(np.repeat(m["s"][:, None], 4, 1).astype(np.uint8), 34962, 5121, "VEC4")
        if "j" in m:
            at["JOINTS_0"] = junta(m["j"], 34962, 5121, "VEC4")
            w = np.round(m["w"] * 255).astype(np.int32)
            w[:, 0] += 255 - w.sum(1)
            at["WEIGHTS_0"] = junta(w.astype(np.uint8), 34962, 5121, "VEC4", True)
        tipo = (np.uint16, 5123) if len(v) < 65535 else (np.uint32, 5125)
        idx = junta(m["t"].reshape(-1).astype(tipo[0]), 34963, tipo[1], "SCALAR")
        malhas.append({"name": nome, "primitives": [{"attributes": at, "indices": idx}]})
        nos.append({"name": nome, "mesh": len(malhas) - 1, "translation": [float(x) for x in centro], "scale": [meia] * 3})
    doc = {
        "asset": {"version": "2.0", "generator": "arte/escritorio"},
        "extensionsUsed": ["KHR_mesh_quantization"],
        "extensionsRequired": ["KHR_mesh_quantization"],
        "scene": 0,
        "scenes": [{"nodes": list(range(len(nos))), "extras": extras}],
        "nodes": nos, "meshes": malhas, "accessors": acessos, "bufferViews": vistas,
        "buffers": [{"byteLength": len(bin_)}],
    }
    j = json.dumps(doc, separators=(",", ":")).encode()
    j += b" " * (-len(j) % 4)
    bin_ += b"\0" * (-len(bin_) % 4)
    abrir = (lambda: gzip.GzipFile(caminho, "wb", 9, mtime=0)) if caminho.endswith(".gz") else (lambda: open(caminho, "wb"))
    with abrir() as s:
        s.write(struct.pack("<4sII", b"glTF", 2, 28 + len(j) + len(bin_)))
        s.write(struct.pack("<I4s", len(j), b"JSON") + j)
        s.write(struct.pack("<I4s", len(bin_), b"BIN\0") + bytes(bin_))
