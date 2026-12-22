/**
 * Cadastro protegido por dois operadores (ADR-0019 §4, SAA-257). A mesma suíte roda na memória e, com
 * GOVERNANCE_DB_TEST_URL, no Postgres. Telefones fictícios.
 */
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { NovaMudanca, RefPessoa, Responsavel } from "../liberacao/index.js";
import { runMigrations } from "../migrate.js";
import { InMemoryGovernanceStore, PostgresGovernanceStore, type GovernanceStore } from "../repository.js";

const KEY_HEX = "0f1e2d3c4b5a69788796a5b4c3d2e1f00112233445566778899aabbccddeeff0";
const INICIO = new Date("2026-12-01T12:00:00.000Z");
const MIN = 60_000;
const DIA = 24 * 60 * MIN;
let relogio = INICIO;
const now = () => relogio;
const avancar = (ms: number) => {
  relogio = new Date(relogio.getTime() + ms);
};
/** Celular com o 9º dígito, no DDD 20, que não existe. */
const novoTelefone = () => `552098${String(randomInt(1e7)).padStart(7, "0")}`;
const semNono = (telefone: string) => telefone.slice(0, 4) + telefone.slice(5);

interface Pessoa extends RefPessoa {
  telefone: string;
}
const FLUXO = /outro operador de Nível 4 confirma/i;

/** `semente`: mesmos dados, com os dois operadores dispensados. */
interface Par {
  store: GovernanceStore;
  semente: GovernanceStore;
}

function contrato(nome: string, obter: () => Par) {
  describe(`${nome} — cadastro protegido (SAA-257)`, () => {
    let store: GovernanceStore;
    let semente: GovernanceStore;
    let maxima: string;
    let org: string;
    let papelMaxima: string;
    let papelDono: string;
    let dono: Pessoa;
    let ana: Pessoa;
    let beto: Pessoa;

    const ref = ({ organizationId, usuarioId }: RefPessoa): RefPessoa => ({ organizationId, usuarioId });
    const criarOrg = async (tipo: "interna" | "cliente") =>
      (await store.createOrganizacao({ slug: `cad-${randomBytes(5).toString("hex")}`, nome: "Organização de teste", tipo })).id;
    const papel = async (o: string, nivelPermissao: 1 | 2 | 3 | 4) =>
      (await store.createPapel(o, { nome: `Papel ${nivelPermissao} ${randomUUID()}`, nivelPermissao })).id;
    const pessoa = async (o: string, papelId?: string): Promise<Pessoa> => {
      const telefone = novoTelefone();
      const { id } = await store.createUsuario(o, { nome: "Pessoa de teste", telefoneWhatsapp: telefone });
      if (papelId) await store.atribuirPapel(o, id, papelId);
      return { organizationId: o, usuarioId: id, telefone };
    };
    const comLogin = (p: Pessoa) => store.updateUsuario(p.organizationId, p.usuarioId, { authUserId: randomUUID() });
    const propor = (o: string, nova: Record<string, unknown>, operador = ana) =>
      store.liberacao.proporMudanca(o, {
        justificativa: "mudança de teste",
        operador: operador.usuarioId,
        organizacaoDoOperador: operador.organizationId,
        ...nova,
      } as NovaMudanca);
    const confirmar = async (o: string, mudancaId: string, operador = beto) => {
      const r = await store.liberacao.confirmarMudanca(o, mudancaId, ref(operador));
      if (!r.ok) throw new Error("confirmação recusada");
      return r;
    };
    const trocar = async (p: Pessoa, telefoneNovo: string) =>
      confirmar(p.organizationId, (await propor(p.organizationId, { tipo: "telefone", usuarioId: p.usuarioId, telefoneNovo })).id);
    const verificar = async (p: Pessoa) => {
      const { codigoDePosse } = await trocar(p, p.telefone);
      expect(await store.liberacao.provarPosse({ telefone: p.telefone, codigo: codigoDePosse! })).not.toBeNull();
    };
    const vaga = (p: RefPessoa): Responsavel => ({ ...ref(p), fase: "cliente", nivelMinimo: 2, superior: false });
    const abertura = (o: string, responsaveis: RefPessoa[]) =>
      store.liberacao.abrirPedido(o, {
          workflowRunId: `run-${randomUUID()}`,
          agentId: "agente-teste",
          motivo: "acao_irreversivel_hitl",
          acaoIrreversivel: "pagamento_bancario",
          resumo: "Pagar título de teste",
          ferramenta: "pagar_titulo",
          payload: { valor: 10, titulo: randomUUID() },
          campoValor: "valor",
          auditorDivergiu: false,
          responsaveis: responsaveis.map(vaga),
          apresentacao: { acao: "Pagar título" },
          solicitante: null,
          origem: "privado",
        });
    const abrir = async (o: string, responsaveis: RefPessoa[]) => (await abertura(o, responsaveis)).pedido;
    const status = async (o: string, id: string) => (await store.liberacao.obterPedido(o, id))!.pedido.status;

    beforeEach(async () => {
      relogio = INICIO;
      const par = obter();
      semente = par.semente;
      store = semente;
      maxima = await criarOrg("interna");
      org = await criarOrg("cliente");
      papelMaxima = await papel(maxima, 4);
      papelDono = await papel(org, 4);
      ana = await pessoa(maxima, papelMaxima);
      beto = await pessoa(maxima, papelMaxima);
      await comLogin(ana);
      dono = await pessoa(org, papelDono);
      store = par.store;
    });

    describe("mesmo número com e sem o 9º dígito", () => {
      it("A16: cadastro repetido é recusado, na mesma Organização ou em outra", async () => {
        for (const o of [org, maxima]) {
          for (const telefoneWhatsapp of [dono.telefone, semNono(dono.telefone)]) {
            await expect(store.createUsuario(o, { nome: "Repetida", telefoneWhatsapp })).rejects.toMatchObject({ code: "CONFLITO" });
          }
        }
      });

      it("A16: a busca acha a pessoa pelas duas formas", async () => {
        for (const t of [dono.telefone, semNono(dono.telefone)]) {
          expect((await store.findUsuarioByTelefone(t))?.id).toBe(dono.usuarioId);
        }
      });

      it("A16: acrescentar o 9º dígito ao próprio número não é troca; tomar o de outra pessoa é recusado", async () => {
        const u = await store.updateUsuario(org, dono.usuarioId, { telefoneWhatsapp: semNono(dono.telefone) });
        expect(u.telefoneWhatsapp).toBe(semNono(dono.telefone));
        await expect(store.updateUsuario(org, dono.usuarioId, { telefoneWhatsapp: semNono(ana.telefone) })).rejects.toMatchObject({
          code: "CONFLITO",
          message: "Este número de WhatsApp já está cadastrado. Com ou sem o 9º dígito, é o mesmo número.",
        });
      });

      it("K06: depois da posse, a busca acha pelo número novo e o antigo fica livre", async () => {
        const telefone = novoTelefone();
        const { codigoDePosse, telefoneAntigo } = await trocar(dono, telefone);
        expect(telefoneAntigo).toBe(dono.telefone);
        expect((await store.findUsuarioByTelefone(dono.telefone))?.id).toBe(dono.usuarioId);
        await store.liberacao.provarPosse({ telefone, codigo: codigoDePosse! });
        expect((await store.findUsuarioByTelefone(telefone))?.id).toBe(dono.usuarioId);
        expect(await store.findUsuarioByTelefone(dono.telefone)).toBeNull();
        await expect(store.createUsuario(org, { nome: "Nova", telefoneWhatsapp: semNono(telefone) })).rejects.toMatchObject({ code: "CONFLITO" });
        await store.createUsuario(org, { nome: "Nova", telefoneWhatsapp: dono.telefone });
      });
    });

    describe("portas diretas", () => {
      it("K06: troca direta de número é recusada e aponta o fluxo", async () => {
        const troca = store.updateUsuario(org, dono.usuarioId, { telefoneWhatsapp: novoTelefone() });
        await expect(troca).rejects.toMatchObject({ code: "CONFLITO", message: expect.stringMatching(FLUXO) });
        expect((await store.getUsuario(org, dono.usuarioId))?.telefoneWhatsapp).toBe(dono.telefone);
      });

      it("K08: Nível 4 não nasce por atribuir, criar ou editar Papel, nem pela Carteira", async () => {
        const outra = await pessoa(org, await papel(org, 2));
        const editavel = await papel(org, 3);
        await store.atribuirPapel(org, outra.usuarioId, editavel);
        const carteira = await store.createCarteira(maxima, { usuarioId: beto.usuarioId, targetOrganizationId: org, nivelPermissao: 3 });
        const outraOrg = await criarOrg("cliente");
        const portas = [
          () => store.atribuirPapel(org, outra.usuarioId, papelDono),
          () => store.createPapel(org, { nome: "Outro topo", nivelPermissao: 4 }),
          () => store.updatePapel(org, editavel, { nivelPermissao: 4 }),
          () => store.updateCarteira(maxima, carteira.id, 4),
          () => store.createCarteira(maxima, { usuarioId: beto.usuarioId, targetOrganizationId: outraOrg, nivelPermissao: 4 }),
        ];
        for (const porta of portas) await expect(porta()).rejects.toMatchObject({ code: "CONFLITO", message: expect.stringMatching(FLUXO) });
      });

      it("K08: tirar o recorte de Unidade de um Papel de Nível 4 também é elevação", async () => {
        const nova = await criarOrg("cliente");
        const unidade = await store.createUnidade(nova, { nome: "Sede", tipo: "fazenda" });
        const restrito = await store.createPapel(nova, { nome: "Restrito", nivelPermissao: 4, unidadeIds: [unidade.id] });
        await pessoa(nova, restrito.id);
        await expect(store.updatePapel(nova, restrito.id, { unidadeIds: [] })).rejects.toMatchObject({ code: "CONFLITO" });
        await store.updatePapel(nova, restrito.id, { nome: "Restrito à sede" });
      });

      it("K08: quem saiu com Nível 4 não volta por um operador só", async () => {
        await store.updateUsuario(org, dono.usuarioId, { ativo: false });
        await expect(store.updateUsuario(org, dono.usuarioId, { ativo: true })).rejects.toMatchObject({ code: "CONFLITO" });
        await store.revogarPapel(org, dono.usuarioId, papelDono);
        expect((await store.updateUsuario(org, dono.usuarioId, { ativo: true })).ativo).toBe(true);
      });

      it("K08: pelo fluxo de dois operadores o Nível 4 vale depois da posse e de 24 h", async () => {
        const outra = await pessoa(org);
        const { codigoDePosse } = await confirmar(org, (await propor(org, { tipo: "nivel4", usuarioId: outra.usuarioId, papelId: papelDono })).id);
        await store.liberacao.provarPosse({ telefone: outra.telefone, codigo: codigoDePosse! });
        avancar(DIA);
        await store.liberacao.trabalhoDoRelogio(org);
        expect((await store.listPapeisDoUsuario(org, outra.usuarioId)).map((p) => p.id)).toEqual([papelDono]);
      });
    });

    describe("login e e-mail de quem decide", () => {
      const ident = async (p: RefPessoa) => {
        const u = (await store.getUsuario(p.organizationId, p.usuarioId))!;
        return [u.email, u.authUserId];
      };
      const mudar = (p: RefPessoa, patch: Parameters<GovernanceStore["updateUsuario"]>[2]) => store.updateUsuario(p.organizationId, p.usuarioId, patch);
      const FIXO = { code: "CONFLITO", message: expect.stringMatching(/login e o e-mail .* não mudam por aqui.*Infra/) };
      const conferirFixo = async (p: RefPessoa, patches: Parameters<GovernanceStore["updateUsuario"]>[2][]) => {
        const antes = await ident(p);
        for (const patch of patches) await expect(mudar(p, patch)).rejects.toMatchObject(FIXO);
        expect(await ident(p)).toEqual(antes);
      };
      const novoEmail = () => `${randomUUID()}@exemplo.test`;

      it("Papel ou Carteira de Nível 4: não troca, não limpa e não vincula por edição, nem com a pessoa inativa", async () => {
        const consultor = await pessoa(maxima, await papel(maxima, 2));
        await semente.createCarteira(maxima, { usuarioId: consultor.usuarioId, targetOrganizationId: org, nivelPermissao: 4 });
        for (const p of [beto, consultor]) {
          await semente.updateUsuario(maxima, p.usuarioId, { email: novoEmail() });
          await conferirFixo(p, [{ email: novoEmail() }, { email: null }, { authUserId: randomUUID() }]);
        }
        await conferirFixo(ana, [{ authUserId: null }, { authUserId: randomUUID() }]);
        await mudar(beto, { ativo: false });
        await conferirFixo(beto, [{ email: novoEmail() }, { authUserId: randomUUID() }]);
      });

      it("e-mail vazio, nome e grafia: o que é fixo e o que é livre", async () => {
        await conferirFixo(beto, [{ email: novoEmail() }]);
        await semente.updateUsuario(maxima, beto.usuarioId, { email: "Beto@Exemplo.test" });
        expect((await mudar(beto, { nome: "Pessoa de teste", email: "beto@exemplo.test" })).email).toBe("beto@exemplo.test");
        expect((await mudar(ana, { email: novoEmail() })).authUserId).not.toBeNull();
      });

      it("o primeiro acesso vincula uma vez só", async () => {
        const login = randomUUID();
        const entrar = (id: string) => store.updateUsuario(maxima, beto.usuarioId, { authUserId: id }, { primeiroAcesso: true });
        expect((await entrar(login)).authUserId).toBe(login);
        await expect(entrar(randomUUID())).rejects.toMatchObject({ code: "CONFLITO" });
        expect((await ident(beto))[1]).toBe(login);
      });

      it("pedido de Nível 4 em andamento já fixa; cancelado, solta", async () => {
        const nova = await pessoa(maxima);
        await mudar(nova, { email: novoEmail() });
        const m = await propor(maxima, { tipo: "nivel4", usuarioId: nova.usuarioId, papelId: papelMaxima });
        await conferirFixo(nova, [{ email: novoEmail() }, { authUserId: randomUUID() }]);
        await confirmar(maxima, m.id);
        await conferirFixo(nova, [{ email: novoEmail() }]);
        await store.liberacao.cancelarMudanca(maxima, m.id, ref(ana));
        await mudar(nova, { email: novoEmail() });
      });

      it("responsável de liberação: fixo na fazenda e na Máxima; os demais cadastros seguem livres", async () => {
        const gerente = await pessoa(org, await papel(org, 2));
        const consultor = await pessoa(maxima, await papel(maxima, 2));
        for (const p of [gerente, consultor]) await mudar(p, { email: novoEmail() });
        await confirmar(org, (await propor(org, { tipo: "configuracao", configuracao: { responsaveis: { gerente: [ref(gerente)], equipe_maxima: [ref(consultor)] } } })).id);
        for (const p of [gerente, consultor]) await conferirFixo(p, [{ email: novoEmail() }, { email: null }]);
        const comum = await pessoa(org, await papel(org, 1));
        for (const email of [novoEmail(), novoEmail(), null]) expect((await mudar(comum, { email })).email).toBe(email);
      });

      it("corrigir passa pelos dois operadores: sem o Nível 4 a edição é livre, e ele só volta com confirmação", async () => {
        await store.revogarPapel(maxima, beto.usuarioId, papelMaxima);
        await mudar(beto, { email: novoEmail() });
        await expect(store.atribuirPapel(maxima, beto.usuarioId, papelMaxima)).rejects.toMatchObject({ code: "CONFLITO", message: expect.stringMatching(FLUXO) });
      });

      it("confirmação com e-mail repetido é recusada", async () => {
        for (const [p, email] of [[ana, "Dupla@exemplo.test"], [beto, "dupla@exemplo.test "]] as const) await semente.updateUsuario(maxima, p.usuarioId, { email });
        const m = await propor(org, { tipo: "telefone", usuarioId: dono.usuarioId, telefoneNovo: novoTelefone() });
        await expect(confirmar(org, m.id)).rejects.toMatchObject({ code: "APROVADOR_DUPLICADO" });
      });

      it("Nível 4 só por Carteira também mantém o cadastro protegido", async () => {
        await semente.createCarteira(maxima, { usuarioId: ana.usuarioId, targetOrganizationId: org, nivelPermissao: 4 });
        await store.revogarPapel(maxima, ana.usuarioId, papelMaxima);
        await expect(store.atribuirPapel(maxima, ana.usuarioId, papelMaxima)).rejects.toMatchObject({ code: "CONFLITO" });
        await expect(mudar(dono, { telefoneWhatsapp: novoTelefone() })).rejects.toMatchObject({ code: "CONFLITO", message: expect.stringMatching(FLUXO) });
      });
    });

    describe("primeiro cadastro", () => {
      it("K08: Organização nova recebe o primeiro Nível 4 direto; o segundo já exige o fluxo", async () => {
        const nova = await criarOrg("cliente");
        const topo = await papel(nova, 4);
        await pessoa(nova, topo);
        const segunda = await pessoa(nova);
        await expect(store.atribuirPapel(nova, segunda.usuarioId, topo)).rejects.toMatchObject({ code: "CONFLITO" });
      });

      it("K08: o primeiro Nível 4 direto ainda não decide pedido sem número verificado", async () => {
        const nova = await criarOrg("cliente");
        const p = await pessoa(nova, await papel(nova, 4));
        expect((await abertura(nova, [p])).aptos).toEqual([]);
      });

      it("K08: tirar o Nível 4 de todos não reabre o atalho", async () => {
        const outra = await pessoa(org);
        await store.revogarPapel(org, dono.usuarioId, papelDono);
        await expect(store.atribuirPapel(org, outra.usuarioId, papelDono)).rejects.toMatchObject({ code: "CONFLITO" });
      });

      it("K08: na Máxima não há atalho", async () => {
        const interna = await criarOrg("interna");
        const topo = await papel(interna, 4);
        const p = await pessoa(interna);
        await expect(store.atribuirPapel(interna, p.usuarioId, topo)).rejects.toMatchObject({ code: "CONFLITO" });
      });
    });

    describe("quem perde acesso", () => {
      it("M04: desativar, excluir ou tirar o Papel derruba na hora os pedidos da pessoa", async () => {
        const gerente = await papel(org, 2);
        const saidas = [
          (p: Pessoa) => store.updateUsuario(org, p.usuarioId, { ativo: false }),
          (p: Pessoa) => store.deleteUsuario(org, p.usuarioId),
          (p: Pessoa) => store.revogarPapel(org, p.usuarioId, gerente),
        ];
        for (const sair of saidas) {
          const p = await pessoa(org, gerente);
          const dela = await abrir(org, [p, dono]);
          const alheio = await abrir(org, [dono]);
          await sair(p);
          expect(await status(org, dela.id)).toBe("substituida");
          expect(await status(org, alheio.id)).toBe("aberta");
        }
      });

      it("M04: baixar ou excluir o Papel derruba os pedidos de quem o tinha", async () => {
        for (const mudar of [
          (id: string) => store.updatePapel(org, id, { nivelPermissao: 1 }),
          (id: string) => store.deletePapel(org, id),
        ]) {
          const gerente = await papel(org, 2);
          const p = await pessoa(org, gerente);
          const pedido = await abrir(org, [p]);
          await store.updatePapel(org, gerente, { nome: `Só o nome ${randomUUID()}` });
          expect(await status(org, pedido.id)).toBe("aberta");
          await mudar(gerente);
          expect(await status(org, pedido.id)).toBe("substituida");
        }
      });

      it("M04: Carteira baixada ou retirada derruba só os pedidos daquela Organização", async () => {
        const outra = await criarOrg("cliente");
        const consultor = await pessoa(maxima, await papel(maxima, 2));
        const c = await store.createCarteira(maxima, { usuarioId: consultor.usuarioId, targetOrganizationId: org, nivelPermissao: 3 });
        await store.createCarteira(maxima, { usuarioId: consultor.usuarioId, targetOrganizationId: outra, nivelPermissao: 3 });
        const fica = await abrir(outra, [consultor]);
        for (const mudar of [() => store.updateCarteira(maxima, c.id, 2), () => store.deleteCarteira(maxima, c.id)]) {
          const cai = await abrir(org, [consultor]);
          await mudar();
          expect(await status(org, cai.id)).toBe("substituida");
        }
        expect(await status(outra, fica.id)).toBe("aberta");
        await store.deleteUsuario(maxima, consultor.usuarioId);
        expect(await status(outra, fica.id)).toBe("substituida");
      });
    });

    describe("confirmação e código", () => {
      it("K08: quem propôs e saiu trava a confirmação", async () => {
        const m = await propor(org, { tipo: "telefone", usuarioId: dono.usuarioId, telefoneNovo: novoTelefone() });
        await store.updateUsuario(maxima, ana.usuarioId, { ativo: false });
        await expect(confirmar(org, m.id)).rejects.toMatchObject({ code: "CONFLITO" });
        expect((await store.liberacao.listarMudancas(org))[0]).toMatchObject({ id: m.id, situacao: "aguardando_confirmacao" });
      });

      it("M01: o 5º código errado em 1 h encerra a mudança, e o certo já não vale", async () => {
        const telefone = novoTelefone();
        const { codigoDePosse, mudanca } = await trocar(dono, telefone);
        const errado = () => store.liberacao.provarPosse({ telefone, codigo: "ZZZZZZ" });
        for (let i = 0; i < 5; i++) expect(await errado()).toBeNull();
        expect(await store.liberacao.provarPosse({ telefone, codigo: codigoDePosse! })).toBeNull();
        expect((await store.liberacao.listarMudancas(org)).find((x) => x.id === mudanca.id)?.situacao).toBe("expirada");
        expect(JSON.stringify(await store.listAuditLogs(org))).not.toContain(telefone);
      });

      it("M01: 4 erros não bloqueiam, e erro de outro número não conta", async () => {
        const telefone = novoTelefone();
        const { codigoDePosse } = await trocar(dono, telefone);
        for (let i = 0; i < 4; i++) await store.liberacao.provarPosse({ telefone, codigo: "ZZZZZZ" });
        for (let i = 0; i < 6; i++) await store.liberacao.provarPosse({ telefone: novoTelefone(), codigo: "ZZZZZZ" });
        expect(await store.liberacao.provarPosse({ telefone, codigo: codigoDePosse! })).not.toBeNull();
      });

      it("M01: código vencido não impede pedir a mudança de novo", async () => {
        await trocar(dono, novoTelefone());
        avancar(DIA);
        await trocar(dono, novoTelefone());
      });

      it("M01: verificar o número que a pessoa já tem não avisa número antigo", async () => {
        expect((await trocar(dono, semNono(dono.telefone))).telefoneAntigo).toBeNull();
      });
    });

    it("K02: a decisão antiga não decide Pedido de Liberação", async () => {
      const p = await abrir(org, [dono]);
      const antiga = store.decidirTelaVermelha(org, { telaId: p.id, aprovador: { userId: dono.usuarioId, organizationId: org }, decisao: "aprovada" });
      await expect(antiga).rejects.toMatchObject({ code: "CONFLITO" });
      expect(await status(org, p.id)).toBe("aberta");
    });

    it("C03: esperas da pessoa traz só os códigos com LIBERA feito e no prazo", async () => {
      await verificar(dono);
      await verificar(beto);
      avancar(DIA);
      const regras = await propor(org, { tipo: "configuracao", configuracao: { responsaveis: { dono: [ref(dono)], equipe_maxima: [ref(beto)] } } });
      await store.createCarteira(maxima, { usuarioId: beto.usuarioId, targetOrganizationId: org, nivelPermissao: 3 });
      await confirmar(org, regras.id);
      expect(await store.liberacao.definirChave(org, { ligada: true, operador: ref(ana) })).toMatchObject({ ok: true });
      const [a, , c] = [await abrir(org, [dono]), await abrir(org, [dono]), await abrir(org, [dono])];
      const libera = (codigo: string) => store.liberacao.registrarLibera({ pessoa: ref(dono), telefone: dono.telefone, codigo });
      expect(await store.liberacao.esperasDaPessoa(ref(dono))).toEqual([]);
      expect((await libera(a.codigo)).tipo).toBe("confirmar");
      avancar(6 * MIN);
      await libera(c.codigo);
      expect(await store.liberacao.esperasDaPessoa(ref(dono))).toEqual([a.codigo, c.codigo]);
      expect(await store.liberacao.esperasDaPessoa(ref(beto))).toEqual([]);
      avancar(5 * MIN);
      expect(await store.liberacao.esperasDaPessoa(ref(dono))).toEqual([c.codigo]);
    });
  });
}

describe("memória: semente", () => {
  it("K08: sem operador com login, os primeiros cadastros são diretos; com o login do primeiro, fecha", async () => {
    const store = new InMemoryGovernanceStore({ vaultKey: KEY_HEX, now });
    const interna = (await store.createOrganizacao({ slug: "maxima-semente", nome: "Máxima de teste", tipo: "interna" })).id;
    const topo = (await store.createPapel(interna, { nome: "Topo", nivelPermissao: 4 })).id;
    const novo = async () => (await store.createUsuario(interna, { nome: "Pessoa", telefoneWhatsapp: novoTelefone() })).id;
    const primeira = await novo();
    await store.atribuirPapel(interna, primeira, topo);
    await store.atribuirPapel(interna, await novo(), topo);
    await store.updateUsuario(interna, primeira, { telefoneWhatsapp: novoTelefone() });
    await store.updateUsuario(interna, primeira, { authUserId: randomUUID() });
    await expect(store.atribuirPapel(interna, await novo(), topo)).rejects.toMatchObject({ code: "CONFLITO" });
    await expect(store.updateUsuario(interna, primeira, { telefoneWhatsapp: novoTelefone() })).rejects.toMatchObject({ code: "CONFLITO" });
  });
});

const daMemoria = (): Par => {
  const store = new InMemoryGovernanceStore({ vaultKey: KEY_HEX, now });
  // Os dados são os mesmos; só a dispensa muda.
  const semente = Object.create(store, { cadastroInicial: { value: true } }) as GovernanceStore;
  return { store, semente };
};
contrato("InMemoryGovernanceStore", daMemoria);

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
    // O banco é dividido com as outras suítes: sem operador com login, o cadastro delas volta a ser direto.
    await pool?.query("update public.usuarios set auth_user_id = null where nome = 'Pessoa de teste'");
    await pool?.end();
  });
  const instancia = (cadastroInicial: boolean) => new PostgresGovernanceStore({ pool, vaultKey: KEY_HEX, now, cadastroInicial });
  contrato("PostgresGovernanceStore", () => ({ store: instancia(false), semente: instancia(true) }));

  it("A16: o mesmo número nas duas formas, ao mesmo tempo, entra uma vez", async () => {
    const store = instancia(true);
    const org = (await store.createOrganizacao({ slug: `cad-${randomBytes(5).toString("hex")}`, nome: "Organização de teste", tipo: "cliente" })).id;
    const telefone = novoTelefone();
    const r = await Promise.allSettled([telefone, semNono(telefone)].map((t) => instancia(true).createUsuario(org, { nome: "Ao mesmo tempo", telefoneWhatsapp: t })));
    expect(r.map((x) => x.status).sort()).toEqual(["fulfilled", "rejected"]);
  });

  it("A16: base antiga com duas pessoas no mesmo número não resolve ninguém", async () => {
    const store = instancia(true);
    const org = (await store.createOrganizacao({ slug: `cad-${randomBytes(5).toString("hex")}`, nome: "Organização de teste", tipo: "cliente" })).id;
    const telefone = novoTelefone();
    await store.createUsuario(org, { nome: "Primeira", telefoneWhatsapp: telefone });
    const { id } = await store.createUsuario(org, { nome: "Segunda", telefoneWhatsapp: novoTelefone() });
    await pool.query("update public.usuarios set telefone_whatsapp = $1 where id = $2", [semNono(telefone), id]);
    for (const t of [telefone, semNono(telefone)]) expect(await store.findUsuarioByTelefone(t)).toBeNull();
  });
});

it("A16: na memória, duas pessoas no mesmo número não resolvem ninguém", async () => {
  const store = new InMemoryGovernanceStore({ vaultKey: KEY_HEX, now });
  const org = (await store.createOrganizacao({ slug: "cad-duas", nome: "Organização de teste", tipo: "cliente" })).id;
  const telefone = novoTelefone();
  await store.createUsuario(org, { nome: "Primeira", telefoneWhatsapp: telefone });
  const { id } = await store.createUsuario(org, { nome: "Segunda", telefoneWhatsapp: novoTelefone() });
  const { usuarios } = (store as unknown as { ler(o: string): { usuarios: Map<string, { telefoneWhatsapp: string }> } }).ler(org);
  usuarios.get(id)!.telefoneWhatsapp = semNono(telefone);
  for (const t of [telefone, semNono(telefone)]) expect(await store.findUsuarioByTelefone(t)).toBeNull();
});
