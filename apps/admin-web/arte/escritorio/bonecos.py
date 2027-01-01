"""Esculpe as peças dos bonecos do Escritório 3D e grava `public/escritorio/bonecos.glb`.

Uso: python bonecos.py [saida.glb] [peça ...]
Medidas em metros, pés em y=0, rosto para +z. Cada peça segue o mesmo esqueleto (OSSOS).
"""
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np
from esculpir import V, anel, caixa, cone, cruza, disco, elipsoide, gravar_glb, malha, pesos, rotacao, tira, tubo, une

OSSOS = {
    "quadril": ((0, 0.43, 0), (0, 0.54, 0)),
    "tronco": ((0, 0.54, 0), (0, 0.76, 0)),
    "cabeca": ((0, 0.80, 0), (0, 1.30, 0)),
}
for lado, s in (("E", 1), ("D", -1)):  # esquerda do boneco = +x
    OSSOS[f"braco{lado}"] = ((s * 0.145, 0.725, 0), (s * 0.215, 0.565, -0.005))
    OSSOS[f"antebraco{lado}"] = ((s * 0.215, 0.565, -0.005), (s * 0.262, 0.415, 0.025))
    OSSOS[f"mao{lado}"] = ((s * 0.262, 0.415, 0.025), (s * 0.278, 0.335, 0.045))
    OSSOS[f"coxa{lado}"] = ((s * 0.078, 0.425, 0), (s * 0.085, 0.255, 0.006))
    OSSOS[f"canela{lado}"] = ((s * 0.085, 0.255, 0.006), (s * 0.088, 0.085, -0.004))
    OSSOS[f"pe{lado}"] = ((s * 0.088, 0.085, -0.004), (s * 0.092, 0.03, 0.1))
OSSOS["olhos"] = ((0, 1.045, 0.2), (0, 1.05, 0.28))  # piscar: achata na vertical
OSSOS["boca"] = ((0, 0.95, 0.24), (0, 0.95, 0.28))  # falar: abre na vertical
NOMES = list(OSSOS)
BRACOS = [n for n in NOMES if n.startswith(("braco", "ante", "mao"))]
PERNAS = [n for n in NOMES if n.startswith(("coxa", "canela", "pe"))]
CAB = np.array([0, 1.075, 0], dtype=np.float32)


# ------------------------------------------------------------------ cabeça
def cranio(p):
    d = elipsoide(p, (0, 1.095, -0.005), (0.292, 0.262, 0.272))
    d = une(d, elipsoide(p, (0, 1.0, 0.018), (0.272, 0.19, 0.245)), 0.09)
    return d


def f_cabeca(p):
    d = cranio(p)
    for s in (-1, 1):
        o = elipsoide(p, (s * 0.288, 1.03, -0.01), (0.034, 0.058, 0.045))
        o = tira(o, elipsoide(p, (s * 0.315, 1.033, 0.004), (0.018, 0.034, 0.026)), 0.01)
        d = une(d, o, 0.02)
    d = une(d, elipsoide(p, (0, 0.995, 0.262), (0.02, 0.016, 0.022)), 0.022)
    d = une(d, cone(p, (0, 0.72, -0.01), (0, 0.9, -0.005), 0.062, 0.07), 0.03)
    return d


def frente(x, y, campo=cranio):
    z = np.linspace(0.05, 0.4, 700, dtype=np.float32)
    p = np.stack([np.full_like(z, x), np.full_like(z, y), z], 1)
    d = campo(p)
    dentro = np.nonzero(d < 0)[0]
    return float(z[dentro[-1]]) if len(dentro) else 0.2


def olhos(p, r=(0.027, 0.036, 0.012)):
    d = 1.0
    for s in (-1, 1):
        d = une(elipsoide(p, (s * 0.102, 1.035, frente(s * 0.102, 1.035) - 0.001), r), d)
    return d


def brilhos(p):
    d = 1.0
    for s in (-1, 1):
        z = frente(s * 0.102, 1.035)
        d = une(elipsoide(p, (s * 0.102 + 0.009, 1.050, z + 0.0085), (0.0085, 0.0095, 0.005)), d)
        d = une(elipsoide(p, (s * 0.102 - 0.009, 1.023, z + 0.0095), (0.0045, 0.005, 0.004)), d)
    return d


def sobrancelhas(p):
    d = 1.0
    for s in (-1, 1):
        pts = [(s * x, y, frente(s * x, y) + 0.002) for x, y in ((0.066, 1.100), (0.10, 1.110), (0.140, 1.098))]
        d = une(tubo(pts, [0.007, 0.0095, 0.006], 0.004)(p), d)
    return d


def boca(p):
    xs = np.linspace(-0.034, 0.034, 7)
    pts = [(x, 0.948 + 5.5 * x * x, frente(x, 0.948 + 5.5 * x * x) - 0.001) for x in xs]
    return tubo(pts, [0.0035, 0.005, 0.0055, 0.006, 0.0055, 0.005, 0.0035])(p)


def bochechas(p):
    d = 1.0
    for s in (-1, 1):
        z = frente(s * 0.165, 0.978)
        d = une(elipsoide(p, (s * 0.165, 0.978, z - 0.003), (0.034, 0.02, 0.007)), d)
    return d


# ------------------------------------------------------------------ cabelo
def sobre(teta, fi, alto=0.0):
    """Ponto sobre a cabeça: `teta` a partir do topo, `fi` a partir da testa (graus)."""
    t, f = np.radians(teta), np.radians(fi)
    dir_ = np.array([np.sin(t) * np.sin(f), np.cos(t), np.sin(t) * np.cos(f)])
    return CAB + np.array([0, 0.01, -0.005]) + dir_ * (np.array([0.292, 0.272, 0.276]) + alto)


def mecha(de, ate, largura, alto=(0.01, 0.02), ponta=0.35, meio=None, n=9):
    """Uma mecha deitada sobre a cabeça, de `(teta, fi)` a `(teta, fi)`."""
    ts = np.linspace(0, 1, n)
    pts, rs = [], []
    for t in ts:
        teta = de[0] + (ate[0] - de[0]) * t
        fi = de[1] + (ate[1] - de[1]) * t
        if meio:
            fi += meio * np.sin(np.pi * t)
        pts.append(sobre(teta, fi, alto[0] + (alto[1] - alto[0]) * t))
        rs.append(largura * (0.72 + 0.4 * np.sin(np.pi * min(1, t * 1.15))) * (1 - (1 - ponta) * t**3))
    return tubo(pts, rs, 0.006)


def casca(p, alto=0.016, testa=62, nuca=112, lado=88):
    """Base do cabelo: a cabeça engrossada, recortada na linha do rosto."""
    q = p - (CAB + V(0, 0.01, -0.005))
    d = elipsoide(p, CAB + V(0, 0.01, -0.006), (0.292 + alto, 0.268 + alto, 0.276 + alto))
    r = np.linalg.norm(q, axis=1) + 1e-6
    teta = np.degrees(np.arccos(np.clip(q[:, 1] / r, -1, 1)))
    fi = np.degrees(np.arctan2(np.abs(q[:, 0]), q[:, 2]))
    limite = np.interp(fi, [0, 40, 62, 82, 105, 180], [testa, testa + 4, lado, lado + 12, nuca - 4, nuca])
    return cruza(d, (teta - limite) * 0.0048, 0.02)


def soma(base, mechas, k=0.007):
    def f(p):
        d = base(p)
        for m in mechas:
            d = une(d, m(p), k)
        return d
    return f


def sorte(n):
    return np.random.default_rng(n)


def cabelo_lado():
    """Curto, repartido de lado, com volume na frente."""
    r, ms = sorte(3), []
    for i, fi in enumerate(np.linspace(-62, 48, 9)):  # franja varrida para a direita dele
        ms.append(mecha((16, 62), (60 + 7 * np.cos(i), fi - 10), 0.05, (0.03, 0.022), 0.4, meio=-14))
    for fi in np.linspace(70, 290, 15):
        ms.append(mecha((12, fi * 0.5 + 60), (100 + 10 * r.random(), fi), 0.05, (0.016, 0.01), 0.45, meio=8))
    for fi in (-96, -80, 74, 90):
        ms.append(mecha((40, fi), (100, fi * 0.96), 0.042, (0.016, 0.008), 0.4))
    for fi in np.linspace(-70, 60, 6):
        ms.append(mecha((6, 70), (38, fi), 0.055, (0.03, 0.042), 0.6, meio=-20))
    return soma(lambda p: casca(p), ms)


def cabelo_baguncado():
    r, ms = sorte(11), []
    for i in range(46):
        teta = 12 + 88 * (i / 46) ** 0.7
        fi = i * 137.5
        f = (fi + 180) % 360 - 180
        if abs(f) < 62 and teta > 42:
            teta = 42
        gira = 22 * (r.random() - 0.5) + 14
        ms.append(mecha((teta, fi), (teta + 24 + 8 * r.random(), fi + gira), 0.046 + 0.012 * r.random(), (0.012, 0.045 + 0.02 * r.random()), 0.22))
    for fi in np.linspace(-58, 58, 8):
        ms.append(mecha((26, fi * 0.4 + 12), (61 + 8 * r.random(), fi), 0.046, (0.03, 0.03), 0.25, meio=12))
    for fi in (-92, -78, 78, 92):
        ms.append(mecha((45, fi), (102, fi), 0.04, (0.014, 0.008), 0.35))
    return soma(lambda p: casca(p), ms)


def cabelo_espetado():
    r, ms = sorte(5), []
    for i in range(44):
        teta = 6 + 96 * (i / 44) ** 0.62
        fi = i * 137.5
        f = (fi + 180) % 360 - 180
        if abs(f) < 64 and teta > 56:
            continue
        ms.append(mecha((teta, fi), (teta + 13, fi + 8), 0.056, (0.0, 0.12 + 0.03 * r.random()), 0.08, n=6))
    for fi in (-92, -78, 78, 92):
        ms.append(mecha((45, fi), (100, fi), 0.04, (0.012, 0.012), 0.3))
    return soma(lambda p: casca(p), ms, 0.012)


def cabelo_chanel():
    r, ms = sorte(8), []
    for fi in np.linspace(58, 302, 21):
        baixo = sobre(104, fi, 0.028)
        pts = [sobre(8, fi, 0.012), sobre(35, fi, 0.026), sobre(62, fi, 0.032), sobre(86, fi, 0.034), baixo, baixo * V(0.97, 1, 0.97) + V(0, -0.075, 0), baixo * V(0.84, 1, 0.84) + V(0, -0.12 - 0.01 * r.random(), 0)]
        ms.append(tubo(pts, [0.03, 0.046, 0.05, 0.05, 0.05, 0.044, 0.02], 0.006))
    for fi in np.linspace(-52, 52, 9):
        ms.append(mecha((12, fi * 0.8), (66 + 3 * np.cos(fi), fi), 0.045, (0.02, 0.022), 0.55))
    return soma(lambda p: casca(p, nuca=128, lado=100), ms)


def cabelo_longo():
    r, ms = sorte(21), []
    for i, fi in enumerate(np.linspace(62, 298, 19)):
        a = sobre(92, fi, 0.026)
        atras = -0.05 if 110 < fi < 250 else 0.0
        fim = 0.235 + 0.035 * r.random() + (0.05 if 120 < fi < 240 else 0)
        x = lambda q, f, dy, dz=0.0: q * V(f, 1, f) + V(0, -dy, dz)
        pts = [sobre(8, fi, 0.012), sobre(38, fi, 0.028), sobre(66, fi, 0.032), a, x(a, 0.96, 0.09, atras * 0.4), x(a, 0.9, 0.17, atras), x(a, 0.86, fim, atras * 1.1), x(a, 0.95, fim + 0.045, atras * 1.5)]
        ms.append(tubo(pts, [0.03, 0.046, 0.05, 0.052, 0.052, 0.05, 0.04, 0.014], 0.006))
    for fi in np.linspace(-62, 62, 8):  # franja aberta no meio
        ms.append(mecha((14, 8 * np.sign(fi)), (62 + abs(fi) * 0.35, fi * 1.06), 0.046, (0.024, 0.026), 0.4, meio=10 * np.sign(fi)))
    return soma(lambda p: casca(p, nuca=128, lado=98), ms)


def _preso(ms):
    for fi in np.linspace(-75, 75, 12):
        ms.append(mecha((62 + abs(fi) * 0.2, fi), (30, 180 + fi * 0.25), 0.042, (0.01, 0.026), 0.8, meio=0))
    for fi in np.linspace(88, 272, 13):
        ms.append(mecha((108, fi), (30, 180 + (fi - 180) * 0.2), 0.044, (0.008, 0.024), 0.8))
    return ms


def cabelo_coque():
    ms = _preso([])
    c = sobre(26, 180, 0.09)
    for i in range(7):  # coque enrolado
        a = i * 0.9
        anelzinho = [c + 0.058 * np.array([np.cos(a + t), 0.55 * np.sin(1.3 * i + t * 0.5), np.sin(a + t)]) for t in np.linspace(0, 2.6, 7)]
        ms.append(tubo(anelzinho, [0.026, 0.036, 0.04, 0.042, 0.04, 0.036, 0.022], 0.006))
    f = soma(lambda p: casca(p, 0.012, testa=58), ms)
    return lambda p: une(f(p), elipsoide(p, c, (0.08, 0.07, 0.08)), 0.01)


def cabelo_rabo():
    ms = _preso([])
    b = sobre(34, 180, 0.03)
    for i in range(8):
        a = i / 8 * 2 * np.pi
        o = np.array([np.cos(a) * 0.035, 0, np.sin(a) * 0.03])
        pts = [b + o * 0.4, b + o + V(0, 0.03, -0.07), b + o * 1.3 + V(0, -0.02, -0.14), b + o * 1.4 + V(0, -0.13, -0.17), b + o * 1.1 + V(0, -0.24, -0.15), b + o * 0.3 + V(0, -0.33, -0.10)]
        ms.append(tubo(pts, [0.03, 0.038, 0.042, 0.042, 0.034, 0.01], 0.006))
    return soma(lambda p: casca(p, 0.012, testa=58), ms)


def cabelo_cacheado():
    r, bolas = sorte(4), []
    for i in range(120):
        y = 1 - (i / 119) * 1.28
        teta, fi = np.degrees(np.arccos(y)), i * 137.5
        f = (fi + 180) % 360 - 180
        if abs(f) < 60 and teta > 60:
            continue
        c = sobre(teta, fi, 0.035 + 0.02 * r.random())
        u = r.normal(size=3); u /= np.linalg.norm(u)
        w = np.cross(u, r.normal(size=3)); w /= np.linalg.norm(w)
        k = np.cross(u, w)
        pts = [c + 0.026 * (np.cos(t) * u + np.sin(t) * w) + k * 0.008 * (t - 2.6) for t in np.linspace(0, 5.6, 8)]
        bolas.append(tubo(pts, [0.016, 0.021, 0.023, 0.024, 0.024, 0.023, 0.021, 0.014], 0.003))
    return soma(lambda p: casca(p, 0.034), bolas, 0.005)


def cabelo_raspado():
    return lambda p: casca(p, 0.007, testa=52, lado=84, nuca=108)


def cabelo_base():
    """Só o que aparece embaixo de boné, chapéu e capacete."""
    ms = []
    for fi in np.linspace(76, 284, 17):
        ms.append(mecha((58, fi), (106 + 3 * np.cos(fi), fi), 0.045, (0.008, 0.012), 0.45))
    return soma(lambda p: cruza(casca(p, 0.008), p[:, 1] - 1.17, 0.01), ms)


# ------------------------------------------------------------------ acessórios
def oculos(p):
    d = 1.0
    for s in (-1, 1):
        pts = []
        for a in np.linspace(0, 2 * np.pi, 21):
            x, y = s * 0.102 + 0.066 * np.cos(a), 1.03 + 0.06 * np.sin(a)
            pts.append((x, y, 0.296 - 0.35 * max(0, abs(x) - 0.1)))
        d = une(d, tubo(pts, [0.0085] * 21)(p))
        d = une(d, tubo([(s * 0.166, 1.045, 0.272), (s * 0.272, 1.05, 0.15), (s * 0.302, 1.05, 0.0)], [0.007, 0.007, 0.007])(p))
    return une(d, tubo([(-0.037, 1.042, 0.297), (0, 1.052, 0.303), (0.037, 1.042, 0.297)], [0.007] * 3)(p), 0.004)


def fone_arco(p):
    a = np.linspace(-np.pi * 0.5, np.pi * 0.5, 19)
    pts = [(0.338 * np.sin(t), 1.065 + 0.338 * np.cos(t), -0.01) for t in a]
    d = tubo(pts, [0.02] * 19, 0, ((1, 0, 0), 1.0))(p)
    for s in (-1, 1):
        d = une(d, disco(p, (s * 0.336, 1.03, -0.01), (1, 0.05 * s, 0), 0.088, 0.03, 0.02), 0.015)
    return d


def fone_almofada(p):
    d = 1.0
    for s in (-1, 1):
        d = une(d, disco(p, (s * 0.306, 1.03, -0.01), (1, 0, 0), 0.082, 0.02, 0.018))
        d = une(d, disco(p, (s * 0.366, 1.03, -0.01), (1, 0, 0), 0.05, 0.007, 0.004))
    return d


def fone_mic(p):
    return une(tubo([(0.34, 0.99, 0.05), (0.325, 0.93, 0.16), (0.24, 0.905, 0.25)], [0.007, 0.007, 0.007])(p), elipsoide(p, (0.225, 0.905, 0.262), (0.022, 0.016, 0.016)))


def bone(p):
    q = p - (CAB + V(0, 0.02, -0.005))
    copa = elipsoide(p, CAB + V(0, 0.02, -0.01), (0.334, 0.298, 0.322))
    copa = cruza(copa, 1.155 - p[:, 1] + 0.1 * (p[:, 2]) * 0.25, 0.012)
    ang = np.arctan2(q[:, 0], q[:, 2])
    copa += 0.0022 * np.exp(-((np.abs((ang * 3 / np.pi) % 1 - 0.5) - 0.5) ** 2) / 0.0006)  # costuras dos gomos
    aba = elipsoide(p, (0, 1.165, 0.27), (0.2, 0.05, 0.2))
    superficie = p[:, 1] - (1.172 - 0.55 * p[:, 0] ** 2 - 0.16 * (p[:, 2] - 0.2))
    aba = cruza(aba, np.abs(superficie) - 0.011, 0.01)
    d = une(copa, aba, 0.02)
    return une(d, elipsoide(p, (0, 1.388, -0.01), (0.022, 0.014, 0.022)), 0.004)


def chapeu(p):
    c = V(0, 1.19, -0.01)
    rad = np.sqrt((p[:, 0] / 1.0) ** 2 + ((p[:, 2] + 0.01) / 1.05) ** 2)
    onda = 1.195 + 0.028 * np.clip((rad - 0.3) / 0.15, 0, 1) ** 2 - 0.04 * np.clip(p[:, 2] - 0.2, 0, 1)
    aba = np.maximum(np.abs(p[:, 1] - onda) - 0.011, rad - 0.455)
    copa = cone(p, c + V(0, 0.02, 0), c + V(0, 0.16, 0), 0.305, 0.24)
    copa = cruza(copa, p[:, 1] - 1.415 + 0.35 * np.abs(p[:, 0]) * 0, 0.06)
    copa = tira(copa, elipsoide(p, (0, 1.47, 0.0), (0.07, 0.085, 0.22)), 0.05)
    for s in (-1, 1):
        copa = tira(copa, elipsoide(p, (s * 0.2, 1.42, 0.17), (0.07, 0.1, 0.09)), 0.05)
    copa = cruza(copa, 1.185 - p[:, 1], 0.01)
    return une(aba, copa, 0.03)


def chapeu_fita(p):
    return np.maximum(cone(p, (0, 1.21, -0.01), (0, 1.35, -0.01), 0.312, 0.247), np.abs(p[:, 1] - 1.232) - 0.026)


def capacete(p):
    copa = cruza(elipsoide(p, CAB + V(0, 0.045, -0.01), (0.338, 0.318, 0.345)), 1.155 - p[:, 1], 0.012)
    nerv = np.minimum(np.abs(p[:, 0]), np.abs(np.abs(p[:, 0]) - 0.1))
    copa = une(copa, cruza(elipsoide(p, CAB + V(0, 0.052, -0.01), (0.35, 0.333, 0.357)), np.maximum(nerv - 0.019, 1.24 - p[:, 1]), 0.01), 0.01)
    rad = np.sqrt((p[:, 0] / 0.355) ** 2 + ((p[:, 2] - 0.03) / 0.405) ** 2)
    aba = np.maximum(np.abs(p[:, 1] - 1.16) - 0.013, (rad - 1) * 0.35)
    return une(copa, aba, 0.02)


def barba(p):
    d = elipsoide(p, (0, 0.985, 0.022), (0.286, 0.2, 0.262))
    q = p - V(0, 1.03, 0)
    corte = np.maximum(q[:, 1] - 0.02 + 0.9 * np.clip(0.2 - np.abs(q[:, 0]), 0, 1) * np.clip(q[:, 2] * 4, 0, 1) * 0.55, -q[:, 2] + 0.015)
    d = cruza(d, corte, 0.02)
    d = tira(d, elipsoide(p, (0, 0.95, 0.3), (0.055, 0.02, 0.08)), 0.014)
    ang = np.arctan2(p[:, 0], p[:, 2])
    return d + 0.0025 * np.sin(ang * 26 + p[:, 1] * 30)


# ------------------------------------------------------------------ corpo
def _braco(p, raios, ate=3, k=0.02):
    d = 1.0
    for s in "ED":
        seq = [OSSOS[f"braco{s}"][0], OSSOS[f"braco{s}"][1], OSSOS[f"antebraco{s}"][1]]
        for i in range(min(ate, 2)):
            d = une(d, cone(p, seq[i], seq[i + 1], raios[i], raios[i + 1]), k)
    return d


def f_maos(p):
    """Braço de pele inteiro (a manga cobre o que precisa) e mão de quatro dedos."""
    d = _braco(p, (0.042, 0.037, 0.032))
    for lado, s in (("E", 1), ("D", -1)):
        pulso, fim = V(*OSSOS[f"mao{lado}"][0]), V(*OSSOS[f"mao{lado}"][1])
        eixo = (fim - pulso) / np.linalg.norm(fim - pulso)
        m = elipsoide(p, pulso + eixo * 0.035, (0.027, 0.042, 0.038))
        for i, z in enumerate((-0.025, -0.009, 0.008, 0.024)):
            a = pulso + eixo * 0.055 + V(0, 0, z)
            comp = (0.036, 0.043, 0.041, 0.033)[i]
            b = a + eixo * comp * 0.6 + V(-s * 0.003, 0, 0)
            c = a + eixo * comp + V(-s * 0.013, 0, 0)
            m = une(m, tubo([a, b, c], [0.0125, 0.0118, 0.0095], 0.002)(p), 0.006)
        a = pulso + eixo * 0.016 + V(-s * 0.006, 0, 0.026)
        m = une(m, tubo([a, a + V(-s * 0.012, -0.02, 0.02), a + V(-s * 0.018, -0.042, 0.022)], [0.014, 0.0135, 0.0105], 0.004)(p), 0.01)
        d = une(d, m, 0.016)
    return d


def _tronco(p, folga=0.0):
    d = cone(p, (0, 0.47, 0), (0, 0.70, 0), 0.152 + folga, 0.118 + folga, ((0, 0, 1), 0.82))
    d = une(d, cone(p, (-0.105, 0.715, 0), (0.105, 0.715, 0), 0.062 + folga, 0.062 + folga), 0.06)
    return d


def _dobras(p, forca=0.0035):
    """Pano que franze no cotovelo, na axila e na cintura."""
    y, a = p[:, 1], np.arctan2(p[:, 0], p[:, 2] + 1e-5)
    d = np.zeros(len(p), np.float32)
    d += np.exp(-(((y - 0.53) / 0.05) ** 2)) * np.sin(y * 150 + 2.2 * np.sin(a * 2)) * (np.abs(p[:, 0]) < 0.19)
    lado = np.abs(p[:, 0])
    d += np.exp(-(((y - 0.565) / 0.045) ** 2)) * np.sin(y * 190 + lado * 60) * (lado > 0.17) * 1.1
    return d * forca


def _corta_baixo(d, p, y, k=0.01):
    return cruza(d, y - p[:, 1], k)


def topo_camiseta(p):
    d = _corta_baixo(_tronco(p, 0.004), p, 0.415, 0.014)
    for s in "ED":
        a, b = V(*OSSOS[f"braco{s}"][0]), V(*OSSOS[f"braco{s}"][1])
        m = cone(p, a, a + (b - a) * 0.95, 0.064, 0.062)
        fim = (p - (a + (b - a) * 0.80)) @ ((b - a) / np.linalg.norm(b - a))
        m = cruza(m, fim, 0.008)
        m = tira(m, np.maximum(cone(p, a, b, 0.05, 0.05), -fim - 0.014), 0.004)
        d = une(d, m, 0.03)
    d = tira(d, elipsoide(p, (0, 0.8, 0.01), (0.078, 0.06, 0.074)), 0.008)
    d = une(d, anel(p, (0, 0.768, 0.0), 0.075, 0.07, 0.010, 0.9), 0.004)
    return d + _dobras(p, 0.003)


def _manga(p, folga=0.0, k=0.03):
    return _braco(p, (0.062 + folga, 0.057 + folga, 0.05 + folga), k=k)


def _punhos(p, r=0.045, alt=0.018):
    d = 1.0
    for s in "ED":
        a, b = V(*OSSOS[f"antebraco{s}"][0]), V(*OSSOS[f"antebraco{s}"][1])
        e = (b - a) / np.linalg.norm(b - a)
        d = une(d, disco(p, b - e * 0.012, e, r, alt, 0.009))
    return d


def topo_sueter(p):
    d = _corta_baixo(une(_tronco(p, 0.008), _manga(p), 0.03), p, 0.43, 0.02)
    d = cruza(d, _fim_manga(p), 0.006)
    d = une(d, _punhos(p, 0.049), 0.004)
    faixa = np.maximum(np.abs(p[:, 1] - 0.428) - 0.022, _tronco(p, 0.002))
    d = une(d, faixa, 0.006)
    d = tira(d, elipsoide(p, (0, 0.81, 0.01), (0.076, 0.06, 0.072)), 0.008)
    d = une(d, anel(p, (0, 0.775, 0.0), 0.076, 0.071, 0.015, 1.1), 0.005)
    return d + _dobras(p)


def _fim_manga(p):
    f = np.full(len(p), -1.0, np.float32)
    for s in "ED":
        a, b = V(*OSSOS[f"antebraco{s}"][0]), V(*OSSOS[f"antebraco{s}"][1])
        e = (b - a) / np.linalg.norm(b - a)
        perto = (np.sign(b[0]) * p[:, 0] > 0.15) & (p[:, 1] < 0.55)
        f = np.where(perto, (p - b) @ e, f)
    return f


def topo_moletom(p):
    d = topo_sueter(p) - 0.004
    capuz = anel(p, (0, 0.785, -0.03), 0.115, 0.11, 0.036, 1.1)
    capuz = une(capuz, elipsoide(p, (0, 0.735, -0.125), (0.105, 0.085, 0.05)), 0.04)
    capuz = tira(capuz, elipsoide(p, (0, 0.80, 0.14), (0.05, 0.12, 0.09)), 0.02)
    d = une(d, capuz, 0.012)
    bolso = np.maximum(_tronco(p, 0.021), np.maximum(np.abs(p[:, 1] - 0.497) - 0.042, np.abs(p[:, 0]) - 0.085 + 0.35 * np.clip(p[:, 1] - 0.5, 0, 1)))
    return une(d, np.maximum(bolso, -p[:, 2]), 0.005)


def cordoes(p):
    d = 1.0
    for s in (-1, 1):
        d = une(d, tubo([(s * 0.035, 0.745, 0.125), (s * 0.038, 0.69, 0.142), (s * 0.034, 0.635, 0.148)], [0.005, 0.005, 0.0075])(p))
    return d


def topo_camisa(p):
    """Camisa clara: aparece sozinha ou por baixo do terno."""
    d = _corta_baixo(une(_tronco(p, 0.0), _manga(p, -0.006), 0.03), p, 0.42, 0.01)
    d = cruza(d, _fim_manga(p) - 0.012, 0.005)
    d = une(d, _punhos(p, 0.046, 0.016), 0.003)
    for s in (-1, 1):  # colarinho
        r = rotacao(0.5, s * 0.5, s * 0.55)
        d = une(d, caixa(p, (s * 0.046, 0.757, 0.082), (0.042, 0.022, 0.008), 0.006, r), 0.006)
    d = une(d, anel(p, (0, 0.772, 0.0), 0.073, 0.068, 0.013, 1.5), 0.004)
    frente_ = np.maximum(_tronco(p, 0.005), np.maximum(np.abs(p[:, 0]) - 0.011, -p[:, 2]))
    d = une(d, np.maximum(np.maximum(frente_, p[:, 1] - 0.75), 0.44 - p[:, 1]), 0.002)
    return d + _dobras(p, 0.002)


def maos_manga(p):
    """Só a mão e o punho: com manga comprida, o braço por baixo furaria o tecido ao dobrar."""
    return np.where((np.abs(p[:, 0]) > 0.17) & (p[:, 1] < 0.55), np.maximum(f_maos(p), -0.045 - _fim_manga(p)), 1.0).astype(np.float32)


def peito_camisa(p):
    """O que aparece da camisa por baixo do paletó: peitilho, gola e punhos."""
    frente = np.maximum(np.abs(p[:, 0]) - 0.082, -p[:, 2])
    gola = np.maximum(0.735 - p[:, 1], np.abs(p[:, 0]) - 0.1)
    punho = np.where((np.abs(p[:, 0]) > 0.17) & (p[:, 1] < 0.55), -0.02 - _fim_manga(p), 1.0)
    return cruza(topo_camisa(p), np.minimum(np.minimum(frente, gola), punho), 0.002)


def gravata(p):
    d = cone(p, (0, 0.742, 0.106), (0, 0.72, 0.118), 0.015, 0.011)
    pts = [(0, 0.715, 0.119), (0, 0.63, 0.134), (0, 0.545, 0.142), (0, 0.515, 0.141)]
    return une(d, tubo(pts, [0.012, 0.02, 0.026, 0.006], 0.004, ((0, 0, 1), 0.45))(p))


def topo_terno(p):
    d = _corta_baixo(une(_tronco(p, 0.014), _manga(p, 0.002), 0.03), p, 0.385, 0.012)
    d = cruza(d, _fim_manga(p) + 0.02, 0.005)
    y = p[:, 1]
    abre = np.interp(y, [0.38, 0.44, 0.5, 0.56, 0.74, 0.8], [0.05, 0.02, 0.006, 0.012, 0.072, 0.085]).astype(np.float32)
    v = np.maximum(np.abs(p[:, 0]) - abre, -p[:, 2] + 0.02)
    d = tira(d, v, 0.006)
    d = tira(d, elipsoide(p, (0, 0.8, 0.01), (0.083, 0.05, 0.08)), 0.008)
    for s in (-1, 1):  # lapelas
        pts = [(s * 0.084, 0.765, 0.06), (s * 0.082, 0.70, 0.118), (s * 0.054, 0.63, 0.144), (s * 0.02, 0.56, 0.152)]
        d = une(d, tubo(pts, [0.02, 0.032, 0.025, 0.008], 0.004, ((s * 0.3, 0, 1), 0.34))(p), 0.003)
        d = une(d, np.maximum(_tronco(p, 0.0215), np.maximum(np.abs(y - 0.475) - 0.008, np.abs(p[:, 0] - s * 0.098) - 0.034)), 0.002)
    return d + _dobras(p, 0.0022)


def botoes(p):
    d = 1.0
    for y in (0.535, 0.49):
        d = une(d, elipsoide(p, (0.014, y, 0.149), (0.0085, 0.0085, 0.006)))
    return d


def calca(p):
    d = elipsoide(p, (0, 0.425, -0.002), (0.148, 0.078, 0.122))
    for s in "ED":
        a, b, c = OSSOS[f"coxa{s}"][0], OSSOS[f"coxa{s}"][1], OSSOS[f"canela{s}"][1]
        perna = une(cone(p, a, b, 0.078, 0.066), cone(p, b, c, 0.066, 0.064), 0.02)
        perna = cruza(perna, c[1] - p[:, 1], 0.006)
        perna = une(perna, disco(p, (c[0], 0.098, c[2]), (0, 1, 0), 0.071, 0.016, 0.009), 0.004)
        d = une(d, perna, 0.012)
    y = p[:, 1]
    d += 0.0032 * np.exp(-(((y - 0.25) / 0.04) ** 2)) * np.sin(y * 170 + p[:, 0] * 30)
    d += 0.0028 * np.exp(-(((y - 0.135) / 0.03) ** 2)) * np.sin(y * 200)
    return d


def _pe(p, s):
    return p - V(s * 0.09, 0, 0.012)


def tenis(p):
    d = 1.0
    for s in (-1, 1):
        q = _pe(p, s)
        t = une(elipsoide(q, (0, 0.045, 0.062), (0.058, 0.048, 0.075)), elipsoide(q, (0, 0.062, -0.025), (0.052, 0.056, 0.062)), 0.045)
        t = une(t, anel(q, (0, 0.102, -0.018), 0.045, 0.047, 0.012, 1.1), 0.008)
        t = une(t, cone(q, (0, 0.108, 0.022), (0, 0.082, 0.072), 0.022, 0.017), 0.012)
        d = une(d, cruza(t, 0.02 - q[:, 1], 0.004))
    return d


def sola(p):
    d = 1.0
    for s in (-1, 1):
        q = _pe(p, s)
        k = np.sqrt((q[:, 0] / (0.064 + 0.004 * np.clip(q[:, 2] * 10, -1, 1))) ** 2 + (np.abs((q[:, 2] - 0.026) / 0.118)) ** 2.4)
        d = une(d, np.maximum((k - 1) * 0.05, np.abs(q[:, 1] - 0.015) - 0.016))
        for z in (0.055, 0.072, 0.09):  # cadarço
            y = 0.117 - (z - 0.022) * 0.62
            d = une(d, tubo([(-0.024, y - 0.006, z), (0, y + 0.002, z + 0.002), (0.024, y - 0.006, z)], [0.0052] * 3)(q))
    return d


# ------------------------------------------------------------------ robôs e mascotes
def robo_casco(p):
    d = elipsoide(p, (0, 1.085, 0), (0.318, 0.288, 0.298))
    d = tira(d, elipsoide(p, (0, 1.07, 0.215), (0.232, 0.168, 0.135)), 0.014)
    for s in (-1, 1):
        d = une(d, disco(p, (s * 0.318, 1.07, 0), (1, 0, 0), 0.088, 0.032, 0.014), 0.01)
    return d


def robo_visor(p):
    return cruza(elipsoide(p, (0, 1.07, 0.03), (0.27, 0.205, 0.268)), elipsoide(p, (0, 1.07, 0.23), (0.224, 0.160, 0.14)), 0.01)


def robo_olhos(p):
    d = 1.0
    for s in (-1, 1):
        z = frente(s * 0.082, 1.075, robo_visor)
        d = une(d, elipsoide(p, (s * 0.082, 1.075, z - 0.002), (0.03, 0.043, 0.009)))
    return d


def robo_detalhe(p):
    d = 1.0
    for s in (-1, 1):
        d = une(d, disco(p, (s * 0.352, 1.07, 0), (1, 0, 0), 0.055, 0.008, 0.004))
        d = une(d, anel((p - V(s * 0.318, 1.07, 0)) @ rotacao(0, 0, np.pi / 2).astype(np.float32).T, (0, 0, 0), 0.09, 0.09, 0.008))
    return d


def robo_antena(p):
    return une(cone(p, (0.3, 1.13, -0.01), (0.335, 1.38, -0.02), 0.01, 0.006), elipsoide(p, (0.338, 1.40, -0.02), (0.02, 0.02, 0.02)))


def robo_traje(p):
    """Traje de astronauta: gomos nas juntas, gola e mochila."""
    d = _corta_baixo(_tronco(p, 0.022), p, 0.395, 0.03)
    d = une(d, anel(p, (0, 0.785, 0), 0.115, 0.108, 0.026, 1.0), 0.012)
    for s in "ED":
        a, b, c = (V(*OSSOS[f"braco{s}"][0]), V(*OSSOS[f"braco{s}"][1]), V(*OSSOS[f"antebraco{s}"][1]))
        br = une(cone(p, a, b, 0.07, 0.063), cone(p, b, c, 0.063, 0.056), 0.01)
        br = cruza(br, _fim_manga(p), 0.006)
        d = une(d, br, 0.022)
        e = (c - b) / np.linalg.norm(c - b)
        d = une(d, disco(p, c - e * 0.01, e, 0.06, 0.016, 0.01), 0.004)
        h, j, t = V(*OSSOS[f"coxa{s}"][0]), V(*OSSOS[f"coxa{s}"][1]), V(*OSSOS[f"canela{s}"][1])
        pr = une(cone(p, h, j, 0.083, 0.074), cone(p, j, t, 0.074, 0.073), 0.008)
        d = une(d, cruza(pr, t[1] - 0.005 - p[:, 1], 0.006), 0.014)
    y = p[:, 1]
    d += 0.0035 * np.exp(-(((y - 0.255) / 0.03) ** 2)) * np.sin(y * 260)
    d += 0.0035 * np.exp(-(((y - 0.565) / 0.03) ** 2)) * np.sin(y * 260) * (np.abs(p[:, 0]) > 0.17)
    return d


def robo_botas(p):
    d = 1.0
    for s in (-1, 1):
        q = _pe(p, s)
        t = une(elipsoide(q, (0, 0.048, 0.05), (0.072, 0.056, 0.09)), cone(q, (0, 0.06, -0.015), (0, 0.105, -0.015), 0.07, 0.069), 0.03)
        d = une(d, cruza(t, np.maximum(0.0 - q[:, 1], q[:, 1] - 0.125), 0.008))
    return d


def robo_luvas(p):
    return f_maos(p) - 0.006


def robo_mochila(p):
    d = caixa(p, (0, 0.625, -0.165), (0.1, 0.115, 0.05), 0.03)
    for s in (-1, 1):
        d = une(d, cone(p, (s * 0.05, 0.55, -0.215), (s * 0.05, 0.70, -0.215), 0.026, 0.026), 0.008)
    return d


def robo_painel(p):
    return caixa(p, (0, 0.615, 0.132), (0.068, 0.048, 0.02), 0.01, rotacao(-0.1))


def robo_luzes(p):
    d = caixa(p, (-0.022, 0.628, 0.151), (0.032, 0.012, 0.008), 0.004, rotacao(-0.1))
    for i, x in enumerate((0.022, 0.044)):
        d = une(d, elipsoide(p, (x, 0.63, 0.152), (0.008, 0.008, 0.006)))
    return une(d, caixa(p, (0, 0.598, 0.155), (0.05, 0.005, 0.006), 0.003, rotacao(-0.1)))


def lata_cabeca(p):
    d = caixa(p, (0, 1.06, 0), (0.262, 0.215, 0.225), 0.055)
    d = tira(d, caixa(p, (0, 1.075, 0.235), (0.205, 0.13, 0.03), 0.03), 0.008)
    d = une(d, cone(p, (0, 0.78, 0), (0, 0.86, 0), 0.08, 0.08), 0.004)
    for s in (-1, 1):
        d = une(d, disco(p, (s * 0.275, 1.06, 0), (1, 0, 0), 0.075, 0.03, 0.01), 0.006)
    d = une(d, caixa(p, (0, 1.275, 0), (0.1, 0.02, 0.09), 0.012), 0.004)
    return d


def lata_visor(p):
    return caixa(p, (0, 1.075, 0.2), (0.203, 0.128, 0.02), 0.025)


def lata_olhos(p):
    d = 1.0
    for s in (-1, 1):
        d = une(d, caixa(p, (s * 0.085, 1.085, 0.222), (0.036, 0.04, 0.006), 0.02))
    for i in range(-3, 4):
        d = une(d, caixa(p, (i * 0.016, 1.0, 0.221), (0.005, 0.009, 0.005), 0.002))
    return d


def lata_antenas(p):
    d = 1.0
    for s in (-1, 1):
        d = une(d, une(cone(p, (s * 0.14, 1.25, 0), (s * 0.19, 1.39, 0), 0.01, 0.007), elipsoide(p, (s * 0.195, 1.405, 0), (0.024,) * 3)))
        d = une(d, disco(p, (s * 0.31, 1.06, 0), (1, 0, 0), 0.04, 0.012, 0.006))
    return d


def _mascote(p):
    return une(cranio(p) - 0.018, cone(p, (0, 0.74, -0.01), (0, 0.9, 0), 0.085, 0.1), 0.05)


def urso_cabeca(p):
    d = _mascote(p)
    for s in (-1, 1):
        o = elipsoide(p, (s * 0.205, 1.325, -0.02), (0.085, 0.085, 0.05))
        d = une(d, tira(o, elipsoide(p, (s * 0.208, 1.33, 0.045), (0.052, 0.052, 0.035)), 0.012), 0.025)
    return d


def urso_claro(p):
    d = elipsoide(p, (0, 0.975, 0.255), (0.105, 0.08, 0.07))
    for s in (-1, 1):
        d = une(d, elipsoide(p, (s * 0.208, 1.328, 0.006), (0.05, 0.05, 0.02)))
    return d


def focinho(p, y=1.01, z=0.325):
    d = elipsoide(p, (0, y, z), (0.034, 0.024, 0.02))
    d = une(d, tubo([(0, y - 0.015, z - 0.003), (0, y - 0.042, z - 0.004)], [0.005, 0.005])(p), 0.004)
    for s in (-1, 1):
        d = une(d, tubo([(0, y - 0.042, z - 0.004), (s * 0.02, y - 0.053, z - 0.007), (s * 0.038, y - 0.045, z - 0.016)], [0.005, 0.005, 0.0035])(p))
    return d


def coelho_cabeca(p):
    d = _mascote(p)
    for s in (-1, 1):
        d = une(d, tubo([(s * 0.1, 1.30, -0.02), (s * 0.125, 1.46, -0.03), (s * 0.15, 1.60, -0.05), (s * 0.165, 1.68, -0.06)], [0.055, 0.064, 0.056, 0.03], 0.01, ((0, 0, 1), 0.6))(p), 0.025)
    return d


def coelho_claro(p):
    d = une(elipsoide(p, (-0.035, 0.972, 0.27), (0.05, 0.04, 0.035)), elipsoide(p, (0.035, 0.972, 0.27), (0.05, 0.04, 0.035)), 0.01)
    for s in (-1, 1):
        d = une(d, tubo([(s * 0.108, 1.38, 0.016), (s * 0.126, 1.48, 0.008), (s * 0.148, 1.60, -0.012)], [0.022, 0.033, 0.022], 0.01, ((0, 0, 1), 0.5))(p))
    return d


def gato_cabeca(p):
    d = _mascote(p)
    for s in (-1, 1):
        o = cone(p, (s * 0.175, 1.27, -0.01), (s * 0.225, 1.445, -0.02), 0.092, 0.014, ((0, 0, 1), 0.55))
        d = une(d, o, 0.025)
    return d


def gato_claro(p):
    d = une(elipsoide(p, (-0.036, 0.975, 0.268), (0.052, 0.042, 0.036)), elipsoide(p, (0.036, 0.975, 0.268), (0.052, 0.042, 0.036)), 0.008)
    for s in (-1, 1):
        d = une(d, cone(p, (s * 0.18, 1.30, 0.032), (s * 0.217, 1.40, 0.012), 0.046, 0.008, ((0, 0, 1), 0.4)))
    return d


# ------------------------------------------------------------------ catálogo
T = ([-0.42, 0.34, -0.28], [0.42, 0.9, 0.24])
H = ([-0.5, 0.62, -0.5], [0.5, 1.78, 0.5])
ROSTO = ([-0.3, 0.86, 0.1], [0.3, 1.2, 0.4])
CAB_ = ["cabeca"]
SUP = ["quadril", "tronco"] + BRACOS
PECAS = {
    # nome: (campo, caixa, passo, triângulos, ossos)
    "cabeca": (f_cabeca, ([-0.36, 0.64, -0.32], [0.36, 1.4, 0.34]), 0.01, 2600, ["tronco", "cabeca"]),
    "olhos": (olhos, ROSTO, 0.004, 420, ["olhos"]),
    "brilhos": (brilhos, ROSTO, 0.0022, 180, ["olhos"]),
    "sobrancelhas": (sobrancelhas, ROSTO, 0.0035, 260, CAB_),
    "boca": (boca, ROSTO, 0.0028, 200, ["boca"]),
    "bochechas": (bochechas, ROSTO, 0.004, 200, CAB_),
    "maos_manga": (maos_manga, ([-0.36, 0.3, -0.08], [0.36, 0.8, 0.12]), 0.005, 1800, BRACOS),
    "maos": (f_maos, ([-0.36, 0.3, -0.08], [0.36, 0.8, 0.12]), 0.005, 3200, BRACOS),
    "topo_camiseta": (topo_camiseta, T, 0.007, 3000, SUP),
    "topo_sueter": (topo_sueter, T, 0.007, 3600, SUP),
    "topo_moletom": (topo_moletom, T, 0.007, 4200, SUP),
    "cordoes": (cordoes, T, 0.004, 240, ["tronco"]),
    "topo_camisa": (topo_camisa, T, 0.006, 3200, SUP),
    "gravata": (gravata, T, 0.005, 360, ["quadril", "tronco"]),
    "peito_camisa": (peito_camisa, T, 0.006, 1400, SUP),
    "topo_terno": (topo_terno, T, 0.006, 4400, SUP),
    "botoes": (botoes, T, 0.0035, 120, ["quadril", "tronco"]),
    "calca": (calca, ([-0.19, 0.06, -0.15], [0.19, 0.53, 0.15]), 0.006, 2600, ["quadril"] + PERNAS),
    "tenis": (tenis, ([-0.18, 0, -0.12], [0.18, 0.14, 0.17]), 0.0055, 1500, ["peE", "peD"]),
    "sola": (sola, ([-0.18, -0.02, -0.14], [0.18, 0.14, 0.18]), 0.0045, 1200, ["peE", "peD"]),
    "oculos": (oculos, ([-0.33, 0.94, -0.03], [0.33, 1.12, 0.33]), 0.0045, 1500, CAB_),
    "fone_arco": (fone_arco, H, 0.008, 1400, CAB_),
    "fone_almofada": (fone_almofada, H, 0.008, 700, CAB_),
    "fone_mic": (fone_mic, ([0.15, 0.85, -0.02], [0.4, 1.05, 0.32]), 0.005, 260, CAB_),
    "bone": (bone, H, 0.0085, 2200, CAB_),
    "chapeu": (chapeu, H, 0.0085, 2600, CAB_),
    "chapeu_fita": (chapeu_fita, H, 0.0085, 700, CAB_),
    "capacete": (capacete, H, 0.0085, 2600, CAB_),
    "barba": (barba, H, 0.008, 1800, CAB_),
    "robo_casco": (robo_casco, H, 0.01, 2600, CAB_),
    "robo_visor": (robo_visor, H, 0.008, 900, CAB_),
    "robo_olhos": (robo_olhos, ROSTO, 0.004, 400, ["olhos"]),
    "robo_detalhe": (robo_detalhe, H, 0.007, 900, CAB_),
    "robo_antena": (robo_antena, H, 0.006, 300, CAB_),
    "robo_traje": (robo_traje, ([-0.42, 0.06, -0.28], [0.42, 0.9, 0.24]), 0.008, 4800, SUP + PERNAS),
    "robo_botas": (robo_botas, ([-0.2, -0.01, -0.13], [0.2, 0.15, 0.19]), 0.006, 1300, ["peE", "peD"]),
    "robo_luvas": (robo_luvas, ([-0.38, 0.29, -0.09], [0.38, 0.47, 0.13]), 0.005, 2200, ["maoE", "maoD"]),
    "robo_mochila": (robo_mochila, T, 0.007, 800, ["tronco"]),
    "robo_painel": (robo_painel, T, 0.005, 300, ["tronco"]),
    "robo_luzes": (robo_luzes, T, 0.0035, 300, ["tronco"]),
    "lata_cabeca": (lata_cabeca, H, 0.009, 2400, CAB_),
    "lata_visor": (lata_visor, H, 0.008, 400, CAB_),
    "lata_olhos": (lata_olhos, ROSTO, 0.0035, 500, ["olhos"]),
    "lata_antenas": (lata_antenas, H, 0.007, 700, CAB_),
    "urso_cabeca": (urso_cabeca, H, 0.0095, 2800, ["tronco", "cabeca"]),
    "urso_claro": (urso_claro, H, 0.007, 900, CAB_),
    "coelho_cabeca": (coelho_cabeca, H, 0.0095, 3000, ["tronco", "cabeca"]),
    "coelho_claro": (coelho_claro, H, 0.007, 900, CAB_),
    "gato_cabeca": (gato_cabeca, H, 0.0095, 2800, ["tronco", "cabeca"]),
    "gato_claro": (gato_claro, H, 0.007, 800, CAB_),
    "focinho": (focinho, ([-0.08, 0.92, 0.2], [0.08, 1.06, 0.38]), 0.004, 300, CAB_),
}
CABELOS = {
    "cabelo_lado": (cabelo_lado, 4600), "cabelo_baguncado": (cabelo_baguncado, 5600), "cabelo_espetado": (cabelo_espetado, 4600),
    "cabelo_chanel": (cabelo_chanel, 5000), "cabelo_longo": (cabelo_longo, 6000), "cabelo_coque": (cabelo_coque, 5200),
    "cabelo_rabo": (cabelo_rabo, 5600), "cabelo_cacheado": (cabelo_cacheado, 8000), "cabelo_raspado": (cabelo_raspado, 1200),
    "cabelo_base": (cabelo_base, 2600),
}


def fazer(nome):
    if nome in CABELOS:
        fabrica, tris = CABELOS[nome]
        campo, cx, passo, ossos = fabrica(), ([-0.46, 0.64, -0.5], [0.46, 1.62, 0.44]), 0.0085, CAB_
    else:
        campo, cx, passo, tris, ossos = PECAS[nome]
    # A cabeça escurece o cabelo por dentro e o corpo escurece a roupa perto do pescoço.
    try:
        m = malha(campo, *cx, passo, tris)
    except ValueError as e:
        raise ValueError(f"{nome}: {e}") from e
    m["j"], m["w"] = pesos(m["v"], OSSOS, NOMES, ossos)
    return nome, m


if __name__ == "__main__":
    saida = sys.argv[1] if len(sys.argv) > 1 else "bonecos.glb"
    nomes = sys.argv[2:] or list(PECAS) + list(CABELOS)
    with ProcessPoolExecutor(4) as ex:
        pecas = dict(ex.map(fazer, nomes))
    for n, m in pecas.items():
        print(f"{n:16} {len(m['v']):6} vértices {len(m['t']):6} triângulos")
    pai = {"tronco": "quadril", "cabeca": "tronco", "olhos": "cabeca", "boca": "cabeca"}
    for s in "ED":
        pai |= {f"braco{s}": "tronco", f"antebraco{s}": f"braco{s}", f"mao{s}": f"antebraco{s}", f"coxa{s}": "quadril", f"canela{s}": f"coxa{s}", f"pe{s}": f"canela{s}"}
    extras = {"ossos": [{"nome": n, "pai": pai.get(n), "em": [float(x) for x in OSSOS[n][0]]} for n in NOMES]}
    gravar_glb(saida, pecas, extras)
