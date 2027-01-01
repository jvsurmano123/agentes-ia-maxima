import type { EscritorioAtendimento } from "@maxima/shared-types";
import { ID_AUDITOR, ID_MAX } from "../../../lib/escritorio/planta";
import { type Passo, passosDoAtendimento, resumoDoDado } from "../../../lib/escritorio/roteiro";
import type { Ator, CenaEscritorio } from "./CenaEscritorio";
import { COR_CALCULO, COR_DADO, COR_ERRO, COR_ESPERA, COR_OK } from "./visual";

export type EstadoAgente = "livre" | "trabalhando" | "conversando" | "consultando" | "conferindo" | "aguardando";

export interface Atividade {
  estado: EstadoAgente;
  /** O que ele está fazendo, com o texto registrado. */
  tarefa: string;
  atendimentoId: string;
}

export interface EstadoMaestro {
  atividades: ReadonlyMap<string, Atividade>;
  /** Passo em cena agora, por atendimento. */
  emCena: ReadonlyMap<string, string>;
  /** Atendimentos tocando: ao vivo, reprise ou demonstração. */
  tocando: ReadonlyMap<string, ModoCena>;
}
export type ModoCena = "vivo" | "reprise" | "demo";

const MAX_JUNTOS = 3;
const tempoDeLeitura = (texto: string) => Math.min(5.5, 1.7 + texto.length * 0.028);

interface Execucao {
  atendimento: EscritorioAtendimento;
  feitos: number;
  modo: ModoCena;
  participantes: Set<string>;
  rodando: boolean;
}

/** Transforma os passos registrados em cenas: quem anda, quem fala, que dado viaja. */
export class Maestro {
  private readonly execucoes = new Map<string, Execucao>();
  private readonly atividades = new Map<string, Atividade>();
  private readonly emCena = new Map<string, string>();
  private readonly fila: string[] = [];
  private conhecidos: Set<string> | null = null;
  private passeando = 0;

  constructor(
    private readonly cena: CenaEscritorio,
    private readonly nome: (id: string) => string,
    private readonly aoMudar: (e: EstadoMaestro) => void,
  ) {
    void this.passeios();
  }

  /**
   * Recebe a lista do servidor. Na primeira vez, o que já terminou é história; dali em diante, todo
   * atendimento novo entra em cena.
   */
  atualizar(lista: readonly EscritorioAtendimento[]): void {
    const primeira = this.conhecidos === null;
    this.conhecidos ??= new Set();
    for (const a of lista) {
      const atual = this.execucoes.get(a.id);
      if (atual) {
        atual.atendimento = a;
        if (!atual.rodando) this.chamar(a.id);
      } else if (!this.conhecidos.has(a.id) && (!primeira || a.estado === "em_andamento")) this.iniciar(a, "vivo");
      this.conhecidos.add(a.id);
    }
    // Atendimento que sumiu da lista sem terminar caiu no meio: solta quem esperava por ele.
    const vivos = new Set(lista.map((a) => a.id));
    for (const [id, e] of this.execucoes) if (e.modo === "vivo" && !e.rodando && !vivos.has(id)) void this.encerrar(e);
  }

  tocar(a: EscritorioAtendimento, modo: "reprise" | "demo"): void {
    if (!this.execucoes.has(a.id)) this.iniciar(a, modo);
  }

  get livre(): boolean {
    return this.execucoes.size === 0;
  }

  private iniciar(atendimento: EscritorioAtendimento, modo: ModoCena): void {
    const e: Execucao = {
      atendimento,
      feitos: 0,
      modo,
      participantes: new Set(),
      rodando: false,
    };
    this.execucoes.set(atendimento.id, e);
    this.chamar(atendimento.id);
    this.avisar();
  }

  private chamar(id: string): void {
    if (!this.fila.includes(id)) this.fila.push(id);
    this.girarFila();
  }

  private girarFila(): void {
    while (this.fila.length && [...this.execucoes.values()].filter((e) => e.rodando).length < MAX_JUNTOS) {
      // O que está acontecendo agora passa na frente de reprise e demonstração.
      const i = Math.max(
        0,
        this.fila.findIndex((id) => this.execucoes.get(id)?.modo === "vivo"),
      );
      const e = this.execucoes.get(this.fila.splice(i, 1)[0]!);
      if (e && !e.rodando) void this.rodar(e);
    }
  }

  private async rodar(e: Execucao): Promise<void> {
    e.rodando = true;
    for (;;) {
      const passos = passosDoAtendimento(e.atendimento);
      const passo = passos[e.feitos];
      if (!passo) break;
      e.feitos += 1;
      this.emCena.set(e.atendimento.id, passo.chave);
      this.avisar();
      // Atrasado em relação ao que já aconteceu: encurta as pausas para alcançar o presente.
      const pressa = e.modo === "vivo" && passos.length - e.feitos > 5 ? 0.6 : 1;
      await this.encenar(passo, e, pressa);
      if (!this.cena.ativa) return;
    }
    e.rodando = false;
    if (e.atendimento.estado !== "em_andamento") await this.encerrar(e);
    this.girarFila();
  }

  private async encerrar(e: Execucao): Promise<void> {
    this.execucoes.delete(e.atendimento.id);
    this.emCena.delete(e.atendimento.id);
    for (const id of e.participantes) this.soltar(id, e.atendimento.id);
    this.avisar();
  }

  private soltar(id: string, atendimentoId: string): void {
    if (this.atividades.get(id)?.atendimentoId !== atendimentoId) return;
    this.atividades.delete(id);
    const ator = this.cena.atores.get(id);
    if (!ator) return;
    this.cena.marcar(ator, null);
    this.cena.trabalhar(ator, false);
  }

  private anotar(id: string, estado: EstadoAgente, tarefa: string, e: Execucao): void {
    e.participantes.add(id);
    this.atividades.set(id, {
      estado,
      tarefa,
      atendimentoId: e.atendimento.id,
    });
    const ator = this.cena.atores.get(id);
    if (ator) {
      const rotulos: Partial<Record<EstadoAgente, string>> = {
        trabalhando: "Trabalhando",
        consultando: "Consultando",
        conferindo: "Conferindo",
        aguardando: "Aguardando",
      };
      this.cena.marcar(ator, rotulos[estado] ? estado : null, rotulos[estado]);
      this.cena.trabalhar(ator, estado === "trabalhando" || estado === "consultando" || estado === "conferindo");
    }
    this.avisar();
  }

  private avisar(): void {
    this.aoMudar({
      atividades: new Map(this.atividades),
      emCena: new Map(this.emCena),
      tocando: new Map([...this.execucoes].map(([id, e]) => [id, e.modo])),
    });
  }

  /** Reserva os atores, sempre na mesma ordem, para duas cenas não puxarem a mesma pessoa. */
  private async com<T>(ids: string[], fazer: (atores: Ator[]) => Promise<T>): Promise<T | undefined> {
    const atores = ids.flatMap((id) => this.cena.atores.get(id) ?? []);
    if (atores.length !== ids.length) return undefined;
    const ordem = [...new Set(atores)].sort((a, b) => a.id.localeCompare(b.id));
    const antes = ordem.map((a) => a.fila);
    let soltar!: () => void;
    const minha = new Promise<void>((ok) => {
      soltar = ok;
    });
    for (const a of ordem) {
      a.fila = a.fila.then(() => minha);
      a.ocupado += 1;
    }
    await Promise.all(antes);
    try {
      return await fazer(atores);
    } finally {
      for (const a of ordem) a.ocupado -= 1;
      soltar();
    }
  }

  private async encenar(p: Passo, e: Execucao, ritmo: number): Promise<void> {
    const { cena } = this;
    const pausa = (s: number) => cena.esperar(s * ritmo);
    const pedido = e.atendimento.pedido || "Atendendo um pedido";
    switch (p.tipo) {
      case "pedido": {
        const max = cena.atores.get(ID_MAX);
        cena.falar("totem", "recepcao", p.solicitante, p.texto || "Mensagem sem texto", tempoDeLeitura(p.texto) + 0.8, "pessoa");
        await pausa(1.5);
        if (max) await cena.enviar("recepcao", max, "Novo pedido", COR_OK);
        break;
      }
      case "rota":
        if (p.agenteId && cena.atores.has(p.agenteId)) cena.olharPara(ID_MAX, p.agenteId);
        await pausa(0.5);
        break;
      case "inicio":
        if (!p.de || !cena.atores.has(p.de)) {
          this.anotar(p.agenteId, "trabalhando", pedido, e);
          await pausa(1);
          break;
        }
        await this.conversa(p.de, p.agenteId, p.texto, "Passou a tarefa", e, pausa);
        this.anotar(p.de, "aguardando", `Esperando ${this.nome(p.agenteId)}`, e);
        this.anotar(p.agenteId, "trabalhando", p.texto ?? pedido, e);
        await pausa(0.6);
        break;
      case "fim":
        await this.conversa(p.agenteId, p.de, p.texto, "Entregou a parte dele", e, pausa);
        this.soltar(p.agenteId, e.atendimento.id);
        this.anotar(p.de, "trabalhando", pedido, e);
        await pausa(0.4);
        break;
      case "consulta": {
        const ator = cena.atores.get(p.agenteId);
        if (!ator) break;
        this.anotar(p.agenteId, "consultando", resumoDoDado([], p.ferramenta), e);
        cena.olharPara(p.agenteId);
        await cena.enviar(
          ator,
          p.classe === "externa" ? "servidores" : "calculo",
          resumoDoDado(p.dados, p.ferramenta),
          p.classe === "externa" ? COR_DADO : COR_CALCULO,
        );
        await pausa(0.4);
        break;
      }
      case "retorno": {
        const ator = cena.atores.get(p.agenteId);
        if (!ator) break;
        await cena.enviar(
          p.classe === "externa" ? "servidores" : "calculo",
          ator,
          p.erro ? "Não respondeu" : resumoDoDado(p.dados, p.ferramenta),
          p.erro ? COR_ERRO : p.classe === "externa" ? COR_DADO : COR_CALCULO,
        );
        this.anotar(p.agenteId, "trabalhando", pedido, e);
        await pausa(0.5);
        break;
      }
      case "trava": {
        const ator = cena.atores.get(p.agenteId);
        if (ator)
          cena.falar(
            p.agenteId,
            ator,
            this.nome(p.agenteId),
            `Barrado por uma regra: ${p.motivo.replace(/_/g, " ")}`,
            3,
            "alerta",
          );
        await pausa(2);
        break;
      }
      case "auditoria": {
        const ator = cena.atores.get(p.agenteId);
        const auditor = cena.atores.get(ID_AUDITOR);
        if (!ator || !auditor) break;
        if (p.estado === "running") {
          await cena.enviar(ator, auditor, "Resposta para conferir", COR_ESPERA);
          this.anotar(ID_AUDITOR, "conferindo", `Conferindo a resposta de ${this.nome(p.agenteId)}`, e);
          await pausa(1.6);
        } else {
          await cena.enviar(auditor, ator, "Conferência feita", COR_OK);
          this.soltar(ID_AUDITOR, e.atendimento.id);
        }
        break;
      }
      case "aprovacao":
        if (p.estado === "running") this.anotar(p.agenteId, "aguardando", "Esperando a decisão sobre aprovação", e);
        await pausa(0.8);
        break;
      case "resposta": {
        const max = cena.atores.get(ID_MAX);
        if (!max) break;
        cena.olharPara(ID_MAX);
        const tom = p.estado === "concluido" ? "max" : "alerta";
        if (p.texto) cena.falar(ID_MAX, max, this.nome(ID_MAX), p.texto, tempoDeLeitura(p.texto) * ritmo, tom);
        await pausa(1.2);
        await cena.enviar(
          max,
          "recepcao",
          p.estado === "concluido" ? "Resposta enviada" : "Resposta",
          p.estado === "concluido" ? COR_OK : COR_ESPERA,
        );
        await pausa(p.texto ? tempoDeLeitura(p.texto) * 0.5 : 0.5);
        break;
      }
    }
  }

  /** Quem fala vai até a mesa de quem ouve, entrega o recado e volta. */
  private async conversa(
    de: string,
    para: string,
    texto: string | null,
    acao: string,
    e: Execucao,
    pausa: (s: number) => Promise<void>,
  ): Promise<void> {
    const { cena } = this;
    this.anotar(de, "conversando", `Falando com ${this.nome(para)}`, e);
    await this.com([de, para], async ([a, b]) => {
      if (!a || !b) return;
      cena.olharPara(de, para);
      await Promise.all([b.naCadeira ? Promise.resolve() : cena.voltar(b), cena.andar(a, b.lugar.acesso, true)]);
      if (!cena.calmo) {
        // Um de frente para o outro: quem visita fica atrás da cadeira e o dono gira.
        cena.encarar(a, b);
        a.boneco.pose = "falando";
        b.boneco.pose = "ouvindo";
      }
      cena.falar(de, a, this.nome(de), texto ?? acao, texto ? tempoDeLeitura(texto) : 1.6, texto ? "fala" : "acao");
      await pausa(texto ? tempoDeLeitura(texto) * 0.85 : 1.3);
      if (!cena.calmo) {
        // O papel muda de mão.
        a.boneco.levarPapel(false);
        b.boneco.levarPapel(true);
        await pausa(0.9);
        b.boneco.levarPapel(false);
      }
      b.boneco.olharPara = null;
      b.boneco.pose = b.poseSentado;
      b.rumo = b.lugar.rot;
    });
    const ator = cena.atores.get(de);
    if (ator && !cena.calmo) void this.com([de], async ([a]) => (a ? cena.voltar(a) : undefined));
  }

  /** Vida de escritório: quem está livre levanta, pega um café, estica as pernas. É só decoração. */
  private async passeios(): Promise<void> {
    for (;;) {
      await this.cena.esperar(3.5 + Math.random() * 4);
      if (!this.cena.ativa) return;
      if (this.cena.calmo || this.passeando >= 4) continue;
      const livres = [...this.cena.atores.values()].filter(
        (a) => a.ocupado === 0 && a.naCadeira && !this.atividades.has(a.id) && a.lugar.papel !== "max",
      );
      const a = livres[Math.floor(Math.random() * livres.length)];
      if (!a) continue;
      this.passeando += 1;
      void this.passear(a).finally(() => {
        this.passeando -= 1;
      });
    }
  }

  private async passear(a: Ator): Promise<void> {
    const pontos = this.cena.descanso;
    const destino = pontos[Math.floor(Math.random() * pontos.length)]!;
    // Sem reservar o ator: se aparecer trabalho, a conversa muda o rumo dele na hora.
    await this.cena.andar(a, {
      x: destino.x + (Math.random() - 0.5) * 0.5,
      z: destino.z + (Math.random() - 0.5) * 0.3,
    });
    if (a.ocupado || a.naCadeira) return;
    // Encontrou alguém parado por perto? Batem um papo.
    const colega = [...this.cena.atores.values()].find(
      (c) => c !== a && !c.ocupado && !c.naCadeira && !c.transicao && !c.caminho.length && c.pos.distanceTo(a.pos) < 2.2,
    );
    if (colega) {
      this.cena.encarar(a, colega);
      a.boneco.pose = "falando";
      a.falaAte = this.cena.agora + 3;
      colega.boneco.pose = "cafe";
    } else a.boneco.pose = Math.random() > 0.35 ? "cafe" : "parado";
    await this.cena.esperar(3 + Math.random() * 5);
    if (!a.ocupado && !a.naCadeira && !a.caminho.length) await this.cena.voltar(a);
  }
}
