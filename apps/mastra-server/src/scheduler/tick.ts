/**
 * `GET /internal/agendador/tick` (ADR-0024): o relógio externo chama esta rota a cada 15 min. Ela
 * autentica, pergunta ao banco se há rotina para agora e só então sobe o runtime. Responde e registra
 * apenas contagens. Chamadas repetidas ou simultâneas são seguras: quem decide é a reserva no banco.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import type { GovernanceStore } from "@maxima/governance-db";
import type { MaximaServerConfig } from "../config.js";
import { erroSeguro, levantarDevidas, type CronDispatcherOptions, type CronJobResult } from "./cron-dispatcher.js";
import { modoEfetivo } from "./modo-envio.js";

export const ROTA_TICK = "/internal/agendador/tick";
/** Segredo curto é tratado como ausente. */
const TAMANHO_MINIMO_DO_SEGREDO = 16;

export interface TickDeps {
  /** `CRON_SECRET`. Conferido antes de tudo: pedido sem o segredo não lê configuração nem banco. */
  segredo: () => string | undefined;
  config: () => Pick<MaximaServerConfig, "rotinasModo" | "databaseUrl" | "encryptionKey">;
  store: (config: ReturnType<TickDeps["config"]>) => GovernanceStore;
  /** Só é chamado quando há rotina para agora. */
  runtime: () => Promise<{ cron: { tick(at?: Date, jaPassouMs?: number): Promise<CronJobResult[]> } }>;
  now?: () => Date;
  log?: (linha: string) => void;
}

const resumo = (valor: string) => createHash("sha256").update(valor).digest();

/** Tempo constante: compara os resumos, que têm sempre o mesmo tamanho. */
function autorizado(request: Request, segredo: string): boolean {
  return timingSafeEqual(resumo(request.headers.get("authorization") ?? ""), resumo(`Bearer ${segredo}`));
}

const responder = (status: number, corpo: Record<string, unknown>) =>
  Response.json(corpo, { status, headers: { "cache-control": "no-store" } });

export function criarTickHandler(deps: TickDeps): (request: Request) => Promise<Response> {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? ((linha: string) => console.log(linha));
  let primeiraChamada = true;
  return async (request) => {
    const inicio = performance.now();
    const instanciaNova = primeiraChamada;
    primeiraChamada = false;
    const registrar = (dados: Record<string, unknown>) =>
      log(`[agendador] ${JSON.stringify({ ...dados, instanciaNova, duracaoMs: Math.round(performance.now() - inicio) })}`);
    try {
      const segredo = deps.segredo()?.trim() ?? "";
      if (segredo.length < TAMANHO_MINIMO_DO_SEGREDO) return responder(503, { erro: "Agendador não configurado." });
      if (!autorizado(request, segredo)) return responder(401, { erro: "Não autorizado." });
      const config = deps.config();
      let erros = 0;
      const onError: CronDispatcherOptions["onError"] = (error, onde) => {
        erros += 1;
        log(`[agendador] ${JSON.stringify({ ...onde, erro: erroSeguro(error) })}`);
      };
      // Mexe no banco em todo ciclo, com ou sem rotina: sem uso, o plano gratuito do Supabase pausa o projeto.
      const pingar = async (store: GovernanceStore, organizationId: string | undefined) => {
        if (organizationId) await store.pingBanco(organizationId).catch((e: unknown) => onError(e, { organizationId }));
      };
      if (config.rotinasModo === "desligado") {
        // Nada sai, mas "Executar agora" continua valendo: a execução que caiu no meio precisa aparecer.
        // Desligado responde 200 mesmo sem banco: não há mensagem esperando por ele.
        try {
          const store = deps.store(config);
          const organizacoes = await store.listAllOrganizacoes();
          await pingar(store, organizacoes[0]?.id);
          for (const { id } of organizacoes) {
            await store.interromperExecucoesVencidas(id, now()).catch((e: unknown) => onError(e, { organizationId: id }));
          }
        } catch (error) {
          onError(error, {});
        }
        registrar({ modo: "desligado", devidas: 0, falhas: erros });
        return responder(200, { ok: erros === 0, modo: "desligado", devidas: 0, executadas: 0, falhas: erros });
      }
      const store = deps.store(config);
      const organizacoes = await store.listAllOrganizacoes();
      await pingar(store, organizacoes[0]?.id);
      const devidas = await levantarDevidas(
        // Sem porteiro aqui: basta saber se há algo a fazer. Quem decide o modo de cada envio é o runtime.
        { store, onError, modoEnvio: (a) => modoEfetivo({ geral: config.rotinasModo, rotina: a.modoEnvio, porteiroAplicando: false }) },
        organizacoes.map((o) => o.id),
        now,
      );
      const { cron } = devidas.length > 0 ? await deps.runtime() : { cron: null };
      const resultados = cron ? await cron.tick(undefined, performance.now() - inicio) : [];
      const contagens = {
        modo: config.rotinasModo,
        devidas: devidas.length,
        executadas: resultados.filter((r) => r.ok).length,
        falhas: resultados.filter((r) => !r.ok).length + erros,
      };
      registrar(contagens);
      return responder(200, { ok: contagens.falhas === 0, ...contagens });
    } catch (error) {
      registrar({ erro: erroSeguro(error) });
      return responder(500, { erro: "O ciclo do agendador falhou." });
    }
  };
}
