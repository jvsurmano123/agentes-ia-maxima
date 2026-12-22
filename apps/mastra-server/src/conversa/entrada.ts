/**
 * O que a conversa trata sem o agente, nesta ordem: código de posse, liberação, preferência de envio, respostas
 * curtas e ações. O agente só recebe o que sobra.
 */
import type { GovernanceStore } from "@maxima/governance-db";
import type { AcaoRespondida } from "../acoes/resposta.js";
import { atenderAcoes, interacoesParaArbitro, responderInteracao, type DepsDaConversaDeAcoes } from "../acoes/atender.js";
import { lerComandoDeAcao } from "../acoes/comandos.js";
import { contextoDaResposta, lerRespostaDeCobranca, marcarRespondida } from "../acoes/resposta.js";
import { registrarFalha } from "../liberacao/avisar.js";
import { tentarPosse } from "../liberacao/cadastro.js";
import { lerLiberacao, lerTranscricao, type DepsDoLeitor } from "../liberacao/leitor.js";
import { HORARIO_PADRAO } from "../porteiro/contrato.js";
import { lerPreferencia, TEXTOS_DE_PREFERENCIA } from "../porteiro/preferencias.js";
import { fusoDaOrganizacao } from "../metodologia/plano-acao.js";
import { arbitrar, textoDaPergunta, type EsperasAbertas } from "./arbitro.js";
import type { EntradaDaConversa, PessoaDaConversa, RespostaDaConversa } from "./contrato.js";

export interface DepsDaEntrada {
  store: GovernanceStore;
  leitor: Omit<DepsDoLeitor, "arbitrarResposta">;
  acoes: DepsDaConversaDeAcoes;
  /** Há "de qual fazenda?" esperando esta pessoa nesta conversa? */
  escolhaDeFazenda(entrada: EntradaDaConversa): Promise<boolean>;
}

export const TEXTOS_DA_ENTRADA = {
  tente_de_novo: () => "Não consegui registrar isso agora. Nada mudou. Mande de novo daqui a alguns minutos.",
};

const responder = (texto: string, sigilosa = false): RespostaDaConversa => ({ textos: [texto], sigilosa });

export type LeituraDeCobranca =
  | { tipo: "responder"; resposta: RespostaDaConversa }
  | { tipo: "contexto"; contexto: string; acao: AcaoRespondida }
  | null;

export function criarEntrada(deps: DepsDaEntrada) {
  const { store } = deps;

  async function esperasDe(entrada: EntradaDaConversa, pessoa: PessoaDaConversa): Promise<EsperasAbertas> {
    const [liberacoes, interacoes, escolhaDeFazenda] = await Promise.all([
      store.liberacao.esperasDaPessoa({ organizationId: pessoa.organizationId, usuarioId: pessoa.usuarioId }),
      interacoesParaArbitro({ store }, { ...entrada, pessoa }),
      deps.escolhaDeFazenda(entrada),
    ]);
    // `LIBERA` acabou de pedir um SIM, e essa resposta não fica no histórico: a última pergunta foi outra.
    return { liberacoes, interacoes: liberacoes.length ? interacoes.map((i) => ({ ...i, recente: false })) : interacoes, escolhaDeFazenda };
  }

  const leitor: DepsDoLeitor = {
    ...deps.leitor,
    async arbitrarResposta(entrada) {
      if (!entrada.pessoa) return "liberacao";
      const esperas = await esperasDe(entrada, entrada.pessoa);
      const dono = arbitrar(entrada.msg.text, esperas);
      if (dono?.dono === "perguntar") return responder(textoDaPergunta(esperas), true);
      return dono === null || dono.dono === "liberacao" ? "liberacao" : "outra_frente";
    },
  };

  /** `voltar` e companhia, gravados no cadastro da pessoa. Nada aqui passa pelo modelo. */
  async function preferencia({ msg, agora, correlationId }: EntradaDaConversa, pessoa: PessoaDaConversa): Promise<RespostaDaConversa | null> {
    const comando = msg.media ? null : lerPreferencia(msg.text);
    if (!comando) return null;
    try {
      const org = pessoa.organizationId;
      const { preferencia: gravada } = await store.envios.aplicarPreferencia(org, pessoa.usuarioId, comando, new Date(msg.timestamp));
      const fuso = fusoDaOrganizacao((await store.getOrganizacao(org))?.parametrosMetodologia);
      switch (comando) {
        case "pausar":
          return responder(TEXTOS_DE_PREFERENCIA.pausar({ pausadoAte: gravada.pausadoAte ?? agora, fuso }));
        case "so_tarde": {
          const { horario } = await store.envios.lerConfiguracaoEnvio(org);
          return responder(TEXTOS_DE_PREFERENCIA.so_tarde({ horario: { ...HORARIO_PADRAO, ...horario, fuso } }));
        }
        default:
          return responder(TEXTOS_DE_PREFERENCIA[comando]());
      }
    } catch (erro) {
      registrarFalha("preferência", correlationId, erro);
      return responder(TEXTOS_DA_ENTRADA.tente_de_novo());
    }
  }

  return {
    leitor,

    /** Roda antes de recusar quem não tem cadastro e antes de gravar qualquer coisa da mensagem. */
    async antesDeTudo(entrada: EntradaDaConversa): Promise<RespostaDaConversa | null> {
      return (await tentarPosse({ store }, entrada)) ?? (await lerLiberacao(leitor, entrada));
    },

    preferencia: (entrada: EntradaDaConversa) => (entrada.pessoa ? preferencia(entrada, entrada.pessoa) : Promise.resolve(null)),

    /** Respostas curtas e ações. Fora do ar, um comando recebe "tente de novo" e o resto segue para o agente. */
    async acoes(entrada: EntradaDaConversa): Promise<RespostaDaConversa | null> {
      const { pessoa, msg } = entrada;
      if (!pessoa) return null;
      let eraResposta = false;
      try {
        if (!msg.isGroup && !msg.media) {
          const esperas = await esperasDe(entrada, pessoa);
          const dono = arbitrar(msg.text, esperas);
          eraResposta = dono?.dono === "interacao";
          if (dono?.dono === "perguntar") return responder(textoDaPergunta(esperas), esperas.liberacoes.length > 0);
          if (dono?.dono === "interacao") return await responderInteracao(deps.acoes, entrada, dono);
          // O número é da escolha de fazenda: quem a trata é a conversa.
          if (dono?.dono === "fazenda") return null;
        }
        if (!msg.isGroup) await marcarRespondida(store, entrada);
        return await atenderAcoes(deps.acoes, entrada);
      } catch (erro) {
        registrarFalha("ações", entrada.correlationId, erro);
        return eraResposta || lerComandoDeAcao(msg.text) ? responder(TEXTOS_DA_ENTRADA.tente_de_novo()) : null;
      }
    },

    transcricao: (entrada: EntradaDaConversa, texto: string) => lerTranscricao(leitor, entrada, texto),

    /** Texto livre de quem foi cobrado, já com a transcrição. */
    async respostaDeCobranca(entrada: EntradaDaConversa): Promise<LeituraDeCobranca> {
      try {
        const lida = await lerRespostaDeCobranca(store, entrada);
        if (lida.tipo === "perguntar") return { tipo: "responder", resposta: lida.resposta };
        return lida.tipo === "acao" ? { tipo: "contexto", contexto: contextoDaResposta(lida), acao: lida.acao } : null;
      } catch (erro) {
        registrarFalha("resposta de cobrança", entrada.correlationId, erro);
        return null;
      }
    },
  };
}
export type Entrada = ReturnType<typeof criarEntrada>;
