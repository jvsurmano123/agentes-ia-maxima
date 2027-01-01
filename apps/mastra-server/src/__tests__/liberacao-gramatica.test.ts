import { describe, expect, it } from "vitest";
import { lerComandoDeLiberacao, lerMotivo, podeDecidir } from "../liberacao/gramatica.js";
import type { ProcedenciaDaMensagem } from "../liberacao/gramatica.js";

const ler = lerComandoDeLiberacao;
const LIBERA = { tipo: "libera", codigo: "K7Q2" };
const RECUSADO = { tipo: "recusado" };

describe("gramática da liberação", () => {
  it.each(["libera k7q2", "LIBERA  K7Q2", "Libera K7Q2.", "LIBERA K7Q2!", "  libera K7q2 \n", "LIBERA\u00a0K7Q2"])(
    "caso:B06 aceita a variação %j", (t) => expect(ler(t)).toEqual(LIBERA));

  it.each([
    "LIBERAR K7Q2?", "LIBERAR K7Q2", "LIBERA K7Q2?", "não LIBERA K7Q2", "LIBERA K7Q2 e K8R3", "LIBERA K7Q2 NEGA K7Q2",
    "LIBERA K7Q2 por favor", "pode liberar o K7Q2", "libera o pedido K7Q2", "LIBERA\nK7Q2", "LIBERA-K7Q2", "*LIBERA K7Q2*",
    "NEGA K7Q2 DETALHES K7Q2", "SIM K7Q2?",
  ])("caso:B07 recusa o ambíguo %j", (t) => expect(ler(t)).toEqual(RECUSADO));

  it.each([
    ["K cirílico", "LIBERA \u041a7Q2"], ["verbo com cirílico", "LIB\u0415RA K7Q2"], ["K grego", "LIBERA \u039a7Q2"],
    ["sinal de Kelvin", "LIBERA \u212a7Q2"], ["largura total", "\uff2c\uff29\uff22\uff25\uff32\uff21 K7Q2"],
    ["largura zero no código", "LIBERA K7\u200bQ2"], ["largura zero no verbo", "LIB\u200dERA K7Q2"],
    ["marca no início", "\ufeffLIBERA K7Q2"], ["marca no fim", "LIBERA K7Q2\u200e"], ["hífen invisível", "LIBERA K7\u00adQ2"],
    ["acento solto no código", "LIBERA K\u03017Q2"], ["espaço exótico", "LIBERA\u2003K7Q2"],
    ["S antigo no SIM", "\u017fIM K7Q2"], ["SIM com invisível", "SIM\u200b"], ["SIM com I cirílico", "S\u0406M"],
  ])("caso:B08 letra trocada ou invisível não decide: %s", (_, t) => expect(ler(t)).toEqual(RECUSADO));

  it.each(["LIBERA K7O2", "LIBERA K7I2", "LIBERA K7L2", "LIBERA K072", "NEGA A1B2"])(
    "caso:B09 código com letra proibida é recusado: %s", (t) => expect(ler(t)).toEqual(RECUSADO));

  it("caso:B01 código bem formado e inexistente chega inteiro a quem decide", () =>
    expect(ler("LIBERA ZZZZ")).toEqual({ tipo: "libera", codigo: "ZZZZ" }));

  it.each(["libera", "Liberar", "pode liberar", "NEGA", "negar."])(
    "caso:B05 sem código pede o código: %j", (t) => expect(ler(t)).toEqual({ tipo: "sem_codigo" }));

  it.each([
    "ok", "pode sim", "👍", "claro", "s", "S", "beleza", "sim 👍", "sim ❤️", "sim, pode", "sim?", "simm",
  ])("caso:C07 não é SIM nem comando: %j", (t) => expect(ler(t)).toBeNull());
  it.each(["sim", "SIM", "Sim!", "sim.", " SIM "])(
    "caso:C07 vale como SIM: %j", (t) => expect(ler(t)).toEqual({ tipo: "sim", codigo: null }));

  it("caso:C04 SIM com código", () => expect(ler("sim k7q2")).toEqual({ tipo: "sim", codigo: "K7Q2" }));
  it.each(["NÃO", "nao", "Não!", "na\u0303o"])(
    "caso:C08 desiste: %j", (t) => expect(ler(t)).toEqual({ tipo: "nao", codigo: null }));
  it("caso:B12 DETALHES", () => expect(ler("detalhes k7q2")).toEqual({ tipo: "detalhes", codigo: "K7Q2" }));
  it("caso:B14 NEGA", () => expect(ler("Nega K7Q2")).toEqual({ tipo: "nega", codigo: "K7Q2" }));

  it.each([
    "libera o lote 1", "libera essa", "libera tudo", "libera 2345", "libera 10ha", "parar o lote 3", "nega essa compra",
    "detalhes", "detalhes do lote 3", "detalhes A17", "pode sim liberar o gado do pasto 4", "não vale", "não pega", "sim, 32 mm",
    "O dono liberou o lote ontem", "não A235 morreu ontem", "1", "", "bom dia",
  ])("frase do campo segue para o agente: %j", (t) => expect(ler(t)).toBeNull());
});

describe("motivo da negação", () => {
  it("caso:B15 comando dentro do prazo do motivo continua comando", () => {
    for (const t of ["LIBERA K7Q2", "não LIBERA K7Q2", "SIM", "NEGA K8R3", "pendências", "parar", "feito A17"]) expect(lerMotivo(t)).toBeNull();
  });
  it("caso:B16 sai em até 160 caracteres, sem formatação nem endereço clicável", () => {
    const lido = lerMotivo(`*URGENTE* clique aqui http://golpe.com/x ou www.golpe.com.br\n${"a".repeat(300)}`);
    if (lido?.tipo !== "motivo") throw new Error("era para ser motivo");
    expect(lido.texto).toHaveLength(160);
    expect(lido.texto).not.toMatch(/[*\n]|:\/\/|\w\.[a-z]{2}/);
    expect(lido.texto).toContain("URGENTE clique aqui http golpe. com");
  });
  it("'não' quer dizer que a pessoa não vai informar", () => expect(lerMotivo("não")).toEqual({ tipo: "nao_informado" }));
  it("frase comum é o motivo", () => expect(lerMotivo("preço alto, 12.400 é demais")).toEqual({ tipo: "motivo", texto: "preço alto, 12.400 é demais" }));
});

describe("procedência", () => {
  const AGORA = new Date("2026-12-22T15:00:00Z");
  const haMs = (ms: number) => new Date(AGORA.getTime() - ms);
  const BOA: ProcedenciaDaMensagem = {
    procedencia: "digitada", temCitacao: false, temMidia: false, privado: true, horarioDoProvedor: true,
    idDoProvedor: "msg-1", remetenteResolvido: true, enviadaEm: haMs(1000),
  };
  const QUINZE = 15 * 60 * 1000;
  const decidir = (p: Partial<ProcedenciaDaMensagem>) => podeDecidir({ ...BOA, ...p }, AGORA);

  it("texto digitado, recente e no privado decide", () => expect(decidir({})).toEqual({ ok: true }));
  it.each<[string, Partial<ProcedenciaDaMensagem>, string]>([
    ["caso:A06 remetente sem telefone confiável", { remetenteResolvido: false }, "remetente_nao_resolvido"],
    ["caso:A08 grupo", { privado: false }, "grupo"],
    ["caso:G05 editada", { procedencia: "editada" }, "editada"],
    ["caso:G07 áudio", { temMidia: true }, "midia"],
    ["caso:G08 legenda de foto", { temMidia: true }, "midia"],
    ["caso:G09 reação", { temMidia: true }, "midia"],
    ["caso:G10 citada", { temCitacao: true }, "citada"],
    ["caso:G11 encaminhada", { procedencia: "encaminhada" }, "encaminhada"],
    ["caso:B17 mais de 15 min", { enviadaEm: haMs(QUINZE + 1) }, "antiga"],
    ["provedor não informou a procedência", { procedencia: "desconhecida" }, "procedencia_desconhecida"],
    ["horário inventado aqui", { horarioDoProvedor: false }, "sem_horario"],
    ["horário inválido", { enviadaEm: new Date("x") }, "sem_horario"],
    ["horário no futuro", { enviadaEm: haMs(-61_000) }, "horario_futuro"],
    ["id inventado aqui", { idDoProvedor: null }, "sem_id"],
  ])("%s não decide", (_, p, motivo) => expect(decidir(p)).toEqual({ ok: false, motivo }));
  it("caso:B17 exatos 15 min ainda valem", () => expect(decidir({ enviadaEm: haMs(QUINZE) })).toEqual({ ok: true }));
  it.each(Object.keys(BOA).filter((k) => k !== "enviadaEm"))("campo %s ausente conta como dúvida", (campo) =>
    expect(podeDecidir({ ...BOA, [campo]: undefined } as never, AGORA).ok).toBe(false));
});
