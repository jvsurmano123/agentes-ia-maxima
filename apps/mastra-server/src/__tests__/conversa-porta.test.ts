/** Do webhook até o envio, com o porteiro de verdade e provedor falso, nos dois stores. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TEXTOS_DO_CADASTRO } from "../liberacao/cadastro.js";
import { TEXTOS_DE_LIBERACAO } from "../liberacao/textos.js";
import { TEXTOS_DE_PREFERENCIA } from "../porteiro/preferencias.js";
import { emCadaStore } from "./autorizacao-harness.js";
import { as, codigoEm, mensagemDe, montarSemana, now, type Pessoa, type Saida, type Semana } from "./semana-harness.js";

const FUSO = "America/Sao_Paulo";
const PEDIR = (titulo: string) => `Max, conta a pagar da fazenda: pagar o título ${titulo} de R$ 900,00 para Fornecedor Exemplo.`;

emCadaStore("conversa e porta", (novoAmbiente) => {
  let s: Semana;

  beforeEach(async () => {
    for (const nivel of ["log", "info", "warn", "error"] as const) vi.spyOn(console, nivel).mockImplementation(() => undefined);
    as("2027-02-25", "09:00");
    s = await montarSemana((await novoAmbiente()).stores);
    for (const p of [s.dono, s.socia, s.gerente, s.operador1]) await s.verificar(p);
    as("2027-02-26", "10:00");
    await s.configurarResponsaveis();
    await s.ligarLiberacao();
    await s.ligarEnvio();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await s.parar();
  });

  const durante = async (fazer: () => Promise<unknown>): Promise<Saida[]> => {
    const antes = s.livro.length;
    await fazer();
    return s.livro.slice(antes);
  };
  const para = (saidas: Saida[], { telefone }: Pick<Pessoa, "telefone">) => saidas.filter((x) => x.para === telefone).map((x) => x.texto);
  const pedir = async (titulo: string, dono: Pick<Pessoa, "telefone"> = s.dono) => {
    const saiu = await s.diz(s.escritorio, PEDIR(titulo));
    return saiu.find((x) => x.para === dono.telefone && /Pedido de liberação/.test(x.texto));
  };

  it("pausar, só à tarde, voltar e parar: confirma na hora e vale no envio seguinte", async () => {
    let n = 0;
    /** Aviso que o Max manda por conta própria, pela outra instância. */
    const avisar = async () => {
      const texto = `Aviso ${++n} da fazenda.`;
      let tipo = "";
      const saiu = await durante(async () => {
        const r = await s.b.runtime.operacao.porteiro.enviar({
          organizationId: s.org, classe: "aviso_sistema", destino: { tipo: "pessoa", usuarioId: s.dono.id }, conteudo: { texto },
          sensivel: false, nivelMinimo: 0, chaveIdempotencia: `conversa-porta:${n}`, origem: "aviso:teste", correlationId: `conversa-porta-${n}`,
        });
        tipo = "motivo" in r ? `${r.tipo}:${r.motivo}` : r.tipo;
      });
      return { tipo, texto, saiu: para(saiu, s.dono) };
    };
    const gravada = () => s.store.envios.lerPreferencia(s.org, s.dono.id);
    const escreve = async (comando: string) => para(await s.diz(s.dono, comando), s.dono);

    as("2027-03-01", "08:00");
    expect(await escreve("Só à tarde")).toEqual([TEXTOS_DE_PREFERENCIA.so_tarde({ horario: { abre: 420, fecha: 1140, fuso: FUSO } })]);
    expect(await gravada()).toMatchObject({ soTarde: true, paradoEm: null, pausadoAte: null });
    const adiado = await avisar();
    expect(adiado).toMatchObject({ tipo: "adiado:preferencia_pessoa", saiu: [] });
    as("2027-03-01", "11:59");
    expect(await durante(s.ticks)).toEqual([]);
    as("2027-03-01", "12:01");
    expect(para(await durante(s.ticks), s.dono)).toEqual([adiado.texto]);

    as("2027-03-02", "08:00");
    const [pausa] = await escreve("pausar");
    expect(pausa).toBe(TEXTOS_DE_PREFERENCIA.pausar({ pausadoAte: (await gravada())!.pausadoAte!, fuso: FUSO }));
    expect(pausa).toContain("até 09/03");
    // A pausa passa e a pessoa continua recebendo só à tarde.
    expect(await gravada()).toMatchObject({ soTarde: true, paradoEm: null });
    expect(await avisar()).toMatchObject({ tipo: "bloqueado:pessoa_pausou", saiu: [] });

    as("2027-03-02", "08:10");
    expect(await escreve("voltar")).toEqual([TEXTOS_DE_PREFERENCIA.voltar()]);
    expect(await gravada()).toMatchObject({ soTarde: false, paradoEm: null, pausadoAte: null });
    const normal = await avisar();
    expect(normal).toMatchObject({ tipo: "enviado", saiu: [normal.texto] });

    as("2027-03-02", "08:20");
    expect(await escreve("parar")).toEqual([TEXTOS_DE_PREFERENCIA.parar()]);
    expect((await gravada())?.paradoEm).toBeInstanceOf(Date);
    expect(await avisar()).toMatchObject({ tipo: "bloqueado:pessoa_pediu_parar", saiu: [] });

    // Quem parou continua com resposta ao que pergunta e com o Pedido de Liberação.
    as("2027-03-02", "08:30");
    expect(await escreve("Bom dia, Max")).toHaveLength(1);
    const codigo = codigoEm(await pedir("TIT-1"));
    await s.diz(s.dono, `LIBERA ${codigo}`);
    await s.diz(s.dono, "SIM");
    expect(s.erp.chamadas).toMatchObject([{ titulo: "TIT-1" }]);
    expect((await gravada())?.paradoEm).toBeInstanceOf(Date);

    as("2027-03-02", "08:40");
    expect(await escreve("voltar")).toEqual([TEXTOS_DE_PREFERENCIA.voltar()]);
    expect((await avisar()).tipo).toBe("enviado");
  });

  it("troca de número: o antigo é avisado uma vez, mesmo parado e à noite, e já não decide", async () => {
    const antigo = s.dono;
    const novo: Pessoa = { ...antigo, telefone: `${antigo.telefone.slice(0, 10)}9${antigo.telefone.slice(-2)}` };
    as("2027-03-01", "09:00");
    await s.diz(antigo, "parar");

    as("2027-03-01", "20:30");
    const caminho = s.naOrg("/mudancas");
    const { id } = await s.ok(
      s.a.admin(s.operador1, "POST", caminho, { tipo: "telefone", usuarioId: antigo.id, telefoneNovo: novo.telefone, justificativa: "troca de aparelho" }),
    );
    const confirmar = (em: Semana["a"]) => em.admin(s.operador2, "POST", `${caminho}/${String(id)}/confirmar`);
    let posse = "";
    const saiu = await durante(async () => void (posse = String((await s.ok(confirmar(s.b))).codigoDePosse)));
    expect(saiu.map(({ para: destino, texto }) => ({ destino, texto }))).toEqual([{ destino: antigo.telefone, texto: TEXTOS_DO_CADASTRO.numero_antigo() }]);
    expect(await durante(() => confirmar(s.a))).toEqual([]);
    expect(await durante(s.ticks)).toEqual([]);
    const aviso = (await s.store.envios.listarEnvios(s.org, { classes: ["liberacao"], pessoaId: antigo.id })).filter((e) => e.origem === "liberacao:cadastro");
    expect(aviso).toMatchObject([{ decisao: "enviar", entrega: "aceita", referencia: { mudancaId: id } }]);

    // O número novo prova a posse e só passa a valer 24 horas depois.
    expect(para(await s.diz(novo, posse), novo)).toEqual([TEXTOS_DO_CADASTRO.posse_confirmada()]);
    as("2027-03-03", "09:00");
    const codigo = codigoEm(await pedir("TIT-2", novo));
    await s.diz(antigo, `LIBERA ${codigo}`);
    await s.diz(antigo, "SIM");
    expect(s.erp.chamadas).toEqual([]);
    await s.diz(novo, `LIBERA ${codigo}`);
    await s.diz(novo, "SIM");
    expect(s.erp.chamadas).toMatchObject([{ titulo: "TIT-2" }]);
    expect(s.livro.filter((x) => x.texto === TEXTOS_DO_CADASTRO.numero_antigo())).toHaveLength(1);
  });

  it("encaminhada, editada, citada ou antiga: nem LIBERA nem SIM decidem", async () => {
    as("2027-03-01", "09:00");
    const aviso = await pedir("TIT-3");
    const codigo = codigoEm(aviso);
    as("2027-03-01", "09:30");
    const formas: Record<string, (texto: string) => unknown> = {
      encaminhada: (texto) => {
        const { payload } = mensagemDe(s.dono, texto);
        return { ...payload, data: { ...payload.data, contextInfo: { isForwarded: true, forwardingScore: 1 } } };
      },
      editada: (texto) => {
        const { payload } = mensagemDe(s.dono, texto);
        return { ...payload, data: { ...payload.data, messageType: "protocolMessage", message: { protocolMessage: { editedMessage: { conversation: texto } } } } };
      },
      citada: (texto) => mensagemDe(s.dono, texto, { citando: aviso!.id }).payload,
      antiga: (texto) => mensagemDe(s.dono, texto, { ha: 16 * 60 }).payload,
    };
    const status = async () => (await s.store.liberacao.listarPedidos(s.org, {})).map(({ pedido: p }) => p.status);

    for (const [motivo, forma] of Object.entries(formas)) {
      for (const comando of [`LIBERA ${codigo}`, `NEGA ${codigo}`]) {
        expect(para(await durante(() => s.a.webhook(forma(comando))), s.dono), `${motivo}: ${comando.split(" ")[0]}`).toEqual([TEXTOS_DE_LIBERACAO.digite_de_novo()]);
      }
      // Não abriu confirmação: o SIM digitado em seguida não tem o que confirmar.
      await s.diz(s.dono, "SIM");
      expect(s.erp.chamadas, motivo).toEqual([]);

      await s.diz(s.dono, `LIBERA ${codigo}`);
      await s.a.webhook(forma("SIM"));
      await s.diz(s.dono, "SIM");
      expect(s.erp.chamadas, `${motivo}: SIM`).toEqual([]);
      expect(await status(), motivo).toEqual(["aberta"]);
    }
    const recusas = (await s.store.listAuditLogs(s.org, { eventType: "liberacao.comando_recusado", limit: 50 })).map((l) => (l.payload as { motivo: string }).motivo);
    expect(recusas.sort()).toEqual(Object.keys(formas).flatMap((m) => [m, m]).sort());

    // Digitados, os mesmos comandos valem.
    await s.diz(s.dono, `LIBERA ${codigo}`);
    await s.diz(s.dono, "SIM");
    expect(s.erp.chamadas).toMatchObject([{ titulo: "TIT-3" }]);
  });
}, { now });
