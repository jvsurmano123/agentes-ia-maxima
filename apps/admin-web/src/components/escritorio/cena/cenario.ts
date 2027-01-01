import * as THREE from "three";
import type { Movel, Planta, Retangulo, Sala } from "../../../lib/escritorio/planta";
import { hashUnitario } from "../../../lib/mapa-hierarquia";
import type { Acervo } from "./acervo";
import { materialGeral, vestirMovel } from "./materiais";
import { Pecas } from "./pecas";
import {
  COLUNAS_ATLAS,
  COR_DIRETORIA,
  LINHAS_ATLAS,
  type Paleta,
  sorteio,
  type Tema,
  type TipoPiso,
  texturaBrilho,
  texturaConversa,
  texturaJanela,
  texturaPiso,
  texturaQuadro,
  texturaSombra,
  texturaTelao,
  texturaTelas,
} from "./visual";

export const ALTURA_PAREDE = 2.5;
export const ALTURA_MESA = 0.7;
const DIREITO = new THREE.Vector3(0, 1, 0);

export interface Cenario {
  raiz: THREE.Group;
  /** Telas da mesa de cada agente: acendem quando ele trabalha. */
  telas: Map<string, THREE.Mesh>;
  /** Vira a cadeira de um agente (radianos em torno de `y`). */
  virarCadeira: (agenteId: string, rumo: number) => void;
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

/** Guarda onde cada peça do acervo aparece e desenha todas as iguais de uma vez só. */
class Almoxarifado {
  private readonly itens = new Map<string, Array<{ m: THREE.Matrix4; cor: string }>>();
  private base = new THREE.Matrix4();

  em(x: number, y: number, z: number, ry = 0): this {
    this.base.compose(
      new THREE.Vector3(x, y, z),
      new THREE.Quaternion().setFromAxisAngle(DIREITO, ry),
      new THREE.Vector3(1, 1, 1),
    );
    return this;
  }

  por(nome: string, cor = "#ffffff", x = 0, y = 0, z = 0, ry = 0, escala = 1): number {
    const m = new THREE.Matrix4().compose(
      new THREE.Vector3(x, y, z),
      new THREE.Quaternion().setFromAxisAngle(DIREITO, ry),
      new THREE.Vector3().setScalar(escala),
    );
    const lista = this.itens.get(nome) ?? [];
    lista.push({ m: m.premultiply(this.base), cor });
    this.itens.set(nome, lista);
    return lista.length - 1;
  }

  /** Como `por`, para peça que precisa de um giro fora do chão (ripa deitada na parede). */
  porMatriz(nome: string, m: THREE.Matrix4, cor = "#ffffff"): void {
    const lista = this.itens.get(nome) ?? [];
    lista.push({ m: m.clone().premultiply(this.base), cor });
    this.itens.set(nome, lista);
  }

  montar(acervo: Acervo, tema: Tema, material: THREE.Material): Map<string, THREE.InstancedMesh> {
    const r = new Map<string, THREE.InstancedMesh>();
    const cor = new THREE.Color();
    for (const [nome, lista] of this.itens) {
      const original = acervo.moveis.get(nome);
      if (!original) continue;
      const g = original.clone();
      vestirMovel(g, acervo.materiais, tema);
      const malha = new THREE.InstancedMesh(g, material, lista.length);
      lista.forEach((i, n) => {
        malha.setMatrixAt(n, i.m);
        malha.setColorAt(n, cor.set(i.cor));
      });
      malha.castShadow = true;
      malha.receiveShadow = true;
      malha.computeBoundingSphere();
      r.set(nome, malha);
    }
    return r;
  }
}

/** Tela do acervo com o pedaço certo da folha de telas. Cada metade do desenho é um monitor. */
function telaDe(acervo: Acervo, nome: string, primeira: number, segunda = primeira): THREE.BufferGeometry {
  const g = acervo.moveis.get(nome)!.clone();
  for (const a of ["slot", "oclusao"]) g.deleteAttribute(a);
  const uv = g.getAttribute("uv");
  for (let i = 0; i < uv.count; i += 1) {
    // Os quatro vértices de um retângulo moram juntos: o grupo diz de que monitor é.
    const grupo = Math.floor(i / 4);
    const tela = (grupo % 2 ? segunda : primeira) % (COLUNAS_ATLAS * LINHAS_ATLAS);
    const u = (uv.getX(i) - (grupo % 2 && uv.getX(i) >= 0.5 ? 0.5 : 0)) * 2;
    uv.setXY(
      i,
      ((tela % COLUNAS_ATLAS) + THREE.MathUtils.clamp(u, 0, 1)) / COLUNAS_ATLAS,
      1 - (Math.floor(tela / COLUNAS_ATLAS) + 1 - uv.getY(i)) / LINHAS_ATLAS,
    );
  }
  return g;
}

interface Oficina {
  a: Almoxarifado;
  acervo: Acervo;
  f: Pecas;
  raiz: THREE.Group;
  telas: Map<string, THREE.Mesh>;
  planta: Planta;
  p: Paleta;
  tema: Tema;
  atlas: THREE.Texture;
  telaEspera: THREE.Material;
  pulsos: Cenario["pulsos"];
  brilho: (x: number, z: number, w: number, d: number, cor: string, forca: number) => void;
}

export function montarCenario(planta: Planta, tema: Tema, p: Paleta, acervo: Acervo): Cenario {
  const raiz = new THREE.Group();
  const escuro = tema === "dark";
  const fosco = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0.02 });
  const atlas = texturaTelas();
  // Um pouco acima de 1: a tela acesa vaza luz em volta, a apagada não.
  const telaLigada = new THREE.MeshBasicMaterial({ map: atlas, color: new THREE.Color().setScalar(escuro ? 1.35 : 1.1) });
  const telaEspera = new THREE.MeshBasicMaterial({ map: atlas, color: escuro ? "#4b5363" : "#8f97a6" });
  const sombra = new THREE.MeshBasicMaterial({
    map: texturaSombra(),
    transparent: true,
    depthWrite: false,
    opacity: escuro ? 0.5 : 0.3,
  });
  const pulso = (cor: string) =>
    new THREE.MeshBasicMaterial({
      map: texturaBrilho(),
      color: cor,
      transparent: true,
      opacity: 0.1,
      depthWrite: false,
      blending: escuro ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
  const pulsos = { servidores: pulso("#4fd1ff"), calculo: pulso("#b58cff"), recepcao: pulso("#4cd08a") };
  const telas = new Map<string, THREE.Mesh>();
  const f = new Pecas();
  const leds = new Pecas();
  const a = new Almoxarifado();
  const { largura: W, profundidade: D } = planta;

  const brilhos: Array<{ m: THREE.Matrix4; cor: THREE.Color }> = [];
  const brilho: Oficina["brilho"] = (x, z, w, d, cor, forca) =>
    brilhos.push({
      m: new THREE.Matrix4().compose(new THREE.Vector3(x, 0.026, z), new THREE.Quaternion(), new THREE.Vector3(w, 1, d)),
      cor: new THREE.Color(cor).multiplyScalar(forca * p.brilhoLed),
    });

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
        roughness: tipo === "carpete" ? 0.97 : tipo === "madeira" ? 0.48 : 0.36,
        metalness: 0.02,
      }),
    );
    m.position.set(r.x, y, r.z);
    m.receiveShadow = true;
    raiz.add(m);
  };

  // Laje, piso geral e paredes
  f.caixa(W + 0.5, 0.5, D + 0.5, p.laje, { y: -0.262 }, 0.08);
  piso({ x: 0, z: 0, w: W, d: D }, escuro ? "ladrilho" : "madeira", p.piso, 0);
  const H = ALTURA_PAREDE;
  f.caixa(W + 0.5, H, 0.25, p.parede, { y: H / 2 - 0.01, z: -D / 2 - 0.125 }, 0.03);
  f.caixa(0.25, H, D + 0.5, p.parede, { x: -W / 2 - 0.125, y: H / 2 - 0.01 }, 0.03);
  f.caixa(W + 0.54, 0.06, 0.3, p.paredeTopo, { y: H, z: -D / 2 - 0.125 }, 0.02);
  f.caixa(0.3, 0.06, D + 0.54, p.paredeTopo, { x: -W / 2 - 0.125, y: H }, 0.02);
  f.caixa(W + 0.5, 0.36, 0.2, p.parede, { y: 0.1, z: D / 2 + 0.15 }, 0.05);
  f.caixa(0.2, 0.36, D + 0.5, p.parede, { x: W / 2 + 0.15, y: 0.1 }, 0.05);
  for (const [w, d, x, z] of [
    [W, 0.03, 0, -D / 2 + 0.015],
    [0.03, D, -W / 2 + 0.015, 0],
  ] as const)
    f.caixa(w, 0.12, d, p.paredeTopo, { x, y: 0.06, z }, 0.008);

  // Salas: tapete de canto redondo e fio de luz em volta
  for (const s of planta.salas) {
    const cor = COR_DIRETORIA[s.diretoria];
    const aberta = s.tipo === "setor" || s.tipo === "comando" || s.tipo === "recepcao";
    if (aberta) {
      piso(
        { ...s, w: s.w - 0.1, d: s.d - 0.1 },
        "carpete",
        misturar(p.tapete, cor, escuro ? (s.tipo === "setor" ? 0.012 : 0.02) : s.tipo === "setor" ? 0.08 : 0.1),
        0.012,
        0.5,
      );
      leds.por(aro(s.w - 0.1, s.d - 0.1, 0.5, 0.05), cor, { x: s.x, y: 0.022, z: s.z });
      for (const lado of [-1, 1]) {
        brilho(s.x, s.z + (lado * s.d) / 2, s.w * 1.1, 1.5, cor, 0.1);
        brilho(s.x + (lado * s.w) / 2, s.z, 1.5, s.d * 1.1, cor, 0.1);
      }
    } else {
      piso(
        s,
        s.tipo === "reuniao" ? "carpete" : s.tipo === "cafe" && !escuro ? "madeira" : "ladrilho",
        s.tipo === "cafe" ? p.pisoCafe : misturar(p.tapete, cor, escuro ? 0.012 : 0.05),
        0.008,
      );
    }
  }

  const o: Oficina = { a, acervo, f, raiz, telas, planta, p, tema, atlas, telaEspera, pulsos, brilho };
  paredes(o);
  for (const m of planta.moveis) mobilia(m, o);

  // Cadeiras: uma malha só, mas cada uma gira com quem senta
  const cadeiraDe = new Map<string, number>();
  a.em(0, 0, 0);
  for (const l of planta.lugares) {
    const cor = COR_DIRETORIA[planta.salas.find((s) => s.id === l.salaId)!.diretoria];
    cadeiraDe.set(
      l.agenteId,
      a.por("cadeira", l.papel === "max" ? "#5e6ad2" : misturar(p.cadeira, cor, escuro ? 0.42 : 0.5), l.x, 0, l.z, l.rot),
    );
  }

  const geral = materialGeral();
  geral.side = THREE.DoubleSide;
  const malhas = a.montar(acervo, tema, geral);
  for (const m of malhas.values()) raiz.add(m);
  const cadeiras = malhas.get("cadeira");
  // Ela se mexe: o volume calculado na montagem não serve para decidir se está na tela.
  if (cadeiras) cadeiras.frustumCulled = false;
  const matriz = new THREE.Matrix4();
  const giro = new THREE.Quaternion();
  const rumos = new Map<string, number>(planta.lugares.map((l) => [l.agenteId, l.rot]));
  const onde = new Map(planta.lugares.map((l) => [l.agenteId, new THREE.Vector3(l.x, 0, l.z)]));
  const um = new THREE.Vector3(1, 1, 1);

  raiz.add(f.malha(fosco));
  const malhaLeds = leds.malha(
    new THREE.MeshBasicMaterial({ vertexColors: true, color: new THREE.Color().setScalar(escuro ? 1.15 : 1) }),
    false,
  );
  malhaLeds.receiveShadow = false;
  raiz.add(malhaLeds, comManchas(planta, sombra), comBrilhos(brilhos, escuro));

  return {
    raiz,
    telas,
    telaLigada,
    telaEspera,
    sombra,
    pulsos,
    virarCadeira: (id, rumo) => {
      const n = cadeiraDe.get(id);
      if (n === undefined || !cadeiras || Math.abs((rumos.get(id) ?? 0) - rumo) < 1e-4) return;
      rumos.set(id, rumo);
      cadeiras.setMatrixAt(n, matriz.compose(onde.get(id)!, giro.setFromAxisAngle(DIREITO, rumo), um));
      cadeiras.instanceMatrix.needsUpdate = true;
    },
  };
}

/** Poças de luz colorida no chão, todas numa malha só. */
function comBrilhos(lista: ReadonlyArray<{ m: THREE.Matrix4; cor: THREE.Color }>, escuro: boolean): THREE.InstancedMesh {
  const malha = new THREE.InstancedMesh(
    new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({
      map: texturaBrilho(),
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      opacity: escuro ? 1 : 0.5,
    }),
    lista.length,
  );
  lista.forEach((b, i) => {
    malha.setMatrixAt(i, b.m);
    malha.setColorAt(i, b.cor);
  });
  malha.renderOrder = 2;
  malha.computeBoundingSphere();
  return malha;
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

const CORES_DETALHE = ["#e7e8ea", "#c4574d", "#3f6fb5", "#e0a33f", "#4f9a6c", "#7864ad"];

/** Paredes: janelas, ripas acústicas, painel de ferramentas e relógio, conforme o espaço. */
function paredes(o: Oficina): void {
  const { a, planta } = o;
  const x = -planta.largura / 2;
  const vista = new THREE.MeshBasicMaterial({ map: texturaJanela(o.tema) });
  const janela = (px: number, y: number, pz: number, ry: number) => {
    a.em(px, y, pz, ry).por("janela");
    const g = o.acervo.moveis.get("janela")!;
    // Da janela, só os vidros: são os vértices marcados como tela.
    const vidro = soTela(g, o.acervo.materiais);
    const m = new THREE.Mesh(vidro, vista);
    m.position.set(px, y, pz);
    m.rotation.y = ry;
    m.translateZ(0.002);
    o.raiz.add(m);
  };
  const ripas = (px: number, pz: number, ry: number, colunas: number, linhas: number, base: number) => {
    for (let c = 0; c < colunas; c += 1)
      for (let l = 0; l < linhas; l += 1) {
        const d = (c - (colunas - 1) / 2) * 0.5;
        const deitada = (c + l) % 2 === 0;
        const m = new THREE.Matrix4().makeRotationZ(deitada ? Math.PI / 2 : 0);
        a.em(px + Math.cos(ry) * d, base + l * 0.5, pz - Math.sin(ry) * d, ry).porMatriz("painel_acustico", m);
      }
  };
  const fim = planta.profundidade / 2 - 0.8;
  let n = 0;
  for (let z = -planta.profundidade / 2 + 6.2; z + 3.4 < fim; z += 3.7, n += 1) {
    const meio = z + 1.7;
    if (n % 3 === 0) {
      janela(x + 0.03, 1.5, meio, Math.PI / 2);
      a.em(x + 0.24, 0, meio, Math.PI / 2).por("estante", CORES_DETALHE[n % 6], 0, 0, 0, 0, 0.62);
    } else if (n % 3 === 1) {
      ripas(x + 0.012, meio, Math.PI / 2, 6, 3, 1);
      a.em(x + 0.02, 0, meio, Math.PI / 2);
      a.por("planta_espada", "#ffffff", -1.2, 0, 0.3);
      a.por("lixeira", "#ffffff", 1.25, 0, 0.25);
    } else {
      a.em(x + 0.02, 0, meio, Math.PI / 2);
      a.por("painel_ferramentas", "#3f6fb5", -0.6, 1.45);
      a.por("relogio", "#ffffff", 0.75, 1.75);
      a.por("caixas", "#ffffff", -0.5, 0, 0.35);
      a.por("quadro_pe", "#ffffff", 0.95, 0, 0.35);
    }
  }
  // Parede do fundo: cada sala com a sua cara
  const fundo = -planta.profundidade / 2;
  for (const s of planta.salas) {
    if (Math.abs(s.z - s.d / 2 - fundo) > 0.5) continue;
    if (s.tipo === "reuniao") for (const lado of [-1, 1]) ripas(s.x + lado * 2.45, fundo + 0.012, 0, 3, 4, 0.6);
    if (s.tipo === "servidores") {
      a.em(s.x, 2.24, fundo + 0.6);
      for (let i = 0; i < Math.floor(s.w); i += 1) a.por("eletrocalha", "#ffffff", -s.w / 2 + 0.5 + i);
    }
    if (s.tipo === "cafe") a.em(s.x - 3.9, 2.05, fundo + 0.02).por("relogio");
  }
}

/** Só os triângulos de vidro ou tela de uma peça, prontos para receber uma imagem. */
function soTela(g: THREE.BufferGeometry, slots: readonly string[]): THREE.BufferGeometry {
  const tela = slots.indexOf("tela");
  const s = g.getAttribute("slot");
  const idx = g.getIndex()!;
  const quais: number[] = [];
  for (let i = 0; i < idx.count; i += 3)
    if (s.getX(idx.getX(i)) === tela) quais.push(idx.getX(i), idx.getX(i + 1), idx.getX(i + 2));
  const r = new THREE.BufferGeometry();
  for (const n of ["position", "normal", "uv"]) r.setAttribute(n, g.getAttribute(n).clone());
  r.setIndex(quais);
  return r;
}

/** Mesa de trabalho com o que cada um deixa em cima dela. Quem senta fica em `-z` e olha para `+z`. */
function estacao(o: Oficina, m: Movel, modelo: "mesa" | "mesa_diretor" | "mesa_max", w: number, rot: number): void {
  const { a } = o;
  const r = sorteio(hashUnitario(m.agenteId ?? `${m.x}:${m.z}`));
  for (let i = 0; i < 3; i += 1) r();
  const sala = o.planta.salas.find((s) => s.id === m.salaId)!;
  const cor = modelo === "mesa_max" ? "#8b93ff" : COR_DIRETORIA[sala.diretoria];
  const uma = () => CORES_DETALHE[Math.floor(r() * CORES_DETALHE.length) % CORES_DETALHE.length]!;
  a.em(m.x, 0, m.z, rot).por(modelo, cor);
  o.brilho(m.x, m.z, modelo === "mesa" ? 2.5 : 3.3, 2.4, cor, modelo === "mesa" ? 0.3 : 0.42);

  const primeira = Math.floor(r() * 8);
  const tela = new THREE.Mesh(
    telaDe(o.acervo, modelo === "mesa_max" ? "telas_max" : "telas", primeira, primeira + 3),
    o.telaEspera,
  );
  tela.position.set(m.x, 0, m.z);
  tela.rotation.y = rot;
  o.raiz.add(tela);
  if (m.agenteId) o.telas.set(m.agenteId, tela);

  const y = ALTURA_MESA;
  const ponta = w / 2 - 0.16;
  if (modelo === "mesa_max") {
    a.por("caneca", "#5e6ad2", 0.62, y, -0.12, 0.6);
    a.por("papeis", "#ffffff", -0.66, y, -0.14, 0.2);
    return;
  }
  // Lado esquerdo na frente, direito na frente e os dois fundos: cada canto sorteia o seu objeto.
  if (r() > 0.25) a.por("caneca", uma(), -ponta + 0.05, y, -0.2 + r() * 0.08, r() * 6);
  const frente = r();
  if (frente > 0.62) a.por("papeis", "#ffffff", ponta - 0.04, y, -0.16, 0.25 - r() * 0.5);
  else if (frente > 0.4) a.por("livros", "#ffffff", ponta - 0.04, y, -0.1, r() * 0.6);
  else if (frente > 0.2) a.por("suporte_fone", uma(), ponta - 0.02, y, -0.12, -0.5);
  const fundoE = r();
  if (fundoE > 0.6) a.por("planta_mesa", "#ffffff", -ponta + 0.02, y, 0.18, r() * 6);
  else if (fundoE > 0.3) a.por("luminaria", uma(), -ponta + 0.02, y, 0.16, 2.6);
  else a.por("bonequinho", uma(), -ponta + 0.02, y, 0.14, Math.PI);
  const fundoD = r();
  if (fundoD > 0.6) a.por("canetas", "#ffffff", ponta - 0.02, y, 0.16);
  else if (fundoD > 0.35) a.por("bonequinho", uma(), ponta - 0.02, y, 0.16, Math.PI - 0.4);
  else if (fundoD > 0.15) a.por("planta_mesa", "#ffffff", ponta - 0.02, y, 0.2, r() * 6);
}

function telao(o: Oficina, m: Movel, titulo: string, cor: string, suspenso: boolean): void {
  const escala = m.w / 3.2;
  const y = suspenso ? 1.55 : 1.42;
  o.a.em(m.x, y, m.z).por("telao", cor, 0, 0, 0, 0, escala);
  if (!suspenso) {
    o.a.em(m.x, 0, m.z - 0.06);
    for (const s of [-1, 1]) o.a.por("pe_telao", "#ffffff", s * m.w * 0.34);
    o.brilho(m.x, m.z + 0.8, m.w * 1.2, 2, cor, 0.26);
  }
  const g = soTela(o.acervo.moveis.get("telao")!, o.acervo.materiais).scale(escala, escala, escala);
  const malha = new THREE.Mesh(
    g,
    new THREE.MeshBasicMaterial({
      map: texturaTelao(titulo, cor),
      color: new THREE.Color().setScalar(o.tema === "dark" ? 1.2 : 1),
    }),
  );
  malha.position.set(m.x, y, m.z + 0.003);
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
  o.f.em({ x: m.x, z: m.z });
  const c = emX ? m.w : m.d;
  const n = Math.max(1, Math.round(c / 1.7));
  for (let i = 0; i <= n; i += 1) {
    const t = -c / 2 + (i * c) / n;
    o.f.caixa(0.06, h, 0.06, "#1a1c21", emX ? { x: t, y: h / 2 } : { z: t, y: h / 2 }, 0.01);
  }
  for (const y of [0.03, h]) o.f.caixa(emX ? c + 0.06 : 0.07, 0.06, emX ? 0.07 : c + 0.06, "#1a1c21", { y }, 0.01);
  o.f.em({});
}

function mobilia(m: Movel, o: Oficina): void {
  const { a, f, p, tema } = o;
  const escuro = tema === "dark";
  const aqui = () => a.em(m.x, 0, m.z, m.rot);
  const r = hashUnitario(`${m.tipo}:${m.x.toFixed(1)}:${m.z.toFixed(1)}`);
  switch (m.tipo) {
    case "mesa": {
      estacao(o, m, "mesa", m.w, m.rot);
      // A divisória é uma só entre as duas mesas: sai pela de trás.
      if (m.rot === 0) {
        const cor = COR_DIRETORIA[o.planta.salas.find((s) => s.id === m.salaId)!.diretoria];
        a.em(m.x, 0, m.z + m.d / 2).por("divisoria", misturar(p.divisoria, cor, 0.3));
      }
      break;
    }
    case "mesa-diretor":
      // Do Diretor do setor (mesa em pé, olhando para a equipe) ou do Auditor e do Arquiteto.
      estacao(o, m, "mesa_diretor", Math.max(m.w, m.d), m.d > m.w ? Math.PI / 2 : 0);
      break;
    case "mesa-max":
      estacao(o, m, "mesa_max", m.w, 0);
      break;
    case "rack": {
      aqui().por("rack");
      const luz = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 2.8), o.pulsos.servidores);
      luz.position.set(m.x, 1, m.z + m.d / 2 + 0.03);
      o.raiz.add(luz);
      o.brilho(m.x, m.z + 1.1, 1.7, 2.2, r > 0.5 ? "#4fc8ff" : "#8f7bff", 0.34);
      break;
    }
    case "console": {
      const naSala = m.salaId === "calculo";
      a.em(m.x, 0, m.z, m.d > m.w ? -Math.PI / 2 : 0).por(
        "console",
        naSala ? "#b58cff" : "#4fc8ff",
        0,
        0,
        0,
        0,
        naSala ? 1 : 1.1,
      );
      if (!naSala) break;
      // Cálculo em cima do terminal, como projeção
      const holo = new THREE.Mesh(
        telaDe(o.acervo, "projecao", Math.round(Math.abs(m.x * 3)) % 8),
        new THREE.MeshBasicMaterial({
          map: o.atlas,
          color: new THREE.Color("#c9b0ff").multiplyScalar(escuro ? 1.3 : 1),
          transparent: true,
          opacity: 0.86,
          side: THREE.DoubleSide,
          depthWrite: false,
        }),
      );
      holo.position.set(m.x, 1.34, m.z + 0.02);
      holo.scale.setScalar(0.95);
      o.raiz.add(holo);
      const luz = new THREE.Mesh(new THREE.PlaneGeometry(1.8, 1.5), o.pulsos.calculo);
      luz.position.set(m.x, 1.3, m.z + 0.05);
      o.raiz.add(luz);
      o.brilho(m.x, m.z + 0.7, 2, 1.8, "#b58cff", 0.32);
      break;
    }
    case "telao": {
      const sala: Sala = o.planta.salas.find((s) => s.id === m.salaId)!;
      const zap = sala.tipo === "recepcao";
      const titulo = zap ? "Atendimento WhatsApp" : sala.tipo === "reuniao" ? "Resultado do mês" : "Comando do Max";
      telao(o, m, titulo, zap ? "#4cd08a" : sala.tipo === "reuniao" ? "#4fd1ff" : "#8b93ff", sala.tipo === "reuniao");
      break;
    }
    case "quadro": {
      f.caixa(m.w, 1.35, 0.05, p.metal, { x: m.x, y: 1.55, z: m.z }, 0.02);
      const malha = new THREE.Mesh(
        new THREE.PlaneGeometry(m.w - 0.1, 1.25),
        new THREE.MeshStandardMaterial({ map: texturaQuadro(), color: escuro ? "#a9a9a9" : "#ffffff", roughness: 0.5 }),
      );
      malha.position.set(m.x, 1.55, m.z + 0.03);
      malha.receiveShadow = true;
      o.raiz.add(malha);
      break;
    }
    case "vidro":
      vidro(o, m);
      break;
    case "parede":
      f.caixa(m.w, ALTURA_PAREDE - 0.1, m.d + 0.3, p.parede, { x: m.x, y: (ALTURA_PAREDE - 0.1) / 2, z: m.z - 0.15 }, 0.03);
      f.caixa(m.w + 0.05, 0.05, m.d + 0.34, p.paredeTopo, { x: m.x, y: ALTURA_PAREDE - 0.09, z: m.z - 0.15 }, 0.015);
      break;
    case "mesa-reuniao":
      aqui().por("mesa_reuniao");
      for (let i = 0; i < 6; i += 1) {
        const s = i < 3 ? -1 : 1;
        const x = ((i % 3) - 1) * 1.05;
        a.por(
          "cadeira",
          misturar(p.cadeira, "#5e6ad2", 0.3),
          x,
          0,
          s * (m.d / 2 + 0.34),
          (s > 0 ? Math.PI : 0) + Math.sin(i * 7) * 0.3,
        );
        if (i % 2 === 0) a.por("notebook", "#ffffff", x, 0.725, s * 0.44, s > 0 ? 0 : Math.PI);
        else a.por("papeis", "#ffffff", x, 0.725, s * 0.46, s * 0.15);
        if (i % 3 === 1) a.por("caneca", CORES_DETALHE[i], x + 0.26, 0.725, s * 0.36);
      }
      break;
    case "balcao-cafe":
      aqui().por("balcao_cafe");
      o.brilho(m.x, m.z + 1, m.w * 1.2, 2.4, "#ffc98a", 0.22);
      break;
    case "mesa-cafe":
      aqui().por("mesa_cafe", r > 0.5 ? "#e0a33f" : "#c4574d");
      break;
    case "puff":
      a.em(m.x, 0, m.z, -0.5 + r).por("puff", r > 0.5 ? "#e07f3c" : "#3f97b8");
      break;
    case "sofa":
      aqui().por("sofa", "#4f9a78");
      break;
    case "mesa-centro":
      aqui().por("mesa_centro");
      break;
    case "arcade": {
      aqui().por("arcade", "#7b4fc4");
      const tela = new THREE.Mesh(
        soTela(o.acervo.moveis.get("arcade")!, o.acervo.materiais),
        new THREE.MeshBasicMaterial({ map: o.atlas, color: new THREE.Color("#ffb4ee").multiplyScalar(1.3) }),
      );
      tela.position.set(m.x, 0.002, m.z + 0.003);
      o.raiz.add(tela);
      o.brilho(m.x, m.z + 0.8, 1.9, 1.7, "#c77bff", 0.4);
      break;
    }
    case "maquina":
      aqui().por("maquina", "#b8433c");
      o.brilho(m.x, m.z + 0.8, 1.8, 1.6, "#ffd9a0", 0.26);
      break;
    case "bebedouro":
      aqui().por("bebedouro");
      break;
    case "balcao-recepcao": {
      aqui().por("balcao_recepcao", "#4cd08a");
      o.brilho(m.x, m.z + 0.9, m.w * 1.25, 2.6, "#4cd08a", 0.42);
      const luz = new THREE.Mesh(new THREE.PlaneGeometry(m.w * 1.3, 2.8).rotateX(-Math.PI / 2), o.pulsos.recepcao);
      luz.position.set(m.x, 0.04, m.z + 0.9);
      o.raiz.add(luz);
      break;
    }
    case "totem": {
      // Por aqui chegam e saem as mensagens do WhatsApp.
      aqui().por("totem");
      const tela = new THREE.Mesh(
        soTela(o.acervo.moveis.get("totem")!, o.acervo.materiais),
        new THREE.MeshBasicMaterial({ map: texturaConversa(), color: new THREE.Color().setScalar(escuro ? 1.1 : 1) }),
      );
      tela.position.set(m.x, 0, m.z + 0.002);
      o.raiz.add(tela);
      o.brilho(m.x, m.z + 0.5, 2, 1.8, "#4cd08a", 0.5);
      break;
    }
    case "estante":
      aqui().por("estante", CORES_DETALHE[Math.floor(r * 6)]);
      break;
    case "quadro-pe":
      aqui().por("quadro_pe");
      break;
    case "carrinho":
      aqui().por("carrinho");
      break;
    case "caixas":
      a.em(m.x - 0.2, 0, m.z).por("caixas");
      break;
    case "impressora":
      aqui().por("impressora");
      break;
    case "planta":
      a.em(m.x, 0, m.z, r * 6).por(
        r < 0.45 ? "planta_folhagem" : r < 0.72 ? "planta_arvore" : "planta_espada",
        "#ffffff",
        0,
        0,
        0,
        0,
        0.95 + r * 0.15,
      );
      break;
  }
}
