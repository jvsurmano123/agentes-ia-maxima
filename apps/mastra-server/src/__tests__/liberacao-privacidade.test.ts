/** Pedido de Liberação: o que nunca aparece em texto, auditoria, registro ou histórico (SAA-120 J, SAA-121 J05). */
import { termosProibidosAoCliente } from "@maxima/sop-engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TEXTOS_DO_AVISO } from "../liberacao/avisar.js";
import { TEXTOS_DO_LEITOR, lerLiberacao } from "../liberacao/leitor.js";
import { HORA, type Mundo, criarMundo } from "./liberacao-harness.js";

let m: Mundo;
beforeEach(async () => {
  m = await criarMundo();
});
afterEach(() => void vi.restoreAllMocks());

const NOVOS = [...Object.values(TEXTOS_DO_AVISO), ...Object.values(TEXTOS_DO_LEITOR)].map((texto) => texto({ codigo: "K7Q2" }));

describe("texto que sai", () => {
  it("caso:J01 o conteúdo da ação nunca aparece; dado sensível na apresentação é apagado", async () => {
    const segredos = { conta: "12345-6", cpf: "123.456.789-09", pix: "chave-pix-secreta" };
    const p = await m.abrir({
      payload: { valor: 12_400, ...segredos },
      apresentacao: { acao: "Pagamento", destino: "Fornecedor Exemplo CPF 123.456.789-09", origem: "ERP, conta 12345-6" },
    });
    m.avancar(HORA);
    await m.ciclo();
    m.avancar(2 * HORA);
    await m.ciclo();
    const respostas = [await m.escrever(m.dono, `LIBERA ${p.codigo}`), await m.escrever(m.dono, "SIM"), [p.resposta]].flat();
    const tudo = [...m.saiu().map(([, t]) => t), ...respostas].join("\n");
    expect(tudo).toContain("Fornecedor Exemplo");
    for (const segredo of [...Object.values(segredos), "456.789"]) expect(tudo).not.toContain(segredo);
  });

  it("caso:J02 os textos novos também cabem em 600 caracteres e não falam em tela, link ou painel", () => {
    for (const texto of NOVOS) {
      expect(texto.length).toBeLessThanOrEqual(600);
      expect(termosProibidosAoCliente(texto)).toEqual([]);
      expect(texto).not.toMatch(/conclu[ií]d/i);
    }
  });
});

describe("o que fica guardado", () => {
  it("caso:J04 caso:J05 nem código, nem telefone, nem texto livre em auditoria, envio ou registro; a resposta é sigilosa", async () => {
    const registros = (["log", "info", "warn", "error"] as const).map((nivel) => vi.spyOn(console, nivel).mockImplementation(() => undefined));
    const negado = await m.abrir();
    const liberado = await m.abrir();
    await m.escrever(m.dono, `NEGA ${negado.codigo}`);
    await m.escrever(m.dono, "motivo-reservado do dono");
    await m.liberar(m.dono, liberado);
    await m.escrever(m.gerente, `LIBERA ${liberado.codigo}`);
    await m.escrever(m.dono, `LIBERA ${liberado.codigo}`, { procedencia: "encaminhada" });
    await m.escrever(m.dono, `LIBERA ${liberado.codigo}`, { isGroup: true, chatId: "120363000000000001@g.us" });
    vi.spyOn(m.store.liberacao, "consultarDetalhes").mockRejectedValueOnce(new Error(`falhou em ${liberado.codigo} de ${m.dono.telefone}`));
    await m.escrever(m.dono, `DETALHES ${liberado.codigo}`);
    m.avancar(HORA);
    await m.ciclo();

    const auditoria = (await Promise.all([m.org, m.maxima].map((o) => m.store.listAuditLogs(o, { limit: 500 })))).flat();
    const tipos = new Set(auditoria.map((e) => e.eventType));
    for (const tipo of ["liberacao.negada", "liberacao.liberada", "liberacao.comando_recusado", "liberacao.motivo_recebido"]) expect(tipos).toContain(tipo);
    const guardado = JSON.stringify([
      auditoria.filter((e) => /^(?:liberacao|porteiro)\./.test(e.eventType)),
      await m.store.envios.listarEnvios(m.org, { limite: 200 }),
      registros.flatMap((r) => r.mock.calls),
    ]);
    expect(registros[3]).toHaveBeenCalled();
    for (const segredo of [negado.codigo, liberado.codigo, m.dono.telefone, m.gerente.telefone, "motivo-reservado"]) expect(guardado).not.toContain(segredo);
  });

  it("caso:H04 caso:J05 toda leitura de comando é respondida aqui, sigilosa, e não segue para o agente", async () => {
    const p = await m.abrir();
    for (const texto of [`LIBERA ${p.codigo}`, "SIM", `DETALHES ${p.codigo}`, "LIBERA ZZZZ", `não LIBERA ${p.codigo}`, "libera"]) {
      const outro = texto === "libera" ? await m.abrir() : null;
      expect(await lerLiberacao(m.deps, m.entrada(m.dono, m.mensagem(m.dono, texto))), texto).toMatchObject({ sigilosa: true });
      expect(outro?.codigo).not.toBe(p.codigo);
    }
  });
});
