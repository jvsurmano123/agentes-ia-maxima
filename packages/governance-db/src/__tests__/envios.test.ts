/**
 * Porteiro de envio (ADR-0020, SAA-257): uma chave sai uma vez, recusa certa volta, dúvida nunca, e o texto
 * some quando não precisa mais esperar. A mesma suíte roda em memória e, com GOVERNANCE_DB_TEST_URL, no Postgres.
 */
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  ESPERA_ENTRE_TENTATIVAS_MS,
  RESERVA_ENTREGA_MS,
  type DecisaoDeEnvio,
  type EnvioComConteudo,
  type EstadoDoEnvio,
  type NovoEnvio,
  type ParecerDeEnvio,
} from "../index.js";
import { runMigrations } from "../migrate.js";
import { InMemoryGovernanceStore, PostgresGovernanceStore, type GovernanceStore } from "../repository.js";

const KEY_HEX = "0f1e2d3c4b5a69788796a5b4c3d2e1f00112233445566778899aabbccddeeff0";
const AGORA = new Date("2026-12-17T10:00:00.000Z");
const MIN = 60_000;
const DIA = 24 * 60 * MIN;
const apos = (ms: number, base = AGORA) => new Date(base.getTime() + ms);
const FUSO = "America/Sao_Paulo";
const OPERADOR = randomUUID();

const enviar = (): ParecerDeEnvio => ({ efetivo: true, decisao: { tipo: "enviar" } });
const adiar = (ate = apos(60 * MIN)) => (): ParecerDeEnvio => ({ efetivo: true, decisao: { tipo: "adiar", ate, motivo: "fora_do_horario" } });
const bloquear = (motivo: string) => (): ParecerDeEnvio => ({ efetivo: true, decisao: { tipo: "bloquear", motivo } });
const sai = (): DecisaoDeEnvio => ({ tipo: "enviar" });
const juntar = (envios: EnvioComConteudo[]) => {
  const juntas = envios.slice(0, 3);
  return { quantas: juntas.length, conteudo: { texto: juntas.map((e) => e.conteudo.texto).join(" | "), partes: juntas.map((e) => ({ envioId: e.id, texto: e.conteudo.texto })) } };
};

function contrato(nome: string, obter: () => GovernanceStore) {
  describe(`${nome} — envios`, () => {
    let store: GovernanceStore;
    let org: string;
    let outra: string;
    let pessoa: string;

    const novaPessoa = async (orgId = org) =>
      (await store.createUsuario(orgId, { nome: "Pessoa de teste", telefoneWhatsapp: `55000${randomInt(1e7, 1e8)}` })).id;
    const novo = (extra: Partial<NovoEnvio> = {}): NovoEnvio => ({
      chaveIdempotencia: `rotina:${randomUUID()}`,
      classe: "rotina",
      origem: "rotina:teste",
      correlationId: "correlacao",
      destino: { tipo: "pessoa", id: pessoa },
      pessoa: { id: pessoa, organizationId: org },
      sensivel: false,
      nivelMinimo: 0,
      conteudo: { texto: "Bom dia" },
      valeAte: apos(45 * MIN),
      agora: AGORA,
      ...extra,
    });
    const para = (id: string, organizationId = org) => ({ destino: { tipo: "pessoa" as const, id }, pessoa: { id, organizationId } });
    const reservar = async (extra: Partial<NovoEnvio> = {}, decidir: (e: EstadoDoEnvio) => ParecerDeEnvio = enviar) =>
      store.envios.reservarEnvio(org, novo(extra), decidir);
    const ver = async (id: string) => (await store.envios.obterEnvio(org, id))!;
    const eventos = async (eventType: string) => (await store.listAuditLogs(org, { eventType, limit: 200 })).map((l) => l.payload);
    const recusado = async (extra: Partial<NovoEnvio> = {}) => {
      const { envio } = await reservar(extra);
      expect(await store.envios.iniciarEntrega(org, envio.id, AGORA)).toBe(true);
      return (await store.envios.concluirEntrega(org, envio.id, { tipo: "falhou" }, AGORA))!;
    };
    const aceito = async (em: Date, extra: Partial<NovoEnvio> = {}) => {
      const { envio } = await reservar({ agora: em, valeAte: apos(DIA, em), ...extra });
      expect(await store.envios.iniciarEntrega(org, envio.id, em)).toBe(true);
      const providerMessageId = `MSG${randomBytes(8).toString("hex")}`;
      return (await store.envios.concluirEntrega(org, envio.id, { tipo: "aceita", sessao: "numero-teste", providerMessageId }, em))!;
    };
    const aplicando = () => store.envios.definirConfiguracaoEnvio(org, { modo: "aplicar" }, OPERADOR);
    const sair = (agora: Date, reavaliar: (e: EnvioComConteudo, s: EstadoDoEnvio) => DecisaoDeEnvio = sai, id = pessoa) =>
      store.envios.prepararSaida(org, { destino: { tipo: "pessoa", id }, agora, valeAte: apos(45 * MIN, agora) }, reavaliar, juntar);

    beforeEach(async () => {
      store = obter();
      const s = randomBytes(4).toString("hex");
      org = (await store.createOrganizacao({ slug: `envio-a-${s}`, nome: "Fazenda A", tipo: "cliente" })).id;
      outra = (await store.createOrganizacao({ slug: `envio-b-${s}`, nome: "Fazenda B", tipo: "cliente" })).id;
      pessoa = await novaPessoa();
    });

    describe("reserva", () => {
      it("a mesma chave ao mesmo tempo reserva uma vez, mesmo para destinos diferentes", async () => {
        const colega = await novaPessoa();
        const chaveIdempotencia = "rotina:unica";
        const rs = await Promise.all(Array.from({ length: 6 }, (_, i) => reservar({ chaveIdempotencia, ...para(i % 2 ? pessoa : colega) })));
        expect(rs.filter((r) => r.tipo === "enviar")).toHaveLength(1);
        expect(rs.filter((r) => r.tipo === "duplicado")).toHaveLength(5);
        expect(new Set(rs.map((r) => r.envio.id)).size).toBe(1);
        expect(await store.envios.listarEnvios(org)).toHaveLength(1);
        const na = await store.envios.reservarEnvio(outra, novo({ chaveIdempotencia, destino: { tipo: "grupo", id: randomUUID() }, pessoa: null }), enviar);
        expect(na.tipo).toBe("enviar");
      });

      it("bloqueio fecha a chave; medição não fecha e pode se repetir", async () => {
        const chaveIdempotencia = "rotina:medida";
        const medir = (): ParecerDeEnvio => ({ efetivo: false, decisao: { tipo: "enviar" } });
        expect((await reservar({ chaveIdempotencia }, medir)).tipo).toBe("registrado");
        const medida = await reservar({ chaveIdempotencia }, medir);
        expect(medida.envio).toMatchObject({ efetivo: false, entrega: null });
        expect(await store.envios.iniciarEntrega(org, medida.envio.id, AGORA)).toBe(false);
        expect((await reservar({ chaveIdempotencia }, bloquear("destino_invalido"))).tipo).toBe("bloqueado");
        expect((await reservar({ chaveIdempotencia })).tipo).toBe("duplicado");
      });

      it("a decisão recebe modo, horário, preferência e o freio da mesma origem no mesmo destino", async () => {
        await store.envios.definirConfiguracaoEnvio(org, { modo: "aplicar", horario: { abre: 480, fecha: 1080 } }, OPERADOR);
        await store.envios.aplicarPreferencia(org, pessoa, "so_tarde", AGORA);
        await reservar({ agora: apos(-60 * MIN) });
        await reservar({ agora: apos(-59 * MIN) });
        await recusado();
        await reservar({ origem: "rotina:outra" });
        await reservar(para(await novaPessoa()));
        await reservar({}, bloquear("freio_anti_defeito"));
        const vistos: EstadoDoEnvio[] = [];
        await reservar({}, (estado) => (vistos.push(estado), enviar()));
        expect(vistos).toEqual([
          {
            configuracao: { modo: "aplicar", horario: { abre: 480, fecha: 1080 } },
            preferencia: expect.objectContaining({ usuarioId: pessoa, soTarde: true, paradoEm: null }),
            enviosNaUltimaHora: 1,
            registroAnterior: null,
          },
        ]);
      });

      it("lê a preferência de quem é de outra Organização, na Organização da pessoa", async () => {
        const visitante = await novaPessoa(outra);
        await store.envios.aplicarPreferencia(outra, visitante, "parar", AGORA);
        let paradoEm: Date | null | undefined;
        const r = await reservar(para(visitante, outra), ({ preferencia }) => ((paradoEm = preferencia?.paradoEm), enviar()));
        expect(paradoEm).toEqual(AGORA);
        expect(await ver(r.envio.id)).toMatchObject({ organizationId: org, pessoaOrganizationId: outra });
      });

      it("se a decisão lança, nada fica gravado", async () => {
        await expect(
          reservar({}, () => {
            throw new RangeError("fuso inválido");
          }),
        ).rejects.toThrow("fuso inválido");
        expect(await store.envios.listarEnvios(org)).toEqual([]);
        expect(await eventos("porteiro.decisao")).toEqual([]);
      });

      it("a auditoria explica a decisão sem o texto; liberação não deixa nem o hash", async () => {
        const decidir = (): ParecerDeEnvio => ({ ...enviar(), calculada: { tipo: "bloquear", motivo: "freio_anti_defeito" } });
        const aviso = await reservar({ classe: "aviso_sistema", conteudo: { texto: "Texto que não pode vazar" } }, decidir);
        const pedido = await reservar({ classe: "liberacao", conteudo: { texto: "LIBERA 7K2M" } });
        const trilha = await eventos("porteiro.decisao");
        expect(trilha).toContainEqual(
          expect.objectContaining({ envioId: aviso.envio.id, decisao: "enviar", calculada: { tipo: "bloquear", motivo: "freio_anti_defeito" }, textoTamanho: 24 }),
        );
        expect(trilha).toContainEqual(expect.objectContaining({ envioId: pedido.envio.id, textoHash: null }));
        expect(JSON.stringify(trilha)).not.toMatch(/vazar|7K2M/);
      });

      it("destino solto, pessoa trocada e Organização inexistente são recusados", async () => {
        await expect(reservar({ destino: { tipo: "teste", id: "5500000000000@c.us" }, pessoa: null })).rejects.toMatchObject({ code: "ENTRADA_INVALIDA" });
        await expect(reservar({ pessoa: { id: randomUUID(), organizationId: org } })).rejects.toMatchObject({ code: "ENTRADA_INVALIDA" });
        const semPessoa = novo({ destino: { tipo: "grupo", id: randomUUID() }, pessoa: null });
        await expect(store.envios.reservarEnvio(randomUUID(), semPessoa, enviar)).rejects.toMatchObject({ code: "NAO_ENCONTRADO" });
      });
    });

    describe("entrega", () => {
      it("uma instância só inicia, e a aceita encerra a chave", async () => {
        const { envio } = await reservar();
        const inicios = await Promise.all([1, 2, 3, 4].map(() => store.envios.iniciarEntrega(org, envio.id, AGORA)));
        expect(inicios.filter(Boolean)).toHaveLength(1);
        const fim = await store.envios.concluirEntrega(org, envio.id, { tipo: "aceita", sessao: "s", providerMessageId: "M1" }, apos(MIN));
        expect(fim).toMatchObject({ entrega: "aceita", tentativas: 1, enviadoEm: apos(MIN), entregueEm: null, lidaEm: null });
        expect(await store.envios.concluirEntrega(org, envio.id, { tipo: "falhou" }, apos(MIN))).toBeNull();
        expect((await reservar({ chaveIdempotencia: envio.chaveIdempotencia })).tipo).toBe("duplicado");
      });

      it("recusa certa volta na mesma linha, com o texto guardado, até 3 tentativas", async () => {
        const { id } = await recusado();
        for (const tentativa of [2, 3]) {
          const quando = apos((tentativa - 1) * ESPERA_ENTRE_TENTATIVAS_MS);
          expect((await store.envios.trabalhoDeEnvio(org, apos(-1, quando))).aRepetir).toEqual([]);
          expect(await store.envios.iniciarEntrega(org, id, apos(-1, quando))).toBe(false);
          expect((await store.envios.trabalhoDeEnvio(org, quando)).aRepetir).toMatchObject([{ id, conteudo: { texto: "Bom dia" } }]);
          expect(await store.envios.iniciarEntrega(org, id, quando)).toBe(true);
          expect(await store.envios.concluirEntrega(org, id, { tipo: "falhou" }, quando)).toMatchObject({ entrega: "falhou", tentativas: tentativa });
        }
        expect((await ver(id)).proximaTentativaEm).toBeNull();
        expect((await store.envios.trabalhoDeEnvio(org, apos(40 * MIN))).aRepetir).toEqual([]);
        expect(await store.envios.iniciarEntrega(org, id, apos(40 * MIN))).toBe(false);
        expect(await store.envios.listarEnvios(org)).toHaveLength(1);
      });

      it("dúvida nunca repete, nem com a mesma chave; a resposta que chega tarde ainda vale", async () => {
        const { envio } = await reservar();
        await store.envios.iniciarEntrega(org, envio.id, AGORA);
        await store.envios.concluirEntrega(org, envio.id, { tipo: "incerta" }, AGORA);
        expect(await store.envios.iniciarEntrega(org, envio.id, apos(10 * MIN))).toBe(false);
        expect((await store.envios.trabalhoDeEnvio(org, apos(10 * MIN))).aRepetir).toEqual([]);
        expect((await reservar({ chaveIdempotencia: envio.chaveIdempotencia, agora: apos(10 * MIN) })).tipo).toBe("duplicado");
        expect((await store.envios.listarEnvios(org, { entregas: ["incerta"] })).map((e) => e.id)).toEqual([envio.id]);
        const tarde = await store.envios.concluirEntrega(org, envio.id, { tipo: "aceita", sessao: "s", providerMessageId: null }, apos(11 * MIN));
        expect(tarde?.entrega).toBe("aceita");
      });

      it("cobrança e liberação recusadas não voltam sozinhas; a mesma chave retoma com o texto de quem chama", async () => {
        for (const classe of ["cobranca", "liberacao"] as const) {
          const { id, chaveIdempotencia } = await recusado({ classe, chaveIdempotencia: `${classe}:1` });
          expect((await store.envios.trabalhoDeEnvio(org, apos(30 * MIN))).aRepetir).toEqual([]);
          const r = await reservar({ classe, chaveIdempotencia, conteudo: { texto: "Remontado" }, agora: apos(MIN) });
          expect(r).toMatchObject({ tipo: "enviar", envio: { id }, conteudo: { texto: "Remontado" } });
          expect(await store.envios.iniciarEntrega(org, id, apos(MIN))).toBe(true);
          expect((await reservar({ classe, chaveIdempotencia, agora: apos(MIN) })).tipo).toBe("duplicado");
        }
      });

      it("queda antes do canal vira falhou e volta; depois de iniciar vira incerta e não volta", async () => {
        const [antes, depois] = [await reservar(), await reservar()];
        await store.envios.iniciarEntrega(org, depois.envio.id, AGORA);
        const venceu = apos(RESERVA_ENTREGA_MS);
        expect(await store.envios.encerrarEntregasVencidas(org, apos(-1, venceu))).toEqual({ falhou: 0, incerta: 0 });
        expect((await store.envios.trabalhoDeEnvio(org, venceu)).vencidas).toBe(2);
        expect(await store.envios.encerrarEntregasVencidas(org, venceu)).toEqual({ falhou: 1, incerta: 1 });
        expect(await store.envios.encerrarEntregasVencidas(org, venceu)).toEqual({ falhou: 0, incerta: 0 });
        const repetir = (await store.envios.trabalhoDeEnvio(org, apos(ESPERA_ENTRE_TENTATIVAS_MS, venceu))).aRepetir;
        expect(repetir.map((e) => e.id)).toEqual([antes.envio.id]);
        expect(await ver(depois.envio.id)).toMatchObject({ entrega: "incerta", motivo: "interrompida" });
        expect(await eventos("porteiro.entrega")).toHaveLength(2);
      });

      it("repetição que perde o prazo não sai e solta o texto", async () => {
        const { id } = await recusado();
        const fim = apos(45 * MIN);
        expect(await store.envios.iniciarEntrega(org, id, fim)).toBe(false);
        expect((await store.envios.trabalhoDeEnvio(org, fim)).vencidas).toBe(1);
        await store.envios.encerrarEntregasVencidas(org, fim);
        expect(await ver(id)).toMatchObject({ entrega: "falhou", proximaTentativaEm: null, motivo: "sem_prazo" });
        expect((await store.envios.trabalhoDeEnvio(org, fim)).vencidas).toBe(0);
      });

      it("veto depois de iniciar cancela com o motivo e fecha a chave", async () => {
        const { envio } = await reservar();
        await store.envios.iniciarEntrega(org, envio.id, AGORA);
        const fim = await store.envios.concluirEntrega(org, envio.id, { tipo: "cancelada", motivo: "rotina_mudou" }, AGORA);
        expect(fim).toMatchObject({ entrega: "cancelada", motivo: "rotina_mudou" });
        expect((await reservar({ chaveIdempotencia: envio.chaveIdempotencia, agora: apos(10 * MIN) })).tipo).toBe("duplicado");
      });
    });

    describe("adiadas", () => {
      const ABRE = apos(60 * MIN);
      const adiada = async (texto: string, extra: Partial<NovoEnvio> = {}) => (await reservar({ conteudo: { texto }, ...extra }, adiar())).envio;

      it("saem juntas, do maior valor para o menor, uma vez só entre duas instâncias", async () => {
        await aplicando();
        const semValor = await adiada("sem valor", { classe: "aviso_sistema", nivelMinimo: 3 });
        const menor = await adiada("menor", { valorReais: 10.5 });
        const maior = await adiada("maior", { valorReais: 900, classe: "cobranca", sensivel: true });
        expect((await store.envios.trabalhoDeEnvio(org, apos(-1, ABRE))).adiadas).toEqual([]);
        expect((await store.envios.trabalhoDeEnvio(org, ABRE)).adiadas).toHaveLength(3);
        const saidas = (await Promise.all([sair(ABRE), sair(ABRE)])).filter((s) => s !== null);
        expect(saidas).toHaveLength(1);
        const { envio, conteudo, filhas } = saidas[0]!;
        expect(conteudo.texto).toBe("maior | menor | sem valor");
        expect(filhas.map((f) => f.id)).toEqual([maior.id, menor.id, semValor.id]);
        expect(envio).toMatchObject({ classe: "aviso_sistema", entrega: "pendente", sensivel: true, nivelMinimo: 3, referencia: { envios: filhas.map((f) => f.id) } });
        expect(await ver(menor.id)).toMatchObject({ agrupadaEm: envio.id, entrega: null });
        expect((await reservar({ chaveIdempotencia: menor.chaveIdempotencia, agora: ABRE })).tipo).toBe("duplicado");
        await store.envios.iniciarEntrega(org, envio.id, ABRE);
        await store.envios.concluirEntrega(org, envio.id, { tipo: "falhou" }, ABRE);
        const repetir = (await store.envios.trabalhoDeEnvio(org, apos(ESPERA_ENTRE_TENTATIVAS_MS, ABRE))).aRepetir;
        expect(repetir).toMatchObject([{ id: envio.id, conteudo: { texto: "maior | menor | sem valor" } }]);
      });

      it("a que não coube segue adiada, com o texto, e sai na próxima", async () => {
        await aplicando();
        for (const [i, texto] of ["a", "b", "c", "d"].entries()) await adiada(texto, { valorReais: 100 - i });
        const primeira = await sair(ABRE);
        expect(primeira?.conteudo.texto).toBe("a | b | c");
        expect((await store.envios.trabalhoDeEnvio(org, ABRE)).adiadas).toMatchObject([{ decisao: "adiar", adiadoDesde: AGORA, conteudo: { texto: "d" } }]);
        expect(await sair(ABRE)).toMatchObject({ conteudo: { texto: "d" } });
        expect(await sair(ABRE)).toBeNull();
      });

      it("tirar da conjunta bloqueia só a escolhida, uma vez", async () => {
        await aplicando();
        const [a, b] = [await adiada("a", { valorReais: 9 }), await adiada("b")];
        const { envio } = (await sair(ABRE))!;
        for (let i = 0; i < 2; i += 1) await store.envios.tirarDaConjunta(org, envio.id, [{ id: b.id, motivo: "deixou_de_valer" }], ABRE);
        expect(await ver(b.id)).toMatchObject({ decisao: "bloquear", motivo: "deixou_de_valer", agrupadaEm: null });
        expect(await ver(a.id)).toMatchObject({ decisao: "enviar", agrupadaEm: envio.id });
        expect(await ver(envio.id)).toMatchObject({ entrega: "pendente", referencia: { envios: [a.id] } });
        const solta = await adiada("solta");
        await store.envios.tirarDaConjunta(org, envio.id, [{ id: solta.id, motivo: "x" }], ABRE);
        expect((await ver(solta.id)).decisao).toBe("adiar");
      });

      it("horário que fecha depois de iniciar devolve à fila, com texto e o primeiro adiamento; liberação não guarda", async () => {
        await aplicando();
        for (const classe of ["cobranca", "liberacao_relogio"] as const) {
          const { envio } = await reservar({ classe });
          const espera = { tipo: "adiada", ate: ABRE, motivo: "fora_do_horario", conteudo: { texto: "Bom dia" } } as const;
          expect(await store.envios.concluirEntrega(org, envio.id, espera, AGORA)).toBeNull();
          await store.envios.iniciarEntrega(org, envio.id, AGORA);
          expect(await store.envios.concluirEntrega(org, envio.id, espera, AGORA)).toMatchObject({ decisao: "adiar", entrega: null, adiadoDesde: AGORA, adiadoAte: ABRE, tentativas: 0 });
        }
        expect((await store.envios.trabalhoDeEnvio(org, ABRE)).adiadas).toMatchObject([{ classe: "cobranca", conteudo: { texto: "Bom dia" } }]);
        expect(await sair(ABRE)).toMatchObject({ envio: { entrega: "pendente" }, conteudo: { texto: "Bom dia" } });
      });

      it("em `registrar` só sai o que não depende do modo", async () => {
        await adiada("rotina");
        await adiada("aviso", { classe: "aviso_sistema" });
        expect((await store.envios.trabalhoDeEnvio(org, ABRE)).adiadas).toMatchObject([{ classe: "aviso_sistema" }]);
        expect((await sair(ABRE))?.conteudo.texto).toBe("aviso");
        expect(await sair(ABRE)).toBeNull();
      });

      it("uma só sai com o texto original; com anexo sai sozinha", async () => {
        await aplicando();
        const mediaUrl = "https://exemplo.com/a.pdf";
        const anexo = await adiada("anexo", { valorReais: 500, conteudo: { texto: "anexo", mediaUrl } });
        const simples = await adiada("simples");
        expect(await sair(ABRE)).toMatchObject({ envio: { id: anexo.id, entrega: "pendente" }, conteudo: { texto: "anexo", mediaUrl } });
        expect(await sair(ABRE)).toMatchObject({ envio: { id: simples.id, entrega: "pendente" }, conteudo: { texto: "simples" } });
        expect(await sair(ABRE)).toBeNull();
      });

      it("cada uma é reavaliada: a que caiu perde o texto, a adiada de novo mantém o primeiro adiamento", async () => {
        await aplicando();
        const [cai, espera, vai] = [await adiada("cai"), await adiada("espera"), await adiada("vai")];
        const amanha = apos(DIA, ABRE);
        const decisoes: Record<string, DecisaoDeEnvio> = {
          [cai.id]: { tipo: "bloquear", motivo: "acao_concluida" },
          [espera.id]: { tipo: "adiar", ate: amanha, motivo: "preferencia_pessoa" },
        };
        const anteriores: unknown[] = [];
        const s = await sair(ABRE, (e, estado) => (anteriores.push(estado.registroAnterior?.adiadoDesde), decisoes[e.id] ?? sai()));
        expect(s?.envio.id).toBe(vai.id);
        expect(anteriores).toEqual([AGORA, AGORA, AGORA]);
        expect(await ver(cai.id)).toMatchObject({ decisao: "bloquear", motivo: "acao_concluida" });
        expect(await ver(espera.id)).toMatchObject({ decisao: "adiar", adiadoDesde: AGORA, adiadoAte: amanha });
        expect((await store.envios.trabalhoDeEnvio(org, amanha)).adiadas.map((e) => e.id)).toEqual([espera.id]);
      });

      it("expira em 7 dias exatos, na limpeza ou na própria saída, e a chave continua fechada", async () => {
        await aplicando();
        const [a, b] = [await adiada("a"), await adiada("b", para(await novaPessoa()))];
        const limite = apos(7 * DIA);
        expect(await store.envios.expirarAdiadas(org, apos(-1, limite))).toBe(0);
        expect((await store.envios.trabalhoDeEnvio(org, limite))).toMatchObject({ adiadas: [], vencidas: 2 });
        expect(await sair(limite)).toBeNull();
        expect(await store.envios.expirarAdiadas(org, limite)).toBe(1);
        for (const { id } of [a, b]) expect(await ver(id)).toMatchObject({ decisao: "bloquear", motivo: "expirado" });
        expect((await reservar({ chaveIdempotencia: a.chaveIdempotencia, agora: limite, valeAte: apos(DIA, limite) })).tipo).toBe("duplicado");
      });

      it("a mesma chave reavalia a mesma linha; vencida, não sai", async () => {
        const a = await adiada("texto original");
        const vencida = await adiada("velha");
        const r = await reservar({ chaveIdempotencia: a.chaveIdempotencia, conteudo: { texto: "outro" }, agora: ABRE, valeAte: apos(DIA) });
        expect(r).toMatchObject({ tipo: "enviar", envio: { id: a.id }, conteudo: { texto: "texto original" } });
        expect(await reservar({ chaveIdempotencia: vencida.chaveIdempotencia, agora: apos(7 * DIA) })).toMatchObject({ tipo: "bloqueado", envio: { motivo: "expirado" } });
      });

      it("em `registrar` nada adiado sai nem acorda o agendador", async () => {
        await adiada("espera");
        expect(await sair(ABRE)).toBeNull();
        expect((await store.envios.trabalhoDeEnvio(org, ABRE)).adiadas).toEqual([]);
        await aplicando();
        expect((await sair(ABRE))?.conteudo.texto).toBe("espera");
      });

      it("liberação adiada não guarda texto e não entra na saída conjunta", async () => {
        await aplicando();
        const lembrete = await adiada("código", { classe: "liberacao_relogio" });
        expect(await sair(ABRE)).toBeNull();
        expect((await store.envios.trabalhoDeEnvio(org, ABRE)).adiadas).toEqual([]);
        const r = await reservar({ classe: "liberacao_relogio", chaveIdempotencia: lembrete.chaveIdempotencia, conteudo: { texto: "remontado" }, agora: ABRE, valeAte: apos(DIA) });
        expect(r).toMatchObject({ tipo: "enviar", envio: { id: lembrete.id }, conteudo: { texto: "remontado" } });
      });
    });

    describe("preferência", () => {
      it("vale o último comando pela hora da mensagem, e voltar limpa tudo", async () => {
        expect(await store.envios.lerPreferencia(org, pessoa)).toBeNull();
        const comando = async (c: Parameters<typeof store.envios.aplicarPreferencia>[2], em: Date) => store.envios.aplicarPreferencia(org, pessoa, c, em);
        expect(await comando("parar", AGORA)).toMatchObject({ aplicada: true, preferencia: { paradoEm: AGORA } });
        expect(await comando("pausar", apos(MIN))).toMatchObject({ preferencia: { paradoEm: null, pausadoAte: apos(MIN + 7 * DIA) } });
        expect(await comando("so_tarde", apos(2 * MIN))).toMatchObject({ preferencia: { pausadoAte: null, soTarde: true } });
        expect(await comando("parar", apos(MIN))).toMatchObject({ aplicada: false, preferencia: { paradoEm: null, soTarde: true } });
        await comando("voltar", apos(2 * MIN));
        expect(await store.envios.lerPreferencia(org, pessoa)).toMatchObject({ paradoEm: null, pausadoAte: null, soTarde: false });
        expect(await store.envios.lerPreferencia(outra, pessoa)).toBeNull();
        await expect(store.envios.aplicarPreferencia(outra, pessoa, "parar", AGORA)).rejects.toMatchObject({ code: "NAO_ENCONTRADO" });
        expect(await eventos("preferencia.envio")).toHaveLength(4);
      });

      it("parar derruba o que esperava pela pessoa, menos liberação, e não toca nas outras", async () => {
        const colega = await novaPessoa();
        const espera = (await reservar({}, adiar())).envio;
        const lembrete = (await reservar({ classe: "liberacao_relogio" }, adiar())).envio;
        const doColega = (await reservar(para(colega), adiar())).envio;
        const repeticao = await recusado();
        await store.envios.aplicarPreferencia(org, pessoa, "parar", apos(MIN));
        expect(await ver(espera.id)).toMatchObject({ decisao: "bloquear", motivo: "pessoa_pediu_parar" });
        expect(await ver(repeticao.id)).toMatchObject({ entrega: "cancelada", motivo: "pessoa_pediu_parar" });
        expect([(await ver(lembrete.id)).decisao, (await ver(doColega.id)).decisao]).toEqual(["adiar", "adiar"]);
        expect((await store.envios.trabalhoDeEnvio(org, apos(30 * MIN))).aRepetir).toEqual([]);
      });

      it("a última mensagem só avança e some com o cadastro", async () => {
        await store.envios.registrarMensagemDaPessoa(org, pessoa, apos(MIN));
        await store.envios.registrarMensagemDaPessoa(org, pessoa, AGORA);
        expect(await store.envios.lerPreferencia(org, pessoa)).toMatchObject({ ultimaMensagemEm: apos(MIN), comandoEm: null });
        await expect(store.envios.registrarMensagemDaPessoa(org, randomUUID(), AGORA)).rejects.toMatchObject({ code: "NAO_ENCONTRADO" });
        await store.deleteUsuario(org, pessoa);
        expect(await store.envios.lerPreferencia(org, pessoa)).toBeNull();
      });
    });

    describe("recibo antes do código", () => {
      const mensagem = { sessao: "numero-teste", providerMessageId: "MSG-CEDO" };
      const guardar = (estado: "entregue" | "lida" | "falhou", em: Date, agora = AGORA, dona = outra) =>
        store.envios.guardarRecibo(dona, { ...mensagem, estado, em }, agora);
      const lidos = async (agora = AGORA, dona = outra, m = mensagem) =>
        (await store.envios.lerRecibosGuardados(dona, m, agora)).map((r) => [r.estado, r.em.getTime() - AGORA.getTime()]);

      it("fica na Organização dona da sessão, em ordem, e só pela sessão e pela mensagem exatas", async () => {
        await guardar("lida", apos(2 * MIN));
        await guardar("entregue", apos(MIN));
        expect(await store.envios.lerRecibosGuardados(outra, mensagem, AGORA)).toEqual([
          { ...mensagem, estado: "entregue", em: apos(MIN) },
          { ...mensagem, estado: "lida", em: apos(2 * MIN) },
        ]);
        expect(await lidos(AGORA, org)).toEqual([]);
        expect(await lidos(AGORA, outra, { ...mensagem, sessao: "outro-numero" })).toEqual([]);
        expect(await lidos(AGORA, outra, { ...mensagem, providerMessageId: "MSG" })).toEqual([]);
      });

      it("repetido, mesmo ao mesmo tempo, é um só e vale a primeira hora", async () => {
        await Promise.all([3, 1, 2].map((m) => guardar("entregue", apos(m * MIN))));
        await guardar("entregue", apos(9 * MIN), apos(DIA));
        expect(await lidos()).toEqual([["entregue", MIN]]);
      });

      it("deixa de ser lido em 7 dias, e a repetição não o renova", async () => {
        await guardar("lida", AGORA);
        await guardar("lida", AGORA, apos(6 * DIA));
        expect(await lidos(apos(7 * DIA - 1))).toEqual([["lida", 0]]);
        expect(await lidos(apos(7 * DIA))).toEqual([]);
      });

      it("recusa recibo sem código e Organização que não existe", async () => {
        await expect(store.envios.guardarRecibo(outra, { ...mensagem, providerMessageId: " ", estado: "lida", em: AGORA }, AGORA)).rejects.toThrow("Recibo sem");
        await expect(guardar("lida", AGORA, AGORA, randomUUID())).rejects.toThrow();
      });
    });

    describe("recibo", () => {
      const recibo = (e: { providerMessageId: string | null }, estado: "entregue" | "lida" | "falhou", em: Date, sessao = "numero-teste") =>
        store.envios.registrarRecibo({ sessao, providerMessageId: e.providerMessageId!, estado, em });

      it("acha o envio em qualquer Organização pela sessão e pelo código exatos", async () => {
        const e = await aceito(AGORA);
        expect(await recibo(e, "entregue", apos(MIN))).toMatchObject({ id: e.id, organizationId: org, entregueEm: apos(MIN), lidaEm: null });
        expect(await recibo(e, "lida", apos(2 * MIN), "outro-numero")).toBeNull();
        expect(await recibo({ providerMessageId: "MSG" }, "lida", AGORA)).toBeNull();
        expect(await ver(e.id)).toMatchObject({ entrega: "aceita", lidaEm: null });
      });

      it("lida implica entregue, atraso e repetição não rebaixam, e falha não apaga a entrega", async () => {
        const e = await aceito(AGORA);
        await recibo(e, "lida", apos(3 * MIN));
        expect(await ver(e.id)).toMatchObject({ entregueEm: apos(3 * MIN), lidaEm: apos(3 * MIN) });
        await recibo(e, "entregue", apos(MIN));
        await recibo(e, "lida", apos(9 * MIN));
        await recibo(e, "falhou", apos(9 * MIN));
        expect(await ver(e.id)).toMatchObject({ entregueEm: apos(MIN), lidaEm: apos(3 * MIN), falhouEm: null });
        const ruim = await aceito(AGORA);
        expect(await recibo(ruim, "falhou", apos(MIN))).toMatchObject({ entrega: "aceita", falhouEm: apos(MIN) });
        expect((await reservar({ chaveIdempotencia: ruim.chaveIdempotencia })).tipo).toBe("duplicado");
        expect(await recibo(ruim, "entregue", apos(2 * MIN))).toMatchObject({ entregueEm: apos(2 * MIN), falhouEm: null });
      });

      it("código repetido pelo provedor não derruba a entrega nem marca a mensagem errada", async () => {
        const [a, b] = [await reservar(), await reservar()];
        for (const { envio } of [a, b]) {
          await store.envios.iniciarEntrega(org, envio.id, AGORA);
          expect(await store.envios.concluirEntrega(org, envio.id, { tipo: "aceita", sessao: org, providerMessageId: "IGUAL" }, AGORA)).toMatchObject({ entrega: "aceita" });
        }
        expect(await store.envios.registrarRecibo({ sessao: org, providerMessageId: "IGUAL", estado: "lida", em: AGORA })).toBeNull();
      });
    });

    describe("volume", () => {
      it("conta por pessoa, classe e dia local, com quem foi marcado no grupo, e só o que o canal aceitou", async () => {
        const marcada = await novaPessoa();
        const grupo = { destino: { tipo: "grupo" as const, id: randomUUID() }, pessoa: null };
        await aceito(new Date("2026-12-17T02:30:00Z")); // 23h30 do dia 16 em São Paulo
        await aceito(AGORA);
        await aceito(AGORA, { ...grupo, classe: "cobranca", mencionados: [{ id: marcada, organizationId: org }] });
        await aceito(AGORA, { destino: { tipo: "teste", id: "a".repeat(64) }, pessoa: null, classe: "operador_manual" });
        await aceito(apos(-7 * DIA));
        await recusado();
        const falhaTardia = await aceito(AGORA);
        await store.envios.registrarRecibo({ sessao: "numero-teste", providerMessageId: falhaTardia.providerMessageId!, estado: "falhou", em: AGORA });
        const { porDia, recebedores } = await store.envios.resumoDeVolume(org, AGORA, FUSO);
        const p = (id: string) => ({ id, organizationId: org });
        expect(porDia).toEqual([
          { pessoa: p(pessoa), classe: "rotina", dia: "2026-12-16", quantidade: 1 },
          { pessoa: p(marcada), classe: "cobranca", dia: "2026-12-17", quantidade: 1 },
          { pessoa: p(pessoa), classe: "rotina", dia: "2026-12-17", quantidade: 1 },
        ]);
        expect(recebedores).toBe(2);
        expect((await store.envios.resumoDeVolume(outra, AGORA, FUSO)).porDia).toEqual([]);
      });

      it("silêncio é a 5ª mensagem sem resposta desde a primeira", async () => {
        const silenciosas = async () => (await store.envios.resumoDeVolume(org, AGORA, FUSO)).silenciosas;
        await store.envios.registrarMensagemDaPessoa(org, pessoa, apos(-6 * DIA));
        for (let i = 4; i >= 1; i--) await aceito(apos(-i * DIA));
        expect(await silenciosas()).toEqual([]);
        await aceito(AGORA);
        expect(await silenciosas()).toEqual([{ pessoa: { id: pessoa, organizationId: org }, quantidade: 5 }]);
        await store.envios.registrarMensagemDaPessoa(org, pessoa, apos(-4 * DIA));
        expect(await silenciosas()).toEqual([]);
      });

      it("alerta só acima de 10%, com cada pessoa uma vez e quem é de outra Organização", async () => {
        const visitante = await novaPessoa(outra);
        for (let i = 0; i < 5; i++) await aceito(apos(-i * MIN), para(visitante, outra));
        for (let i = 0; i < 9; i++) await aceito(AGORA, para(await novaPessoa()));
        await store.envios.aplicarPreferencia(outra, visitante, "parar", AGORA);
        const antigo = await novaPessoa();
        await store.envios.aplicarPreferencia(org, antigo, "parar", apos(-8 * DIA));
        const exato = await store.envios.resumoDeVolume(org, AGORA, FUSO);
        expect(exato).toMatchObject({ recebedores: 10, emAlerta: 1, alerta: false });
        expect(exato.parados.map((x) => x.pessoa.id)).toEqual([visitante, antigo]);
        await store.envios.aplicarPreferencia(org, await novaPessoa(), "parar", AGORA);
        expect(await store.envios.resumoDeVolume(org, AGORA, FUSO)).toMatchObject({ emAlerta: 2, alerta: true });
      });
    });

    describe("configuração", () => {
      it("nasce em `registrar`, muda só por aqui, com auditoria, e a edição da Organização não a desfaz", async () => {
        expect(await store.envios.lerConfiguracaoEnvio(org)).toEqual({ modo: "registrar" });
        await store.envios.definirConfiguracaoEnvio(org, { horario: { abre: 480, fecha: 1080 } }, OPERADOR);
        await aplicando();
        await store.updateOrganizacao(org, { parametrosMetodologia: { meta: 2, envio: { modo: "registrar" } } });
        expect(await store.envios.lerConfiguracaoEnvio(org)).toEqual({ modo: "aplicar", horario: { abre: 480, fecha: 1080 } });
        expect(await store.envios.definirConfiguracaoEnvio(org, { horario: null }, OPERADOR)).toEqual({ modo: "aplicar" });
        expect(await eventos("ficha.envio")).toContainEqual({ anterior: { modo: "registrar", horario: { abre: 480, fecha: 1080 } }, nova: { modo: "aplicar", horario: { abre: 480, fecha: 1080 } } });
        expect(await store.envios.lerConfiguracaoEnvio(outra)).toEqual({ modo: "registrar" });
      });

      it("horário inválido e operador sem identificação não gravam", async () => {
        await expect(store.envios.definirConfiguracaoEnvio(org, { horario: { abre: 600, fecha: 600 } }, OPERADOR)).rejects.toMatchObject({ code: "ENTRADA_INVALIDA" });
        await expect(store.envios.definirConfiguracaoEnvio(org, { modo: "aplicar" }, "dev")).rejects.toMatchObject({ code: "ENTRADA_INVALIDA" });
        expect(await store.envios.lerConfiguracaoEnvio(org)).toEqual({ modo: "registrar" });
      });
    });

    it("outra Organização não vê nem muda o envio, e o apagado some", async () => {
      const { envio } = await reservar();
      expect(await store.envios.obterEnvio(outra, envio.id)).toBeNull();
      expect(await store.envios.iniciarEntrega(outra, envio.id, AGORA)).toBe(false);
      expect(await store.envios.concluirEntrega(outra, envio.id, { tipo: "cancelada", motivo: "x" }, AGORA)).toBeNull();
      expect(await store.envios.listarEnvios(outra)).toEqual([]);
      const lista = await store.envios.listarEnvios(org, { classes: ["rotina"], pessoaId: pessoa, desde: AGORA });
      expect(lista).toHaveLength(1);
      expect(lista[0]).not.toHaveProperty("conteudo");
      lista[0]!.origem = "alterada por fora";
      expect((await ver(envio.id)).origem).toBe("rotina:teste");
      await store.deleteOrganizacao(org);
      expect(await store.envios.listarEnvios(org)).toEqual([]);
    });
  });
}

contrato("InMemoryGovernanceStore", () => new InMemoryGovernanceStore({ vaultKey: KEY_HEX }));

const PG_URL = process.env.GOVERNANCE_DB_TEST_URL;
describe.skipIf(!PG_URL)("Postgres real", () => {
  let pool: pg.Pool;
  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: PG_URL });
    const client = await pool.connect();
    try {
      await runMigrations(client);
    } finally {
      client.release();
    }
  });
  afterAll(async () => {
    await pool?.end();
  });
  contrato("PostgresGovernanceStore", () => new PostgresGovernanceStore({ pool, vaultKey: KEY_HEX, cadastroInicial: true }));

  /** Uma linha gravada direto, como dono da tabela. */
  const inserir = async (campos: Record<string, unknown>) => {
    const store = new PostgresGovernanceStore({ pool, vaultKey: KEY_HEX, cadastroInicial: true });
    const org = await store.createOrganizacao({ slug: `envio-sql-${randomBytes(4).toString("hex")}`, nome: "SQL", tipo: "cliente" });
    const linha = {
      organization_id: org.id, chave_idempotencia: "k", classe: "rotina", origem: "o", correlation_id: "c", destino_tipo: "grupo",
      destino_id: randomUUID(), sensivel: false, nivel_minimo: 0, modo: "aplicar", efetivo: true, decisao: "enviar", entrega: "pendente",
      decidido_em: AGORA, repete: true, vale_ate: AGORA, texto_tamanho: 1, criado_em: AGORA, ...campos,
    };
    const nomes = Object.keys(linha);
    await pool.query(`insert into public.envios_porteiro (${nomes.join(", ")}) values (${nomes.map((_, i) => `$${i + 1}`).join(", ")})`, Object.values(linha));
    return org.id;
  };

  it("o banco recusa texto guardado fora da espera", async () => {
    const conteudo = { texto: "x" };
    await inserir({ conteudo });
    for (const campos of [
      { entrega: "aceita" },
      { entrega: "incerta" },
      { entrega: "falhou" },
      { repete: false },
      { classe: "liberacao" },
      { efetivo: false, entrega: null },
      { entrega: null, agrupada_em: randomUUID() },
      { decisao: "bloquear", motivo: "expirado", entrega: null },
    ]) {
      await expect(inserir({ conteudo, ...campos }), JSON.stringify(campos)).rejects.toMatchObject({ code: "23514" });
    }
  });

  it("a busca do recibo só mostra a chave exata, só para leitura, e ninguém apaga o registro", async () => {
    const sessao = `sessao-${randomUUID()}`;
    const dona = await inserir({ entrega: "aceita", sessao, provider_message_id: "MSG-RLS" });
    const c = await pool.connect();
    const ver = async (daSessao: string, mensagem: string) => {
      await c.query("select set_config('app.lookup_envio_sessao', $1, true), set_config('app.lookup_envio_mensagem', $2, true)", [daSessao, mensagem]);
      return (await c.query("select organization_id from public.envios_porteiro")).rows.map((r) => r.organization_id);
    };
    try {
      await c.query("begin");
      await c.query("set local role maxima_app");
      expect((await c.query("select 1 from public.envios_porteiro")).rowCount).toBe(0);
      expect(await ver(sessao, "")).toEqual([]);
      expect(await ver("", "MSG-RLS")).toEqual([]);
      expect(await ver("outra", "MSG-RLS")).toEqual([]);
      expect(await ver(sessao, "MSG-RLS")).toEqual([dona]);
      expect((await c.query("update public.envios_porteiro set motivo = 'x'")).rowCount).toBe(0);
      for (const tabela of ["envios_porteiro", "preferencias_envio", "recibos_canal"]) {
        await c.query("savepoint s");
        await expect(c.query(`delete from public.${tabela}`)).rejects.toMatchObject({ code: "42501" });
        await c.query("rollback to savepoint s");
      }
    } finally {
      await c.query("rollback");
      c.release();
    }
  });
});
