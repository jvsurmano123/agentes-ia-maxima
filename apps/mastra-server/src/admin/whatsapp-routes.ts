/**
 * Admin do Número da Máxima e dos Grupos de Área (ADR-0015).
 *
 * Leitura: qualquer operador do Admin. Escrita: o Nível 4 da Máxima faz tudo; o CLC configura os
 * grupos, os membros e o kit das Organizações da Carteira dele (os grupos da Máxima ficam com o
 * Nível 4). Falhas do provedor de WhatsApp respondem 502 com a mensagem.
 */
import type { Context, Hono } from "hono";
import { waitUntil } from "@vercel/functions";
import { GovernanceError, isUuid } from "@maxima/governance-db";
import {
  AtualizarGrupoAreaRequestSchema,
  AtualizarMembrosRequestSchema,
  CriarKitRequestSchema,
  GrupoAreaConfigRequestSchema,
  PerfilNumeroRequestSchema,
  RemoverDosGruposRequestSchema,
  SESSAO_NUMERO_MAXIMA,
  type PermissoesWhatsapp,
} from "@maxima/shared-types";
import type { z } from "zod";
import { redactSecrets } from "../env.js";
import type { MaximaRuntime } from "../runtime.js";
import {
  areasDaOrganizacao,
  atualizarGrupo,
  atualizarMembros,
  atualizarPerfilDoNumero,
  avancarKit,
  configurarGrupo,
  criarKit,
  detalheDoGrupo,
  ErroGatewayWhatsapp,
  gruposDaOrganizacao,
  gruposDaPessoa,
  linkDeConvite,
  mensagemSegura,
  numeroAtual,
  paraKit,
  removerDosGrupos,
  sincronizarGrupo,
  sugerirKit,
  tirarConfiguracao,
  visaoDoNumero,
  visaoGeral,
  type WhatsappAdminDeps,
} from "../whatsapp/admin.js";

type BodyReader = <T extends z.ZodType>(c: Context, schema: T) => Promise<z.infer<T>>;

export interface WhatsappRoutesOptions {
  /** Operador logado (`x-operator-id`), lido pelo app. */
  operadorDe: (c: Context) => string | null;
  now?: () => Date;
  /** Trabalho em segundo plano (criação do kit): `waitUntil` na Vercel; nos testes, aguardável. */
  emSegundoPlano?: (trabalho: Promise<unknown>) => void;
  /** Espera entre os grupos do kit (testes usam 0). */
  intervaloKitMs?: number;
}

interface Operador {
  permissoes: PermissoesWhatsapp;
  /** Nome gravado em "configurado por" e na auditoria. */
  ator: string;
  usuarioId: string | null;
  internaId: string | null;
}

/** Parâmetro da rota (handlers embrulhados perdem o tipo do caminho). */
function param(c: Context, nome: string): string {
  const valor = c.req.param(nome);
  if (!valor) throw new GovernanceError("ENTRADA_INVALIDA", `Parâmetro ${nome} ausente.`);
  return valor;
}

function emSegundoPlanoPadrao(trabalho: Promise<unknown>): void {
  try {
    waitUntil(trabalho);
  } catch {
    // Fora da Vercel (Node local, testes): segue sem derrubar a resposta.
    void trabalho;
  }
}

export function registerWhatsappRoutes(admin: Hono, runtime: MaximaRuntime, body: BodyReader, options: WhatsappRoutesOptions): void {
  const { store } = runtime;
  const now = options.now ?? (() => new Date());
  const deps: WhatsappAdminDeps = {
    store,
    driver: runtime.driver,
    catalogo: (organizationId) => runtime.agentManager.getCatalog(organizationId),
    now,
    logoUrl: runtime.config.whatsapp.logoUrl ?? null,
    ...(options.intervaloKitMs !== undefined ? { intervaloKitMs: options.intervaloKitMs } : {}),
  };
  const emSegundoPlano = options.emSegundoPlano ?? emSegundoPlanoPadrao;
  /** Na Vercel a função vive até 60 s: cada execução cria o que couber e as consultas seguem o resto. */
  const orcamentoKitMs = runtime.config.whatsapp.isVercel ? 40_000 : 10 * 60_000;
  const gatewayReal = runtime.driver.driverKind === "evolution" || runtime.driver.driverKind === "waha";

  async function operadorDe(c: Context): Promise<Operador> {
    const operador = await runtime.agentManager.resolverOperador(options.operadorDe(c));
    const interna = (await store.listAllOrganizacoes()).find((o) => o.tipo === "interna") ?? null;
    const internaId = interna?.id ?? null;
    if (operador.tipo === "dev") {
      return {
        permissoes: { gerenciarNumero: true, todasOrganizacoes: true, organizacoes: [] },
        ator: "Operador local (desenvolvimento)",
        usuarioId: null,
        internaId,
      };
    }
    if (operador.nivelInterno >= 4) {
      return {
        permissoes: { gerenciarNumero: true, todasOrganizacoes: true, organizacoes: [] },
        ator: operador.nome,
        usuarioId: operador.ref.userId,
        internaId,
      };
    }
    const carteira = await store.listCarteiraDoUsuario(operador.ref.organizationId, operador.ref.userId).catch(() => []);
    return {
      permissoes: {
        gerenciarNumero: false,
        todasOrganizacoes: false,
        organizacoes: [...new Set(carteira.map((c) => c.targetOrganizationId))].filter((id) => id !== internaId),
      },
      ator: operador.nome,
      usuarioId: operador.ref.userId,
      internaId,
    };
  }

  function exigirGestao(op: Operador, organizationId: string): void {
    if (op.permissoes.todasOrganizacoes) return;
    if (organizationId === op.internaId) {
      throw new GovernanceError("NIVEL_INSUFICIENTE", "Os grupos da Máxima são configurados pelo Nível 4 da Máxima.");
    }
    if (!op.permissoes.organizacoes.includes(organizationId)) {
      throw new GovernanceError(
        "NIVEL_INSUFICIENTE",
        "Configurar os grupos desta Organização exige o Nível 4 da Máxima ou a Organização na sua Carteira (CLC).",
      );
    }
  }

  function exigirGestaoDoNumero(op: Operador): void {
    if (!op.permissoes.gerenciarNumero) {
      throw new GovernanceError("NIVEL_INSUFICIENTE", "O Número da Máxima é gerenciado pelo Nível 4 da Máxima.");
    }
  }

  /** Falha do provedor de WhatsApp vira 502 com a mensagem (mesmo formato das rotas de sessão). */
  const comGateway =
    (handler: (c: Context) => Promise<Response>) =>
    async (c: Context): Promise<Response> => {
      try {
        return await handler(c);
      } catch (error) {
        if (error instanceof ErroGatewayWhatsapp) return c.json({ error: "GATEWAY_WHATSAPP_ERRO", mensagem: error.message }, 502);
        throw error;
      }
    };

  function avancarEmSegundoPlano(organizationId: string, kitId: string, orcamentoMs: number): void {
    emSegundoPlano(
      avancarKit(deps, organizationId, kitId, { orcamentoMs }).catch((error) => {
        console.warn(`[whatsapp] falha ao criar os grupos do kit ${kitId}:`, mensagemSegura(error));
      }),
    );
  }

  /** Kit parado (intervalo vencido e sem reserva válida) volta a andar. */
  function kitPodeAndar(kit: { status: string; proximoEm: string | null; processandoAte?: string | null }): boolean {
    if (kit.status !== "em_andamento") return false;
    const agora = now().getTime();
    if (kit.proximoEm && Date.parse(kit.proximoEm) > agora) return false;
    return !(kit.processandoAte && Date.parse(kit.processandoAte) > agora);
  }

  // -------------------------------------------------------------------------
  // Número da Máxima
  // -------------------------------------------------------------------------
  admin.get("/whatsapp/visao-geral", async (c) => {
    const op = await operadorDe(c);
    const visao = await visaoGeral(deps, op.permissoes);
    for (const kit of visao.kitsEmAndamento) {
      if (kitPodeAndar(kit)) avancarEmSegundoPlano(kit.organizationId, kit.id, 0);
    }
    return c.json(visao);
  });

  admin.get("/whatsapp/numero", async (c) => c.json((await numeroAtual(deps, { sincronizar: true })).numero));

  admin.put(
    "/whatsapp/numero/perfil",
    comGateway(async (c) => {
      const op = await operadorDe(c);
      exigirGestaoDoNumero(op);
      const input = await body(c, PerfilNumeroRequestSchema);
      return c.json(await atualizarPerfilDoNumero(deps, input));
    }),
  );

  /** Registra a sessão `maxima` na Organização interna e prepara a instância no provedor. */
  admin.post("/whatsapp/numero/registrar", async (c) => {
    const op = await operadorDe(c);
    exigirGestaoDoNumero(op);
    if (!op.internaId) {
      throw new GovernanceError("NAO_ENCONTRADO", "Cadastre a Organização interna (Máxima) antes de registrar o número.");
    }
    const existente = await store.findSessaoWahaByName(SESSAO_NUMERO_MAXIMA);
    if (existente && existente.organizationId !== op.internaId) {
      throw new GovernanceError("CONFLITO", `A sessão "${SESSAO_NUMERO_MAXIMA}" já está registrada em outra Organização.`);
    }
    const driverKind = runtime.driver.driverKind === "waha" ? "waha" : "evolution";
    let sessao =
      existente ??
      (await store.registrarSessaoWaha(op.internaId, { sessionName: SESSAO_NUMERO_MAXIMA, riskProfile: "internal", driver: driverKind }));
    runtime.registerWhatsappSession(sessao.sessionName, sessao.riskProfile);
    if (gatewayReal) {
      try {
        const iniciada = await runtime.channel.ensureSession(sessao.sessionName, {
          ...(runtime.config.whatsapp.webhookPublicUrl ? { webhookUrl: runtime.config.whatsapp.webhookPublicUrl } : {}),
          ...(runtime.config.whatsapp.webhookSecret ? { webhookSecret: runtime.config.whatsapp.webhookSecret } : {}),
        });
        const status = iniciada.status === "UNKNOWN" ? "STARTING" : iniciada.status;
        sessao =
          (await store.atualizarStatusSessaoWaha(sessao.sessionName, status, now(), {
            driver: driverKind,
            ...(iniciada.phoneNumber !== undefined ? { phoneNumber: iniciada.phoneNumber } : {}),
            ...(iniciada.pushName !== undefined ? { pushName: iniciada.pushName } : {}),
            lastError: null,
          })) ?? sessao;
      } catch (error) {
        const detalhe = redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 480);
        sessao =
          (await store
            .atualizarStatusSessaoWaha(sessao.sessionName, "FAILED", now(), { driver: driverKind, lastError: detalhe })
            .catch(() => null)) ?? sessao;
      }
    }
    if (!existente) {
      await store
        .appendAuditLog(op.internaId, {
          correlationId: `whatsapp:numero:${sessao.sessionName}`,
          eventType: "whatsapp.numero_registrado",
          payload: { sessionName: sessao.sessionName, por: op.ator },
        })
        .catch(() => undefined);
    }
    return c.json(visaoDoNumero(sessao, runtime.driver.driverKind), existente ? 200 : 201);
  });

  // -------------------------------------------------------------------------
  // Grupos de Área
  // -------------------------------------------------------------------------
  admin.put(
    "/whatsapp/grupos/:wahaGroupId",
    comGateway(async (c) => {
      const input = await body(c, GrupoAreaConfigRequestSchema);
      const op = await operadorDe(c);
      exigirGestao(op, input.organizationId);
      return c.json(await configurarGrupo(deps, param(c, "wahaGroupId"), input, op.ator));
    }),
  );

  admin.get("/organizacoes/:orgId/whatsapp/grupos", async (c) =>
    c.json({ grupos: await gruposDaOrganizacao(deps, c.req.param("orgId")) }),
  );

  admin.get("/organizacoes/:orgId/whatsapp/areas", async (c) => {
    const orgId = c.req.param("orgId");
    if (!(await store.getOrganizacao(orgId))) throw new GovernanceError("NAO_ENCONTRADO", "Organização não encontrada.");
    return c.json({ areas: await areasDaOrganizacao(deps, orgId) });
  });

  admin.get("/organizacoes/:orgId/whatsapp/grupos/:grupoId", async (c) =>
    c.json(await detalheDoGrupo(deps, c.req.param("orgId"), c.req.param("grupoId"))),
  );

  admin.post(
    "/organizacoes/:orgId/whatsapp/grupos/:grupoId/sincronizar",
    comGateway(async (c) => c.json(await sincronizarGrupo(deps, param(c, "orgId"), param(c, "grupoId")))),
  );

  admin.patch("/organizacoes/:orgId/whatsapp/grupos/:grupoId", async (c) => {
    const orgId = c.req.param("orgId");
    const input = await body(c, AtualizarGrupoAreaRequestSchema);
    const op = await operadorDe(c);
    exigirGestao(op, orgId);
    return c.json(await atualizarGrupo(deps, orgId, c.req.param("grupoId"), input, op.ator));
  });

  admin.delete("/organizacoes/:orgId/whatsapp/grupos/:grupoId", async (c) => {
    const orgId = c.req.param("orgId");
    const op = await operadorDe(c);
    exigirGestao(op, orgId);
    await tirarConfiguracao(deps, orgId, c.req.param("grupoId"), op.ator);
    return c.json({ ok: true });
  });

  admin.post(
    "/organizacoes/:orgId/whatsapp/grupos/:grupoId/membros",
    comGateway(async (c) => {
      const orgId = param(c, "orgId");
      const input = await body(c, AtualizarMembrosRequestSchema);
      const op = await operadorDe(c);
      exigirGestao(op, orgId);
      return c.json(await atualizarMembros(deps, orgId, param(c, "grupoId"), input, op.ator));
    }),
  );

  admin.get(
    "/organizacoes/:orgId/whatsapp/grupos/:grupoId/convite",
    comGateway(async (c) => {
      const orgId = param(c, "orgId");
      const op = await operadorDe(c);
      exigirGestao(op, orgId);
      return c.json({ conviteUrl: await linkDeConvite(deps, orgId, param(c, "grupoId")) });
    }),
  );

  // -------------------------------------------------------------------------
  // Kit sugerido
  // -------------------------------------------------------------------------
  admin.get("/organizacoes/:orgId/whatsapp/kit/sugestao", async (c) => {
    const orgId = c.req.param("orgId");
    const unidadeId = c.req.query("unidadeId")?.trim() || null;
    if (unidadeId && !isUuid(unidadeId)) throw new GovernanceError("ENTRADA_INVALIDA", "unidadeId inválido.");
    const op = await operadorDe(c);
    exigirGestao(op, orgId);
    return c.json(await sugerirKit(deps, orgId, unidadeId, op.usuarioId));
  });

  admin.post("/organizacoes/:orgId/whatsapp/kits", async (c) => {
    const orgId = c.req.param("orgId");
    const input = await body(c, CriarKitRequestSchema);
    const op = await operadorDe(c);
    exigirGestao(op, orgId);
    const kit = await criarKit(deps, orgId, input, op.ator);
    avancarEmSegundoPlano(orgId, kit.id, orcamentoKitMs);
    return c.json(paraKit(kit), 201);
  });

  admin.get("/organizacoes/:orgId/whatsapp/kits/:kitId", async (c) => {
    const orgId = c.req.param("orgId");
    const kitId = c.req.param("kitId");
    if (!isUuid(kitId)) throw new GovernanceError("ENTRADA_INVALIDA", "kitId inválido.");
    const kit = await store.getKitWhatsapp(orgId, kitId);
    if (!kit) throw new GovernanceError("NAO_ENCONTRADO", "Kit não encontrado nesta Organização.");
    // Cada consulta também faz o kit andar (a função da Vercel não fica viva entre os grupos).
    if (kitPodeAndar(kit)) avancarEmSegundoPlano(orgId, kitId, 0);
    return c.json(paraKit(kit));
  });

  // -------------------------------------------------------------------------
  // Pessoa desativada: sair dos grupos
  // -------------------------------------------------------------------------
  admin.get("/organizacoes/:orgId/usuarios/:usuarioId/grupos-whatsapp", async (c) => {
    const usuario = await store.getUsuario(c.req.param("orgId"), c.req.param("usuarioId"));
    if (!usuario) throw new GovernanceError("NAO_ENCONTRADO", "Usuário não encontrado nesta Organização.");
    return c.json({ grupos: await gruposDaPessoa(deps, usuario) });
  });

  admin.post("/organizacoes/:orgId/usuarios/:usuarioId/remover-dos-grupos", async (c) => {
    const input = await body(c, RemoverDosGruposRequestSchema);
    const op = await operadorDe(c);
    for (const alvo of input.grupos) exigirGestao(op, alvo.organizationId);
    const usuario = await store.getUsuario(c.req.param("orgId"), c.req.param("usuarioId"));
    if (!usuario) throw new GovernanceError("NAO_ENCONTRADO", "Usuário não encontrado nesta Organização.");
    return c.json(await removerDosGrupos(deps, usuario, input.grupos, op.ator));
  });
}
