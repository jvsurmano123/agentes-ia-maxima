/** O caminho inteiro de uma mensagem no servidor: webhook, grupo, pausa, áudio, reação, histórico e disputa entre instâncias. */
import { RECEBEDOR_SEM_NOME, toolError, ToolRegistry } from "@maxima/tool-registry";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConfigError, loadConfig } from "../config.js";
import { PAGAMENTO_SEM_NOME } from "../liberacao/abrir.js";
import { jpeg } from "./acoes-cenario.js";
import { emCadaStore } from "./autorizacao-harness.js";
import { as, codigoEm, mensagemDe, montarSemana, now, ouvido, reacao, SESSAO, type Pessoa, type Saida, type Semana } from "./semana-harness.js";

const PEDIR = (titulo: string, valor: string) => `Max, conta a pagar da fazenda: pagar o título ${titulo} de R$ ${valor} para Fornecedor Exemplo.`;
const GRUPO = "120363000000000257@g.us";

emCadaStore(
  "conversa no servidor",
  (novoAmbiente) => {
    let s: Semana;
    beforeEach(async () => {
      for (const nivel of ["log", "info", "warn", "error"] as const) vi.spyOn(console, nivel).mockImplementation(() => undefined);
      ouvido.texto = "";
      as("2027-02-25", "09:00");
      s = await montarSemana((await novoAmbiente()).stores);
      for (const p of [s.dono, s.socia, s.gerente, s.operador1]) await s.verificar(p);
      as("2027-02-26", "10:00");
      await s.configurarResponsaveis();
      await s.ligarLiberacao();
      await s.ligarEnvio();
      as("2027-03-01", "09:00");
    });
    afterEach(async () => {
      vi.restoreAllMocks();
      await s.parar();
    });

    const para = (saidas: Saida[], p: Pessoa) => saidas.filter((x) => x.para === p.telefone);
    const pedir = async (titulo = "TIT-1", valor = "900,00") => {
      const aviso = para(await s.diz(s.escritorio, PEDIR(titulo, valor)), s.dono)[0]!;
      return { aviso, codigo: codigoEm(aviso) };
    };
    const situacao = async (codigo: string) => (await s.store.liberacao.listarPedidos(s.org)).find((p) => p.pedido.codigo === codigo)!.pedido.status;
    /** Tudo o que ficou guardado das conversas, nas duas Organizações. */
    const historico = async (): Promise<string> => {
      const partes: string[] = [];
      for (const org of [s.org, s.maxima]) {
        for (const c of (await s.store.listWhatsappConversas(org, { limit: 100 })).conversas) partes.push(JSON.stringify(await s.store.getWhatsappConversa(org, c.id)));
      }
      return partes.join("\n");
    };

    it("caso:I01 e caso:I02 LIBERA sem segredo ou com segredo errado: 401 e nada é processado", async () => {
      const { codigo } = await pedir();
      const antes = s.livro.length;
      const { payload } = mensagemDe(s.dono, `LIBERA ${codigo}`);
      expect(await s.a.bater(payload, null)).toBe(401);
      expect(await s.a.bater(payload, "outro-segredo")).toBe(401);
      expect(s.livro).toHaveLength(antes);
      // O mesmo corpo, agora assinado, ainda é novidade: a recusa não o marcou como tratado.
      await s.a.webhook(payload);
      expect(s.livro.at(-1)!.texto).toContain(`Você vai liberar o pedido *${codigo}*`);
    });

    it("caso:K07 pedido que nasce no grupo: no grupo sai só a frase genérica; código e valor vão ao privado", async () => {
      await s.store.registrarGrupoWhatsapp(s.org, { wahaGroupId: GRUPO, nome: "Operação", sessionId: SESSAO, todasAreas: true });
      const saiu = await s.diz(s.escritorio, PEDIR("TIT-1", "900,00"), { grupo: GRUPO });
      const noGrupo = saiu.filter((x) => x.para === GRUPO.split("@")[0] && x.tipo === "texto");
      expect(noGrupo.map((x) => x.texto)).toEqual(["Isso precisa da liberação do responsável. Já chamei no privado. Nada foi feito ainda."]);
      const codigo = codigoEm(para(saiu, s.dono)[0]);
      expect(para(saiu, s.dono)[0]!.texto).toContain("R$ 900,00");
      expect(JSON.stringify(noGrupo)).not.toMatch(new RegExp(`${codigo}|900|TIT-1|Fornecedor`));

      // Comando no grupo não decide, não aparece no grupo e não fica no histórico.
      const resposta = await s.diz(s.dono, `LIBERA ${codigo}`, { grupo: GRUPO });
      expect(resposta.map((x) => x.para)).toEqual([s.dono.telefone]);
      expect(resposta[0]!.texto).toContain("Liberação só vale aqui no privado.");
      expect(await situacao(codigo)).toBe("aberta");
      expect(await historico()).not.toContain(`LIBERA ${codigo}`);
      expect(s.erp.chamadas).toEqual([]);
    });

    it("agente pausado pelo operador: o responsável ainda decide, e o resto da conversa fica com a equipe", async () => {
      await s.diz(s.dono, "Bom dia");
      const { codigo } = await pedir();
      const conversas = await Promise.all([s.org, s.maxima].map(async (org) => ({ org, ...(await s.store.listWhatsappConversas(org, { limit: 100 })) })));
      const daPessoa = conversas.flatMap((x) => x.conversas.map((c) => ({ org: x.org, c }))).filter((x) => x.c.chatId.includes(s.dono.telefone));
      expect(daPessoa.length).toBeGreaterThan(0);
      for (const { org, c } of daPessoa) await s.store.updateWhatsappConversa(org, c.id, { agentePausado: true });

      expect(await s.diz(s.dono, "Como está o caixa?")).toEqual([]);
      expect((await s.diz(s.dono, `LIBERA ${codigo}`)).map((x) => x.para)).toEqual([s.dono.telefone]);
      await s.diz(s.dono, "SIM");
      expect(s.erp.chamadas).toHaveLength(1);
      expect(await situacao(codigo)).toBe("aprovada");
      expect(await s.diz(s.dono, "Obrigado")).toEqual([]);
    });

    it("pagamento sem o nome de quem recebe: quem pediu lê o motivo, e nenhum pedido é aberto", async () => {
      const original = ToolRegistry.prototype.resolveToolsForContext;
      vi.spyOn(ToolRegistry.prototype, "resolveToolsForContext").mockImplementation(async function (this: ToolRegistry, entrada) {
        const r = await original.call(this, entrada);
        const pagar = r.tools.erp_pagar_titulo;
        if (pagar) pagar.execute = async () => toolError(RECEBEDOR_SEM_NOME, "sem nome");
        return r;
      });
      const saiu = await s.diz(s.escritorio, PEDIR("TIT-1", "900,00"));
      expect(saiu.map((x) => [x.para, x.texto])).toEqual([[s.escritorio.telefone, PAGAMENTO_SEM_NOME]]);
      expect(await s.store.liberacao.listarPedidos(s.org)).toEqual([]);
    });

    it("áudio, legenda e reação não decidem nem mudam preferência", async () => {
      const { aviso, codigo } = await pedir();
      ouvido.texto = `Libera ${codigo}`;
      expect((await s.diz(s.dono, "", { audio: true })).map((x) => x.texto)).toEqual([expect.stringContaining("Áudio e reação não valem.")]);
      ouvido.texto = "parar";
      expect((await s.diz(s.dono, "", { audio: true })).map((x) => x.texto).join()).not.toContain("parei de te mandar");
      expect((await s.diz(s.dono, `LIBERA ${codigo}`, { foto: jpeg("recibo") })).map((x) => x.texto)).toEqual([expect.stringContaining("Para decidir, escreva")]);
      expect((await s.diz(s.dono, "parar", { foto: jpeg("curral") })).map((x) => x.texto).join()).not.toContain("parei de te mandar");
      const antes = s.livro.length;
      await s.b.webhook(reacao(s.dono, aviso, "👍"));
      expect(s.livro.slice(antes).map((x) => [x.para, x.texto])).toEqual([[s.dono.telefone, expect.stringContaining("Áudio e reação não valem.")]]);
      expect(await s.store.envios.lerPreferencia(s.org, s.dono.id)).toMatchObject({ paradoEm: null, pausadoAte: null });
      expect(await situacao(codigo)).toBe("aberta");
      expect(s.erp.chamadas).toEqual([]);
    });

    it("o histórico não guarda comando nem código, e o reenvio do provedor não repete nada", async () => {
      const { codigo } = await pedir();
      const id = "entrada_repetida";
      await s.diz(s.dono, `LIBERA ${codigo}`, { id });
      expect(await s.diz(s.dono, `LIBERA ${codigo}`, { id, em: s.b })).toEqual([]);
      await s.diz(s.dono, "SIM");
      expect(await historico()).not.toMatch(new RegExp(`LIBERA|${codigo}`));
      expect(s.erp.chamadas).toHaveLength(1);
    });

    it("vinte disputas entre duas instâncias: cada pedido executa uma vez, e cada pessoa recebe um resultado", async () => {
      for (let i = 1; i <= 20; i++) {
        as("2027-03-01", `${String(8 + Math.floor(i / 6)).padStart(2, "0")}:${String((i % 6) * 10).padStart(2, "0")}`);
        const { codigo } = await pedir(`TIT-${i}`, "50.000,01");
        await Promise.all([s.diz(s.dono, `LIBERA ${codigo}`), s.diz(s.socia, `LIBERA ${codigo}`, { em: s.b })]);
        await Promise.all([s.diz(s.dono, "SIM"), s.diz(s.socia, "SIM", { em: s.b })]);
        expect(s.erp.chamadas).toHaveLength(i);
        const finais = s.livro.filter((x) => x.texto.includes(codigo) && /conclu[ií]d/.test(x.texto)).map((x) => x.para);
        expect(finais.sort()).toEqual([s.dono, s.socia, s.escritorio].map((p) => p.telefone).sort());
      }
      expect(new Set(s.erp.chamadas.map((c) => c.titulo)).size).toBe(20);
    }, 60_000);
  },
  { now },
);

it("caso:I03 e caso:I04 produção sem segredo não sobe, nem com a chave de desenvolvimento ligada", () => {
  const base = {
    NODE_ENV: "production",
    DATABASE_URL: "postgresql://usuario:senha@localhost:5432/maxima",
    CREDENTIALS_ENCRYPTION_KEY: "a".repeat(64),
    MASTRA_ADMIN_API_TOKEN: "token-de-producao-com-mais-de-24-caracteres",
  };
  expect(() => loadConfig(base)).toThrowError(ConfigError);
  expect(() => loadConfig({ ...base, WHATSAPP_WEBHOOK_ALLOW_UNSIGNED: "true" })).toThrowError(/WHATSAPP_WEBHOOK_SECRET/);
  const { whatsapp } = loadConfig({ ...base, WHATSAPP_WEBHOOK_SECRET: "segredo-producao", WHATSAPP_WEBHOOK_ALLOW_UNSIGNED: "true" });
  expect(whatsapp).toMatchObject({ webhookSecret: "segredo-producao", allowUnsignedWebhooks: false });
});
