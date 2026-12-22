/** Quem decide um Pedido de Liberação. Vem só da configuração da Organização e do cadastro, nunca do modelo. */
import {
  ehB2b,
  NIVEL_MINIMO_DO_PAPEL,
  type ConfigLiberacao,
  type GovernanceStore,
  type NovoPedido,
  type PapelDeResponsavel,
  type Pedido,
  type RefPessoa,
  type Responsavel,
} from "@maxima/governance-db";
import type { AcaoIrreversivelTipo } from "@maxima/shared-types";
import { liberacoesExigidas, lerValorCentavos, valorDaAcao, VALOR_ILEGIVEL, type Valor } from "./valor.js";

type Trava = Pick<NovoPedido, "motivo" | "acaoIrreversivel" | "ferramenta" | "payload" | "campoValor" | "auditorDivergiu"> & {
  /** Já lido quando o pedido foi aberto. */
  valor?: Valor;
};
type Decisor = "dono" | "gerente" | "equipe_maxima" | "fazenda_e_maxima";

const DECISOR_DA_ACAO: Readonly<Record<AcaoIrreversivelTipo, Decisor>> = {
  pagamento_bancario: "dono",
  fechamento_compra: "dono",
  emissao_boleto: "dono",
  prorrogacao_boleto: "dono",
  emissao_fiscal: "dono",
  envio_proposta_abaixo_margem: "gerente",
  publicacao_marketing: "gerente",
  confirmacao_pedido_b2b: "fazenda_e_maxima",
  ativacao_agente_sandbox: "equipe_maxima",
};

/** `null` = só a equipe Máxima, na fase do auditor. */
function decisorDoCliente(t: Trava): Decisor | null {
  const acao = t.acaoIrreversivel ?? null;
  if (ehB2b({ motivo: t.motivo, acaoIrreversivel: acao })) return "fazenda_e_maxima";
  if (acao !== null) return DECISOR_DA_ACAO[acao];
  if (t.motivo === "violacao_margem_minima") return "gerente";
  return t.ferramenta === null && t.motivo === "divergencia_cross_model" ? null : "dono";
}

function pessoasExigidas(t: Trava, limiteCentavos: number): 1 | 2 {
  const acao = t.acaoIrreversivel ?? null;
  if (acao === null && t.ferramenta === null) return 1;
  const valor = t.valor ?? (acao === null ? lerValorCentavos(t.payload, t.campoValor) : valorDaAcao(acao, t.payload, t.campoValor));
  return liberacoesExigidas(valor, false, BigInt(limiteCentavos));
}

/** Pessoas da própria Organização que cobrem a falta de indicação, por nível. */
export interface ReservaPorNivel {
  nivel4: readonly RefPessoa[];
  nivel3: readonly RefPessoa[];
}

export function montarResponsaveis(
  trava: Trava,
  config: Pick<ConfigLiberacao, "responsaveis" | "limiteCentavos">,
  reserva: ReservaPorNivel,
): Responsavel[] {
  const lista: Responsavel[] = [];
  const incluir = (
    pessoas: readonly RefPessoa[],
    papel: PapelDeResponsavel,
    campos: { fase?: Responsavel["fase"]; superior?: boolean; nivelMinimo?: Responsavel["nivelMinimo"] } = {},
  ) => {
    const { fase = "cliente", superior = false, nivelMinimo = NIVEL_MINIMO_DO_PAPEL[papel] } = campos;
    for (const { organizationId, usuarioId } of pessoas) {
      // Quem já decide não precisa ser também o superior.
      if (lista.some((r) => r.fase === fase && r.usuarioId === usuarioId)) continue;
      lista.push({ organizationId, usuarioId, fase, nivelMinimo, superior });
    }
  };
  const indicados = (papel: PapelDeResponsavel): readonly RefPessoa[] => config.responsaveis[papel] ?? [];
  const donos = indicados("dono").length > 0 ? indicados("dono") : reserva.nivel4;

  if (trava.auditorDivergiu) {
    incluir(indicados("equipe_maxima"), "equipe_maxima", { fase: "auditor" });
    incluir(indicados("gestor_maxima"), "gestor_maxima", { fase: "auditor", superior: true });
  }

  switch (decisorDoCliente(trava)) {
    case null:
      break;
    case "fazenda_e_maxima":
      incluir(donos, "dono");
      incluir(indicados("equipe_maxima"), "equipe_maxima");
      incluir(indicados("gestor_maxima"), "gestor_maxima", { superior: true });
      break;
    case "equipe_maxima":
      // Ativar agente exige Nível 4 também na gravação.
      incluir(indicados("equipe_maxima"), "equipe_maxima", { nivelMinimo: 4 });
      incluir(indicados("gestor_maxima"), "gestor_maxima", { nivelMinimo: 4, superior: true });
      break;
    default: {
      const gerentes = decisorDoCliente(trava) === "gerente" ? indicados("gerente") : [];
      const primeiros = gerentes.length > 0 ? gerentes : donos;
      incluir(primeiros, gerentes.length > 0 ? "gerente" : "dono");
      if (pessoasExigidas(trava, config.limiteCentavos) === 2) {
        const outra = (pessoas: readonly RefPessoa[]) => pessoas.find((p) => !primeiros.some((d) => d.usuarioId === p.usuarioId));
        // Uma só: duas "segundas pessoas" não podem liberar sem quem é o responsável da ação.
        const segunda = outra(indicados("segunda_pessoa")) ?? outra(donos) ?? outra(reserva.nivel4) ?? outra(reserva.nivel3);
        if (segunda) incluir([segunda], "segunda_pessoa");
      }
      if (gerentes.length > 0) incluir(donos, "dono", { superior: true });
    }
  }
  return lista;
}

export async function responsaveisDoPedido(store: GovernanceStore, organizationId: string, trava: Trava): Promise<Responsavel[]> {
  const config = await store.liberacao.lerConfiguracao(organizationId);
  const indicadas = [...(config.responsaveis.dono ?? []), ...(config.responsaveis.segunda_pessoa ?? [])];
  const completa = (config.responsaveis.dono?.length ?? 0) > 0 && new Set(indicadas.map((p) => p.usuarioId)).size > 1;
  return montarResponsaveis(trava, config, completa ? { nivel4: [], nivel3: [] } : await lerReserva(store, organizationId));
}

async function lerReserva(store: GovernanceStore, organizationId: string): Promise<ReservaPorNivel> {
  const pessoas: Array<RefPessoa & { nivel: number | null }> = [];
  for (const u of await store.listUsuarios(organizationId)) {
    if (!u.ativo) continue;
    const nivel = await store.resolverNivelEfetivo({ organizationId, userId: u.id }, organizationId);
    pessoas.push({ organizationId, usuarioId: u.id, nivel });
  }
  const doNivel = (n: number) => pessoas.filter((p) => p.nivel === n).map(({ usuarioId }) => ({ organizationId, usuarioId }));
  return { nivel4: doNivel(4), nivel3: doNivel(3) };
}

/** Muito acima do que uma Organização tem aberto ao mesmo tempo; o que passar mantém a lista antiga. */
const LIMITE_DE_ABERTOS = 1000;

/** Quem decide cada pedido aberto, relido agora: para quando a chave muda e os abertos nascem de novo. */
export async function responsaveisDosAbertos(store: GovernanceStore, organizationId: string): Promise<Map<string, Responsavel[]>> {
  const abertos = (await store.liberacao.listarPedidos(organizationId, { status: "aberta", limite: LIMITE_DE_ABERTOS })).map((d) => d.pedido);
  const reais = abertos.filter((p) => !ehTeste(p));
  const lidos = await Promise.all(
    reais.map(async (p) => [p.id, await responsaveisDoPedido(store, organizationId, { ...p, campoValor: null, valor: valorDoPedido(p) })] as const),
  );
  return new Map(lidos);
}

/** Teste do Playground: ninguém é avisado, por isso segue sem responsável. */
const ehTeste = (p: Pedido): boolean =>
  p.ferramenta === null && typeof p.payload === "object" && p.payload !== null && (p.payload as { origem?: unknown }).origem === "playground";

const valorDoPedido = ({ valor }: Pedido): Valor =>
  valor.situacao === "legivel" && valor.centavos !== null
    ? { situacao: "legivel", centavos: BigInt(valor.centavos) }
    : valor.situacao === "nao_se_aplica"
      ? { situacao: "nao_se_aplica", centavos: null }
      : VALOR_ILEGIVEL;
