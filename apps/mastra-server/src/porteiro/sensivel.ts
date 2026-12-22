import { limparCampo, limparTexto } from "../conversa/texto.js";

/** Datas coladas em outros números ("22/12/2026 1500 kg") somam dígitos demais e pareceriam documento ou telefone. */
const DATA = /(?<!\d)\d{1,2}\/\d{1,2}(?:\/(?:\d{4}|\d{2}))?(?!\d)/g;
/** Marcação de pessoa no grupo: o WhatsApp mostra o nome no lugar do número. */
const MARCACAO = /(?<![\p{L}\p{N}])@\d{10,15}(?!\d)/gu;

/** Senha, documento, conta, chave, e-mail ou telefone no texto: o porteiro não deixa ir a grupo. */
export const temDadoSensivel = (texto: string): boolean => {
  const resto = texto.replace(DATA, "(data)").replace(MARCACAO, "(pessoa)");
  return limparCampo(resto, resto.length + 1) !== limparTexto(resto, resto.length + 1);
};
