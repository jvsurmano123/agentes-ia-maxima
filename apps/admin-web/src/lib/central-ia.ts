/**
 * Central de IA (ADR-0014) no Admin: rótulos, chave mascarada e escolha de modelo por Função de IA.
 *
 * O console nunca recebe a chave em texto puro — só `hasKey`/`keyHint`. As regras de verdade
 * (tipos aceitos por função, Cross-Model, SSRF) ficam no servidor; aqui só antecipamos os avisos
 * para o operador corrigir antes de salvar.
 */
import {
  IA_FUNCAO_LABELS,
  LLM_PROVIDER_LABELS,
  familiaDoModelo,
  modeloServeParaFuncao,
  tiposDeConexaoDaFuncao,
  type ConexaoIa,
  type IaCandidato,
  type IaCandidatoOrigem,
  type IaFuncao,
  type IaFuncaoEstado,
  type IaFuncaoSituacao,
  type LlmProvider,
  type ModeloRef,
} from "@maxima/shared-types";

/** Prefixo típico da chave de cada tipo (só como dica no campo). */
export const PLACEHOLDER_CHAVE: Record<LlmProvider, string> = {
  anthropic: "sk-ant-…",
  google: "AIza…",
  openai: "sk-…",
  deepseek: "sk-…",
  groq: "gsk_…",
  openai_compativel: "Chave do serviço",
};

/** Sigla do avatar de cada tipo. */
export const SIGLA_DO_TIPO: Record<LlmProvider, string> = {
  anthropic: "A",
  google: "G",
  openai: "O",
  deepseek: "D",
  groq: "Gq",
  openai_compativel: "C",
};

/** Classe do badge de cada situação de função. */
export const BADGE_SITUACAO: Record<IaFuncaoSituacao, string> = {
  ok: "is-green",
  reserva: "is-amber",
  ambiente: "is-accent",
  sem_modelo: "is-red",
  desligada: "",
};

export const ROTULO_ORIGEM: Record<IaCandidatoOrigem, string> = {
  principal: "Principal",
  reserva: "Reserva",
  ambiente: "Variável do servidor",
};

/** Idiomas oferecidos para a Transcrição (código ISO-639-1 enviado ao Whisper). */
export const IDIOMAS_TRANSCRICAO: ReadonlyArray<{ codigo: string; rotulo: string }> = [
  { codigo: "pt", rotulo: "Português" },
  { codigo: "es", rotulo: "Espanhol" },
  { codigo: "en", rotulo: "Inglês" },
];

export function rotuloTipo(provider: LlmProvider): string {
  return LLM_PROVIDER_LABELS[provider];
}

/**
 * Máscara de exibição: `sk-ant-api03-abc…wxyz` → `sk-a…wxyz`. Defesa em profundidade caso uma
 * dica chegue sem máscara (nunca mostra mais que 8 caracteres).
 */
export function mascararChave(valor: string): string {
  const limpo = valor.trim();
  if (limpo.length === 0) return "";
  if (limpo.length <= 8) return "•".repeat(limpo.length);
  return `${limpo.slice(0, 4)}…${limpo.slice(-4)}`;
}

/** Texto da chave no card da conexão. */
export function exibirDicaChave(conexao: Pick<ConexaoIa, "hasKey" | "keyHint">): string {
  if (!conexao.hasKey) return "Sem chave";
  const dica = conexao.keyHint;
  if (!dica) return "Chave cifrada";
  const pareceMascarada = /[…*•]|\.{3}/.test(dica);
  return pareceMascarada && dica.length <= 24 ? dica : mascararChave(dica.replace(/[…*•]|\.{3}/g, ""));
}

/** Conexões cujo tipo atende a função; as ativas primeiro. */
export function conexoesParaFuncao(conexoes: readonly ConexaoIa[], funcao: IaFuncao): ConexaoIa[] {
  const tipos = tiposDeConexaoDaFuncao(funcao);
  return conexoes
    .filter((c) => tipos.includes(c.provider))
    .sort((a, b) => Number(b.ativo) - Number(a.ativo) || a.nome.localeCompare(b.nome, "pt-BR"));
}

/** Modelos da conexão que servem para a função; o atual entra mesmo fora da lista. */
export function modelosParaFuncao(conexao: ConexaoIa | null | undefined, funcao: IaFuncao, atual?: string | null): string[] {
  const lista = (conexao?.modelos ?? []).filter((m) => modeloServeParaFuncao(funcao, m));
  const escolhido = atual?.trim();
  return escolhido && !lista.includes(escolhido) ? [escolhido, ...lista] : lista;
}

/** Modelo de transcrição sugerido por tipo quando a conexão ainda não listou os modelos (ADR-0014: Groq turbo). */
const TRANSCRICAO_SUGERIDA: Partial<Record<LlmProvider, string>> = {
  groq: "whisper-large-v3-turbo",
  openai: "whisper-1",
};

/**
 * Modelo sugerido ao escolher a conexão de uma função: o atual se ela o oferece; na Transcrição,
 * o Whisper turbo da lista (ou, sem lista, o padrão do tipo). Nas demais, o operador escolhe.
 */
export function modeloSugerido(conexao: ConexaoIa | null | undefined, funcao: IaFuncao, atual: string): string {
  const lista = modelosParaFuncao(conexao, funcao);
  if (atual && lista.includes(atual)) return atual;
  if (funcao !== "transcricao") return "";
  return (
    lista.find((m) => m.includes("whisper-large-v3-turbo")) ??
    lista[0] ??
    (conexao ? (TRANSCRICAO_SUGERIDA[conexao.provider] ?? "") : "")
  );
}

/** "modelo · conexão" de um modelo escolhido. */
export function rotuloModeloRef(ref: ModeloRef | null | undefined, conexoes: readonly ConexaoIa[]): string {
  if (!ref) return "—";
  const conexao = conexoes.find((c) => c.id === ref.conexaoId);
  return `${ref.modelo} · ${conexao ? conexao.nome : "conexão removida"}`;
}

/** Família de um modelo escolhido (base da regra Cross-Model). */
export function familiaDaRef(ref: ModeloRef | null | undefined, conexoes: readonly ConexaoIa[]): string | null {
  if (!ref) return null;
  const conexao = conexoes.find((c) => c.id === ref.conexaoId);
  return familiaDoModelo(conexao?.provider ?? "", ref.modelo, ref.conexaoId);
}

/** Rótulo de um degrau da cadeia, ex.: "llama-3.3-70b-versatile · Groq". */
export function rotuloDegrau(degrau: IaCandidato): string {
  return degrau.conexaoNome ? `${degrau.modelo} · ${degrau.conexaoNome}` : degrau.modelo;
}

/** Escolha de principal e reserva em edição na tela. */
export interface EscolhaFuncao {
  principal: ModeloRef | null;
  reserva: ModeloRef | null;
}

/** Família que vale para o lado "outro" da regra Cross-Model: o principal configurado ou a variável do servidor. */
function familiasDoLado(estado: IaFuncaoEstado | undefined, conexoes: readonly ConexaoIa[], incluirReserva: boolean): string[] {
  if (!estado) return [];
  const refs = incluirReserva ? [estado.principal, estado.reserva] : [estado.principal];
  const configuradas = refs.map((ref) => familiaDaRef(ref, conexoes)).filter((f): f is string => !!f);
  if (configuradas.length) return configuradas;
  const ambiente = estado.cadeia.find((c) => c.origem === "ambiente");
  return ambiente ? [ambiente.familia] : [];
}

/**
 * Erros (impedem salvar) e avisos (o operador decide) de uma escolha. Espelha a regra do servidor:
 * o Auditor (principal e reserva) não pode ser da família do principal do Executor.
 */
export function revisarEscolha(
  funcao: IaFuncao,
  escolha: EscolhaFuncao,
  conexoes: readonly ConexaoIa[],
  funcoes: readonly IaFuncaoEstado[],
): { erros: string[]; avisos: string[] } {
  const erros: string[] = [];
  const avisos: string[] = [];
  const { principal, reserva } = escolha;
  for (const [papel, ref] of [["principal", principal], ["reserva", reserva]] as const) {
    if (ref && !ref.modelo.trim()) erros.push(`Informe o modelo ${papel === "principal" ? "principal" : "reserva"}.`);
  }
  if (reserva && !principal) erros.push("Escolha o modelo principal antes do reserva.");
  const conexaoDe = (ref: ModeloRef | null) => (ref ? (conexoes.find((c) => c.id === ref.conexaoId) ?? null) : null);
  const cp = conexaoDe(principal);
  const cr = conexaoDe(reserva);
  if (principal && reserva && principal.conexaoId === reserva.conexaoId && principal.modelo.trim() === reserva.modelo.trim()) {
    erros.push("O reserva é o mesmo modelo do principal: escolha outro.");
  } else if (cp && cr && (cp.id === cr.id || (cp.provider === cr.provider && cp.provider !== "openai_compativel"))) {
    avisos.push(`O reserva é do mesmo fornecedor do principal (${rotuloTipo(cp.provider)}): se ele cair, os dois param.`);
  }
  if (principal && !reserva) {
    avisos.push("Sem reserva: se o principal falhar, só a variável do servidor (quando houver) responde.");
  }
  for (const [ref, conexao] of [[principal, cp], [reserva, cr]] as const) {
    if (ref && conexao && !conexao.ativo) avisos.push(`A conexão ${conexao.nome} está desativada: ela é pulada até ser ativada.`);
  }

  const estadoDe = (f: IaFuncao) => funcoes.find((e) => e.funcao === f);
  if (funcao === "auditor") {
    const famExec = familiasDoLado(estadoDe("executor"), conexoes, false)[0];
    for (const ref of [principal, reserva]) {
      const fam = familiaDaRef(ref, conexoes);
      if (famExec && fam === famExec) {
        erros.push(
          `O ${IA_FUNCAO_LABELS.auditor} (${ref!.modelo}) é da mesma família do ${IA_FUNCAO_LABELS.executor} (${famExec}): escolha outro fabricante.`,
        );
      }
    }
  }
  if (funcao === "executor") {
    const famExec = familiaDaRef(principal, conexoes);
    const famsAud = familiasDoLado(estadoDe("auditor"), conexoes, true);
    if (famExec && famsAud.includes(famExec)) {
      erros.push(
        `O ${IA_FUNCAO_LABELS.executor} (${principal!.modelo}) ficaria na mesma família do ${IA_FUNCAO_LABELS.auditor} (${famExec}): troque antes o ${IA_FUNCAO_LABELS.auditor}.`,
      );
    }
  }
  return { erros, avisos };
}
