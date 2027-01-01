import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { SMAAPass } from "three/examples/jsm/postprocessing/SMAAPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { N8AOPass } from "n8ao";
import { acharCaminho, criarMalha, type Malha } from "../../../lib/escritorio/caminho";
import type { Lugar, Planta, Ponto } from "../../../lib/escritorio/planta";
import type { Acervo } from "./acervo";
import { ALTURA_PAREDE, type Cenario, montarCenario } from "./cenario";
import { Fluxo, type Ponta } from "./fluxo";
import { materialGeral } from "./materiais";
import { descartar } from "./pecas";
import { Personagem, type Pose } from "./personagem";
import { COR_DIRETORIA, PALETAS, type Tema } from "./visual";

const VELOCIDADE = 1.9;
/** Ninguém leva mais que isto para atravessar o escritório: quem está longe aperta o passo. */
const TEMPO_MAX_CAMINHADA = 6;
/** Ao lado da cadeira: por onde se levanta e se senta. */
const AO_LADO = 0.52;

/** Um trecho de sentar ou levantar. */
interface Trecho {
  de: THREE.Vector3;
  para: THREE.Vector3;
  rumo: number;
  sentadoDe: number;
  sentadoPara: number;
  inicio: number;
  duracao: number;
  fim: () => void;
}

/** Um agente em cena: o boneco, onde está e para onde vai. */
export class Ator {
  readonly boneco: Personagem;
  poseSentado: Pose = "sentado";
  caminho: Ponto[] = [];
  velocidade = VELOCIDADE;
  rumo: number | null = null;
  naCadeira = true;
  chegou: (() => void) | null = null;
  /** Cada ator faz uma coisa por vez; quem pede depois espera. */
  fila: Promise<unknown> = Promise.resolve();
  ocupado = 0;
  trecho: Trecho | null = null;
  /** Enquanto senta ou levanta, ninguém muda o rumo dele. */
  transicao: Promise<void> | null = null;
  falaAte = 0;

  constructor(
    readonly lugar: Lugar,
    boneco: Personagem,
  ) {
    this.boneco = boneco;
  }
  get id(): string {
    return this.lugar.agenteId;
  }
  get pos(): THREE.Vector3 {
    return this.boneco.raiz.position;
  }
}

interface Balao {
  el: HTMLElement;
  seguir: () => THREE.Vector3;
  ate: number;
}
export interface OpcoesCena {
  planta: Planta;
  acervo: Acervo;
  tema: Tema;
  calmo: boolean;
  aoEscolher: (agenteId: string | null) => void;
  /** Traduz o agente para o texto da etiqueta. */
  nomeDe: (agenteId: string) => string;
}

export type LugarComum = "servidores" | "calculo" | "recepcao";
const NOME_LUGAR: Record<LugarComum, string> = { servidores: "Dados", calculo: "Cálculo", recepcao: "WhatsApp" };

/** O palco: desenha, anima e sabe andar, falar e mandar dados. O que acontece é o `Maestro` que decide. */
export class CenaEscritorio {
  readonly atores = new Map<string, Ator>();
  calmo: boolean;
  seguir = false;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly cena = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(24, 1, 1, 400);
  private readonly controles: OrbitControls;
  private readonly malha: Malha;
  private readonly cenario: Cenario;
  private readonly camadas: HTMLElement;
  private readonly placas: Array<{ el: HTMLElement; pos: THREE.Vector3 }> = [];
  private readonly etiquetas = new Map<string, HTMLElement>();
  private readonly baloes = new Map<string, Balao>();
  private readonly fluxo: Fluxo;
  private readonly composicao: EffectComposer;
  private readonly oclusao: N8AOPass;
  private readonly bloom: UnrealBloomPass;
  private readonly esperas: Array<{ em: number; ok: () => void }> = [];
  private readonly observador: ResizeObserver;
  private readonly alvo = new THREE.Vector3();
  private readonly destaque: THREE.Mesh;
  private quadro = 0;
  private ultimo = 0;
  private tempo = 0;
  private morta = false;
  private escolhido: string | null = null;
  private sobre: string | null = null;
  private distanciaCheia = 60;
  private irPara: { alvo: THREE.Vector3; distancia: number } | null = null;
  private mexeuEm = -Infinity;
  private seguindoAte = 0;
  private medidas: number[] = [];
  private nivel = 3;
  private contagem = 0;
  private readonly pulsoAte: Record<LugarComum, number> = {
    servidores: 0,
    calculo: 0,
    recepcao: 0,
  };
  private readonly pixels: number;

  constructor(
    private readonly caixa: HTMLElement,
    private readonly op: OpcoesCena,
  ) {
    this.calmo = op.calmo;
    const paleta = PALETAS[op.tema];
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: "high-performance",
    });
    // Tela comum também ganha um pouco de folga: é o que tira o serrilhado das linhas finas.
    this.pixels = THREE.MathUtils.clamp(window.devicePixelRatio || 1, 1.5, 2);
    this.renderer.setPixelRatio(this.pixels);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = op.tema === "dark" ? 1.18 : 0.88;
    this.renderer.domElement.className = "esc-canvas";
    this.renderer.domElement.setAttribute("aria-hidden", "true");
    caixa.appendChild(this.renderer.domElement);
    this.camadas = document.createElement("div");
    this.camadas.className = "esc-camadas";
    caixa.appendChild(this.camadas);

    this.cena.background = new THREE.Color(paleta.fundo);
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const sala = new RoomEnvironment();
    this.cena.environment = pmrem.fromScene(sala, 0.05).texture;
    this.cena.environmentIntensity = paleta.ambiente;
    sala.dispose();
    pmrem.dispose();

    const { largura: W, profundidade: D } = op.planta;
    this.cena.add(new THREE.HemisphereLight("#eef3ff", op.tema === "dark" ? "#31353f" : "#d8c3a5", paleta.ceu));
    const sol = new THREE.DirectionalLight(op.tema === "dark" ? "#fff1dd" : "#fff4e2", paleta.sol);
    sol.position.set(W * 0.42, 30, D * 0.12);
    sol.target.position.set(0, 0, 0);
    sol.castShadow = true;
    sol.shadow.mapSize.setScalar(Math.min(window.innerWidth, window.innerHeight) < 600 ? 2048 : 4096);
    sol.shadow.bias = -0.0004;
    sol.shadow.normalBias = 0.03;
    sol.shadow.radius = 5;
    const raio = Math.hypot(W, D) / 2 + 1;
    Object.assign(sol.shadow.camera, {
      left: -raio,
      right: raio,
      top: raio,
      bottom: -raio,
      near: 1,
      far: 90,
    });
    this.cena.add(sol, sol.target);
    const contra = new THREE.DirectionalLight("#8fb7ff", op.tema === "dark" ? 0.55 : 0.25);
    contra.position.set(-20, 16, 24);
    this.cena.add(contra);

    this.cenario = montarCenario(op.planta, op.tema, paleta, op.acervo);
    this.cena.add(this.cenario.raiz);
    this.malha = criarMalha(op.planta);

    this.fluxo = new Fluxo(op.planta, this.malha, op.tema);
    this.cena.add(this.fluxo.raiz);

    const mat = materialGeral({ borda: op.tema === "dark" ? 0.2 : 0.08 });
    for (const lugar of op.planta.lugares) {
      const boneco = new Personagem(lugar, op.acervo, mat, this.cenario.sombra);
      const ator = new Ator(lugar, boneco);
      boneco.raiz.position.set(lugar.x, 0, lugar.z);
      boneco.raiz.rotation.y = lugar.rot;
      this.cena.add(boneco.raiz);
      this.atores.set(lugar.agenteId, ator);
    }

    this.destaque = new THREE.Mesh(
      new THREE.RingGeometry(0.42, 0.5, 40).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({
        color: "#8b93ff",
        transparent: true,
        opacity: 0.95,
        toneMapped: false,
        depthWrite: false,
      }),
    );
    this.destaque.visible = false;
    this.destaque.renderOrder = 4;
    this.cena.add(this.destaque);

    // Oclusão (cantos mais escuros), brilho das luzes e acabamento final, nesta ordem.
    this.composicao = new EffectComposer(this.renderer);
    this.oclusao = new N8AOPass(this.cena, this.camera, 1, 1);
    Object.assign(this.oclusao.configuration, {
      aoRadius: 0.55,
      distanceFalloff: 0.6,
      intensity: op.tema === "dark" ? 3.4 : 2.4,
      halfRes: true,
      depthAwareUpsampling: true,
      gammaCorrection: false,
    });
    this.oclusao.setQualityMode("Medium");
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.3, 0.5, 1.1);
    this.composicao.addPass(this.oclusao);
    // No tema claro o brilho só lavaria a imagem.
    this.bloom.enabled = op.tema === "dark";
    this.composicao.addPass(this.bloom);
    this.composicao.addPass(new OutputPass());
    this.composicao.addPass(new SMAAPass());

    for (const s of op.planta.salas) {
      const el = document.createElement("div");
      el.className = "esc-placa";
      const ponto = document.createElement("i");
      ponto.style.background = COR_DIRETORIA[s.diretoria];
      el.append(ponto, s.nome);
      this.camadas.appendChild(el);
      const fundo = s.tipo !== "setor" && s.tipo !== "comando" && s.tipo !== "recepcao";
      this.placas.push({
        el,
        pos: new THREE.Vector3(
          s.x,
          fundo ? ALTURA_PAREDE + 0.35 : s.tipo === "setor" ? 2.05 : 2.5,
          s.z - s.d / 2 + (fundo ? 0.1 : 0.4),
        ),
      });
    }

    this.controles = new OrbitControls(this.camera, this.renderer.domElement);
    this.controles.enableDamping = true;
    this.controles.dampingFactor = 0.08;
    this.controles.minPolarAngle = 0.35;
    this.controles.maxPolarAngle = 1.25;
    this.controles.minDistance = 9;
    this.controles.zoomToCursor = true;
    this.controles.screenSpacePanning = false;
    this.controles.addEventListener("start", this.aoMexer);

    const tela = this.renderer.domElement;
    tela.addEventListener("pointerdown", this.aoApertar);
    tela.addEventListener("pointerup", this.aoSoltar);
    tela.addEventListener("pointermove", this.aoPassar);
    tela.addEventListener("pointerleave", this.aoSair);
    // Celular começa no nível do meio: oclusão mais leve e resolução menor.
    if (window.matchMedia("(pointer: coarse)").matches) this.baixarNivel();
    this.observador = new ResizeObserver(() => this.medir());
    this.observador.observe(caixa);
    this.medir();
    this.enquadrar(false);
    this.quadro = requestAnimationFrame(this.passo);
  }

  // ---------------------------------------------------------------- câmera
  private medir(): void {
    const w = Math.max(1, this.caixa.clientWidth);
    const h = Math.max(1, this.caixa.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.composicao.setPixelRatio(this.renderer.getPixelRatio());
    this.composicao.setSize(w, h);
    const antes = this.distanciaCheia;
    this.distanciaCheia = this.calcularDistancia();
    this.controles.maxDistance = this.distanciaCheia * 1.35;
    // Quem está vendo o escritório inteiro continua vendo ao girar o celular ou abrir o painel.
    if (this.mexeuEm === -Infinity && Math.abs(antes - this.distanciaCheia) > 0.5 && this.quadro) this.enquadrar(false);
  }

  /** Vista em diagonal. Tela alta (celular) olha mais de cima, para o escritório ocupar a altura. */
  private get direcao(): THREE.Vector3 {
    return new THREE.Vector3(0.78, THREE.MathUtils.clamp(1.75 - this.camera.aspect * 0.55, 0.88, 1.5), 0.95).normalize();
  }

  /** Menor distância em que o escritório inteiro cabe na tela. */
  private calcularDistancia(): number {
    const { largura: W, profundidade: D } = this.op.planta;
    const cam = this.camera.clone();
    const v = new THREE.Vector3();
    let perto = 10;
    let longe = 400;
    const direcao = this.direcao;
    for (let i = 0; i < 24; i += 1) {
      const d = (perto + longe) / 2;
      cam.position.copy(direcao).multiplyScalar(d).add(this.centro());
      cam.lookAt(this.centro());
      cam.updateMatrixWorld();
      let cabe = true;
      for (const x of [-W / 2, W / 2]) {
        for (const z of [-D / 2, D / 2]) {
          for (const y of [-0.5, x > 0 && z > 0 ? 0 : ALTURA_PAREDE + 0.5]) {
            v.set(x, y, z).project(cam);
            if (Math.abs(v.x) > 0.97 || Math.abs(v.y) > 0.95) cabe = false;
          }
        }
      }
      if (cabe) longe = d;
      else perto = d;
    }
    return longe;
  }

  private centro(): THREE.Vector3 {
    return new THREE.Vector3(0, 0.9, 0);
  }

  enquadrar(suave = true): void {
    this.mexeuEm = -Infinity;
    if (suave && !this.calmo) {
      this.irPara = { alvo: this.centro(), distancia: this.distanciaCheia };
      return;
    }
    this.irPara = null;
    this.controles.target.copy(this.centro());
    this.camera.position.copy(this.direcao).multiplyScalar(this.distanciaCheia).add(this.centro());
    this.controles.update();
  }

  aproximar(fator: number): void {
    this.mexeuEm = this.tempo;
    const atual = this.camera.position.distanceTo(this.controles.target);
    const distancia = THREE.MathUtils.clamp(atual * fator, this.controles.minDistance, this.controles.maxDistance);
    this.irPara = { alvo: this.controles.target.clone(), distancia };
  }

  focar(agenteId: string): void {
    const a = this.atores.get(agenteId);
    if (!a) return;
    this.mexeuEm = this.tempo;
    this.irPara = {
      alvo: a.pos.clone().setY(0.9),
      distancia: Math.min(17, this.distanciaCheia),
    };
  }

  /** Modo "seguir": leva a câmera até onde a conversa está, se a pessoa não estiver mexendo nela. */
  olharPara(...ids: string[]): void {
    // Duas conversas ao mesmo tempo: fica um pouco em cada uma em vez de pular.
    if (!this.seguir || this.tempo - this.mexeuEm < 6 || this.tempo < this.seguindoAte) return;
    const meio = new THREE.Vector3();
    const achados = ids.flatMap((id) => this.atores.get(id) ?? []);
    if (!achados.length) return;
    for (const a of achados) meio.add(a.pos);
    meio.divideScalar(achados.length).setY(0.9);
    const aberto = Math.max(...achados.map((a) => a.pos.distanceTo(meio)), 0);
    this.seguindoAte = this.tempo + 4.5;
    this.irPara = {
      alvo: meio,
      distancia: Math.min(this.distanciaCheia, 15 + aberto * 3),
    };
  }

  private readonly aoMexer = () => {
    this.mexeuEm = this.tempo;
    this.irPara = null;
  };

  // ---------------------------------------------------------------- escolha de agente
  private apertou: [number, number] | null = null;
  private readonly aoApertar = (e: PointerEvent) => {
    this.apertou = [e.clientX, e.clientY];
  };
  private readonly aoSoltar = (e: PointerEvent) => {
    const a = this.apertou;
    this.apertou = null;
    if (a && Math.hypot(e.clientX - a[0], e.clientY - a[1]) < 6) this.op.aoEscolher(this.agenteEm(e));
  };
  private readonly aoPassar = (e: PointerEvent) => {
    if (e.pointerType === "touch" || this.apertou) return;
    this.sobre = this.agenteEm(e);
    this.renderer.domElement.style.cursor = this.sobre ? "pointer" : "grab";
  };
  private readonly aoSair = () => {
    this.sobre = null;
  };
  private agenteEm(e: PointerEvent): string | null {
    const r = this.renderer.domElement.getBoundingClientRect();
    const raio = new THREE.Raycaster();
    raio.setFromCamera(
      new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2),
      this.camera,
    );
    const [alvo] = raio.intersectObjects(
      [...this.atores.values()].map((a) => a.boneco.alvoClique),
      false,
    );
    return (alvo?.object.userData.agenteId as string | undefined) ?? null;
  }
  escolher(agenteId: string | null): void {
    this.escolhido = agenteId;
  }

  // ---------------------------------------------------------------- o que os agentes sabem fazer
  get ativa(): boolean {
    return !this.morta;
  }

  /** Espera em tempo de cena: para quando a aba está escondida. Nunca resolve depois do fim. */
  esperar(segundos: number): Promise<void> {
    return new Promise((ok) => {
      if (!this.morta) this.esperas.push({ em: this.tempo + segundos, ok });
    });
  }

  /** Segundos de cena desde a abertura. */
  get agora(): number {
    return this.tempo;
  }

  get descanso(): readonly Ponto[] {
    return this.op.planta.pontos.descanso;
  }

  async andar(ator: Ator, destino: Ponto, comPapel = false): Promise<void> {
    if (this.calmo) return;
    ator.chegou?.();
    if (ator.transicao) await ator.transicao;
    if (ator.naCadeira) await this.levantar(ator);
    // Enquanto levantava, outro pedido pode ter chegado primeiro.
    ator.chegou?.();
    const caminho = acharCaminho(this.malha, { x: ator.pos.x, z: ator.pos.z }, destino);
    if (!caminho) return;
    let metros = 0;
    let de: Ponto = { x: ator.pos.x, z: ator.pos.z };
    for (const p of caminho) {
      metros += Math.hypot(p.x - de.x, p.z - de.z);
      de = p;
    }
    ator.caminho = caminho;
    ator.rumo = null;
    ator.velocidade = Math.max(VELOCIDADE, metros / TEMPO_MAX_CAMINHADA);
    ator.boneco.levarPapel(comPapel);
    ator.boneco.olharPara = null;
    ator.boneco.pose = "andando";
    await new Promise<void>((ok) => {
      ator.chegou = () => {
        ator.chegou = null;
        ok();
      };
    });
  }

  async voltar(ator: Ator): Promise<void> {
    if (ator.transicao) await ator.transicao;
    if (!ator.naCadeira) {
      const lado = this.aoLado(ator);
      await this.andar(ator, { x: lado.x, z: lado.z });
      // Outro pedido pode ter mudado o rumo no meio do caminho.
      if (Math.hypot(ator.pos.x - lado.x, ator.pos.z - lado.z) > 0.3 || ator.naCadeira) return;
      await this.sentar(ator);
    }
    ator.rumo = ator.lugar.rot;
    ator.boneco.olharPara = null;
    ator.boneco.levarPapel(false);
    ator.boneco.pose = ator.poseSentado;
  }

  /** Direção para onde a cadeira vira quando alguém levanta: o lado livre da mesa. */
  private rumoSaida(ator: Ator): number {
    return ator.lugar.rot + Math.PI * 0.62;
  }
  private aoLado(ator: Ator): THREE.Vector3 {
    const r = this.rumoSaida(ator);
    return new THREE.Vector3(ator.lugar.x + Math.sin(r) * AO_LADO, 0, ator.lugar.z + Math.cos(r) * AO_LADO);
  }

  private trecho(ator: Ator, para: THREE.Vector3, rumo: number, sentadoPara: number, duracao: number): Promise<void> {
    return new Promise((fim) => {
      ator.trecho = {
        de: ator.pos.clone(),
        para,
        rumo,
        sentadoDe: ator.boneco.sentado,
        sentadoPara,
        inicio: this.tempo,
        duracao,
        fim,
      };
    });
  }

  private levantar(ator: Ator): Promise<void> {
    const rumo = this.rumoSaida(ator);
    const cadeira = new THREE.Vector3(ator.lugar.x, 0, ator.lugar.z);
    ator.transicao = (async () => {
      ator.boneco.pose = "sentado";
      await this.trecho(ator, cadeira, rumo, 1, 0.35);
      ator.boneco.pose = "parado";
      await this.trecho(ator, this.aoLado(ator), rumo, 0, 0.5);
      ator.naCadeira = false;
      ator.transicao = null;
    })();
    return ator.transicao;
  }

  private sentar(ator: Ator): Promise<void> {
    const rumo = this.rumoSaida(ator);
    const cadeira = new THREE.Vector3(ator.lugar.x, 0, ator.lugar.z);
    ator.transicao = (async () => {
      ator.boneco.levarPapel(false);
      ator.boneco.pose = "parado";
      await this.trecho(ator, this.aoLado(ator), rumo, 0, 0.3);
      ator.naCadeira = true;
      ator.boneco.pose = "sentado";
      await this.trecho(ator, cadeira, rumo, 1, 0.55);
      ator.rumo = ator.lugar.rot;
      ator.transicao = null;
    })();
    return ator.transicao;
  }

  virar(ator: Ator, para: Ponto): void {
    ator.rumo = Math.atan2(para.x - ator.pos.x, para.z - ator.pos.z);
  }

  /** Os dois se encaram: corpo e cabeça. */
  encarar(a: Ator, b: Ator): void {
    for (const [eu, outro] of [
      [a, b],
      [b, a],
    ] as const) {
      this.virar(eu, outro.pos);
      eu.boneco.olharPara = outro.pos.clone().setY(outro.boneco.topo * 0.72);
    }
  }

  trabalhar(ator: Ator, sim: boolean): void {
    ator.poseSentado = sim ? "digitando" : "sentado";
    if (ator.naCadeira && !ator.transicao) {
      ator.boneco.olharPara = null;
      ator.boneco.pose = ator.poseSentado;
      ator.rumo = ator.lugar.rot;
    }
    const tela = this.cenario.telas.get(ator.id);
    if (tela) tela.material = sim ? this.cenario.telaLigada : this.cenario.telaEspera;
  }

  /** Balão de fala. O texto vem do que foi registrado; entra como texto puro. */
  falar(chave: string, onde: Ator | LugarComum, autor: string, texto: string, segundos: number, tom = "fala"): void {
    this.baloes.get(chave)?.el.remove();
    const el = document.createElement("div");
    el.className = `esc-balao is-${tom}`;
    const quem = document.createElement("b");
    quem.textContent = autor;
    const corpo = document.createElement("span");
    corpo.textContent = texto;
    el.append(quem, corpo);
    this.camadas.appendChild(el);
    if (onde instanceof Ator) onde.falaAte = this.tempo + segundos * 0.85;
    const v = new THREE.Vector3();
    const seguir =
      onde instanceof Ator ? () => v.copy(onde.pos).setY(onde.boneco.topo + 0.12) : () => v.copy(this.ponto(onde)).setY(2);
    this.baloes.set(chave, { el, seguir, ate: this.tempo + segundos });
  }

  ponto(lugar: LugarComum): THREE.Vector3 {
    const tipo = lugar === "recepcao" ? "totem" : lugar === "calculo" ? "console" : "rack";
    const itens = this.op.planta.moveis.filter((m) => m.tipo === tipo && m.salaId === lugar);
    const m = itens[Math.floor(itens.length / 2)]!;
    return new THREE.Vector3(m.x, 1.2, m.z + m.d / 2);
  }

  private ponta(l: Ator | LugarComum): Ponta {
    if (l instanceof Ator) {
      const alto = l.pos.clone().setY(l.naCadeira ? 1.15 : 1);
      return { alto, chao: l.naCadeira ? l.lugar.acesso : { x: l.pos.x, z: l.pos.z } };
    }
    const alto = this.ponto(l);
    return { alto, chao: { x: alto.x, z: alto.z + 0.7 } };
  }

  /** Manda um dado de um ponto a outro: ele corre pela trilha com um cartão que diz o que é. */
  enviar(de: Ator | LugarComum, para: Ator | LugarComum, rotulo: string, cor: string): Promise<void> {
    const nome = (l: Ator | LugarComum) => (l instanceof Ator ? this.op.nomeDe(l.id) : NOME_LUGAR[l]);
    const el = document.createElement("div");
    el.className = "esc-dado";
    el.style.setProperty("--cor-dado", cor);
    const rota = document.createElement("small");
    rota.textContent = `${nome(de)} → ${nome(para)}`;
    const oque = document.createElement("span");
    oque.textContent = rotulo;
    el.append(rota, oque);
    this.camadas.appendChild(el);
    for (const l of [de, para]) if (!(l instanceof Ator)) this.pulsoAte[l] = this.tempo + 3.2;
    return this.fluxo.enviar(this.ponta(de), this.ponta(para), cor, this.tempo, el);
  }

  /** Marca sobre a cabeça: o estado do agente em ícone e palavra. */
  marcar(ator: Ator, estado: string | null, texto = ""): void {
    let el = this.etiquetas.get(ator.id);
    if (!estado) {
      el?.remove();
      this.etiquetas.delete(ator.id);
      return;
    }
    if (!el) {
      el = document.createElement("div");
      this.camadas.appendChild(el);
      this.etiquetas.set(ator.id, el);
    }
    el.className = `esc-marca is-${estado}`;
    el.textContent = texto;
  }

  // ---------------------------------------------------------------- quadro a quadro
  private readonly passo = (agora: number): void => {
    if (this.morta) return;
    this.quadro = requestAnimationFrame(this.passo);
    const real = this.ultimo ? (agora - this.ultimo) / 1000 : 0.016;
    this.ultimo = agora;
    const dt = Math.min(real, 0.1);
    this.tempo += dt;
    this.ajustarQualidade(real);

    for (let i = this.esperas.length - 1; i >= 0; i -= 1) {
      if (this.esperas[i]!.em <= this.tempo) this.esperas.splice(i, 1)[0]!.ok();
    }
    for (const a of this.atores.values()) this.moverAtor(a, dt);
    for (const [k, m] of Object.entries(this.cenario.pulsos)) {
      const ativo = this.pulsoAte[k as LugarComum] > this.tempo;
      const base = k === "recepcao" ? 0.14 : 0.06;
      m.opacity +=
        ((ativo ? 0.3 + Math.sin(this.tempo * 9) * 0.1 * (this.calmo ? 0 : 1) : base) - m.opacity) * Math.min(1, dt * 6);
    }

    if (this.irPara) {
      const k = this.calmo ? 1 : 1 - Math.exp(-dt * 3.2);
      this.controles.target.lerp(this.irPara.alvo, k);
      const dir = this.camera.position.clone().sub(this.controles.target);
      const d = THREE.MathUtils.lerp(dir.length(), this.irPara.distancia, k);
      this.camera.position.copy(this.controles.target).add(dir.normalize().multiplyScalar(d));
      if (this.controles.target.distanceTo(this.irPara.alvo) < 0.03 && Math.abs(d - this.irPara.distancia) < 0.05)
        this.irPara = null;
    }
    this.controles.update();
    const { largura: W, profundidade: D } = this.op.planta;
    this.controles.target.x = THREE.MathUtils.clamp(this.controles.target.x, -W / 2, W / 2);
    this.controles.target.z = THREE.MathUtils.clamp(this.controles.target.z, -D / 2, D / 2);

    const marcado = this.escolhido ?? this.sobre;
    const alvo = marcado ? this.atores.get(marcado) : undefined;
    this.destaque.visible = !!alvo;
    if (alvo) this.destaque.position.set(alvo.pos.x, 0.045, alvo.pos.z);

    this.cadeirasComDonos(dt);
    this.posicionarCamadas();
    // Máquina apertada redesenha a sombra em quadros alternados.
    this.contagem += 1;
    this.renderer.shadowMap.autoUpdate = this.nivel === 3 || this.contagem % (this.nivel ? 2 : 4) === 0;
    if (this.nivel >= 2) this.composicao.render(dt);
    else this.renderer.render(this.cena, this.camera);
  };

  private moverAtor(a: Ator, dt: number): void {
    const t = a.trecho;
    if (t) {
      const u = Math.min(1, (this.tempo - t.inicio) / t.duracao);
      const suave = u * u * (3 - 2 * u);
      a.pos.lerpVectors(t.de, t.para, suave);
      a.boneco.sentado = THREE.MathUtils.lerp(t.sentadoDe, t.sentadoPara, suave);
      a.rumo = t.rumo;
      if (u >= 1) {
        a.trecho = null;
        t.fim();
      }
    }
    let resta = a.velocidade * dt;
    a.boneco.velocidade = a.caminho.length ? a.velocidade : 0;
    a.boneco.falando = a.falaAte > this.tempo;
    while (a.caminho.length && resta > 0) {
      const p = a.caminho[0]!;
      const dx = p.x - a.pos.x;
      const dz = p.z - a.pos.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.02) a.rumo = Math.atan2(dx, dz);
      if (d <= resta) {
        a.pos.set(p.x, 0, p.z);
        a.caminho.shift();
        resta -= d;
      } else {
        a.pos.x += (dx / d) * resta;
        a.pos.z += (dz / d) * resta;
        resta = 0;
      }
      if (!a.caminho.length) {
        a.boneco.pose = "parado";
        a.chegou?.();
      }
    }
    if (a.rumo !== null) {
      const r = a.boneco.raiz.rotation;
      let dif = (a.rumo - r.y) % (Math.PI * 2);
      if (dif > Math.PI) dif -= Math.PI * 2;
      if (dif < -Math.PI) dif += Math.PI * 2;
      r.y += dif * (this.calmo ? 1 : 1 - Math.exp(-dt * 9));
    }
    a.boneco.animar(this.tempo, dt, this.calmo);
  }

  private cadeirasComDonos(dt: number): void {
    for (const [id, a] of this.atores) {
      const atual = this.rumoCadeira.get(id) ?? a.lugar.rot;
      let rumo = a.boneco.raiz.rotation.y;
      if (!a.naCadeira) {
        // Vazia, a cadeira fica virada para o lado de quem saiu.
        rumo = atual + Math.atan2(Math.sin(this.rumoSaida(a) - atual), Math.cos(this.rumoSaida(a) - atual)) * Math.min(1, dt * 4);
      }
      this.rumoCadeira.set(id, rumo);
      this.cenario.virarCadeira(id, rumo);
    }
  }
  private readonly rumoCadeira = new Map<string, number>();

  private posicionarCamadas(): void {
    const w = this.caixa.clientWidth;
    const h = this.caixa.clientHeight;
    const v = this.alvo;
    const distancia = this.camera.position.distanceTo(this.controles.target);
    const largos = w / distancia;
    const por = (el: HTMLElement, pos: THREE.Vector3, margem = 0) => {
      v.copy(pos).project(this.camera);
      let x = ((v.x + 1) / 2) * w;
      let y = ((1 - v.y) / 2) * h;
      // Quem está fora do enquadramento não deixa balão solto na borda.
      const some = v.z > 1 || (margem > 0 && (x < -40 || x > w + 40 || y < -40 || y > h + 80));
      if (margem) {
        // Balão nunca sai cortado: encosta na borda.
        const meia = el.offsetWidth / 2 + margem;
        x = Math.min(Math.max(x, meia), w - meia);
        y = Math.min(Math.max(y, el.offsetHeight + margem), h - margem);
      }
      el.style.transform = `translate(-50%, -100%) translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
      el.style.visibility = some ? "hidden" : "visible";
    };
    this.camadas.classList.toggle("is-longe", largos < 14);
    for (const p of this.placas) por(p.el, p.pos);
    for (const [id, el] of this.etiquetas) {
      const a = this.atores.get(id)!;
      por(
        el,
        v
          .copy(a.pos)
          .setY(a.boneco.topo + 0.1)
          .clone(),
      );
      el.style.display = this.baloes.has(id) ? "none" : "";
    }
    for (const [k, b] of this.baloes) {
      if (b.ate <= this.tempo) {
        b.el.remove();
        this.baloes.delete(k);
      } else por(b.el, b.seguir(), 8);
    }
    this.fluxo.passo(this.tempo, this.calmo, (el, onde) => por(el, onde, 4));
    const nome = this.sobre ?? this.escolhido;
    if (nome && this.atores.has(nome)) {
      this.dica ??= this.criarDica();
      this.dica.textContent = this.op.nomeDe(nome);
      const a = this.atores.get(nome)!;
      por(
        this.dica,
        v
          .copy(a.pos)
          .setY(a.boneco.topo + (this.etiquetas.has(nome) ? 0.55 : 0.12))
          .clone(),
        4,
      );
      this.dica.style.display = this.baloes.has(nome) ? "none" : "";
    } else if (this.dica) this.dica.style.display = "none";
  }
  private dica: HTMLElement | null = null;
  private criarDica(): HTMLElement {
    const el = document.createElement("div");
    el.className = "esc-nome";
    this.camadas.appendChild(el);
    return el;
  }

  /** Mede a fluidez o tempo todo: máquina apertada perde resolução antes de travar. */
  private ajustarQualidade(segundos: number): void {
    if (this.tempo < 1.2 || segundos > 0.5) return;
    this.medidas.push(segundos);
    if (this.medidas.length < 45) return;
    const media = this.medidas.reduce((s, m) => s + m, 0) / this.medidas.length;
    this.medidas = [];
    if (media > 1 / 27 && this.nivel > 0) {
      this.baixarNivel();
      this.medir();
    }
  }
  private baixarNivel(): void {
    this.nivel -= 1;
    if (this.nivel === 2) this.oclusao.setQualityMode("Performance");
    this.renderer.setPixelRatio(this.nivel > 0 ? Math.min(this.pixels, this.nivel === 2 ? 1.5 : 1.25) : 0.85);
  }

  destruir(): void {
    this.morta = true;
    cancelAnimationFrame(this.quadro);
    this.observador.disconnect();
    this.controles.removeEventListener("start", this.aoMexer);
    this.controles.dispose();
    descartar(this.cena);
    for (const p of this.composicao.passes) p.dispose();
    this.composicao.dispose();
    this.cena.environment?.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.caixa.replaceChildren();
  }
}
