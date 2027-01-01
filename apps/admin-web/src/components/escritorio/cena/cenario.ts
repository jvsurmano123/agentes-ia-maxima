import * as THREE from "three";
import type { Movel, Planta, Retangulo, Sala } from "../../../lib/escritorio/planta";
import { hashUnitario } from "../../../lib/mapa-hierarquia";
import { Pecas } from "./pecas";
import {
  COLUNAS_ATLAS,
  COR_DIRETORIA,
  LINHAS_ATLAS,
  type Paleta,
  sorteio,
  type Tema,
  type TipoPiso,
  texturaPiso,
  texturaQuadro,
  texturaSombra,
  texturaTelao,
  texturaTelas,
} from "./visual";

export const ALTURA_PAREDE = 2.5;
const ALTURA_MESA = 0.68;

export interface Cenario {
  raiz: THREE.Group;
  /** Telas da mesa de cada agente: acendem quando ele trabalha. */
  telas: Map<string, THREE.Mesh>;
  cadeiras: Map<string, THREE.Object3D>;
  telaLigada: THREE.Material;
  telaEspera: THREE.Material;
  sombra: THREE.Material;
  /** Brilho que sobe quando os dados ou o cálculo são usados. */
  pulsos: Record<"servidores" | "calculo" | "recepcao", THREE.MeshBasicMaterial>;
}

/** Retângulo de cantos redondos, deitado no chão. */
function forma(w: number, d: number, r: number): THREE.Shape {
  const s = new THREE.Shape();
  const x = -w / 2;
  const y = -d / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + d - r);
  s.quadraticCurveTo(x + w, y + d, x + w - r, y + d);
  s.lineTo(x + r, y + d);
  s.quadraticCurveTo(x, y + d, x, y + d - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

function aro(w: number, d: number, r: number, espessura: number): THREE.BufferGeometry {
  const fora = forma(w + espessura, d + espessura, r + espessura / 2);
  fora.holes.push(forma(w - espessura, d - espessura, Math.max(0.05, r - espessura / 2)));
  return new THREE.ShapeGeometry(fora, 10).rotateX(-Math.PI / 2);
}

function telasGeometria(
  itens: Array<{
    x: number;
    y: number;
    z: number;
    ry: number;
    w: number;
    h: number;
    tela: number;
  }>,
): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const v = new THREE.Vector3();
  const eixo = new THREE.Vector3(0, 1, 0);
  itens.forEach((i, n) => {
    const c = i.tela % COLUNAS_ATLAS;
    const l = Math.floor(i.tela / COLUNAS_ATLAS) % LINHAS_ATLAS;
    for (const [a, b] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ] as const) {
      v.set((a * i.w) / 2, (b * i.h) / 2, 0).applyAxisAngle(eixo, i.ry);
      pos.push(v.x + i.x, v.y + i.y, v.z + i.z);
      uv.push((c + (a + 1) / 2) / COLUNAS_ATLAS, 1 - (l + (1 - b) / 2) / LINHAS_ATLAS);
    }
    idx.push(n * 4, n * 4 + 1, n * 4 + 2, n * 4, n * 4 + 2, n * 4 + 3);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

const girar = (x: number, z: number, rot: number) => ({
  x: x * Math.cos(rot) + z * Math.sin(rot),
  z: -x * Math.sin(rot) + z * Math.cos(rot),
});

export function montarCenario(planta: Planta, tema: Tema, p: Paleta): Cenario {
  const raiz = new THREE.Group();
  const fosco = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.78,
    metalness: 0.02,
  });
  const liso = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.34,
    metalness: 0.12,
  });
  const folha = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.62,
    side: THREE.DoubleSide,
  });
  const atlas = texturaTelas();
  const telaLigada = new THREE.MeshBasicMaterial({
    map: atlas,
    toneMapped: false,
  });
  const telaEspera = new THREE.MeshBasicMaterial({
    map: atlas,
    color: tema === "dark" ? "#5d6675" : "#8b93a3",
    toneMapped: false,
  });
  const sombra = new THREE.MeshBasicMaterial({
    map: texturaSombra(),
    transparent: true,
    depthWrite: false,
    opacity: tema === "dark" ? 0.62 : 0.34,
  });
  const pulso = (cor: string) =>
    new THREE.MeshBasicMaterial({
      color: cor,
      transparent: true,
      opacity: 0.1,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });
  const pulsos = {
    servidores: pulso("#4fd1ff"),
    calculo: pulso("#b58cff"),
    recepcao: pulso("#4cd08a"),
  };
  const telas = new Map<string, THREE.Mesh>();
  const cadeiras = new Map<string, THREE.Object3D>();

  const f = new Pecas();
  const b = new Pecas();
  const verde = new Pecas();
  const leds = new Pecas();
  const { largura: W, profundidade: D } = planta;

  const piso = (r: Retangulo, tipo: TipoPiso, cor: string, y: number, raio = 0) => {
    const g = raio
      ? new THREE.ShapeGeometry(forma(r.w, r.d, raio), 8).rotateX(-Math.PI / 2)
      : new THREE.PlaneGeometry(r.w, r.d).rotateX(-Math.PI / 2);
    if (raio) {
      // `ShapeGeometry` usa metros como UV: volta para 0..1, que é o que a textura espera.
      const uv = g.attributes.uv!;
      for (let i = 0; i < uv.count; i += 1) uv.setXY(i, uv.getX(i) / r.w + 0.5, uv.getY(i) / r.d + 0.5);
    }
    const m = new THREE.Mesh(
      g,
      new THREE.MeshStandardMaterial({
        map: texturaPiso(tipo, cor, r.w, r.d),
        roughness: tipo === "carpete" ? 0.96 : tipo === "madeira" ? 0.5 : 0.42,
        metalness: 0.02,
      }),
    );
    m.position.set(r.x, y, r.z);
    m.receiveShadow = true;
    raiz.add(m);
  };

  // Laje, piso geral e paredes
  f.caixa(W + 0.5, 0.5, D + 0.5, p.laje, { y: -0.262 }, 0.06);
  piso({ x: 0, z: 0, w: W, d: D }, tema === "dark" ? "ladrilho" : "madeira", p.piso, 0);
  const H = ALTURA_PAREDE;
  f.caixa(W + 0.5, H, 0.25, p.parede, { y: H / 2 - 0.01, z: -D / 2 - 0.125 }, 0.02);
  f.caixa(0.25, H, D + 0.5, p.parede, { x: -W / 2 - 0.125, y: H / 2 - 0.01 }, 0.02);
  f.caixa(W + 0.54, 0.06, 0.3, p.paredeTopo, { y: H, z: -D / 2 - 0.125 }, 0.02);
  f.caixa(0.3, 0.06, D + 0.54, p.paredeTopo, { x: -W / 2 - 0.125, y: H }, 0.02);
  f.caixa(W + 0.5, 0.36, 0.2, p.parede, { y: 0.1, z: D / 2 + 0.15 }, 0.04);
  f.caixa(0.2, 0.36, D + 0.5, p.parede, { x: W / 2 + 0.15, y: 0.1 }, 0.04);
  for (const [w, d, x, z] of [
    [W, 0.03, 0, -D / 2 + 0.015],
    [0.03, D, -W / 2 + 0.015, 0],
  ] as const)
    f.caixa(w, 0.12, d, p.paredeTopo, { x, y: 0.06, z }, 0);

  paredeLateral(planta, f, b, p, tema);

  // Salas: tapete, faixa de luz e brilho em volta
  for (const s of planta.salas) {
    const cor = COR_DIRETORIA[s.diretoria];
    const aberta = s.tipo === "setor" || s.tipo === "comando" || s.tipo === "recepcao";
    if (aberta) {
      piso(
        { ...s, w: s.w - 0.1, d: s.d - 0.1 },
        "carpete",
        s.tipo === "setor"
          ? misturar(p.tapete, cor, tema === "dark" ? 0.008 : 0.08)
          : misturar(p.tapete, cor, tema === "dark" ? 0.014 : 0.1),
        0.012,
        0.5,
      );
      leds.por(aro(s.w - 0.1, s.d - 0.1, 0.5, 0.045), cor, {
        x: s.x,
        y: 0.022,
        z: s.z,
      });
      const halo = new THREE.MeshBasicMaterial({
        color: cor,
        transparent: true,
        opacity: 0.035 * p.brilhoLed,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      });
      for (const e of [0.12, 0.2, 0.3, 0.42, 0.56, 0.72, 0.9]) {
        const m = new THREE.Mesh(aro(s.w - 0.1, s.d - 0.1, 0.5, e), halo);
        m.position.set(s.x, 0.018, s.z);
        raiz.add(m);
      }
    } else {
      piso(
        { ...s, w: s.w, d: s.d },
        s.tipo === "reuniao" ? "carpete" : "ladrilho",
        s.tipo === "cafe" ? p.pisoCafe : misturar(p.tapete, cor, tema === "dark" ? 0.008 : 0.05),
        0.008,
      );
    }
  }

  // Móveis
  for (const m of planta.moveis) {
    const base = { x: m.x, z: m.z, ry: m.rot };
    f.em(base);
    b.em(base);
    verde.em(base);
    leds.em(base);
    mobilia(m, planta, {
      f,
      b,
      verde,
      leds,
      raiz,
      telas,
      p,
      tema,
      telaEspera,
      atlas,
      pulsos,
    });
  }
  for (const c of [f, b, verde, leds]) c.em({});

  // Cadeiras soltas: giram com quem senta
  for (const l of planta.lugares) {
    const g = new THREE.Group();
    const c = new Pecas();
    const cor =
      l.papel === "max"
        ? "#5e6ad2"
        : tema === "light"
          ? misturar(p.cadeira, COR_DIRETORIA[planta.salas.find((s) => s.id === l.salaId)!.diretoria], 0.25)
          : p.cadeira;
    c.caixa(0.46, 0.09, 0.44, cor, { y: 0.41 }, 0.04);
    c.caixa(0.42, 0.5, 0.08, cor, { y: 0.74, z: -0.24, rx: -0.1 }, 0.04);
    for (const s of [-1, 1]) c.caixa(0.05, 0.04, 0.26, "#15171b", { x: s * 0.26, y: 0.58, z: -0.02 }, 0.02);
    c.cilindro(0.03, 0.26, p.metal, { y: 0.25 });
    for (let i = 0; i < 5; i += 1) {
      const a = (i / 5) * Math.PI * 2;
      c.caixa(0.05, 0.035, 0.27, "#1b1d22", { x: Math.sin(a) * 0.13, y: 0.1, z: Math.cos(a) * 0.13, ry: a }, 0.012);
      c.esfera(0.034, "#101114", { x: Math.sin(a) * 0.255, y: 0.045, z: Math.cos(a) * 0.255 }, 8);
    }
    g.add(c.malha(fosco));
    g.position.set(l.x, 0, l.z);
    g.rotation.y = l.rot;
    raiz.add(g);
    cadeiras.set(l.agenteId, g);
  }

  raiz.add(f.malha(fosco), b.malha(liso), verde.malha(folha));
  const malhaLeds = leds.malha(new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }), false);
  malhaLeds.receiveShadow = false;
  raiz.add(malhaLeds);
  raiz.add(comManchas(planta, sombra));
  return { raiz, telas, cadeiras, telaLigada, telaEspera, sombra, pulsos };
}

/** Uma mancha de contato por móvel, todas numa malha só. */
function comManchas(planta: Planta, material: THREE.Material): THREE.Mesh {
  const itens = planta.moveis.filter((m) => !m.atravessavel && m.tipo !== "vidro" && m.tipo !== "parede");
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  itens.forEach((m, n) => {
    const w = m.w / 2 + 0.42;
    const d = m.d / 2 + 0.42;
    pos.push(m.x - w, 0.03, m.z + d, m.x + w, 0.03, m.z + d, m.x + w, 0.03, m.z - d, m.x - w, 0.03, m.z - d);
    uv.push(0, 0, 1, 0, 1, 1, 0, 1);
    idx.push(n * 4, n * 4 + 1, n * 4 + 2, n * 4, n * 4 + 2, n * 4 + 3);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  const malha = new THREE.Mesh(g, material);
  malha.renderOrder = 1;
  return malha;
}

function misturar(a: string, b: string, t: number): string {
  return `#${new THREE.Color(a).lerp(new THREE.Color(b), t).getHexString()}`;
}

/** Parede da esquerda: painel acústico, janelas e armários baixos, conforme o espaço. */
function paredeLateral(planta: Planta, f: Pecas, b: Pecas, p: Paleta, tema: Tema): void {
  const x = -planta.largura / 2;
  const r = sorteio(0.29);
  const inicio = -planta.profundidade / 2 + 6.4;
  const fim = planta.profundidade / 2 - 1;
  let n = 0;
  for (let z = inicio; z + 3.4 < fim; z += 4.1, n += 1) {
    const meio = z + 1.7;
    if (n % 2 === 0) {
      for (let c = 0; c < 6; c += 1) {
        for (let l = 0; l < 3; l += 1) {
          const deitada = (c + l) % 2 === 0;
          for (let k = 0; k < 4; k += 1) {
            const desl = (k - 1.5) * 0.12;
            f.caixa(
              0.05,
              deitada ? 0.075 : 0.46,
              deitada ? 0.46 : 0.075,
              p.ripa,
              {
                x: x + 0.03,
                y: 1 + l * 0.49 + (deitada ? desl : 0),
                z: z + 0.5 + c * 0.49 + (deitada ? 0 : desl),
              },
              0.01,
            );
          }
        }
      }
    } else {
      f.caixa(0.08, 1.4, 3, p.paredeTopo, { x: x + 0.03, y: 1.5, z: meio }, 0.02);
      for (const s of [-1, 0, 1])
        b.caixa(0.03, 1.24, 0.88, tema === "dark" ? "#22344f" : "#a9d3ee", { x: x + 0.075, y: 1.5, z: meio + s * 0.95 }, 0.01);
    }
    // Armário baixo com objetos em cima
    f.caixa(0.42, 0.62, 3, p.movel, { x: x + 0.24, y: 0.32, z: meio }, 0.02);
    f.caixa(0.46, 0.04, 3.06, p.madeira, { x: x + 0.24, y: 0.65, z: meio }, 0.012);
    for (let k = 0; k < 4; k += 1) {
      f.caixa(0.012, 0.5, 0.7, misturar(p.movel, "#ffffff", 0.08), { x: x + 0.456, y: 0.32, z: z + 0.58 + k * 0.75 }, 0.008);
      b.caixa(0.02, 0.02, 0.18, p.metal, { x: x + 0.47, y: 0.52, z: z + 0.58 + k * 0.75 }, 0.006);
    }
    for (let k = 0; k < 7; k += 1)
      f.caixa(
        0.2,
        0.2 + r() * 0.08,
        0.045,
        ["#c4574d", "#3f6fb5", "#e0a33f", "#4f9a6c", "#d3d6db"][k % 5]!,
        { x: x + 0.22, y: 0.79, z: z + 0.5 + k * 0.05 },
        0.006,
      );
    f.cilindro(0.07, 0.1, p.vaso, { x: x + 0.24, y: 0.72, z: z + 2.3 }, 0.085);
    for (let k = 0; k < 6; k += 1)
      f.esfera(
        0.06,
        "#4c9a56",
        {
          x: x + 0.24 + Math.cos(k) * 0.05,
          y: 0.83 + (k % 3) * 0.04,
          z: z + 2.3 + Math.sin(k) * 0.05,
        },
        8,
      );
  }
}

interface Oficina {
  f: Pecas;
  b: Pecas;
  verde: Pecas;
  leds: Pecas;
  raiz: THREE.Group;
  telas: Map<string, THREE.Mesh>;
  p: Paleta;
  tema: Tema;
  telaEspera: THREE.Material;
  atlas: THREE.Texture;
  pulsos: Cenario["pulsos"];
}

/** Tampo, pés, monitores, teclado e objetos de uma mesa. Quem senta fica em `-z` e olha para `+z`. */
function estacao(o: Oficina, m: Movel, w: number, d: number, rot: number, divisoria: boolean): void {
  const { f, b, p } = o;
  const r = sorteio(hashUnitario(m.agenteId ?? `${m.x}:${m.z}`));
  r();
  const base = { x: m.x, z: m.z, ry: rot };
  f.em(base);
  b.em(base);
  f.caixa(w - 0.02, 0.045, d, p.madeira, { y: ALTURA_MESA }, 0.015);
  for (const s of [-1, 1])
    b.caixa(0.05, ALTURA_MESA - 0.03, d - 0.14, "#1d1f24", { x: s * (w / 2 - 0.07), y: (ALTURA_MESA - 0.03) / 2 }, 0.01);
  f.caixa(0.34, 0.48, d - 0.2, p.movel, { x: w / 2 - 0.3, y: 0.25 }, 0.015);
  if (divisoria) f.caixa(w - 0.04, 0.34, 0.035, p.divisoria, { y: ALTURA_MESA + 0.19, z: d / 2 - 0.02 }, 0.012);

  const telas: Parameters<typeof telasGeometria>[0] = [];
  const escolhida = Math.floor(r() * 8);
  for (const s of [-1, 1]) {
    const ry = Math.PI + s * 0.24;
    const px = s * 0.29;
    const pz = 0.17;
    b.caixa(0.56, 0.36, 0.03, "#111318", { x: px, y: ALTURA_MESA + 0.35, z: pz, ry }, 0.012);
    b.caixa(0.05, 0.18, 0.04, "#1a1c21", { x: px, y: ALTURA_MESA + 0.13, z: pz + 0.03, ry }, 0.01);
    b.caixa(0.2, 0.014, 0.14, "#1a1c21", { x: px, y: ALTURA_MESA + 0.03, z: pz + 0.02 }, 0.006);
    const g = girar(px - Math.sin(s * 0.24) * 0.019, pz - Math.cos(s * 0.24) * 0.019, rot);
    telas.push({
      x: m.x + g.x,
      y: ALTURA_MESA + 0.35,
      z: m.z + g.z,
      ry: ry + rot,
      w: 0.52,
      h: 0.32,
      tela: escolhida + (s > 0 ? 3 : 0),
    });
  }
  const malha = new THREE.Mesh(telasGeometria(telas.map((t) => ({ ...t, tela: t.tela % 8 }))), o.telaEspera);
  o.raiz.add(malha);
  if (m.agenteId) o.telas.set(m.agenteId, malha);

  b.caixa(0.4, 0.018, 0.13, "#22252c", { y: ALTURA_MESA + 0.032, z: -0.18 }, 0.006);
  for (let l = 0; l < 3; l += 1) b.caixa(0.36, 0.008, 0.028, "#4a4f5b", { y: ALTURA_MESA + 0.044, z: -0.22 + l * 0.038 }, 0.002);
  b.esfera(0.035, "#2b2e36", { x: 0.3, y: ALTURA_MESA + 0.035, z: -0.18, sy: 0.5, sz: 1.5 }, 10);
  const lado = -w / 2 + 0.17;
  if (r() > 0.35) {
    b.cilindro(
      0.038,
      0.085,
      ["#e7e8ea", "#c4574d", "#3f6fb5", "#e0a33f"][Math.floor(r() * 4)]!,
      { x: lado + 0.02, y: ALTURA_MESA + 0.065, z: -0.12 },
      0.042,
      14,
    );
  }
  if (r() > 0.45) {
    f.caixa(0.2, 0.022, 0.27, "#f3f1ea", { x: w / 2 - 0.2, y: ALTURA_MESA + 0.034, z: -0.12, ry: 0.2 }, 0.004);
    f.caixa(0.19, 0.018, 0.26, "#dfe3ea", { x: w / 2 - 0.19, y: ALTURA_MESA + 0.054, z: -0.12, ry: -0.08 }, 0.004);
  }
  if (r() > 0.5) {
    f.cilindro(0.045, 0.07, p.vaso, { x: lado, y: ALTURA_MESA + 0.055, z: 0.2 }, 0.055, 12);
    for (let k = 0; k < 5; k += 1)
      f.esfera(
        0.045,
        k % 2 ? "#4c9a56" : "#62b46a",
        {
          x: lado + Math.cos(k * 1.3) * 0.035,
          y: ALTURA_MESA + 0.13 + (k % 3) * 0.03,
          z: 0.2 + Math.sin(k * 1.3) * 0.035,
        },
        8,
      );
  } else if (r() > 0.4) {
    b.cilindro(0.036, 0.09, "#2f333c", { x: lado, y: ALTURA_MESA + 0.065, z: 0.2 }, 0.036, 12);
    for (let k = 0; k < 3; k += 1)
      f.cilindro(
        0.006,
        0.13,
        ["#e0a33f", "#c4574d", "#4f9a6c"][k]!,
        {
          x: lado + (k - 1) * 0.014,
          y: ALTURA_MESA + 0.14,
          z: 0.2,
          rz: (k - 1) * 0.16,
        },
        0.006,
        6,
      );
  }
}

function telao(o: Oficina, m: Movel, titulo: string, cor: string, suspenso: boolean): void {
  const h = m.w * 0.5;
  const y = suspenso ? 1.5 : 1.25;
  o.b.caixa(m.w, h, 0.07, "#0c0e13", { y }, 0.03);
  if (!suspenso)
    for (const s of [-1, 1]) o.b.caixa(0.07, y, 0.07, "#1b1d22", { x: s * (m.w / 2 - 0.25), y: y / 2, z: -0.05 }, 0.01);
  const malha = new THREE.Mesh(
    new THREE.PlaneGeometry(m.w - 0.1, h - 0.1),
    new THREE.MeshBasicMaterial({
      map: texturaTelao(titulo, cor),
      toneMapped: false,
      side: THREE.DoubleSide,
    }),
  );
  malha.position.set(m.x, y, m.z + 0.04);
  o.raiz.add(malha);
}

function vidro(o: Oficina, m: Movel): void {
  const h = m.salaId === "servidores" ? 0.95 : 2.1;
  const malha = new THREE.Mesh(
    new THREE.BoxGeometry(m.w, h, m.d),
    new THREE.MeshStandardMaterial({
      color: o.tema === "dark" ? "#9cc4d8" : "#b9dcec",
      transparent: true,
      opacity: o.tema === "dark" ? 0.13 : 0.2,
      roughness: 0.05,
      metalness: 0.1,
      depthWrite: false,
    }),
  );
  malha.position.set(m.x, h / 2, m.z);
  malha.renderOrder = 3;
  o.raiz.add(malha);
  const emX = m.w > m.d;
  const c = emX ? m.w : m.d;
  const n = Math.max(1, Math.round(c / 1.7));
  for (let i = 0; i <= n; i += 1) {
    const t = -c / 2 + (i * c) / n;
    o.b.caixa(0.06, h, 0.06, "#1a1c21", emX ? { x: t, y: h / 2 } : { z: t, y: h / 2 }, 0.01);
  }
  for (const y of [0.03, h]) o.b.caixa(emX ? c + 0.06 : 0.07, 0.06, emX ? 0.07 : c + 0.06, "#1a1c21", { y }, 0.01);
}

const PLACA = (salas: readonly Sala[], id: string | null) => salas.find((s) => s.id === id);

function mobilia(m: Movel, planta: Planta, o: Oficina): void {
  const { f, b, verde, leds, p, tema } = o;
  switch (m.tipo) {
    case "mesa":
      estacao(o, m, m.w, m.d, m.rot, true);
      break;
    case "mesa-diretor":
      // Do Diretor do setor (mesa em pé, olhando para a equipe) ou do Auditor e do Arquiteto.
      estacao(o, m, Math.max(m.w, m.d), Math.min(m.w, m.d), m.d > m.w ? Math.PI / 2 : 0, false);
      break;
    case "mesa-max": {
      estacao(o, m, m.w, 0.85, 0, false);
      const frente = new THREE.CylinderGeometry(1.5, 1.5, 0.62, 40, 1, true, -0.95, 1.9);
      f.por(frente, misturar(p.movel, "#5e6ad2", 0.18), { y: 0.33, z: -0.93 });
      b.por(new THREE.CylinderGeometry(1.56, 1.56, 0.05, 40, 1, false, -0.97, 1.94), p.madeira, {
        y: ALTURA_MESA + 0.012,
        z: -0.95,
      });
      leds.por(new THREE.CylinderGeometry(1.515, 1.515, 0.035, 40, 1, true, -0.95, 1.9), "#8b93ff", { y: 0.09, z: -0.93 });
      break;
    }
    case "rack": {
      b.caixa(m.w - 0.06, 1.95, m.d - 0.1, tema === "dark" ? "#16181d" : "#2b2e36", { y: 0.985 }, 0.02);
      for (let i = 0; i < 11; i += 1) {
        b.caixa(m.w - 0.2, 0.125, 0.02, "#262a32", { y: 0.2 + i * 0.165, z: m.d / 2 - 0.045 }, 0.006);
        const r = sorteio(hashUnitario(`${m.x}:${i}`));
        for (let k = 0; k < 6; k += 1)
          if (r() > 0.3)
            leds.caixa(
              0.03,
              0.022,
              0.012,
              r() > 0.75 ? "#4cd08a" : "#5bd6ff",
              { x: -0.28 + k * 0.07, y: 0.2 + i * 0.165, z: m.d / 2 - 0.03 },
              0,
            );
      }
      leds.caixa(0.02, 1.8, 0.012, "#5bd6ff", { x: m.w / 2 - 0.06, y: 0.98, z: m.d / 2 - 0.045 }, 0);
      const luz = new THREE.Mesh(new THREE.PlaneGeometry(m.w, 2.1), o.pulsos.servidores);
      luz.position.set(m.x, 1, m.z + m.d / 2 + 0.01);
      o.raiz.add(luz);
      if (m.w > 0)
        b.por(new THREE.CylinderGeometry(0.035, 0.035, m.w + 0.1, 10), "#3a3e46", { y: 2.15, z: -0.25, rz: Math.PI / 2 });
      break;
    }
    case "console": {
      const naSala = m.salaId === "calculo";
      const emPe = m.d > m.w;
      const w = Math.max(m.w, m.d);
      const giro = emPe ? { ry: Math.PI / 2 } : {};
      b.caixa(w, 0.9, 0.5, tema === "dark" ? "#24272e" : "#e6e8ee", { y: 0.45, ...giro }, 0.05);
      b.caixa(w - 0.08, 0.05, 0.56, "#14161b", { y: 0.93, ...giro }, 0.02);
      if (naSala) {
        const g = telasGeometria([
          {
            x: m.x,
            y: 1.28,
            z: m.z,
            ry: 0,
            w: w - 0.16,
            h: 0.56,
            tela: Math.round(Math.abs(m.x * 3)) % 8,
          },
        ]);
        const holo = new THREE.Mesh(
          g,
          new THREE.MeshBasicMaterial({
            map: o.atlas,
            color: "#c9b0ff",
            transparent: true,
            opacity: 0.82,
            side: THREE.DoubleSide,
            toneMapped: false,
          }),
        );
        o.raiz.add(holo);
        const luz = new THREE.Mesh(new THREE.PlaneGeometry(w + 0.2, 1.1), o.pulsos.calculo);
        luz.position.set(m.x, 1.25, m.z + 0.03);
        o.raiz.add(luz);
        leds.caixa(w - 0.1, 0.03, 0.02, "#b58cff", { y: 0.97, z: 0.25 }, 0);
      }
      break;
    }
    case "telao": {
      const sala = PLACA(planta.salas, m.salaId)!;
      const titulo =
        sala.tipo === "recepcao" ? "Atendimento WhatsApp" : sala.tipo === "reuniao" ? "Resultado do mês" : "Comando do Max";
      telao(o, m, titulo, sala.tipo === "recepcao" ? "#4cd08a" : "#4fd1ff", sala.tipo === "reuniao");
      if (sala.tipo !== "reuniao") leds.caixa(m.w, 0.03, 0.03, sala.tipo === "recepcao" ? "#4cd08a" : "#8b93ff", { y: 2.12 }, 0);
      break;
    }
    case "quadro": {
      b.caixa(m.w, 1.35, 0.05, p.metal, { y: 1.5, z: 0 }, 0.02);
      const malha = new THREE.Mesh(
        new THREE.PlaneGeometry(m.w - 0.1, 1.25),
        new THREE.MeshStandardMaterial({
          map: texturaQuadro(),
          roughness: 0.35,
        }),
      );
      malha.position.set(m.x, 1.5, m.z + 0.03);
      o.raiz.add(malha);
      break;
    }
    case "vidro":
      vidro(o, m);
      break;
    case "parede":
      f.caixa(m.w, ALTURA_PAREDE - 0.1, m.d + 0.3, p.parede, { y: (ALTURA_PAREDE - 0.1) / 2, z: -0.15 }, 0.02);
      f.caixa(m.w + 0.05, 0.05, m.d + 0.34, p.paredeTopo, { y: ALTURA_PAREDE - 0.09, z: -0.15 }, 0.015);
      break;
    case "mesa-reuniao":
      f.caixa(m.w, 0.07, m.d, p.madeira, { y: 0.68 }, 0.03);
      b.caixa(0.9, 0.62, 0.5, "#22252b", { y: 0.32 }, 0.03);
      for (let i = 0; i < 6; i += 1) {
        const s = i < 3 ? -1 : 1;
        const x = ((i % 3) - 1) * 1.05;
        f.caixa(0.44, 0.07, 0.42, p.cadeira, { x, y: 0.42, z: s * (m.d / 2 + 0.3) }, 0.03);
        f.caixa(0.42, 0.42, 0.06, p.cadeira, { x, y: 0.72, z: s * (m.d / 2 + 0.52), rx: s * 0.1 }, 0.03);
        b.cilindro(0.03, 0.38, p.metal, { x, y: 0.2, z: s * (m.d / 2 + 0.3) });
        b.cilindro(0.2, 0.03, "#1b1d22", {
          x,
          y: 0.03,
          z: s * (m.d / 2 + 0.3),
        });
        if (i % 2 === 0) {
          b.caixa(0.34, 0.015, 0.24, "#aab1bd", { x, y: 0.725, z: s * 0.42 }, 0.005);
          b.caixa(0.34, 0.22, 0.014, "#8f97a5", { x, y: 0.83, z: s * 0.28, rx: s * 0.25 }, 0.005);
        } else f.caixa(0.21, 0.01, 0.29, "#f4f2ec", { x, y: 0.722, z: s * 0.42, ry: 0.15 * s }, 0);
      }
      break;
    case "balcao-cafe":
      f.caixa(m.w, 0.86, m.d, p.movel, { y: 0.43 }, 0.02);
      f.caixa(m.w + 0.06, 0.05, m.d + 0.06, p.madeira, { y: 0.885 }, 0.015);
      for (let i = 0; i < 6; i += 1)
        b.caixa(0.02, 0.7, 0.015, p.metal, { x: -m.w / 2 + 0.42 + i * 0.83, y: 0.45, z: m.d / 2 + 0.005 }, 0);
      b.caixa(0.52, 0.5, 0.42, "#2c2f36", { x: -1.7, y: 1.16 }, 0.03);
      b.caixa(0.4, 0.12, 0.05, "#c9ced6", { x: -1.7, y: 1.27, z: 0.2 }, 0.01);
      b.caixa(0.36, 0.42, 0.36, "#7d4a3a", { x: -1, y: 1.12 }, 0.03);
      for (let i = 0; i < 4; i += 1)
        b.cilindro(
          0.045,
          0.09,
          ["#ffffff", "#e0a33f", "#4f9a6c", "#c4574d"][i]!,
          { x: -0.4 + i * 0.15, y: 0.955, z: 0.1 },
          0.05,
          12,
        );
      b.caixa(0.6, 0.02, 0.4, "#9aa1ad", { x: 1, y: 0.915 }, 0.01);
      b.por(new THREE.TorusGeometry(0.09, 0.014, 8, 14, Math.PI), "#c9ced6", {
        x: 1,
        y: 1.05,
        z: -0.12,
      });
      for (const y of [1.6, 1.98]) {
        f.caixa(2.4, 0.04, 0.24, p.madeira, { x: 0.6, y, z: -0.28 }, 0.01);
        for (let i = 0; i < 8; i += 1)
          b.cilindro(
            0.05,
            0.13,
            ["#d8c3a0", "#8a5a3c", "#ece6da", "#55cf86"][i % 4]!,
            { x: -0.35 + i * 0.27, y: y + 0.085, z: -0.28 },
            0.05,
            12,
          );
      }
      break;
    case "mesa-cafe":
      f.cilindro(m.w / 2, 0.05, tema === "dark" ? "#3c3f47" : p.madeira, { y: 0.66 }, m.w / 2, 32);
      b.cilindro(0.04, 0.62, p.metal, { y: 0.33 });
      b.cilindro(0.26, 0.03, "#1b1d22", { y: 0.03 });
      for (const a of [0.4, 2.5, 4.5]) {
        f.cilindro(0.17, 0.06, p.madeira, { x: Math.cos(a) * 0.72, y: 0.43, z: Math.sin(a) * 0.72 }, 0.17, 18);
        b.cilindro(0.025, 0.4, p.metal, {
          x: Math.cos(a) * 0.72,
          y: 0.21,
          z: Math.sin(a) * 0.72,
        });
        b.cilindro(0.13, 0.02, "#1b1d22", {
          x: Math.cos(a) * 0.72,
          y: 0.03,
          z: Math.sin(a) * 0.72,
        });
      }
      b.cilindro(0.045, 0.08, "#ffffff", { x: 0.16, y: 0.72, z: 0.1 }, 0.05, 12);
      f.cilindro(0.12, 0.015, "#e6e7e9", { x: -0.15, y: 0.69, z: -0.08 }, 0.13, 18);
      f.caixa(0.13, 0.06, 0.1, "#c98d4e", { x: -0.15, y: 0.725, z: -0.08 }, 0.02);
      break;
    case "puff": {
      const cor = tema === "dark" ? "#30343c" : hashUnitario(`${m.x}`) > 0.5 ? "#f08a3c" : "#3fa3c4";
      f.esfera(0.48, cor, { y: 0.24, sy: 0.55 }, 26);
      f.esfera(0.36, cor, { y: 0.42, z: -0.14, sy: 0.72 }, 22);
      break;
    }
    case "arcade": {
      const cor = hashUnitario(`${m.x}`) > 0.5 ? "#7b3fb5" : "#2468b0";
      b.caixa(m.w - 0.06, 1, m.d - 0.12, "#17181d", { y: 0.5 }, 0.02);
      b.caixa(m.w - 0.06, 0.95, 0.42, cor, { y: 1.32, z: -0.16 }, 0.03);
      b.caixa(m.w - 0.04, 0.24, 0.55, "#f2a33c", { y: 1.78, z: -0.08 }, 0.03);
      b.caixa(m.w - 0.1, 0.06, 0.36, "#26282f", { y: 1.02, z: 0.2, rx: 0.2 }, 0.02);
      b.esfera(0.035, "#ff5d5d", { x: -0.14, y: 1.14, z: 0.2 }, 10);
      for (let i = 0; i < 3; i += 1)
        b.cilindro(0.022, 0.03, ["#4cd08a", "#ffd24a", "#4fd1ff"][i]!, { x: 0.04 + i * 0.07, y: 1.07, z: 0.2 }, 0.022, 10);
      const g = telasGeometria([
        {
          x: m.x,
          y: 1.4,
          z: m.z + 0.06,
          ry: 0,
          w: m.w - 0.18,
          h: 0.46,
          tela: 1,
        },
      ]);
      o.raiz.add(
        new THREE.Mesh(
          g,
          new THREE.MeshBasicMaterial({
            map: o.atlas,
            color: "#ffc4f1",
            toneMapped: false,
          }),
        ),
      );
      break;
    }
    case "bebedouro":
      b.caixa(0.36, 1, 0.36, "#eef0f3", { y: 0.5 }, 0.03);
      b.cilindro(0.15, 0.38, "#6db7e8", { y: 1.2 }, 0.15, 18);
      b.cilindro(0.06, 0.05, "#3c8dc4", { y: 1.41 });
      b.caixa(0.16, 0.1, 0.03, "#9aa1ad", { y: 0.76, z: 0.18 }, 0.01);
      break;
    case "balcao-recepcao": {
      const w = m.w;
      f.por(
        new THREE.CylinderGeometry(w * 0.62, w * 0.62, 0.95, 48, 1, true, -0.9, 1.8),
        misturar(p.movel, "#000000", tema === "dark" ? 0.25 : 0.04),
        { y: 0.48, z: -w * 0.49 },
      );
      b.por(
        new THREE.CylinderGeometry(w * 0.64, w * 0.64, 0.06, 48, 1, false, -0.92, 1.84),
        tema === "dark" ? "#2e3138" : p.madeira,
        { y: 0.97, z: -w * 0.5 },
      );
      leds.por(new THREE.CylinderGeometry(w * 0.624, w * 0.624, 0.045, 48, 1, true, -0.9, 1.8), "#4cd08a", {
        y: 0.1,
        z: -w * 0.49,
      });
      b.caixa(0.5, 0.32, 0.03, "#111318", { x: -0.7, y: 1.22, z: 0.05, ry: 0.2 }, 0.012);
      b.caixa(0.3, 0.14, 0.08, "#1b1d22", { x: 0.7, y: 1.07, z: 0.25, rx: -0.3 }, 0.02);
      const luz = new THREE.Mesh(
        new THREE.RingGeometry(w * 0.45, w * 0.75, 48, 1, Math.PI * 1.1, Math.PI * 0.8).rotateX(-Math.PI / 2),
        o.pulsos.recepcao,
      );
      luz.position.set(m.x, 0.04, m.z - w * 0.4);
      o.raiz.add(luz);
      break;
    }
    case "totem": {
      // Por aqui chegam e saem as mensagens do WhatsApp.
      b.caixa(0.7, 1.7, 0.14, "#15181d", { y: 0.9 }, 0.05);
      b.caixa(0.8, 0.06, 0.44, "#22252b", { y: 0.03 }, 0.02);
      leds.caixa(0.6, 1.25, 0.012, "#0f3b2a", { y: 1, z: 0.072 }, 0);
      for (const [y, x, w, cor] of [
        [1.45, -0.06, 0.4, "#e9f7ef"],
        [1.24, 0.08, 0.34, "#4cd08a"],
        [1.03, -0.04, 0.44, "#e9f7ef"],
        [0.82, 0.1, 0.3, "#4cd08a"],
        [0.61, -0.08, 0.34, "#e9f7ef"],
      ] as const) {
        leds.caixa(w, 0.13, 0.014, cor, { x, y, z: 0.08 }, 0.05);
      }
      break;
    }
    case "planta": {
      const r = sorteio(hashUnitario(`${m.x.toFixed(1)}:${m.z.toFixed(1)}`));
      r();
      f.cilindro(0.17, 0.36, p.vaso, { y: 0.19 }, 0.23, 24);
      f.cilindro(0.2, 0.02, "#4a3628", { y: 0.365 }, 0.2, 20);
      const n = 15;
      for (let i = 0; i < n; i += 1) {
        const ang = i * 2.4 + r() * 0.5;
        const sobe = 0.25 + (i / n) * 0.95;
        const comp = 0.34 + r() * 0.2;
        const g = new THREE.SphereGeometry(1, 8, 6).scale(0.09, 0.012, comp / 2).translate(0, 0, comp / 2);
        verde.por(g, ["#3f8a4b", "#57a85f", "#2f6f3f"][i % 3]!, {
          y: 0.38 + sobe * 0.62,
          ry: ang,
          rx: -sobe * 0.95,
        });
      }
      for (let i = 0; i < 4; i += 1)
        verde.cilindro(
          0.012,
          0.6,
          "#3a6b3c",
          {
            x: Math.cos(i * 1.6) * 0.03,
            y: 0.62,
            z: Math.sin(i * 1.6) * 0.03,
            rz: Math.cos(i * 1.6) * 0.08,
            rx: Math.sin(i * 1.6) * 0.08,
          },
          0.01,
          6,
        );
      break;
    }
  }
}
