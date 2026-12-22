import { lerComandoDeAcao } from "../acoes/comandos.js";
import { CORINGA, dobrar, emLinha, esqueleto, frase, limparTexto } from "../conversa/texto.js";
import { lerPreferencia } from "../porteiro/preferencias.js";
import { ALFABETO_DO_CODIGO, ehCodigo } from "./codigo.js";

export type ComandoDeLiberacao =
  | { tipo: "libera" | "nega" | "detalhes"; codigo: string }
  | { tipo: "sim" | "nao"; codigo: string | null }
  /** "libera" sozinho: responda M19 se a pessoa tem pedido aberto; senão, siga para o agente. */
  | { tipo: "sem_codigo" }
  /** Parece comando, mas é ambíguo ou tem letra trocada: nunca decide. Responda M19 ou M20 sem repetir o texto. */
  | { tipo: "recusado" };

const VERBOS: Readonly<Record<string, ComandoDeLiberacao["tipo"]>> = {
  LIBERA: "libera", NEGA: "nega", DETALHES: "detalhes", SIM: "sim", NAO: "nao",
};
const SEM_CODIGO: ReadonlySet<string> = new Set(["LIBERA", "LIBERAR", "PODE LIBERAR", "NEGA", "NEGAR"]);

const comCoringa = (palavra: string): string => [...palavra].map((l) => `[${l}${CORINGA}]`).join("");
const DECIDE = `(?=\\S*[A-Z])(?:${["LIBERA", "LIBERAR", "NEGA", "NEGAR", "DETALHES"].map(comCoringa).join("|")})`;
const RESPONDE = `(?=\\S*[A-Z])(?:${["SIM", "NAO"].map(comCoringa).join("|")})`;
const CODIGO = `(?=\\S*[2-9${CORINGA}])(?=\\S*[A-Z${CORINGA}])[${ALFABETO_DO_CODIGO}${CORINGA}]{4}(?= |$)`;
const PARECE_COMANDO = new RegExp(
  [
    `(?:^| )${DECIDE} (?:O )?(?:(?:DO |O )?(?:PEDIDO|CODIGO) )?${CODIGO}`,
    `^${RESPONDE} ${CODIGO}$`,
    // Código com letra que não existe (0, 1, I, L, O). "10HA" é quantidade, não código.
    `^${DECIDE} (?!\\d+[A-Z]+$)(?=\\S*\\d)(?=\\S*[A-Z])[A-Z0-9]{4}$`,
  ].join("|"),
);
const RESPOSTA_DISFARCADA = new RegExp(`^${RESPONDE}[ .!]*$`);

/** Lê a mensagem inteira. `null` = não é comando de liberação. Nunca chame com texto que não passou em `podeDecidir`. */
export function lerComandoDeLiberacao(texto: string): ComandoDeLiberacao | null {
  const linha = emLinha(texto);
  const partes = /^([^\s.!]+)(?: ([2-9A-Za-z]{4}))?[.!]*$/.exec(linha);
  if (partes) {
    const tipo = VERBOS[dobrar(partes[1] ?? "")];
    const escrito = partes[2];
    const codigo = dobrar(escrito ?? "");
    if ((tipo === "sim" || tipo === "nao") && !escrito) return { tipo, codigo: null };
    if (tipo && escrito && ehCodigo(codigo)) {
      const misto = /\d/.test(codigo) && /\D/.test(codigo);
      if (tipo === "sim" || tipo === "nao") return misto ? { tipo, codigo } : null;
      // "libera essa" é conversa; "LIBERA ZZZZ" é código errado.
      if (tipo === "libera" || tipo === "nega" || tipo === "detalhes") {
        return misto || /^[A-Z]{4}$/.test(escrito) ? { tipo, codigo } : null;
      }
    }
  }
  if (SEM_CODIGO.has(frase(texto))) return { tipo: "sem_codigo" };
  const visto = esqueleto(linha);
  const palavras = visto.split(new RegExp(`[^A-Z0-9${CORINGA}]+`)).filter(Boolean).join(" ");
  if (PARECE_COMANDO.test(palavras) || RESPOSTA_DISFARCADA.test(visto)) return { tipo: "recusado" };
  return null;
}

/**
 * Motivo da negação: a próxima mensagem depois do `NEGA`. `null` = é um comando, trate como comando.
 * "não" quer dizer que a pessoa não vai informar.
 */
export function lerMotivo(texto: string): { tipo: "motivo"; texto: string } | { tipo: "nao_informado" } | null {
  const comando = lerComandoDeLiberacao(texto);
  if (comando?.tipo === "nao" && !comando.codigo) return { tipo: "nao_informado" };
  if (comando || lerPreferencia(texto) || lerComandoDeAcao(texto)) return null;
  return { tipo: "motivo", texto: limparTexto(texto, 160) };
}

/** O que o canal precisa provar sobre a mensagem. O que faltar conta como dúvida, e dúvida não decide. */
export interface ProcedenciaDaMensagem {
  procedencia: "digitada" | "encaminhada" | "editada" | "desconhecida";
  temCitacao: boolean;
  /** Inclui legenda, áudio transcrito, figurinha e reação. */
  temMidia: boolean;
  privado: boolean;
  /** `false` quando o horário foi preenchido aqui, e não pelo provedor. */
  horarioDoProvedor: boolean;
  /** `null` quando o id foi inventado aqui. */
  idDoProvedor: string | null;
  /** `false` para `@lid` sem telefone confiável. */
  remetenteResolvido: boolean;
  enviadaEm: Date;
}

export type MotivoDaRecusa =
  | "grupo" | "midia" | "encaminhada" | "editada" | "citada" | "procedencia_desconhecida"
  | "remetente_nao_resolvido" | "sem_id" | "sem_horario" | "antiga" | "horario_futuro";

export const VALIDADE_DO_COMANDO_MS = 15 * 60 * 1000;
/** Diferença aceitável entre o relógio do provedor e o nosso. */
const FOLGA_DO_RELOGIO_MS = 60 * 1000;

/** Só texto digitado, no privado, da pessoa certa e recente decide. A primeira dúvida encerra. */
export function podeDecidir(m: ProcedenciaDaMensagem, agora: Date): { ok: true } | { ok: false; motivo: MotivoDaRecusa } {
  const recusar = (motivo: MotivoDaRecusa) => ({ ok: false, motivo }) as const;
  if (m.privado !== true) return recusar("grupo");
  if (m.temMidia !== false) return recusar("midia");
  if (m.procedencia === "encaminhada" || m.procedencia === "editada") return recusar(m.procedencia);
  if (m.temCitacao !== false) return recusar("citada");
  if (m.procedencia !== "digitada") return recusar("procedencia_desconhecida");
  if (m.remetenteResolvido !== true) return recusar("remetente_nao_resolvido");
  if (!m.idDoProvedor) return recusar("sem_id");
  const idade = agora.getTime() - m.enviadaEm.getTime();
  if (m.horarioDoProvedor !== true || Number.isNaN(idade)) return recusar("sem_horario");
  if (idade > VALIDADE_DO_COMANDO_MS) return recusar("antiga");
  if (idade < -FOLGA_DO_RELOGIO_MS) return recusar("horario_futuro");
  return { ok: true };
}
