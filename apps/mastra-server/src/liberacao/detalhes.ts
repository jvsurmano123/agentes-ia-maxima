import { type GovernanceStore, type Pedido, type RefPessoa, ehB2b } from "@maxima/governance-db";
import { type DetalhesDoPedido, type DocumentoPdf, decidirGeracaoPdf, gerarDetalhesDoPedido } from "@maxima/pdf-reports";
import { mascararTexto } from "@maxima/shared-types";
import { limparCampo, relogioDeParede } from "../conversa/texto.js";
import type { Porteiro } from "../porteiro/porta.js";
import { acaoDoPedido, mesmaPessoa, motivoDaTrava, registrarFalha, responsaveisAgora, textoDoEncerrado, verPedido } from "./avisar.js";
import { type MotivoDaTrava, NOME_DA_ACAO, TEXTOS_DE_LIBERACAO as T } from "./textos.js";

export interface DepsDosDetalhes {
  store: Pick<GovernanceStore, "liberacao" | "getOrganizacao" | "getUsuario">;
  porteiro: Pick<Porteiro, "enviar">;
  gerarPdf?: (dados: DetalhesDoPedido, geradoEm: string) => Promise<DocumentoPdf>;
}

export interface PedidoDeDetalhes {
  pedido: Pedido;
  pessoa: RefPessoa;
  telefone: string;
  /** Uma entrega por mensagem recebida. */
  idDaMensagem: string;
  agora: Date;
}

const POR_QUE_TRAVOU: Readonly<Record<MotivoDaTrava, string>> = {
  acao_irreversivel_hitl: "Esse tipo de ação não tem volta e sempre precisa da liberação do responsável antes de sair.",
  violacao_margem_minima: "A margem ficou abaixo do piso combinado com a Organização.",
  violacao_regra_deterministica: "A ação ficou fora de uma regra combinada com a Organização.",
  dupla_aprovacao_b2b: "Pedido entre fazenda e fábrica precisa da liberação dos dois lados.",
  divergencia_cross_model: "O auditor discordou: os números não bateram na conferência.",
  aprovacao_agente_sandbox: "Agente novo precisa de liberação antes de começar a atender.",
};
const PAPEL = {
  dono: "Dono", segunda_pessoa: "Segunda pessoa", gerente: "Gerente", equipe_maxima: "Equipe Máxima", gestor_maxima: "Gestor da Máxima",
} as const;

/** Tira conta, documento, chave, telefone e código; o esquema do PDF ainda confere e recusa o que passar. */
const campo = (texto: string, limite: number): string => limparCampo(mascararTexto(texto).replace(/(?:grupo:)?\*{3}\d{0,4}/g, "…"), limite);

async function montarDados(store: DepsDosDetalhes["store"], p: Pedido, agora: Date): Promise<{ dados: DetalhesDoPedido; geradoEm: string }> {
  const visto = await verPedido(store, p, agora);
  const { responsaveis } = await store.liberacao.lerConfiguracao(p.organizationId);
  const local = (instante: Date) => {
    const { dia, hora } = relogioDeParede(instante, visto.fuso);
    return `${dia}T${hora.replace("h", ":")}`;
  };
  const nome = async (r: RefPessoa, limite: number) =>
    campo((await store.getUsuario(r.organizationId, r.usuarioId))?.nome ?? "Responsável", limite);
  const papel = (r: RefPessoa): string => {
    const achado = (Object.keys(PAPEL) as (keyof typeof PAPEL)[]).find((k) => responsaveis[k]?.some((x) => mesmaPessoa(x, r)));
    return achado ? PAPEL[achado] : "Responsável";
  };
  const { valor } = p;
  const b2b = ehB2b(p) && p.fase === "cliente";
  const aprovadas = p.aprovacoes.filter((a) => a.decisao === "aprovada").length;
  const necessarias = p.liberacoesExigidas > 1 ? 2 : 1;

  const dados: DetalhesDoPedido = {
    organizacao: campo(visto.organizacao, 80),
    versao: 1,
    assunto: campo(p.acaoIrreversivel ? NOME_DA_ACAO[p.acaoIrreversivel] : acaoDoPedido(p), 100),
    acao: campo(acaoDoPedido(p), 160),
    ...(valor.situacao === "legivel" && valor.centavos !== null
      ? { valor: { valor: valor.centavos / 100, unidade: "R$", origem: { tipo: "ferramenta_externa", fonte: campo(visto.origem || "dados da ação pedida", 50) } } }
      : valor.situacao === "nao_se_aplica"
        ? {}
        : { valor: { valor: null, origem: { tipo: "sem_acesso", fonte: "valor da ação" } } }),
    ...(visto.destino ? { destino: campo(visto.destino, 80) } : {}),
    ...(p.solicitante ? { solicitante: await nome(p.solicitante, 80) } : p.origem === "rotina" ? {} : { solicitante: "não informado" }),
    processoDeOrigem: campo(p.apresentacao.processo ?? (p.origem === "rotina" ? "Rotina automática" : "Pedido feito na conversa"), 80),
    abertoEm: local(p.criadoEm),
    motivo: { texto: POR_QUE_TRAVOU[motivoDaTrava(p)] },
    limites: [],
    ...(p.auditorDivergiu && p.parecerAuditor
      ? {
          divergenciaDoAuditor: {
            texto: campo(p.parecerAuditor, 220),
            origem: { tipo: "informado_pessoa", fonte: "conferência automática do Max" },
          },
        }
      : {}),
    evidencias: [],
    riscoSeFizer: [],
    riscoSeNaoFizer: [],
    responsaveis: await Promise.all(
      responsaveisAgora(p, agora).slice(0, 4).map(async (r) => ({ nome: await nome(r, 60), papel: papel(r) })),
    ),
    liberacoesNecessarias: necessarias,
    liberacoesQueFaltam: Math.max(1, necessarias - aprovadas),
    ...(b2b ? { regraDeDecisao: "Uma pessoa da fazenda e uma da Máxima." } : {}),
    prazo: local(p.expiraEm),
    historico: await Promise.all(
      p.aprovacoes.slice(-3).map(async (a) => ({
        em: local(new Date(a.decididoEm)),
        nome: await nome({ organizationId: a.organizationId, usuarioId: a.userId }, 60),
        decisao: a.decisao === "aprovada" ? ("liberou" as const) : ("negou" as const),
      })),
    ),
  };
  return { dados, geradoEm: local(agora) };
}

/**
 * Manda o PDF a quem acabou de pedir `DETALHES` e pode decidir. Devolve o texto que falta dizer: vazio quando o
 * documento saiu ou pode ter saído. Não muda o pedido nem o prazo.
 */
export async function enviarDetalhes(deps: DepsDosDetalhes, entrada: PedidoDeDetalhes): Promise<string[]> {
  const { store, porteiro, gerarPdf = gerarDetalhesDoPedido } = deps;
  const { pessoa, telefone, idDaMensagem, agora } = entrada;
  const { id, organizationId: org, codigo, workflowRunId } = entrada.pedido;
  const reler = async (): Promise<Pedido> => (await store.liberacao.obterPedido(org, id))?.pedido ?? entrada.pedido;
  const aberto = (p: Pedido) => p.status === "aberta" && agora < p.expiraEm;

  const p = await reler();
  if (!aberto(p)) return [await textoDoEncerrado(store, p, agora)];

  /** Montar e mandar leva tempo: a pessoa ainda é responsável e o pedido ainda está aberto? */
  const podeVer = async () => (await store.liberacao.consultarDetalhes({ pessoa, telefone, codigo })).tipo === "detalhes";

  let documento: DocumentoPdf | null = null;
  try {
    if (decidirGeracaoPdf("TelaVermelha", { solicitadoExplicitamente: true }).permitido) {
      const { dados, geradoEm } = await montarDados(store, p, agora);
      documento = await gerarPdf(dados, geradoEm);
    }
  } catch (erro) {
    registrarFalha("PDF", workflowRunId, erro);
  }

  if (documento) {
    // Se lançar, não se sabe se saiu: não manda de novo.
    const r = await porteiro
      .enviar(
        {
          organizationId: org,
          classe: "liberacao",
          destino: { tipo: "pessoa", usuarioId: pessoa.usuarioId, organizacaoDaPessoa: pessoa.organizationId },
          conteudo: { texto: T.M23({ codigo }), documento: { ...documento, bytes: new Uint8Array(documento.bytes) } },
          referencia: { pedidoId: id },
          valeAte: p.expiraEm,
          sensivel: true,
          nivelMinimo: Math.min(...p.responsaveis.filter((x) => x.fase === p.fase && mesmaPessoa(x, pessoa)).map((x) => x.nivelMinimo), 4),
          chaveIdempotencia: `liberacao:${id}:${pessoa.usuarioId}:detalhes:${idDaMensagem}`,
          origem: `liberacao:${id}`,
          correlationId: workflowRunId,
        },
        { autorizar: podeVer },
      )
      .catch((erro: unknown) => {
        registrarFalha("envio do PDF", workflowRunId, erro);
        return null;
      });
    if (!r || ["enviado", "incerto", "duplicado"].includes(r.tipo)) return [];
  }
  if (await podeVer()) return [T.M23_sem_pdf(await verPedido(store, p, agora))];
  const atual = await reler();
  return [aberto(atual) ? T.M20({ codigo }) : await textoDoEncerrado(store, atual, agora)];
}
