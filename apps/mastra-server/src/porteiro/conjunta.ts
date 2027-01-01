import type { ConteudoDoEnvio, EnvioComConteudo } from "@maxima/governance-db";
import { LIMITE_TEXTO_CANAL } from "./contrato.js";

const MAX_NA_CONJUNTA = 3;
const SEPARADOR = "\n\n———————\n\n";

/** Texto inteiro de cada uma. Sem números na lista: "1" não pode parecer resposta a um pedido. */
export function conteudoConjunto(partes: NonNullable<ConteudoDoEnvio["partes"]>, resto: number): ConteudoDoEnvio {
  const textos = partes.map((p) => p.texto.trim());
  const texto = [
    ...(textos.length > 1 ? [`Juntei ${textos.length} mensagens que estavam esperando o horário:\n\n${textos[0]}`, ...textos.slice(1)] : textos),
    ...(resto > 0 ? [`E mais ${resto}, que mando em seguida.`] : []),
  ].join(SEPARADOR);
  return { texto, partes, resto };
}

/** Recebe 2 ou mais, já do maior valor para o menor. Vão até 3, ou menos se não couberem; as outras seguem adiadas. */
export function juntarAdiadas(envios: EnvioComConteudo[]): { quantas: number; conteudo: ConteudoDoEnvio } {
  for (let quantas = Math.min(MAX_NA_CONJUNTA, envios.length); quantas > 1; quantas -= 1) {
    const partes = envios.slice(0, quantas).map((e) => ({ envioId: e.id, texto: e.conteudo.texto }));
    const conteudo = conteudoConjunto(partes, envios.length - quantas);
    if (conteudo.texto.length <= LIMITE_TEXTO_CANAL) return { quantas, conteudo };
  }
  return { quantas: 1, conteudo: envios[0]!.conteudo };
}
