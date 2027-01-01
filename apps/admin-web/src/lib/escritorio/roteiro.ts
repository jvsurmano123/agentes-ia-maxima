/**
 * Do que o servidor registrou para o que o escritório encena: cada atendimento vira uma lista de passos que
 * só cresce no fim, então quem já encenou até o passo N continua do N + 1 quando chega mais. Puro.
 */
import type { EscritorioAtendimento, EscritorioDado, EscritorioEstado, EscritorioResponse } from "@maxima/shared-types";
import { rotuloFerramenta } from "../deterministic-tools";
import { ID_AUDITOR, ID_MAX } from "./planta";

interface Base {
  chave: string;
  /** Milissegundos desde o início do atendimento. */
  t: number;
}
export type Passo = Base &
  (
    | { tipo: "pedido"; solicitante: string; texto: string }
    | { tipo: "rota"; agenteId: string | null }
    | {
        tipo: "inicio";
        agenteId: string;
        de: string | null;
        texto: string | null;
      }
    | { tipo: "fim"; agenteId: string; de: string; texto: string | null }
    | {
        tipo: "consulta";
        id: string;
        agenteId: string;
        ferramenta: string;
        classe: "deterministica" | "externa";
        dados: EscritorioDado[];
      }
    | {
        tipo: "retorno";
        id: string;
        agenteId: string;
        ferramenta: string;
        classe: "deterministica" | "externa";
        dados: EscritorioDado[];
        erro: boolean;
      }
    | { tipo: "trava"; agenteId: string; motivo: string }
    | { tipo: "auditoria"; agenteId: string; estado: "running" | "done" }
    | { tipo: "aprovacao"; agenteId: string; estado: "running" | "done" }
    | {
        tipo: "resposta";
        agenteId: string;
        texto: string;
        estado: EscritorioEstado;
      }
  );

export function passosDoAtendimento(a: EscritorioAtendimento): Passo[] {
  const passos: Passo[] = [
    {
      chave: `${a.id}:pedido`,
      t: 0,
      tipo: "pedido",
      solicitante: a.solicitante,
      texto: a.pedido,
    },
  ];
  const consultas = new Map<string, Extract<Passo, { tipo: "consulta" }>>();
  const comecaram = new Set<string>();
  // No Playground dá para falar direto com um agente; no WhatsApp quem distribui é sempre o Max.
  const peloMax = a.origem === "whatsapp" || a.eventos.some((e) => e.tipo === "agente" && e.agenteId === ID_MAX);
  let executor = ID_MAX;
  a.eventos.forEach((e, i) => {
    const base = { chave: `${a.id}:${i}`, t: e.t };
    switch (e.tipo) {
      case "rota":
        passos.push({
          ...base,
          tipo: "rota",
          agenteId: e.arquiteto ? "arquiteto-agentes" : (e.especialistaId ?? e.diretorId),
        });
        break;
      case "agente":
        if (e.fase === "fim") {
          if (e.de)
            passos.push({
              ...base,
              tipo: "fim",
              agenteId: e.agenteId,
              de: e.de,
              texto: e.texto,
            });
          break;
        }
        // O mesmo agente pode dar mais de um passo no modelo: sem novo pedido, é continuação.
        if (comecaram.has(e.agenteId) && !e.texto) break;
        comecaram.add(e.agenteId);
        if (e.agenteId !== ID_MAX) executor = e.agenteId;
        passos.push({
          ...base,
          tipo: "inicio",
          agenteId: e.agenteId,
          de: e.de ?? (peloMax && e.agenteId !== ID_MAX ? ID_MAX : null),
          texto: e.texto,
        });
        break;
      case "ferramenta": {
        const consulta = {
          ...base,
          tipo: "consulta" as const,
          id: e.id,
          agenteId: e.agenteId,
          ferramenta: e.ferramenta,
          classe: e.classe,
          dados: e.enviados,
        };
        consultas.set(e.id, consulta);
        passos.push(consulta);
        break;
      }
      case "ferramenta_fim": {
        const c = consultas.get(e.id);
        if (c)
          passos.push({
            ...base,
            tipo: "retorno",
            id: e.id,
            agenteId: c.agenteId,
            ferramenta: c.ferramenta,
            classe: c.classe,
            dados: e.recebidos,
            erro: e.erro,
          });
        break;
      }
      case "trava":
        passos.push({
          ...base,
          tipo: "trava",
          agenteId: e.agenteId,
          motivo: e.motivo,
        });
        break;
      case "etapa":
        if (e.etapa === "auditor")
          passos.push({
            ...base,
            tipo: "auditoria",
            agenteId: executor,
            estado: e.estado,
          });
        else if (e.etapa === "aprovacao_humana")
          passos.push({
            ...base,
            tipo: "aprovacao",
            agenteId: executor,
            estado: e.estado,
          });
        break;
    }
  });
  if (a.estado !== "em_andamento") {
    passos.push({
      chave: `${a.id}:resposta`,
      t: a.duracaoMs ?? passos.at(-1)!.t,
      tipo: "resposta",
      agenteId: a.agenteId ?? ID_MAX,
      texto: a.resposta ?? "",
      estado: a.estado,
    });
  }
  return passos;
}

/** Uma linha do painel: `fala` é o texto que circulou; `dado`, o que entrou ou saiu de uma ferramenta. */
export interface Linha {
  chave: string;
  atendimentoId: string;
  quando: number;
  tipo: "fala" | "dado" | "acao";
  /** Id de agente, ou nome livre quando não é agente (a pessoa, a ferramenta). */
  de: string;
  para: string | null;
  texto: string;
  dados: EscritorioDado[];
  tom: "normal" | "ok" | "atencao" | "erro";
}

export const ROTULO_ESTADO: Record<EscritorioEstado, string> = {
  em_andamento: "Em andamento",
  concluido: "Concluído",
  erro: "Com erro",
  bloqueado: "Barrado por regra",
  aguardando_aprovacao: "Aguardando aprovação",
};

const TOM_ESTADO: Record<EscritorioEstado, Linha["tom"]> = {
  em_andamento: "normal",
  concluido: "ok",
  erro: "erro",
  bloqueado: "atencao",
  aguardando_aprovacao: "atencao",
};

export function linhaDoPasso(p: Passo, a: EscritorioAtendimento): Linha | null {
  const base = {
    chave: p.chave,
    atendimentoId: a.id,
    quando: Date.parse(a.iniciadoEm) + p.t,
    dados: [] as EscritorioDado[],
    tom: "normal" as Linha["tom"],
  };
  switch (p.tipo) {
    case "pedido":
      return {
        ...base,
        tipo: "fala",
        de: p.solicitante,
        para: ID_MAX,
        texto: p.texto || "Mensagem sem texto",
      };
    case "rota":
      return p.agenteId
        ? {
            ...base,
            tipo: "acao",
            de: ID_MAX,
            para: p.agenteId,
            texto: "escolheu quem atende",
          }
        : null;
    case "inicio":
      if (!p.de) return null;
      return p.texto
        ? { ...base, tipo: "fala", de: p.de, para: p.agenteId, texto: p.texto }
        : {
            ...base,
            tipo: "acao",
            de: p.de,
            para: p.agenteId,
            texto: "passou a tarefa",
          };
    case "fim":
      return p.texto
        ? { ...base, tipo: "fala", de: p.agenteId, para: p.de, texto: p.texto }
        : {
            ...base,
            tipo: "acao",
            de: p.agenteId,
            para: p.de,
            texto: "entregou a parte dele",
          };
    case "consulta":
      return {
        ...base,
        tipo: "dado",
        de: p.agenteId,
        para: rotuloFerramenta(p.ferramenta),
        texto: p.classe === "deterministica" ? "pediu um cálculo" : "consultou dados",
        dados: p.dados,
      };
    case "retorno":
      return {
        ...base,
        tipo: "dado",
        de: rotuloFerramenta(p.ferramenta),
        para: p.agenteId,
        texto: p.erro ? "não conseguiu responder" : "devolveu",
        dados: p.dados,
        tom: p.erro ? "erro" : "ok",
      };
    case "trava":
      return {
        ...base,
        tipo: "acao",
        de: p.agenteId,
        para: null,
        texto: `foi barrado por uma regra: ${p.motivo.replace(/_/g, " ")}`,
        tom: "atencao",
      };
    case "auditoria":
      return p.estado === "running"
        ? {
            ...base,
            tipo: "acao",
            de: p.agenteId,
            para: ID_AUDITOR,
            texto: "mandou a resposta para conferência",
          }
        : {
            ...base,
            tipo: "acao",
            de: ID_AUDITOR,
            para: p.agenteId,
            texto: "terminou a conferência",
          };
    case "aprovacao":
      return p.estado === "running"
        ? {
            ...base,
            tipo: "acao",
            de: p.agenteId,
            para: null,
            texto: "aguarda a decisão sobre aprovação",
            tom: "atencao",
          }
        : null;
    case "resposta":
      return {
        ...base,
        tipo: "fala",
        de: ID_MAX,
        para: a.solicitante,
        texto: p.texto || ROTULO_ESTADO[p.estado],
        tom: TOM_ESTADO[p.estado],
      };
  }
}

/** Texto curto que viaja junto com o dado na cena. */
export function resumoDoDado(dados: readonly EscritorioDado[], ferramenta: string): string {
  const primeiro = dados[0];
  const texto = primeiro ? `${nomeDoCampo(primeiro.campo)}: ${primeiro.valor}` : rotuloFerramenta(ferramenta);
  return texto.length > 42 ? `${texto.slice(0, 41)}…` : texto;
}

/** `custoPorArroba` e `custo_por_arroba` viram "custo por arroba". */
export function nomeDoCampo(campo: string): string {
  return campo
    .replace(/([a-zà-ú\d])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .toLowerCase();
}

/**
 * Junta a resposta nova à lista que a tela já tem. O servidor só manda o que mudou: o que não veio fica,
 * menos o que estava em andamento há mais de 10 minutos, que caiu no meio.
 */
export function juntarAtendimentos(atuais: readonly EscritorioAtendimento[], novos: EscritorioResponse): EscritorioAtendimento[] {
  const porId = new Map(atuais.map((a) => [a.id, a]));
  for (const a of novos.atendimentos) porId.set(a.id, a);
  const limite = Date.parse(novos.geradoEm) - 10 * 60_000;
  return [...porId.values()]
    .filter((a) => a.estado !== "em_andamento" || Date.parse(a.iniciadoEm) >= limite)
    .sort((a, b) => Date.parse(a.iniciadoEm) - Date.parse(b.iniciadoEm))
    .slice(-40);
}
