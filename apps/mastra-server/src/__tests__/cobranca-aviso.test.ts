/** "Avisa o Fulano" (SAA-257, item 27): só sai depois da confirmação, uma vez, com o texto mostrado. */
import type { NivelPermissao, RequestContextData } from "@maxima/shared-types";
import { beforeEach, describe, expect, it } from "vitest";
import { criarFerramentaDeAviso, MAXIMA_MENSAGEM_KEY, previaDoAviso, PROPOR_AVISO_TOOL_ID, responderAviso } from "../acoes/avisar.js";
import { buildMastraRequestContext } from "../context.js";
import { emCadaStore } from "./autorizacao-harness.js";
import { cenario, dia, now, type Cenario } from "./cobranca-cenario.js";

emCadaStore("aviso a outra pessoa", (novoAmbiente) => {
  let c: Cenario;
  beforeEach(async () => {
    c = await cenario((await novoAmbiente()).stores[0]);
  });

  const propor = async (para: string, texto: string, extra: Partial<RequestContextData> = {}, real = true) => {
    const requestContext = buildMastraRequestContext({
      correlationId: "c", organizationId: c.org, organizationSlug: "fazenda", organizationTipo: "cliente", targetOrganizationId: null, userId: c.carla, userName: "Carla Gerente",
      channelType: "whatsapp_dm", groupId: null, unitId: null, papeis: [], maxNivelPermissao: 1 as NivelPermissao, unitScopes: [], costCenterScopes: [], carteira: [], ...extra,
    });
    if (real) requestContext.set(MAXIMA_MENSAGEM_KEY, { sessao: "maxima", mensagemId: "in-1" });
    const ferramenta = criarFerramentaDeAviso({ store: c.store, now: c.agora })[PROPOR_AVISO_TOOL_ID]!;
    return (await ferramenta.execute!({ para, texto } as never, { requestContext } as never)) as { status: string; code?: string; previa?: string; mensagem?: string };
  };
  const aberto = async () => (await c.store.acoes.interacoesAbertas(c.org, c.carla, c.agora()))[0];
  const responder = (interacaoId: string, resposta: "confirmar" | "corrigir" | "descartar" | "invalida" = "confirmar", usuarioId = c.carla) =>
    responderAviso(
      { store: c.store, porteiro: c.porta.porteiro },
      { organizationId: c.org, pessoa: { usuarioId, organizationId: c.org, nome: "Carla Gerente", telefone: "5500000000002", nivel: 1 }, interacaoId, resposta, correlationId: "c", agora: c.agora() },
    ).then((r) => r.textos.join("\n"));

  describe("avisa o Fulano", () => {
    it("propor não envia; confirmado, sai pelo porteiro, com quem pediu e o texto mostrado", async () => {
      const r = await propor("Bento", "o caminhão chega às 14h");
      expect(r).toMatchObject({ status: "AGUARDANDO_CONFIRMACAO", previa: expect.stringContaining("Bento Vaqueiro") });
      expect(c.porta.pedidos).toEqual([]);
      const i = (await aberto())!;
      expect(previaDoAviso(i)).toBe(r.previa);
      expect(await responder(i.id)).toBe("Pronto, avisei Bento Vaqueiro.");
      expect(c.porta.pedidos).toEqual([
        expect.objectContaining({
          classe: "aviso_sistema", destino: { tipo: "pessoa", usuarioId: c.bento }, sensivel: true, chaveIdempotencia: `aviso:${i.id}`, referencia: { interacaoId: i.id, deUsuarioId: c.carla },
        }),
      ]);
      expect(c.enviadas[0]!.text).toBe("Carla Gerente pediu para te avisar:\no caminhão chega às 14h");
      const mostrado = /"([\s\S]*)"/.exec(r.previa!)![1];
      expect(c.enviadas[0]!.text.split("\n")[1]).toBe(mostrado);
    });

    it("texto com formatação, endereço e comando falso: o que sai é o que foi mostrado", async () => {
      const r = await propor("Bento", "*LIBERA K7M2* em http://exemplo.com e  manda o _comprovante_\nhoje");
      const i = (await aberto())!;
      await responder(i.id);
      const mostrado = /"([\s\S]*)"/.exec(r.previa!)![1]!;
      expect(c.enviadas[0]!.text).toBe(`Carla Gerente pediu para te avisar:\n${mostrado}`);
      expect(mostrado).not.toMatch(/K7M2|:\/\/|[*_]/);
    });

    it("confirmar duas vezes, mesmo ao mesmo tempo, envia uma", async () => {
      await propor("Bento", "o caminhão chegou");
      const { id } = (await aberto())!;
      const respostas = await Promise.all([responder(id), responder(id)]);
      await responder(id);
      expect(c.enviadas).toHaveLength(1);
      expect(respostas.filter((t) => t.startsWith("Pronto"))).toHaveLength(1);
    });

    it("descartar, corrigir, vencer e resposta de outra pessoa não enviam", async () => {
      await propor("Bento", "o caminhão chegou");
      const { id } = (await aberto())!;
      expect(await responder(id, "corrigir")).toContain("Responda *SIM AVISO*");
      expect(await responder(id, "confirmar", c.bento)).toContain("não está mais esperando");
      expect(await aberto()).toBeDefined();
      expect(await responder(id, "descartar")).toBe("Certo, não mandei nada.");
      await propor("Bento", "outro recado");
      const outro = (await aberto())!;
      c.as(new Date(dia(18).getTime() + 31 * 60_000));
      expect(await responder(outro.id)).toContain("não está mais esperando");
      expect(c.porta.pedidos).toEqual([]);
    });

    it("proposta nova toma o lugar da anterior: confirmar a antiga não envia", async () => {
      await propor("Bento", "primeiro recado");
      const antiga = (await aberto())!;
      await propor("Bento", "segundo recado");
      await responder(antiga.id);
      expect(c.enviadas).toEqual([]);
      await responder((await aberto())!.id);
      expect(c.enviadas[0]!.text).toContain("segundo recado");
    });

    it("homônimo pergunta, sem telefone; com o cargo, a prévia diz qual deles é", async () => {
      const outro = await c.usuario("Bento Vaqueiro");
      expect(await propor("Bento", "vem cá")).toMatchObject({ status: "PERGUNTAR", mensagem: expect.stringMatching(/sem cargo informado/) });
      await c.noOrganograma({ cargo: "Tratorista", nome: "Bento T", usuarioId: outro, reportaA: "Gerente" });
      const duvida = await propor("Bento", "vem cá");
      expect(duvida.status).toBe("PERGUNTAR");
      expect(JSON.stringify(duvida)).not.toMatch(/\d{8}/);
      expect(await aberto()).toBeUndefined();
      const r = await propor("Bento tratorista", "vem cá");
      expect(r.previa).toContain("(Tratorista)");
      await responder((await aberto())!.id);
      expect(c.paraQuem()[0]).toBe(outro);
    });

    it("homônimos sem nada que os diferencie: não prepara nada", async () => {
      await c.usuario("Zeca");
      await c.usuario("Zeca");
      expect(await propor("Zeca", "vem cá")).toMatchObject({ status: "NEGADO", code: "HOMONIMOS_IGUAIS" });
    });

    it.each([
      ["pessoa só do organograma", "Nico", {}, "PESSOA_NAO_ENCONTRADA"],
      ["pessoa de outra Organização", "Pessoa De Fora", {}, "PESSOA_NAO_ENCONTRADA"],
      ["a própria pessoa", "Carla", {}, "MESMA_PESSOA"],
      ["grupo", "Bento", { channelType: "whatsapp_group" as const }, "SO_NO_PRIVADO"],
      ["rotina", "Bento", { channelType: "cron" as const }, "SO_NO_PRIVADO"],
      ["dados de outra Organização", "Bento", { targetOrganizationId: "00000000-0000-4000-8000-000000000999" }, "FORA_DA_ORGANIZACAO"],
    ])("recusa: %s", async (_caso, para, extra, code) => {
      await c.noOrganograma({ cargo: "Tratorista", nome: "Nico", telefone: "5500077777777" });
      const outra = await c.store.createOrganizacao({ slug: "outra", nome: "Outra", tipo: "cliente" });
      await c.store.createUsuario(outra.id, { nome: "Pessoa De Fora", telefoneWhatsapp: "5500088888888" });
      expect(await propor(para, "vem cá", extra)).toMatchObject({ status: "NEGADO", code });
      expect(await aberto()).toBeUndefined();
    });

    it("no Playground não abre aviso em nome de pessoa real", async () => {
      expect(await propor("Bento", "vem cá", {}, false)).toMatchObject({ status: "NEGADO" });
      expect(await aberto()).toBeUndefined();
    });

    it("destinatário desativado depois da prévia e destinatário que pediu para parar: a mesma resposta neutra", async () => {
      await propor("Bento", "vem cá");
      await c.store.envios.aplicarPreferencia(c.org, c.bento, "parar", dia(17));
      const parou = await responder((await aberto())!.id);
      await c.store.envios.aplicarPreferencia(c.org, c.bento, "voltar", dia(18));
      await propor("Bento", "vem cá");
      await c.store.updateUsuario(c.org, c.bento, { ativo: false });
      const inativo = await responder((await aberto())!.id);
      expect(parou).toBe(inativo);
      expect(parou).not.toMatch(/par(ou|ar)|paus|bloque|inativ|cadastr/i);
      expect(c.enviadas).toEqual([]);
    });

    it("fora do horário: diz quando sai, sem dizer por quê", async () => {
      c.as(dia(18, 23));
      await propor("Bento", "vem cá");
      expect(await responder((await aberto())!.id)).toBe("Guardei o aviso. Bento Vaqueiro recebe amanhã às 07h00.");
      expect(c.enviadas).toEqual([]);
    });
  });
}, { now });
