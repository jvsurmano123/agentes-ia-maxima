/**
 * Ações combinadas: código da ação, prova, pedido ao gestor, cobrança e pergunta em aberto na conversa.
 * O plano continua no retrato (`metodologia.ts`), que a versão publicada também lê; o que é novo mora aqui.
 */
import { z } from "zod";

const Uuid = z.string().uuid();
const Instante = z.string().datetime();
const Dia = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use AAAA-MM-DD.");

export interface AcaoRef {
  planoId: string;
  acaoId: string;
}

// ---------------------------------------------------------------------------
// Códigos: `A17` = ação, `P9` = pedido ao gestor. Únicos e estáveis dentro da Organização.
// ---------------------------------------------------------------------------
export const codigoDaAcao = (codigo: number): string => `A${codigo}`;
export const codigoDoPedido = (codigo: number): string => `P${codigo}`;

function lerCodigo(letra: "A" | "P", texto: string): number | null {
  const m = new RegExp(`^${letra}([1-9]\\d{0,8})$`, "i").exec(texto.trim());
  return m ? Number(m[1]) : null;
}
export const lerCodigoDaAcao = (texto: string): number | null => lerCodigo("A", texto);
export const lerCodigoDoPedido = (texto: string): number | null => lerCodigo("P", texto);

// ---------------------------------------------------------------------------
// Prova
// ---------------------------------------------------------------------------
export const TIPOS_PROVA = ["foto", "documento", "audio", "numero", "texto"] as const;
export type TipoProva = (typeof TIPOS_PROVA)[number];

/** `livre` = nada foi combinado; `indefinido` = combinado de um jeito que a regra não reconhece. */
export const TIPOS_PROVA_COMBINADA = [...TIPOS_PROVA, "livre", "indefinido"] as const;
export type TipoProvaCombinada = (typeof TIPOS_PROVA_COMBINADA)[number];

const PALAVRAS_DA_PROVA: ReadonlyArray<readonly [TipoProva, RegExp]> = [
  ["foto", /\b(fotos?|fotografias?|imagem|imagens|print)\b/],
  ["documento", /\b(notas?|documentos?|pdf|recibos?|comprovantes?|planilhas?)\b/],
  ["audio", /\baudios?\b/],
  ["numero", /\b(kg|numeros?|quantidades?|pesos?|contagem|contagens)\b/],
  ["texto", /\b(textos?|relatos?|mensagem|mensagens)\b/],
];

/** Vale a primeira palavra conhecida: "foto da nota" é foto. */
export function tipoProvaCombinada(evidenciaEsperada: string | undefined): TipoProvaCombinada {
  const texto = (evidenciaEsperada ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  if (!texto.trim()) return "livre";
  let achado: { tipo: TipoProva; em: number } | null = null;
  for (const [tipo, palavras] of PALAVRAS_DA_PROVA) {
    // "50kg" também conta como número.
    const em = texto.replace(/(\d)kg/g, "$1 kg").search(palavras);
    if (em >= 0 && (!achado || em < achado.em)) achado = { tipo, em };
  }
  return achado?.tipo ?? "indefinido";
}

export const MotivoDuvidaSchema = z.enum(["tipo_diferente", "tipo_indefinido", "repetida", "anterior", "modelo"]);
export type MotivoDuvida = z.infer<typeof MotivoDuvidaSchema>;

export const AcaoDetalheSchema = z.object({
  id: Uuid,
  organizationId: Uuid,
  planoId: Uuid,
  acaoId: z.string().min(1),
  codigo: z.number().int().positive(),
  tipoProva: z.enum(TIPOS_PROVA_COMBINADA),
  /** Dono confirmado por uma pessoa. Só vale enquanto for o mesmo `usuarioId` do retrato. */
  donoId: Uuid.nullable(),
  donoConfirmadoPor: Uuid.nullable(),
  donoConfirmadoEm: Instante.nullable(),
  criadoEm: Instante,
});
export type AcaoDetalhe = z.infer<typeof AcaoDetalheSchema>;

export const ProvaAcaoSchema = z.object({
  id: Uuid,
  organizationId: Uuid,
  planoId: Uuid,
  acaoId: z.string().min(1),
  usuarioId: Uuid,
  tipo: z.enum(TIPOS_PROVA),
  /** Mensagem original. */
  sessao: z.string().min(1),
  providerMessageId: z.string().min(1),
  mensagemEm: Instante,
  texto: z.string().nullable(),
  sha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
  arquivoChave: z.string().min(1).nullable(),
  /** `pendente` = o arquivo ainda não foi guardado: a prova não conclui a ação. */
  arquivoStatus: z.enum(["sem_arquivo", "pendente", "guardado"]),
  mime: z.string().nullable(),
  bytes: z.number().int().nonnegative().nullable(),
  duvidas: z.array(MotivoDuvidaSchema),
  situacao: z.enum(["em_analise", "aceita", "recusada"]),
  /** Informativo: nada é apagado sozinho, e plano aberto prevalece. */
  guardarAte: Instante,
  criadoEm: Instante,
});
export type ProvaAcao = z.infer<typeof ProvaAcaoSchema>;

export const provaConclui = (p: Pick<ProvaAcao, "situacao" | "arquivoStatus">): boolean =>
  p.situacao === "aceita" && p.arquivoStatus !== "pendente";

// ---------------------------------------------------------------------------
// Pedido ao gestor
// ---------------------------------------------------------------------------
export const TIPOS_PEDIDO_ACAO = ["prazo", "passar", "prova"] as const;
export type TipoPedidoAcao = (typeof TIPOS_PEDIDO_ACAO)[number];

/** `caiu` = perdeu o sentido (a ação mudou, venceu ou outro pedido tomou o lugar). */
export const STATUS_PEDIDO_ACAO = ["aberto", "aceito", "recusado", "caiu"] as const;
export type StatusPedidoAcao = (typeof STATUS_PEDIDO_ACAO)[number];

export const PedidoAcaoSchema = z.object({
  id: Uuid,
  organizationId: Uuid,
  codigo: z.number().int().positive(),
  tipo: z.enum(TIPOS_PEDIDO_ACAO),
  planoId: Uuid,
  acaoId: z.string().min(1),
  solicitanteId: Uuid,
  /** `null` = a pessoa não tem gestor cadastrado: exceção da equipe Máxima. */
  gestorId: Uuid.nullable(),
  /** O que foi pedido: prazo → `quando`; passar → `paraUsuarioId`; prova → `provaId`. */
  valor: z.object({ quando: Dia.optional(), paraUsuarioId: Uuid.optional(), provaId: Uuid.optional() }),
  /** Prazo da ação na hora do pedido: se mudar, o pedido de prazo cai. */
  prazoBase: Dia,
  status: z.enum(STATUS_PEDIDO_ACAO),
  /** Até quando a escalada da cobrança espera a resposta (1 dia útil). */
  suspendeAte: Instante.nullable(),
  decididoPor: Uuid.nullable(),
  decididoEm: Instante.nullable(),
  motivo: z.string().max(400).nullable(),
  criadoEm: Instante,
});
export type PedidoAcao = z.infer<typeof PedidoAcaoSchema>;

/** Pedido em análise segura a escalada desta ação até `suspendeAte`; o lembrete à própria pessoa continua. */
export function escaladaSuspensa(pedidos: readonly PedidoAcao[], ref: AcaoRef, agora: Date): boolean {
  return pedidos.some(
    (p) =>
      p.planoId === ref.planoId &&
      p.acaoId === ref.acaoId &&
      p.status === "aberto" &&
      p.suspendeAte !== null &&
      Date.parse(p.suspendeAte) > agora.getTime(),
  );
}

// ---------------------------------------------------------------------------
// Cobrança
// ---------------------------------------------------------------------------
/** Só `aceita` conta como cobrança feita. `aguardando` = reservada, adiada ou ainda sem resposta do envio. */
export const RESULTADOS_COBRANCA = ["aguardando", "aceita", "incerta", "falhou", "bloqueada"] as const;
export type ResultadoCobrancaAcao = (typeof RESULTADOS_COBRANCA)[number];

export const CobrancaAcaoSchema = z.object({
  id: Uuid,
  organizationId: Uuid,
  planoId: Uuid,
  acaoId: z.string().min(1),
  destinatarioId: Uuid,
  escalada: z.boolean(),
  /** Data local da Organização. */
  diaLocal: Dia,
  em: Instante,
  /** Envio do porteiro, onde ficam entrega e leitura. */
  envioId: Uuid.nullable(),
  resultado: z.enum(RESULTADOS_COBRANCA),
  respondidaEm: Instante.nullable(),
  respostaMessageId: z.string().min(1).nullable(),
  criadoEm: Instante,
});
export type CobrancaAcao = z.infer<typeof CobrancaAcaoSchema>;

// ---------------------------------------------------------------------------
// Pergunta em aberto na conversa
// ---------------------------------------------------------------------------
export const TIPOS_INTERACAO = ["escolher_acao", "aguardar_prova", "confirmar_prova", "aviso"] as const;
export type TipoInteracao = (typeof TIPOS_INTERACAO)[number];

export const InteracaoPendenteSchema = z.object({
  id: Uuid,
  organizationId: Uuid,
  usuarioId: Uuid,
  sessao: z.string().min(1),
  tipo: z.enum(TIPOS_INTERACAO),
  contexto: z.record(z.string(), z.unknown()),
  status: z.enum(["aberta", "confirmada", "descartada", "expirada", "substituida"]),
  expiraEm: Instante,
  /** Mensagem que abriu a pergunta: reenviada, não abre outra. */
  mensagemOrigem: z.string().min(1).nullable(),
  fechadaEm: Instante.nullable(),
  criadoEm: Instante,
});
export type InteracaoPendente = z.infer<typeof InteracaoPendenteSchema>;

// ---------------------------------------------------------------------------
// Dia local e dia útil
// ---------------------------------------------------------------------------
/** Data local (AAAA-MM-DD) no fuso da Organização. */
export function hojeNoFuso(agora: Date, timeZone = "America/Sao_Paulo"): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(agora);
  } catch {
    return agora.toISOString().slice(0, 10);
  }
}

/** Diferença, em ms, entre o relógio local do fuso e o UTC naquele instante. */
function deslocamento(em: Date, timeZone: string): number {
  const partes = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(em);
  const n = (tipo: string) => Number(partes.find((p) => p.type === tipo)!.value);
  return Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second")) - Math.floor(em.getTime() / 1000) * 1000;
}

/** A mesma hora local do próximo dia de segunda a sexta. Feriado não é conhecido. */
export function mesmaHoraNoProximoDiaUtil(agora: Date, timeZone: string): Date {
  const base = deslocamento(agora, timeZone);
  let local = agora.getTime() + base;
  do local += 86_400_000;
  while ([0, 6].includes(new Date(local).getUTCDay()));
  return new Date(local - deslocamento(new Date(local - base), timeZone));
}
