import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { arbitrar, textoDaPergunta } from "../conversa/arbitro.js";
import type { EsperasAbertas, InteracaoAberta } from "../conversa/arbitro.js";

const PROVA: InteracaoAberta = { id: "i1", tipo: "confirmacao", referencia: "A17", paraQue: "confirmar a prova da A17", recente: true };
const AVISO: InteracaoAberta = { id: "i2", tipo: "confirmacao", referencia: "AVISO", paraQue: "mandar o aviso", recente: true };
const ESCOLHA: InteracaoAberta = { id: "i3", tipo: "escolha", referencia: "ACAO", paraQue: "escolher a ação", recente: true };
const DADO: InteracaoAberta = { id: "i4", tipo: "conteudo", referencia: "A18", paraQue: "mandar a prova da A18", recente: true };
const abertas = (e: Partial<EsperasAbertas> = {}): EsperasAbertas => ({ liberacoes: [], interacoes: [], escolhaDeFazenda: false, ...e });
const PERGUNTAR = { dono: "perguntar" };
const K7Q2 = (resposta: string) => ({ dono: "liberacao", resposta, codigo: "K7Q2" });

describe("dono da resposta curta", () => {
  it("caso:C03 SIM com duas liberações esperando pergunta qual", () => {
    const e = abertas({ liberacoes: ["K7Q2", "K8R3"] });
    expect(arbitrar("sim", e)).toEqual(PERGUNTAR);
    expect(textoDaPergunta(e)).toContain("*SIM K8R3*");
  });
  it("caso:C04 SIM com código escolhe só aquela", () =>
    expect(arbitrar("SIM k7q2", abertas({ liberacoes: ["K7Q2", "K8R3"], interacoes: [PROVA], escolhaDeFazenda: true }))).toEqual(K7Q2("sim")));
  it("caso:C06 SIM sem nada esperando não é de ninguém", () => expect(arbitrar("sim", abertas())).toBeNull());
  it("caso:C08 NÃO desiste da única liberação", () => expect(arbitrar("não", abertas({ liberacoes: ["K7Q2"] }))).toEqual(K7Q2("nao")));
  it("uma liberação sozinha recebe o SIM", () => expect(arbitrar("Sim!", abertas({ liberacoes: ["K7Q2"] }))).toEqual(K7Q2("sim")));

  it.each([
    ["confirmação", { interacoes: [PROVA] }], ["escolha de ação", { interacoes: [ESCOLHA] }], ["espera de prova", { interacoes: [DADO] }],
    ["escolha de fazenda", { escolhaDeFazenda: true }],
  ])("caso:C12 liberação junto com %s: sim e não perguntam", (_, outra) => {
    const e = abertas({ liberacoes: ["K7Q2"], ...outra });
    expect(arbitrar("sim", e)).toEqual(PERGUNTAR);
    expect(arbitrar("não", e)).toEqual(PERGUNTAR);
  });

  it("um número nunca libera, em nenhuma combinação", () => {
    for (const liberacoes of [[], ["K7Q2"], ["K7Q2", "K8R3"]]) {
      for (const interacoes of [[], [PROVA], [ESCOLHA], [DADO], [PROVA, AVISO], [PROVA, ESCOLHA, DADO]]) {
        for (const escolhaDeFazenda of [false, true]) {
          for (const t of ["1", "1.", " 1 ", "2", "3", "4", "17"]) {
            expect(arbitrar(t, { liberacoes, interacoes, escolhaDeFazenda })?.dono).not.toBe("liberacao");
          }
        }
      }
    }
    expect(arbitrar("1", abertas({ liberacoes: ["K7Q2"] }))).toBeNull();
  });

  it("número vai para quem está sozinho", () => {
    expect(arbitrar("1", abertas({ interacoes: [PROVA], liberacoes: ["K7Q2"] }))).toEqual({ dono: "interacao", id: "i1", resposta: "confirmar" });
    expect(arbitrar("3", abertas({ interacoes: [PROVA] }))).toEqual({ dono: "interacao", id: "i1", resposta: "descartar" });
    expect(arbitrar("7", abertas({ interacoes: [PROVA] }))).toEqual({ dono: "interacao", id: "i1", resposta: "invalida" });
    expect(arbitrar("2", abertas({ interacoes: [ESCOLHA] }))).toEqual({ dono: "interacao", id: "i3", numero: 2 });
    expect(arbitrar("2)", abertas({ escolhaDeFazenda: true, liberacoes: ["K7Q2"] }))).toEqual({ dono: "fazenda", numero: 2 });
  });

  it("número com dois interessados pergunta", () => {
    expect(arbitrar("1", abertas({ interacoes: [PROVA], escolhaDeFazenda: true }))).toEqual(PERGUNTAR);
    expect(arbitrar("1", abertas({ interacoes: [PROVA, AVISO] }))).toEqual(PERGUNTAR);
  });

  it("sim com duas confirmações pergunta, e a referência desempata", () => {
    const e = abertas({ interacoes: [PROVA, AVISO] });
    expect(arbitrar("sim", e)).toEqual(PERGUNTAR);
    expect(arbitrar("sim a17", e)).toEqual({ dono: "interacao", id: "i1", resposta: "confirmar" });
    expect(arbitrar("NÃO aviso", e)).toEqual({ dono: "interacao", id: "i2", resposta: "descartar" });
  });

  it("sem ser a última pergunta, de agora há pouco: número e sim pedem o código, e o código resolve", () => {
    for (const i of [PROVA, AVISO, ESCOLHA, DADO]) {
      const e = abertas({ interacoes: [{ ...i, recente: false }] });
      expect(arbitrar("1", e)).toEqual(PERGUNTAR);
      if (i.tipo === "confirmacao") for (const t of ["sim", "não"]) expect(arbitrar(t, e)).toEqual(PERGUNTAR);
      expect(textoDaPergunta(e)).toMatch(/preciso do código. Nada foi feito ainda/);
      expect(textoDaPergunta(e)).not.toContain("*1*");
    }
    const velha = abertas({ interacoes: [{ ...PROVA, recente: false }] });
    expect(textoDaPergunta(velha)).toContain("responda *SIM A17* ou *NÃO A17*");
    expect(arbitrar("SIM A17", velha)).toEqual({ dono: "interacao", id: "i1", resposta: "confirmar" });
    expect(arbitrar("não a17", velha)).toEqual({ dono: "interacao", id: "i1", resposta: "descartar" });
  });

  it("toda resposta oferecida na pergunta resolve sem perguntar de novo", () => {
    const opcoes = [
      abertas({ liberacoes: ["K7Q2"], interacoes: [PROVA] }), abertas({ liberacoes: ["K7Q2", "K8R3"], interacoes: [PROVA, AVISO], escolhaDeFazenda: true }),
      abertas({ interacoes: [PROVA], escolhaDeFazenda: true }),
    ];
    for (const e of opcoes) {
      const respostas = [...textoDaPergunta(e).matchAll(/responda \*([^*]+)\*/g)].map((m) => m[1] ?? "");
      expect(respostas).toHaveLength(e.liberacoes.length + e.interacoes.length);
      for (const r of respostas) expect(arbitrar(r, e)?.dono).toMatch(/liberacao|interacao/);
    }
  });

  it("pergunta cabe em 600 caracteres e não cita lugar que a pessoa não usa", () => {
    const muitas = Array.from({ length: 9 }, () => ({ ...PROVA, paraQue: "Ç".repeat(300) }));
    const texto = textoDaPergunta(abertas({ liberacoes: ["K7Q2", "K8R3"], interacoes: muitas, escolhaDeFazenda: true }));
    expect(texto.length).toBeLessThanOrEqual(600);
    expect(texto).toContain("E mais 7");
    expect(texto).not.toMatch(/\b(tela|link|painel|admin)\b/i);
  });

  it.each(["pode sim", "bom dia", "S\u0406M", "sim\u200b", "libera", "12 cabeças"])("não é resposta curta: %j", (t) =>
    expect(arbitrar(t, abertas({ liberacoes: ["K7Q2"], interacoes: [PROVA] }))).toBeNull());
});

it.each([
  "conversa/texto", "conversa/arbitro", "acoes/comandos", "acoes/textos", "liberacao/gramatica", "liberacao/valor", "liberacao/codigo", "liberacao/textos",
])("%s não importa banco, canal, modelo nem rede, e não lê o relógio", (modulo) => {
  const codigo = readFileSync(new URL(`../${modulo}.ts`, import.meta.url), "utf8");
  const permitido = /^(?:import type .*"@maxima\/shared-types"|import .*"(?:node:crypto|\.\.?\/(?:(?:conversa|acoes|liberacao|porteiro)\/)?(?:texto|comandos|gramatica|valor|codigo|preferencias)\.js)");$/;
  expect(codigo.match(/^import .*$/gm)?.filter((linha) => !permitido.test(linha)) ?? []).toEqual([]);
  expect(codigo).not.toMatch(/\bfetch\(|process\.env|Date\.now|new Date\(\)|import\(|require\(/);
});
