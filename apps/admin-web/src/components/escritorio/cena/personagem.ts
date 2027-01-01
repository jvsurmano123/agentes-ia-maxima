import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Lugar } from "../../../lib/escritorio/planta";
import { hashUnitario } from "../../../lib/mapa-hierarquia";
import { vestir, type Vestida } from "./aparencia";
import type { Acervo } from "./acervo";

export type Pose = "sentado" | "digitando" | "andando" | "falando" | "ouvindo" | "parado" | "cafe";

/** Altura do assento: o quadril do boneco sentado fica aqui. */
export const ALTURA_ASSENTO = 0.47;
export const ALTURA_CABECA = 1.5;
type Lado = "E" | "D";
const LADOS: readonly Lado[] = ["E", "D"];
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

const prontas = new Map<string, THREE.BufferGeometry>();
function juntarPecas(acervo: Acervo, lista: readonly Vestida[]): THREE.BufferGeometry {
  const partes = lista.flatMap(({ peca, cor, aspereza, luz = 0 }) => {
    const base = acervo.bonecos.get(peca);
    if (!base) return [];
    const g = base.clone();
    const n = g.getAttribute("position").count;
    const oc = g.getAttribute("oclusao");
    const c = new THREE.Color(cor);
    const cores = new Float32Array(n * 3);
    const acab = new Float32Array(n * 4);
    for (let i = 0; i < n; i += 1) {
      const o = luz ? 1 : 0.3 + 0.7 * oc.getX(i);
      cores.set([c.r * o, c.g * o, c.b * o], i * 3);
      acab.set([aspereza, 0, luz, 0], i * 4);
    }
    g.deleteAttribute("oclusao");
    g.setAttribute("color", new THREE.BufferAttribute(cores, 3));
    g.setAttribute("acabamento", new THREE.BufferAttribute(acab, 4));
    return [g];
  });
  const junto = mergeGeometries(partes);
  for (const p of partes) p.dispose();
  return junto;
}

const suave = (t: number) => t * t * (3 - 2 * t);
/** Ruído lento entre -1 e 1, diferente para cada semente. */
const vago = (t: number, s: number) =>
  Math.sin(t * 0.9 + s * 7.3) * 0.5 + Math.sin(t * 0.53 + s * 3.1) * 0.35 + Math.sin(t * 1.7 + s) * 0.15;

/** Um agente: esqueleto, roupa e as poses que a cena pede. */
export class Personagem {
  readonly raiz = new THREE.Group();
  readonly alvoClique: THREE.Mesh;
  pose: Pose = "sentado";
  /** 1 = na cadeira, 0 = em pé. A cena anima este valor ao sentar e levantar. */
  sentado = 1;
  /** Metros por segundo de verdade: o passo acompanha, e o pé não desliza. */
  velocidade = 0;
  /** Para onde olhar, em coordenadas do mundo. */
  olharPara: THREE.Vector3 | null = null;
  /** Enquanto for verdade, a boca mexe e as mãos gesticulam. */
  falando = false;

  private readonly osso = new Map<string, THREE.Bone>();
  private readonly repouso = new Map<string, THREE.Vector3>();
  private readonly escala: number;
  private readonly fase: number;
  private readonly papel: THREE.Mesh;
  private readonly caneca: THREE.Group;
  private passada = 0;
  private amplitude = 1;
  private piscada = 0;
  private proximaPiscada: number;
  private peso: Record<Pose, number> = { sentado: 1, digitando: 0, andando: 0, falando: 0, ouvindo: 0, parado: 0, cafe: 0 };
  private voz = 0;
  private rumoCabeca = new THREE.Vector2();
  private readonly maos: Record<Lado, THREE.Vector3> = { E: V(0.27, 0.4, 0.05), D: V(-0.27, 0.4, 0.05) };

  constructor(
    readonly lugar: Pick<Lugar, "agenteId" | "papel">,
    acervo: Acervo,
    material: THREE.Material,
    sombra: THREE.Material,
  ) {
    const chave = `${lugar.agenteId}:${lugar.papel}`;
    const g = prontas.get(chave) ?? juntarPecas(acervo, vestir(lugar));
    prontas.set(chave, g);
    this.fase = hashUnitario(lugar.agenteId) * 40;
    this.proximaPiscada = 1 + (this.fase % 3);

    const lista: THREE.Bone[] = [];
    for (const o of acervo.ossos) {
      const b = new THREE.Bone();
      b.name = o.nome;
      const pai = o.pai ? acervo.ossos.find((x) => x.nome === o.pai) : undefined;
      b.position.copy(pai ? o.em.clone().sub(pai.em) : o.em);
      if (o.pai) this.osso.get(o.pai)?.add(b);
      this.osso.set(o.nome, b);
      this.repouso.set(o.nome, o.em.clone());
      lista.push(b);
    }
    const corpo = new THREE.SkinnedMesh(g, material);
    corpo.add(lista[0] as THREE.Bone);
    corpo.updateMatrixWorld(true);
    corpo.bind(new THREE.Skeleton(lista));
    corpo.castShadow = true;
    corpo.receiveShadow = true;
    corpo.frustumCulled = false;

    this.papel = new THREE.Mesh(
      new THREE.BoxGeometry(0.2, 0.012, 0.27),
      new THREE.MeshStandardMaterial({ color: "#b9b6ad", roughness: 0.9 }),
    );
    this.papel.castShadow = true;
    this.papel.visible = false;
    this.osso.get("tronco")?.add(this.papel);
    this.caneca = new THREE.Group();
    const copo = new THREE.Mesh(
      new THREE.CylinderGeometry(0.034, 0.03, 0.08, 18),
      new THREE.MeshStandardMaterial({ color: "#c9c6bf", roughness: 0.4 }),
    );
    copo.castShadow = true;
    this.caneca.add(copo);
    this.caneca.visible = false;
    this.caneca.position.set(0.02, -0.07, 0.045);
    this.osso.get("maoD")?.add(this.caneca);

    const mancha = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 0.8).rotateX(-Math.PI / 2), sombra);
    mancha.position.y = 0.02;
    mancha.renderOrder = 2;
    this.alvoClique = new THREE.Mesh(new THREE.CapsuleGeometry(0.34, 0.8, 3, 8), new THREE.MeshBasicMaterial({ visible: false }));
    this.alvoClique.position.y = 0.75;
    this.alvoClique.userData.agenteId = lugar.agenteId;
    this.raiz.add(corpo, mancha, this.alvoClique);
    this.escala = lugar.papel === "max" ? 1.24 : lugar.papel === "diretor" ? 1.14 : 1.1;
    this.raiz.scale.setScalar(this.escala);
  }

  levarPapel(sim: boolean): void {
    this.papel.visible = sim;
  }

  /** Altura de onde sai o balão. */
  get topo(): number {
    return ALTURA_CABECA * this.escala + this.sentado * (ALTURA_ASSENTO - 0.43 * this.escala);
  }

  private b(nome: string): THREE.Bone {
    return this.osso.get(nome) as THREE.Bone;
  }

  /** Dobra duas juntas para a ponta chegar em `alvo` (espaço do pai da primeira). `joelho` diz para que lado dobra. */
  private alcancar(a: string, b: string, c: string, paiEm: THREE.Vector3, alvo: THREE.Vector3, joelho: THREE.Vector3): void {
    const A = this.repouso.get(a) as THREE.Vector3;
    const B = this.repouso.get(b) as THREE.Vector3;
    const C = this.repouso.get(c) as THREE.Vector3;
    const ini = A.clone().sub(paiEm);
    const l1 = B.distanceTo(A);
    const l2 = C.distanceTo(B);
    const d = alvo.clone().sub(ini);
    const dist = THREE.MathUtils.clamp(d.length(), Math.abs(l1 - l2) + 0.01, l1 + l2 - 0.004);
    d.normalize();
    const cos = (l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * dist);
    const lado = joelho.clone().addScaledVector(d, -joelho.dot(d)).normalize();
    const meio = d
      .clone()
      .multiplyScalar(cos * l1)
      .addScaledVector(lado, Math.sqrt(Math.max(0, 1 - cos * cos)) * l1);
    const q1 = new THREE.Quaternion().setFromUnitVectors(B.clone().sub(A).normalize(), meio.clone().normalize());
    this.b(a).quaternion.copy(q1);
    const resto = d.multiplyScalar(dist).sub(meio).applyQuaternion(q1.clone().invert()).normalize();
    this.b(b).quaternion.setFromUnitVectors(C.clone().sub(B).normalize(), resto);
  }

  animar(tempo: number, dt: number, calmo: boolean): void {
    const t = (calmo ? 0 : tempo) + this.fase;
    const k = calmo ? 1 : 1 - Math.exp(-dt * 8);
    for (const p of Object.keys(this.peso) as Pose[]) this.peso[p] += ((p === this.pose ? 1 : 0) - this.peso[p]) * k;
    this.voz += ((this.falando ? 1 : 0) - this.voz) * (calmo ? 1 : 1 - Math.exp(-dt * 6));
    const w = this.peso;
    const senta = suave(this.sentado);
    const pe = 1 - senta;

    // Respiração, balanço do corpo e passo
    const respira = Math.sin(t * 1.7) * 0.004;
    // Mais rápido, passo maior: o pé apoiado fica parado no chão em vez de deslizar.
    this.amplitude = THREE.MathUtils.clamp(this.velocidade / 1.6, 0.8, 1.5);
    this.passada = (this.passada + (this.velocidade * dt) / (0.571 * this.amplitude * this.escala)) % 1;
    const ciclo = this.passada * Math.PI * 2;
    const anda = w.andando * pe;
    const quadril = this.b("quadril");
    const altura = THREE.MathUtils.lerp(0.43 - 0.012 * anda, ALTURA_ASSENTO / this.escala, senta);
    quadril.position.set(
      Math.sin(ciclo) * 0.016 * anda + vago(t * 0.5, 2) * 0.008 * pe * (1 - anda),
      altura + respira * 0.5 + Math.abs(Math.cos(ciclo)) * 0.022 * anda,
      -0.02 * senta,
    );
    quadril.rotation.set(0, Math.sin(ciclo) * 0.13 * anda, Math.sin(ciclo) * 0.045 * anda);
    const inclina = 0.1 * w.digitando + 0.075 * anda - 0.06 * w.sentado * senta + 0.05 * w.falando + vago(t * 0.4, 5) * 0.02;
    const tronco = this.b("tronco");
    tronco.rotation.set(
      inclina,
      -Math.sin(ciclo) * 0.24 * anda + vago(t * 0.6, 1) * (0.05 + 0.09 * this.voz),
      -Math.sin(ciclo) * 0.03 * anda + vago(t * 0.5, 3) * 0.018,
    );
    tronco.scale.setScalar(1 + respira);

    this.cabeca(t, dt, calmo, inclina, anda);
    for (const lado of LADOS) {
      this.perna(lado, ciclo, anda, senta);
      this.braco(lado, t, ciclo, anda, senta, k, calmo);
    }
    if (this.papel.visible) {
      this.papel.position.set(0.0, 0.03, 0.245);
      this.papel.rotation.set(0.42, 0, 0);
    }
    this.caneca.visible = this.pose === "cafe";
  }

  private cabeca(t: number, dt: number, calmo: boolean, inclina: number, anda: number): void {
    const w = this.peso;
    let gira = vago(t * 0.55, 4) * (0.2 + 0.14 * w.parado);
    let baixa = 0.03 + vago(t * 0.4, 8) * 0.05;
    // Digitando, o olhar vai de um monitor ao outro em saltos, como gente.
    const tela = Math.sign(Math.sin(t * 0.7) + 0.35 * Math.sin(t * 1.9)) * 0.2;
    gira = THREE.MathUtils.lerp(gira, tela, w.digitando);
    baixa += 0.1 * w.digitando + 0.03 * anda;
    if (this.olharPara) {
      const p = this.raiz.worldToLocal(this.olharPara.clone());
      const a = Math.atan2(p.x, p.z);
      if (Math.abs(a) < 2.2) {
        gira = THREE.MathUtils.clamp(a, -1.05, 1.05) + vago(t, 4) * 0.04;
        baixa = THREE.MathUtils.clamp((1.05 - p.y) * 0.35, -0.3, 0.35);
      }
    }
    // Concordar com a cabeça enquanto ouve; dar ênfase enquanto fala.
    baixa += Math.max(0, Math.sin(t * 5.4)) * 0.11 * w.ouvindo * (Math.sin(t * 0.8) > 0.1 ? 1 : 0);
    baixa += Math.sin(t * 6.3) * 0.045 * this.voz;
    const k = calmo ? 1 : 1 - Math.exp(-dt * 7);
    this.rumoCabeca.x += (gira - this.rumoCabeca.x) * k;
    this.rumoCabeca.y += (baixa - this.rumoCabeca.y) * k;
    this.b("cabeca").rotation.set(
      this.rumoCabeca.y - inclina * 0.7,
      this.rumoCabeca.x,
      vago(t * 0.45, 9) * 0.05 + Math.sin(t * 3.1) * 0.035 * this.voz,
    );

    this.proximaPiscada -= dt;
    if (this.proximaPiscada < 0) {
      this.piscada = 1;
      this.proximaPiscada = 1.8 + ((t * 7919) % 1) * 3.4;
    }
    this.piscada = Math.max(0, this.piscada - dt * 7);
    this.b("olhos").scale.y = calmo ? 1 : 1 - 0.92 * Math.sin(Math.min(1, this.piscada) * Math.PI);
    const fala = calmo ? 0 : Math.max(0, Math.sin(t * 15) * 0.6 + Math.sin(t * 9.3) * 0.5) * this.voz;
    this.b("boca").scale.set(1 - fala * 0.25, 1 + fala * 3.2, 1);
  }

  private perna(lado: Lado, ciclo: number, anda: number, senta: number): void {
    const s = lado === "E" ? 1 : -1;
    const quadril = this.b("quadril");
    const em = this.repouso.get("quadril") as THREE.Vector3;
    // Pé no chão volta reto; pé no ar faz o arco.
    const f = (((ciclo / (Math.PI * 2) + (lado === "E" ? 0 : 0.5)) % 1) + 1) % 1;
    const apoio = f < 0.56;
    const u = apoio ? f / 0.56 : (f - 0.56) / 0.44;
    const z = apoio ? THREE.MathUtils.lerp(0.15, -0.17, u) : THREE.MathUtils.lerp(-0.17, 0.15, suave(u));
    const y = apoio ? 0 : Math.sin(u * Math.PI) * 0.085;
    const pisa = apoio
      ? THREE.MathUtils.lerp(-0.28, 0.1, Math.min(1, u * 3)) + Math.max(0, u - 0.7) * 1.5
      : THREE.MathUtils.lerp(0.55, -0.28, u);
    const emPe = V(s * (0.088 - 0.022 * anda), 0.085 + y * anda, -0.004 + z * anda * this.amplitude);
    const naCadeira = V(s * 0.1, 0.17, 0.22);
    const alvo = emPe.lerp(naCadeira, senta).sub(V(quadril.position.x, quadril.position.y, quadril.position.z));
    alvo.applyQuaternion(quadril.quaternion.clone().invert());
    this.alcancar(`coxa${lado}`, `canela${lado}`, `pe${lado}`, em, alvo, V(s * 0.12, 0.35 * senta, 1));
    // O pé fica paralelo ao chão, não à canela.
    const q = quadril.quaternion
      .clone()
      .multiply(this.b(`coxa${lado}`).quaternion)
      .multiply(this.b(`canela${lado}`).quaternion)
      .invert();
    this.b(`pe${lado}`)
      .quaternion.copy(q)
      .multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(pisa * anda + 0.12 * senta, s * 0.1, 0)));
  }

  private braco(lado: Lado, t: number, ciclo: number, anda: number, senta: number, k: number, calmo: boolean): void {
    const s = lado === "E" ? 1 : -1;
    const w = this.peso;
    const voz = this.voz;
    const fase = lado === "E" ? 0 : Math.PI;
    // Cada pose diz onde a mão quer estar (a partir do chão, com o tronco reto).
    const solto = V(s * 0.268, 0.425 + 0.006 * Math.sin(t * 1.7), 0.04);
    const noColo = V(s * 0.13, 0.545, 0.2);
    const passo = Math.sin(ciclo + fase);
    const andando = V(s * 0.235, 0.455 + Math.max(0, -passo) * 0.06, 0.03 - passo * 0.15 * this.amplitude);
    // Teclado: cada mão bate no seu ritmo; de vez em quando a direita vai ao mouse.
    const bate = Math.max(0, Math.sin(t * (13 + s * 1.7) + s) * Math.sin(t * 2.1 + s * 2)) * 0.016;
    const noMouse = lado === "D" ? THREE.MathUtils.smoothstep(Math.sin(t * 0.55), 0.72, 0.86) : 0;
    const mesa = 0.775 / this.escala;
    const teclas = V(s * (0.085 + 0.02 * Math.sin(t * 2.7 + s)), mesa + bate, 0.31).lerp(
      V(-0.27 + Math.sin(t * 1.6) * 0.015, mesa - 0.004, 0.32),
      noMouse,
    );
    // Conversa: as mãos desenham no ar, uma de cada vez.
    const enfase = Math.max(0, Math.sin(t * 2.2 + fase) + 0.25) / 1.25;
    const gesto = V(
      s * (0.2 + 0.07 * Math.sin(t * 3.1 + s)),
      0.6 + 0.16 * enfase + 0.025 * Math.sin(t * 5.7 + s),
      0.2 + 0.05 * Math.sin(t * 2.6),
    );
    const falando = solto.clone().lerp(gesto, 0.25 + 0.75 * voz);
    const pensa = lado === "D" ? V(-0.07, 0.86, 0.235) : V(-0.06, 0.6, 0.17);
    const ouvindo = solto.clone().lerp(pensa, this.fase % 2 > 1 ? 1 : 0);
    const gole = THREE.MathUtils.smoothstep(Math.sin(t * 0.8), 0.6, 0.9);
    const cafe = lado === "D" ? V(-0.17, 0.66, 0.21).lerp(V(-0.06, 0.93, 0.25), gole) : solto.clone();

    const alvo = V(0, 0, 0);
    const soma = (v: THREE.Vector3, p: number) => alvo.addScaledVector(v, p);
    soma(noColo.lerp(solto, 1 - senta), w.sentado);
    soma(teclas, w.digitando);
    soma(andando.lerp(solto, 1 - Math.max(anda, w.andando)), w.andando);
    soma(falando, w.falando);
    soma(ouvindo, w.ouvindo);
    soma(solto, w.parado);
    soma(cafe, w.cafe);
    if (this.papel.visible) alvo.copy(V(s * 0.115, 0.575 + Math.abs(Math.cos(ciclo)) * 0.01 * anda, 0.235));
    if (senta > 0.01 && (this.pose === "falando" || this.pose === "ouvindo")) alvo.y += 0.05 * senta;
    this.maos[lado].lerp(alvo, calmo ? 1 : Math.min(1, k * 1.6));

    const em = this.repouso.get("tronco") as THREE.Vector3;
    const quadril = this.b("quadril");
    const tronco = this.b("tronco");
    const p = this.maos[lado].clone().sub(quadril.position).applyQuaternion(quadril.quaternion.clone().invert());
    p.sub(tronco.position).applyQuaternion(tronco.quaternion.clone().invert());
    this.alcancar(`braco${lado}`, `antebraco${lado}`, `mao${lado}`, em, p, V(s * 0.55, -0.55, -0.75));
    const mao = this.b(`mao${lado}`);
    // Sobre o teclado e segurando papel, a palma acompanha a mesa.
    const plana = this.papel.visible ? 0.5 : Math.min(1, w.digitando + 0.4 * w.sentado * senta);
    mao.rotation.set(-0.35 * plana + 0.25 * Math.sin(t * 3.7 + s) * voz, 0, s * 0.25 * voz * enfase);
  }
}
