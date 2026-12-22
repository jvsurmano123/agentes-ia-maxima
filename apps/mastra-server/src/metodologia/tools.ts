/**
 * Ferramentas da metodologia Máxima (embutidas, entregues a TODOS os especialistas):
 *
 * - `consultar_ficha_organizacao` — metas/tolerâncias, organograma, estilo e fontes (Nível ≥ 0;
 *   telefones só a partir do Nível 2).
 * - `registrar_na_ficha` — grava meta, pessoa, estilo ou fonte APÓS confirmação explícita (Nível ≥ 2).
 * - `registrar_plano_acao` — quem/o quê/quando/prioridade (Nível ≥ 2, após confirmação).
 * - `consultar_planos_acao` — planos e situação das ações (Nível ≥ 0; abaixo do Nível 2, só as próprias).
 * - `atualizar_acao_plano` — andamento (Nível ≥ 1, só as próprias ações no Nível 1); prazo, troca de
 *   responsável, cancelamento e reabertura exigem Nível ≥ 2. Não conclui nem escreve prova: para concluir,
 *   abre o pedido de prova, e quem confere a mensagem original é `acoes/`.
 *
 * Sempre na Organização EFETIVA (alvo da Carteira ou a própria). Nenhuma delas é Ação
 * Irreversível: escrevem configuração da metodologia e eventos append-only no audit log.
 */
import { createTool } from "@mastra/core/tools";
import { acaoAberta, donoDaAcao, type GovernanceStore, type UsuarioRecord } from "@maxima/governance-db";
import {
  EstiloComunicacaoSchema,
  FonteDadosSchema,
  getIndicadorSagrado,
  MetaIndicadorSchema,
  NovoPlanoAcaoSchema,
  PessoaOrganogramaSchema,
  situacaoAcao,
  type AcaoPlano,
  type FichaOrganizacao,
  type MetaIndicador,
  type NivelPermissao,
  type PessoaOrganograma,
  type RequestContextData,
  type ResponsavelAcao,
} from "@maxima/shared-types";
import type { AnyTool, ToolSet } from "@maxima/tool-registry";
import { z } from "zod";
import { codigoDaAcao } from "../acoes/comandos.js";
import { cargoDe, opcoesDePessoa, resolverPessoa } from "../acoes/pessoas.js";
import { pedirProva } from "../acoes/atender.js";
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
  atualizarAcaoNaEdicao,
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

type Responsavel = { quem: ResponsavelAcao; avisos: string[] };

/**
 * Liga o nome dito a um usuário cadastrado. Homônimo volta como pergunta: quem escolhe é a pessoa, nunca o modelo.
 * Sem cadastro, fica só o nome, e a ação não tem dono.
 */
export function resolverResponsavel(dito: ResponsavelAcao, ficha: FichaOrganizacao | null, usuarios: readonly UsuarioRecord[]): Responsavel | Negacao {
  const peloNome = resolverPessoa(dito.nome, usuarios, ficha);
  const comCargo = dito.cargo ? resolverPessoa(`${dito.nome} ${dito.cargo}`, usuarios, ficha) : peloNome;
  const achado = comCargo.tipo === "uma" ? comCargo : peloNome;
  if (achado.tipo === "varias") return negarHomonimo(dito.nome, achado.ids, ficha, usuarios);
  const usuario = achado.tipo === "uma" ? usuarios.find((u) => u.id === achado.id) : undefined;
  if (!usuario) {
    return {
      quem: { nome: dito.nome, ...(dito.cargo ? { cargo: dito.cargo } : {}) },
      avisos: [`${dito.nome} não está cadastrado: não recebe a ação nem é cobrado. Peça à equipe Máxima para cadastrar.`],
    };
  }
  const cargo = cargoDe(usuario.id, ficha);
  return {
    quem: { nome: usuario.nome, usuarioId: usuario.id, ...((cargo ?? dito.cargo) ? { cargo: cargo ?? dito.cargo } : {}) },
    avisos: cargo ? [] : [`${usuario.nome} não está no organograma: cadastre (cargo e a quem responde) para cobrar e escalar corretamente.`],
  };
}

function negarHomonimo(nome: string, ids: readonly string[], ficha: FichaOrganizacao | null, usuarios: readonly UsuarioRecord[]): Negacao {
  const opcoes = opcoesDePessoa(ids, usuarios, ficha);
  return negar(
    "HOMONIMO",
    opcoes
      ? `Há mais de uma pessoa para "${nome}": ${opcoes.join("; ")}. Pergunte qual delas e informe nome e cargo. Nada foi gravado.`
      : `Há mais de uma pessoa para "${nome}" com o mesmo nome e cargo no cadastro. Peça à equipe Máxima para acertar o cadastro. Nada foi gravado.`,
  );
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
  acaoId: z.string().trim().min(1).describe("`acaoId` da ação dentro do plano (ex.: A1), não o `codigo`."),
  status: z.enum(["em_andamento", "concluida", "cancelada", "aberta"]).optional().describe("concluida = pedir a prova à pessoa; a ação só fecha com ela."),
  quando: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use AAAA-MM-DD.")
    .optional()
    .describe("Novo prazo (repactuação) — Nível ≥ 2. A partir de hoje."),
  quem: z
    .object({ nome: z.string().trim().min(2).max(120), cargo: z.string().trim().max(80).optional() })
    .optional()
    .describe("Novo responsável (férias, saída, mudança de função) — Nível ≥ 2. De preferência alguém do organograma da Ficha."),
  observacao: z.string().trim().max(400).optional(),
});

// ---------------------------------------------------------------------------
// Fábrica
// ---------------------------------------------------------------------------
export function createMetodologiaTools(deps: MetodologiaToolsDeps): ToolSet {
  const { store, agentId } = deps;
  const now = deps.now ?? (() => new Date());
  /** `A17`, o código que a pessoa escreve; `acaoId` só vale dentro do plano. */
  const codigosDasAcoes = async (orgId: string, planoIds: readonly string[]) =>
    new Map((await store.acoes.detalhes(orgId, planoIds, now())).map((d) => [`${d.planoId}/${d.acaoId}`, codigoDaAcao(d.codigo)]));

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
              const { usuarioId: _dito, ...dados } = input.pessoa;
              const usuarios = await store.listUsuarios(orgId);
              const tel = dados.telefone;
              const peloTelefone = tel ? usuarios.find((x) => x.ativo && x.telefoneWhatsapp.replace(/\D/g, "") === tel) : undefined;
              const peloNome = resolverPessoa(dados.nome, usuarios);
              if (!peloTelefone && peloNome.tipo === "varias") {
                return negar("HOMONIMO", `Há mais de uma pessoa cadastrada para "${dados.nome}". Peça o telefone de quem ocupa o cargo, para ligar à pessoa certa. Nada foi gravado.`);
              }
              const usuarioId = peloTelefone?.id ?? (peloNome.tipo === "uma" ? peloNome.id : undefined);
              const pessoa: PessoaOrganograma = { ...dados, ...(usuarioId ? { usuarioId } : {}) };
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
      const acoes: typeof input.acoes = [];
      for (const a of input.acoes) {
        const r = resolverResponsavel(a.quem, ficha, usuarios);
        if ("status" in r) return r;
        avisos.push(...r.avisos);
        acoes.push({ ...a, quem: r.quem });
      }
      const { confirmado: _confirmado, ...novo } = input;
      const plano = await criarPlano(store, orgId, { ...novo, acoes }, autorDe(ctx, agentId), agora, { confirmarDonos: true });
      const codigos = await codigosDasAcoes(orgId, [plano.id]);
      return {
        status: "OK",
        planoId: plano.id,
        titulo: plano.titulo,
        acoes: plano.acoes.map((a) => ({ acaoId: a.id, codigo: codigos.get(`${plano.id}/${a.id}`), oQue: a.oQue, quem: a.quem.nome, quando: a.quando, prioridade: a.prioridade })),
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
      "mensal ou quando alguém responder a uma cobrança (somenteMinhas = true). Abaixo do Nível 2 só traz as ações da própria pessoa. " +
      "Ao falar com a pessoa, use sempre o `codigo` (ex.: A17), nunca o `acaoId`.",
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
      const soMinhas = input.somenteMinhas === true || ctx.maxNivelPermissao < 2;
      const mostra = (a: AcaoPlano) =>
        (filtro === "todas" || (filtro === "abertas" ? acaoAberta(a) : situacaoAcao(a, hoje) === "atrasada")) && (!soMinhas || a.quem.usuarioId === ctx.userId);
      const limite = input.limite ?? 10;
      const comAcoes = (await listarPlanos(store, orgId))
        .filter((p) => (!input.planoId || p.id === input.planoId) && (p.acoes.some(mostra) || (input.planoId && !soMinhas)));
      const planos = soMinhas ? comAcoes : comAcoes.slice(0, limite);
      const [detalhes, usuarios] = planos.length
        ? await Promise.all([store.acoes.detalhes(orgId, planos.map((p) => p.id), now()), store.listUsuarios(orgId)])
        : [[], []];
      const resumos = planos
        .map((p) => {
          const { acoes: resumidas, ...plano } = resumirPlano(p, hoje);
          const acoes = p.acoes.flatMap((a, i) => {
            const d = detalhes.find((x) => x.planoId === p.id && x.acaoId === a.id);
            if (!mostra(a) || (soMinhas && donoDaAcao(a, d, usuarios) !== ctx.userId)) return [];
            return [{ ...(d ? { codigo: codigoDaAcao(d.codigo) } : {}), ...resumidas[i]! }];
          });
          return { ...plano, acoes };
        })
        .filter((r) => r.acoes.length > 0 || !soMinhas)
        .slice(0, limite);
      return { status: "OK", hoje, filtro, totalPlanos: resumos.length, planos: resumos };
    },
  });

  const atualizarAcaoTool = createTool({
    id: "atualizar_acao_plano",
    description:
      "Atualiza uma ação de um Plano de Ação: marca em andamento, repactua prazo, troca o responsável (férias, saída, mudança de " +
      "função), cancela ou reabre. NÃO conclui: com status = concluida só abre o pedido de prova, e a ação fecha quando a própria " +
      "pessoa mandar a prova na conversa. Nunca diga que a ação foi concluída por causa desta ferramenta. Nível 1 só atualiza as próprias ações; prazo, " +
      "responsável, cancelamento e reabertura exigem Nível 2. Prazo novo, responsável novo ou reabertura recomeçam a contagem de " +
      "cobranças (o histórico fica).",
    inputSchema: AtualizarAcaoInput,
    execute: async (input, context) => {
      const ctx = lerContexto(context);
      const neg = exigir(ctx, 1, { escrita: true });
      if (neg || !ctx) return neg;
      if (!input.status && !input.quando && !input.quem && !input.observacao) {
        return negar("ENTRADA_INVALIDA", "Informe ao menos status, quando, quem ou observacao.");
      }
      const orgId = effectiveOrganizationId(ctx);
      const agora = now();
      try {
        const [plano, { org, ficha }, usuarios, detalhes] = await Promise.all([
          obterPlano(store, orgId, input.planoId),
          carregarFicha(store, orgId),
          store.listUsuarios(orgId),
          store.acoes.detalhes(orgId, [input.planoId], agora),
        ]);
        if (!org) return negar("ORGANIZACAO_NAO_ENCONTRADA", "Organização efetiva não encontrada.");
        const acao = plano.acoes.find((a) => a.id.toUpperCase() === input.acaoId.toUpperCase());
        const detalhe = detalhes.find((d) => d.acaoId === acao?.id);
        if (!acao || !detalhe) return negar("ACAO_NAO_ENCONTRADA", `Ação ${input.acaoId} não existe no plano "${plano.titulo}".`);
        const ref = { planoId: plano.id, acaoId: acao.id };
        const codigo = codigoDaAcao(detalhe.codigo);
        const gestor = ctx.maxNivelPermissao >= 2;
        const minha = donoDaAcao(acao, detalhe, usuarios) === ctx.userId;
        if (!gestor && !minha) return negar("NIVEL_INSUFICIENTE", "Essa ação não é de quem está falando. No nível dessa pessoa, ela só atualiza as próprias ações.");

        if (input.status === "concluida") {
          if (input.quando || input.quem) return negar("ENTRADA_INVALIDA", "Uma mudança por vez: conclua ou mude prazo e responsável.");
          if (!acaoAberta(acao)) return negar("TRANSICAO_INVALIDA", `A ação ${codigo} já está ${acao.status}.`);
          if (!minha) return negar("SO_O_DONO_CONCLUI", `Só ${acao.quem.nome} conclui a ${codigo}, mandando a prova no privado.`);
          const pedido = await pedirProva(
            { store },
            { organizationId: orgId, usuarioId: ctx.userId },
            { ref, codigo: detalhe.codigo, acao, tipoProva: detalhe.tipoProva },
            { sessao: "agente", mensagem: ctx.correlationId, correlationId: ctx.correlationId },
            agora,
          );
          return {
            status: "PROVA_PENDENTE",
            codigo,
            situacao: acao.status,
            diga: ctx.channelType === "whatsapp_group" ? `${pedido}\nMande no privado.` : pedido,
          };
        }

        const reabre = !acaoAberta(acao) && (input.status === "aberta" || input.status === "em_andamento");
        if (!gestor && (input.quando !== undefined || input.quem !== undefined || input.status === "cancelada" || input.status === "aberta" || reabre)) {
          return negar(
            "NIVEL_INSUFICIENTE",
            `Mudar prazo ou responsável, cancelar ou reabrir exige Nível 2. Para pedir ao gestor, a pessoa escreve no privado "prazo ${codigo} 25/12" ou "passar ${codigo} Maria".`,
          );
        }
        const hoje = hojeNoFuso(agora, fusoDaOrganizacao(org.parametrosMetodologia));
        if (input.quando !== undefined && input.quando < hoje) {
          return negar("PRAZO_NO_PASSADO", `O novo prazo (${input.quando}) é anterior a hoje (${hoje}). Combine uma data a partir de hoje.`);
        }
        const novo = input.quem ? resolverResponsavel(input.quem, ficha, usuarios) : null;
        if (novo && "status" in novo) return novo;
        const r = await store.acoes.mutar(orgId, { autor: autorDe(ctx, agentId), agora, planoIds: [plano.id] }, (e) => {
          if (!gestor && e.dono(ref) !== ctx.userId) return null;
          const mudada = atualizarAcaoNaEdicao(e, plano.id, acao.id, {
            ...(input.status ? { status: input.status } : {}),
            ...(input.quando ? { quando: input.quando } : {}),
            ...(novo ? { quem: novo.quem } : {}),
            ...(input.observacao ? { observacao: input.observacao } : {}),
          });
          if (novo?.quem.usuarioId && acaoAberta(mudada.acao)) e.confirmarDono(ref, novo.quem.usuarioId, ctx.userId);
          return mudada;
        });
        if (!r) return negar("NIVEL_INSUFICIENTE", "A ação mudou de responsável agora há pouco. Nada foi gravado.");
        return {
          status: "OK",
          planoId: r.plano.id,
          acaoId: r.acao.id,
          codigo,
          situacao: r.acao.status,
          quem: r.acao.quem.nome,
          quando: r.acao.quando,
          ...(novo?.avisos.length ? { avisos: novo.avisos } : {}),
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
