/**
 * Regras do cadastro protegido por dois operadores (ADR-0019 §4), iguais para a memória e o Postgres.
 *
 * O cadastro fica protegido assim que alguém da Máxima, ativo e com Nível 4, tem login no Admin: a partir daí
 * trocar número e dar Nível 4 só valem por `liberacao.proporMudanca`. Antes disso não há quem opere o Admin, e
 * a semente cria os primeiros cadastros direto. Depois, sobra um atalho: o primeiro Nível 4 de uma Organização
 * cliente que nunca teve um, para pessoa sem número verificado (ela ainda não decide nada por mensagem).
 */
import { GovernanceError, maxNivelDosPapeis } from "./rules.js";
import type { PapelRecord } from "./types.js";

type Papel = Pick<PapelRecord, "nivelPermissao" | "unidadeIds" | "centroCustoIds">;

export const ehNivel4Pleno = (papeis: readonly Papel[]): boolean => maxNivelDosPapeis(papeis) === 4;

/** O Papel passa a dar Nível 4: subiu para 4 ou, já sendo 4, perdeu o recorte de Unidade. */
export const viraNivel4 = (antes: Papel, depois: Papel): boolean =>
  depois.nivelPermissao === 4 && (antes.nivelPermissao !== 4 || (ehNivel4Pleno([depois]) && !ehNivel4Pleno([antes])));

/**
 * Sinais de que a Organização já passou por alguma retirada de acesso: sem eles, tirar o Nível 4 de alguém
 * reabriria o atalho do primeiro cadastro para um operador sozinho.
 */
export const EVENTOS_DE_RETIRADA = ["papel.revogado", "papel.excluido", "papel.atualizado", "usuario.excluido", "cadastro.mudanca_proposta"] as const;

export const ehPrimeiroNivel4 = (o: {
  cliente: boolean;
  jaTemNivel4: boolean;
  houveRetirada: boolean;
  numeroVerificado: boolean;
}): boolean => o.cliente && !o.jaTemNivel4 && !o.houveRetirada && !o.numeroVerificado;

const PECA = "Peça a mudança em Governança: outro operador de Nível 4 confirma.";

export const erroNivel4 = (): GovernanceError =>
  new GovernanceError("CONFLITO", `Dar Nível 4 exige dois operadores. ${PECA}`);
export const erroTrocaDeNumero = (): GovernanceError =>
  new GovernanceError("CONFLITO", `Trocar o número de WhatsApp exige dois operadores. ${PECA}`);
export const erroReativarNivel4 = (): GovernanceError =>
  new GovernanceError("CONFLITO", `Esta pessoa ainda tem Nível 4. Retire o Papel ou a Carteira de Nível 4 antes de reativar o cadastro. Para devolver o Nível 4: ${PECA.toLowerCase()}`);
export const erroTelefoneEmUso = (): GovernanceError => new GovernanceError("CONFLITO", "Este número de WhatsApp já está cadastrado. Com ou sem o 9º dígito, é o mesmo número.");
export const erroDecisaoDePedido = (): GovernanceError =>
  new GovernanceError("CONFLITO", "Este pedido só é decidido pelo fluxo de liberação.");
