import * as THREE from "three";
import type { Lugar } from "../../../lib/escritorio/planta";
import { hashUnitario } from "../../../lib/mapa-hierarquia";
import { Pecas } from "./pecas";
import { sorteio } from "./visual";

export type Pose = "sentado" | "digitando" | "andando" | "falando" | "ouvindo" | "parado";

export interface MateriaisPersonagem {
  fosco: THREE.Material;
  brilho: THREE.Material;
  luz: THREE.Material;
}

const PELES = ["#f3c9a5", "#e8b48c", "#d19a70", "#a9714b", "#7d4e33", "#f6d5b8"];
const CABELOS = ["#2a1f1b", "#4b3022", "#7a4a2a", "#b5834a", "#d9b36a", "#8d8f96", "#6d2f22", "#1c1d22"];
const ROUPAS = ["#3f6fb5", "#c4574d", "#4f9a6c", "#e0a33f", "#7b63b8", "#4aa5b5", "#d3d6db", "#39404d", "#c77c9f", "#8a6a4f"];
const CALCAS = ["#2c3344", "#3a3f49", "#4b5a78", "#5b4a3c", "#23262d"];

type Cabelo = "curto" | "espetado" | "longo" | "coque" | "cacheado" | "bone" | "chapeu" | "capacete" | "careca";
interface Aparencia {
  especie: "pessoa" | "robo" | "urso" | "coelho" | "gato";
  pele: string;
  cabelo: string;
  estilo: Cabelo;
  roupa: string;
  calca: string;
  oculos: boolean;
  fone: boolean;
  barba: boolean;
  terno: boolean;
}

/** A aparência sai do id do agente: é sempre a mesma pessoa, em qualquer navegador. */
function aparencia(l: Lugar): Aparencia {
  const r = sorteio(hashUnitario(`${l.agenteId}:rosto`));
  for (let i = 0; i < 3; i += 1) r();
  const um = <T>(lista: readonly T[]): T => lista[Math.floor(r() * lista.length) % lista.length]!;
  const estilos: Cabelo[] = [
    "curto",
    "curto",
    "espetado",
    "longo",
    "longo",
    "coque",
    "cacheado",
    "cacheado",
    "bone",
    "chapeu",
    "careca",
  ];
  const a: Aparencia = {
    especie: "pessoa",
    pele: um(PELES),
    cabelo: um(CABELOS),
    estilo: um(estilos),
    roupa: um(ROUPAS),
    calca: um(CALCAS),
    oculos: r() < 0.34,
    fone: r() < 0.24,
    barba: r() < 0.2,
    terno: l.papel === "diretor",
  };
  const bicho = r();
  if (l.papel === "especialista") {
    if (bicho < 0.16) a.especie = "robo";
    else if (bicho < 0.21) a.especie = "urso";
    else if (bicho < 0.25) a.especie = "coelho";
    else if (bicho < 0.29) a.especie = "gato";
  }
  if (a.estilo === "longo" || a.estilo === "coque") a.barba = false;
  if (l.papel === "max") return { ...a, especie: "robo", roupa: "#5e6ad2" };
  if (l.papel === "auditor")
    return {
      ...a,
      estilo: "chapeu",
      oculos: true,
      terno: true,
      roupa: "#4a4f5c",
      cabelo: "#3a3d46",
      fone: false,
    };
  if (l.papel === "arquiteto") return { ...a, estilo: "capacete", roupa: "#e0a33f", fone: false };
  return a;
}

function cabelo(p: Pecas, a: Aparencia): void {
  const c = a.cabelo;
  const touca = (escala = 1.06, corte = 1.75) =>
    p.por(new THREE.SphereGeometry(0.3 * escala, 26, 16, 0, Math.PI * 2, 0, corte), c, {
      y: 0.285,
      z: -0.025,
      rx: -0.38,
      sx: 1.02,
    });
  const franja = () => {
    for (let i = 0; i < 5; i += 1) {
      const t = (i - 2) / 2;
      p.esfera(
        0.085,
        c,
        {
          x: t * 0.19,
          y: 0.455 - Math.abs(t) * 0.055,
          z: 0.215 - Math.abs(t) * 0.07,
          sx: 1.05,
          sy: 0.72,
          sz: 0.62,
          rz: -t * 0.5,
        },
        12,
      );
    }
  };
  switch (a.estilo) {
    case "curto":
      touca();
      franja();
      break;
    case "espetado":
      touca();
      for (let i = 0; i < 17; i += 1) {
        const ang = i * 2.4;
        const raio = Math.sqrt(i / 17) * 0.24;
        p.por(new THREE.ConeGeometry(0.075, 0.19, 8), c, {
          x: Math.cos(ang) * raio,
          y: 0.58 - raio * 0.42,
          z: Math.sin(ang) * raio - 0.02,
          rx: Math.sin(ang) * raio * 3.2,
          rz: -Math.cos(ang) * raio * 3.2,
        });
      }
      break;
    case "longo":
      touca(1.08, 1.85);
      franja();
      p.capsula(0.17, 0.24, c, { y: 0.1, z: -0.17, sx: 1.55, sz: 0.72 });
      for (const s of [-1, 1]) p.capsula(0.065, 0.26, c, { x: s * 0.265, y: 0.14, z: 0.01 });
      break;
    case "coque":
      touca();
      franja();
      p.esfera(0.13, c, { y: 0.64, z: -0.08 });
      break;
    case "cacheado": {
      const r = sorteio(0.43);
      for (let i = 0; i < 34; i += 1) {
        const y = 1 - (i / 33) * 1.05;
        const raio = Math.sqrt(Math.max(0, 1 - y * y));
        const ang = i * 2.4;
        const z = Math.sin(ang) * raio;
        if (z > 0.55 && y < 0.55) continue;
        p.esfera(
          0.085 + r() * 0.03,
          c,
          {
            x: Math.cos(ang) * raio * 0.285,
            y: 0.29 + y * 0.28,
            z: z * 0.27 - 0.03,
          },
          10,
        );
      }
      break;
    }
    case "bone":
      touca(1.03, 1.9);
      p.por(new THREE.SphereGeometry(0.325, 24, 12, 0, Math.PI * 2, 0, 1.35), a.roupa, { y: 0.31, rx: -0.12 });
      p.cilindro(0.2, 0.025, a.roupa, { y: 0.4, z: 0.3, sz: 0.8, rx: 0.14 });
      break;
    case "chapeu":
      touca(1.03, 1.9);
      p.cilindro(0.43, 0.03, "#7c6f63", { y: 0.46, rx: -0.07 }, 0.43, 30);
      p.cilindro(0.27, 0.2, "#7c6f63", { y: 0.56, rx: -0.07 }, 0.22, 26);
      p.cilindro(0.274, 0.05, "#2b2724", { y: 0.49, rx: -0.07 }, 0.268, 26);
      break;
    case "capacete":
      touca(1.02, 1.9);
      p.por(new THREE.SphereGeometry(0.345, 26, 14, 0, Math.PI * 2, 0, 1.45), "#ffc83d", { y: 0.3, rx: -0.1 });
      p.cilindro(0.38, 0.025, "#ffc83d", { y: 0.35, z: 0.03, rx: -0.1 }, 0.38, 28);
      p.caixa(0.07, 0.06, 0.58, "#f0b41f", { y: 0.625, z: -0.03 }, 0.025);
      break;
    case "careca":
      p.por(new THREE.SphereGeometry(0.308, 24, 10, 0, Math.PI * 2, 1.25, 0.62), c, { y: 0.28, z: -0.03, rx: -0.3 });
      break;
  }
}

function rosto(f: Pecas, b: Pecas, a: Aparencia): void {
  const bicho = a.especie !== "pessoa";
  for (const s of [-1, 1]) {
    b.esfera(0.04, "#15110f", { x: s * 0.108, y: 0.27, z: 0.272, sy: 1.28, sz: 0.5 }, 14);
    b.esfera(0.013, "#ffffff", { x: s * 0.108 + 0.014, y: 0.293, z: 0.291 }, 8);
    if (!bicho) {
      f.capsula(0.011, 0.05, a.cabelo, {
        x: s * 0.112,
        y: 0.355,
        z: 0.276,
        rz: Math.PI / 2 - s * 0.16,
      });
      f.esfera(0.055, a.pele, { x: s * 0.3, y: 0.25, z: -0.01, sx: 0.55 }, 12);
    }
    f.esfera(0.035, "#ee9c86", { x: s * 0.175, y: 0.185, z: 0.233, sy: 0.55, sz: 0.3 }, 10);
  }
  if (!bicho) {
    f.esfera(0.026, a.pele, { y: 0.215, z: 0.297 }, 10);
    f.por(new THREE.TorusGeometry(0.045, 0.008, 6, 12, Math.PI * 0.8), "#8c4a3b", { y: 0.165, z: 0.275, rz: Math.PI * 1.1 });
    if (a.barba) f.por(new THREE.SphereGeometry(0.3, 22, 12, 0, Math.PI, 1.9, 0.85), a.cabelo, { y: 0.272, z: 0.008 });
    if (a.oculos) {
      for (const s of [-1, 1])
        b.por(new THREE.TorusGeometry(0.073, 0.011, 8, 22), "#1b1b1f", {
          x: s * 0.108,
          y: 0.265,
          z: 0.293,
        });
      b.capsula(0.009, 0.05, "#1b1b1f", { y: 0.27, z: 0.308, rz: Math.PI / 2 });
    }
  }
}

function montarCabeca(a: Aparencia, l: Lugar): { f: Pecas; b: Pecas; luz: Pecas } {
  const f = new Pecas();
  const b = new Pecas();
  const luz = new Pecas();
  if (a.especie === "robo") {
    const max = l.papel === "max";
    b.esfera(0.325, "#eef0f4", { y: 0.28, sy: 0.96 }, 30);
    b.esfera(0.27, "#0b0e16", { y: 0.275, z: 0.095, sx: 0.98, sy: 0.78, sz: 0.94 }, 26);
    for (const s of [-1, 1]) {
      luz.capsula(0.025, 0.045, max ? "#aab2ff" : "#6fe9ff", {
        x: s * 0.09,
        y: 0.285,
        z: 0.345,
      });
      b.cilindro(0.085, 0.06, max ? "#5e6ad2" : "#9aa3b1", {
        x: s * 0.325,
        y: 0.28,
        rz: Math.PI / 2,
      });
    }
    b.cilindro(0.01, 0.13, "#9aa3b1", { y: 0.64 });
    luz.esfera(0.035, max ? "#8b93ff" : "#ff8a7a", { y: 0.71 }, 12);
    return { f, b, luz };
  }
  if (a.especie !== "pessoa") {
    const cor = a.especie === "urso" ? "#9c6f4d" : a.especie === "coelho" ? "#f2b3c8" : "#f0ebe3";
    f.esfera(0.3, cor, { y: 0.27, sy: 0.95 }, 26);
    f.esfera(0.12, a.especie === "urso" ? "#d9b894" : "#ffffff", {
      y: 0.185,
      z: 0.222,
      sy: 0.72,
      sz: 0.72,
    });
    b.esfera(0.032, "#2a1d1a", { y: 0.225, z: 0.308, sy: 0.75 }, 10);
    for (const s of [-1, 1]) {
      if (a.especie === "coelho") {
        f.capsula(0.06, 0.24, cor, {
          x: s * 0.12,
          y: 0.68,
          z: -0.02,
          rz: -s * 0.14,
        });
        f.capsula(0.032, 0.2, "#fbdde6", {
          x: s * 0.122,
          y: 0.68,
          z: 0.03,
          rz: -s * 0.14,
        });
      } else if (a.especie === "gato")
        f.por(new THREE.ConeGeometry(0.1, 0.17, 4), "#8a7568", {
          x: s * 0.185,
          y: 0.54,
          rz: -s * 0.34,
          ry: Math.PI / 4,
        });
      else {
        f.esfera(0.095, cor, { x: s * 0.22, y: 0.5 }, 14);
        f.esfera(0.055, "#d9b894", { x: s * 0.222, y: 0.5, z: 0.055 }, 10);
      }
    }
    rosto(f, b, a);
    return { f, b, luz };
  }
  f.esfera(0.3, a.pele, { y: 0.27, sy: 0.97, sz: 0.97 }, 30);
  cabelo(f, a);
  rosto(f, b, a);
  if (a.fone) {
    const cor = a.cabelo === "#1c1d22" ? "#d8dbe2" : "#2a2d35";
    b.por(new THREE.TorusGeometry(0.335, 0.024, 8, 28, Math.PI), cor, {
      y: 0.28,
    });
    for (const s of [-1, 1]) b.cilindro(0.09, 0.07, cor, { x: s * 0.325, y: 0.26, rz: Math.PI / 2 });
  }
  return { f, b, luz };
}

const QUADRIL = 0.38;
const OMBRO = 0.72;
export const ALTURA_CABECA = 1.5;
/** Quanto a pessoa sobe ao sentar na cadeira. */
const ASSENTO = 0.12;

/** Um agente: corpo articulado, com as poses que a cena pede. */
export class Personagem {
  readonly raiz = new THREE.Group();
  readonly alvoClique: THREE.Mesh;
  pose: Pose = "sentado";
  private readonly corpo = new THREE.Group();
  private readonly cabeca = new THREE.Group();
  private readonly bracos: [THREE.Group, THREE.Group];
  private readonly pernas: [THREE.Group, THREE.Group];
  private readonly papel: THREE.Mesh;
  private readonly fase: number;
  private sentado = 1;

  constructor(
    readonly lugar: Lugar,
    mat: MateriaisPersonagem,
    sombra: THREE.Material,
  ) {
    const a = aparencia(lugar);
    this.fase = hashUnitario(lugar.agenteId) * 20;
    const robo = a.especie === "robo";
    const pele = robo
      ? "#dfe3ea"
      : a.especie === "urso"
        ? "#9c6f4d"
        : a.especie === "coelho"
          ? "#f2b3c8"
          : a.especie === "gato"
            ? "#f0ebe3"
            : a.pele;
    const pano = robo && lugar.papel !== "max" ? "#e6e9ef" : a.roupa;
    const calca = robo ? "#aeb6c4" : a.calca;
    const matCorpo = robo ? mat.brilho : mat.fosco;

    const tronco = new Pecas();
    tronco.capsula(0.17, 0.2, pano, { y: QUADRIL + 0.2, sx: 1.12, sz: 0.86 });
    tronco.esfera(0.17, calca, {
      y: QUADRIL + 0.03,
      sx: 1.1,
      sy: 0.62,
      sz: 0.86,
    });
    if (robo) {
      tronco.caixa(0.2, 0.13, 0.05, "#2a3040", { y: QUADRIL + 0.27, z: 0.145 }, 0.03);
      tronco.caixa(0.26, 0.28, 0.1, "#c5ccd8", { y: QUADRIL + 0.24, z: -0.17 }, 0.04);
    } else if (a.terno) {
      tronco.por(new THREE.ConeGeometry(0.075, 0.2, 3), "#f6f6f7", {
        y: OMBRO - 0.05,
        z: 0.125,
        rx: Math.PI - 0.12,
        sz: 0.4,
      });
      tronco.caixa(0.032, 0.17, 0.014, "#b5483f", { y: OMBRO - 0.1, z: 0.157 }, 0.006);
    } else {
      tronco.por(new THREE.TorusGeometry(0.085, 0.022, 8, 18), new THREE.Color(pano).multiplyScalar(0.72), {
        y: OMBRO + 0.035,
        rx: Math.PI / 2,
      });
    }
    this.corpo.add(tronco.malha(matCorpo));
    if (robo)
      this.corpo.add(
        new Pecas()
          .caixa(0.13, 0.022, 0.02, lugar.papel === "max" ? "#aab2ff" : "#6fe9ff", { y: QUADRIL + 0.28, z: 0.172 }, 0.008)
          .malha(mat.luz, false),
      );

    const membro = (lado: number, x: number, y: number, montar: (p: Pecas) => void) => {
      const g = new THREE.Group();
      g.position.set(x * lado, y, 0);
      const p = new Pecas();
      montar(p);
      g.add(p.malha(matCorpo));
      this.corpo.add(g);
      return g;
    };
    const braco = (s: number) =>
      membro(s, 0.215, OMBRO - 0.03, (p) => {
        p.capsula(0.054, 0.2, pano, { y: -0.12 });
        p.esfera(0.06, pele, { y: -0.285 }, 12);
      });
    const perna = (s: number) =>
      membro(s, 0.09, QUADRIL, (p) => {
        p.capsula(0.072, 0.2, calca, { y: -0.14 });
        p.caixa(0.13, 0.085, 0.21, robo ? "#8d97a8" : "#2b2624", { y: -0.335, z: 0.035 }, 0.04);
      });
    this.bracos = [braco(-1), braco(1)];
    this.pernas = [perna(-1), perna(1)];

    this.papel = new Pecas().caixa(0.2, 0.26, 0.012, "#fbfbf7", {}, 0.004).malha(mat.fosco);
    this.papel.position.set(0, -0.3, 0.06);
    this.papel.rotation.x = 1.2;
    this.papel.visible = false;
    this.bracos[1].add(this.papel);

    const { f, b, luz } = montarCabeca(a, lugar);
    this.cabeca.position.y = OMBRO + 0.04;
    if (!f.vazio) this.cabeca.add(f.malha(mat.fosco));
    if (!b.vazio) this.cabeca.add(b.malha(mat.brilho));
    if (!luz.vazio) this.cabeca.add(luz.malha(mat.luz, false));
    this.corpo.add(this.cabeca);

    const mancha = new THREE.Mesh(new THREE.PlaneGeometry(0.85, 0.85), sombra);
    mancha.rotation.x = -Math.PI / 2;
    mancha.position.y = 0.032;
    mancha.renderOrder = 2;

    this.alvoClique = new THREE.Mesh(new THREE.CapsuleGeometry(0.36, 0.8, 3, 8), new THREE.MeshBasicMaterial({ visible: false }));
    this.alvoClique.position.y = 0.75;
    this.alvoClique.userData.agenteId = lugar.agenteId;
    this.raiz.add(this.corpo, mancha, this.alvoClique);
    const escala = lugar.papel === "max" ? 1.3 : lugar.papel === "diretor" ? 1.18 : 1.13;
    this.raiz.scale.setScalar(escala);
  }

  levarPapel(sim: boolean): void {
    this.papel.visible = sim;
  }

  /** Altura de onde sai o balão. */
  get topo(): number {
    return ALTURA_CABECA * this.raiz.scale.y + this.corpo.position.y;
  }

  animar(tempo: number, dt: number, calmo: boolean): void {
    const t = tempo + this.fase;
    const senta = this.pose === "sentado" || this.pose === "digitando" ? 1 : 0;
    const k = 1 - Math.exp(-dt * 9);
    this.sentado += (senta - this.sentado) * k;
    let bracoE = 0.06;
    let bracoD = 0.06;
    let pernaE = -1.45 * this.sentado;
    let pernaD = -1.45 * this.sentado;
    let pulo = 0;
    let cabX = 0;
    let cabY = calmo ? 0 : Math.sin(t * 0.5) * 0.14;
    let cabZ = 0;
    let tronco = 0;
    const s = calmo ? 0 : 1;
    switch (this.pose) {
      case "andando": {
        const c = t * 9.5;
        pernaE += Math.sin(c) * 0.75;
        pernaD -= Math.sin(c) * 0.75;
        bracoE = -Math.sin(c) * 0.6;
        bracoD = this.papel.visible ? -1.05 : Math.sin(c) * 0.6;
        pulo = Math.abs(Math.cos(c)) * 0.045;
        cabY = 0;
        cabZ = Math.sin(c) * 0.035;
        tronco = 0.07;
        break;
      }
      case "digitando":
        bracoE = -1.18 + Math.sin(t * 13) * 0.07 * s;
        bracoD = -1.18 + Math.cos(t * 15) * 0.07 * s;
        cabX = 0.1 + Math.sin(t * 1.7) * 0.03 * s;
        cabY *= 0.5;
        tronco = 0.09;
        break;
      case "sentado":
        bracoE = bracoD = -0.95;
        cabX = 0.04 + Math.sin(t * 0.9) * 0.03 * s;
        break;
      case "falando":
        bracoE = -0.55 + Math.sin(t * 4.2) * 0.42 * s;
        bracoD = -0.75 + Math.cos(t * 3.4) * 0.5 * s;
        cabX = Math.sin(t * 5) * 0.06 * s;
        cabY *= 0.4;
        pulo = Math.abs(Math.sin(t * 4)) * 0.012 * s;
        break;
      case "ouvindo":
        cabX = 0.05 + Math.max(0, Math.sin(t * 3)) * 0.13 * s;
        cabZ = 0.07;
        cabY = 0;
        break;
      case "parado":
        pulo = Math.sin(t * 1.8) * 0.006 * s;
        break;
    }
    const ir = (o: THREE.Object3D, x: number) => {
      o.rotation.x += (x - o.rotation.x) * (1 - Math.exp(-dt * 16));
    };
    ir(this.bracos[0], bracoE);
    ir(this.bracos[1], bracoD);
    ir(this.pernas[0], pernaE);
    ir(this.pernas[1], pernaD);
    this.bracos[0].rotation.z = -0.13;
    this.bracos[1].rotation.z = 0.13;
    this.cabeca.rotation.x += (cabX - this.cabeca.rotation.x) * k;
    this.cabeca.rotation.y += (cabY - this.cabeca.rotation.y) * k;
    this.cabeca.rotation.z += (cabZ - this.cabeca.rotation.z) * k;
    this.corpo.rotation.x += (tronco - this.corpo.rotation.x) * k;
    this.corpo.position.y = this.sentado * ASSENTO + pulo;
  }
}
