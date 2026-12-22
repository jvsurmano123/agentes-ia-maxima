import { createHmac, hkdfSync } from "node:crypto";
import { isUuid, type DestinoDoEnvio, type GovernanceStore, type OrganizacaoRecord, type PessoaRef } from "@maxima/governance-db";
import { HORARIO_PADRAO } from "./contrato.js";
import type { ContextoDeEnvio, PedidoDeEnvio } from "./contrato.js";

export interface EnderecoDoCanal {
  sessao: string;
  chatId: string;
}

export interface DepsDoContexto {
  store: Pick<
    GovernanceStore,
    | "envios" | "appendAuditLog" | "getOrganizacao" | "getUsuario" | "resolverNivelEfetivo" | "listGruposWhatsapp" | "findGrupoByWahaGroupId"
    | "getWhatsappConversa" | "sessaoAtendeOrganizacao"
  >;
  now(): Date;
  /** Número por onde a Organização fala no privado e o chat do telefone. `null` = sem número configurado. */
  enderecoPrivado(organizationId: string, telefone: string): Promise<EnderecoDoCanal | null>;
  /** Chave do HMAC que identifica o destino de teste sem guardar o contato. */
  segredoDeTeste: Uint8Array;
}

/** Fuso da Ficha: ausente = Brasília; preenchido e inválido = `null`. */
export function lerFuso(parametros: Record<string, unknown> | null | undefined): string | null {
  const fuso = parametros?.fusoHorario;
  if (fuso === undefined || fuso === null || (typeof fuso === "string" && !fuso.trim())) return HORARIO_PADRAO.fuso;
  if (typeof fuso !== "string") return null;
  try {
    new Intl.DateTimeFormat("pt-BR", { timeZone: fuso.trim() });
    return fuso.trim();
  } catch {
    return null;
  }
}

/** Deriva da chave do cofre (64 hexadecimais) uma chave só para isto. */
export const segredoDeTesteDe = (chaveDoCofre: string): Uint8Array =>
  new Uint8Array(hkdfSync("sha256", Buffer.from(chaveDoCofre, "hex"), "", "porteiro:destino-de-teste", 32));

/** Só o que é reconhecido como privado é privado: lista, canal ou formato novo contam como grupo. */
const ehChatPrivado = (chatId: string): boolean =>
  /^(?:\+?\d{10,15}|[\w.:+-]+@(?:c\.us|s\.whatsapp\.net|(?:hosted\.)?lid|hosted))$/i.test(chatId.trim());
export const telefoneUtil = (telefone: string | null | undefined): string | null => {
  const digitos = (telefone ?? "").replace(/@.*$/s, "").replace(/\D/g, "");
  return /^\d{10,15}$/.test(digitos) ? digitos : null;
};

/** O que o cadastro diz de um destino agora. */
export interface DestinoResolvido {
  /** Como a linha do banco identifica o destino. */
  registro: DestinoDoEnvio;
  pessoa: PessoaRef | null;
  /** `null` = não cadastrado, sem vínculo com a Organização ou por número que não a atende. */
  cadastro: ContextoDeEnvio["destino"];
  chatEhGrupo: boolean;
  endereco: EnderecoDoCanal | null;
  titulo: string | null;
  grupoId: string | null;
}

/** Resolve o destino só pelo cadastro: nunca por telefone, nome de perfil ou organograma. */
export async function resolverDestino(deps: DepsDoContexto, org: OrganizacaoRecord, { destino, classe }: Pick<PedidoDeEnvio, "destino" | "classe">): Promise<DestinoResolvido> {
  const { store } = deps;
  // Organização desligada só recebe o que a equipe escreve à mão.
  const orgAtiva = org.ativa || classe === "operador_manual";
  const atende = async (endereco: EnderecoDoCanal | null) => endereco !== null && (await store.sessaoAtendeOrganizacao(org.id, endereco.sessao));
  const vazio = (registro: DestinoDoEnvio, pessoa: PessoaRef | null = null): DestinoResolvido => ({
    registro, pessoa, cadastro: null, chatEhGrupo: true, endereco: null, titulo: null, grupoId: null,
  });

  switch (destino.tipo) {
    case "pessoa": {
      const pessoa = { id: destino.usuarioId, organizationId: destino.organizacaoDaPessoa ?? org.id };
      const nada = vazio({ tipo: "pessoa", id: pessoa.id }, pessoa);
      const usuario = await store.getUsuario(pessoa.organizationId, pessoa.id);
      if (!usuario) return nada;
      const daCasa = pessoa.organizationId === org.id;
      const nivel = usuario.ativo ? await store.resolverNivelEfetivo({ userId: pessoa.id, organizationId: pessoa.organizationId }, org.id) : null;
      if (usuario.ativo && nivel === null && !daCasa) return nada;
      const telefone = telefoneUtil(usuario.telefoneWhatsapp);
      const endereco = telefone ? await deps.enderecoPrivado(org.id, telefone) : null;
      const temNumero = await atende(endereco);
      return {
        ...nada,
        cadastro: { tipo: "pessoa", ativo: usuario.ativo && orgAtiva, temNumero, nivel: nivel ?? 0 },
        chatEhGrupo: !endereco || !ehChatPrivado(endereco.chatId),
        endereco: temNumero ? endereco : null,
        titulo: usuario.nome,
      };
    }
    case "grupo": {
      const registro = { tipo: "grupo", id: destino.grupoId } as const;
      const grupo = (await store.listGruposWhatsapp(org.id)).find((g) => g.id === destino.grupoId);
      if (!grupo) return vazio(registro);
      const endereco = { sessao: grupo.sessionId, chatId: grupo.wahaGroupId };
      if (!(await atende(endereco))) return vazio(registro);
      return {
        ...vazio(registro),
        cadastro: { tipo: "grupo", ativo: grupo.ativo && grupo.configuradoEm !== null && orgAtiva },
        endereco,
        titulo: grupo.nome,
        grupoId: grupo.id,
      };
    }
    case "conversa": {
      const registro = { tipo: "conversa", id: destino.conversaId } as const;
      const conversa = await store.getWhatsappConversa(org.id, destino.conversaId, { limit: 1 });
      if (!conversa) return vazio(registro);
      const endereco = { sessao: conversa.sessionName, chatId: conversa.chatId };
      const chatEhGrupo = !ehChatPrivado(conversa.chatId);
      // O grupo pode ter passado para outra Organização depois da conversa.
      const dono = chatEhGrupo ? await store.findGrupoByWahaGroupId(conversa.chatId) : null;
      if ((dono && dono.organizationId !== org.id) || !(await atende(endereco))) return vazio(registro);
      return {
        registro,
        pessoa: conversa.usuarioId && !chatEhGrupo ? { id: conversa.usuarioId, organizationId: org.id } : null,
        cadastro: { tipo: "conversa", ativo: true },
        chatEhGrupo,
        endereco,
        titulo: conversa.titulo,
        grupoId: conversa.grupoId,
      };
    }
    case "teste": {
      const { sessionName, chatId } = destino;
      const id = createHmac("sha256", deps.segredoDeTeste).update(JSON.stringify([sessionName, chatId])).digest("hex");
      const endereco = { sessao: sessionName, chatId };
      if (!(await atende(endereco))) return vazio({ tipo: "teste", id });
      return { ...vazio({ tipo: "teste", id }), cadastro: { tipo: "teste", ativo: true }, chatEhGrupo: !ehChatPrivado(chatId), endereco };
    }
  }
}

/** A pessoa pediu para não receber, ou está pausada agora? */
export async function pediuSilencio(deps: DepsDoContexto, pessoa: PessoaRef): Promise<boolean> {
  const preferencia = await deps.store.envios.lerPreferencia(pessoa.organizationId, pessoa.id);
  if (!preferencia) return false;
  return preferencia.paradoEm !== null || (preferencia.pausadoAte !== null && preferencia.pausadoAte > deps.now());
}

// ---------------------------------------------------------------------------
// Pessoas marcadas no grupo
// ---------------------------------------------------------------------------
/**
 * Lugar da marcação no texto: `${marcar(id)}, falta a nota`. O telefone nunca vem de quem chama nem fica
 * guardado com o texto; quem pediu para parar aparece só pelo nome, sem ser avisado.
 */
export const marcar = (usuarioId: string): string => `@{${usuarioId}}`;
export const RE_MARCA = /@\{([0-9a-f-]{36})\}/gi;

export interface TextoMarcado {
  texto: string;
  /** Dígitos de quem será avisado. */
  mentions: string[];
  marcadas: PessoaRef[];
}

export async function marcarPessoas(deps: DepsDoContexto, organizationId: string, texto: string, ids: readonly string[], emGrupo: boolean): Promise<TextoMarcado> {
  const pessoas = new Map<string, { nome: string; digitos: string | null }>();
  for (const id of new Set([...ids, ...[...texto.matchAll(RE_MARCA)].map((m) => m[1]!)])) {
    const usuario = isUuid(id) ? await deps.store.getUsuario(organizationId, id) : null;
    if (!usuario) continue;
    const pode = emGrupo && ids.includes(id) && usuario.ativo && !(await pediuSilencio(deps, { id, organizationId }));
    pessoas.set(id, { nome: usuario.nome, digitos: pode ? telefoneUtil(usuario.telefoneWhatsapp) : null });
  }
  const avisadas = [...pessoas].filter(([, p]) => p.digitos !== null);
  return {
    texto: texto.replace(RE_MARCA, (_, id: string) => {
      const pessoa = pessoas.get(id);
      return pessoa?.digitos ? `@${pessoa.digitos}` : (pessoa?.nome ?? "");
    }),
    mentions: avisadas.map(([, p]) => p.digitos!),
    marcadas: avisadas.map(([id]) => ({ id, organizationId })),
  };
}
