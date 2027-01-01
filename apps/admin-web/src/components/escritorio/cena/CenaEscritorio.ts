import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { acharCaminho, criarMalha, type Malha } from "../../../lib/escritorio/caminho";
import type { Lugar, Planta, Ponto } from "../../../lib/escritorio/planta";
import { ALTURA_PAREDE, type Cenario, montarCenario } from "./cenario";
import { descartar } from "./pecas";
import { Personagem, type Pose } from "./personagem";
import { COR_DIRETORIA, PALETAS, type Tema } from "./visual";

const VELOCIDADE = 2.3;
/** Ninguém leva mais que isto para atravessar o escritório: quem está longe aperta o passo. */
const TEMPO_MAX_CAMINHADA = 5;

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
interface Pacote {
  malha: THREE.Object3D;
  rotulo: HTMLElement | null;
  curva: THREE.QuadraticBezierCurve3;
  inicio: number;
  duracao: number;
  fim: () => void;
}

export interface OpcoesCena {
  planta: Planta;
  tema: Tema;
  calmo: boolean;
  aoEscolher: (agenteId: string | null) => void;
  /** Traduz o agente para o texto da etiqueta. */
  nomeDe: (agenteId: string) => string;
}

export type LugarComum = "servidores" | "calculo" | "recepcao";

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
  private readonly pacotes = new Set<Pacote>();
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
  private medidas: number[] = [];
  private nivel = 2;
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
    this.pixels = Math.min(window.devicePixelRatio || 1, 2);
    this.renderer.setPixelRatio(this.pixels);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = op.tema === "dark" ? 1.12 : 0.92;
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

    this.cenario = montarCenario(op.planta, op.tema, paleta);
    this.cena.add(this.cenario.raiz);
    this.malha = criarMalha(op.planta);

    const mat = {
      fosco: new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.52,
        metalness: 0,
      }),
      brilho: new THREE.MeshPhysicalMaterial({
        vertexColors: true,
        roughness: 0.2,
        metalness: 0.05,
        clearcoat: 0.7,
        clearcoatRoughness: 0.15,
      }),
      luz: new THREE.MeshBasicMaterial({
        vertexColors: true,
        toneMapped: false,
      }),
    };
    for (const lugar of op.planta.lugares) {
      const boneco = new Personagem(lugar, mat, this.cenario.sombra);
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
    if (!this.seguir || this.tempo - this.mexeuEm < 6) return;
    const meio = new THREE.Vector3();
    const achados = ids.flatMap((id) => this.atores.get(id) ?? []);
    if (!achados.length) return;
    for (const a of achados) meio.add(a.pos);
    meio.divideScalar(achados.length).setY(0.9);
    const aberto = Math.max(...achados.map((a) => a.pos.distanceTo(meio)), 0);
    this.irPara = {
      alvo: meio,
      distancia: Math.min(this.distanciaCheia, 20 + aberto * 3),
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

  get descanso(): readonly Ponto[] {
    return this.op.planta.pontos.descanso;
  }

  andar(ator: Ator, destino: Ponto, comPapel = false): Promise<void> {
    if (this.calmo) return Promise.resolve();
    ator.chegou?.();
    if (ator.naCadeira) {
      ator.naCadeira = false;
      ator.pos.set(ator.lugar.acesso.x, 0, ator.lugar.acesso.z);
    }
    const caminho = acharCaminho(this.malha, { x: ator.pos.x, z: ator.pos.z }, destino);
    if (!caminho) return Promise.resolve();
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
    ator.boneco.pose = "andando";
    return new Promise((ok) => {
      ator.chegou = () => {
        ator.chegou = null;
        ok();
      };
    });
  }

  async voltar(ator: Ator): Promise<void> {
    if (!ator.naCadeira) {
      await this.andar(ator, ator.lugar.acesso);
      // Outro pedido pode ter mudado o rumo no meio do caminho.
      if (Math.hypot(ator.pos.x - ator.lugar.acesso.x, ator.pos.z - ator.lugar.acesso.z) > 0.3) return;
      ator.naCadeira = true;
      ator.pos.set(ator.lugar.x, 0, ator.lugar.z);
    }
    ator.rumo = ator.lugar.rot;
    ator.boneco.levarPapel(false);
    ator.boneco.pose = ator.poseSentado;
  }

  virar(ator: Ator, para: Ponto): void {
    ator.rumo = Math.atan2(para.x - ator.pos.x, para.z - ator.pos.z);
  }

  trabalhar(ator: Ator, sim: boolean): void {
    ator.poseSentado = sim ? "digitando" : "sentado";
    if (ator.naCadeira) {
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

  /** Manda um dado de um ponto a outro, com o rótulo do que está circulando. */
  enviar(de: Ator | LugarComum, para: Ator | LugarComum, rotulo: string, cor: string): Promise<void> {
    const pos = (l: Ator | LugarComum) => (l instanceof Ator ? l.pos.clone().setY(1.05) : this.ponto(l));
    const a = pos(de);
    const b = pos(para);
    const distancia = a.distanceTo(b);
    const meio = a
      .clone()
      .lerp(b, 0.5)
      .setY(2.2 + Math.min(3.2, distancia * 0.16));
    const g = new THREE.Group();
    g.add(
      new THREE.Mesh(new THREE.OctahedronGeometry(0.13, 0), new THREE.MeshBasicMaterial({ color: "#ffffff", toneMapped: false })),
    );
    for (const [r, o] of [
      [0.22, 0.5],
      [0.36, 0.2],
    ] as const) {
      g.add(
        new THREE.Mesh(
          new THREE.SphereGeometry(r, 14, 10),
          new THREE.MeshBasicMaterial({
            color: cor,
            transparent: true,
            opacity: o,
            depthWrite: false,
            toneMapped: false,
          }),
        ),
      );
    }
    const curva = new THREE.QuadraticBezierCurve3(a, meio, b);
    const rastro = new THREE.Mesh(
      new THREE.TubeGeometry(curva, 36, 0.022, 5),
      new THREE.MeshBasicMaterial({
        color: cor,
        transparent: true,
        opacity: 0.5,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    const malha = new THREE.Group();
    malha.add(g, rastro);
    malha.userData.cabeca = g;
    this.cena.add(malha);
    let el: HTMLElement | null = null;
    if (rotulo) {
      el = document.createElement("div");
      el.className = "esc-dado";
      const ponto = document.createElement("i");
      ponto.style.background = cor;
      el.append(ponto, rotulo);
      this.camadas.appendChild(el);
    }
    for (const l of [de, para]) if (!(l instanceof Ator)) this.pulsoAte[l] = this.tempo + 2.6;
    return new Promise((ok) => {
      this.pacotes.add({
        malha,
        rotulo: el,
        curva,
        inicio: this.tempo,
        duracao: 1.1 + Math.min(1.3, distancia * 0.05),
        fim: ok,
      });
    });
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
    for (const p of this.pacotes) this.moverPacote(p);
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
    this.renderer.render(this.cena, this.camera);
  };

  private moverAtor(a: Ator, dt: number): void {
    let resta = a.velocidade * dt;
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
      r.y += dif * (1 - Math.exp(-dt * 10));
    }
    a.boneco.animar(this.tempo, dt, this.calmo);
  }

  private cadeirasComDonos(dt: number): void {
    for (const [id, c] of this.cenario.cadeiras) {
      const a = this.atores.get(id)!;
      if (a.naCadeira) c.rotation.y = a.boneco.raiz.rotation.y;
      else {
        const dif = a.lugar.rot + 0.5 - c.rotation.y;
        c.rotation.y += dif * Math.min(1, dt * 3);
      }
    }
  }

  private moverPacote(p: Pacote): void {
    const t = Math.min(1, (this.tempo - p.inicio) / p.duracao);
    const suave = t * t * (3 - 2 * t);
    const cab = p.malha.userData.cabeca as THREE.Group;
    p.curva.getPoint(suave, cab.position);
    cab.rotation.y = this.tempo * 5;
    cab.scale.setScalar(1 + Math.sin(this.tempo * 12) * 0.08);
    if (t >= 1) {
      this.cena.remove(p.malha);
      descartar(p.malha);
      p.rotulo?.remove();
      this.pacotes.delete(p);
      p.fim();
    }
  }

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
    for (const p of this.pacotes)
      if (p.rotulo)
        por(
          p.rotulo,
          (p.malha.userData.cabeca as THREE.Group).position
            .clone()
            .setY((p.malha.userData.cabeca as THREE.Group).position.y + 0.45),
          4,
        );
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
    if (media > 1 / 32 && this.nivel > 0) {
      this.nivel -= 1;
      this.renderer.setPixelRatio(this.nivel === 1 ? Math.min(this.pixels, 1.25) : 0.85);
      this.medir();
    }
  }

  destruir(): void {
    this.morta = true;
    cancelAnimationFrame(this.quadro);
    this.observador.disconnect();
    this.controles.removeEventListener("start", this.aoMexer);
    this.controles.dispose();
    descartar(this.cena);
    this.cena.environment?.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.caixa.replaceChildren();
  }
}
