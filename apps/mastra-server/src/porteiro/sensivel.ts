import { limparCampo, limparTexto } from "../conversa/texto.js";

/** Senha, documento, conta, chave, e-mail ou telefone no texto: o porteiro não deixa ir a grupo. */
export const temDadoSensivel = (texto: string): boolean => limparCampo(texto, texto.length + 1) !== limparTexto(texto, texto.length + 1);
