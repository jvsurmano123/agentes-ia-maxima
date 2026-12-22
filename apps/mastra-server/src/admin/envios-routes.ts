/** Mensagens ativas no Admin (ADR-0020): o que saiu, o volume por pessoa e o modo de envio da Organização. */
import {
  donoDoChat,
  ehCobrancaDePlanos,
  type AgendamentoOrgRecord,
  type EnvioRecord,
  GovernanceError,
  type OrganizacaoRecord,
  type PessoaRef,
  type UsuarioRecord,
} from "@maxima/governance-db";
import {
  ConfiguracaoEnvioEntradaSchema,
  lerDestinoRotina,
  mascararContato,
  type ConfiguracaoEnvioResposta,
  type DestinatariosResposta,
  type EnvioResumo,
  type ExcecaoCobranca,
  type PessoaResumo,
  type VolumeResposta,
} from "@maxima/shared-types";
import type { Hono } from "hono";
import { enviosJuntados, situacaoDasCobrancas, type SituacaoDaCobranca } from "../acoes/recibos.js";
import { lerFuso } from "../porteiro/contexto.js";
import { HORARIO_PADRAO, type ClasseDeEnvio } from "../porteiro/contrato.js";
import { MOTIVO_DO_ENVIO } from "../porteiro/motivos.js";
import type { MaximaRuntime } from "../runtime.js";
import type { BodyReader } from "./product-routes.js";
import { requireLeitura, requireNivel } from "./require-nivel.js";

const CLASSE: Record<ClasseDeEnvio, string> = {
  liberacao: "Pedido de liberação",
  liberacao_relogio: "Lembrete de liberação",
  operador_manual: "Mensagem da equipe",
  aviso_sistema: "Aviso",
  cobranca: "Cobrança",
  follow_up: "Retorno combinado",
  rotina: "Rotina",
};

/** Entrega em andamento não tem situação: dura segundos e termina em uma das outras. */
function situacaoDe(envio: EnvioRecord): EnvioResumo["situacao"] | null {
  if (!envio.efetivo) return "so_medido";
  if (envio.decisao === "bloquear") return "bloqueado";
  if (envio.decisao === "adiar") return "adiado";
  switch (envio.entrega) {
    case "aceita":
      return envio.falhouEm ? "falhou" : envio.lidaEm ? "lido" : envio.entregueEm ? "entregue" : "enviado";
    case "falhou":
      return "falhou";
    case "incerta":
      return "incerto";
    case "cancelada":
      return "cancelado";
    default:
      return null;
  }
}

export interface EnviosRoutesDeps {
  now(): Date;
  requireOrg(orgId: string): Promise<OrganizacaoRecord>;
  /** Cobranças sem para quem ir (item 24), da frente de cobrança. */
  excecoesDeCobranca(orgId: string): Promise<ExcecaoCobranca[]>;
  /** Quem a cobrança desta rotina procuraria agora. */
  destinatariosDaCobranca(orgId: string, rotina: AgendamentoOrgRecord): Promise<PessoaRef[]>;
}

export function registerEnviosRoutes(
  admin: Hono,
  runtime: Pick<MaximaRuntime, "store" | "agentManager" | "config">,
  body: BodyReader,
  { now, requireOrg, excecoesDeCobranca, destinatariosDaCobranca }: EnviosRoutesDeps,
): void {
  const { store } = runtime;
  const nivelDeps = { store, manager: runtime.agentManager };
  const ler = (acao: string) => requireLeitura(nivelDeps, acao);

  /** Nomes e telefones mascarados, com uma leitura por pessoa. */
  function cadastro() {
    const lidas = new Map<string, Promise<UsuarioRecord | null>>();
    const usuario = ({ id, organizationId }: PessoaRef) => {
      const chave = `${organizationId}:${id}`;
      const lida = lidas.get(chave) ?? store.getUsuario(organizationId, id);
      lidas.set(chave, lida);
      return lida;
    };
    return async (pessoa: PessoaRef): Promise<PessoaResumo> => {
      const u = await usuario(pessoa);
      return {
        id: pessoa.id,
        nome: u?.nome ?? "Pessoa fora do cadastro",
        telefoneMascarado: u?.telefoneWhatsapp ? mascararContato(u.telefoneWhatsapp) : null,
      };
    };
  }

  /** As cobranças de cada mensagem, pelo envio que as levou. */
  async function cobrancasDos(orgId: string, envios: readonly EnvioRecord[], porId: ReadonlyMap<string, EnvioRecord>): Promise<Map<string, SituacaoDaCobranca[]>> {
    const ids = envios.filter((e) => e.referencia?.cobrancas).map((e) => e.id).concat(envios.flatMap(enviosJuntados));
    const porEnvio = new Map<string, SituacaoDaCobranca[]>();
    if (ids.length === 0) return porEnvio;
    // Os envios já lidos não voltam ao banco.
    const lidos = { ...store.envios, obterEnvio: async (org: string, id: string) => porId.get(id) ?? store.envios.obterEnvio(org, id) };
    for (const s of await situacaoDasCobrancas({ acoes: store.acoes, envios: lidos }, orgId, { envioId: [...new Set(ids)] })) {
      const envioId = s.cobranca.envioId!;
      porEnvio.set(envioId, [...(porEnvio.get(envioId) ?? []), s]);
    }
    return porEnvio;
  }

  async function resumir(orgId: string, envios: EnvioRecord[]): Promise<EnvioResumo[]> {
    const resumoDa = cadastro();
    const grupos = envios.some((e) => e.destinoTipo === "grupo") ? await store.listGruposWhatsapp(orgId) : [];
    const porId = new Map(envios.map((e) => [e.id, e]));
    const cobrancas = await cobrancasDos(orgId, envios, porId);
    const saida: EnvioResumo[] = [];
    for (const envio of envios) {
      // Saiu dentro de outra mensagem: o que aconteceu com ela é o que vale.
      const entregue = envio.agrupadaEm ? (porId.get(envio.agrupadaEm) ?? (await store.envios.obterEnvio(orgId, envio.agrupadaEm))) : envio;
      if (entregue) porId.set(entregue.id, entregue);
      const entrega = entregue && situacaoDe(entregue);
      if (!entregue || !entrega) continue;
      const levadas = [envio.id, ...enviosJuntados(envio)].flatMap((id) => cobrancas.get(id) ?? []).filter((s) => s.leitura !== null);
      const respondidas = levadas.filter((s) => s.estado === "respondida").length;
      // Resposta não confirma a entrega que ficou incerta nem desfaz a falha.
      const situacao = respondidas > 0 && (entrega === "enviado" || entrega === "entregue" || entrega === "lido") ? "respondido" : entrega;
      const pessoa = envio.pessoaId && envio.pessoaOrganizationId ? { id: envio.pessoaId, organizationId: envio.pessoaOrganizationId } : null;
      const destinatario = pessoa
        ? (await resumoDa(pessoa)).nome
        : envio.destinoTipo === "grupo"
          ? (grupos.find((g) => g.id === envio.destinoId)?.nome ?? "Grupo fora do cadastro")
          : envio.destinoTipo === "teste"
            ? "Teste de envio"
            : "Conversa sem cadastro";
      const avisouFalha = entregue.entrega === "aceita" && entregue.falhouEm !== null;
      saida.push({
        id: envio.id,
        tipo: CLASSE[envio.classe],
        destinatario,
        situacao,
        motivo: avisouFalha ? "O WhatsApp avisou que a mensagem não chegou" : entregue.motivo ? (MOTIVO_DO_ENVIO[entregue.motivo] ?? "Motivo não informado") : null,
        confirmacao: situacao === "enviado" ? "sem confirmação" : situacao === "respondido" && !entregue.lidaEm ? "sem confirmação de leitura" : null,
        respostas: levadas.length > 0 ? { respondidas, total: levadas.length } : null,
        em: (entregue.enviadoEm ?? entregue.decididoEm).toISOString(),
        adiadoAte: situacao === "adiado" ? (envio.adiadoAte?.toISOString() ?? null) : null,
        pessoaId: envio.pessoaId,
      });
    }
    return saida;
  }

  async function configuracaoDe(orgId: string): Promise<ConfiguracaoEnvioResposta> {
    const org = await requireOrg(orgId);
    const { modo, horario } = await store.envios.lerConfiguracaoEnvio(orgId);
    const { abre, fecha } = horario ?? HORARIO_PADRAO;
    // Fuso errado aparece como está escrito: é ele que está bloqueando os envios.
    const fuso = lerFuso(org.parametrosMetodologia) ?? String(org.parametrosMetodologia.fusoHorario);
    return { modo, horario: { abre, fecha, fuso }, rotinasModo: runtime.config.rotinasModo };
  }

  admin.get("/organizacoes/:orgId/envios", ler("Ver mensagens enviadas"), async (c) => {
    const orgId = c.req.param("orgId")!;
    await requireOrg(orgId);
    c.header("cache-control", "no-store");
    switch (c.req.query("aba") ?? "recentes") {
      case "sem_destino":
        return c.json({ excecoes: await excecoesDeCobranca(orgId) });
      case "incertos":
        return c.json({ envios: await resumir(orgId, await store.envios.listarEnvios(orgId, { entregas: ["incerta"], limite: 200 })) });
      case "recentes":
        return c.json({ envios: await resumir(orgId, await store.envios.listarEnvios(orgId, { limite: 100 })) });
      default:
        throw new GovernanceError("ENTRADA_INVALIDA", "aba deve ser 'incertos', 'sem_destino' ou 'recentes'.");
    }
  });

  admin.get("/organizacoes/:orgId/envios/volume", ler("Ver volume de mensagens"), async (c) => {
    const orgId = c.req.param("orgId")!;
    const org = await requireOrg(orgId);
    const resumoDa = cadastro();
    const volume = await store.envios.resumoDeVolume(orgId, now(), lerFuso(org.parametrosMetodologia) ?? HORARIO_PADRAO.fuso);
    const totais = new Map<string, { pessoa: PessoaRef; quantidade: number }>();
    for (const { pessoa, quantidade } of volume.porDia) {
      const chave = `${pessoa.organizationId}:${pessoa.id}`;
      totais.set(chave, { pessoa, quantidade: (totais.get(chave)?.quantidade ?? 0) + quantidade });
    }
    const comNome = (lista: { pessoa: PessoaRef; quantidade: number }[]) =>
      Promise.all(lista.map(async ({ pessoa, quantidade }) => ({ pessoa: await resumoDa(pessoa), quantidade })));
    const resposta: VolumeResposta = {
      parados: await Promise.all(volume.parados.map(async ({ pessoa, em }) => ({ pessoa: await resumoDa(pessoa), em: em.toISOString() }))),
      silenciosas: await comNome(volume.silenciosas),
      porPessoa: await comNome([...totais.values()].sort((a, b) => b.quantidade - a.quantidade || a.pessoa.id.localeCompare(b.pessoa.id))),
      recebedores: volume.recebedores,
      emAlerta: volume.emAlerta,
      alerta: volume.alerta,
    };
    c.header("cache-control", "no-store");
    return c.json(resposta);
  });

  admin.get("/organizacoes/:orgId/envio/configuracao", ler("Ver configuração de envio"), async (c) =>
    c.json(await configuracaoDe(c.req.param("orgId")!)),
  );

  admin.put("/organizacoes/:orgId/envio/configuracao", requireNivel(4, nivelDeps, { acao: "Mudar configuração de envio" }), async (c) => {
    const orgId = c.req.param("orgId")!;
    const { modo, horario } = await body(c, ConfiguracaoEnvioEntradaSchema);
    await requireOrg(orgId);
    const operador = c.get("operadorResolvido");
    if (operador?.tipo !== "equipe") {
      throw new GovernanceError("NAO_AUTORIZADO", "Mudar o envio exige um operador identificado. Entre com o seu login.");
    }
    await store.envios.definirConfiguracaoEnvio(
      orgId,
      { ...(modo !== undefined ? { modo } : {}), ...(horario !== undefined ? { horario } : {}) },
      operador.ref.userId,
    );
    return c.json(await configuracaoDe(orgId));
  });

  /** Pessoas que a rotina procuraria agora, e quantos destinos ela tem. */
  async function destinoDa(orgId: string, rotina: AgendamentoOrgRecord): Promise<{ total: number; pessoas: PessoaRef[] }> {
    if (ehCobrancaDePlanos(rotina.payload)) {
      const pessoas = await destinatariosDaCobranca(orgId, rotina);
      return { total: pessoas.length, pessoas };
    }
    const destino = lerDestinoRotina(rotina.payload);
    if (!destino) return { total: 0, pessoas: [] };
    if (destino.tipo === "privado") return { total: 1, pessoas: [{ id: destino.usuarioId, organizationId: orgId }] };
    if (destino.tipo !== "endereco") return { total: 1, pessoas: [] };
    const { pessoa } = donoDoChat(destino.chatId, { grupos: [], usuarios: await store.listUsuarios(orgId) });
    return { total: 1, pessoas: pessoa ? [{ id: pessoa.id, organizationId: orgId }] : [] };
  }

  admin.get("/organizacoes/:orgId/agendamentos/:agendamentoId/destinatarios", ler("Ver destinatários da rotina"), async (c) => {
    const orgId = c.req.param("orgId")!;
    await requireOrg(orgId);
    const rotina = await store.getAgendamento(orgId, c.req.param("agendamentoId")!);
    if (!rotina) throw new GovernanceError("NAO_ENCONTRADO", "Rotina (agendamento) não encontrada nesta Organização.");
    const { total, pessoas } = await destinoDa(orgId, rotina);
    const resumoDa = cadastro();
    const resposta: DestinatariosResposta = { total, parados: [], pausados: [] };
    for (const pessoa of pessoas) {
      const preferencia = await store.envios.lerPreferencia(pessoa.organizationId, pessoa.id);
      if (preferencia?.paradoEm) resposta.parados.push(await resumoDa(pessoa));
      else if (preferencia?.pausadoAte && preferencia.pausadoAte > now()) resposta.pausados.push(await resumoDa(pessoa));
    }
    c.header("cache-control", "no-store");
    return c.json(resposta);
  });
}
