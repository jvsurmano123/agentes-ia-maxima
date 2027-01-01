import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { acharCaminho, type Malha } from "../../../lib/escritorio/caminho";
import type { Planta, Ponto } from "../../../lib/escritorio/planta";
import { descartar, Pecas } from "./pecas";
import { COR_CALCULO, COR_DIRETORIA, COR_ERRO, COR_ESPERA, COR_OK, type Tema, texturaBrilho } from "./visual";

/** Ponta de uma remessa: de onde ela sai (ou aonde chega) e o pedaço de chão em frente. */
export interface Ponta {
  alto: THREE.Vector3;
  chao: Ponto;
}

const CHAO = 0.05;

/** Retas com as quinas arredondadas, como um cabo bem passado. */
function arredondar(pontos: readonly THREE.Vector3[], raio: number): THREE.Vector3[] {
  const r = [pontos[0]!];
  for (let i = 1; i < pontos.length - 1; i += 1) {
    const q = pontos[i]!;
    const antes = pontos[i - 1]!.clone().sub(q);
    const depois = pontos[i + 1]!.clone().sub(q);
    const k = Math.min(raio, antes.length() / 2, depois.length() / 2);
    const a = q.clone().addScaledVector(antes.normalize(), k);
    const b = q.clone().addScaledVector(depois.normalize(), k);
    for (let u = 0; u <= 6; u += 1)
      r.push(
        a
          .clone()
          .lerp(q, u / 6)
          .lerp(q.clone().lerp(b, u / 6), u / 6),
      );
  }
  r.push(pontos.at(-1)!);
  return r;
}

function curvaDe(pontos: readonly THREE.Vector3[], raio = 0.7): THREE.CurvePath<THREE.Vector3> {
  const c = new THREE.CurvePath<THREE.Vector3>();
  const p = arredondar(pontos, raio);
  for (let i = 0; i < p.length - 1; i += 1) if (p[i]!.distanceTo(p[i + 1]!) > 1e-4) c.add(new THREE.LineCurve3(p[i], p[i + 1]));
  return c;
}

const VERTICE = `
  attribute float metros;
  attribute vec3 tom;
  varying float vMetros;
  varying vec3 vTom;
  void main() {
    vMetros = metros;
    vTom = tom;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;
/** `frente` e `cauda` em metros: a trilha acende conforme o dado passa e apaga atrás dele. */
const FRAGMENTO = `
  uniform float tempo, frente, cauda, forca, base;
  varying float vMetros;
  varying vec3 vTom;
  void main() {
    float corre = fract(vMetros * 0.9 - tempo * 1.9);
    float pulso = smoothstep(0.35, 0.95, corre) * (1.0 - smoothstep(0.95, 1.0, corre));
    float raro = fract(vMetros / 7.0 - tempo * 0.2);
    float onda = base > 0.0 ? smoothstep(0.86, 0.985, raro) * (1.0 - smoothstep(0.985, 1.0, raro)) : pulso;
    float aceso = step(vMetros, frente) * smoothstep(cauda, cauda + 2.5, vMetros);
    float a = aceso * (base > 0.0 ? base + onda * 0.75 : 0.34 + 0.66 * onda);
    if (a < 0.01) discard;
    gl_FragColor = vec4(vTom * forca * (1.0 + onda), a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

function fio(curva: THREE.CurvePath<THREE.Vector3>, raio: number, cor: string): THREE.BufferGeometry {
  const metros = curva.getLength();
  const passos = Math.max(8, Math.min(220, Math.round(metros * 7)));
  const g = new THREE.TubeGeometry(curva, passos, raio, 6);
  const uv = g.getAttribute("uv");
  const s = new Float32Array(uv.count);
  const t = new Float32Array(uv.count * 3);
  const c = new THREE.Color(cor);
  for (let i = 0; i < uv.count; i += 1) {
    s[i] = uv.getX(i) * metros;
    t.set([c.r, c.g, c.b], i * 3);
  }
  g.setAttribute("metros", new THREE.BufferAttribute(s, 1));
  g.setAttribute("tom", new THREE.BufferAttribute(t, 3));
  g.deleteAttribute("uv");
  g.deleteAttribute("normal");
  return g;
}

/** O mesmo mapa de andar, com as salas fechadas: sobra o caminho dos fios. */
function soCorredores(planta: Planta, malha: Malha): Malha {
  const bloqueada = malha.bloqueada.slice();
  const cw = planta.largura / malha.colunas;
  const cd = planta.profundidade / malha.linhas;
  for (let l = 0; l < malha.linhas; l += 1)
    for (let c = 0; c < malha.colunas; c += 1) {
      const x = malha.origem.x + (c + 0.5) * cw;
      const z = malha.origem.z + (l + 0.5) * cd;
      if (planta.salas.some((s) => Math.abs(x - s.x) < s.w / 2 + 0.1 && Math.abs(z - s.z) < s.d / 2 + 0.1))
        bloqueada[l * malha.colunas + c] = 1;
    }
  return { ...malha, bloqueada };
}

interface Remessa {
  grupo: THREE.Group;
  cabeca: THREE.Group;
  trilha: THREE.ShaderMaterial;
  anel: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  brilho: THREE.Sprite;
  curva: THREE.CurvePath<THREE.Vector3>;
  metros: number;
  inicio: number;
  duracao: number;
  chegou: boolean;
  cartao: HTMLElement;
  fim: () => void;
}

/** Os dados circulando: a rede de fios no chão e o que viaja por ela. */
export class Fluxo {
  readonly raiz = new THREE.Group();
  private readonly remessas = new Set<Remessa>();
  private readonly rede: THREE.ShaderMaterial;
  private readonly brilho = texturaBrilho();
  private readonly corpos = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4 });

  constructor(
    planta: Planta,
    private readonly malha: Malha,
    private readonly tema: Tema,
  ) {
    this.rede = this.material(tema === "dark" ? 0.16 : 0.3);
    this.rede.uniforms.frente!.value = 1e6;
    this.rede.uniforms.cauda!.value = -10;
    // Da sala de Dados sai um fio até a porta de cada sala, pelos corredores.
    const fios: THREE.BufferGeometry[] = [];
    const corredores = soCorredores(planta, malha);
    const de = planta.pontos.servidores;
    const saida = { x: de.x, z: de.z + 2.9 };
    for (const s of planta.salas) {
      if (s.tipo === "servidores") continue;
      const porta = { x: s.x, z: s.z + s.d / 2 + 0.4 };
      const p = acharCaminho(corredores, saida, porta);
      if (!p) continue;
      const pontos = [de, saida, ...p, { x: s.x, z: s.z + s.d / 2 - 0.05 }].map((q) => new THREE.Vector3(q.x, 0.034, q.z));
      fios.push(fio(curvaDe(pontos, 0.35), 0.018, COR_DIRETORIA[s.diretoria]));
    }
    if (fios.length) {
      const g = mergeGeometries(fios);
      for (const f of fios) f.dispose();
      this.raiz.add(new THREE.Mesh(g, this.rede));
    }
  }

  private material(base: number): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: {
        tempo: { value: 0 },
        frente: { value: 0 },
        cauda: { value: -3 },
        forca: { value: this.tema === "dark" ? 1.7 : 0.85 },
        base: { value: base },
      },
      vertexShader: VERTICE,
      fragmentShader: FRAGMENTO,
      transparent: true,
      depthWrite: false,
    });
  }

  /** Põe um dado na trilha. A promessa termina quando ele chega. */
  enviar(de: Ponta, para: Ponta, cor: string, tempo: number, cartao: HTMLElement): Promise<void> {
    const chao = acharCaminho(this.malha, de.chao, para.chao) ?? [para.chao];
    const pontos = [
      de.alto,
      new THREE.Vector3(de.chao.x, de.alto.y * 0.85, de.chao.z),
      ...[de.chao, ...chao].map((p) => new THREE.Vector3(p.x, CHAO, p.z)),
      new THREE.Vector3(para.chao.x, para.alto.y * 0.85, para.chao.z),
      para.alto,
    ];
    const curva = curvaDe(pontos);
    const metros = curva.getLength();
    const trilha = this.material(0);
    const grupo = new THREE.Group();
    grupo.add(new THREE.Mesh(fio(curva, 0.036, cor), trilha));

    const cabeca = new THREE.Group();
    cabeca.add(this.objeto(cor));
    const capsula = new THREE.Mesh(
      new THREE.SphereGeometry(0.25, 24, 16),
      new THREE.MeshStandardMaterial({ color: cor, transparent: true, opacity: 0.2, roughness: 0.05, depthWrite: false }),
    );
    const halo = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.brilho,
        color: cor,
        transparent: true,
        opacity: this.tema === "dark" ? 0.55 : 0.4,
        depthWrite: false,
        blending: this.tema === "dark" ? THREE.AdditiveBlending : THREE.NormalBlending,
      }),
    );
    halo.scale.setScalar(1.3);
    cabeca.add(capsula, halo);
    const anel = new THREE.Mesh(
      new THREE.RingGeometry(0.44, 0.5, 48).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: cor, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }),
    );
    anel.position.set(para.alto.x, 0.06, para.alto.z);
    grupo.add(cabeca, anel);
    this.raiz.add(grupo);
    return new Promise((fim) => {
      this.remessas.add({
        grupo,
        cabeca,
        trilha,
        anel,
        brilho: halo,
        curva,
        metros,
        inicio: tempo,
        duracao: THREE.MathUtils.clamp(metros / 6.5, 1.5, 3.4),
        chegou: false,
        cartao,
        fim,
      });
    });
  }

  /** O que viaja dentro da cápsula diz o que é antes de ler o cartão. */
  private objeto(cor: string): THREE.Mesh {
    const p = new Pecas();
    if (cor === COR_OK) {
      // Mensagem
      p.caixa(0.26, 0.17, 0.07, "#f4fff9", { y: 0.02 }, 0.035);
      p.caixa(0.05, 0.05, 0.06, "#f4fff9", { x: -0.07, y: -0.075, rz: 0.78 }, 0.006);
      for (const x of [-0.06, 0, 0.06]) p.esfera(0.018, cor, { x, y: 0.02, z: 0.037 }, 10);
    } else if (cor === COR_CALCULO) {
      // Calculadora
      p.caixa(0.19, 0.26, 0.045, "#f3eeff", {}, 0.02);
      p.caixa(0.14, 0.06, 0.01, "#2b2145", { y: 0.075, z: 0.022 }, 0.004);
      for (let i = 0; i < 9; i += 1)
        p.caixa(
          0.034,
          0.03,
          0.014,
          i === 8 ? "#e0a33f" : cor,
          { x: ((i % 3) - 1) * 0.049, y: 0.012 - Math.floor(i / 3) * 0.045, z: 0.022 },
          0.005,
        );
    } else if (cor === COR_ERRO || cor === COR_ESPERA) {
      // Documento para conferir ou aviso
      p.caixa(0.19, 0.25, 0.02, "#fffaf0", {}, 0.006);
      for (let i = 0; i < 4; i += 1)
        p.caixa(0.13 - (i % 2) * 0.03, 0.014, 0.006, "#b9ac93", { x: -(i % 2) * 0.015, y: 0.03 - i * 0.034, z: 0.011 }, 0);
      p.caixa(0.1, 0.035, 0.012, cor, { y: 0.08, z: 0.01 }, 0.006);
    } else {
      // Banco de dados
      for (const y of [-0.085, 0, 0.085]) {
        p.cilindro(0.115, 0.068, "#eafaff", { y }, 0.115, 28);
        p.cilindro(0.1165, 0.016, cor, { y: y - 0.012 }, 0.1165, 28);
      }
    }
    const m = p.malha(this.corpos);
    m.scale.setScalar(1.1);
    return m;
  }

  /** Move tudo; devolve onde está cada cartão. */
  passo(tempo: number, calmo: boolean, por: (el: HTMLElement, onde: THREE.Vector3) => void): void {
    this.rede.uniforms.tempo!.value = calmo ? 0 : tempo;
    const onde = new THREE.Vector3();
    for (const r of this.remessas) {
      const t = (tempo - r.inicio) / r.duracao;
      const anda = Math.min(1, t);
      const suave = anda * anda * (3 - 2 * anda);
      r.curva.getPointAt(calmo ? 1 : suave, r.cabeca.position);
      r.cabeca.position.y += 0.3 * Math.min(1, anda * 6) * Math.min(1, (1 - anda) * 6);
      r.cabeca.rotation.y = calmo ? 0 : tempo * 1.6;
      r.trilha.uniforms.tempo!.value = tempo;
      r.trilha.uniforms.frente!.value = calmo ? r.metros : suave * r.metros;
      const depois = Math.max(0, tempo - r.inicio - r.duracao);
      r.trilha.uniforms.cauda!.value = -2.6 + Math.max(0, suave * r.metros - 9) + (depois / 0.9) * (r.metros + 3);
      const nasce = Math.min(1, t * 7);
      r.cabeca.scale.setScalar(nasce * Math.max(0, 1 - depois / 0.35));
      r.anel.material.opacity = depois > 0 ? Math.max(0, 1 - depois / 0.9) : 0;
      r.anel.scale.setScalar(0.7 + depois * 2);
      if (t >= 1 && !r.chegou) {
        r.chegou = true;
        r.cartao.classList.add("is-chegou");
        r.fim();
      }
      // O cartão fica um instante em quem recebeu, para dar tempo de ler.
      if (depois > 1.3) {
        r.cartao.remove();
        this.raiz.remove(r.grupo);
        descartar(r.grupo, [this.corpos, this.brilho]);
        this.remessas.delete(r);
        continue;
      }
      por(r.cartao, onde.copy(r.cabeca.position).setY(r.cabeca.position.y + 0.42 + (r.chegou ? 0.55 : 0)));
    }
  }
}
