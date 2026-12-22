/** Tudo o que espera uma pessoa, e só ela: liberações, confirmações e ações. Sem modelo. */
import type { GovernanceStore, Pedido } from "@maxima/governance-db";
import type { InteracaoPendente, PedidoAcao } from "@maxima/shared-types";
import { z } from "zod";
import type { PessoaDaConversa } from "../conversa/contrato.js";
import { limparCampo } from "../conversa/texto.js";
import { NOME_DA_ACAO } from "../liberacao/textos.js";
import type { Valor } from "../liberacao/valor.js";
import { codigoDaAcao, codigoDoPedido } from "./comandos.js";
import { NIVEL_DE_GESTOR, resolverPessoa, superioresDe } from "./pessoas.js";
import { acoesAbertas, lerCadastro, nivelNaOrganizacao, textoDoPedido, type AcaoDaPessoa, type CadastroDaOrganizacao } from "./servico.js";
import { TEXTOS_DE_ACAO, type PendenciasDaPessoa } from "./textos.js";

const AcaoNoContextoSchema = z.object({ planoId: z.string(), acaoId: z.string(), codigo: z.number() });
/** O que uma pergunta desta frente guarda. Da mensagem original fica só o que permite achá-la de novo, sem o remetente. */
export const ContextoDaInteracaoSchema = z.object({
  acao: AcaoNoContextoSchema.optional(),
  /** Conversa em que a pergunta foi feita: diz se ela ainda é a última mensagem do Max. */
  correlationId: z.string().optional(),
  /** Quem pode ser escolhido, na ordem mostrada. */
  pessoas: z.array(z.string()).optional(),
  /** Ações que podem ser escolhidas, na ordem mostrada. */
  acoes: z.array(z.number()).optional(),
  mensagem: z
    .object({
      messageId: z.string(),
      sessionId: z.string(),
      idDoProvedor: z.string().nullable().optional(),
      timestamp: z.string(),
      texto: z.string().nullable(),
      media: z.object({ kind: z.enum(["audio", "image", "document"]), mimeType: z.string(), url: z.string().optional(), mediaMessageId: z.string().optional() }).optional(),
    })
    .optional(),
});
export type ContextoDaInteracao = z.infer<typeof ContextoDaInteracaoSchema>;
export const lerContexto = (i: InteracaoPendente): ContextoDaInteracao => ContextoDaInteracaoSchema.catch({}).parse(i.contexto);

/** Pergunta repetida em `mostrar`, às vezes junto de outras: o número não diz qual, o código diz. */
const pedirCodigo = (pergunta: string, referencia: string): string => pergunta.replace(/\n\*1\* .*$/, `\nResponda *SIM ${referencia}* ou *NÃO ${referencia}*.`);

/** Uma coisa a confirmar: `resumo` na lista, `texto` inteiro em `mostrar`. */
export interface Confirmacao {
  resumo: string;
  texto: string;
  desde: string;
}
export interface Pendencias extends Omit<PendenciasDaPessoa, "confirmacoes"> {
  /** Da mais antiga à mais nova. */
  confirmacoes: Confirmacao[];
  fuso: string;
}

const valorDoPedido = ({ valor }: Pedido): Valor =>
  valor.situacao === "legivel" && valor.centavos !== null
    ? { situacao: "legivel", centavos: BigInt(valor.centavos) }
    : { situacao: valor.situacao === "nao_se_aplica" ? "nao_se_aplica" : "ilegivel", centavos: null };

const nomeDaLiberacao = (p: Pedido): string => p.apresentacao.acao ?? (p.acaoIrreversivel ? NOME_DA_ACAO[p.acaoIrreversivel] : "Decisão");

export const provaCombinada = ({ acao }: Pick<AcaoDaPessoa, "acao">): string => acao.evidenciaEsperada ?? "uma foto ou um relato curto do que foi feito";

/**
 * As liberações vêm de todas as Organizações em que a pessoa responde por algo; ações e pedidos, da Organização do
 * cadastro dela, a única em que alguém pode ser dono ou gestor. `previaDoAviso` monta o texto de um aviso à espera.
 */
export async function listarPendencias(
  deps: { store: GovernanceStore; previaDoAviso: (i: InteracaoPendente) => string },
  pessoa: Pick<PessoaDaConversa, "organizationId" | "usuarioId" | "telefone">,
  agora: Date,
): Promise<Pendencias> {
  const { store } = deps;
  const { organizationId: org, usuarioId, telefone } = pessoa;
  const cadastro = await lerCadastro(store, org);
  const [liberacoes, interacoes, pedidos, abertas, nivel] = await Promise.all([
    store.liberacao.pedidosDaPessoa({ organizationId: org, usuarioId }, telefone),
    store.acoes.interacoesAbertas(org, usuarioId, agora),
    store.acoes.listarPedidos(org, { gestorId: usuarioId, status: "aberto" }),
    acoesAbertas(store, org, cadastro.usuarios, agora),
    nivelNaOrganizacao(store, { usuarioId, organizacaoDaPessoa: org }, org),
  ]);
  const minhas = abertas.filter((a) => a.dono === usuarioId);
  const daAcao = (i: InteracaoPendente) => minhas.find((a) => a.codigo === lerContexto(i).acao?.codigo);

  const confirmacoes: Confirmacao[] = interacoes.flatMap((i) => {
    if (i.tipo === "aviso") return [{ resumo: "Aviso que você pediu para mandar", texto: pedirCodigo(deps.previaDoAviso(i), "AVISO"), desde: i.criadoEm }];
    const a = daAcao(i);
    if (i.tipo !== "confirmar_prova" || !a) return [];
    return [{ resumo: `Prova da ${codigoDaAcao(a.codigo)}`, texto: pedirCodigo(TEXTOS_DE_ACAO.confirmar_prova({ acao: a.codigo, descricao: a.acao.oQue }), codigoDaAcao(a.codigo)), desde: i.criadoEm }];
  });
  if (nivel >= NIVEL_DE_GESTOR) {
    confirmacoes.push(...(await pedidosParaResponder(store, org, pedidos, abertas, cadastro)), ...semDono(usuarioId, abertas, cadastro));
  }
  return {
    liberacoes: liberacoes.map((p) => ({ codigo: p.codigo, acao: nomeDaLiberacao(p), valor: valorDoPedido(p), expiraEm: p.expiraEm })),
    confirmacoes: confirmacoes.sort((a, b) => a.desde.localeCompare(b.desde)),
    acoes: minhas.map(({ codigo, acao }) => ({ codigo, descricao: acao.oQue, prazo: acao.quando })),
    fuso: cadastro.fuso,
  };
}

async function pedidosParaResponder(
  store: GovernanceStore,
  org: string,
  pedidos: readonly PedidoAcao[],
  abertas: readonly AcaoDaPessoa[],
  cadastro: CadastroDaOrganizacao,
): Promise<Confirmacao[]> {
  const saida: Confirmacao[] = [];
  for (const p of pedidos) {
    const alvo = abertas.find((a) => a.ref.planoId === p.planoId && a.ref.acaoId === p.acaoId);
    if (!alvo) continue;
    const prova = p.valor.provaId ? await store.acoes.obterProva(org, p.valor.provaId) : null;
    saida.push({ resumo: `Pedido ${codigoDoPedido(p.codigo)}, sobre a ${codigoDaAcao(alvo.codigo)}`, texto: textoDoPedido(p, { ...alvo, prova, cadastro }), desde: p.criadoEm });
  }
  return saida;
}

/** Ação de alguém da equipe da pessoa, mas sem dono confirmado (homônimo ou só o nome): ninguém a recebe até isso mudar. */
function semDono(usuarioId: string, abertas: readonly (AcaoDaPessoa & { dono: string | null })[], { ficha, usuarios }: CadastroDaOrganizacao): Confirmacao[] {
  return abertas.flatMap(({ dono, acao, codigo }) => {
    if (dono) return [];
    const peloNome = resolverPessoa(acao.quem.nome, usuarios, ficha);
    const candidatos = acao.quem.usuarioId ? [acao.quem.usuarioId] : peloNome.tipo === "uma" ? [peloNome.id] : peloNome.tipo === "varias" ? peloNome.ids : [];
    if (!candidatos.some((id) => usuarios.some((u) => u.id === id && u.ativo) && superioresDe(id, ficha, usuarios).includes(usuarioId))) return [];
    const a = codigoDaAcao(codigo);
    const texto = `*${a}* · ${limparCampo(acao.oQue, 80)}\nEstá no nome de ${limparCampo(acao.quem.nome, 30)}, mas falta confirmar de quem é. Responda *passar ${a}* com nome e cargo.`;
    return [{ resumo: `De quem é a ${a}?`, texto, desde: acao.quando }];
  });
}
