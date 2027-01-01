import type { DiretoriaAgente } from "@maxima/shared-types";
import * as THREE from "three";

export type Tema = "light" | "dark";

export interface Paleta {
  fundo: string;
  laje: string;
  piso: string;
  tapete: string;
  pisoCafe: string;
  parede: string;
  paredeTopo: string;
  ripa: string;
  madeira: string;
  movel: string;
  metal: string;
  cadeira: string;
  divisoria: string;
  vaso: string;
  sol: number;
  ceu: number;
  ambiente: number;
  brilhoLed: number;
}

export const PALETAS: Record<Tema, Paleta> = {
  dark: {
    fundo: "#15171b",
    laje: "#1a1c20",
    piso: "#33363d",
    tapete: "#25272d",
    pisoCafe: "#2e3138",
    parede: "#2e3138",
    paredeTopo: "#383b42",
    ripa: "#17181b",
    madeira: "#6d5b4e",
    movel: "#1f2125",
    metal: "#7c838e",
    cadeira: "#1b1d21",
    divisoria: "#3d4047",
    vaso: "#e6e7e9",
    sol: 2.7,
    ceu: 0.8,
    ambiente: 0.5,
    brilhoLed: 1,
  },
  light: {
    fundo: "#dfe3ea",
    laje: "#c8a57c",
    piso: "#c99f6c",
    tapete: "#d9c8ad",
    pisoCafe: "#d3ae7c",
    parede: "#e4dfd4",
    paredeTopo: "#ffffff",
    ripa: "#dcd6ca",
    madeira: "#d2a777",
    movel: "#f1ece2",
    metal: "#6c727c",
    cadeira: "#3b3f48",
    divisoria: "#5f86b8",
    vaso: "#ffffff",
    sol: 2.5,
    ceu: 0.7,
    ambiente: 0.45,
    brilhoLed: 0.35,
  },
};

/** Cor de cada diretoria: faixa de luz no chão, placa do setor e detalhes da sala. */
export const COR_DIRETORIA: Record<DiretoriaAgente, string> = {
  Estrutural: "#8b93ff",
  "Máxima — Diretoria de Operações": "#3fc9ec",
  "Máxima — Diretoria de Expansão": "#f5a04c",
  Fazenda: "#55cf86",
  "Ponte B2B": "#e778c6",
  Outros: "#a8b0bd",
};
export const COR_DADO = "#4fd1ff";
export const COR_CALCULO = "#b58cff";
export const COR_OK = "#4cd08a";
export const COR_ERRO = "#ff6b6b";
export const COR_ESPERA = "#ffb454";

function tela2d(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return [c, c.getContext("2d")!];
}

function textura(c: HTMLCanvasElement, repetir?: [number, number]): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  if (repetir) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(...repetir);
  }
  return t;
}

/** Variação fixa entre 0 e 1: a mesma entrada dá sempre o mesmo desenho. */
export function sorteio(semente: number): () => number {
  let s = Math.floor(semente * 2 ** 31) || 1;
  return () => {
    s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
}

export type TipoPiso = "ladrilho" | "carpete" | "madeira";

/** Piso de 2 × 2 m, repetido. */
export function texturaPiso(tipo: TipoPiso, cor: string, w: number, d: number): THREE.CanvasTexture {
  const [c, g] = tela2d(512, 512);
  const r = sorteio(0.37);
  g.fillStyle = cor;
  g.fillRect(0, 0, 512, 512);
  if (tipo === "carpete") {
    for (let i = 0; i < 26000; i += 1) {
      g.fillStyle = r() > 0.5 ? `rgba(255,255,255,${r() * 0.07})` : `rgba(0,0,0,${r() * 0.14})`;
      g.fillRect(r() * 512, r() * 512, 1 + r() * 2, 1 + r() * 2);
    }
  } else if (tipo === "madeira") {
    for (let l = 0; l < 8; l += 1) {
      const y = l * 64;
      for (let k = 0; k < 3; k += 1) {
        const x = ((l % 2) * 128 + k * 256) % 512;
        g.fillStyle = `rgba(${r() > 0.5 ? "255,240,215" : "90,55,20"},${0.05 + r() * 0.12})`;
        g.fillRect(x, y, 256, 64);
        g.fillStyle = "rgba(70,40,15,.28)";
        g.fillRect(x, y, 2, 64);
      }
      for (let v = 0; v < 14; v += 1) {
        g.fillStyle = `rgba(90,55,20,${r() * 0.1})`;
        g.fillRect(0, y + r() * 64, 512, 1);
      }
      g.fillStyle = "rgba(70,40,15,.3)";
      g.fillRect(0, y, 512, 2);
    }
  } else {
    for (let i = 0; i < 5000; i += 1) {
      g.fillStyle = r() > 0.5 ? `rgba(255,255,255,${r() * 0.035})` : `rgba(0,0,0,${r() * 0.06})`;
      const s = r() * 5;
      g.fillRect(r() * 512, r() * 512, s, s);
    }
    g.fillStyle = "rgba(0,0,0,.34)";
    for (const p of [0, 256]) {
      g.fillRect(p, 0, 3, 512);
      g.fillRect(0, p, 512, 3);
    }
    g.fillStyle = "rgba(255,255,255,.05)";
    for (const p of [3, 259]) {
      g.fillRect(p, 0, 1, 512);
      g.fillRect(0, p, 512, 1);
    }
  }
  return textura(c, [w / 2, d / 2]);
}

const CORES_TELA = ["#4fd1ff", "#b58cff", "#4cd08a", "#ffb454", "#ff7d9c"];
export const COLUNAS_ATLAS = 4;
export const LINHAS_ATLAS = 2;

/** Oito telas de trabalho num arquivo só: código, gráficos, tabela e painel. */
export function texturaTelas(): THREE.CanvasTexture {
  const L = 320;
  const A = 200;
  const [c, g] = tela2d(L * COLUNAS_ATLAS, A * LINHAS_ATLAS);
  const r = sorteio(0.71);
  const cor = () => CORES_TELA[Math.floor(r() * CORES_TELA.length)]!;
  for (let i = 0; i < 8; i += 1) {
    const x = (i % COLUNAS_ATLAS) * L;
    const y = Math.floor(i / COLUNAS_ATLAS) * A;
    const claro = i % 4 === 2;
    g.fillStyle = claro ? "#eef3fb" : "#0d1526";
    g.fillRect(x, y, L, A);
    g.fillStyle = claro ? "#cfd9ea" : "#1b2740";
    g.fillRect(x, y, L, 18);
    const traco = claro ? "#8a98b3" : "#3c4c6e";
    if (i % 4 === 0) {
      for (let l = 0; l < 13; l += 1) {
        let px = x + 14 + Math.floor(r() * 3) * 16;
        for (let k = 0; k < 3; k += 1) {
          const w = 18 + r() * 60;
          g.fillStyle = r() > 0.45 ? cor() : "#8fa3c8";
          g.fillRect(px, y + 30 + l * 13, w, 5);
          px += w + 8;
        }
      }
    } else if (i % 4 === 1) {
      for (let b = 0; b < 9; b += 1) {
        const h = 20 + r() * 95;
        g.fillStyle = CORES_TELA[b % 2]!;
        g.fillRect(x + 18 + b * 22, y + 180 - h, 14, h);
      }
      g.strokeStyle = CORES_TELA[3]!;
      g.lineWidth = 4;
      g.beginPath();
      for (let p = 0; p < 9; p += 1) g.lineTo(x + 25 + p * 22, y + 130 - p * 6 - r() * 30);
      g.stroke();
      g.beginPath();
      g.arc(x + 265, y + 75, 34, 0, 4.4);
      g.lineWidth = 13;
      g.strokeStyle = CORES_TELA[2]!;
      g.stroke();
    } else if (i % 4 === 2) {
      for (let l = 0; l < 9; l += 1) {
        g.fillStyle = l % 2 ? "#e0e8f5" : "#f7faff";
        g.fillRect(x + 12, y + 28 + l * 18, L - 24, 16);
        for (let k = 0; k < 4; k += 1) {
          g.fillStyle = k === 3 ? cor() : traco;
          g.fillRect(x + 20 + k * 74, y + 33 + l * 18, 28 + r() * 30, 6);
        }
      }
    } else {
      for (let k = 0; k < 3; k += 1) {
        g.fillStyle = "#1b2740";
        g.fillRect(x + 12 + k * 102, y + 28, 92, 48);
        g.fillStyle = cor();
        g.fillRect(x + 20 + k * 102, y + 50, 46, 12);
      }
      g.strokeStyle = CORES_TELA[0]!;
      g.lineWidth = 4;
      g.beginPath();
      for (let p = 0; p <= 14; p += 1) g.lineTo(x + 12 + p * 21, y + 160 - Math.sin(p * 0.7) * 22 - r() * 16);
      g.stroke();
    }
  }
  return textura(c);
}

/** Telão da sala com título, barras e linha. */
export function texturaTelao(titulo: string, cor: string): THREE.CanvasTexture {
  const [c, g] = tela2d(768, 384);
  const r = sorteio(titulo.length / 97);
  const grad = g.createLinearGradient(0, 0, 768, 384);
  grad.addColorStop(0, "#101a30");
  grad.addColorStop(1, "#0b1020");
  g.fillStyle = grad;
  g.fillRect(0, 0, 768, 384);
  g.fillStyle = "#ffffff";
  g.font = "600 46px Inter, system-ui, sans-serif";
  g.fillText(titulo, 40, 76);
  g.fillStyle = cor;
  g.fillRect(40, 98, 120, 6);
  for (let b = 0; b < 12; b += 1) {
    const h = 40 + r() * 170;
    g.globalAlpha = 0.45 + 0.5 * (b / 12);
    g.fillRect(44 + b * 34, 350 - h, 22, h);
  }
  g.globalAlpha = 1;
  g.strokeStyle = "#8b93ff";
  g.lineWidth = 7;
  g.beginPath();
  for (let p = 0; p < 9; p += 1) g.lineTo(490 + p * 30, 300 - p * 14 - r() * 50);
  g.stroke();
  return textura(c);
}

/** Cálculos à mão no quadro da sala de Cálculo. */
export function texturaQuadro(): THREE.CanvasTexture {
  const [c, g] = tela2d(768, 320);
  g.fillStyle = "#fbfcfe";
  g.fillRect(0, 0, 768, 320);
  g.font = "500 40px 'Comic Sans MS', 'Segoe Print', cursive";
  g.fillStyle = "#33405c";
  g.fillText("GMD = (Pf − Pi) ÷ dias", 36, 70);
  g.fillText("margem = (preço − custo) ÷ preço", 36, 140);
  g.fillStyle = "#c2494d";
  g.fillText("previsto × ocorrido", 36, 210);
  const notas = ["#ffe27a", "#9be7c4", "#ffb3c7", "#a9c8ff"];
  notas.forEach((n, i) => {
    g.fillStyle = n;
    g.fillRect(440 + i * 76, 190 + (i % 2) * 24, 62, 62);
  });
  g.strokeStyle = "#4e57c0";
  g.lineWidth = 5;
  g.beginPath();
  for (const [x, y] of [
    [40, 290],
    [110, 262],
    [180, 276],
    [250, 240],
    [330, 248],
    [400, 226],
  ] as const)
    g.lineTo(x, y);
  g.stroke();
  return textura(c);
}

/** Mancha escura e macia que assenta móveis e pessoas no chão. */
export function texturaSombra(): THREE.CanvasTexture {
  const [c, g] = tela2d(128, 128);
  const grad = g.createRadialGradient(64, 64, 8, 64, 64, 64);
  grad.addColorStop(0, "rgba(0,0,0,.75)");
  grad.addColorStop(0.5, "rgba(0,0,0,.35)");
  grad.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  return textura(c);
}

/** Ponto de luz macio, para poças de luz e brilhos. */
export function texturaBrilho(): THREE.CanvasTexture {
  const [c, g] = tela2d(128, 128);
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, "rgba(255,255,255,1)");
  grad.addColorStop(0.35, "rgba(255,255,255,.55)");
  grad.addColorStop(0.7, "rgba(255,255,255,.14)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  return textura(c);
}

/** O que se vê da janela: pasto, serra e céu. De noite, com lua e a luz da sede. */
export function texturaJanela(tema: Tema): THREE.CanvasTexture {
  const [c, g] = tela2d(1024, 512);
  const r = sorteio(0.53);
  const noite = tema === "dark";
  const ceu = g.createLinearGradient(0, 0, 0, 330);
  for (const [t, cor] of noite
    ? ([
        [0, "#0c1730"],
        [0.6, "#24406b"],
        [1, "#6b6f93"],
      ] as const)
    : ([
        [0, "#6fb4e6"],
        [0.7, "#bfe0f2"],
        [1, "#fdeccb"],
      ] as const))
    ceu.addColorStop(t, cor);
  g.fillStyle = ceu;
  g.fillRect(0, 0, 1024, 512);
  if (noite) {
    for (let i = 0; i < 90; i += 1) {
      g.fillStyle = `rgba(255,255,255,${0.25 + r() * 0.6})`;
      g.fillRect(r() * 1024, r() * 210, 2, 2);
    }
    g.fillStyle = "#f3ecd2";
    g.beginPath();
    g.arc(800, 90, 30, 0, 7);
    g.fill();
  } else {
    g.fillStyle = "rgba(255,255,255,.85)";
    for (const [x, y] of [
      [170, 90],
      [560, 130],
      [860, 70],
    ] as const)
      for (let k = 0; k < 5; k += 1) {
        g.beginPath();
        g.ellipse(x + k * 28, y + Math.sin(k * 2) * 9, 36, 18, 0, 0, 7);
        g.fill();
      }
  }
  const morro = (base: number, alto: number, cor: string, f: number) => {
    g.fillStyle = cor;
    g.beginPath();
    g.moveTo(0, 512);
    for (let x = 0; x <= 1024; x += 16) g.lineTo(x, base - Math.sin(x * f + base) * alto - Math.sin(x * f * 2.3) * alto * 0.4);
    g.lineTo(1024, 512);
    g.fill();
  };
  const cores = noite ? ["#1d2f4d", "#17303a", "#12302b"] : ["#8fb6c4", "#8dbb72", "#5f9a4c"];
  morro(300, 38, cores[0]!, 0.007);
  morro(355, 22, cores[1]!, 0.009);
  morro(415, 14, cores[2]!, 0.006);
  for (let i = 0; i < 26; i += 1) {
    const x = r() * 1024;
    const y = 350 + r() * 50;
    g.fillStyle = noite ? "#0d2421" : "#3f7c3b";
    g.beginPath();
    g.ellipse(x, y, 11 + r() * 10, 13 + r() * 9, 0, 0, 7);
    g.fill();
  }
  g.strokeStyle = noite ? "#3b4a45" : "#a98a62";
  g.lineWidth = 3;
  for (const y of [440, 456]) {
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(1024, y - 14);
    g.stroke();
  }
  for (let x = 20; x < 1024; x += 64) g.fillRect(x, 428 - x * 0.013, 5, 44);
  g.fillStyle = noite ? "#3a2f2c" : "#c0563f";
  g.fillRect(470, 322, 90, 46);
  g.beginPath();
  g.moveTo(458, 324);
  g.lineTo(515, 292);
  g.lineTo(572, 324);
  g.fill();
  g.fillStyle = noite ? "#ffd58a" : "#fff3dc";
  for (const x of [484, 524]) g.fillRect(x, 334, 20, 18);
  return textura(c);
}

/** Conversa desenhada na tela do totem: balões sem texto, porque o texto de verdade sai no balão. */
export function texturaConversa(): THREE.CanvasTexture {
  const [c, g] = tela2d(370, 750);
  g.fillStyle = "#0e1f1a";
  g.fillRect(0, 0, 370, 750);
  g.fillStyle = "#1c7a55";
  g.fillRect(0, 0, 370, 96);
  g.fillStyle = "#e9f7ef";
  g.beginPath();
  g.arc(52, 52, 24, 0, 7);
  g.fill();
  g.font = "600 28px Inter, system-ui, sans-serif";
  g.fillText("WhatsApp", 92, 62);
  const linhas: Array<[boolean, number, number]> = [
    [true, 230, 2],
    [false, 250, 3],
    [true, 180, 1],
    [false, 210, 2],
    [true, 240, 2],
    [false, 160, 1],
  ];
  let y = 122;
  for (const [deles, w, n] of linhas) {
    const h = 30 + n * 24;
    const x = deles ? 20 : 350 - w;
    g.fillStyle = deles ? "#f4faf6" : "#3fc486";
    g.beginPath();
    g.roundRect(x, y, w, h, 16);
    g.fill();
    g.fillStyle = deles ? "#9fb3a9" : "#1f7d54";
    for (let l = 0; l < n; l += 1) g.fillRect(x + 18, y + 20 + l * 24, (l === n - 1 ? 0.5 : 0.82) * (w - 24), 8);
    y += h + 20;
  }
  return textura(c);
}
