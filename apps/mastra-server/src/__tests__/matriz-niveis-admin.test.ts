/**
 * Matriz rota × Nível das escritas do Admin (ADR-0023), conferida contra as rotas registradas no app.
 *
 * Toda rota de escrita sob `/api/admin` precisa estar em `MATRIZ` ou em `ISENTAS`; uma rota nova sem
 * nível declarado falha aqui. Cada linha é exercitada: um degrau abaixo recebe 403 sem gravar nem
 * chamar provedor, e o nível exato passa pela autorização. Em ambos os casos há auditoria. Roda em memória e no
 * Postgres; o cenário é semeado uma vez por store.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { GovernanceStore } from "@maxima/governance-db";
import type { NivelPermissao } from "@maxima/shared-types";
import { criarInstancia, criarOperador, emCadaStore, novoStore, pedir, semearOrganizacoes, type Ambiente, type Instancia, type OperadorTeste } from "./autorizacao-harness.js";

/** I = Organização interna; O/C = Organização da rota; E = efetivo pelo store. */
type Regra = "I4" | "O2" | "O3" | "O4" | "C4" | "E4";
interface Linha {
  rota: string;
  regra: Regra;
  /** Nível quando a Organização da rota é a Máxima (padrão: 4). */
  naInterna?: NivelPermissao;
  /** Leitura repetida pela tela: a decisão liberada não vai para a auditoria. */
  soNegativas?: true;
  corpo?: (ids: Ids) => unknown;
  /** Recurso do parâmetro `:id`, que muda de sentido conforme a rota. */
  id?: "tela" | "agenteRegistro" | "conexao" | "liberacao" | "mudanca";
}
type Ids = Record<
  | "orgId" | "outraOrg" | "unidadeId" | "userId" | "usuarioId" | "papelId" | "carteiraId" | "grupoId" | "wahaGroupId" | "sessionName" | "kitId"
  | "concessaoId" | "conversaId" | "agendamentoId" | "agentId" | "skillName" | "pedidoId" | "funcao" | "tela" | "agenteRegistro" | "conexao" | "liberacao" | "mudanca" | "telefone",
  string
>;

const nome = () => ({ nome: "Nome novo" });
const O = "/organizacoes/:orgId";
const MATRIZ: readonly Linha[] = [
  // product-routes.ts
  { rota: "POST /organizacoes", regra: "I4", corpo: () => ({ slug: `org-${randomUUID()}`, nome: "Organização nova" }) },
  { rota: `PUT ${O}`, regra: "I4", corpo: nome },
  { rota: `DELETE ${O}`, regra: "I4" },
  { rota: `POST ${O}/unidades`, regra: "O3", corpo: () => ({ nome: "Unidade nova", tipo: "fazenda" }) },
  { rota: `PUT ${O}/unidades/:unidadeId`, regra: "O3", corpo: nome },
  { rota: `DELETE ${O}/unidades/:unidadeId`, regra: "O4" },
  { rota: `POST ${O}/usuarios`, regra: "I4", corpo: () => ({ nome: "Pessoa nova", telefoneWhatsapp: "5500099999999" }) },
  { rota: `PUT ${O}/usuarios/:userId`, regra: "I4", corpo: nome },
  { rota: `DELETE ${O}/usuarios/:userId`, regra: "I4" },
  { rota: `POST ${O}/usuarios/:userId/papeis`, regra: "I4", corpo: (ids) => ({ papelId: ids.papelId }) },
  { rota: `DELETE ${O}/usuarios/:userId/papeis/:papelId`, regra: "I4" },
  { rota: `POST ${O}/papeis`, regra: "I4", corpo: () => ({ nome: "Papel novo", nivelPermissao: 1 }) },
  { rota: `PUT ${O}/papeis/:papelId`, regra: "I4", corpo: nome },
  { rota: `DELETE ${O}/papeis/:papelId`, regra: "I4" },
  {
    rota: `POST ${O}/carteiras`,
    regra: "I4",
    corpo: (ids) => ({ usuarioId: ids.userId, targetOrganizationId: ids.outraOrg, nivelPermissao: 4 }),
  },
  { rota: `PUT ${O}/carteiras/:carteiraId`, regra: "I4", corpo: () => ({ nivelPermissao: 1 }) },
  { rota: `DELETE ${O}/carteiras/:carteiraId`, regra: "I4" },
  { rota: `POST ${O}/grupos`, regra: "O4", corpo: () => ({ wahaGroupId: "120363000000000901@g.us", nome: "Grupo novo", sessionId: "maxima" }) },
  { rota: `PUT ${O}/grupos/:grupoId`, regra: "O4", corpo: () => ({ ativo: false }) },
  { rota: `DELETE ${O}/grupos/:grupoId`, regra: "O4" },
  { rota: `POST ${O}/sessoes-waha`, regra: "I4", corpo: () => ({ sessionName: "sessao-nova", riskProfile: "farm" }) },
  { rota: `PUT ${O}/sessoes-waha/:sessionName`, regra: "I4", corpo: () => ({ riskProfile: "farm" }) },
  { rota: `DELETE ${O}/sessoes-waha/:sessionName`, regra: "I4" },
  { rota: `POST ${O}/sessoes-waha/:sessionName/qr`, regra: "I4" },
  { rota: `POST ${O}/sessoes-waha/:sessionName/pairing-code`, regra: "I4", corpo: () => ({ phoneNumber: "5500099999999" }) },
  { rota: `POST ${O}/sessoes-waha/:sessionName/desconectar`, regra: "I4" },
  { rota: `POST ${O}/sessoes-waha/:sessionName/reiniciar`, regra: "I4" },
  { rota: `POST ${O}/sessoes-waha/:sessionName/testar-envio`, regra: "I4", corpo: () => ({ destino: "5500099999999", texto: "Teste" }) },
  // Leituras com telefone ou conversa: o mesmo Nível de quem atende.
  { rota: `GET ${O}/usuarios`, regra: "O2", naInterna: 2, soNegativas: true },
  { rota: `GET ${O}/agendamentos`, regra: "O2", naInterna: 2, soNegativas: true },
  { rota: `GET ${O}/grupos`, regra: "O2", naInterna: 2, soNegativas: true },
  { rota: `GET ${O}/audit-logs`, regra: "O2", naInterna: 2, soNegativas: true },
  { rota: `GET ${O}/personas`, regra: "O2", naInterna: 2, soNegativas: true },
  { rota: `GET ${O}/telas-vermelhas`, regra: "O2", naInterna: 2, soNegativas: true },
  { rota: `GET ${O}/telas-vermelhas/:id`, regra: "O2", naInterna: 2, soNegativas: true, id: "tela" },
  { rota: `GET ${O}/pedidos-agente`, regra: "O2", naInterna: 2, soNegativas: true },
  { rota: `GET ${O}/usuarios/:usuarioId/grupos-whatsapp`, regra: "O2", naInterna: 2, soNegativas: true },
  { rota: `GET ${O}/whatsapp/grupos`, regra: "O2", naInterna: 2, soNegativas: true },
  { rota: `GET ${O}/whatsapp/grupos/:grupoId`, regra: "O2", naInterna: 2, soNegativas: true },
  { rota: `GET ${O}/whatsapp/grupos/:grupoId/convite`, regra: "O2" },
  // Lista ao vivo todos os grupos do número, também os de outras Organizações.
  { rota: `GET ${O}/sessoes-waha/:sessionName/grupos-disponiveis`, regra: "O4" },
  // Quem atende conversa é o Nível 2, também na Máxima (Consultor e CLC).
  // O Escritório 3D mostra trechos de conversa: mesmo Nível de quem atende.
  { rota: `GET ${O}/escritorio`, regra: "O2", naInterna: 2, soNegativas: true },
  { rota: `GET ${O}/whatsapp-conversas`, regra: "O2", naInterna: 2, soNegativas: true },
  { rota: `GET ${O}/whatsapp-conversas/:conversaId`, regra: "O2", naInterna: 2, soNegativas: true },
  { rota: `GET ${O}/whatsapp-conversas/:conversaId/exportar`, regra: "O2", naInterna: 2 },
  { rota: `PATCH ${O}/whatsapp-conversas/:conversaId`, regra: "O2", naInterna: 2, corpo: () => ({ agentePausado: true }) },
  { rota: `POST ${O}/whatsapp-conversas/:conversaId/responder`, regra: "O2", naInterna: 2, corpo: () => ({ texto: "Resposta" }) },
  { rota: `GET ${O}/concessoes/avisos`, regra: "O2", naInterna: 2, soNegativas: true },
  { rota: `PUT ${O}/concessoes/:concessaoId`, regra: "I4", corpo: nome },
  { rota: `DELETE ${O}/concessoes/:concessaoId`, regra: "I4" },
  { rota: `POST ${O}/concessoes/:concessaoId/testar`, regra: "I4" },
  { rota: `POST ${O}/concessoes/:concessaoId/oauth/start`, regra: "I4", corpo: () => ({ redirectUri: "https://admin.example.com/retorno" }) },
  { rota: `POST ${O}/concessoes/:concessaoId/oauth/disconnect`, regra: "I4" },
  { rota: "POST /oauth/mcp/callback", regra: "I4", corpo: () => ({ state: "estado-invalido", code: "codigo" }) },
  {
    rota: `POST ${O}/agendamentos`,
    regra: "O4",
    corpo: (ids) => ({ agentId: ids.agentId, cronExpr: "0 8 * * *", timezone: "America/Sao_Paulo" }),
  },
  { rota: `PUT ${O}/agendamentos/:agendamentoId`, regra: "O4", corpo: () => ({ ativo: false }) },
  { rota: `PUT ${O}/agendamentos/:agendamentoId/modo-envio`, regra: "O4", corpo: () => ({ modoEnvio: "bloqueada" }) },
  { rota: `DELETE ${O}/agendamentos/:agendamentoId`, regra: "O4" },
  { rota: `POST ${O}/agendamentos/:agendamentoId/executar`, regra: "O4", corpo: () => ({ versao: "outra-versao" }) },
  { rota: `POST ${O}/agendamentos/:agendamentoId/previa`, regra: "O4" },
  { rota: `POST ${O}/agendamentos/:agendamentoId/simular`, regra: "O4" },
  // liberacao-routes.ts
  { rota: `GET ${O}/liberacoes`, regra: "O2", naInterna: 2, soNegativas: true },
  { rota: `GET ${O}/liberacoes/:id`, regra: "O2", naInterna: 2, soNegativas: true, id: "liberacao" },
  { rota: `POST ${O}/liberacoes/:id/decidir`, regra: "E4", id: "liberacao", corpo: () => ({ decisao: "rejeitada" }) },
  { rota: `POST ${O}/liberacoes/:id/reenviar-aviso`, regra: "O2", naInterna: 2, id: "liberacao" },
  { rota: `GET ${O}/liberacao/configuracao`, regra: "O2", naInterna: 2, soNegativas: true },
  { rota: `PUT ${O}/liberacao/chave`, regra: "I4", corpo: () => ({ ligada: false }) },
  // envios-routes.ts
  { rota: `GET ${O}/envios`, regra: "O2", naInterna: 2, soNegativas: true },
  { rota: `GET ${O}/envios/volume`, regra: "O2", naInterna: 2, soNegativas: true },
  { rota: `GET ${O}/envio/configuracao`, regra: "O2", naInterna: 2, soNegativas: true },
  { rota: `PUT ${O}/envio/configuracao`, regra: "I4", corpo: () => ({ modo: "registrar" }) },
  { rota: `GET ${O}/agendamentos/:agendamentoId/destinatarios`, regra: "O2", naInterna: 2, soNegativas: true },
  // mudancas-routes.ts
  { rota: `GET ${O}/mudancas`, regra: "O2", naInterna: 2, soNegativas: true },
  {
    rota: `POST ${O}/mudancas`,
    regra: "I4",
    corpo: (ids) => ({ tipo: "telefone", usuarioId: ids.userId, telefoneNovo: "5500088887777", justificativa: "Teste da matriz" }),
  },
  { rota: `POST ${O}/mudancas/:id/confirmar`, regra: "I4", id: "mudanca" },
  { rota: `POST ${O}/mudancas/:id/cancelar`, regra: "I4", id: "mudanca" },
  // central-ia-routes.ts
  { rota: "POST /ia/conexoes", regra: "I4", corpo: () => ({ provider: "groq", nome: "Conexão nova", apiKey: "chave-de-teste-123456" }) },
  { rota: "PUT /ia/conexoes/:id", regra: "I4", id: "conexao", corpo: nome },
  { rota: "DELETE /ia/conexoes/:id", regra: "I4", id: "conexao" },
  { rota: "POST /ia/conexoes/:id/testar", regra: "I4", id: "conexao" },
  { rota: "PUT /ia/funcoes/:funcao", regra: "I4", corpo: () => ({ principal: null }) },
  { rota: "POST /ia/funcoes/:funcao/testar", regra: "I4" },
  // whatsapp-routes.ts
  { rota: "PUT /whatsapp/numero/perfil", regra: "I4", corpo: nome },
  { rota: "POST /whatsapp/numero/registrar", regra: "I4" },
  { rota: "PUT /whatsapp/grupos/:wahaGroupId", regra: "O2", corpo: (ids) => ({ organizationId: ids.orgId, todasAreas: true }) },
  { rota: `POST ${O}/whatsapp/grupos/:grupoId/sincronizar`, regra: "O2" },
  { rota: `PATCH ${O}/whatsapp/grupos/:grupoId`, regra: "O2", corpo: () => ({ ativo: false }) },
  { rota: `DELETE ${O}/whatsapp/grupos/:grupoId`, regra: "O4" },
  { rota: `POST ${O}/whatsapp/grupos/:grupoId/membros`, regra: "O2", corpo: () => ({ adicionar: ["5500099999999"] }) },
  { rota: `POST ${O}/whatsapp/kits`, regra: "O2", corpo: () => ({ grupos: [{ nome: "Geral", todasAreas: true, membros: ["5500099999999"] }] }) },
  // Leitura que age: cada consulta faz o kit criar os próximos grupos no provedor.
  { rota: `GET ${O}/whatsapp/kits/:kitId`, regra: "O2" },
  { rota: `GET ${O}/whatsapp/kit/sugestao`, regra: "O2" },
  {
    rota: `POST ${O}/usuarios/:usuarioId/remover-dos-grupos`,
    regra: "O4",
    corpo: (ids) => ({ grupos: [{ organizationId: ids.orgId, grupoId: ids.grupoId }] }),
  },
  // app.ts
  {
    rota: `POST ${O}/agentes`,
    regra: "C4",
    corpo: () => ({ id: "agente-novo", nome: "Agente novo", descricao: "Agente criado no teste da matriz.", tier: 1, front: "cliente" }),
  },
  { rota: `PUT ${O}/agentes/:agentId`, regra: "C4", corpo: nome },
  { rota: `POST ${O}/agentes/:agentId/clonar`, regra: "C4", corpo: () => ({ novoAgentId: "agente-clonado", novoNome: "Agente clonado" }) },
  { rota: `DELETE ${O}/agentes/:agentId`, regra: "C4" },
  { rota: `POST ${O}/agentes/:agentId/restaurar`, regra: "C4" },
  { rota: `POST ${O}/agentes/:agentId/voltar-ao-padrao`, regra: "C4", corpo: () => ({ tudo: true }) },
  { rota: `POST ${O}/agentes/:agentId/promover`, regra: "C4" },
  { rota: `POST ${O}/skills`, regra: "C4", corpo: () => ({ skillMarkdown: "conteúdo que não é um SKILL.md" }) },
  { rota: `PUT ${O}/skills/:skillName`, regra: "C4", corpo: () => ({ instructions: "Instruções novas do procedimento." }) },
  { rota: `DELETE ${O}/skills/:skillName`, regra: "C4" },
  { rota: `POST ${O}/concessoes`, regra: "I4", corpo: () => ({ toolKey: "erp_teste", nome: "ERP de teste", tipo: "http_rest", modo: "leitura" }) },
  { rota: `POST ${O}/telas-vermelhas/:id/decidir`, regra: "E4", id: "tela", corpo: () => ({ decisao: "rejeitada", justificativa: "Teste" }) },
  {
    rota: `POST ${O}/arquiteto/propor`,
    regra: "C4",
    corpo: () => ({}),
  },
  { rota: `POST ${O}/agentes-dinamicos/:id/ativar`, regra: "E4", id: "agenteRegistro", corpo: () => ({}) },
  { rota: `PUT ${O}/pedidos-agente/:pedidoId`, regra: "C4", corpo: () => ({ status: "em_analise" }) },
  { rota: `POST ${O}/pedidos-agente/:pedidoId/avisar`, regra: "C4" },
];

/** POST que não grava nem chama provedor: não tem nível de escrita (ADR-0023). */
const ISENTAS: Readonly<Record<string, string>> = {
  [`POST ${O}/agentes/:agentId/impacto`]: "prévia de impacto no Modelo Fazenda: só lê",
  [`POST ${O}/skills/:skillName/impacto`]: "prévia de impacto no Modelo Fazenda: só lê",
};

/** Rotas fora de `/api/admin`: o Nível exigido ou o motivo de não ter. Rota nova falha até ser declarada. */
type ForaDoAdmin = { nivel: NivelPermissao; soNegativas?: true; corpo?: (ids: Ids) => unknown } | { semNivel: string };
const simular = (ids: Ids) => ({ senderPhone: ids.telefone, text: "Resumo do dia", targetAgentId: ids.agentId });
const FORA_DO_ADMIN: Readonly<Record<string, ForaDoAdmin>> = {
  "POST /api/chat/simulate": { nivel: 2, corpo: simular },
  "POST /api/chat/simulate/stream": { nivel: 2, corpo: simular },
  "GET /api/chat/conversas": { nivel: 2, soNegativas: true },
  "GET /api/chat/conversas/:id": { nivel: 2, soNegativas: true },
  "PATCH /api/chat/conversas/:id": { nivel: 2, corpo: () => ({ titulo: "Título novo" }) },
  "DELETE /api/chat/conversas/:id": { nivel: 2 },
  "GET /health": { semNivel: "situação do serviço, sem dado de pessoa" },
  "POST /webhooks/whatsapp": { semNivel: "provedor de WhatsApp: segredo próprio, sem operador" },
  "POST /webhooks/evolution": { semNivel: "provedor de WhatsApp: segredo próprio, sem operador" },
  "POST /webhooks/waha": { semNivel: "provedor de WhatsApp: segredo próprio, sem operador" },
};

/**
 * Leituras abertas a toda a equipe Máxima. Conteúdo de conversa e telefone de pessoas não entram aqui, e
 * nenhuma grava nem age no provedor: cada uma é chamada abaixo com o operador de menor Nível.
 */
const LEITURAS_SEM_NIVEL: readonly string[] = [
  "GET /auth/me",
  "GET /hierarchy",
  "GET /ia",
  "GET /organizacoes",
  `GET ${O}`,
  `GET ${O}/agentes`,
  `GET ${O}/agentes-dinamicos`,
  `GET ${O}/agentes/:agentId`,
  `GET ${O}/carteiras`,
  `GET ${O}/concessoes`,
  `GET ${O}/metricas-auditoria`,
  `GET ${O}/papeis`,
  `GET ${O}/sessoes-waha`,
  `GET ${O}/skills`,
  `GET ${O}/skills/:skillName/versoes`,
  `GET ${O}/studio/modelos`,
  `GET ${O}/unidades`,
  `GET ${O}/usuarios/:userId/carteira`,
  `GET ${O}/usuarios/:userId/papeis`,
  `GET ${O}/whatsapp/areas`,
  "GET /pedidos-agente",
  "GET /whatsapp/numero",
  "GET /whatsapp/visao-geral",
];

const PREFIXO = "/api/admin";
/** Telefone fictício das conversas, dos pedidos e dos kits da semente. */
const CONTATO = "5500099999999";
const VERBOS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
/** `GET` com efeito fora do Admin ou com conteúdo de pessoas: entra na matriz como as escritas. */
const LEITURAS_COM_NIVEL = new Set(MATRIZ.map((l) => l.rota).filter((r) => r.startsWith("GET ")));
const rotasDeEscrita = (app: Instancia["app"]): string[] =>
  [...new Set(app.routes.filter((r) => r.path.startsWith(PREFIXO) && (VERBOS.has(r.method) || LEITURAS_COM_NIVEL.has(`${r.method} ${r.path.slice(PREFIXO.length)}`))).map((r) => `${r.method} ${r.path.slice(PREFIXO.length)}`))].sort();
const declaradas = [...MATRIZ.map((l) => l.rota), ...Object.keys(ISENTAS)].sort();
const semNivel = (app: Instancia["app"]) => rotasDeEscrita(app).filter((r) => !declaradas.includes(r));

const nivelDa = (l: Linha) => Number(l.regra[1]) as NivelPermissao;
const interno = (l: Linha) => l.regra === "I4";
const noCaminho = (l: Linha) => l.rota.includes(":orgId") || l.rota.startsWith("PUT /whatsapp/grupos/");

function caminho(l: Linha, ids: Ids): { metodo: string; url: string } {
  const [metodo, rota] = l.rota.split(" ") as [string, string];
  const url = rota.replace(/:(\w+)/g, (_, p: string) => encodeURIComponent(p === "id" ? ids[l.id!] : ids[p as keyof Ids]));
  return { metodo, url: `${PREFIXO}${url}` };
}

const leiturasAbertas = (app: Instancia["app"]) =>
  [...new Set(app.routes.filter((r) => r.method === "GET" && r.path.startsWith(PREFIXO)).map((r) => `GET ${r.path.slice(PREFIXO.length)}`))]
    .filter((r) => !LEITURAS_COM_NIVEL.has(r))
    .sort();

it("toda leitura do Admin sem nível está declarada: rota nova falha até alguém decidir", async () => {
  const { app } = await criarInstancia(novoStore());
  expect(leiturasAbertas(app)).toEqual([...LEITURAS_SEM_NIVEL].sort());
  app.get(`${PREFIXO}/organizacoes/:orgId/leitura-nova`, (c) => c.json({ ok: true }));
  expect(leiturasAbertas(app).filter((r) => !LEITURAS_SEM_NIVEL.includes(r))).toEqual([`GET ${O}/leitura-nova`]);
});

it("toda rota fora de /api/admin está declarada com o Nível ou o motivo", async () => {
  const { app } = await criarInstancia(novoStore());
  const fora = app.routes.filter((r) => (VERBOS.has(r.method) || r.method === "GET") && !r.path.startsWith(PREFIXO)).map((r) => `${r.method} ${r.path}`);
  expect([...new Set(fora)].sort()).toEqual(Object.keys(FORA_DO_ADMIN).sort());
});

emCadaStore("Matriz de níveis das escritas do Admin (ADR-0023)", (novoAmbiente) => {
  let store: GovernanceStore;
  let estado: Ambiente["estado"];
  let instancia: Instancia;
  let orgs: { maxima: string; agua: string; luzia: string };
  let ids: Ids;
  let chamadasAoProvedor: () => string[];

  beforeAll(async () => {
    const ambiente = await novoAmbiente();
    store = ambiente.stores[0];
    estado = ambiente.estado;
    instancia = await criarInstancia(store);
    orgs = await semearOrganizacoes(instancia, store);
    const { agua, maxima, luzia } = orgs;
    const admin = await criarOperador(store, maxima, 4, { [agua]: 4 });

    const conversa = async (org: string, sessionName: string) =>
      (
        await store.registrarMensagemWhatsapp(org, {
          sessionName,
          chatId: "5500099999999@s.whatsapp.net",
          canal: "whatsapp_dm",
          direcao: "inbound",
          texto: "Mensagem de teste",
        })
      ).conversa.id;
    const criado = await pedir(instancia.app, admin.login, "POST", `${PREFIXO}/organizacoes/${agua}/agentes`, {
      id: "agente-exclusivo",
      nome: "Agente exclusivo",
      descricao: "Agente que só existe nesta fazenda.",
      tier: 1,
      front: "cliente",
    });
    expect(criado.status, JSON.stringify(criado.body)).toBe(201);
    const pop = await pedir(instancia.app, admin.login, "POST", `${PREFIXO}/organizacoes/${agua}/skills`, {
      frontmatter: {
        name: "procedimento-exclusivo",
        description: "Procedimento que só existe nesta fazenda, criado no teste da matriz.",
        agentId: "agente-exclusivo",
        directorId: "agente-exclusivo",
        front: "cliente",
        minNivelPermissao: 1,
        triggers: ["exclusivo"],
        requiredDeterministicTools: ["calcularGMD"],
        requiredExternalCapabilities: [],
      },
      instructions: [
        "## Gatilho", "Pedido exclusivo.",
        "## Perguntas Obrigatórias", "Qual lote?",
        "## Ferramentas", "Use calcularGMD.",
        "## Validações", "Compare os valores.",
        "## Aprovação Humana", "Nenhuma ação irreversível.",
      ].join("\n"),
    });
    expect(pop.status, JSON.stringify(pop.body)).toBe(201);
    const [sessao] = await store.listSessoesWaha(agua);
    const [grupo] = await store.listGruposWhatsapp(agua);
    const [usuario] = await store.listUsuarios(agua);
    ids = {
      orgId: agua,
      outraOrg: luzia,
      unidadeId: (await store.listUnidades(agua))[0]!.id,
      userId: usuario!.id,
      usuarioId: usuario!.id,
      papelId: (await store.listPapeisDoUsuario(agua, usuario!.id))[0]!.id,
      carteiraId: (await store.listCarteirasDaOrg(maxima))[0]!.id,
      grupoId: grupo!.id,
      wahaGroupId: grupo!.wahaGroupId,
      kitId: (await store.criarKitWhatsapp(agua, { solicitadoPor: "Teste", itens: [{ nome: "Kit", areas: [], todasAreas: true, membros: ["5500099999999"], status: "pendente", wahaGroupId: null, grupoId: null, conviteUrl: null, naoAdicionados: [], erro: null }] })).id,
      sessionName: sessao!.sessionName,
      concessaoId: (await store.listConcessoes(agua))[0]!.id,
      conversaId: await conversa(agua, sessao!.sessionName),
      agendamentoId: (await store.listAgendamentos(agua))[0]!.id,
      agentId: "agente-exclusivo",
      skillName: "procedimento-exclusivo",
      pedidoId: (
        await store.criarPedidoAgente(agua, {
          descricao: "Agente para escala de vaqueiros",
          canal: "whatsapp_dm",
          solicitanteTelefone: CONTATO,
          chatId: `${CONTATO}@s.whatsapp.net`,
        })
      ).id,
      funcao: "executor",
      tela: (await store.listTelasVermelhas(agua))[0]!.id,
      agenteRegistro: (await store.getAgente(agua, "agente-exclusivo"))!.id,
      telefone: usuario!.telefoneWhatsapp,
      liberacao: (
        await store.liberacao.abrirPedido(agua, {
          workflowRunId: `run-${randomUUID()}`,
          agentId: "agente-exclusivo",
          motivo: "acao_irreversivel_hitl",
          acaoIrreversivel: "pagamento_bancario",
          resumo: "Pagar título de teste",
          ferramenta: null,
          payload: { valor: 10 },
          campoValor: "valor",
          auditorDivergiu: false,
          responsaveis: [{ organizationId: agua, usuarioId: usuario!.id, fase: "cliente", nivelMinimo: 2, superior: false }],
          apresentacao: { acao: "Pagamento" },
          solicitante: null,
          origem: "privado",
        })
      ).pedido.id,
      mudanca: (
        await store.liberacao.proporMudanca(agua, {
          tipo: "telefone",
          usuarioId: usuario!.id,
          telefoneNovo: "5500077776666",
          operador: admin.id,
          organizacaoDoOperador: maxima,
          justificativa: "Teste da matriz",
        })
      ).id,
      conexao: (await store.createConexaoIa(maxima, { provider: "groq", nome: "Conexão", apiKey: "chave-de-teste-123456" })).id,
    };

    const espioes = new Map<string, { mock: { calls: unknown[][] } }>();
    const { driver } = instancia;
    for (let p = Object.getPrototypeOf(driver); p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
      for (const [metodo, d] of Object.entries(Object.getOwnPropertyDescriptors(p))) {
        if (metodo === "constructor" || typeof d.value !== "function" || espioes.has(metodo)) continue;
        espioes.set(metodo, vi.spyOn(driver, metodo as "sendMessage"));
      }
    }
    chamadasAoProvedor = () => [
      ...[...espioes].flatMap(([metodo, e]) => e.mock.calls.map(() => metodo)),
      ...instancia.fetch.mock.calls.map(() => "fetch"),
    ];
  }, 60_000);
  afterAll(async () => {
    await instancia?.runtime.stop();
  });

  const auditoria = async () => {
    const logs = await Promise.all(Object.values(orgs).map((o) => store.listAuditLogs(o, { limit: 1000 })));
    return logs.flat();
  };

  /** Faz o pedido e devolve só o que ele acrescentou à auditoria e ao provedor. */
  async function observar(login: string, l: Linha, com: Ids) {
    const { metodo, url } = caminho(l, com);
    const jaAuditado = new Set((await auditoria()).map((a) => a.id));
    const jaChamado = chamadasAoProvedor().length;
    const antes = await estado();
    const r = await pedir(instancia.app, login, metodo, url, l.corpo?.(com));
    await instancia.segundoPlano();
    return {
      ...r,
      gravou: (await estado()) !== antes,
      provedor: chamadasAoProvedor().slice(jaChamado),
      auditoria: (await auditoria()).filter((a) => !jaAuditado.has(a.id)),
    };
  }

  it("toda rota de escrita registrada tem nível declarado ou isenção com motivo, e nenhuma linha sobra", () => {
    expect(rotasDeEscrita(instancia.app)).toEqual(declaradas);
    expect(new Set(declaradas).size).toBe(declaradas.length);
    // `app.all`/`app.use` não informam o verbo: só os middlewares globais conhecidos podem existir.
    expect(instancia.app.routes.filter((r) => r.method === "ALL").map((r) => r.path)).toEqual(["/*", "/api/*", "/api/*"]);
  });

  it("uma rota nova sem nível declarado é apontada", async () => {
    const outra = await criarInstancia(novoStore());
    outra.app.post(`${PREFIXO}/organizacoes/:orgId/rota-nova`, (c) => c.json({ ok: true }));
    expect(semNivel(outra.app)).toEqual([`POST ${O}/rota-nova`]);
    await outra.runtime.stop();
  });

  describe.each(MATRIZ.map((l) => [l.rota, l] as const))("%s", (_rota, l) => {
    const n = nivelDa(l);

    async function esperarNegado(operador: OperadorTeste, com: Ids, orgAuditada: string, nivelExigido: number, nivelEfetivo: number) {
      const r = await observar(operador.login, l, com);
      expect(r).toMatchObject({ status: 403, body: { error: "NIVEL_INSUFICIENTE" }, gravou: false, provedor: [] });
      expect(r.auditoria).toEqual([
        expect.objectContaining({
          eventType: "admin.autorizacao_nivel",
          organizationId: orgAuditada,
          userId: operador.id,
          payload: expect.objectContaining({ decisao: "negado", nivelExigido, nivelEfetivo }),
        }),
      ]);
    }

    it("um degrau abaixo recebe 403, nada é gravado, o provedor não é chamado e há auditoria", async () => {
      if (interno(l)) {
        // Nível 4 só pela Carteira não vale como Nível 4 da Máxima.
        const operador = await criarOperador(store, orgs.maxima, 3, { [orgs.agua]: 4 });
        await esperarNegado(operador, ids, orgs.maxima, 4, 3);
        return;
      }
      const degrau = (n - 1) as NivelPermissao;
      await esperarNegado(await criarOperador(store, orgs.maxima, 3, { [orgs.agua]: degrau }), ids, orgs.agua, n, degrau);
      await esperarNegado(await criarOperador(store, orgs.maxima, 3), ids, orgs.agua, n, 0);
      if (l.regra === "E4") await esperarNegado(await criarOperador(store, orgs.maxima, 4), ids, orgs.agua, n, 0);
      const naInterna = l.naInterna ?? 4;
      const abaixo = (naInterna - 1) as NivelPermissao;
      await esperarNegado(await criarOperador(store, orgs.maxima, abaixo), { ...ids, orgId: orgs.maxima }, orgs.maxima, naInterna, abaixo);
    });

    it("o nível exato passa pela autorização e a decisão é auditada", async () => {
      const uuid = randomUUID();
      const livres: Ids = {
        ...(Object.fromEntries(Object.keys(ids).map((k) => [k, uuid])) as Ids),
        outraOrg: orgs.luzia,
        // Nas rotas internas a Organização não entra na decisão: uma inexistente evita apagar o cenário.
        orgId: interno(l) ? uuid : orgs.agua,
        sessionName: "sessao-inexistente",
        agentId: "agente-inexistente",
        skillName: "procedimento-inexistente",
        funcao: "inexistente",
        wahaGroupId: "120363000000000902@g.us",
      };
      const passa = async (operador: OperadorTeste, com: Ids, orgAuditada: string, nivel: number) => {
        const r = await observar(operador.login, l, com);
        expect([401, 403, 500], JSON.stringify(r.body)).not.toContain(r.status);
        const decisoes = r.auditoria.filter((a) => a.eventType === "admin.autorizacao_nivel");
        if (l.soNegativas) {
          expect(decisoes).toEqual([]);
          return;
        }
        expect(decisoes).toEqual([
          expect.objectContaining({
            organizationId: orgAuditada,
            userId: operador.id,
            payload: expect.objectContaining({ decisao: "permitido", nivelExigido: nivel, nivelEfetivo: nivel }),
          }),
        ]);
      };
      if (interno(l)) {
        await passa(await criarOperador(store, orgs.maxima, 4), livres, orgs.maxima, 4);
        return;
      }
      await passa(await criarOperador(store, orgs.maxima, 0, { [orgs.agua]: n }), livres, orgs.agua, n);
      const naInterna = l.naInterna ?? 4;
      await passa(await criarOperador(store, orgs.maxima, naInterna), { ...livres, orgId: orgs.maxima }, orgs.maxima, naInterna);
    });

    if (!interno(l) && noCaminho(l)) {
      it("Organização inexistente responde 404 sem gravar, com a decisão na trilha da Máxima", async () => {
        const operador = await criarOperador(store, orgs.maxima, 4);
        const r = await observar(operador.login, l, { ...ids, orgId: randomUUID() });
        expect(r).toMatchObject({ status: 404, body: { error: "NAO_ENCONTRADO" }, gravou: false, provedor: [] });
        expect(r.auditoria).toEqual([
          expect.objectContaining({
            organizationId: orgs.maxima,
            payload: expect.objectContaining({ decisao: "negado", motivo: "organizacao_inexistente" }),
          }),
        ]);
      });
    }

    if (/:orgId\/.*:/.test(l.rota)) {
      it("recurso de outra Organização responde 404 sem gravar nem chamar o provedor", async () => {
        const operador = await criarOperador(store, orgs.maxima, 4, { [orgs.luzia]: 4 });
        const r = await observar(operador.login, l, { ...ids, orgId: orgs.luzia });
        expect(r, JSON.stringify(r.body)).toMatchObject({ status: 404, gravou: false, provedor: [] });
        expect(r.auditoria).toEqual(l.soNegativas ? [] : [expect.objectContaining({ eventType: "admin.autorizacao_nivel" })]);
      });
    }
  });

  it.each(Object.entries(FORA_DO_ADMIN).flatMap(([rota, l]) => ("nivel" in l ? [[rota, l] as const] : [])))(
    "%s: abaixo do Nível recebe 403 sem gravar, com auditoria",
    async (rota, l) => {
      const [metodo, caminhoDaRota] = rota.split(" ") as [string, string];
      const url = `${caminhoDaRota.replace(":id", randomUUID())}?organizationId=${ids.orgId}`;
      for (const operador of [
        await criarOperador(store, orgs.maxima, 3, { [orgs.agua]: (l.nivel - 1) as NivelPermissao }),
        await criarOperador(store, orgs.maxima, 3),
      ]) {
        const jaAuditado = new Set((await auditoria()).map((a) => a.id));
        const antes = await estado();
        const r = await pedir(instancia.app, operador.login, metodo, url, l.corpo?.(ids));
        expect(r, JSON.stringify(r.body)).toMatchObject({ status: 403, body: { error: "NIVEL_INSUFICIENTE" } });
        expect(await estado()).toBe(antes);
        expect((await auditoria()).filter((a) => !jaAuditado.has(a.id))).toEqual([
          expect.objectContaining({ organizationId: orgs.agua, userId: operador.id, payload: expect.objectContaining({ decisao: "negado" }) }),
        ]);
      }
    },
  );

  it.each(LEITURAS_SEM_NIVEL)("%s: o operador de menor Nível lê sem gravar nem agir no provedor", async (rota) => {
    // Gateway real com situação diferente da guardada: a leitura não pode aproveitar para atualizá-la.
    const real = await criarInstancia(store, { gatewayReal: "FAILED" });
    try {
      const operador = await criarOperador(store, orgs.maxima, 0);
      const acoes = (["sendMessage", "startSession", "stopSession", "ensureSession", "createGroup", "updateGroupParticipants"] as const)
        .filter((m) => typeof (real.driver as unknown as Record<string, unknown>)[m] === "function")
        .map((m) => vi.spyOn(real.driver as unknown as Record<string, () => unknown>, m));
      const daFazenda = rota === "GET /auth/me" ? `?authUserId=${randomUUID()}&email=vitor@aguachapada.com.br` : "";
      const url = rota.slice(4).replace(/:(\w+)/g, (_, p: string) => encodeURIComponent(ids[p as keyof Ids]));
      const jaAuditado = (await auditoria()).length;
      const antes = await estado();
      const r = await pedir(real.app, operador.login, "GET", `${PREFIXO}${url}${daFazenda}`);
      await real.segundoPlano();
      // A Central de IA confere o Nível 4 por conta própria.
      expect(r.status, JSON.stringify(r.body)).toBe(rota === "GET /ia" ? 403 : 200);
      expect(await estado()).toBe(antes);
      expect((await auditoria()).length).toBe(jaAuditado);
      expect(acoes.flatMap((a) => a.mock.calls)).toEqual([]);
      // Nenhum telefone de pessoa nem id de grupo aparece para quem não lê a Organização.
      expect(JSON.stringify(r.body)).not.toContain(ids.wahaGroupId);
      if (rota !== "GET /auth/me") expect(JSON.stringify(r.body)).not.toContain(ids.telefone.replace(/\D/g, ""));
      expect(JSON.stringify(r.body)).not.toContain(CONTATO);
      // Nem para quem tem a Organização na Carteira abaixo do Nível de leitura.
      const nivel1 = await criarOperador(store, orgs.maxima, 0, { [orgs.agua]: 1 });
      const comCarteira = JSON.stringify((await pedir(real.app, nivel1.login, "GET", `${PREFIXO}${url}${daFazenda}`)).body);
      for (const contato of [ids.wahaGroupId, CONTATO, ...(rota === "GET /auth/me" ? [] : [ids.telefone.replace(/\D/g, "")])]) {
        expect(comCarteira).not.toContain(contato);
      }
    } finally {
      await real.runtime.stop();
    }
  });

  it.each(["POST", "PUT"])("%s de grupo com Unidade de outra Organização responde 404 sem gravar", async (metodo) => {
    const operador = await criarOperador(store, orgs.maxima, 0, { [orgs.agua]: 4 });
    const alheia = (await store.createUnidade(orgs.luzia, { nome: "Unidade alheia", tipo: "fazenda" })).id;
    const antes = await estado();
    const base = `${PREFIXO}/organizacoes/${orgs.agua}/grupos`;
    const r =
      metodo === "POST"
        ? await pedir(instancia.app, operador.login, "POST", base, {
            wahaGroupId: "120363000000000903@g.us",
            nome: "Grupo",
            sessionId: "maxima",
            unidadeId: alheia,
          })
        : await pedir(instancia.app, operador.login, "PUT", `${base}/${ids.grupoId}`, { unidadeId: alheia });
    expect(r.status).toBe(404);
    expect(await estado()).toBe(antes);
  });

  it("remover pessoa dos grupos exige Nível 4 também na Organização de cada grupo", async () => {
    const l = MATRIZ.find((x) => x.rota.endsWith("/remover-dos-grupos"))!;
    const operador = await criarOperador(store, orgs.maxima, 0, { [orgs.agua]: 4, [orgs.luzia]: 3 });
    const corpo = () => ({ grupos: [{ organizationId: orgs.agua, grupoId: ids.grupoId }, { organizationId: orgs.luzia, grupoId: randomUUID() }] });
    const r = await observar(operador.login, { ...l, corpo }, ids);
    expect(r).toMatchObject({ status: 403, gravou: false, provedor: [] });
    expect(r.auditoria.map((a) => [a.organizationId, a.payload.decisao]).sort()).toEqual(
      [
        [orgs.agua, "permitido"],
        [orgs.luzia, "negado"],
      ].sort(),
    );
  });

  it("publicar `ativo` audita também a decisão do Nível efetivo na fazenda", async () => {
    const l: Linha = { rota: `PUT ${O}/agentes/:agentId`, regra: "C4", corpo: () => ({ status: "ativo" }) };
    const semCarteira = await criarOperador(store, orgs.maxima, 4);
    const r = await observar(semCarteira.login, l, ids);
    expect(r).toMatchObject({ status: 403, gravou: false });
    expect(r.auditoria.map((a) => [a.payload.acao, a.payload.decisao]).sort()).toEqual([
      ["Editar agente", "permitido"],
      ["Publicar como 'ativo'", "negado"],
    ]);
  });

  it("a fotografia usada em `gravou` percebe uma gravação e ignora a auditoria", async () => {
    const antes = await estado();
    await store.appendAuditLog(orgs.luzia, { correlationId: "teste:fotografia", eventType: "teste.fotografia", payload: {} });
    expect(await estado()).toBe(antes);
    await store.createUnidade(orgs.luzia, { nome: "Unidade da fotografia", tipo: "fazenda" });
    expect(await estado()).not.toBe(antes);
  });
});
