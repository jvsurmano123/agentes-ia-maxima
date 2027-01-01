"""Móveis e objetos do Escritório 3D. Uso: python moveis.py saida.glb

Medidas em metros, `y` para cima, e a frente de cada móvel aponta para `+z` (quem senta numa mesa fica em
`-z`). Cada vértice guarda de que material é (`_SLOT`); a cor de cada material é escolhida no navegador,
conforme o tema. `tinta` é a cor que muda de peça para peça (a do setor, por exemplo).
"""
import sys

import numpy as np

from esculpir import V, caixa as sd_caixa, elipsoide, gravar_glb, malha, rotacao, tira, tubo as sd_tubo, une

SLOTS = [
    "madeira", "madeiraEscura", "metal", "metalEscuro", "preto", "plastico", "tecido", "tecidoClaro", "tinta", "branco", "papel",
    "vaso", "terra", "folha", "folhaClara", "folhaEscura", "tela", "ledAzul", "ledRoxo", "ledVerde", "ledTinta", "ledQuente", "vermelho", "amarelo",
    "azul", "verde", "laranja", "papelao", "fita", "agua", "cafe", "tecla", "movel", "movelClaro", "cinza", "rosa", "couro",
]


def eixos(rx=0.0, ry=0.0, rz=0.0):
    return rotacao(rx, ry, rz)


class Movel:
    def __init__(self):
        self.v, self.n, self.t, self.s, self.uv, self.total = [], [], [], [], [], 0
        self.base = (np.eye(3, dtype=np.float32), V(0, 0, 0))

    def em(self, pos=(0, 0, 0), ry=0.0, rx=0.0, rz=0.0):
        """As próximas peças saem nesta posição."""
        self.base = (eixos(rx, ry, rz), V(*pos))
        return self

    def por(self, v, n, t, slot, pos=(0, 0, 0), rot=(0, 0, 0), uv=None):
        r, (b, c) = eixos(*rot), self.base
        v = (np.asarray(v, np.float32) @ r.T + V(*pos)) @ b.T + c
        n = (np.asarray(n, np.float32) @ r.T) @ b.T
        self.v.append(v)
        self.n.append(n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9))
        self.t.append(np.asarray(t, np.int32) + self.total)
        self.s.append(np.full(len(v), SLOTS.index(slot), np.uint8))
        self.uv.append(np.zeros((len(v), 2), np.float32) if uv is None else np.asarray(uv, np.float32))
        self.total += len(v)
        return self

    # ------------------------------------------------------------ formas
    def caixa(self, w, h, d, slot, pos=(0, 0, 0), rot=(0, 0, 0), r=0.012, seg=2):
        """Caixa com as quinas arredondadas: é a quina que pega luz e tira a cara de bloco."""
        r = min(r, w / 2.02, h / 2.02, d / 2.02)
        fino = min(w, h, d)
        if r < 0.0025 or fino < 0.0155:  # ninguém vê a quina de uma tecla: caixa simples
            vs, ns, ts = [], [], []
            for k, (e, s) in enumerate((e, s) for e in range(3) for s in (-1, 1)):
                a, b = (e + 1) % 3, (e + 2) % 3
                for i, j in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                    p = [0, 0, 0]
                    p[e], p[a], p[b] = s, i, j
                    vs.append((p[0] * w / 2, p[1] * h / 2, p[2] * d / 2))
                    ns.append([s if q == e else 0 for q in range(3)])
                ts += [(k * 4, k * 4 + 1, k * 4 + 2), (k * 4, k * 4 + 2, k * 4 + 3)]
            return self.por(vs, ns, ts, slot, pos, rot)
        if fino < 0.1:
            seg = 1
        m = V(w / 2 - r, h / 2 - r, d / 2 - r)
        vs, ns, ts, k = [], [], [], 0
        passos = np.tan(np.linspace(0, np.pi / 4, seg + 1))
        # Cada face é uma grade: o miolo plano e uma faixa que dobra até 45 graus em cada lado.
        g = np.concatenate([-passos[::-1], passos])
        centro = np.concatenate([-np.ones(seg + 1), np.ones(seg + 1)])
        for eixo in range(3):
            a, b = (eixo + 1) % 3, (eixo + 2) % 3
            for s in (-1, 1):
                G, H = np.meshgrid(np.arange(len(g)), np.arange(len(g)), indexing="ij")
                n = np.zeros((*G.shape, 3), np.float32)
                n[..., eixo], n[..., a], n[..., b] = s, g[G], g[H]
                n /= np.linalg.norm(n, axis=-1, keepdims=True)
                c = np.zeros_like(n)
                c[..., eixo], c[..., a], c[..., b] = s * m[eixo], centro[G] * m[a], centro[H] * m[b]
                vs.append((c + n * r).reshape(-1, 3))
                ns.append(n.reshape(-1, 3))
                q = len(g)
                i, j = np.meshgrid(np.arange(q - 1), np.arange(q - 1), indexing="ij")
                p0 = (i * q + j).ravel() + k
                p1, p2, p3 = p0 + q, p0 + q + 1, p0 + 1
                t = np.concatenate([np.stack([p0, p1, p2], 1), np.stack([p0, p2, p3], 1)])
                ts.append(t if s > 0 else t[:, ::-1])
                k += q * q
        return self.por(np.concatenate(vs), np.concatenate(ns), np.concatenate(ts), slot, pos, rot)

    def torno(self, perfil, slot, pos=(0, 0, 0), rot=(0, 0, 0), lados=24, arco=None, duro=0.6):
        """Gira um perfil [(raio, altura), ...] em volta de `y`. Quina forte fica marcada."""
        pf = np.array(perfil, np.float32)
        d = np.diff(pf, axis=0)
        nn = np.stack([d[:, 1], -d[:, 0]], 1)
        nn /= np.maximum(np.linalg.norm(nn, axis=1, keepdims=True), 1e-9)
        linhas = []
        for i in range(len(d)):
            ini = nn[i] if i == 0 or nn[i] @ nn[i - 1] < duro else nn[i] + nn[i - 1]
            fim = nn[i] if i == len(d) - 1 or nn[i] @ nn[i + 1] < duro else nn[i] + nn[i + 1]
            linhas += [(pf[i], ini), (pf[i + 1], fim)]
        a = np.linspace(0, 2 * np.pi, lados + 1) if arco is None else np.linspace(arco[0], arco[1], lados + 1)
        v, n, t = [], [], []
        for p, q in linhas:
            q = q / max(np.linalg.norm(q), 1e-9)
            v.append(np.stack([np.sin(a) * p[0], np.full_like(a, p[1]), np.cos(a) * p[0]], 1))
            n.append(np.stack([np.sin(a) * q[0], np.full_like(a, q[1]), np.cos(a) * q[0]], 1))
        m = lados + 1
        for k in range(0, len(linhas), 2):
            i = np.arange(lados)
            p0, p1 = k * m + i, (k + 1) * m + i
            t += [np.stack([p0, p0 + 1, p1 + 1], 1), np.stack([p0, p1 + 1, p1], 1)]
        return self.por(np.concatenate(v), np.concatenate(n), np.concatenate(t), slot, pos, rot)

    def cilindro(self, r, h, slot, pos=(0, 0, 0), rot=(0, 0, 0), topo=None, q=0.006, lados=20):
        t = r if topo is None else topo
        q = min(q, r * 0.45, t * 0.45, h * 0.45)
        return self.torno([(0, -h / 2), (r - q, -h / 2), (r, -h / 2 + q), (t, h / 2 - q), (t - q, h / 2), (0, h / 2)], slot, pos, rot, lados, duro=0.3)

    def esfera(self, r, slot, pos=(0, 0, 0), rot=(0, 0, 0), escala=(1, 1, 1), det=12):
        a = np.linspace(-np.pi / 2, np.pi / 2, det // 2 + 2)
        antes = len(self.v)
        self.torno([(np.cos(x), np.sin(x)) for x in a], slot, (0, 0, 0), (0, 0, 0), det, duro=-1)
        # refaz com a escala: o torno só sabe girar
        b, c = self.base
        v = (self.v.pop() - c) @ b
        n = (self.n.pop() - 0) @ b
        t = self.t.pop() - (self.total - len(v))
        s = self.s.pop()
        self.uv.pop()
        self.total -= len(v)
        assert len(self.v) == antes
        e = V(*escala) * r
        return self.por(v * e, n / V(*escala), t, SLOTS[int(s[0])], pos, rot)

    def cano(self, pontos, r, slot, lados=8, suave=6, fecha=True):
        """Tubo fino por uma curva suave: cabo, alça, pé de metal."""
        p = np.array(pontos, np.float32)
        if suave and len(p) > 2:
            e = np.concatenate([[2 * p[0] - p[1]], p, [2 * p[-1] - p[-2]]])
            s = []
            for i in range(1, len(e) - 2):
                for u in np.linspace(0, 1, suave, endpoint=False):
                    a, b, c, d = e[i - 1 : i + 3]
                    s.append(0.5 * (2 * b + (c - a) * u + (2 * a - 5 * b + 4 * c - d) * u * u + (3 * b - a - 3 * c + d) * u**3))
            p = np.array([*s, p[-1]], np.float32)
        tg = np.gradient(p, axis=0)
        tg /= np.maximum(np.linalg.norm(tg, axis=1, keepdims=True), 1e-9)
        u = np.cross(tg[0], [0, 1, 0] if abs(tg[0][1]) < 0.9 else [1, 0, 0])
        v, n = [], []
        a = np.linspace(0, 2 * np.pi, lados, endpoint=False)
        for i in range(len(p)):
            u = u - tg[i] * (u @ tg[i])
            u /= np.linalg.norm(u)
            w = np.cross(tg[i], u)
            d = np.cos(a)[:, None] * u + np.sin(a)[:, None] * w
            v.append(p[i] + d * r)
            n.append(d)
        t = []
        for i in range(len(p) - 1):
            for k in range(lados):
                q, z = i * lados + k, i * lados + (k + 1) % lados
                t += [(q, z, z + lados), (q, z + lados, q + lados)]
        if fecha:
            for i, s in ((0, -1), (len(p) - 1, 1)):
                v.append(np.repeat(p[i][None], lados, 0))
                n.append(np.repeat((tg[i] * s)[None], lados, 0))
                for k in range(1, lados - 1):
                    q = [i * lados, i * lados + k, i * lados + k + 1]
                    t.append(q if s > 0 else q[::-1])
        return self.por(np.concatenate(v), np.concatenate(n), t, slot)

    def plano(self, w, h, slot, pos=(0, 0, 0), rot=(0, 0, 0), uv=(0, 0, 1, 1)):
        """Retângulo virado para `+z`: telas e adesivos."""
        v = [(-w / 2, -h / 2, 0), (w / 2, -h / 2, 0), (w / 2, h / 2, 0), (-w / 2, h / 2, 0)]
        a, b, c, d = uv
        return self.por(v, [(0, 0, 1)] * 4, [(0, 1, 2), (0, 2, 3)], slot, pos, rot, [(a, b), (c, b), (c, d), (a, d)])

    def esculpida(self, f, lo, hi, slot, passo=0.014, tris=900, pos=(0, 0, 0), rot=(0, 0, 0)):
        m = malha(f, lo, hi, passo, tris)
        return self.por(m["v"], m["n"], m["t"], slot, pos, rot)

    def folha(self, comp, larg, slot, pos, ry, rx, curva=0.5, seg=5, dobra=0.18):
        """Folha com nervura no meio e a ponta caindo."""
        v, n, t = [], [], []
        for i in range(seg + 1):
            u = i / seg
            w = larg * np.sin(np.pi * min(1, u * 0.94 + 0.04)) ** 0.75 * (1 - 0.25 * u)
            a = curva * u
            z, y = comp * u * np.cos(a * 0.6), -comp * u * np.sin(a * 0.6) * u
            for k, x in enumerate((-w / 2, 0, w / 2)):
                v.append((x, y + (0 if k == 1 else dobra * w), z))
                n.append((np.sign(x) * -0.35, 1, a * 0.6))
        for i in range(seg):
            for k in range(2):
                q = i * 3 + k
                t += [(q, q + 3, q + 4), (q, q + 4, q + 1)]
        return self.por(v, n, t, slot, pos, (-rx, ry, 0))

    def pronta(self):
        v, n, t = np.concatenate(self.v), np.concatenate(self.n), np.concatenate(self.t)
        # Sentido dos triângulos sempre de acordo com a normal.
        f = np.cross(v[t[:, 1]] - v[t[:, 0]], v[t[:, 2]] - v[t[:, 0]])
        vira = (f * n[t].sum(1)).sum(1) < 0
        t[vira] = t[vira][:, ::-1]
        area = np.linalg.norm(f, axis=1) > 1e-10
        # Base dos móveis um pouco mais escura: contato com o chão mesmo sem oclusão na tela.
        ao = np.clip(0.72 + v[:, 1] * 0.9, 0.72, 1).astype(np.float32)
        r = {"v": v.astype(np.float32), "n": n.astype(np.float32), "t": t[area], "s": np.concatenate(self.s), "ao": ao}
        uv = np.concatenate(self.uv)
        if uv.any():
            r["uv"] = uv
        return r


# ---------------------------------------------------------------- mesas
ALT = 0.68


def _monitor(m, x, z, ry, w=0.56, h=0.335, y=ALT + 0.33):
    c, s = np.cos(ry), np.sin(ry)
    frente = lambda a, b: (x + a * c + b * s, z - a * s + b * c)  # noqa: E731
    px, pz = frente(0, 0)
    m.caixa(w, h, 0.018, "preto", (px, y, pz), (0, ry, 0), 0.008)
    px, pz = frente(0, -0.016)
    m.caixa(w * 0.62, h * 0.6, 0.03, "plastico", (px, y, pz), (0, ry, 0), 0.014)
    px, pz = frente(0, -0.05)
    m.caixa(0.045, 0.05, 0.06, "metalEscuro", (px, y, pz), (0, ry, 0), 0.01)
    return px, pz


def _telas(m):
    """Só as telas dos dois monitores, para acender e trocar de conteúdo à parte."""
    for i, s in enumerate((-1, 1)):
        ry = np.pi + s * 0.24
        x, z = s * 0.295, 0.17
        m.plano(0.54, 0.315, "tela", (x + np.sin(ry) * 0.0105, ALT + 0.332, z + np.cos(ry) * 0.0105), (0, ry, 0), (i * 0.5, 0, i * 0.5 + 0.5, 1))


def _posto(m, w, gabinete=True):
    """Tudo que fica em cima do tampo e na mão de quem trabalha."""
    for s in (-1, 1):
        px, pz = _monitor(m, s * 0.295, 0.17, np.pi + s * 0.24)
        m.cano([(px, ALT + 0.33, pz), (px - s * 0.05, ALT + 0.27, 0.275), (s * 0.05, ALT + 0.26, 0.285), (s * 0.02, ALT + 0.2, 0.285)], 0.013, "metalEscuro", 8, 5)
    m.cilindro(0.02, 0.26, "metalEscuro", (0, ALT + 0.14, 0.285))
    m.caixa(0.13, 0.016, 0.09, "metalEscuro", (0, ALT + 0.03, 0.29), r=0.006)
    m.caixa(0.34, 0.016, 0.022, "metalEscuro", (-0.28, ALT + 0.512, 0.155), (0, np.pi - 0.24, 0), 0.006)  # luz do monitor
    m.caixa(0.3, 0.004, 0.012, "ledQuente", (-0.278, ALT + 0.502, 0.15), (0, np.pi - 0.24, 0), 0)
    m.caixa(0.84, 0.005, 0.31, "tecido", (-0.06, ALT + 0.025, -0.22), r=0.002)  # tapete de mesa
    # Teclado: base, luz por baixo e teclas de verdade
    m.caixa(0.43, 0.004, 0.158, "ledTinta", (0, ALT + 0.0305, -0.25), r=0)
    m.caixa(0.42, 0.018, 0.148, "preto", (0, ALT + 0.041, -0.25), (0.05, 0, 0), 0.006)
    for l in range(5):
        x = -0.2
        fila = [1.0] * 14
        if l == 3:
            fila = [1.6, *[1.0] * 11, 1.4]
        if l == 4:
            fila = [1.4, 1.1, 1.1, 6.0, 1.1, 1.1, 1.0, 1.2]
        u = 0.4 / sum(fila)
        for i, c in enumerate(fila):
            m.caixa(c * u - 0.004, 0.01, 0.022, "tinta" if (l, i) in ((0, 0), (2, 13)) else "tecla", (x + c * u / 2, ALT + 0.054 + (2 - l) * -0.0013, -0.305 + 0.0275 * (4 - l)), (0.05, 0, 0), 0.0024, 1)
            x += c * u
    m.esfera(0.033, "preto", (-0.3, ALT + 0.034, -0.25), escala=(1, 0.62, 1.7), det=14)
    m.caixa(0.005, 0.01, 0.018, "ledTinta", (-0.3, ALT + 0.0545, -0.225), r=0.002)
    if gabinete:
        gabinete_pc(m, -w / 2 + 0.24, 0.25, 0.06)


def gabinete_pc(m, x, y, z):
    """Computador com lateral de vidro e ventoinhas acesas, virado para quem olha o escritório."""
    m.caixa(0.2, 0.42, 0.42, "preto", (x, y, z), r=0.014)
    m.caixa(0.006, 0.36, 0.36, "tecla", (x - 0.1, y, z), r=0.002)
    for s in (1, -1):
        for k in (-1, 0, 1):
            m.torno([(0.05, 0), (0.056, 0.003), (0.05, 0.006)], "ledTinta", (x, y + k * 0.125, z + s * 0.21), (s * np.pi / 2, 0, 0), 22)
            m.torno([(0.0, 0.002), (0.046, 0.002)], "plastico", (x, y + k * 0.125, z + s * 0.211), (s * np.pi / 2, 0, 0), 12)
            m.cilindro(0.014, 0.008, "ledTinta", (x, y + k * 0.125, z + s * 0.212), (s * np.pi / 2, 0, 0), lados=12)
    for k in range(3):
        m.caixa(0.1, 0.004, 0.02, "metalEscuro", (x, y + 0.213, z - 0.08 + k * 0.07), r=0)


def mesa(m, w=1.52, d=0.78):
    m.caixa(w, 0.04, d, "madeira", (0, ALT, 0), r=0.012, seg=3)
    for s in (-1, 1):  # pés em quadro de metal
        x = s * (w / 2 - 0.05)
        for z in (-d / 2 + 0.07, d / 2 - 0.07):
            m.caixa(0.045, ALT - 0.05, 0.045, "metalEscuro", (x, (ALT - 0.03) / 2, z), r=0.008)
            m.cilindro(0.026, 0.02, "preto", (x, 0.01, z), lados=12)
        m.caixa(0.045, 0.045, d - 0.14, "metalEscuro", (x, ALT - 0.045, 0), r=0.008)
    m.caixa(w - 0.14, 0.045, 0.04, "metalEscuro", (0, ALT - 0.045, d / 2 - 0.1), r=0.008)
    m.caixa(w * 0.5, 0.05, 0.14, "metalEscuro", (0, ALT - 0.1, d / 2 - 0.16), r=0.012)  # calha de cabos
    m.cano([(0.02, ALT + 0.03, 0.3), (0.12, ALT + 0.03, 0.34), (0.2, ALT - 0.06, 0.33), (0.1, ALT - 0.12, 0.25)], 0.006, "preto", 6)
    m.cano([(-w / 2 + 0.3, ALT - 0.12, 0.25), (-w / 2 + 0.34, 0.5, 0.27), (-w / 2 + 0.26, 0.4, 0.22)], 0.006, "preto", 6)
    # Gaveteiro com rodinhas
    gx = w / 2 - 0.29
    m.caixa(0.36, 0.46, 0.5, "movel", (gx, 0.29, 0.06), r=0.014)
    for k in range(3):
        m.caixa(0.335, 0.136, 0.018, "movelClaro", (gx, 0.135 + k * 0.148, -0.195), r=0.006)
        m.caixa(0.12, 0.012, 0.014, "metal", (gx, 0.175 + k * 0.148, -0.208), r=0.005)
    for a in (-0.13, 0.13):
        for b in (-0.17, 0.25):
            m.esfera(0.026, "preto", (gx + a, 0.03, b + 0.02), det=10)
    _posto(m, w)


def divisoria(m, w=1.5):
    """Painel de tecido entre mesas que ficam de frente."""
    m.caixa(w, 0.36, 0.034, "tinta", (0, ALT + 0.2, 0), r=0.015, seg=3)
    m.caixa(w + 0.012, 0.02, 0.04, "metalEscuro", (0, ALT + 0.03, 0), r=0.006)
    for x in (-w / 2 + 0.2, w / 2 - 0.2):
        m.caixa(0.04, 0.07, 0.05, "metalEscuro", (x, ALT + 0.02, 0), r=0.008)
    for i, (x, slot) in enumerate(((-0.52, "amarelo"), (-0.44, "rosa"), (0.5, "papel"), (0.58, "azul"))):
        for s in (-1, 1):
            m.caixa(0.058, 0.058, 0.003, slot, (x * s, ALT + 0.24 + 0.03 * (i % 2), s * 0.0185), (0, 0, 0.12 * (i - 1.5)), 0)


def mesa_diretor(m, w=1.9, d=0.78):
    m.caixa(w, 0.05, d, "madeiraEscura", (0, ALT - 0.004, 0), r=0.014, seg=3)
    m.caixa(w - 0.1, 0.5, 0.03, "madeiraEscura", (0, 0.38, d / 2 - 0.12), r=0.008)
    for k in range(13):
        m.caixa(0.05, 0.47, 0.022, "madeiraEscura", (-w / 2 + 0.17 + k * (w - 0.34) / 12, 0.38, d / 2 - 0.097), r=0.008)
    m.caixa(w - 0.16, 0.014, 0.012, "ledTinta", (0, 0.115, d / 2 - 0.1), r=0)
    for s in (-1, 1):
        m.caixa(0.05, ALT - 0.03, d - 0.08, "metalEscuro", (s * (w / 2 - 0.055), (ALT - 0.03) / 2, 0), r=0.01)
    gx = w / 2 - 0.31
    m.caixa(0.4, 0.52, 0.56, "movel", (gx, 0.34, 0.0), r=0.012)
    for k in range(3):
        m.caixa(0.375, 0.155, 0.018, "movelClaro", (gx, 0.165 + k * 0.168, -0.285), r=0.006)
        m.caixa(0.14, 0.012, 0.014, "metal", (gx, 0.21 + k * 0.168, -0.3), r=0.005)
    _posto(m, w)
    # placa de mesa
    m.caixa(0.26, 0.06, 0.05, "madeiraEscura", (-0.66, ALT + 0.05, 0.27), (-0.5, 0, 0), 0.01)
    m.caixa(0.2, 0.036, 0.004, "metal", (-0.66, ALT + 0.057, 0.298), (-0.5, 0, 0), 0)


def mesa_max(m):
    """Bancada curva do comando: tampo em arco, frente ripada e luz na base."""
    r, a = 1.62, 0.98
    m.em((0, 0, -1.2))
    m.torno([(0.8, ALT - 0.025), (r, ALT - 0.025), (r + 0.012, ALT), (r, ALT + 0.025), (0.8, ALT + 0.025), (0.788, ALT), (0.8, ALT - 0.025)], "madeira", arco=(-a, a), lados=40)
    m.torno([(r - 0.1, 0.1), (r - 0.085, 0.1), (r - 0.085, ALT - 0.03), (r - 0.1, ALT - 0.03)], "movel", arco=(-a + 0.02, a - 0.02), lados=40)
    for t in np.linspace(-a + 0.05, a - 0.05, 37):
        m.caixa(0.05, 0.5, 0.024, "madeiraEscura", (np.sin(t) * (r - 0.075), 0.38, np.cos(t) * (r - 0.075)), (0, t, 0), 0.009)
    m.torno([(r - 0.07, 0.07), (r - 0.06, 0.07), (r - 0.06, 0.09), (r - 0.07, 0.09)], "ledTinta", arco=(-a + 0.02, a - 0.02), lados=40)
    m.torno([(r + 0.013, ALT - 0.035), (r + 0.016, ALT - 0.03), (r + 0.01, ALT - 0.026)], "ledTinta", arco=(-a + 0.01, a - 0.01), lados=40)
    for t in (-a + 0.03, a - 0.03):
        m.caixa(0.04, ALT - 0.03, 0.56, "movel", (np.sin(t) * 1.3, (ALT - 0.03) / 2, np.cos(t) * 1.3), (0, t, 0), 0.01)
    m.em()
    _posto(m, 2.6, gabinete=False)
    for s in (-1, 1):  # terceiro e quarto monitores, abrindo o arco
        _monitor(m, s * 0.86, 0.0, np.pi + s * 0.62, 0.56, 0.335)
        m.cilindro(0.02, 0.2, "metalEscuro", (s * 0.89, ALT + 0.12, 0.04))
        m.cilindro(0.09, 0.016, "metalEscuro", (s * 0.89, ALT + 0.03, 0.04))


def telas(m):
    _telas(m)


def telas_max(m):
    _telas(m)
    for i, s in enumerate((-1, 1)):
        ry = np.pi + s * 0.62
        m.plano(0.54, 0.315, "tela", (s * 0.86 + np.sin(ry) * 0.0105, ALT + 0.332, np.cos(ry) * 0.0105), (0, ry, 0), (i * 0.5, 0, i * 0.5 + 0.5, 1))


def cadeira(m):
    """Cadeira de escritório: encosto de tela, apoio de cabeça, braços e base de cinco pontas."""
    m.esculpida(lambda p: tira(elipsoide(p, (0, 0, 0.02), (0.262, 0.072, 0.262)), elipsoide(p, (0, 0.16, 0.0), (0.24, 0.13, 0.3)), 0.03), (-0.28, -0.09, -0.26), (0.28, 0.09, 0.3), "tinta", 0.015, 900, (0, 0.415, 0))
    m.caixa(0.34, 0.03, 0.32, "preto", (0, 0.352, 0), r=0.014)

    def arco(h, prof=0.055):
        return lambda x: -0.235 - 0.09 * (h - 0.5) + prof * (x / 0.22) ** 2

    def encosto(p):
        z = p[:, 2] - arco(p[:, 1])(p[:, 0])
        larg = 0.2 + 0.03 * np.sin((p[:, 1] - 0.48) * 6)
        d = np.maximum(np.abs(z) - 0.008, np.maximum(np.abs(p[:, 0]) - larg, np.abs(p[:, 1] - 0.74) - 0.235))
        return d - 0.008

    m.esculpida(encosto, (-0.28, 0.45, -0.36), (0.28, 1.02, -0.12), "tecido", 0.011, 900)
    moldura = [(0, 0.492), (0.16, 0.495), (0.212, 0.56), (0.232, 0.72), (0.215, 0.9), (0.15, 0.985), (0, 0.99)]
    for s in (-1, 1):
        m.cano([(s * x, y, arco(y)(x)) for x, y in moldura], 0.0125, "preto", 8, 5)
    for y in np.linspace(0.57, 0.92, 6):  # costura horizontal da tela
        m.cano([(x, y, arco(y)(x) + 0.012) for x in (-0.19, -0.1, 0, 0.1, 0.19)], 0.0035, "plastico", 5, 3)
    m.cano([(0, 0.36, -0.14), (0, 0.4, -0.29), (0, 0.55, -0.3), (0, 0.8, -0.3)], 0.02, "preto", 8)
    m.esculpida(lambda p: elipsoide(p, (0, 0.61, -0.215), (0.15, 0.05, 0.03)), (-0.17, 0.55, -0.26), (0.17, 0.67, -0.17), "tinta", 0.01, 260)
    for s in (-1, 1):
        m.cano([(s * 0.13, 0.36, -0.03), (s * 0.27, 0.37, -0.04), (s * 0.29, 0.45, -0.04), (s * 0.29, 0.55, -0.04)], 0.014, "preto", 8)
        m.caixa(0.065, 0.028, 0.23, "plastico", (s * 0.29, 0.565, 0.0), r=0.013, seg=3)
    m.cilindro(0.03, 0.14, "metal", (0, 0.285, 0))
    m.cilindro(0.045, 0.06, "preto", (0, 0.2, 0))
    for i in range(5):
        a = i / 5 * 2 * np.pi + 0.3
        s, c = np.sin(a), np.cos(a)
        m.cano([(s * 0.03, 0.17, c * 0.03), (s * 0.15, 0.135, c * 0.15), (s * 0.27, 0.085, c * 0.27)], 0.017, "metalEscuro", 7, 4)
        for k in (-1, 1):
            m.cilindro(0.032, 0.018, "preto", (s * 0.27 + c * 0.014 * k, 0.033, c * 0.27 - s * 0.014 * k), (0, a + np.pi / 2, np.pi / 2), lados=14)


# ---------------------------------------------------------------- objetos de mesa (origem no tampo)
def caneca(m):
    m.torno([(0, 0), (0.033, 0), (0.037, 0.005), (0.039, 0.085), (0.035, 0.087), (0.033, 0.074), (0, 0.074)], "tinta", lados=20, duro=0.3)
    m.torno([(0.0, 0.076), (0.033, 0.076)], "cafe", lados=16)
    m.cano([(0.036, 0.068, 0), (0.066, 0.064, 0), (0.066, 0.026, 0), (0.035, 0.02, 0)], 0.0065, "tinta", 7)


def livros(m):
    y = 0
    for w, h, d, slot, ry in ((0.2, 0.034, 0.27, "azul", 0.1), (0.19, 0.028, 0.255, "laranja", -0.12), (0.17, 0.03, 0.24, "verde", 0.2)):
        m.caixa(w, h, d, slot, (0, y + h / 2, 0), (0, ry, 0), 0.004)
        m.caixa(w - 0.006, h - 0.009, d - 0.006, "papel", (0.007, y + h / 2, 0), (0, ry, 0), 0)
        y += h


def papeis(m):
    for i in range(4):
        m.caixa(0.2, 0.004, 0.28, "papel", (0.006 * i, 0.003 + 0.005 * i, 0), (0, 0.12 * np.sin(i * 2.1), 0), 0)
    for k in range(7):
        m.caixa(0.13 - 0.03 * (k % 3), 0.0012, 0.006, "cinza", (0.0 - 0.008 * (k % 3), 0.0215, 0.09 - k * 0.026), (0, 0.0, 0), 0)
    m.cano([(0.12, 0.012, -0.08), (0.14, 0.012, 0.08)], 0.005, "azul", 6, 0)


def luminaria(m):
    m.cilindro(0.065, 0.018, "preto", (0, 0.009, 0), q=0.006)
    m.cano([(0, 0.015, 0), (0.0, 0.18, 0.03), (0, 0.3, 0.0)], 0.0075, "metal", 7, 0)
    m.cano([(0, 0.3, 0), (0.0, 0.41, -0.15)], 0.0075, "metal", 7, 0)
    m.esfera(0.014, "preto", (0, 0.3, 0))
    m.torno([(0.018, 0.06), (0.028, 0.055), (0.07, 0.0), (0.066, 0.0), (0.02, 0.05)], "tinta", (0, 0.37, -0.165), (-0.25, 0, 0), 20, duro=0.2)
    m.torno([(0, 0.008), (0.058, 0.008)], "ledQuente", (0, 0.37, -0.165), (-0.25, 0, 0), 16)


def planta_mesa(m):
    m.torno([(0, 0), (0.042, 0), (0.046, 0.006), (0.056, 0.08), (0.05, 0.08), (0.047, 0.066), (0, 0.066)], "vaso", lados=20, duro=0.3)
    m.torno([(0, 0.067), (0.048, 0.067)], "terra", lados=14)
    for i in range(16):
        a = i * 2.4
        m.folha(0.13 - 0.03 * (i % 3), 0.045, ("folha", "folhaClara", "folhaEscura")[i % 3], (np.sin(a) * 0.012, 0.068, np.cos(a) * 0.012), a, 1.25 - 0.055 * i, 1.1, 4)


def canetas(m):
    m.torno([(0, 0), (0.036, 0), (0.038, 0.005), (0.038, 0.095), (0.034, 0.095), (0.034, 0.01)], "metalEscuro", lados=18, duro=0.3)
    for i, slot in enumerate(("amarelo", "vermelho", "azul", "verde")):
        a = i * 1.6
        m.cano([(np.sin(a) * 0.01, 0.02, np.cos(a) * 0.01), (np.sin(a) * 0.032, 0.15 + 0.012 * i, np.cos(a) * 0.032)], 0.0048, slot, 6, 0)


def bonequinho(m):
    """Brinquedo de vinil em cima da mesa."""
    m.cilindro(0.04, 0.012, "preto", (0, 0.006, 0))
    m.esfera(0.03, "tinta", (0, 0.05, 0), escala=(1, 1.15, 0.85))
    m.esfera(0.046, "branco", (0, 0.115, 0), escala=(1, 0.9, 0.95), det=18)
    m.esfera(0.034, "preto", (0, 0.113, 0.018), escala=(1, 0.72, 0.9), det=16)
    for s in (-1, 1):
        m.esfera(0.007, "ledAzul", (s * 0.013, 0.114, 0.047), escala=(0.7, 1.2, 0.5), det=8)
        m.esfera(0.013, "branco", (s * 0.033, 0.055, 0.005), escala=(0.8, 1.5, 0.8), det=8)
        m.esfera(0.014, "preto", (s * 0.014, 0.02, 0.004), escala=(1, 0.8, 1.3), det=8)


def notebook(m):
    m.caixa(0.32, 0.014, 0.22, "metal", (0, 0.008, 0), r=0.006)
    m.caixa(0.27, 0.002, 0.1, "tecla", (0, 0.0155, -0.03 + 0.05), r=0)
    m.caixa(0.32, 0.21, 0.01, "metal", (0, 0.11, -0.15), (-0.28, 0, 0), 0.005)
    m.plano(0.295, 0.185, "tela", (0, 0.112, -0.1435), (-0.28, 0, 0), (0, 0, 0.5, 1))


def projecao(m):
    """Folha de luz em cima dos terminais da sala de Cálculo."""
    m.plano(0.98, 0.58, "tela", uv=(0, 0, 0.5, 1))


def suporte_fone(m):
    m.cilindro(0.045, 0.012, "preto", (0, 0.006, 0))
    m.cilindro(0.008, 0.2, "metalEscuro", (0, 0.1, 0))
    m.cano([(-0.075, 0.13, 0), (-0.07, 0.2, 0), (0, 0.235, 0), (0.07, 0.2, 0), (0.075, 0.13, 0)], 0.01, "tinta", 8)
    for s in (-1, 1):
        m.cilindro(0.036, 0.03, "preto", (s * 0.066, 0.115, 0), (0, 0, np.pi / 2), q=0.01)


# ---------------------------------------------------------------- dados
def rack(m, w=0.9, h=2.02, d=0.9):
    m.caixa(w, 0.06, d, "preto", (0, 0.03, 0), r=0.012)
    m.caixa(w, 0.05, d, "preto", (0, h - 0.025, 0), r=0.012)
    for sx in (-1, 1):
        m.caixa(0.025, h - 0.08, d - 0.02, "metalEscuro", (sx * (w / 2 - 0.013), h / 2, 0), r=0.006)
        m.caixa(0.05, h - 0.1, 0.05, "preto", (sx * (w / 2 - 0.028), h / 2, d / 2 - 0.025), r=0.01)
        m.caixa(0.012, h - 0.2, 0.012, "ledAzul", (sx * (w / 2 - 0.066), h / 2, d / 2 - 0.02), r=0)
    m.caixa(w - 0.1, h - 0.12, 0.02, "preto", (0, h / 2, -d / 2 + 0.02), r=0)
    sorte = np.random.default_rng(7)
    y = 0.13
    while y < h - 0.16:
        alto = float(sorte.choice([0.062, 0.062, 0.1, 0.138]))
        yc = y + alto / 2
        m.caixa(w - 0.15, alto - 0.01, d - 0.16, "metalEscuro", (0, yc, -0.02), r=0.005)
        tipo = sorte.integers(3)
        z = d / 2 - 0.098
        if alto > 0.09 and tipo:
            for k in range(8):  # gavetas de disco
                m.caixa(0.074, alto - 0.028, 0.012, "plastico", (-0.27 + k * 0.078, yc, z), r=0.004)
                m.caixa(0.008, 0.008, 0.006, "ledVerde" if sorte.random() < 0.75 else "ledAzul", (-0.243 + k * 0.078, yc + alto / 2 - 0.026, z + 0.007), r=0)
        else:
            for k in range(12):
                if sorte.random() < 0.8:
                    m.caixa(0.03, 0.016, 0.008, "ledAzul" if sorte.random() < 0.62 else "ledRoxo", (-0.27 + k * 0.042, yc, z), r=0)
            m.caixa(0.05, 0.02, 0.01, "metal", (0.3, yc, z), r=0.004)
        for s in (-1, 1):
            m.caixa(0.012, alto - 0.022, 0.02, "metal", (s * (w / 2 - 0.095), yc, z), r=0.004)
        y += alto
    for k in range(4):  # cabos saindo por cima
        x = -0.24 + k * 0.16
        m.cano([(x, h - 0.03, -0.2), (x, h + 0.09, -0.22), (x + 0.03, h + 0.14, -0.36), (x + 0.03, h + 0.14, -0.5)], 0.014, ("ledAzul", "preto", "ledRoxo", "preto")[k], 7, 4)


def eletrocalha(m):
    """Um metro de bandeja de cabos por cima dos racks."""
    for s in (-1, 1):
        m.caixa(1.0, 0.05, 0.012, "metalEscuro", (0, 0, s * 0.15), r=0.003)
    for k in range(6):
        m.caixa(0.014, 0.012, 0.3, "metalEscuro", (-0.42 + k * 0.168, -0.02, 0), r=0.003)
    for k, slot in enumerate(("preto", "azul", "preto", "cinza")):
        z = -0.09 + k * 0.06
        m.cano([(-0.5, 0.0, z), (-0.2, 0.012, z + 0.012), (0.2, 0.0, z - 0.01), (0.5, 0.0, z)], 0.017, slot, 6, 4, fecha=False)


def console(m, w=1.1):
    """Terminal em pé, com tampo inclinado. A tela fica por conta de quem usa."""
    m.caixa(w, 0.06, 0.5, "preto", (0, 0.03, 0), r=0.014)
    m.caixa(w - 0.06, 0.78, 0.42, "movel", (0, 0.44, 0), r=0.03, seg=3)
    m.caixa(w - 0.2, 0.55, 0.012, "movelClaro", (0, 0.43, 0.212), r=0.01)
    m.caixa(w - 0.06, 0.016, 0.014, "ledTinta", (0, 0.09, 0.215), r=0)
    m.caixa(w, 0.05, 0.56, "preto", (0, 0.86, 0.0), (0.12, 0, 0), 0.016, 3)
    m.caixa(w - 0.06, 0.006, 0.014, "ledTinta", (0, 0.853, 0.262), (0.12, 0, 0), 0)
    for k in range(3):
        m.cilindro(0.02, 0.016, ("vermelho", "amarelo", "verde")[k], (w / 2 - 0.12 - k * 0.06, 0.875, 0.16), (0.12, 0, 0))
    m.caixa(0.36, 0.012, 0.12, "tecla", (-0.1, 0.883, 0.14), (0.12, 0, 0), 0.005)


# ---------------------------------------------------------------- reunião, café e estar
def mesa_reuniao(m, w=3.4, d=1.5):
    def tampo(p):
        q = np.abs(p[:, [0, 2]]) - V(w / 2 - 0.45, d / 2 - 0.45)[:2]
        f = np.linalg.norm(np.maximum(q, 0), axis=1) + np.minimum(q.max(1), 0) - 0.45
        return np.maximum(f, np.abs(p[:, 1]) - 0.016) - 0.012

    m.esculpida(tampo, (-w / 2 - 0.05, -0.05, -d / 2 - 0.05), (w / 2 + 0.05, 0.05, d / 2 + 0.05), "madeiraEscura", 0.022, 1500, (0, 0.69, 0))
    for s in (-1, 1):
        m.caixa(0.1, 0.62, 0.7, "metalEscuro", (s * 1.0, 0.34, 0), r=0.02)
        m.caixa(0.34, 0.03, 0.95, "metalEscuro", (s * 1.0, 0.02, 0), r=0.012)
    m.caixa(1.1, 0.008, 0.16, "preto", (0, 0.722, 0), r=0.003)
    m.torno([(0, 0), (0.07, 0), (0.075, 0.012), (0.045, 0.034), (0, 0.036)], "preto", (0, 0.725, 0), lados=20)
    m.torno([(0.05, 0.034), (0.055, 0.032), (0.05, 0.03)], "ledVerde", (0, 0.725, 0), lados=20)


def _armario(m, w, h, d, portas, slot="movel"):
    m.caixa(w, h - 0.08, d, slot, (0, h / 2 + 0.03, 0), r=0.012)
    m.caixa(w - 0.06, 0.08, d - 0.08, "preto", (0, 0.04, -0.02), r=0)
    u = (w - 0.04) / portas
    for i in range(portas):
        x = -w / 2 + 0.02 + u * (i + 0.5)
        m.caixa(u - 0.014, h - 0.12, 0.02, "movelClaro", (x, h / 2 + 0.03, d / 2 + 0.006), r=0.006)
        m.caixa(0.014, 0.16, 0.016, "metal", (x + (u / 2 - 0.05) * (1 if i % 2 else -1) * -1, h * 0.62, d / 2 + 0.022), r=0.006)


def balcao_cafe(m, w=5.0, d=0.72):
    _armario(m, w, 0.87, d, 8)
    m.caixa(w + 0.06, 0.045, d + 0.07, "madeira", (0, 0.905, 0.01), r=0.014, seg=3)
    m.caixa(w, 0.5, 0.02, "cinza", (0, 1.18, -d / 2 + 0.012), r=0)
    for l in range(4):  # azulejo
        for c in range(25):
            m.caixa(w / 25 - 0.008, 0.115, 0.012, "branco", (-w / 2 + (c + 0.5) * w / 25, 0.99 + l * 0.123, -d / 2 + 0.024), r=0.004, seg=1)
    # Máquina de espresso
    m.em((-1.75, 0.93, -0.02))
    m.caixa(0.62, 0.06, 0.48, "metal", (0, 0.03, 0), r=0.014)
    m.caixa(0.6, 0.36, 0.26, "vermelho", (0, 0.22, -0.1), r=0.03, seg=3)
    m.caixa(0.62, 0.13, 0.46, "vermelho", (0, 0.4, 0), r=0.035, seg=3)
    m.caixa(0.5, 0.05, 0.02, "metal", (0, 0.4, 0.23), r=0.006)
    for s in (-1, 1):
        m.cilindro(0.04, 0.05, "metal", (s * 0.14, 0.315, 0.13))
        m.cano([(s * 0.14, 0.295, 0.14), (s * 0.14, 0.285, 0.28)], 0.013, "preto", 8, 0)
        m.torno([(0, 0), (0.025, 0), (0.034, 0.05), (0.03, 0.05), (0, 0.04)], "branco", (s * 0.14, 0.066, 0.13), lados=14)
        m.cilindro(0.018, 0.02, "amarelo", (s * 0.2, 0.4, 0.245), (np.pi / 2, 0, 0))
    for k in range(5):
        m.torno([(0, 0), (0.025, 0), (0.034, 0.05), (0.03, 0.05), (0, 0.04)], "branco", (-0.2 + k * 0.1, 0.466, -0.03), lados=12)
    m.cano([(0.29, 0.33, 0.12), (0.33, 0.28, 0.2), (0.31, 0.14, 0.22)], 0.007, "metal", 6)
    # Moedor
    m.em((-1.18, 0.93, -0.06))
    m.caixa(0.17, 0.24, 0.22, "preto", (0, 0.12, 0), r=0.02)
    m.torno([(0.05, 0.24), (0.095, 0.4), (0.09, 0.41), (0, 0.41)], "cafe", lados=18, duro=0.2)
    m.cilindro(0.096, 0.02, "preto", (0, 0.42, 0))
    # Xícaras, pia, doces
    m.em((0, 0.93, 0))
    for i, slot in enumerate(("branco", "amarelo", "verde", "azul", "laranja")):
        m.torno([(0, 0), (0.034, 0), (0.038, 0.005), (0.042, 0.085), (0.037, 0.085), (0, 0.07)], slot, (-0.78 + i * 0.12, 0, 0.1 - 0.05 * (i % 2)), lados=16)
    m.caixa(0.56, 0.012, 0.4, "metal", (0.35, 0.003, 0.02), r=0.004)
    m.caixa(0.46, 0.004, 0.3, "metalEscuro", (0.35, 0.011, 0.02), r=0)
    m.cano([(0.35, 0, -0.19), (0.35, 0.26, -0.19), (0.35, 0.3, -0.1), (0.35, 0.22, -0.03)], 0.014, "metal", 8)
    m.torno([(0, 0), (0.15, 0), (0.16, 0.012), (0.15, 0.015), (0, 0.015)], "madeira", (1.15, 0.0, 0.05), lados=24)
    for i in range(6):
        a = i * 1.05
        m.esfera(0.042, "laranja" if i % 2 else "madeiraEscura", (1.15 + np.sin(a) * 0.08, 0.04, 0.05 + np.cos(a) * 0.08), escala=(1.2, 0.7, 0.85), det=10)
    m.torno([(0, 0), (0.17, 0), (0.17, 0.15), (0.12, 0.21), (0, 0.22)], "agua", (1.15, 0.016, 0.05), lados=24, duro=0.2)
    m.caixa(0.42, 0.3, 0.32, "metalEscuro", (2.0, 0.15, -0.06), r=0.02)  # micro-ondas
    m.caixa(0.28, 0.22, 0.01, "preto", (1.95, 0.155, 0.103), r=0.01)
    m.caixa(0.05, 0.03, 0.006, "ledVerde", (2.15, 0.23, 0.102), r=0)
    m.em()
    for y in (1.62, 1.98):  # prateleiras com potes
        m.caixa(3.1, 0.035, 0.26, "madeira", (0.35, y, -d / 2 + 0.14), r=0.008)
        m.caixa(3.0, 0.008, 0.012, "ledQuente", (0.35, y - 0.021, -d / 2 + 0.24), r=0)
        for i in range(13):
            x = -1.05 + i * 0.232
            k = (i * 7 + int(y * 10)) % 5
            if k < 3:
                m.torno([(0, 0), (0.05, 0), (0.055, 0.01), (0.055, 0.12), (0.045, 0.135), (0, 0.135)], ("papelao", "branco", "verde")[k], (x, y + 0.018, -d / 2 + 0.14), lados=14, duro=0.3)
                m.cilindro(0.048, 0.022, "madeiraEscura", (x, y + 0.163, -d / 2 + 0.14), lados=14)
            elif k == 3:
                for j in range(3):
                    m.torno([(0, 0), (0.05, 0), (0.06, 0.03), (0, 0.03)], "branco", (x, y + 0.018 + j * 0.03, -d / 2 + 0.14), lados=14)


def mesa_cafe(m):
    m.torno([(0, 0.655), (0.52, 0.655), (0.535, 0.668), (0.52, 0.69), (0, 0.69)], "madeira", lados=36, duro=0.3)
    m.cilindro(0.035, 0.64, "metalEscuro", (0, 0.335, 0))
    m.torno([(0, 0), (0.28, 0), (0.28, 0.014), (0.05, 0.04), (0.035, 0.06)], "metalEscuro", lados=28, duro=0.3)
    for i, a in enumerate((0.4, 2.5, 4.5)):
        x, z = np.cos(a) * 0.74, np.sin(a) * 0.74
        m.torno([(0, 0.4), (0.17, 0.4), (0.185, 0.415), (0.185, 0.445), (0.165, 0.465), (0, 0.468)], "tinta", (x, 0, z), lados=24, duro=0.2)
        for k in range(4):
            b = a + 0.5 + k * np.pi / 2
            m.cano([(x + np.cos(b) * 0.1, 0.41, z + np.sin(b) * 0.1), (x + np.cos(b) * 0.17, 0.01, z + np.sin(b) * 0.17)], 0.012, "madeiraEscura", 7, 0)
    m.em((0.2, 0.69, 0.12))
    m.torno([(0, 0), (0.07, 0.0), (0.085, 0.01), (0.0, 0.008)], "branco", lados=20)
    m.torno([(0, 0.008), (0.03, 0.008), (0.042, 0.06), (0.037, 0.06), (0, 0.05)], "branco", lados=18)
    m.torno([(0, 0.052), (0.037, 0.052)], "cafe", lados=14)
    m.em((-0.18, 0.69, -0.1))
    m.torno([(0, 0), (0.1, 0.0), (0.125, 0.014), (0.0, 0.01)], "branco", lados=24)
    m.esculpida(sd_tubo([(-0.065, 0.03, 0.03), (-0.035, 0.035, -0.012), (0.035, 0.035, -0.012), (0.065, 0.03, 0.03)], [0.012, 0.03, 0.03, 0.012]), (-0.1, -0.01, -0.06), (0.1, 0.08, 0.06), "laranja", 0.007, 260)
    m.em()


def sofa(m, w=2.1):
    """Sofá de canto baixo, com almofadas macias."""
    m.caixa(w, 0.16, 0.82, "tecido", (0, 0.2, 0), r=0.05, seg=4)
    u = (w - 0.36) / 2
    for s in (-1, 1):
        m.esculpida(lambda p: sd_caixa(p, (0, 0, 0), (u / 2 - 0.012, 0.08, 0.33), 0.06) - 0.012 * np.exp(-(p[:, 0] ** 2 * 9 + p[:, 2] ** 2 * 9)), (-u / 2 - 0.03, -0.12, -0.37), (u / 2 + 0.03, 0.12, 0.37), "tinta", 0.024, 420, (s * u / 2, 0.35, 0.05))
        m.esculpida(lambda p: sd_caixa(p, (0, 0, 0), (u / 2 - 0.016, 0.19, 0.075), 0.065) - 0.014 * np.exp(-(p[:, 0] ** 2 * 9 + p[:, 1] ** 2 * 14)), (-u / 2 - 0.03, -0.23, -0.12), (u / 2 + 0.03, 0.23, 0.12), "tinta", 0.022, 420, (s * u / 2, 0.6, -0.24), (-0.16, 0, 0))
        m.caixa(0.17, 0.42, 0.82, "tecido", (s * (w / 2 - 0.085), 0.35, 0), r=0.07, seg=4)
        for z in (-0.32, 0.32):
            m.cilindro(0.022, 0.12, "madeiraEscura", (s * (w / 2 - 0.12), 0.06, z), topo=0.03)
    m.caixa(w, 0.55, 0.15, "tecido", (0, 0.45, -0.36), r=0.06, seg=4)
    m.esculpida(lambda p: sd_caixa(p, (0, 0, 0), (0.17, 0.17, 0.03), 0.03) - 0.04 * np.exp(-(p[:, 0] ** 2 + p[:, 1] ** 2) * 30), (-0.22, -0.22, -0.11), (0.22, 0.22, 0.11), "amarelo", 0.018, 320, (-0.62, 0.6, -0.08), (-0.25, 0.25, 0.2))


def puff(m):
    def f(p):
        d = une(elipsoide(p, (0, 0.2, 0.03), (0.46, 0.22, 0.45)), elipsoide(p, (0, 0.42, -0.17), (0.34, 0.27, 0.25)), 0.16)
        d = une(d, elipsoide(p, (0, 0.67, -0.2), (0.05, 0.05, 0.05)), 0.07)
        a = np.arctan2(p[:, 0], p[:, 2] + 0.05)
        return np.maximum(d + 0.005 * np.cos(a * 6) + 0.006 * np.sin(p[:, 1] * 24 + 2 * np.sin(a * 2)), 0.005 - p[:, 1])

    m.esculpida(f, (-0.52, -0.02, -0.5), (0.52, 0.78, 0.55), "tinta", 0.02, 1500)


def mesa_centro(m):
    m.torno([(0, 0.3), (0.34, 0.3), (0.355, 0.315), (0.34, 0.335), (0, 0.335)], "madeira", lados=32, duro=0.3)
    for k in range(3):
        a = k * 2.094
        m.cano([(np.sin(a) * 0.2, 0.31, np.cos(a) * 0.2), (np.sin(a) * 0.3, 0.01, np.cos(a) * 0.3)], 0.016, "madeiraEscura", 8, 0)
    m.em((0.08, 0.335, 0.05))
    for y, ry, slot in ((0.01, 0.2, "azul"), (0.022, -0.25, "rosa")):
        m.caixa(0.2, 0.011, 0.27, slot, (0, y - 0.004, 0), (0, ry, 0), 0.002)
    m.em((-0.14, 0.335, -0.06))
    planta_mesa(m)
    m.em()


def arcade(m):
    w = 0.7
    perfil = [(0.0, 0.36), (0.9, 0.36), (1.02, 0.42), (1.08, 0.1), (1.62, -0.06), (1.68, 0.2), (1.92, 0.2), (1.95, -0.36), (0.0, -0.36)]
    for s in (-1, 1):  # laterais recortadas
        p = np.array([(s * w / 2, y, z) for y, z in perfil], np.float32)
        for lado in (-1, 1):
            v = p + V(lado * 0.016, 0, 0)
            c = np.array([[s * w / 2 + lado * 0.016, 0.9, -0.15]], np.float32)
            t = [(len(p), i, (i + 1) % len(p)) for i in range(len(p))]
            m.por(np.concatenate([v, c]), [(lado, 0, 0)] * (len(p) + 1), t, "tinta")
        m.cano([*[(s * w / 2, y, z) for y, z in perfil], (s * w / 2, *perfil[0])], 0.018, "ledTinta", 6, 0)
    m.caixa(w - 0.03, 0.88, 0.66, "preto", (0, 0.45, 0.0), r=0.01)
    m.caixa(w - 0.03, 1.0, 0.25, "preto", (0, 1.4, -0.22), r=0.01)
    m.caixa(w - 0.03, 0.05, 0.42, "metalEscuro", (0, 0.96, 0.2), (0.2, 0, 0), 0.012)
    m.caixa(w - 0.03, 0.24, 0.5, "tinta", (0, 1.8, -0.07), r=0.015)
    m.caixa(w - 0.1, 0.17, 0.012, "ledQuente", (0, 1.8, 0.185), r=0.006)
    m.caixa(0.3, 0.07, 0.012, "vermelho", (0, 1.8, 0.193), r=0.02)
    for x in (-0.2, 0.06):
        m.cilindro(0.008, 0.08, "metal", (x, 1.03, 0.17))
        m.esfera(0.026, "vermelho", (x, 1.08, 0.17))
        for k in range(3):
            m.cilindro(0.017, 0.02, ("amarelo", "verde", "azul")[k], (x + 0.07 + k * 0.045, 0.985 - 0.005 * (k % 2), 0.2 - 0.03 * (k % 2)), (0.2, 0, 0), lados=12)
    m.caixa(0.2, 0.26, 0.02, "metalEscuro", (0, 0.45, 0.335), r=0.01)
    for s in (-1, 1):
        m.caixa(0.05, 0.07, 0.012, "ledQuente", (s * 0.045, 0.5, 0.348), r=0.006)
    m.plano(w - 0.12, 0.46, "tela", (0, 1.34, 0.012), (-0.28, 0, 0), (0, 0, 0.5, 1))


def maquina(m):
    """Máquina de lanches e bebidas."""
    w, h, d = 0.95, 1.9, 0.8
    m.caixa(w, h, d, "tinta", (0, h / 2 + 0.03, 0), r=0.03, seg=3)
    m.caixa(w - 0.06, 0.05, d - 0.06, "preto", (0, 0.02, 0), r=0)
    m.caixa(0.62, 1.36, 0.02, "preto", (-0.12, 1.1, d / 2 - 0.002), r=0.012)
    for l in range(5):
        y = 0.53 + l * 0.262
        m.caixa(0.57, 0.012, 0.03, "metal", (-0.12, y, d / 2 + 0.012), r=0.003)
        m.caixa(0.57, 0.006, 0.006, "ledQuente", (-0.12, y + 0.235, d / 2 + 0.012), r=0)
        for c in range(6):
            slot = ("vermelho", "amarelo", "azul", "verde", "laranja", "rosa")[(c * 2 + l) % 6]
            x = -0.355 + c * 0.094
            if l < 3:
                m.cilindro(0.031, 0.13, slot, (x, y + 0.072, d / 2 + 0.014), lados=12)
                m.cilindro(0.026, 0.012, "metal", (x, y + 0.142, d / 2 + 0.014), lados=12)
            else:
                m.caixa(0.075, 0.14, 0.03, slot, (x, y + 0.078, d / 2 + 0.018), r=0.014)
    m.caixa(0.2, 0.62, 0.02, "metalEscuro", (0.335, 1.3, d / 2 + 0.004), r=0.012)
    m.caixa(0.15, 0.1, 0.008, "ledAzul", (0.335, 1.5, d / 2 + 0.014), r=0.006)
    for i in range(9):
        m.caixa(0.036, 0.036, 0.012, "branco", (0.285 + (i % 3) * 0.05, 1.37 - (i // 3) * 0.05, d / 2 + 0.014), r=0.006)
    m.caixa(0.56, 0.17, 0.02, "preto", (-0.12, 0.28, d / 2 + 0.002), r=0.014)
    m.caixa(0.5, 0.03, 0.02, "metal", (-0.12, 0.35, d / 2 + 0.014), r=0.008)


def bebedouro(m):
    m.caixa(0.36, 0.98, 0.36, "branco", (0, 0.5, 0), r=0.035, seg=3)
    m.caixa(0.27, 0.24, 0.02, "cinza", (0, 0.78, 0.175), r=0.014)
    for s, slot in ((-1, "azul"), (1, "vermelho")):
        m.caixa(0.035, 0.05, 0.06, slot, (s * 0.06, 0.84, 0.2), r=0.01)
    m.caixa(0.2, 0.014, 0.1, "metal", (0, 0.68, 0.215), r=0.005)
    m.torno([(0.05, 0.98), (0.07, 1.02), (0.155, 1.07), (0.16, 1.14), (0.152, 1.17), (0.16, 1.2), (0.152, 1.24), (0.16, 1.28), (0.155, 1.38), (0.1, 1.43), (0, 1.435)], "agua", lados=28, duro=0.2)
    m.cilindro(0.033, 0.3, "branco", (0.22, 0.75, 0), topo=0.036, lados=14)


# ---------------------------------------------------------------- recepção e WhatsApp
def balcao_recepcao(m, w=3.6):
    r, a = w * 0.62, 0.88
    m.em((0, 0, -w * 0.49))
    m.torno([(r - 0.05, 0.05), (r, 0.05), (r, 0.98), (r - 0.05, 0.98)], "movel", arco=(-a, a), lados=48)
    for t in np.linspace(-a + 0.02, a - 0.02, 61):
        m.caixa(0.042, 0.78, 0.024, "madeira", (np.sin(t) * (r + 0.01), 0.54, np.cos(t) * (r + 0.01)), (0, t, 0), 0.009)
    for y, e in ((0.1, 0.02), (0.955, 0.03)):
        m.torno([(r + e, y), (r + e + 0.008, y + 0.012), (r + e, y + 0.024)], "ledTinta", arco=(-a, a), lados=48)
    m.torno([(r - 0.3, 0.985), (r + 0.06, 0.985), (r + 0.075, 1.0), (r + 0.06, 1.03), (r - 0.3, 1.03), (r - 0.3, 0.985)], "branco", arco=(-a - 0.02, a + 0.02), lados=48, duro=0.3)
    m.torno([(r - 0.62, 0.7), (r - 0.05, 0.7), (r - 0.05, 0.735), (r - 0.62, 0.735), (r - 0.62, 0.7)], "madeira", arco=(-a + 0.05, a - 0.05), lados=40)
    for s in (-1, 1):
        t = s * (a - 0.01)
        m.caixa(0.05, 0.93, 0.6, "movel", (np.sin(t) * (r - 0.3), 0.51, np.cos(t) * (r - 0.3)), (0, t, 0), 0.012)
    m.em()
    _monitor(m, -0.75, 0.05, np.pi + 0.3, 0.5, 0.3, 1.02)
    m.cilindro(0.016, 0.16, "metalEscuro", (-0.76, 0.82, 0.1))
    m.em((0.85, 1.03, 0.22))
    m.caixa(0.2, 0.05, 0.16, "preto", (0, 0.03, 0), (0.15, 0, 0), 0.016)  # telefone
    m.cano([(-0.09, 0.08, -0.06), (-0.09, 0.1, 0), (-0.09, 0.08, 0.07)], 0.017, "preto", 8)
    m.em((0.1, 1.03, 0.28))
    planta_mesa(m)
    m.em()


def totem(m):
    """Celular gigante: por aqui entram e saem as mensagens do WhatsApp."""
    m.torno([(0, 0), (0.42, 0), (0.43, 0.02), (0.4, 0.05), (0, 0.055)], "metalEscuro", lados=36, duro=0.3)
    m.torno([(0.36, 0.055), (0.38, 0.06), (0.36, 0.065)], "ledVerde", lados=36)
    m.caixa(0.82, 1.66, 0.1, "preto", (0, 0.9, 0), r=0.05, seg=4)
    m.caixa(0.845, 1.685, 0.06, "metal", (0, 0.9, 0), r=0.03, seg=4)
    m.caixa(0.16, 0.022, 0.006, "plastico", (0, 1.675, 0.051), r=0.01)
    m.plano(0.74, 1.5, "tela", (0, 0.89, 0.0515), (0, 0, 0), (0, 0, 1, 1))


# ---------------------------------------------------------------- decoração
def _vaso(m, r=0.2, h=0.36, slot="vaso"):
    m.torno([(0, 0), (r * 0.72, 0), (r * 0.78, 0.015), (r, h - 0.02), (r + 0.012, h), (r - 0.012, h + 0.004), (r - 0.03, h - 0.05), (0, h - 0.05)], slot, lados=28, duro=0.3)
    m.torno([(0, h - 0.048), (r - 0.025, h - 0.048)], "terra", lados=20)


def planta_folhagem(m):
    _vaso(m)
    sorte = np.random.default_rng(3)
    for i in range(20):
        a, u = i * 2.4, i / 19
        alto = 0.42 + u * 0.7
        x, z = np.sin(a) * 0.17 * (1 - u * 0.5), np.cos(a) * 0.17 * (1 - u * 0.5)
        m.cano([(np.sin(a) * 0.02, 0.32, np.cos(a) * 0.02), (x * 0.4, 0.32 + (alto - 0.32) * 0.6, z * 0.4), (x, alto, z)], 0.008, "folhaEscura", 5, 3, fecha=False)
        m.folha(0.34 + 0.08 * sorte.random() - 0.1 * u, 0.2 - 0.05 * u, ("folha", "folhaClara", "folhaEscura")[i % 3], (x, alto, z), a + 0.3 * sorte.random(), 0.35 + 0.9 * u, 1.2, 6)


def planta_espada(m):
    _vaso(m, 0.18, 0.34, "branco")
    for i in range(13):
        a = i * 2.4
        d = 0.03 + 0.08 * (i / 13)
        m.folha(0.95 - 0.045 * i, 0.085, ("folhaEscura", "folha")[i % 2], (np.sin(a) * d, 0.29, np.cos(a) * d), a, 1.48 - 0.02 * i, 0.2, 6, 0.3)


def planta_arvore(m):
    _vaso(m, 0.22, 0.4, "papelao")
    sorte = np.random.default_rng(11)
    for s in (-1, 1):
        m.cano([(s * 0.025, 0.34, 0), (-s * 0.03, 0.62, 0.02), (s * 0.03, 0.9, -0.01), (s * 0.06, 1.15, 0.01)], 0.02, "madeiraEscura", 8)
    for i in range(46):
        a, b = i * 2.4, np.arccos(1 - 1.7 * (i + 0.5) / 46)
        x, y, z = 0.2 * np.sin(b) * np.sin(a), 1.25 + 0.24 * np.cos(b), 0.2 * np.sin(b) * np.cos(a)
        m.folha(0.2 + 0.07 * sorte.random(), 0.11, ("folha", "folhaClara", "folhaEscura")[i % 3], (x, y, z), a, 1.0 - b * 0.62, 1.3, 4)


def estante(m, w=1.5, h=1.18, d=0.34):
    for s in (-1, 1):
        m.caixa(0.035, h, d, "madeira", (s * (w / 2 - 0.018), h / 2, 0), r=0.006)
    m.caixa(0.03, h - 0.04, d - 0.01, "madeira", (0, h / 2, 0), r=0.004)
    for k in range(4):
        m.caixa(w, 0.032, d, "madeira", (0, 0.03 + k * (h - 0.05) / 3, 0), r=0.006)
    m.caixa(w - 0.03, h - 0.04, 0.014, "madeiraEscura", (0, h / 2, -d / 2 + 0.012), r=0)
    sorte = np.random.default_rng(5)
    cores = ("azul", "vermelho", "amarelo", "verde", "laranja", "branco", "cinza", "rosa")
    vao = (h - 0.05) / 3
    for k in range(3):
        y = 0.047 + k * vao
        for lado in (-1, 1):
            x0 = -w / 2 + 0.05 if lado < 0 else 0.03
            if (k + (lado > 0)) % 2 == 0:
                x = x0
                while x < x0 + 0.5:
                    e, a = 0.022 + 0.022 * sorte.random(), 0.2 + 0.09 * sorte.random()
                    m.caixa(e, a, 0.2, cores[sorte.integers(8)], (x + e / 2, y + a / 2, 0.02), r=0.003, seg=1)
                    x += e + 0.002
                m.esfera(0.05, "tinta", (x + 0.07, y + 0.05, 0.02))
            else:
                m.caixa(0.26, 0.2, 0.24, "papelao", (x0 + 0.17, y + 0.1, 0), r=0.008)
                m.caixa(0.09, 0.03, 0.006, "papel", (x0 + 0.17, y + 0.13, 0.122), r=0)
                m.caixa(0.2, 0.14, 0.22, "tinta", (x0 + 0.47, y + 0.07, 0), r=0.01)
    m.em((-w / 2 + 0.22, h - 0.005, 0))
    planta_mesa(m)
    m.em((0.1, h - 0.005, 0.02))
    bonequinho(m)
    m.em((w / 2 - 0.24, h - 0.005, 0), 0.4)
    livros(m)
    m.em()


def quadro_pe(m, w=1.35):
    """Quadro branco com rodinhas."""
    m.caixa(w, 0.85, 0.03, "branco", (0, 1.2, 0), r=0.01)
    for s in (-1, 1):
        m.caixa(0.03, 0.9, 0.045, "metal", (s * w / 2, 1.2, 0), r=0.01)
        m.caixa(0.035, 0.85, 0.035, "metal", (s * (w / 2 - 0.02), 0.45, 0), r=0.008)
        m.caixa(0.04, 0.035, 0.5, "metal", (s * (w / 2 - 0.02), 0.07, 0), r=0.01)
        for z in (-0.22, 0.22):
            m.esfera(0.03, "preto", (s * (w / 2 - 0.02), 0.03, z), det=10)
    for y in (0.775, 1.625):
        m.caixa(w + 0.03, 0.03, 0.045, "metal", (0, y, 0), r=0.01)
    m.caixa(0.5, 0.016, 0.06, "metal", (0, 0.795, 0.045), r=0.005)
    for s in (1, -1):  # fluxo desenhado dos dois lados
        z = s * 0.0165
        nos = ((-0.42, 1.43, "azul"), (-0.02, 1.43, "verde"), (0.4, 1.43, "laranja"), (-0.02, 1.13, "rosa"), (0.4, 1.13, "azul"))
        for x, y, slot in nos:
            m.caixa(0.22, 0.13, 0.003, slot, (x * s, y, z), r=0)
            m.caixa(0.15, 0.012, 0.005, "branco", (x * s, y + 0.02, z), r=0)
            m.caixa(0.1, 0.012, 0.005, "branco", (x * s, y - 0.02, z), r=0)
        for (x, y), (a, b) in (((-0.22, 1.43), (0.2, 0.01)), ((0.19, 1.43), (0.18, 0.01)), ((-0.02, 1.28), (0.01, 0.16)), ((0.19, 1.13), (0.18, 0.01))):
            m.caixa(a, b, 0.003, "cinza", (x * s, y, z), r=0)
        for k in range(5):
            m.caixa(0.24 - 0.04 * (k % 3), 0.012, 0.003, "cinza", ((-0.44 - 0.02 * (k % 3)) * s, 1.2 - k * 0.05, z), r=0)


def carrinho(m):
    """Carrinho de carga com caixas."""
    m.caixa(0.62, 0.04, 0.95, "metalEscuro", (0, 0.17, 0), r=0.014)
    for a in (-0.24, 0.24):
        for b in (-0.36, 0.36):
            m.cilindro(0.06, 0.035, "preto", (a, 0.06, b), (0, 0, np.pi / 2), q=0.012, lados=18)
            m.caixa(0.05, 0.06, 0.05, "metal", (a, 0.13, b), r=0.008)
    m.cano([(-0.26, 0.18, -0.45), (-0.26, 0.9, -0.5), (0, 0.95, -0.505), (0.26, 0.9, -0.5), (0.26, 0.18, -0.45)], 0.016, "laranja", 8)
    for w, h, d, x, y, z, ry in ((0.5, 0.34, 0.4, 0, 0.36, -0.2, 0.05), (0.42, 0.28, 0.36, -0.03, 0.33, 0.22, -0.1), (0.36, 0.26, 0.32, 0.03, 0.66, -0.18, 0.25)):
        caixa_papelao(m, w, h, d, (x, y, z), ry)


def caixa_papelao(m, w=0.44, h=0.34, d=0.36, pos=(0, 0.17, 0), ry=0.0):
    m.caixa(w, h, d, "papelao", pos, (0, ry, 0), 0.008)
    c, s = np.cos(ry), np.sin(ry)
    m.caixa(0.055, h + 0.004, d + 0.004, "fita", pos, (0, ry, 0), 0.006)
    m.caixa(0.13, 0.08, 0.004, "papel", (pos[0] + c * w * 0.27 + s * (d / 2 + 0.001), pos[1] + h * 0.16, pos[2] - s * w * 0.27 + c * (d / 2 + 0.001)), (0, ry, 0), 0)


def caixas(m):
    caixa_papelao(m, 0.5, 0.36, 0.4, (0, 0.18, 0), 0.1)
    caixa_papelao(m, 0.38, 0.28, 0.34, (0.02, 0.5, 0.0), -0.2)
    caixa_papelao(m, 0.34, 0.26, 0.3, (0.46, 0.13, 0.05), 0.35)


def impressora(m):
    _armario(m, 0.62, 0.62, 0.52, 2)
    m.caixa(0.52, 0.2, 0.44, "branco", (0, 0.75, 0), r=0.03, seg=3)
    m.caixa(0.5, 0.07, 0.42, "metalEscuro", (0, 0.88, -0.01), r=0.02)
    m.caixa(0.3, 0.02, 0.2, "branco", (0, 0.7, 0.28), (0.15, 0, 0), 0.006)
    m.caixa(0.21, 0.01, 0.2, "papel", (0, 0.718, 0.27), (0.15, 0, 0), 0)
    m.caixa(0.1, 0.05, 0.01, "ledAzul", (0.17, 0.8, 0.222), r=0.006)


def lixeira(m):
    m.torno([(0, 0.0), (0.105, 0.0), (0.11, 0.01), (0.135, 0.34), (0.142, 0.35), (0.128, 0.345), (0.1, 0.03)], "metalEscuro", lados=22, duro=0.3)
    for i in range(4):
        m.esfera(0.05, "papel", (0.05 * np.sin(i * 1.7), 0.3 + 0.012 * i, 0.05 * np.cos(i * 1.7)), det=7)


def painel_ferramentas(m, w=1.3, h=0.8):
    """Painel perfurado de parede com ferramentas e prateleira."""
    m.caixa(w, h, 0.025, "madeira", (0, 0, 0), r=0.008)
    for i in range(16):
        for j in range(9):
            m.cilindro(0.009, 0.004, "madeiraEscura", (-w / 2 + 0.08 + i * (w - 0.16) / 15, -h / 2 + 0.08 + j * (h - 0.16) / 8, 0.0125), (np.pi / 2, 0, 0), lados=6)
    m.caixa(0.5, 0.02, 0.14, "madeiraEscura", (-0.32, -0.2, 0.08), r=0.005)
    m.em((-0.45, -0.19, 0.08))
    planta_mesa(m)
    m.em((-0.2, -0.19, 0.08))
    bonequinho(m)
    m.em()
    m.cano([(0.1, 0.28, 0.03), (0.1, 0.02, 0.03)], 0.014, "vermelho", 8, 0)
    m.caixa(0.05, 0.1, 0.012, "metal", (0.1, 0.3, 0.03), r=0.004)
    m.cano([(0.25, 0.25, 0.03), (0.25, 0.0, 0.03)], 0.014, "amarelo", 8, 0)
    m.caixa(0.15, 0.045, 0.03, "metal", (0.25, 0.27, 0.03), r=0.008)
    m.torno([(0.07, -0.008), (0.08, 0), (0.07, 0.008), (0.06, 0), (0.07, -0.008)], "azul", (0.45, 0.2, 0.03), (np.pi / 2, 0, 0), 24)
    m.caixa(0.22, 0.16, 0.004, "papel", (0.42, -0.14, 0.016), (0, 0, 0.04), 0)
    m.caixa(0.09, 0.09, 0.004, "amarelo", (0.2, -0.16, 0.016), (0, 0, -0.08), 0)


def painel_acustico(m):
    """Módulo de 50 cm de ripas; dois sentidos alternados fazem a parede."""
    m.caixa(0.5, 0.5, 0.02, "tecido", (0, 0, 0), r=0.004)
    for k in range(6):
        m.caixa(0.046, 0.48, 0.045, "movel", (-0.205 + k * 0.082, 0, 0.028), r=0.009)


def janela(m, w=2.9, h=1.45):
    m.caixa(w, h, 0.05, "metalEscuro", (0, 0, 0), r=0.014)
    for k in (-1, 0, 1):
        m.plano(w / 3 - 0.07, h - 0.1, "tela", (k * (w / 3 - 0.01), 0, 0.027), (0, 0, 0), ((k + 1) / 3, 0, (k + 2) / 3, 1))
    m.caixa(w + 0.1, 0.035, 0.16, "madeira", (0, -h / 2 - 0.02, 0.06), r=0.01)


def relogio(m):
    m.torno([(0, 0), (0.2, 0), (0.21, 0.01), (0.2, 0.035), (0.185, 0.035), (0.18, 0.02), (0, 0.02)], "preto", (0, 0, 0), (np.pi / 2, 0, 0), 32, duro=0.3)
    m.torno([(0, 0.022), (0.18, 0.022)], "branco", (0, 0, 0), (np.pi / 2, 0, 0), 28)
    for k in range(12):
        a = k * np.pi / 6
        m.caixa(0.008, 0.026, 0.003, "preto", (np.sin(a) * 0.155, np.cos(a) * 0.155, 0.024), (0, 0, -a), 0)
    m.caixa(0.01, 0.1, 0.004, "preto", (0.03, 0.03, 0.026), (0, 0, -0.9), 0)
    m.caixa(0.007, 0.14, 0.004, "vermelho", (-0.03, 0.055, 0.028), (0, 0, 0.5), 0)


def telao(m, w=3.2, h=1.7):
    """Tela grande de parede, com moldura fina."""
    m.caixa(w, h, 0.06, "preto", (0, 0, 0), r=0.02, seg=3)
    m.caixa(w + 0.03, 0.012, 0.07, "ledTinta", (0, h / 2 + 0.012, -0.01), r=0)
    m.caixa(w + 0.03, 0.012, 0.07, "ledTinta", (0, -h / 2 - 0.012, -0.01), r=0)
    m.plano(w - 0.07, h - 0.07, "tela", (0, 0, 0.0315))


def pe_telao(m):
    m.caixa(0.07, 1.2, 0.05, "metalEscuro", (0, 0.6, 0), r=0.012)
    m.caixa(0.09, 0.03, 0.62, "metalEscuro", (0, 0.02, 0.05), r=0.01)


TODOS = {
    f.__name__: f
    for f in (
        mesa, divisoria, mesa_diretor, mesa_max, telas, telas_max, cadeira, caneca, livros, papeis, luminaria, planta_mesa, canetas,
        bonequinho, notebook, projecao, suporte_fone, rack, eletrocalha, console, mesa_reuniao, balcao_cafe, mesa_cafe, sofa, puff, mesa_centro,
        arcade, maquina, bebedouro, balcao_recepcao, totem, planta_folhagem, planta_espada, planta_arvore, estante, quadro_pe, carrinho,
        caixas, impressora, lixeira, painel_ferramentas, painel_acustico, janela, relogio, telao, pe_telao,
    )
}


def fazer(nome):
    m = Movel()
    TODOS[nome](m)
    return nome, m.pronta()


if __name__ == "__main__":
    from multiprocessing import Pool

    with Pool(4) as grupo:
        pecas = dict(grupo.map(fazer, sys.argv[2:] or TODOS))
    for nome, p in pecas.items():
        print(f"{nome:20s}{len(p['v']):6d} vértices {len(p['t']):6d} triângulos")
    gravar_glb(sys.argv[1], pecas, {"materiais": SLOTS})
