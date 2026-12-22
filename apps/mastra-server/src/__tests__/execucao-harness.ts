/**
 * Cenário comum dos testes de liberação: Organização, pessoas, chave ligada e um ERP de mentira atrás da trava
 * de verdade (`ToolRegistry`). Nada sai para a rede; telefones fictícios. `contrato` roda a suíte em memória e,
 * com GOVERNANCE_DB_TEST_URL, no Postgres com duas instâncias.
 */
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import {
  InMemoryGovernanceStore,
  PostgresGovernanceStore,
  runMigrations,
  type AberturaPedido,
  type ConfiguracaoProposta,
  type GovernanceStore,
  type Pedido,
  type RefPessoa,
} from "@maxima/governance-db";
import type { RequestContextData } from "@maxima/shared-types";
import { ToolRegistry, type HitlApproval } from "@maxima/tool-registry";
import { afterAll, beforeAll, describe, expect } from "vitest";
import type { ToolExecutionRecord } from "../context.js";
import { abrirPedidosDoTurno, type TurnoTravado } from "../liberacao/abrir.js";
import { criarExecutorDeLiberacao, verificadorDeReserva, type DepsDoExecutor } from "../liberacao/execucao.js";
import { escritasTravadas } from "../workflows/deterministic-validator.js";

const KEY = "0123456789abcdef".repeat(4);
export const PG_URL = process.env.GOVERNANCE_DB_TEST_URL;
export const MIN = 60_000;
export const HORA = 60 * MIN;
export const AGENTE = "agente-financeiro";
export const PAGAR = "erp_pagar_titulo";
export const LANCAR = "erp_lancar_ajuste";
export const TITULO = { valor: 12_400, titulo: "TIT-1", favorecido: "Fornecedor Exemplo" };

export const relogio = { agora: new Date("2026-12-01T12:00:00.000Z") };
export const now = (): Date => relogio.agora;
export const avancar = (ms: number): void => {
  relogio.agora = new Date(relogio.agora.getTime() + ms);
};

export interface Pessoa extends RefPessoa {
  telefone: string;
}
export const ref = ({ organizationId, usuarioId }: RefPessoa): RefPessoa => ({ organizationId, usuarioId });

export type RespostaDoErp = (corpo: Record<string, unknown>) => Response | Promise<Response>;
export const json = (corpo: unknown, status = 200): Response =>
  new Response(JSON.stringify(corpo), { status, headers: { "content-type": "application/json" } });

export type Cenario = Awaited<ReturnType<typeof criarCenario>>;

export async function criarCenario(store: GovernanceStore, outraInstancia: GovernanceStore = store) {
  const s = randomBytes(4).toString("hex");
  const maxima = (await store.createOrganizacao({ slug: `maxima-exec-${s}`, nome: "Máxima de teste", tipo: "interna" })).id;
  const org = (await store.createOrganizacao({ slug: `fazenda-exec-${s}`, nome: "Fazenda Exemplo", tipo: "cliente" })).id;
  const papel = async (o: string, nivelPermissao: 1 | 2 | 3 | 4) => (await store.createPapel(o, { nome: `Papel ${nivelPermissao}`, nivelPermissao })).id;
  const pessoa = async (o: string, nome: string, papelId: string): Promise<Pessoa> => {
    const telefone = `55000${String(randomInt(1e8)).padStart(8, "0")}`;
    const { id } = await store.createUsuario(o, { nome, telefoneWhatsapp: telefone });
    await store.atribuirPapel(o, id, papelId);
    return { organizationId: o, usuarioId: id, telefone };
  };
  const [nivel4, nivel3, nivel2, daMaxima] = [await papel(org, 4), await papel(org, 3), await papel(org, 2), await papel(maxima, 4)];
  const gente = {
    dono: await pessoa(org, "Dono", nivel4),
    socio: await pessoa(org, "Sócio", nivel3),
    gerente: await pessoa(org, "Gerente", nivel2),
    vaqueiro: await pessoa(org, "Vaqueiro", nivel2),
    consultor: await pessoa(maxima, "Consultor", daMaxima),
    operador: await pessoa(maxima, "Operador", daMaxima),
  };
  for (const p of [gente.consultor, gente.operador]) {
    await store.createCarteira(maxima, { usuarioId: p.usuarioId, targetOrganizationId: org, nivelPermissao: 4 });
  }

  const concessao = await store.createConcessao(org, {
    agentId: AGENTE,
    toolKey: "erp",
    nome: "ERP da Fazenda",
    tipo: "rest_api",
    modo: "escrita_hitl",
    capabilities: ["erp"],
    config: {
      baseUrl: "https://erp.test/api",
      camposDoModelo: ["titulo", "favorecido", "obs"],
      operations: [
        {
          id: "pagar_titulo",
          description: "Paga um título",
          method: "POST",
          path: "/titulos",
          acaoIrreversivel: "pagamento_bancario",
          params: { valor: { type: "number", required: true }, titulo: { type: "string" }, favorecido: { type: "string" }, obs: { type: "string" } },
        },
        { id: "lancar_ajuste", description: "Lança um ajuste", method: "POST", path: "/ajustes", params: { valor: { type: "number" }, titulo: { type: "string" }, favorecido: { type: "string" } } },
      ],
      liberacao: { pagar_titulo: { campoValor: "valor", campoReferencia: "titulo", campoDestino: "favorecido" } },
    },
  });

  // ---- ERP de mentira atrás da trava de verdade
  const erp = {
    chamadas: [] as Array<{ url: string; corpo: Record<string, unknown> }>,
    responder: (() => json({ protocolo: "P-123" })) as RespostaDoErp,
  };
  const ferramentasDe =
    (banco: GovernanceStore): DepsDoExecutor["ferramentas"] =>
    async ({ agentId, contexto, aprovacao }) =>
      resolver(banco, agentId, contexto, [aprovacao]);
  async function resolver(banco: GovernanceStore, agentId: string, contexto: RequestContextData, hitlApprovals: HitlApproval[]) {
    // Um registro por chamada, como em instâncias diferentes: o uso único não pode depender da memória dele.
    const registry = new ToolRegistry({
      hitlVerifier: verificadorDeReserva(banco, now),
      fetch: async (url, init) => {
        const corpo = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        erp.chamadas.push({ url: String(url), corpo });
        return erp.responder(corpo);
      },
    });
    const grants = await banco.listConcessoes(org, { agentId });
    return (await registry.resolveToolsForContext({ requestContext: contexto, agentId, grants, hitlApprovals, decryptedSecrets: { pluggy: { apiKey: "chave-de-teste" } } })).tools;
  }

  const contexto = (quem: Pessoa = gente.vaqueiro, campos: Partial<RequestContextData> = {}): RequestContextData => ({
    correlationId: `turno-${randomUUID()}`,
    organizationId: quem.organizationId,
    organizationSlug: "fazenda",
    organizationTipo: quem.organizationId === org ? "cliente" : "interna",
    targetOrganizationId: quem.organizationId === org ? null : org,
    userId: quem.usuarioId,
    userName: "Pessoa de teste",
    channelType: "whatsapp_dm",
    groupId: null,
    unitId: null,
    papeis: [],
    maxNivelPermissao: 4,
    unitScopes: [],
    costCenterScopes: [],
    carteira: [],
    ...campos,
  });

  /** O agente chama a ferramenta; a trava segura e o registro da chamada vai para o turno. */
  async function chamarPeloAgente(toolId: string, input: Record<string, unknown>, ctx = contexto()): Promise<ToolExecutionRecord> {
    const tools = await resolver(store, AGENTE, { ...ctx, organizationId: org }, []);
    const output: unknown = await tools[toolId]!.execute!(input as never, {} as never);
    return { agentId: AGENTE, toolId, input, output, organizationId: org, at: now().toISOString() };
  }

  async function abrir(
    toolLog: ToolExecutionRecord[],
    campos: Partial<Omit<TurnoTravado, "validacao">> & { validacao?: Partial<TurnoTravado["validacao"]> } = {},
  ): Promise<AberturaPedido[]> {
    const { validacao, ...resto } = campos;
    const hitlRequests = escritasTravadas(toolLog);
    return abrirPedidosDoTurno(store, {
      contexto: contexto(),
      runId: `run-${randomUUID()}`,
      agentId: AGENTE,
      sopId: null,
      duplaAprovacao: false,
      auditoria: { divergente: false, divergencias: [], parecer: "" },
      executorText: "Resposta do agente",
      toolLog,
      ...resto,
      validacao: { irreversibleAction: hitlRequests[0]?.acaoIrreversivel ?? null, violations: [], hitlRequests, ...validacao },
    });
  }
  const travar = async (input: Record<string, unknown> = TITULO, campos: Parameters<typeof abrir>[1] = {}, toolId = PAGAR): Promise<Pedido> =>
    (await abrir([await chamarPeloAgente(toolId, input, campos.contexto)], campos))[0]!.pedido;

  // ---- Decisão e cadastro, pelos caminhos reais do store
  const liberar = async (p: Pessoa, pedido: Pedido) => {
    const cmd = { pessoa: ref(p), telefone: p.telefone, codigo: pedido.codigo };
    const r = await store.liberacao.registrarLibera(cmd);
    return r.tipo === "confirmar" ? store.liberacao.confirmarSim(cmd) : r;
  };
  const provar = async (p: Pessoa) => {
    const mudanca = await store.liberacao.proporMudanca(p.organizationId, {
      tipo: "telefone",
      usuarioId: p.usuarioId,
      telefoneNovo: p.telefone,
      operador: gente.operador.usuarioId,
      organizacaoDoOperador: maxima,
      justificativa: "verificação de teste",
    });
    const r = await store.liberacao.confirmarMudanca(p.organizationId, mudanca.id, ref(gente.consultor));
    if (!r.ok) throw new Error("confirmação recusada");
    await store.liberacao.provarPosse({ telefone: p.telefone, codigo: r.codigoDePosse! });
  };
  const configurar = async (configuracao: ConfiguracaoProposta) => {
    const mudanca = await store.liberacao.proporMudanca(org, {
      tipo: "configuracao",
      configuracao,
      operador: gente.operador.usuarioId,
      organizacaoDoOperador: maxima,
      justificativa: "regras de teste",
    });
    return store.liberacao.confirmarMudanca(org, mudanca.id, ref(gente.consultor));
  };
  for (const p of Object.values(gente)) if (p !== gente.vaqueiro) await provar(p);
  avancar(24 * HORA);
  await configurar({
    responsaveis: { dono: [ref(gente.dono)], segunda_pessoa: [ref(gente.socio)], gerente: [ref(gente.gerente)], equipe_maxima: [ref(gente.consultor)] },
  });
  expect(await store.liberacao.definirChave(org, { ligada: true, operador: ref(gente.operador) })).toEqual({ ok: true, caidos: [] });

  const executor = (banco: GovernanceStore = store, campos: Partial<DepsDoExecutor> = {}) =>
    criarExecutorDeLiberacao({ store: banco, now, ferramentas: ferramentasDe(banco), ...campos });
  return {
    store,
    outraInstancia,
    maxima,
    org,
    ...gente,
    papelNivel4: nivel4,
    concessao,
    erp,
    contexto,
    resolver,
    chamarPeloAgente,
    abrir,
    travar,
    liberar,
    configurar,
    executor,
    executar: (pedido: Pedido, campos?: Partial<DepsDoExecutor>) => executor(store, campos).executar(org, pedido.id),
    execucaoDe: async (pedido: Pedido) => (await store.liberacao.obterPedido(org, pedido.id))!.execucao,
  };
}

/** A mesma suíte em memória e no Postgres, com o cenário novo a cada chamada de `obter`. */
export function contrato(titulo: string, suite: (obter: () => Promise<Cenario>) => void): void {
  describe(`${titulo} — memória`, () => suite(() => criarCenario(new InMemoryGovernanceStore({ vaultKey: KEY, now, cadastroInicial: true }))));
  describe.skipIf(!PG_URL)(`${titulo} — Postgres`, { timeout: 60_000 }, () => {
    let instancias: [PostgresGovernanceStore, PostgresGovernanceStore];
    beforeAll(async () => {
      const { Client } = createRequire(import.meta.url)("pg") as {
        Client: new (o: { connectionString: string }) => { connect(): Promise<void>; end(): Promise<void> };
      };
      const cliente = new Client({ connectionString: PG_URL! });
      await cliente.connect();
      await runMigrations(cliente as unknown as Parameters<typeof runMigrations>[0]);
      await cliente.end();
      const nova = () => new PostgresGovernanceStore({ connectionString: PG_URL!, vaultKey: KEY, now, cadastroInicial: true });
      instancias = [nova(), nova()];
    }, 120_000);
    afterAll(async () => {
      for (const i of instancias ?? []) await i.close();
    });
    suite(() => criarCenario(...instancias));
  });
}
