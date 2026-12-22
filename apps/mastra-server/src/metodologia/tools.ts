/**
 * Ferramentas da metodologia Máxima (embutidas, entregues a TODOS os especialistas):
 *
 * - `consultar_ficha_organizacao` — metas/tolerâncias, organograma, estilo e fontes (Nível ≥ 0;
 *   telefones só a partir do Nível 2).
 * - `registrar_na_ficha` — grava meta, pessoa, estilo ou fonte APÓS confirmação explícita (Nível ≥ 2).
 * - `registrar_plano_acao` — quem/o quê/quando/prioridade (Nível ≥ 2, após confirmação).
 * - `consultar_planos_acao` — planos e situação das ações (Nível ≥ 0).
 * - `atualizar_acao_plano` — evidência/andamento/conclusão (Nível ≥ 1, só as próprias ações no
 *   Nível 1); prazo, troca de responsável, cancelamento e reabertura exigem Nível ≥ 2.
 *
 * Sempre na Organização EFETIVA (alvo da Carteira ou a própria). Nenhuma delas é Ação
 * Irreversível: escrevem configuração da metodologia e eventos append-only no audit log.
 */
import { createTool } from "@mastra/core/tools";
import type { GovernanceStore, UsuarioRecord } from "@maxima/governance-db";
import {
  EstiloComunicacaoSchema,
  FonteDadosSchema,
  getIndicadorSagrado,
  MetaIndicadorSchema,
  NovoPlanoAcaoSchema,
  PessoaOrganogramaSchema,
  type FichaOrganizacao,
  type MetaIndicador,
  type NivelPermissao,
  type PessoaOrganograma,
  type RequestContextData,
  type ResponsavelAcao,
} from "@maxima/shared-types";
import type { AnyTool, ToolSet } from "@maxima/tool-registry";
import { z } from "zod";
import { effectiveOrganizationId, getMaximaContext } from "../context.js";
import {
  aplicarEstilo,
  aplicarFonte,
  aplicarMeta,
  aplicarPessoa,
  carregarFicha,
  FichaCheiaError,
  removerPessoa,
  validarParametros,
} from "./ficha.js";
import { serializarPorOrganizacao } from "./fila.js";
import {
  atualizarAcao,
  criarPlano,
  fusoDaOrganizacao,
  hojeNoFuso,
  listarPlanos,
  obterPlano,
  PlanoAcaoError,
  resumirPlano,
  type AutorEvento,
} from "./plano-acao.js";

export const METODOLOGIA_TOOL_IDS = [
  "consultar_ficha_organizacao",
  "registrar_na_ficha",
  "registrar_plano_acao",
  "consultar_planos_acao",
  "atualizar_acao_plano",
] as const;
export type MetodologiaToolId = (typeof METODOLOGIA_TOOL_IDS)[number];

export interface MetodologiaToolsDeps {
  store: GovernanceStore;
  /** Agente dono das ferramentas (vai para o audit log). */
  agentId: string;
  now?: () => Date;
}

// ---------------------------------------------------------------------------
// Utilitários
// ---------------------------------------------------------------------------
type Negacao = { status: "NEGADO"; code: string; mensagem: string };
const negar = (code: string, mensagem: string): Negacao => ({ status: "NEGADO", code, mensagem });

function lerContexto(context: unknown): RequestContextData | undefined {
  const rc = (context as { requestContext?: { get(k: string): unknown } } | undefined)?.requestContext;
  return getMaximaContext(rc);
}

function exigir(ctx: RequestContextData | undefined, nivel: NivelPermissao, opts: { escrita?: boolean } = {}): Negacao | null {
  if (!ctx) return negar("CONTEXTO_AUSENTE", "Contexto de identidade ausente: não consulte nem grave nada.");
  if (opts.escrita && ctx.channelType === "cron") {
    return negar("SEM_CONFIRMACAO_HUMANA", "Rotinas agendadas não gravam na Ficha nem criam planos: isso exige uma pessoa confirmando.");
  }
  if (ctx.maxNivelPermissao < nivel) {
    return negar("NIVEL_INSUFICIENTE", `Requer Nível de Permissão ${nivel} ou superior; quem pediu tem Nível ${ctx.maxNivelPermissao}. Encaminhe a quem tem alçada no organograma.`);
  }
  return null;
}

function normalizar(s: string | undefined | null): string {
  return (s ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function mascararTelefone(tel: string | undefined): string | undefined {
  return tel ? `***${tel.slice(-4)}` : undefined;
}

function semTelefone(p: PessoaOrganograma): Omit<PessoaOrganograma, "telefone"> & { temTelefone: boolean } {
  const { telefone, ...resto } = p;
  return { ...resto, temTelefone: Boolean(telefone) };
}

function autorDe(ctx: RequestContextData, agentId: string): AutorEvento {
  return { correlationId: ctx.correlationId, userId: ctx.userId, agentId, nome: ctx.userName };
}

/** Completa o responsável com cargo/usuário/telefone do organograma ou do cadastro de usuários. */
export function enriquecerResponsavel(
  quem: ResponsavelAcao,
  ficha: FichaOrganizacao | null,
  usuarios: readonly UsuarioRecord[],
): { quem: ResponsavelAcao; noOrganograma: boolean; cobravel: boolean } {
  const pessoa = ficha?.organograma.find(
    (p) => (quem.usuarioId && p.usuarioId === quem.usuarioId) || (normalizar(p.nome) === normalizar(quem.nome) && (!quem.cargo || normalizar(p.cargo) === normalizar(quem.cargo))),
  );
  const usuarioId = quem.usuarioId ?? pessoa?.usuarioId;
  const usuario = usuarios.find((u) => (usuarioId && u.id === usuarioId) || normalizar(u.nome) === normalizar(quem.nome));
  const telefoneUsuario = usuario?.telefoneWhatsapp?.replace(/\D/g, "");
  const telefone = quem.telefone ?? pessoa?.telefone ?? (telefoneUsuario && /^\d{10,15}$/.test(telefoneUsuario) ? telefoneUsuario : undefined);
  const enriquecido: ResponsavelAcao = {
    nome: quem.nome,
    ...((quem.cargo ?? pessoa?.cargo) ? { cargo: quem.cargo ?? pessoa?.cargo } : {}),
    ...((usuarioId ?? usuario?.id) ? { usuarioId: usuarioId ?? usuario?.id } : {}),
    ...(telefone ? { telefone } : {}),
  };
  const cobravelPeloSuperior = pessoa?.falaComIa === false && Boolean(pessoa.reportaA);
  return { quem: enriquecido, noOrganograma: Boolean(pessoa), cobravel: Boolean(telefone) || cobravelPeloSuperior };
}

function ehDoUsuario(quem: ResponsavelAcao, ctx: RequestContextData): boolean {
  return (quem.usuarioId !== undefined && quem.usuarioId === ctx.userId) || normalizar(quem.nome) === normalizar(ctx.userName);
}

// ---------------------------------------------------------------------------
// Schemas de entrada
// ---------------------------------------------------------------------------
const MetaEntradaSchema = MetaIndicadorSchema.omit({ confirmadoPor: true, atualizadoEm: true });

const RegistrarNaFichaInput = z.object({
  tipo: z.enum(["meta", "pessoa", "remover_pessoa", "estilo", "fonte"]).describe("O que gravar na Ficha da Organização."),
  meta: MetaEntradaSchema.optional().describe("Obrigatório quando tipo = meta. Indicador em snake_case (ex.: gmd, custo_arroba_produzida, mortalidade)."),
  pessoa: PessoaOrganogramaSchema.optional().describe("Obrigatório quando tipo = pessoa (cargo, nome, a quem responde, responsabilidades, telefone com DDI)."),
  removerPessoa: z
    .object({ nome: z.string().trim().min(2), cargo: z.string().trim().optional() })
    .optional()
    .describe("Obrigatório quando tipo = remover_pessoa."),
  estilo: EstiloComunicacaoSchema.optional().describe("Obrigatório quando tipo = estilo."),
  fonte: FonteDadosSchema.optional().describe("Obrigatório quando tipo = fonte (de onde vem o ocorrido de cada área)."),
  confirmado: z
    .boolean()
    .describe("true SOMENTE depois que a pessoa confirmou explicitamente, nesta conversa, exatamente o que será gravado."),
});

const RegistrarPlanoInput = NovoPlanoAcaoSchema.extend({
  confirmado: z.boolean().describe("true SOMENTE depois que a pessoa confirmou o plano (quem, o quê, quando e prioridade de cada ação)."),
});

const ConsultarPlanosInput = z.object({
  filtro: z.enum(["abertas", "atrasadas", "todas"]).optional().describe("Padrão: abertas (ações não concluídas nem canceladas)."),
  somenteMinhas: z.boolean().optional().describe("true = só as ações em que quem pergunta é o responsável."),
  planoId: z.string().uuid().optional(),
  limite: z.number().int().min(1).max(20).optional().describe("Máximo de planos (padrão 10)."),
});

const AtualizarAcaoInput = z.object({
  planoId: z.string().uuid(),
  acaoId: z.string().trim().min(1).describe("Id da ação no plano (ex.: A1)."),
  status: z.enum(["em_andamento", "concluida", "cancelada", "aberta"]).optional(),
  quando: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use AAAA-MM-DD.")
    .optional()
    .describe("Novo prazo (repactuação) — Nível ≥ 2. A partir de hoje."),
  quem: z
    .object({ nome: z.string().trim().min(2).max(120), cargo: z.string().trim().max(80).optional() })
    .optional()
    .describe("Novo responsável (férias, saída, mudança de função) — Nível ≥ 2. De preferência alguém do organograma da Ficha."),
  evidencia: z.string().trim().min(3).max(300).optional().describe("Descrição da evidência entregue (foto, áudio, documento, número)."),
  observacao: z.string().trim().max(400).optional(),
});

// ---------------------------------------------------------------------------
// Fábrica
// ---------------------------------------------------------------------------
export function createMetodologiaTools(deps: MetodologiaToolsDeps): ToolSet {
  const { store, agentId } = deps;
  const now = deps.now ?? (() => new Date());

  const consultarFicha = createTool({
    id: "consultar_ficha_organizacao",
    description:
      "Consulta a Ficha da Organização efetiva: metas e tolerâncias combinadas (por indicador, escopo e período), organograma " +
      "(cargos, quem responde a quem, responsabilidades), estilo de comunicação e fontes de dados. Use ANTES de julgar qualquer " +
      "desvio. Sem meta cadastrada: pergunte ao gestor (não existe benchmark universal).",
    inputSchema: z.object({
      secao: z.enum(["tudo", "metas", "organograma", "estilo", "fontes"]).optional().describe("Padrão: tudo."),
      indicador: z.string().trim().optional().describe("Filtra as metas de um indicador (ex.: gmd)."),
    }),
    execute: async (input, context) => {
      const ctx = lerContexto(context);
      const neg = exigir(ctx, 0);
      if (neg || !ctx) return neg;
      const orgId = effectiveOrganizationId(ctx);
      const { org, ficha, descartados } = await carregarFicha(store, orgId);
      if (!org || !ficha) return negar("ORGANIZACAO_NAO_ENCONTRADA", "Organização efetiva não encontrada.");
      const secao = input.secao ?? "tudo";
      const filtroIndicador = input.indicador ? normalizar(input.indicador).replace(/\s+/g, "_") : null;
      const metas = ficha.metas
        .filter((m) => !filtroIndicador || m.indicador === filtroIndicador)
        .map((m) => ({ ...m, indicadorNome: getIndicadorSagrado(m.indicador)?.nome ?? m.indicador }));
      const podeVerTelefones = ctx.maxNivelPermissao >= 2;
      const incluir = (s: string) => secao === "tudo" || secao === s;
      return {
        status: "OK",
        organizacao: org.nome,
        ...(incluir("metas")
          ? {
              metas,
              ...(filtroIndicador && metas.length === 0
                ? { semMeta: `Nenhuma meta cadastrada para "${filtroIndicador}". Pergunte ao gestor a meta e a tolerância e ofereça gravar (registrar_na_ficha).` }
                : {}),
            }
          : {}),
        ...(incluir("organograma")
          ? { organograma: podeVerTelefones ? ficha.organograma : ficha.organograma.map(semTelefone) }
          : {}),
        ...(incluir("estilo") ? { estiloComunicacao: ficha.estiloComunicacao ?? { tom: "profissional" } } : {}),
        ...(incluir("fontes") ? { fontesDados: ficha.fontesDados } : {}),
        ...(descartados.length > 0 ? { itensInvalidos: descartados } : {}),
      };
    },
  });

  const registrarNaFicha = createTool({
    id: "registrar_na_ficha",
    description:
      "Grava na Ficha da Organização (memória da metodologia): uma meta com tolerância, uma pessoa do organograma (ou sua remoção), " +
      "o estilo de comunicação ou uma fonte de dados. Só chame DEPOIS de repetir o conteúdo para a pessoa e ela confirmar " +
      "(confirmado = true). Requer Nível 2. Nunca grave valor realizado (o ocorrido vem sempre de ferramenta).",
    inputSchema: RegistrarNaFichaInput,
    execute: async (input, context) => {
      const ctx = lerContexto(context);
      const neg = exigir(ctx, 2, { escrita: true });
      if (neg || !ctx) return neg;
      if (input.confirmado !== true) {
        return negar("CONFIRMACAO_PENDENTE", "Repita para a pessoa exatamente o que será gravado e peça confirmação antes de gravar.");
      }
      const orgId = effectiveOrganizationId(ctx);
      const agora = now();
      try {
        return await serializarPorOrganizacao(orgId, async () => {
          const org = await store.getOrganizacao(orgId);
          if (!org) return negar("ORGANIZACAO_NAO_ENCONTRADA", "Organização efetiva não encontrada.");
          const base = { ...org.parametrosMetodologia };
          let parametros: Record<string, unknown>;
          let registro: Record<string, unknown>;
          const avisos: string[] = [];
          switch (input.tipo) {
            case "meta": {
              if (!input.meta) return negar("ENTRADA_INVALIDA", "Informe `meta` para tipo = meta.");
              const meta: MetaIndicador = { ...input.meta, confirmadoPor: ctx.userName, atualizadoEm: agora.toISOString() };
              const sagrado = getIndicadorSagrado(meta.indicador);
              if (sagrado && sagrado.sentido !== meta.sentido) {
                avisos.push(`Atenção: para ${sagrado.nome} o sentido usual é "${sagrado.sentido}" e foi gravado "${meta.sentido}". Confirme com a pessoa.`);
              }
              if (!meta.tolerancia) avisos.push("Meta sem tolerância: qualquer piora será tratada como fora da meta. Pergunte a tolerância combinada.");
              const r = aplicarMeta(base, meta);
              parametros = r.parametros;
              registro = { meta, substituiu: r.anterior };
              break;
            }
            case "pessoa": {
              if (!input.pessoa) return negar("ENTRADA_INVALIDA", "Informe `pessoa` para tipo = pessoa.");
              let pessoa: PessoaOrganograma = input.pessoa;
              if (!pessoa.usuarioId) {
                const usuarios = await store.listUsuarios(orgId);
                const tel = pessoa.telefone;
                const u = usuarios.find(
                  (x) => (tel && x.telefoneWhatsapp.replace(/\D/g, "") === tel) || normalizar(x.nome) === normalizar(pessoa.nome),
                );
                if (u) pessoa = { ...pessoa, usuarioId: u.id };
              }
              if (!pessoa.reportaA) avisos.push("Sem 'reportaA': não terei a quem escalar as cobranças dessa pessoa.");
              const r = aplicarPessoa(base, pessoa);
              parametros = r.parametros;
              registro = { pessoa: { ...pessoa, telefone: mascararTelefone(pessoa.telefone) }, substituiu: r.anterior ? r.anterior.nome : null };
              break;
            }
            case "remover_pessoa": {
              if (!input.removerPessoa) return negar("ENTRADA_INVALIDA", "Informe `removerPessoa` para tipo = remover_pessoa.");
              const r = removerPessoa(base, input.removerPessoa);
              if (r.removidos.length === 0) return negar("NAO_ENCONTRADO", `Ninguém com o nome "${input.removerPessoa.nome}" no organograma.`);
              parametros = r.parametros;
              registro = { removidos: r.removidos.map((p) => `${p.nome} (${p.cargo})`) };
              break;
            }
            case "estilo": {
              if (!input.estilo) return negar("ENTRADA_INVALIDA", "Informe `estilo` para tipo = estilo.");
              const r = aplicarEstilo(base, input.estilo);
              parametros = r.parametros;
              registro = { estilo: input.estilo, anterior: r.anterior };
              break;
            }
            case "fonte": {
              if (!input.fonte) return negar("ENTRADA_INVALIDA", "Informe `fonte` para tipo = fonte.");
              const r = aplicarFonte(base, input.fonte);
              parametros = r.parametros;
              registro = { fonte: input.fonte, substituiu: r.anterior };
              break;
            }
          }
          const valido = validarParametros(parametros);
          if (!valido.ok) return negar("FICHA_INVALIDA", valido.erro);
          await store.updateOrganizacao(orgId, { parametrosMetodologia: parametros });
          await store.appendAuditLog(orgId, {
            correlationId: ctx.correlationId,
            userId: ctx.userId,
            agentId,
            eventType: `ficha.${input.tipo}`,
            payload: { ...registro, por: ctx.userName },
          });
          return { status: "OK", gravado: input.tipo, ...registro, ...(avisos.length > 0 ? { avisos } : {}) };
        });
      } catch (error) {
        if (error instanceof FichaCheiaError) return negar("FICHA_CHEIA", error.message);
        throw error;
      }
    },
  });

  const registrarPlano = createTool({
    id: "registrar_plano_acao",
    description:
      "Registra um Plano de Ação (ACT do PDCA): título, problema (previsto × ocorrido), causa raiz e ações com QUEM (pessoa real), " +
      "O QUÊ (ação verificável), QUANDO (AAAA-MM-DD) e PRIORIDADE (alta/media/baixa), mais a evidência esperada. Só chame depois " +
      "que a pessoa confirmar o plano (confirmado = true). Requer Nível 2. Depois de registrado, a IA envia e cobra cada ação.",
    inputSchema: RegistrarPlanoInput,
    execute: async (input, context) => {
      const ctx = lerContexto(context);
      const neg = exigir(ctx, 2, { escrita: true });
      if (neg || !ctx) return neg;
      if (input.confirmado !== true) {
        return negar("CONFIRMACAO_PENDENTE", "Apresente o plano (quem, o quê, quando, prioridade) e peça confirmação antes de registrar.");
      }
      const orgId = effectiveOrganizationId(ctx);
      const agora = now();
      const [{ org, ficha }, usuarios] = await Promise.all([carregarFicha(store, orgId), store.listUsuarios(orgId)]);
      if (!org) return negar("ORGANIZACAO_NAO_ENCONTRADA", "Organização efetiva não encontrada.");
      const hoje = hojeNoFuso(agora, fusoDaOrganizacao(org.parametrosMetodologia));
      const vencidas = input.acoes.filter((a) => a.quando < hoje);
      if (vencidas.length > 0) {
        return negar("PRAZO_NO_PASSADO", `Prazo anterior a hoje (${hoje}) em: ${vencidas.map((a) => a.oQue).join("; ")}. Combine uma data a partir de hoje.`);
      }
      const avisos: string[] = [];
      const acoes = input.acoes.map((a) => {
        const r = enriquecerResponsavel(a.quem, ficha, usuarios);
        if (!r.noOrganograma) avisos.push(`${a.quem.nome} não está no organograma: cadastre (cargo e a quem responde) para cobrar e escalar corretamente.`);
        if (!r.cobravel) avisos.push(`Sem telefone para ${a.quem.nome}: não consigo enviar nem cobrar essa ação pelo WhatsApp.`);
        return { ...a, quem: r.quem };
      });
      const { confirmado: _confirmado, ...novo } = input;
      const plano = await criarPlano(store, orgId, { ...novo, acoes }, autorDe(ctx, agentId), agora);
      return {
        status: "OK",
        planoId: plano.id,
        titulo: plano.titulo,
        acoes: plano.acoes.map((a) => ({ acaoId: a.id, oQue: a.oQue, quem: a.quem.nome, quando: a.quando, prioridade: a.prioridade })),
        cobrancaAtiva: "A IA envia cada ação ao responsável e cobra no prazo; atrasos repetidos são escalados a quem está acima no organograma.",
        ...(avisos.length > 0 ? { avisos: [...new Set(avisos)] } : {}),
      };
    },
  });

  const consultarPlanos = createTool({
    id: "consultar_planos_acao",
    description:
      "Lista os Planos de Ação da Organização efetiva com a situação de cada ação (aberta, em_andamento, atrasada, concluida, " +
      "cancelada), responsável, prazo, prioridade, evidências e cobranças. Use para acompanhar o ACT do PDCA, preparar o fechamento " +
      "mensal ou quando alguém responder a uma cobrança (somenteMinhas = true).",
    inputSchema: ConsultarPlanosInput,
    execute: async (input, context) => {
      const ctx = lerContexto(context);
      const neg = exigir(ctx, 0);
      if (neg || !ctx) return neg;
      const orgId = effectiveOrganizationId(ctx);
      const org = await store.getOrganizacao(orgId);
      if (!org) return negar("ORGANIZACAO_NAO_ENCONTRADA", "Organização efetiva não encontrada.");
      const hoje = hojeNoFuso(now(), fusoDaOrganizacao(org.parametrosMetodologia));
      const filtro = input.filtro ?? "abertas";
      const planos = (await listarPlanos(store, orgId)).filter((p) => !input.planoId || p.id === input.planoId);
      const resumos = planos
        .map((p) => {
          const r = resumirPlano(p, hoje);
          const acoes = r.acoes.filter((a, i) => {
            const original = p.acoes[i]!;
            if (input.somenteMinhas && !ehDoUsuario(original.quem, ctx)) return false;
            if (filtro === "abertas") return a.situacao !== "concluida" && a.situacao !== "cancelada";
            if (filtro === "atrasadas") return a.situacao === "atrasada";
            return true;
          });
          return { ...r, acoes };
        })
        .filter((r) => input.planoId || r.acoes.length > 0)
        .slice(0, input.limite ?? 10);
      return { status: "OK", hoje, filtro, totalPlanos: resumos.length, planos: resumos };
    },
  });

  const atualizarAcaoTool = createTool({
    id: "atualizar_acao_plano",
    description:
      "Atualiza uma ação de um Plano de Ação: registra evidência, marca em andamento/concluída, repactua prazo, troca o responsável " +
      "(férias, saída, mudança de função), cancela ou reabre. Concluir exige evidência quando o plano pede uma. Nível 1 só atualiza " +
      "as próprias ações (evidência/andamento/conclusão); prazo, responsável, cancelamento e reabertura exigem Nível 2. Prazo novo, " +
      "responsável novo ou reabertura recomeçam a contagem de cobranças (o histórico fica).",
    inputSchema: AtualizarAcaoInput,
    execute: async (input, context) => {
      const ctx = lerContexto(context);
      const neg = exigir(ctx, 1, { escrita: true });
      if (neg || !ctx) return neg;
      if (!input.status && !input.quando && !input.quem && !input.evidencia && !input.observacao) {
        return negar("ENTRADA_INVALIDA", "Informe ao menos status, quando, quem, evidencia ou observacao.");
      }
      const orgId = effectiveOrganizationId(ctx);
      try {
        const plano = await obterPlano(store, orgId, input.planoId);
        const acao = plano.acoes.find((a) => a.id.toUpperCase() === input.acaoId.toUpperCase());
        if (!acao) return negar("ACAO_NAO_ENCONTRADA", `Ação ${input.acaoId} não existe no plano "${plano.titulo}".`);
        const gestor = ctx.maxNivelPermissao >= 2;
        if (!gestor && !ehDoUsuario(acao.quem, ctx)) {
          return negar("NIVEL_INSUFICIENTE", `Essa ação é de ${acao.quem.nome}. No seu nível você só atualiza as suas próprias ações.`);
        }
        const exigeGestor = input.quando !== undefined || input.quem !== undefined || input.status === "cancelada" || input.status === "aberta";
        if (exigeGestor && !gestor) {
          return negar(
            "NIVEL_INSUFICIENTE",
            "Mudar prazo ou responsável, cancelar ou reabrir ação exige Nível 2 (gestão). Registre a justificativa como observação e encaminhe ao gestor.",
          );
        }
        const agora = now();
        const avisos: string[] = [];
        let novoResponsavel: ResponsavelAcao | undefined;
        if (input.quando !== undefined || input.quem !== undefined) {
          const [{ org, ficha }, usuarios] = await Promise.all([carregarFicha(store, orgId), store.listUsuarios(orgId)]);
          if (!org) return negar("ORGANIZACAO_NAO_ENCONTRADA", "Organização efetiva não encontrada.");
          const hoje = hojeNoFuso(agora, fusoDaOrganizacao(org.parametrosMetodologia));
          if (input.quando !== undefined && input.quando < hoje) {
            return negar("PRAZO_NO_PASSADO", `O novo prazo (${input.quando}) é anterior a hoje (${hoje}). Combine uma data a partir de hoje.`);
          }
          if (input.quem) {
            const r = enriquecerResponsavel(input.quem, ficha, usuarios);
            if (!r.noOrganograma) avisos.push(`${input.quem.nome} não está no organograma: cadastre (cargo e a quem responde) para cobrar e escalar corretamente.`);
            if (!r.cobravel) avisos.push(`Sem telefone para ${input.quem.nome}: não consigo enviar nem cobrar essa ação pelo WhatsApp.`);
            novoResponsavel = r.quem;
          }
        }
        if (input.status === "concluida" && acao.evidenciaEsperada && acao.evidencias.length === 0 && !input.evidencia) {
          return negar("EVIDENCIA_PENDENTE", `Para concluir, peça a evidência combinada: ${acao.evidenciaEsperada}.`);
        }
        const r = await atualizarAcao(
          store,
          orgId,
          plano.id,
          acao.id,
          {
            ...(input.status ? { status: input.status } : {}),
            ...(input.quando ? { quando: input.quando } : {}),
            ...(novoResponsavel ? { quem: novoResponsavel } : {}),
            ...(input.evidencia ? { evidencia: input.evidencia } : {}),
            ...(input.observacao ? { observacao: input.observacao } : {}),
          },
          autorDe(ctx, agentId),
          agora,
        );
        return {
          status: "OK",
          planoId: r.plano.id,
          acaoId: r.acao.id,
          situacao: r.acao.status,
          quem: r.acao.quem.nome,
          quando: r.acao.quando,
          evidencias: r.acao.evidencias.length,
          ...(avisos.length > 0 ? { avisos } : {}),
        };
      } catch (error) {
        if (error instanceof PlanoAcaoError) return negar(error.code, error.message);
        throw error;
      }
    },
  });

  const tools: Record<MetodologiaToolId, AnyTool> = {
    consultar_ficha_organizacao: consultarFicha as AnyTool,
    registrar_na_ficha: registrarNaFicha as AnyTool,
    registrar_plano_acao: registrarPlano as AnyTool,
    consultar_planos_acao: consultarPlanos as AnyTool,
    atualizar_acao_plano: atualizarAcaoTool as AnyTool,
  };
  return tools;
}
