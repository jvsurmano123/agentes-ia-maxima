/**
 * "Avisa o Fulano": o agente só propõe. O texto e o destinatário ficam gravados, a pessoa vê a prévia e confirma, e
 * quem envia é este código, pelo porteiro, com o texto gravado.
 */
import { createTool } from "@mastra/core/tools";
import type { GovernanceStore } from "@maxima/governance-db";
import type { InteracaoPendente } from "@maxima/shared-types";
import type { ToolSet } from "@maxima/tool-registry";
import { z } from "zod";
import { getMaximaContext } from "../context.js";
import type { PessoaDaConversa, RespostaDaConversa } from "../conversa/contrato.js";
import { formatarPrazo, limparTexto } from "../conversa/texto.js";
import { carregarFicha } from "../metodologia/ficha.js";
import { fusoDaOrganizacao } from "../metodologia/plano-acao.js";
import type { Porteiro, ResultadoDoPorteiro } from "../porteiro/porta.js";
import { cargoDe, opcoesDePessoa, resolverPessoa } from "./pessoas.js";
import { TEXTOS_DE_ACAO } from "./textos.js";

export const PROPOR_AVISO_TOOL_ID = "propor_aviso";
/** Chave do `RequestContext` com a mensagem real que o agente está atendendo. Só o servidor grava; ausente no Playground. */
export const MAXIMA_MENSAGEM_KEY = "maxima__mensagem";
export interface MensagemEmAtendimento {
  sessao: string;
  mensagemId: string;
}

const LIMITE_DO_AVISO = 300;
const VALIDADE_MS = 30 * 60_000;

const ContextoDoAvisoSchema = z.object({ paraUsuarioId: z.string().uuid(), para: z.string(), texto: z.string().min(1) });
const lerAviso = (i: InteracaoPendente) => ContextoDoAvisoSchema.safeParse(i.contexto).data ?? null;

const negar = (code: string, mensagem: string) => ({ status: "NEGADO" as const, code, mensagem });

export function criarFerramentaDeAviso({ store, now = () => new Date() }: { store: GovernanceStore; now?: () => Date }): ToolSet {
  return {
    [PROPOR_AVISO_TOOL_ID]: createTool({
      id: PROPOR_AVISO_TOOL_ID,
      description:
        "Prepara um aviso de quem está falando para outra pessoa da mesma Organização (ex.: \"avisa o João que o caminhão chega às 14h\"). NÃO envia: devolve a prévia, e o aviso só sai depois que a pessoa confirmar com 1. Mostre a prévia exatamente como veio. Se houver mais de uma pessoa com o nome, pergunte qual é.",
      inputSchema: z.object({
        para: z.string().trim().min(2).max(120).describe("Nome da pessoa, como foi dito. Se houver mais de uma, some o cargo (ex.: João vaqueiro)."),
        texto: z.string().trim().min(2).max(LIMITE_DO_AVISO).describe("O recado, com as palavras de quem pediu. Sem acrescentar nada."),
      }),
      execute: async ({ para, texto }, context) => {
        const rc = (context as { requestContext?: { get(k: string): unknown } } | undefined)?.requestContext;
        const ctx = getMaximaContext(rc);
        if (!ctx) return negar("CONTEXTO_AUSENTE", "Contexto de identidade ausente: não avise ninguém.");
        const mensagem = rc?.get(MAXIMA_MENSAGEM_KEY) as MensagemEmAtendimento | undefined;
        if (ctx.channelType !== "whatsapp_dm" || !mensagem) return negar("SO_NO_PRIVADO", "Aviso a outra pessoa só é combinado na conversa privada do WhatsApp. Nada foi enviado.");
        const org = ctx.organizationId;
        if (ctx.naoCadastrado || (ctx.targetOrganizationId && ctx.targetOrganizationId !== org)) {
          return negar("FORA_DA_ORGANIZACAO", "Só dá para avisar alguém da mesma Organização de quem pediu. Nada foi enviado.");
        }

        const [usuarios, { ficha }] = await Promise.all([store.listUsuarios(org), carregarFicha(store, org)]);
        const achada = resolverPessoa(para, usuarios, ficha);
        if (achada.tipo === "nenhuma") return negar("PESSOA_NAO_ENCONTRADA", `Não achei ${limparTexto(para, 60)} no cadastro da Organização. Nada foi enviado.`);
        if (achada.tipo === "varias") {
          const opcoes = opcoesDePessoa(achada.ids, usuarios, ficha);
          if (!opcoes) return negar("HOMONIMOS_IGUAIS", "Há mais de uma pessoa com esse nome e nada no cadastro que as diferencie. Nada foi enviado.");
          return { status: "PERGUNTAR" as const, mensagem: TEXTOS_DE_ACAO.qual_pessoa({ opcoes }) };
        }
        if (achada.id === ctx.userId) return negar("MESMA_PESSOA", "O aviso é para outra pessoa, não para quem pediu.");
        const { nome } = usuarios.find((u) => u.id === achada.id)!;
        const cargo = cargoDe(achada.id, ficha);
        // Com homônimo, a prévia precisa dizer qual deles é, e cabe pouco: primeiro nome e cargo.
        const temHomonimo = resolverPessoa(nome, usuarios, ficha).tipo === "varias";
        const agora = now();
        const interacao = await store.acoes.abrirInteracao(
          org,
          {
            usuarioId: ctx.userId,
            sessao: mensagem.sessao,
            tipo: "aviso",
            contexto: { paraUsuarioId: achada.id, para: limparTexto(temHomonimo && cargo ? `${nome.split(" ")[0]} (${cargo})` : nome, 60), texto: limparTexto(texto, LIMITE_DO_AVISO), correlationId: ctx.correlationId },
            expiraEm: new Date(agora.getTime() + VALIDADE_MS),
            // Dois avisos na mesma mensagem: vale o último, e a prévia dele.
            mensagemOrigem: null,
          },
          agora,
        );
        return { status: "AGUARDANDO_CONFIRMACAO" as const, previa: previaDoAviso(interacao) };
      },
    }),
  };
}

/** Texto fixo da prévia; vazio se não é um aviso. */
export function previaDoAviso(interacao: InteracaoPendente): string {
  const aviso = interacao.tipo === "aviso" ? lerAviso(interacao) : null;
  return aviso ? TEXTOS_DE_ACAO.previa_do_aviso(aviso) : "";
}

/** A pessoa confirma o que leu: se o agente mudou a prévia, vale a gravada. */
export function comPreviaDoAviso(texto: string, ferramentas: readonly { toolId: string; output: unknown }[]): string {
  const previa = (ferramentas.filter((f) => f.toolId === PROPOR_AVISO_TOOL_ID).at(-1)?.output as { previa?: unknown } | undefined)?.previa;
  return typeof previa !== "string" || texto.includes(previa) ? texto : previa;
}

const responder = (texto: string): RespostaDaConversa => ({ textos: [texto], sigilosa: false });

/** O que dizer a quem pediu. Bloqueio nunca conta o motivo: poderia revelar que o outro pediu silêncio. */
function desfecho(r: ResultadoDoPorteiro, para: string, agora: Date, fuso: string): string {
  switch (r.tipo) {
    case "enviado":
      return `Pronto, avisei ${para}.`;
    case "adiado":
      return `Guardei o aviso. ${para} recebe ${formatarPrazo(r.ate, agora, fuso)}.`;
    case "incerto":
      return `Mandei o aviso para ${para}, mas o WhatsApp não confirmou. Não vou mandar de novo, para não repetir.`;
    case "falhou":
      return `O aviso para ${para} ainda não saiu. Vou tentar de novo em alguns minutos.`;
    case "duplicado":
      return `Esse aviso para ${para} já foi tratado. Não mandei de novo.`;
    default:
      return `Não consegui entregar o aviso para ${para}. Se for urgente, fale direto com a pessoa.`;
  }
}

/**
 * Resposta à prévia, já ligada à interação por `arbitrar`. Fechar vem antes de enviar: só quem fecha envia, e a chave
 * do envio é a da interação.
 */
export async function responderAviso(
  deps: { store: GovernanceStore; porteiro: Pick<Porteiro, "enviar"> },
  p: {
    organizationId: string;
    pessoa: PessoaDaConversa;
    interacaoId: string;
    resposta: "confirmar" | "corrigir" | "descartar" | "invalida";
    correlationId: string;
    agora: Date;
  },
): Promise<RespostaDaConversa> {
  const { store, porteiro } = deps;
  const { organizationId: org, pessoa, agora } = p;
  if (p.resposta === "corrigir" || p.resposta === "invalida") return responder(TEXTOS_DE_ACAO.resposta_invalida({ referencia: "AVISO" }));
  const fechada = await store.acoes.fecharInteracao(
    org,
    p.interacaoId,
    { usuarioId: pessoa.usuarioId, desfecho: p.resposta === "confirmar" ? "confirmada" : "descartada" },
    agora,
  );
  const aviso = fechada?.tipo === "aviso" ? lerAviso(fechada) : null;
  if (!fechada || !aviso) return responder("Esse aviso não está mais esperando resposta. Se ainda precisar, peça de novo.");
  if (p.resposta === "descartar") return responder("Certo, não mandei nada.");

  const { org: organizacao } = await carregarFicha(store, org);
  const r = await porteiro.enviar({
    organizationId: org,
    classe: "aviso_sistema",
    destino: { tipo: "pessoa", usuarioId: aviso.paraUsuarioId },
    conteudo: { texto: TEXTOS_DE_ACAO.aviso({ de: pessoa.nome, texto: aviso.texto }), assunto: limparTexto(`Recado de ${pessoa.nome}: ${aviso.texto}`, 160) },
    referencia: { interacaoId: fechada.id, deUsuarioId: pessoa.usuarioId },
    sensivel: true,
    nivelMinimo: 0,
    chaveIdempotencia: `aviso:${fechada.id}`,
    origem: `aviso:${pessoa.usuarioId}`,
    correlationId: p.correlationId,
  });
  return responder(desfecho(r, aviso.para, agora, fusoDaOrganizacao(organizacao?.parametrosMetodologia)));
}
