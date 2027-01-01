/**
 * Quem é a pessoa, quem está acima dela e quem responde pelos pedidos dela. Tudo por usuário cadastrado e ativo;
 * o organograma só liga usuários. Puro: quem chama lê a Ficha e o cadastro.
 */
import type { UsuarioRecord } from "@maxima/governance-db";
import type { FichaOrganizacao } from "@maxima/shared-types";

export type Pessoa = Pick<UsuarioRecord, "id" | "nome" | "ativo">;
type Ficha = Pick<FichaOrganizacao, "organograma"> | null;

/** Nível de quem decide na hora e responde aos pedidos dos outros. */
export const NIVEL_DE_GESTOR = 2;

const normalizar = (texto: string): string =>
  texto.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const LIGACOES = new Set(["a", "o", "e", "da", "de", "do", "das", "dos"]);
const palavras = (texto: string): string[] => normalizar(texto).split(" ").filter((p) => p && !LIGACOES.has(p));

const linhasDe = (usuarioId: string, ficha: Ficha) => ficha?.organograma.filter((p) => p.usuarioId === usuarioId) ?? [];
export const cargoDe = (usuarioId: string, ficha: Ficha): string | null => linhasDe(usuarioId, ficha)[0]?.cargo ?? null;

export type PessoaResolvida = { tipo: "uma"; id: string } | { tipo: "varias"; ids: string[] } | { tipo: "nenhuma" };

/**
 * Nome, apelido do organograma ou cargo dito por alguém. Vale quem tem todas as palavras; se mais de uma pessoa tem,
 * pergunte: nunca escolha.
 */
export function resolverPessoa(dito: string, usuarios: readonly Pessoa[], ficha: Ficha = null): PessoaResolvida {
  const ditas = palavras(dito);
  if (ditas.length === 0) return { tipo: "nenhuma" };
  const ids = usuarios
    .filter((u) => {
      const conhecidas = new Set([u.nome, ...linhasDe(u.id, ficha).flatMap((p) => [p.nome, p.cargo])].flatMap(palavras));
      return u.ativo && ditas.every((p) => conhecidas.has(p));
    })
    .map((u) => u.id);
  const [id, ...outros] = ids;
  if (!id) return { tipo: "nenhuma" };
  return outros.length ? { tipo: "varias", ids } : { tipo: "uma", id };
}

/** Nome e cargo de cada homônimo. `null` = dois ficariam iguais na lista: ninguém consegue escolher. */
export function opcoesDePessoa(ids: readonly string[], usuarios: readonly Pessoa[], ficha: Ficha): string[] | null {
  const opcoes = ids.map((id) => `${usuarios.find((u) => u.id === id)?.nome ?? ""}, ${cargoDe(id, ficha) ?? "sem cargo informado"}`);
  return new Set(opcoes.map(normalizar)).size === opcoes.length ? opcoes : null;
}

/**
 * Superior imediato, por `reportaA`. `null` = sem superior cadastrado: ninguém ativo no cargo, mais de uma pessoa
 * nele ou a pessoa responde a dois lados.
 */
export function superiorDe(usuarioId: string, ficha: Ficha, usuarios: readonly Pick<Pessoa, "id" | "ativo">[]): string | null {
  const ativos = new Set(usuarios.filter((u) => u.ativo).map((u) => u.id));
  const superiores = new Set<string>();
  for (const { reportaA } of linhasDe(usuarioId, ficha)) {
    if (!reportaA) continue;
    const noCargo = new Set(
      ficha?.organograma.flatMap((p) => (normalizar(p.cargo) === normalizar(reportaA) && p.usuarioId && ativos.has(p.usuarioId) ? [p.usuarioId] : [])),
    );
    // Quem acumula o cargo de cima responde a quem está acima dele nesse outro cargo.
    if (noCargo.has(usuarioId)) continue;
    if (noCargo.size !== 1) return null;
    for (const id of noCargo) superiores.add(id);
  }
  const [superior, ...outros] = superiores;
  return superior && outros.length === 0 ? superior : null;
}

/** Todos acima da pessoa, do mais próximo ao mais distante. Ciclo no organograma termina a subida. */
export function superioresDe(usuarioId: string, ficha: Ficha, usuarios: readonly Pick<Pessoa, "id" | "ativo">[]): string[] {
  const cadeia: string[] = [];
  let atual = superiorDe(usuarioId, ficha, usuarios);
  while (atual && atual !== usuarioId && !cadeia.includes(atual)) {
    cadeia.push(atual);
    atual = superiorDe(atual, ficha, usuarios);
  }
  return cadeia;
}

/** O primeiro acima da pessoa com Nível 2 ou mais. `usuarios` traz o nível de cada um na Organização. */
export function gestorDe(usuarioId: string, ficha: Ficha, usuarios: readonly (Pick<Pessoa, "id" | "ativo"> & { nivel: number })[]): string | null {
  const nivel = new Map(usuarios.map((u) => [u.id, u.nivel]));
  return superioresDe(usuarioId, ficha, usuarios).find((id) => (nivel.get(id) ?? 0) >= NIVEL_DE_GESTOR) ?? null;
}
