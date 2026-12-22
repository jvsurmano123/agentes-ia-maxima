import { readdirSync, readFileSync } from "node:fs";
import { ehChatDeGrupo } from "@maxima/shared-types";
import { expect, it } from "vitest";
import { CLASSES_DE_ENVIO, HORARIO_PADRAO, LIMITE_TEXTO_CANAL } from "../porteiro/contrato.js";
import type { ContextoDeEnvio, PedidoDeEnvio } from "../porteiro/contrato.js";
import { decidirEnvio, prioridadeNaFila } from "../porteiro/decidir.js";

type Contexto = Partial<ContextoDeEnvio>;
const ID = "3f0c6a52-8d1e-4b7a-9c55-0a1b2c3d4e5f";
const em = (iso: string) => new Date(iso);
const MEIO_DIA = "2026-12-21T15:00Z"; // 12:00 em Brasília
const PESSOA = { tipo: "pessoa", ativo: true, temNumero: true, nivel: 2 } as const;
const PEDIDO: PedidoDeEnvio = {
  organizationId: ID, classe: "rotina", destino: { tipo: "pessoa", usuarioId: ID }, conteudo: { texto: "Bom dia" },
  sensivel: false, nivelMinimo: 2, chaveIdempotencia: "k1", origem: "rotina:1", correlationId: "c1",
};
const CONTEXTO: ContextoDeEnvio = {
  operadorAutenticado: false, registroAnterior: null, destino: PESSOA, chatEhGrupo: false, preferencia: null,
  horario: HORARIO_PADRAO, enviosNaUltimaHora: 0,
};
const decidir = (p: object, c: Contexto, agora = MEIO_DIA) => decidirEnvio({ ...PEDIDO, ...p }, { ...CONTEXTO, ...c }, em(agora));

const ENVIAR = { tipo: "enviar" };
const DUPLICADO = { tipo: "duplicado", decisaoOriginalId: "r1" };
const bloqueio = (motivo: string) => ({ tipo: "bloquear", motivo });
const adiado = (motivo: string, ate: string) => ({ tipo: "adiar", motivo, ate: em(ate) });
const grupo = { tipo: "grupo", grupoId: ID };
const conversa = { tipo: "conversa", conversaId: ID };
const teste = { tipo: "teste", sessionName: "s1", chatId: "c@g.us" };
const manual = { classe: "operador_manual", origem: "admin:conversas" };
const operador = { operadorAutenticado: true };
const GRUPO = { destino: { tipo: "grupo", ativo: true } } as const;
const adiadoEm = (adiadoDesde: string): Contexto => ({ registroAnterior: { id: "r1", modo: "aplicar", decisao: "adiar", adiadoDesde: em(adiadoDesde) } });
const noFuso = (fuso: string): Contexto => ({ horario: { ...HORARIO_PADRAO, fuso } });
const prefere = (p: object): Contexto => ({ preferencia: { paradoEm: null, pausadoAte: null, soTarde: false, ...p } });
const parou = prefere({ paradoEm: em(MEIO_DIA) });
const pausou = prefere({ pausadoAte: em("2026-12-21T15:00:01Z") });
const soTarde = prefere({ soTarde: true });

it.each<[string, object, Contexto, object, string?]>([
  ["3.1 texto vazio", { conteudo: { texto: "  " } }, {}, bloqueio("conteudo_invalido")],
  ["3.1 texto no limite", { conteudo: { texto: "a".repeat(LIMITE_TEXTO_CANAL) } }, {}, ENVIAR],
  ["3.1 texto acima do limite", { conteudo: { texto: "a".repeat(LIMITE_TEXTO_CANAL + 1) } }, {}, bloqueio("conteudo_invalido")],
  ["3.1 telefone solto", { destino: { tipo: "pessoa", usuarioId: "5565999990000" } }, {}, bloqueio("conteudo_invalido")],
  ["3.1 conversa fora do Admin", { destino: conversa }, operador, bloqueio("conteudo_invalido")],
  ["3.1 teste fora do Admin", { destino: teste }, operador, bloqueio("conteudo_invalido")],
  ["3.1 operador_manual sem origem admin", { ...manual, origem: "rotina:1" }, operador, bloqueio("conteudo_invalido")],
  ["3.1 operador_manual sem operador autenticado", manual, {}, bloqueio("conteudo_invalido")],
  ["3.2 envio já feito", {}, { registroAnterior: { id: "r1", modo: "aplicar", decisao: "enviar" } }, DUPLICADO],
  ["3.2 bloqueio já feito", {}, { registroAnterior: { id: "r1", modo: "aplicar", decisao: "bloquear" } }, DUPLICADO],
  ["3.2 registrar não fecha a chave", {}, { registroAnterior: { id: "r1", modo: "registrar", decisao: "enviar" } }, ENVIAR],
  ["3.2 adiado é reavaliado", {}, adiadoEm("2026-12-14T15:00:01Z"), ENVIAR],
  ["3.2 adiado há 7 dias expira", {}, adiadoEm("2026-12-14T15:00:00Z"), bloqueio("expirado")],
  ["3.3 destino não cadastrado", {}, { destino: null }, bloqueio("destino_invalido")],
  ["3.3 pessoa sem número", {}, { destino: { ...PESSOA, temNumero: false } }, bloqueio("destino_invalido")],
  ["3.3 contexto de outro tipo de destino", {}, GRUPO, bloqueio("destino_invalido")],
  ["3.3 pessoa inativa", {}, { destino: { ...PESSOA, ativo: false } }, bloqueio("destino_inativo")],
  ["3.3 nível abaixo do mínimo", { nivelMinimo: 3 }, {}, bloqueio("sem_permissao")],
  ["3.3 grupo ignora nivelMinimo", { destino: grupo, nivelMinimo: 4 }, GRUPO, ENVIAR],
  ["3.3 grupo inativo", { destino: grupo }, { destino: { tipo: "grupo", ativo: false } }, bloqueio("destino_inativo")],
  ["3.3 sensível em grupo", { destino: grupo, sensivel: true }, GRUPO, bloqueio("sensivel_em_grupo")],
  ["3.3 liberacao em grupo", { destino: grupo, classe: "liberacao" }, GRUPO, bloqueio("sensivel_em_grupo")],
  ["3.3 liberacao_relogio em grupo", { destino: grupo, classe: "liberacao_relogio" }, GRUPO, bloqueio("sensivel_em_grupo")],
  ["3.3 Admin responde conversa", { ...manual, destino: conversa }, { ...operador, destino: { tipo: "conversa", ativo: true } }, ENVIAR],
  ["3.3 Admin testa envio", { ...manual, origem: "admin:whatsapp-teste", destino: teste }, { ...operador, destino: { tipo: "teste", ativo: true } }, ENVIAR],
  ["3.3 teste por outra origem do Admin", { ...manual, destino: teste }, { ...operador, destino: { tipo: "teste", ativo: true } }, bloqueio("destino_invalido")],
  ["3.4 pausa vencida", {}, prefere({ pausadoAte: em(MEIO_DIA) }), ENVIAR],
  ["3.4 só à tarde, já à tarde", {}, soTarde, ENVIAR],
  ["3.6 10ª mensagem na hora", {}, { enviosNaUltimaHora: 9 }, ENVIAR],
  ["3.6 11ª mensagem na hora", {}, { enviosNaUltimaHora: 10 }, bloqueio("freio_anti_defeito")],
  ["3.5 06:59 abre no mesmo dia", {}, {}, adiado("fora_do_horario", "2026-12-21T10:00Z"), "2026-12-21T09:59:59Z"],
  ["3.5 07:00 já envia, com preferência vazia", {}, prefere({}), ENVIAR, "2026-12-21T10:00Z"],
  ["3.5 18:59 ainda envia", {}, {}, ENVIAR, "2026-12-21T21:59:59Z"],
  ["3.5 19:00 vira o dia", {}, {}, adiado("fora_do_horario", "2026-12-22T10:00Z"), "2026-12-21T22:00Z"],
  ["3.5 22:00 de 31/12 vira o ano", {}, {}, adiado("fora_do_horario", "2027-01-01T10:00Z"), "2027-01-01T01:00Z"],
  ["3.5 06:30 em Cuiabá", {}, noFuso("America/Cuiaba"), adiado("fora_do_horario", "2026-12-21T11:00Z"), "2026-12-21T10:30Z"],
  ["3.5 véspera do horário de verão", {}, noFuso("America/Los_Angeles"), adiado("fora_do_horario", "2026-03-08T14:00Z"), "2026-03-08T05:00Z"],
  ["3.4 só à tarde, de manhã", {}, soTarde, adiado("preferencia_pessoa", "2026-12-21T15:00Z"), "2026-12-21T12:00Z"],
  ["3.4 só à tarde, à noite", {}, soTarde, adiado("preferencia_pessoa", "2026-12-22T15:00Z"), "2026-12-21T23:00Z"],
])("decidirEnvio, ADR-0020 §%s", (_nome, p, c, esperado, agora) => {
  expect(decidir(p, c, agora)).toEqual(esperado);
});

it.each([
  [420, 660, 600], [420, 720, 660], [420, 750, 690], [420, 780, 720], [420, 1140, 720], [630, 660, 630], [840, 1140, 840],
])("só à tarde com horário de %i a %i minutos: abre em %i e sempre sobra janela", (abre, fecha, esperado) => {
  const horario = { ...HORARIO_PADRAO, abre, fecha };
  const as = (min: number) => new Date(em("2026-12-21T03:00Z").getTime() + min * 60_000).toISOString();
  const saida = as(esperado);
  expect(decidir({}, { ...soTarde, horario }, as(esperado - 1))).toEqual(adiado("preferencia_pessoa", saida));
  expect(decidir({}, { ...soTarde, horario }, saida)).toEqual(ENVIAR);
  expect(decidir({}, { ...soTarde, horario }, as(fecha - 1))).toEqual(ENVIAR);
  expect(decidir({}, { ...soTarde, horario }, as(fecha)).tipo).toBe("adiar");
});

const REPETIDA: Contexto = { registroAnterior: { id: "r1", modo: "aplicar", decisao: "enviar" } };
const VENCIDA = adiadoEm("2026-12-14T15:00:00Z");
const INATIVA: Contexto = { destino: { ...PESSOA, ativo: false } };
const CHEIO: Contexto = { enviosNaUltimaHora: 10 };
const MANHA = "2026-12-21T12:00Z";
const NOITE = "2026-12-21T23:00Z";
const AMANHA_7H = adiado("fora_do_horario", "2026-12-22T10:00Z");
const HOJE_12H = adiado("preferencia_pessoa", "2026-12-21T15:00Z");

/** Duas causas vizinhas ao mesmo tempo: trocar a ordem das checagens troca a resposta. */
it.each<[string, object, Contexto, object, string?]>([
  ["conteúdo antes de repetida", { conteudo: { texto: " " } }, REPETIDA, bloqueio("conteudo_invalido")],
  ["operador sem login antes de repetida", manual, REPETIDA, bloqueio("conteudo_invalido")],
  ["repetida antes do destino", {}, { ...REPETIDA, ...INATIVA }, DUPLICADO],
  ["vencida antes do destino", {}, { ...VENCIDA, ...INATIVA }, bloqueio("expirado")],
  ["tipo de destino antes de inativo", {}, { destino: { tipo: "grupo", ativo: false } }, bloqueio("destino_invalido")],
  ["origem do teste antes de inativo", { ...manual, destino: teste }, { ...operador, destino: { tipo: "teste", ativo: false } }, bloqueio("destino_invalido")],
  ["inativo antes de sem número", {}, { destino: { ...PESSOA, ativo: false, temNumero: false } }, bloqueio("destino_inativo")],
  ["sem número antes do nível", { nivelMinimo: 3 }, { destino: { ...PESSOA, temNumero: false } }, bloqueio("destino_invalido")],
  ["nível antes de sensível em grupo", { nivelMinimo: 3, sensivel: true }, { chatEhGrupo: true }, bloqueio("sem_permissao")],
  ["inativo antes de sensível em grupo", { destino: grupo, sensivel: true }, { destino: { tipo: "grupo", ativo: false }, chatEhGrupo: true }, bloqueio("destino_inativo")],
  ["sensível em grupo antes da preferência", { sensivel: true }, { chatEhGrupo: true, ...parou }, bloqueio("sensivel_em_grupo")],
  ["nível antes da preferência", { nivelMinimo: 3 }, parou, bloqueio("sem_permissao")],
  ["parou antes de pausou", {}, prefere({ paradoEm: em(MEIO_DIA), pausadoAte: em("2026-12-28T15:00Z") }), bloqueio("pessoa_pediu_parar")],
  ["pausou antes de só à tarde", {}, prefere({ pausadoAte: em("2026-12-28T15:00Z"), soTarde: true }), bloqueio("pessoa_pausou"), MANHA],
  ["parou antes do horário", {}, parou, bloqueio("pessoa_pediu_parar"), NOITE],
  ["pausou antes do horário", {}, pausou, bloqueio("pessoa_pausou"), "2026-12-21T09:00Z"],
  ["só à tarde antes do horário", {}, soTarde, HOJE_12H, "2026-12-21T09:00Z"],
  ["parou antes do freio", {}, { ...parou, ...CHEIO }, bloqueio("pessoa_pediu_parar")],
  ["só à tarde antes do freio", {}, { ...soTarde, ...CHEIO }, HOJE_12H, MANHA],
  ["horário antes do freio", {}, CHEIO, AMANHA_7H, NOITE],
])("a primeira causa decide: %s", (_nome, p, c, esperado, agora) => {
  expect(decidir(p, c, agora)).toEqual(esperado);
});

it.each(CLASSES_DE_ENVIO)("isenções da classe %s", (classe) => {
  const p = classe === "operador_manual" ? manual : { classe };
  const semHorario = classe === "liberacao" || classe === "operador_manual";
  const isenta = semHorario || classe === "liberacao_relogio";
  expect(decidir(p, operador, "2026-12-21T06:00Z")).toEqual(semHorario ? ENVIAR : adiado("fora_do_horario", "2026-12-21T10:00:00Z"));
  expect(decidir(p, { ...operador, ...parou })).toEqual(isenta ? ENVIAR : bloqueio("pessoa_pediu_parar"));
  expect(decidir(p, { ...operador, ...pausou })).toEqual(isenta ? ENVIAR : bloqueio("pessoa_pausou"));
  expect(decidir(p, { ...operador, enviosNaUltimaHora: 50 })).toEqual(isenta ? ENVIAR : bloqueio("freio_anti_defeito"));
});

it("ordena a fila pela prioridade do §3.7", () => {
  const fila = [...CLASSES_DE_ENVIO].reverse().sort((a, b) => prioridadeNaFila(a) - prioridadeNaFila(b));
  expect(fila).toEqual(["liberacao", "liberacao_relogio", "operador_manual", "aviso_sistema", "cobranca", "follow_up", "rotina"]);
});

const conversaDe = (chatId: string): Contexto => ({ ...operador, destino: { tipo: "conversa", ativo: true }, chatEhGrupo: ehChatDeGrupo(chatId) });
const testeDe = (chatId: string): Contexto => ({ ...operador, destino: { tipo: "teste", ativo: true }, chatEhGrupo: ehChatDeGrupo(chatId) });
const testeEm = (chatId: string) => ({ ...manual, origem: "admin:whatsapp-teste", destino: { ...teste, chatId }, sensivel: true });
const CHAT_GRUPO = "120363025000111222@g.us";
const CHAT_PRIVADO = "5565999990000@s.whatsapp.net";

it.each<[string, object, Contexto, object]>([
  ["conversa de grupo", { ...manual, destino: conversa, sensivel: true }, conversaDe(CHAT_GRUPO), bloqueio("sensivel_em_grupo")],
  ["conversa privada", { ...manual, destino: conversa, sensivel: true }, conversaDe(CHAT_PRIVADO), ENVIAR],
  ["conversa de grupo sem conteúdo sensível", { ...manual, destino: conversa }, conversaDe(CHAT_GRUPO), ENVIAR],
  ["teste em grupo", testeEm(CHAT_GRUPO), testeDe(CHAT_GRUPO), bloqueio("sensivel_em_grupo")],
  ["teste em grupo com contexto errado", testeEm(CHAT_GRUPO), testeDe(CHAT_PRIVADO), bloqueio("sensivel_em_grupo")],
  ["teste no privado", testeEm(CHAT_PRIVADO), testeDe(CHAT_PRIVADO), ENVIAR],
  ["pessoa cujo chat é um grupo", { sensivel: true }, { chatEhGrupo: true }, bloqueio("sensivel_em_grupo")],
  ["pessoa no privado", { sensivel: true }, {}, ENVIAR],
  ["liberação para pessoa cujo chat é um grupo", { classe: "liberacao" }, { chatEhGrupo: true }, bloqueio("sensivel_em_grupo")],
  ["grupo com contexto errado", { destino: grupo, sensivel: true }, { ...GRUPO, chatEhGrupo: false }, bloqueio("sensivel_em_grupo")],
  ["contexto sem a informação", { sensivel: true }, { chatEhGrupo: undefined }, bloqueio("sensivel_em_grupo")],
])("conteúdo sensível nunca sai em chat de grupo: %s", (_nome, p, c, esperado) => {
  expect(decidir(p, c)).toEqual(esperado);
});

it.each(["http://exemplo.com/a.pdf", "https://localhost/a.pdf", "https://169.254.169.254/a", "file:///etc/hosts"])(
  "anexo fora de https público é conteúdo inválido: %s",
  (mediaUrl) => {
    expect(decidir({ conteudo: { texto: "Bom dia", mediaUrl } }, {})).toEqual(bloqueio("conteudo_invalido"));
    expect(decidir({ conteudo: { texto: "Bom dia", mediaUrl: "https://exemplo.com/arquivo.pdf" } }, {})).toEqual(ENVIAR);
  },
);

it("o pacote de contratos usado pelo porteiro só depende do zod", () => {
  const pasta = new URL("../../../../packages/shared-types/src/", import.meta.url);
  for (const arquivo of readdirSync(pasta).filter((a) => a.endsWith(".ts"))) {
    const codigo = readFileSync(new URL(arquivo, pasta), "utf8");
    const imports = [...codigo.matchAll(/(?:from|import|require)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1] ?? "");
    expect(imports.filter((i) => i !== "zod" && !i.startsWith("./")), arquivo).toEqual([]);
    expect(codigo, arquivo).not.toMatch(/\bfetch\(|process\.env/);
  }
});

it("a decisão não importa banco, canal nem rede", () => {
  const pasta = new URL("../porteiro/", import.meta.url);
  for (const arquivo of ["contrato.ts", "decidir.ts", "preferencias.ts"]) {
    const codigo = readFileSync(new URL(arquivo, pasta), "utf8");
    const imports = [...codigo.matchAll(/(?:from|import|require)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1]);
    expect(imports.filter((i) => i !== "zod" && i !== "./contrato.js" && i !== "@maxima/shared-types"), arquivo).toEqual([]);
    expect(codigo, arquivo).not.toMatch(/\bfetch\(|process\.env|Date\.now|new Date\(\)/);
  }
});
