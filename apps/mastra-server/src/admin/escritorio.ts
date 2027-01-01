/**
 * Escritório 3D: traduz o que o runtime gravou (eventos do Playground e do WhatsApp) para o formato
 * enxuto da tela. Aqui nada é inventado: só se corta, mascara contato e descarta o que é segredo.
 */
import type { AtendimentoWhatsappRecord } from "@maxima/governance-db";
import {
  type EscritorioAtendimento,
  type EscritorioDado,
  type EscritorioEstado,
  type EscritorioEvento,
  mascararTexto,
  type PlaygroundEventoGravado,
  type PlaygroundTurnoSalvo,
} from "@maxima/shared-types";

const MAX_DADOS = 6;
const MAX_VALOR = 80;
const MAX_TEXTO = 400;
const MAX_EVENTOS = 120;
const CAMPO_SECRETO = /token|secret|senha|password|api_?key|chave|authorization|credencia|cookie|cpf|cnpj/i;
const SO_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function cortar(texto: string, max: number): string {
  const limpo = mascararTexto(texto).replace(/\s+/g, " ").trim();
  return limpo.length > max ? `${limpo.slice(0, max - 1)}…` : limpo;
}

/** Campos legíveis do que entrou ou saiu de uma ferramenta: um nível de profundidade, listas viram contagem. */
export function resumirDados(valor: unknown): EscritorioDado[] {
  if (valor === null || valor === undefined) return [];
  if (Array.isArray(valor)) return [{ campo: "itens", valor: String(valor.length) }];
  if (typeof valor !== "object") return [{ campo: "valor", valor: cortar(String(valor), MAX_VALOR) }];
  const dados: EscritorioDado[] = [];
  const visitar = (objeto: Record<string, unknown>, profundidade: number) => {
    for (const [campo, v] of Object.entries(objeto)) {
      if (dados.length >= MAX_DADOS) return;
      if (v === null || v === undefined || v === "" || CAMPO_SECRETO.test(campo)) continue;
      if (Array.isArray(v))
        dados.push({
          campo: cortar(campo, 40),
          valor: v.length === 1 ? "1 item" : `${v.length} itens`,
        });
      else if (typeof v === "object") {
        if (profundidade === 0) visitar(v as Record<string, unknown>, 1);
      } else if (!SO_ID.test(String(v)))
        dados.push({
          campo: cortar(campo, 40),
          valor: cortar(String(v), MAX_VALOR),
        });
    }
  };
  visitar(valor as Record<string, unknown>, 0);
  return dados;
}

/** A ferramenta respondeu, mas com recusa ou falha (o agente recebe o aviso como saída comum). */
function saidaComFalha(saida: unknown): boolean {
  const status = (saida as { status?: unknown } | null | undefined)?.status;
  return typeof status === "string" && /^(ERRO|FALHA|FERRAMENTA_NAO)/i.test(status);
}

export function compactarEventos(gravados: readonly PlaygroundEventoGravado[]): EscritorioEvento[] {
  const eventos: EscritorioEvento[] = [];
  for (const { t, evento: e } of gravados) {
    if (eventos.length >= MAX_EVENTOS) break;
    switch (e.type) {
      case "routing":
        eventos.push({
          t,
          tipo: "rota",
          diretorId: e.routing.directorId,
          especialistaId: e.routing.specialistId,
          arquiteto: e.routing.architect,
        });
        break;
      case "agent": {
        const texto = e.fase === "fim" ? e.resposta : e.mensagem;
        eventos.push({
          t,
          tipo: "agente",
          agenteId: e.agentId,
          fase: e.fase ?? "inicio",
          de: e.de ?? null,
          texto: texto ? cortar(texto, MAX_TEXTO) : null,
        });
        break;
      }
      case "tool-start":
        eventos.push({
          t,
          tipo: "ferramenta",
          id: e.id,
          agenteId: e.agentId,
          ferramenta: e.toolId,
          classe: e.kind,
          enviados: resumirDados(e.input),
        });
        break;
      case "tool-end":
        eventos.push({
          t,
          tipo: "ferramenta_fim",
          id: e.id,
          erro: e.error !== undefined || saidaComFalha(e.output),
          recebidos: resumirDados(e.output),
          duracaoMs: e.durationMs,
        });
        break;
      case "guardrail":
        eventos.push({
          t,
          tipo: "trava",
          agenteId: e.agentId,
          motivo: cortar(e.motivo, 120),
        });
        break;
      case "stage":
        eventos.push({ t, tipo: "etapa", etapa: e.stage, estado: e.state });
        break;
      default:
        break;
    }
  }
  return eventos;
}

/**
 * Versão leve dos eventos para gravar durante o atendimento: só o que o Escritório mostra, sem as saídas
 * completas das ferramentas, que podem ser grandes e já vão inteiras na resposta.
 */
export function enxugarParaAndamento(gravados: readonly PlaygroundEventoGravado[]): PlaygroundEventoGravado[] {
  return gravados.flatMap(({ t, evento: e }): PlaygroundEventoGravado[] => {
    const objeto = (v: unknown) => Object.fromEntries(resumirDados(v).map((d) => [d.campo, d.valor]));
    if (e.type === "tool-start") return [{ t, evento: { ...e, input: objeto(e.input) } }];
    if (e.type === "tool-end") {
      const falhou = e.error !== undefined || saidaComFalha(e.output);
      return [
        {
          t,
          evento: {
            type: "tool-end",
            id: e.id,
            durationMs: e.durationMs,
            output: objeto(e.output),
            ...(falhou ? { error: "falhou" } : {}),
          },
        },
      ];
    }
    return e.type === "routing" || e.type === "agent" || e.type === "guardrail" || e.type === "stage" ? [{ t, evento: e }] : [];
  });
}

export function estadoDoAtendimento(status: string | null): EscritorioEstado {
  switch (status) {
    case null:
      return "em_andamento";
    case "erro":
      return "erro";
    case "aguardando_aprovacao":
      return "aguardando_aprovacao";
    case "negado":
    case "bloqueado":
    case "nao_autorizado":
      return "bloqueado";
    default:
      return "concluido";
  }
}

export function atendimentoDoWhatsapp(a: AtendimentoWhatsappRecord): EscritorioAtendimento {
  const respondido = a.resposta !== null;
  return {
    id: a.correlationId,
    origem: "whatsapp",
    canal: a.canal,
    solicitante: cortar(a.solicitante ?? "", 60) || "Pessoa no grupo",
    pedido: cortar(a.pedido, MAX_TEXTO),
    resposta: respondido ? cortar(a.resposta!, MAX_TEXTO) : null,
    estado: respondido ? estadoDoAtendimento(a.statusExecucao ?? "respondido") : "em_andamento",
    iniciadoEm: new Date(Date.parse(a.em) - (respondido ? (a.latenciaMs ?? 0) : 0)).toISOString(),
    duracaoMs: respondido ? a.latenciaMs : null,
    agenteId: a.agenteId,
    eventos: compactarEventos(a.eventos),
  };
}

export function atendimentoDoPlayground(t: PlaygroundTurnoSalvo): EscritorioAtendimento {
  return {
    id: t.id,
    origem: "playground",
    canal: t.canal,
    solicitante: cortar(t.personaNome, 60),
    pedido: cortar(t.texto, MAX_TEXTO),
    resposta: t.resposta ? cortar(t.resposta.resposta, MAX_TEXTO) : null,
    estado: t.resposta ? estadoDoAtendimento(t.resposta.status) : "erro",
    iniciadoEm: t.enviadoEm,
    duracaoMs: t.duracaoMs,
    agenteId: t.resposta?.trail.at(-1) ?? null,
    eventos: compactarEventos(t.eventos),
  };
}
