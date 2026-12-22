"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  Beef,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  FileText,
  KeyRound,
  Landmark,
  Loader2,
  Lock,
  LogIn,
  LogOut,
  Pencil,
  Plug,
  Plus,
  ShieldCheck,
  Trash2,
  AlertTriangle,
  Wallet,
  Workflow,
  XCircle,
  Zap,
  type LucideIcon,
} from "lucide-react";
import type {
  ConcessaoModo,
  ConcessaoTipo,
  EffectiveAgent,
  McpOAuthStatus,
  NivelPermissao,
  TestarConexaoResponse,
} from "@maxima/shared-types";
import { Modal } from "@/components/Modal";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ErrorAlert, resumoErro } from "@/components/ErrorAlert";
import { useOrg } from "@/components/OrgContext";
import { useToast } from "@/components/Toast";
import { TagInput } from "@/components/studio/TagInput";
import { api } from "@/lib/api";
import { textosDoAviso } from "@/lib/avisos-concessao";
import { FERRAMENTAS_DETERMINISTICAS } from "@/lib/deterministic-tools";
import { agentesDaConsultoria } from "@/lib/equipes";
import {
  ROTULOS_MODO_CONCESSAO,
  ROTULOS_NIVEL_CURTO,
  ROTULOS_TIER,
  ROTULOS_TIPO_CONCESSAO,
  formatarDataHora,
  formatarIntervaloMs,
} from "@/lib/labels";
import type { ApiErrorInfo, ApiSource, ConcessaoFerramentaView } from "@/lib/types";

const TIPOS: ConcessaoTipo[] = [
  "mcp_http",
  "mcp_stdio",
  "open_finance_pluggy",
  "rest_api",
  "ingestion_pipeline",
  "deterministic",
];
const MODOS: ConcessaoModo[] = ["leitura", "escrita_hitl"];
const NIVEIS: NivelPermissao[] = [0, 1, 2, 3, 4];
const TIERS = [0, 1, 2] as const;
const TIPOS_COM_ENDPOINT: ConcessaoTipo[] = ["mcp_http", "open_finance_pluggy", "rest_api"];
const TIPOS_COM_AUTH_HTTP: ConcessaoTipo[] = ["mcp_http", "rest_api"];

type AuthTipoUi = "none" | "oauth2" | "bearer" | "api_key_header" | "basic";

const ROTULOS_AUTH_UI: Record<AuthTipoUi, string> = {
  none: "Sem autenticação",
  oauth2: "OAuth 2.1 (Login pela aplicação)",
  bearer: "Bearer Token",
  api_key_header: "API Key no Header",
  basic: "Basic Auth (Usuário e senha)",
};

function authDeConfig(config: Record<string, unknown> | undefined): Record<string, unknown> {
  const auth = config && typeof config.auth === "object" && config.auth !== null && !Array.isArray(config.auth)
    ? (config.auth as Record<string, unknown>)
    : {};
  return auth;
}

function authTipoDeConcessao(concessao: Pick<ConcessaoFerramentaView, "config" | "hasSecret">): AuthTipoUi {
  const tipo = authDeConfig(concessao.config).tipo;
  if (tipo === "oauth2" || tipo === "bearer" || tipo === "api_key_header" || tipo === "basic" || tipo === "none") {
    return tipo;
  }
  return concessao.hasSecret ? "bearer" : "none";
}

function oauthStatusDeConcessao(concessao: Pick<ConcessaoFerramentaView, "config">): McpOAuthStatus | null {
  const raw = concessao.config?.oauthStatus;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.conectado !== "boolean") return null;
  return {
    conectado: obj.conectado,
    conectadoEm: typeof obj.conectadoEm === "string" ? obj.conectadoEm : null,
    expiresAt: typeof obj.expiresAt === "string" ? obj.expiresAt : null,
    scope: typeof obj.scope === "string" ? obj.scope : null,
    issuer: typeof obj.issuer === "string" ? obj.issuer : null,
    clientId: typeof obj.clientId === "string" ? obj.clientId : null,
    hasRefreshToken: typeof obj.hasRefreshToken === "boolean" ? obj.hasRefreshToken : false,
  };
}

function oauthUrlsDaOrigem(): { redirectUri: string; clientMetadataUrl: string } {
  const origin = typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:3001";
  return {
    redirectUri: `${origin}/api/oauth/mcp/callback`,
    clientMetadataUrl: `${origin}/.well-known/mcp-oauth-client.json`,
  };
}

const GRUPOS_DETERMINISTICOS: Array<{ grupo: string; icone: LucideIcon }> = [
  { grupo: "Zootecnia", icone: Beef },
  { grupo: "Financeiro", icone: Landmark },
];

const ICONE_TIPO: Record<ConcessaoTipo, LucideIcon> = {
  mcp_http: Plug,
  mcp_stdio: Plug,
  open_finance_pluggy: Wallet,
  rest_api: Workflow,
  ingestion_pipeline: FileText,
  deterministic: Cpu,
};

export const MOTIVO_OFFLINE_CONCESSOES =
  "Backend offline: o mastra-server não respondeu via /api/studio. Criar e editar concessões fica bloqueado até a conexão voltar.";

interface FormConcessao {
  nome: string;
  toolKey: string;
  tipo: ConcessaoTipo;
  modo: ConcessaoModo;
  minNivelPermissao: NivelPermissao;
  agentId: string;
  endpointUrl: string;
  capabilities: string[];
  authTipo: AuthTipoUi;
  headerName: string;
  headerPrefix: string;
  basicUsername: string;
  basicPassword: string;
  oauthClientId: string;
  oauthClientSecret: string;
  oauthScopes: string;
  oauthAuthUrl: string;
  oauthTokenUrl: string;
  secret: string;
  ativa: boolean;
}

type CampoValidado = "nome" | "toolKey" | "endpointUrl" | "headerName";

const FORM_INICIAL: FormConcessao = {
  nome: "",
  toolKey: "",
  tipo: "mcp_http",
  modo: "leitura",
  minNivelPermissao: 2,
  agentId: "",
  endpointUrl: "",
  capabilities: [],
  authTipo: "none",
  headerName: "X-API-Key",
  headerPrefix: "",
  basicUsername: "",
  basicPassword: "",
  oauthClientId: "",
  oauthClientSecret: "",
  oauthScopes: "",
  oauthAuthUrl: "",
  oauthTokenUrl: "",
  secret: "",
  ativa: true,
};

function formDeConcessao(concessao: ConcessaoFerramentaView): FormConcessao {
  const auth = authDeConfig(concessao.config);
  const scopes = Array.isArray(auth.scopes) ? auth.scopes.filter((s): s is string => typeof s === "string").join(" ") : "";
  return {
    nome: concessao.nome,
    toolKey: concessao.toolKey,
    tipo: concessao.tipo,
    modo: concessao.modo,
    minNivelPermissao: concessao.minNivelPermissao,
    agentId: concessao.agentId ?? "",
    endpointUrl: concessao.endpointUrl ?? "",
    capabilities: [...concessao.capabilities],
    authTipo: authTipoDeConcessao(concessao),
    headerName: typeof auth.headerName === "string" && auth.headerName ? auth.headerName : "X-API-Key",
    headerPrefix: typeof auth.prefix === "string" ? auth.prefix : "",
    basicUsername: "",
    basicPassword: "",
    oauthClientId: typeof auth.clientId === "string" ? auth.clientId : "",
    oauthClientSecret: "",
    oauthScopes: scopes,
    oauthAuthUrl: typeof auth.authorizationEndpoint === "string" ? auth.authorizationEndpoint : "",
    oauthTokenUrl: typeof auth.tokenEndpoint === "string" ? auth.tokenEndpoint : "",
    secret: "",
    ativa: concessao.ativa,
  };
}

function montarConfigAuth(form: FormConcessao, configExistente?: Record<string, unknown>): Record<string, unknown> {
  const base: Record<string, unknown> = { ...(configExistente ?? {}) };
  if (!TIPOS_COM_AUTH_HTTP.includes(form.tipo)) return base;
  const authAnterior = authDeConfig(configExistente);
  switch (form.authTipo) {
    case "none":
      base.auth = { tipo: "none" };
      break;
    case "bearer":
      base.auth = { tipo: "bearer", secretKey: "token" };
      break;
    case "api_key_header":
      base.auth = {
        tipo: "api_key_header",
        headerName: form.headerName.trim() || "X-API-Key",
        secretKey: "apiKey",
        ...(form.headerPrefix ? { prefix: form.headerPrefix } : {}),
      };
      break;
    case "basic":
      base.auth = { tipo: "basic", usernameKey: "username", passwordKey: "password" };
      break;
    case "oauth2": {
      const scopes = form.oauthScopes
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      base.auth = {
        ...authAnterior,
        tipo: "oauth2",
        secretKey: "access_token",
        ...(form.oauthClientId.trim() ? { clientId: form.oauthClientId.trim() } : { clientId: undefined }),
        ...(form.oauthAuthUrl.trim() ? { authorizationEndpoint: form.oauthAuthUrl.trim() } : { authorizationEndpoint: undefined }),
        ...(form.oauthTokenUrl.trim() ? { tokenEndpoint: form.oauthTokenUrl.trim() } : { tokenEndpoint: undefined }),
        ...(scopes.length > 0 ? { scopes } : { scopes: undefined }),
      };
      break;
    }
  }
  return base;
}

function montarSegredoInicial(form: FormConcessao): string | undefined {
  if (!TIPOS_COM_AUTH_HTTP.includes(form.tipo)) {
    const raw = form.secret.trim();
    return raw || undefined;
  }
  if (form.authTipo === "basic") {
    const u = form.basicUsername.trim();
    const p = form.basicPassword;
    return u && p ? JSON.stringify({ username: u, password: p }) : undefined;
  }
  if (form.authTipo === "oauth2") {
    const cs = form.oauthClientSecret.trim();
    return cs ? JSON.stringify({ client_secret: cs }) : undefined;
  }
  if (form.authTipo === "bearer" || form.authTipo === "api_key_header") {
    const raw = form.secret.trim();
    return raw || undefined;
  }
  return undefined;
}

function hostDe(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function validar(form: FormConcessao): Partial<Record<CampoValidado, string>> {
  const erros: Partial<Record<CampoValidado, string>> = {};
  if (form.nome.trim().length < 2) erros.nome = "Informe um nome com pelo menos 2 caracteres.";
  if (!/^[a-z0-9][a-z0-9._-]{1,60}$/.test(form.toolKey.trim())) {
    erros.toolKey = "Use ao menos 2 caracteres: minúsculas, números, ponto, hífen ou sublinhado.";
  }
  const endpoint = form.endpointUrl.trim();
  if (endpoint.length === 0) {
    if (TIPOS_COM_ENDPOINT.includes(form.tipo)) {
      erros.endpointUrl = `Obrigatório para ${ROTULOS_TIPO_CONCESSAO[form.tipo]}.`;
    }
  } else {
    try {
      new URL(endpoint);
    } catch {
      erros.endpointUrl = "URL inválida. Ex.: https://servidor.exemplo/mcp";
    }
  }
  if (TIPOS_COM_AUTH_HTTP.includes(form.tipo) && form.authTipo === "api_key_header" && form.headerName.trim().length === 0) {
    erros.headerName = "Informe o nome do cabeçalho (ex.: X-API-Key).";
  }
  return erros;
}

type ResultadoTeste = { ok: true; data: TestarConexaoResponse } | { ok: false; erro: ApiErrorInfo };

export function ConcessoesTab({
  refreshKey,
  criarSolicitado,
  onContagem,
}: {
  refreshKey: number;
  /** Incrementado pela página quando o botão "Nova concessão" da Topbar é clicado. */
  criarSolicitado: number;
  onContagem: (total: number, fonte: ApiSource | null) => void;
}) {
  const { activeOrg, organizacoes } = useOrg();
  const toast = useToast();
  const orgId = activeOrg.id;
  // Numa fazenda, a Consultoria da Máxima também atende com os dados dela (ADR-0012).
  const internaId = activeOrg.tipo === "cliente" ? (organizacoes.find((org) => org.tipo === "interna")?.id ?? null) : null;

  const [concessoes, setConcessoes] = useState<ConcessaoFerramentaView[]>([]);
  const [avisos, setAvisos] = useState<Map<string, string[]>>(() => new Map());
  const [fonte, setFonte] = useState<ApiSource | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [recarregar, setRecarregar] = useState(0);
  const [agentes, setAgentes] = useState<EffectiveAgent[]>([]);
  const [carregandoAgentes, setCarregandoAgentes] = useState(true);
  const [consultoria, setConsultoria] = useState<EffectiveAgent[]>([]);

  const [modal, setModal] = useState<{ modo: "criar" } | { modo: "editar"; concessao: ConcessaoFerramentaView } | null>(
    null,
  );
  const [rotacionando, setRotacionando] = useState<ConcessaoFerramentaView | null>(null);
  const [apagando, setApagando] = useState<ConcessaoFerramentaView | null>(null);
  const [testando, setTestando] = useState<Set<string>>(() => new Set());
  const [testes, setTestes] = useState<Record<string, ResultadoTeste>>({});
  const [autenticandoOAuth, setAutenticandoOAuth] = useState<Set<string>>(() => new Set());

  // Escuta o retorno do popup de callback OAuth (`/api/oauth/mcp/callback`).
  useEffect(() => {
    function aoReceberMensagem(event: MessageEvent) {
      if (event.origin !== window.location.origin) return;
      const data = event.data as { type?: string; ok?: boolean; concessaoId?: string; concessaoNome?: string; mensagem?: string } | null;
      if (!data || data.type !== "maxima:mcp-oauth") return;
      if (data.ok) {
        toast.success(data.concessaoNome ? `${data.concessaoNome}: OAuth conectado` : "OAuth conectado", data.mensagem ?? "Tokens salvos no cofre.");
        setRecarregar((valor) => valor + 1);
      } else {
        toast.error("Falha no login OAuth", data.mensagem ?? "Não foi possível concluir a autorização.");
      }
    }
    window.addEventListener("message", aoReceberMensagem);
    return () => window.removeEventListener("message", aoReceberMensagem);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let ativo = true;
    setCarregando(true);
    void api.listConcessoes(orgId).then((resposta) => {
      if (!ativo) return;
      setConcessoes(resposta.data);
      setFonte(resposta.source);
      setCarregando(false);
      onContagem(resposta.data.length, resposta.source);
    });
    setAvisos(new Map());
    void api.listAvisosDeConcessao(orgId).then((lista) => {
      if (ativo) setAvisos(new Map(lista.map((aviso) => [aviso.concessaoId, textosDoAviso(aviso)])));
    });
    return () => {
      ativo = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId, refreshKey, recarregar]);

  useEffect(() => {
    let ativo = true;
    setCarregandoAgentes(true);
    void api.listAgentes(orgId).then((resposta) => {
      if (!ativo) return;
      setAgentes(resposta.data.agentes);
      setCarregandoAgentes(false);
    });
    setConsultoria([]);
    if (internaId) {
      void api.listAgentes(internaId).then((resposta) => {
        if (!ativo || resposta.source !== "live") return;
        setConsultoria(agentesDaConsultoria(resposta.data.agentes));
      });
    }
    return () => {
      ativo = false;
    };
  }, [orgId, internaId]);

  const bloqueado = fonte === "preview";

  // Abre o modal só quando o contador muda (não ao remontar a aba).
  const ultimoCriar = useRef(criarSolicitado);
  useEffect(() => {
    if (criarSolicitado === ultimoCriar.current) return;
    ultimoCriar.current = criarSolicitado;
    if (!bloqueado) setModal({ modo: "criar" });
  }, [criarSolicitado, bloqueado]);

  const usoPorFerramenta = useMemo(() => {
    const mapa = new Map<string, EffectiveAgent[]>();
    for (const agente of agentes) {
      for (const toolId of agente.deterministicToolIds) {
        mapa.set(toolId, [...(mapa.get(toolId) ?? []), agente]);
      }
    }
    return mapa;
  }, [agentes]);

  const nomesAgentes = useMemo(
    () => new Map([...agentes, ...consultoria].map((agente) => [agente.id, agente.nome])),
    [agentes, consultoria],
  );

  const ordenadas = useMemo(
    () => [...concessoes].sort((a, b) => Number(b.ativa) - Number(a.ativa) || a.nome.localeCompare(b.nome, "pt-BR")),
    [concessoes],
  );

  const totalHitl = concessoes.filter((item) => item.modo === "escrita_hitl").length;

  async function testar(concessao: ConcessaoFerramentaView) {
    if (bloqueado || testando.has(concessao.id)) return;
    setTestando((atual) => new Set(atual).add(concessao.id));
    const resposta = await api.testarConcessao(orgId, concessao.id);
    setTestando((atual) => {
      const proximo = new Set(atual);
      proximo.delete(concessao.id);
      return proximo;
    });
    if (!resposta.ok) {
      setTestes((atual) => ({ ...atual, [concessao.id]: { ok: false, erro: resposta.error } }));
      toast.error(`Teste de ${concessao.nome} não executado`, resumoErro(resposta.error));
      return;
    }
    setTestes((atual) => ({ ...atual, [concessao.id]: { ok: true, data: resposta.data } }));
    if (resposta.data.ok) {
      toast.success(`${concessao.nome}: conexão OK`, `${formatarIntervaloMs(resposta.data.latencyMs)} · ${resposta.data.mensagem}`);
    } else {
      toast.error(`${concessao.nome}: falha na conexão`, resposta.data.mensagem);
    }
  }

  async function iniciarLoginOAuth(concessao: Pick<ConcessaoFerramentaView, "id" | "nome">) {
    if (bloqueado || autenticandoOAuth.has(concessao.id)) return;
    setAutenticandoOAuth((atual) => new Set(atual).add(concessao.id));
    const { redirectUri, clientMetadataUrl } = oauthUrlsDaOrigem();
    const resposta = await api.iniciarOAuthConcessao(orgId, concessao.id, { redirectUri, clientMetadataUrl });
    setAutenticandoOAuth((atual) => {
      const proximo = new Set(atual);
      proximo.delete(concessao.id);
      return proximo;
    });
    if (!resposta.ok) {
      toast.error(`Login OAuth de ${concessao.nome}`, resumoErro(resposta.error));
      return;
    }
    const largura = 600;
    const altura = 720;
    const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - largura) / 2));
    const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - altura) / 2));
    const popup = window.open(
      resposta.data.authorizeUrl,
      `maxima-mcp-oauth-${concessao.id}`,
      `popup=yes,width=${largura},height=${altura},left=${left},top=${top}`,
    );
    if (!popup) {
      // Popup bloqueado pelo navegador: redireciona na mesma aba.
      window.location.assign(resposta.data.authorizeUrl);
    } else {
      toast.info(`Continue o login de ${concessao.nome}`, "Autorize o acesso na janela aberta para salvar os tokens no cofre.");
    }
  }

  async function desconectarOAuth(concessao: ConcessaoFerramentaView) {
    if (bloqueado || autenticandoOAuth.has(concessao.id)) return;
    setAutenticandoOAuth((atual) => new Set(atual).add(concessao.id));
    const resposta = await api.desconectarOAuthConcessao(orgId, concessao.id);
    setAutenticandoOAuth((atual) => {
      const proximo = new Set(atual);
      proximo.delete(concessao.id);
      return proximo;
    });
    if (!resposta.ok) {
      toast.error(`Não foi possível desconectar ${concessao.nome}`, resumoErro(resposta.error));
      return;
    }
    toast.success("Sessão OAuth encerrada", `${concessao.nome} · tokens removidos do cofre`);
    setRecarregar((valor) => valor + 1);
  }

  return (
    <>
      <section className="section">
        <div className="section-head">
          <div className="grow">
            <h2 className="section-title">Concessões de Ferramenta</h2>
            <p className="section-desc">
              {carregando && concessoes.length === 0
                ? "Carregando concessões…"
                : `${concessoes.length} ${concessoes.length === 1 ? "concessão" : "concessões"} · ${totalHitl} com escrita sob Aprovação Humana (HITL)`}
            </p>
          </div>
        </div>
        <div className="card">
          {carregando && concessoes.length === 0 ? (
            <div className="loading-row">
              <Loader2 size={14} className="spin" /> Carregando Concessões de Ferramenta…
            </div>
          ) : ordenadas.length === 0 ? (
            <div className="empty">
              <Plug size={20} />
              <span className="empty-title">Nenhuma concessão</span>
              <span>Autorize um servidor MCP, Open Finance ou API REST para os agentes desta Organização.</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setModal({ modo: "criar" })}
                disabled={bloqueado}
                title={bloqueado ? MOTIVO_OFFLINE_CONCESSOES : undefined}
              >
                <Plus size={13} /> Nova concessão
              </button>
            </div>
          ) : (
            ordenadas.map((concessao) => {
              const Icone = ICONE_TIPO[concessao.tipo];
              const escopo = concessao.agentId
                ? (nomesAgentes.get(concessao.agentId) ?? concessao.agentId)
                : "Todos os agentes";
              const detalhes = [
                concessao.endpointUrl ? hostDe(concessao.endpointUrl) : null,
                concessao.capabilities.length > 0 ? concessao.capabilities.join(", ") : null,
              ].filter((item): item is string => item !== null);
              const emTeste = testando.has(concessao.id);
              const emOAuth = autenticandoOAuth.has(concessao.id);
              const teste = testes[concessao.id];
              const authTipo = authTipoDeConcessao(concessao);
              const oauthStatus = oauthStatusDeConcessao(concessao);
              const mostraBotaoOAuth =
                TIPOS_COM_AUTH_HTTP.includes(concessao.tipo) &&
                Boolean(concessao.endpointUrl) &&
                (authTipo === "oauth2" || (teste?.ok === true && teste.data.requiresOAuth === true));
              return (
                <div className="card-row has-acoes" key={concessao.id} data-concessao-id={concessao.id}>
                  <span className="card-row-icon" aria-hidden="true">
                    <Icone size={15} />
                  </span>
                  <div className="card-row-main">
                    <div className="card-row-title concessao-title">
                      <span className="truncate concessao-nome">{concessao.nome}</span>
                      <span className="badge">{ROTULOS_TIPO_CONCESSAO[concessao.tipo]}</span>
                      {!concessao.ativa ? <span className="badge">Inativa</span> : null}
                      {authTipo === "oauth2" ? (
                        oauthStatus?.conectado ? (
                          <span
                            className="chip"
                            title={
                              [
                                oauthStatus.conectadoEm ? `Conectado em ${formatarDataHora(oauthStatus.conectadoEm)}` : null,
                                oauthStatus.expiresAt ? `Expira em ${formatarDataHora(oauthStatus.expiresAt)}` : null,
                                oauthStatus.hasRefreshToken ? "Renovação automática ativa" : null,
                              ]
                                .filter(Boolean)
                                .join(" · ") || "Autenticado via OAuth 2.1"
                            }
                          >
                            <ShieldCheck size={11} className="text-green" /> OAuth conectado
                          </span>
                        ) : (
                          <span className="chip" title="Clique em Fazer login para autenticar via OAuth 2.1">
                            <span className="dot is-yellow" aria-hidden="true" /> OAuth pendente
                          </span>
                        )
                      ) : concessao.hasSecret ? (
                        <span className="chip" title="Segredo cifrado no cofre; nunca exibido">
                          <KeyRound size={11} /> Credencial cifrada
                        </span>
                      ) : null}
                      <span
                        className="chip"
                        title={
                          concessao.modo === "escrita_hitl"
                            ? "Toda escrita exige Aprovação Humana antes de executar"
                            : "Somente leitura na Ferramenta Externa"
                        }
                      >
                        {concessao.modo === "escrita_hitl" ? <Lock size={11} /> : <span className="dot is-gray" aria-hidden="true" />}
                        {ROTULOS_MODO_CONCESSAO[concessao.modo]}
                      </span>
                    </div>
                    <div className="card-row-desc truncate">
                      <span className="mono">{concessao.toolKey}</span> · Nível mínimo{" "}
                      {ROTULOS_NIVEL_CURTO[concessao.minNivelPermissao]} ·{" "}
                      <span title={concessao.agentId ?? undefined}>{escopo}</span>
                    </div>
                    {detalhes.length > 0 ? (
                      <div className="card-row-desc text-3 truncate" title={concessao.endpointUrl}>
                        {detalhes.join(" · ")}
                      </div>
                    ) : null}
                    {(avisos.get(concessao.id) ?? []).map((texto) => (
                      <div className="test-result" key={texto}>
                        <AlertTriangle size={13} className="text-amber" aria-hidden="true" />
                        <span>{texto}</span>
                      </div>
                    ))}
                    {teste ? <LinhaResultadoTeste resultado={teste} /> : null}
                  </div>
                  <div className="card-row-control">
                    {mostraBotaoOAuth ? (
                      <button
                        type="button"
                        className={`btn btn-sm${oauthStatus?.conectado ? "" : " btn-primary"}`}
                        onClick={() => void iniciarLoginOAuth(concessao)}
                        disabled={bloqueado || emOAuth}
                        title={
                          bloqueado
                            ? MOTIVO_OFFLINE_CONCESSOES
                            : oauthStatus?.conectado
                              ? "Refazer login OAuth 2.1 pela aplicação"
                              : "Fazer login OAuth 2.1 pela aplicação"
                        }
                      >
                        {emOAuth ? <Loader2 size={12} className="spin" /> : <LogIn size={12} />}
                        {emOAuth ? "Conectando…" : oauthStatus?.conectado ? "Reconectar OAuth" : "Fazer login"}
                      </button>
                    ) : null}
                    {authTipo === "oauth2" && oauthStatus?.conectado ? (
                      <button
                        type="button"
                        className="icon-btn is-sm"
                        title="Desconectar OAuth (remover tokens)"
                        aria-label={`Desconectar OAuth de ${concessao.nome}`}
                        disabled={bloqueado || emOAuth}
                        onClick={() => void desconectarOAuth(concessao)}
                      >
                        <LogOut size={13} />
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void testar(concessao)}
                      disabled={bloqueado || emTeste}
                      title={bloqueado ? MOTIVO_OFFLINE_CONCESSOES : "Testar conexão com a Ferramenta Externa"}
                    >
                      {emTeste ? <Loader2 size={12} className="spin" /> : <Zap size={12} />}
                      {emTeste ? "Testando…" : "Testar conexão"}
                    </button>
                    <button
                      type="button"
                      className="icon-btn is-sm"
                      title="Editar concessão"
                      aria-label={`Editar ${concessao.nome}`}
                      disabled={bloqueado}
                      onClick={() => setModal({ modo: "editar", concessao })}
                    >
                      <Pencil size={13} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn is-sm"
                      title={concessao.hasSecret ? "Rotacionar credencial" : "Definir credencial"}
                      aria-label={`Rotacionar credencial de ${concessao.nome}`}
                      disabled={bloqueado}
                      onClick={() => setRotacionando(concessao)}
                    >
                      <KeyRound size={13} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn is-sm"
                      title="Apagar concessão"
                      aria-label={`Apagar ${concessao.nome}`}
                      disabled={bloqueado}
                      onClick={() => setApagando(concessao)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <div className="grow">
            <h2 className="section-title">Ferramentas Determinísticas</h2>
            <p className="section-desc">
              {FERRAMENTAS_DETERMINISTICAS.length} funções puras registradas em{" "}
              <span className="mono">@maxima/deterministic-tools</span>, com o número de agentes desta Organização que
              usam cada uma.
            </p>
          </div>
        </div>
        {GRUPOS_DETERMINISTICOS.map(({ grupo, icone: Icone }, indice) => {
          const ferramentas = FERRAMENTAS_DETERMINISTICAS.filter((item) => item.grupo === grupo);
          return (
            <div key={grupo}>
              <div className={`op-subhead${indice === 0 ? " is-first" : ""}`}>
                {grupo}
                <span className="count">{ferramentas.length}</span>
              </div>
              <div className="card">
                {ferramentas.map((ferramenta) => {
                  const usuarios = usoPorFerramenta.get(ferramenta.id) ?? [];
                  return (
                    <div className="card-row is-compact" key={ferramenta.id}>
                      <span className="card-row-icon" aria-hidden="true">
                        <Icone size={15} />
                      </span>
                      <div className="card-row-main">
                        <div className="card-row-title">{ferramenta.rotulo}</div>
                        <div className="card-row-desc">
                          <span className="mono">{ferramenta.id}</span>
                        </div>
                      </div>
                      <div className="card-row-control text-sm">
                        {carregandoAgentes ? (
                          <span className="skeleton" style={{ width: 64, height: 14 }} aria-hidden="true" />
                        ) : usuarios.length === 0 ? (
                          <span className="text-3">Nenhum agente</span>
                        ) : (
                          <span title={usuarios.map((agente) => agente.nome).join(", ")}>
                            {usuarios.length} {usuarios.length === 1 ? "agente" : "agentes"}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </section>

      <ConcessaoModal
        estado={modal}
        orgId={orgId}
        orgNome={activeOrg.nome}
        agentes={agentes}
        consultoria={consultoria}
        bloqueado={bloqueado}
        onClose={() => setModal(null)}
        onSalvo={(titulo, descricao, iniciarOAuthPara) => {
          setModal(null);
          toast.success(titulo, descricao);
          setRecarregar((valor) => valor + 1);
          if (iniciarOAuthPara) {
            void iniciarLoginOAuth(iniciarOAuthPara);
          }
        }}
      />
      <RotacionarModal
        concessao={rotacionando}
        orgId={orgId}
        bloqueado={bloqueado}
        onClose={() => setRotacionando(null)}
        onSalvo={(nome) => {
          setRotacionando(null);
          toast.success("Credencial atualizada", `${nome} · segredo cifrado no cofre`);
          setRecarregar((valor) => valor + 1);
        }}
      />
      <ConfirmDialog
        open={apagando !== null}
        titulo={apagando ? `Apagar a concessão “${apagando.nome}”?` : "Apagar concessão"}
        descricao={
          apagando
            ? `Os agentes perdem o acesso a ${apagando.toolKey} imediatamente e a credencial cifrada é descartada.`
            : undefined
        }
        rotuloConfirmar="Apagar concessão"
        bloqueado={bloqueado}
        motivoBloqueio={MOTIVO_OFFLINE_CONCESSOES}
        onClose={() => setApagando(null)}
        onConfirmar={() => api.apagarConcessao(orgId, apagando!.id)}
        onConcluido={() => {
          const alvo = apagando;
          setApagando(null);
          if (alvo) {
            setConcessoes((atual) => atual.filter((item) => item.id !== alvo.id));
            toast.success("Concessão apagada", alvo.nome);
          }
          setRecarregar((valor) => valor + 1);
        }}
      />
    </>
  );
}

function LinhaResultadoTeste({ resultado }: { resultado: ResultadoTeste }) {
  if (!resultado.ok) {
    return (
      <div className="test-result">
        <XCircle size={13} className="text-red" />
        <span>
          Teste não executado · {resultado.erro.mensagem}
          {resultado.erro.status ? ` (HTTP ${resultado.erro.status})` : ""}
        </span>
      </div>
    );
  }
  const { data } = resultado;
  return (
    <div className="test-result" title={`Testado em ${formatarDataHora(data.testadoEm)}`}>
      {data.ok ? <CheckCircle2 size={13} className="text-green" /> : <XCircle size={13} className="text-red" />}
      <span>
        <strong className={data.ok ? "text-green" : "text-red"} style={{ fontWeight: 500 }}>
          {data.ok ? "Conexão OK" : "Falha"}
        </strong>{" "}
        · {formatarIntervaloMs(data.latencyMs)}
        {data.statusCode !== null ? ` · HTTP ${data.statusCode}` : ""} · {data.mensagem}
      </span>
    </div>
  );
}

function ConcessaoModal({
  estado,
  orgId,
  orgNome,
  agentes,
  consultoria,
  bloqueado,
  onClose,
  onSalvo,
}: {
  estado: { modo: "criar" } | { modo: "editar"; concessao: ConcessaoFerramentaView } | null;
  orgId: string;
  orgNome: string;
  agentes: EffectiveAgent[];
  /** Na fazenda: especialistas da Consultoria da Máxima (rodam com os dados desta fazenda). */
  consultoria: EffectiveAgent[];
  bloqueado: boolean;
  onClose: () => void;
  onSalvo: (titulo: string, descricao: string, iniciarOAuthPara?: Pick<ConcessaoFerramentaView, "id" | "nome">) => void;
}) {
  const [form, setForm] = useState<FormConcessao>(FORM_INICIAL);
  const [erros, setErros] = useState<Partial<Record<CampoValidado, string>>>({});
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [copiadoRedirect, setCopiadoRedirect] = useState(false);
  const editando = estado?.modo === "editar";
  const suportaAuthHttp = TIPOS_COM_AUTH_HTTP.includes(form.tipo);
  const { redirectUri } = oauthUrlsDaOrigem();

  useEffect(() => {
    if (!estado) return;
    setForm(estado.modo === "editar" ? formDeConcessao(estado.concessao) : FORM_INICIAL);
    setErros({});
    setErroApi(null);
    setCopiadoRedirect(false);
  }, [estado]);

  function atualizar<K extends keyof FormConcessao>(campo: K, valor: FormConcessao[K]) {
    setForm((atual) => ({ ...atual, [campo]: valor }));
    if (campo in erros) setErros((atual) => ({ ...atual, [campo]: undefined }));
  }

  async function salvar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!estado || enviando || bloqueado) return;
    const encontrados = validar(form);
    setErros(encontrados);
    if (Object.values(encontrados).some(Boolean)) return;
    setErroApi(null);
    setEnviando(true);
    const endpointUrl = form.endpointUrl.trim();
    if (estado.modo === "editar") {
      const config = montarConfigAuth(form, estado.concessao.config);
      const secretOAuth = form.authTipo === "oauth2" && form.oauthClientSecret.trim()
        ? JSON.stringify({ client_secret: form.oauthClientSecret.trim() })
        : undefined;
      const resultado = await api.atualizarConcessao(orgId, estado.concessao.id, {
        nome: form.nome.trim(),
        tipo: form.tipo,
        modo: form.modo,
        minNivelPermissao: form.minNivelPermissao,
        agentId: form.agentId || null,
        endpointUrl: endpointUrl || null,
        capabilities: form.capabilities,
        config,
        ativa: form.ativa,
        ...(secretOAuth ? { secret: secretOAuth } : {}),
      });
      setEnviando(false);
      if (!resultado.ok) {
        setErroApi(resultado.error);
        return;
      }
      onSalvo("Concessão atualizada", `${form.nome.trim()} · ${ROTULOS_MODO_CONCESSAO[form.modo]}`);
      return;
    }
    const config = montarConfigAuth(form);
    const secret = montarSegredoInicial(form);
    const resultado = await api.createConcessao(orgId, {
      nome: form.nome.trim(),
      toolKey: form.toolKey.trim(),
      tipo: form.tipo,
      modo: form.modo,
      minNivelPermissao: form.minNivelPermissao,
      agentId: form.agentId || null,
      ...(endpointUrl ? { endpointUrl } : {}),
      capabilities: form.capabilities,
      config,
      ...(secret ? { secret } : {}),
    });
    setEnviando(false);
    if (!resultado.ok) {
      setErroApi(resultado.error);
      return;
    }
    const abrirLoginAgora = suportaAuthHttp && form.authTipo === "oauth2" && Boolean(endpointUrl);
    onSalvo(
      "Concessão criada",
      `${resultado.data.nome} · ${ROTULOS_MODO_CONCESSAO[resultado.data.modo]}`,
      abrirLoginAgora ? { id: resultado.data.id, nome: resultado.data.nome } : undefined,
    );
  }

  return (
    <Modal
      open={estado !== null}
      title={editando ? "Editar concessão" : "Nova concessão"}
      subtitle={
        editando
          ? "O toolKey é estável. Para trocar o segredo use Rotacionar credencial."
          : "Autorize uma Ferramenta Externa para os agentes desta Organização."
      }
      onClose={() => (enviando ? undefined : onClose())}
      size="md"
      footer={
        <>
          <span className="footer-note">{orgNome}</span>
          <button type="button" className="btn" onClick={onClose} disabled={enviando}>
            Cancelar
          </button>
          <button
            type="submit"
            form="form-concessao"
            className="btn btn-primary"
            disabled={enviando || bloqueado}
            title={bloqueado ? MOTIVO_OFFLINE_CONCESSOES : undefined}
          >
            {enviando ? <Loader2 size={14} className="spin" /> : null}
            {editando
              ? "Salvar alterações"
              : suportaAuthHttp && form.authTipo === "oauth2"
                ? "Criar e fazer login (OAuth)"
                : "Criar concessão"}
          </button>
        </>
      }
    >
      <form id="form-concessao" className="form-stack" onSubmit={salvar} noValidate>
        {erroApi ? <ErrorAlert erro={erroApi} /> : null}

        <div className="form-grid">
          <div className="field">
            <label htmlFor="concessao-nome" className="field-label">
              Nome <span className="req">*</span>
            </label>
            <input
              id="concessao-nome"
              className={`input${erros.nome ? " is-invalid" : ""}`}
              value={form.nome}
              onChange={(event) => atualizar("nome", event.target.value)}
              placeholder="ERP OB · Financeiro"
              disabled={enviando}
              data-autofocus
            />
            {erros.nome ? <p className="field-error">{erros.nome}</p> : null}
          </div>
          <div className="field">
            <label htmlFor="concessao-toolkey" className="field-label">
              toolKey <span className="req">*</span>
            </label>
            <input
              id="concessao-toolkey"
              className={`input input-mono${erros.toolKey ? " is-invalid" : ""}`}
              value={form.toolKey}
              onChange={(event) => atualizar("toolKey", event.target.value)}
              placeholder="erp_ob_financeiro"
              spellCheck={false}
              autoComplete="off"
              disabled={enviando || editando}
              title={editando ? "O toolKey não pode ser alterado depois de criado." : undefined}
            />
            {erros.toolKey ? <p className="field-error">{erros.toolKey}</p> : null}
          </div>

          <div className="field">
            <label htmlFor="concessao-tipo" className="field-label">
              Tipo
            </label>
            <select
              id="concessao-tipo"
              className="select"
              value={form.tipo}
              onChange={(event) => atualizar("tipo", event.target.value as ConcessaoTipo)}
              disabled={enviando}
            >
              {TIPOS.map((tipo) => (
                <option key={tipo} value={tipo}>
                  {ROTULOS_TIPO_CONCESSAO[tipo]}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="concessao-modo" className="field-label">
              Modo
            </label>
            <select
              id="concessao-modo"
              className="select"
              value={form.modo}
              onChange={(event) => atualizar("modo", event.target.value as ConcessaoModo)}
              disabled={enviando}
            >
              {MODOS.map((modo) => (
                <option key={modo} value={modo}>
                  {ROTULOS_MODO_CONCESSAO[modo]}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label htmlFor="concessao-nivel" className="field-label">
              Nível mínimo
            </label>
            <select
              id="concessao-nivel"
              className="select"
              value={form.minNivelPermissao}
              onChange={(event) => atualizar("minNivelPermissao", Number(event.target.value) as NivelPermissao)}
              disabled={enviando}
            >
              {NIVEIS.map((nivel) => (
                <option key={nivel} value={nivel}>
                  {ROTULOS_NIVEL_CURTO[nivel]}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="concessao-agente" className="field-label">
              Agente
            </label>
            <select
              id="concessao-agente"
              className="select"
              value={form.agentId}
              onChange={(event) => atualizar("agentId", event.target.value)}
              disabled={enviando}
            >
              <option value="">Todos os agentes da Organização</option>
              {TIERS.map((tier) => {
                const doTier = agentes.filter((agente) => agente.tier === tier);
                if (doTier.length === 0) return null;
                return (
                  <optgroup key={tier} label={ROTULOS_TIER[tier]}>
                    {doTier.map((agente) => (
                      <option key={agente.id} value={agente.id}>
                        {agente.nome}
                      </option>
                    ))}
                  </optgroup>
                );
              })}
              {consultoria.length > 0 ? (
                <optgroup label="Consultoria da Máxima (com os dados desta fazenda)">
                  {consultoria.map((agente) => (
                    <option key={agente.id} value={agente.id}>
                      {agente.nome}
                    </option>
                  ))}
                </optgroup>
              ) : null}
            </select>
          </div>

          <div className="field span-2">
            <label htmlFor="concessao-endpoint" className="field-label">
              Endpoint URL
              {TIPOS_COM_ENDPOINT.includes(form.tipo) ? <span className="req">*</span> : null}
            </label>
            <input
              id="concessao-endpoint"
              className={`input input-mono${erros.endpointUrl ? " is-invalid" : ""}`}
              type="url"
              value={form.endpointUrl}
              onChange={(event) => atualizar("endpointUrl", event.target.value)}
              placeholder={form.tipo === "open_finance_pluggy" ? "https://api.pluggy.ai" : "https://servidor.exemplo/mcp"}
              spellCheck={false}
              disabled={enviando}
            />
            {erros.endpointUrl ? <p className="field-error">{erros.endpointUrl}</p> : null}
          </div>

          <div className="field span-2">
            <label htmlFor="concessao-capacidades" className="field-label">
              Capacidades
            </label>
            <TagInput
              id="concessao-capacidades"
              value={form.capabilities}
              onChange={(tags) => atualizar("capabilities", tags)}
              placeholder="contas_pagar, extrato_bancario…"
              disabled={enviando}
            />
            <p className="field-hint">Separe por vírgula ou Enter.</p>
          </div>

          {suportaAuthHttp ? (
            <div className="field span-2">
              <label htmlFor="concessao-auth" className="field-label">
                Autenticação
              </label>
              <select
                id="concessao-auth"
                className="select"
                value={form.authTipo}
                onChange={(event) => atualizar("authTipo", event.target.value as AuthTipoUi)}
                disabled={enviando}
              >
                {(Object.keys(ROTULOS_AUTH_UI) as AuthTipoUi[]).map((tipoAuth) => (
                  <option key={tipoAuth} value={tipoAuth}>
                    {ROTULOS_AUTH_UI[tipoAuth]}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          {suportaAuthHttp && form.authTipo === "api_key_header" ? (
            <>
              <div className="field">
                <label htmlFor="concessao-header-name" className="field-label">
                  Nome do Header <span className="req">*</span>
                </label>
                <input
                  id="concessao-header-name"
                  className={`input input-mono${erros.headerName ? " is-invalid" : ""}`}
                  value={form.headerName}
                  onChange={(event) => atualizar("headerName", event.target.value)}
                  placeholder="X-API-Key"
                  spellCheck={false}
                  disabled={enviando}
                />
                {erros.headerName ? <p className="field-error">{erros.headerName}</p> : null}
              </div>
              <div className="field">
                <label htmlFor="concessao-header-prefix" className="field-label">
                  Prefixo (opcional)
                </label>
                <input
                  id="concessao-header-prefix"
                  className="input input-mono"
                  value={form.headerPrefix}
                  onChange={(event) => atualizar("headerPrefix", event.target.value)}
                  placeholder="ApiKey "
                  spellCheck={false}
                  disabled={enviando}
                />
              </div>
            </>
          ) : null}

          {suportaAuthHttp && form.authTipo === "oauth2" ? (
            <div className="field span-2">
              <div className="alert">
                <ShieldCheck size={14} />
                <div className="alert-body" style={{ display: "grid", gap: 8 }}>
                  <div>
                    <strong>Login OAuth 2.1 direto pelo painel:</strong> descobrimos automaticamente os endpoints
                    OAuth (<code>.well-known</code>) e registramos o cliente quando o servidor MCP suportar DCR. Os
                    tokens e o refresh automático ficam cifrados no cofre desta Organização.
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <span className="text-xs text-3">Redirect URI:</span>
                    <code className="mono text-xs" style={{ wordBreak: "break-all" }}>
                      {redirectUri}
                    </code>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        void navigator.clipboard?.writeText(redirectUri);
                        setCopiadoRedirect(true);
                        setTimeout(() => setCopiadoRedirect(false), 1800);
                      }}
                    >
                      {copiadoRedirect ? <Check size={11} /> : <Copy size={11} />}
                      {copiadoRedirect ? "Copiado" : "Copiar"}
                    </button>
                  </div>
                </div>
              </div>
              <details style={{ marginTop: 8 }}>
                <summary className="text-xs text-2" style={{ cursor: "pointer", userSelect: "none" }}>
                  Configuração manual de OAuth (opcional — use só se o servidor não suportar descoberta/DCR automático)
                </summary>
                <div className="form-grid" style={{ marginTop: 10 }}>
                  <div className="field">
                    <label htmlFor="concessao-oauth-client-id" className="field-label">
                      Client ID
                    </label>
                    <input
                      id="concessao-oauth-client-id"
                      className="input input-mono"
                      value={form.oauthClientId}
                      onChange={(event) => atualizar("oauthClientId", event.target.value)}
                      placeholder="Opcional com DCR automático"
                      spellCheck={false}
                      disabled={enviando}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="concessao-oauth-client-secret" className="field-label">
                      Client Secret
                    </label>
                    <input
                      id="concessao-oauth-client-secret"
                      className="input input-mono"
                      type="password"
                      autoComplete="new-password"
                      value={form.oauthClientSecret}
                      onChange={(event) => atualizar("oauthClientSecret", event.target.value)}
                      placeholder="Opcional (cifrado no cofre)"
                      spellCheck={false}
                      disabled={enviando}
                    />
                  </div>
                  <div className="field span-2">
                    <label htmlFor="concessao-oauth-scopes" className="field-label">
                      Escopos (separados por espaço)
                    </label>
                    <input
                      id="concessao-oauth-scopes"
                      className="input input-mono"
                      value={form.oauthScopes}
                      onChange={(event) => atualizar("oauthScopes", event.target.value)}
                      placeholder="Ex.: read write offline_access"
                      spellCheck={false}
                      disabled={enviando}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="concessao-oauth-auth-url" className="field-label">
                      Authorization URL
                    </label>
                    <input
                      id="concessao-oauth-auth-url"
                      className="input input-mono"
                      type="url"
                      value={form.oauthAuthUrl}
                      onChange={(event) => atualizar("oauthAuthUrl", event.target.value)}
                      placeholder="https://auth.exemplo/authorize"
                      spellCheck={false}
                      disabled={enviando}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="concessao-oauth-token-url" className="field-label">
                      Token URL
                    </label>
                    <input
                      id="concessao-oauth-token-url"
                      className="input input-mono"
                      type="url"
                      value={form.oauthTokenUrl}
                      onChange={(event) => atualizar("oauthTokenUrl", event.target.value)}
                      placeholder="https://auth.exemplo/token"
                      spellCheck={false}
                      disabled={enviando}
                    />
                  </div>
                </div>
              </details>
            </div>
          ) : null}

          {editando ? (
            <div className="field span-2">
              <span className="field-label">Status</span>
              <span className="row" style={{ gap: 8, minHeight: 32 }}>
                <button
                  type="button"
                  role="switch"
                  className="toggle"
                  aria-checked={form.ativa}
                  aria-label="Concessão ativa"
                  onClick={() => atualizar("ativa", !form.ativa)}
                  disabled={enviando}
                />
                <span className="text-sm text-2">
                  {form.ativa ? "Ativa — os agentes podem usar esta ferramenta" : "Inativa — acesso suspenso"}
                </span>
              </span>
            </div>
          ) : suportaAuthHttp && form.authTipo === "basic" ? (
            <>
              <div className="field">
                <label htmlFor="concessao-basic-user" className="field-label">
                  Usuário (Basic Auth)
                </label>
                <input
                  id="concessao-basic-user"
                  className="input input-mono"
                  value={form.basicUsername}
                  onChange={(event) => atualizar("basicUsername", event.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={enviando}
                />
              </div>
              <div className="field">
                <label htmlFor="concessao-basic-pass" className="field-label">
                  Senha (Basic Auth)
                </label>
                <input
                  id="concessao-basic-pass"
                  className="input input-mono"
                  type="password"
                  autoComplete="new-password"
                  value={form.basicPassword}
                  onChange={(event) => atualizar("basicPassword", event.target.value)}
                  disabled={enviando}
                />
              </div>
            </>
          ) : !suportaAuthHttp || form.authTipo === "bearer" || form.authTipo === "api_key_header" ? (
            <div className="field span-2">
              <label htmlFor="concessao-secret" className="field-label">
                {form.authTipo === "api_key_header" ? "API Key" : form.authTipo === "bearer" ? "Bearer Token" : "Credencial"}
              </label>
              <input
                id="concessao-secret"
                className="input input-mono"
                type="password"
                autoComplete="new-password"
                spellCheck={false}
                value={form.secret}
                onChange={(event) => atualizar("secret", event.target.value)}
                placeholder={
                  form.authTipo === "api_key_header"
                    ? "Chave de API enviada no header"
                    : form.authTipo === "bearer"
                      ? "Token Bearer"
                      : "Token ou segredo (opcional)"
                }
                disabled={enviando}
              />
              <p className="field-hint">
                Cifrada em repouso no cofre (AES-256-GCM) e nunca exibida novamente: o console mostra apenas que a
                credencial existe.
              </p>
            </div>
          ) : null}
        </div>

        {form.modo === "escrita_hitl" ? (
          <div className="alert alert-warn">
            <Lock size={14} />
            <div className="alert-body">
              Toda escrita nesta ferramenta abrirá um Pedido de liberação e exigirá Aprovação Humana antes de executar.
            </div>
          </div>
        ) : null}
      </form>
    </Modal>
  );
}

function RotacionarModal({
  concessao,
  orgId,
  bloqueado,
  onClose,
  onSalvo,
}: {
  concessao: ConcessaoFerramentaView | null;
  orgId: string;
  bloqueado: boolean;
  onClose: () => void;
  onSalvo: (nome: string) => void;
}) {
  const [segredo, setSegredo] = useState("");
  const [erroLocal, setErroLocal] = useState<string | null>(null);
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    setSegredo("");
    setErroLocal(null);
    setErroApi(null);
  }, [concessao]);

  async function salvar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!concessao || enviando || bloqueado) return;
    if (segredo.trim().length === 0) {
      setErroLocal("Informe o novo segredo.");
      return;
    }
    setErroApi(null);
    setEnviando(true);
    const resultado = await api.atualizarConcessao(orgId, concessao.id, { secret: segredo.trim() });
    setEnviando(false);
    if (!resultado.ok) {
      setErroApi(resultado.error);
      return;
    }
    setSegredo("");
    onSalvo(concessao.nome);
  }

  return (
    <Modal
      open={concessao !== null}
      title={concessao?.hasSecret ? "Rotacionar credencial" : "Definir credencial"}
      subtitle={concessao ? `${concessao.nome} · ${concessao.toolKey}` : undefined}
      size="sm"
      onClose={() => (enviando ? undefined : onClose())}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={enviando}>
            Cancelar
          </button>
          <button
            type="submit"
            form="form-rotacionar"
            className="btn btn-primary"
            disabled={enviando || bloqueado}
            title={bloqueado ? MOTIVO_OFFLINE_CONCESSOES : undefined}
          >
            {enviando ? <Loader2 size={14} className="spin" /> : <KeyRound size={14} />}
            Salvar credencial
          </button>
        </>
      }
    >
      <form id="form-rotacionar" className="form-stack" onSubmit={salvar} noValidate>
        {erroApi ? <ErrorAlert erro={erroApi} /> : null}
        <div className="field">
          <label htmlFor="rotacionar-secret" className="field-label">
            Novo segredo
          </label>
          <input
            id="rotacionar-secret"
            className="input input-mono"
            type="password"
            autoComplete="new-password"
            spellCheck={false}
            value={segredo}
            onChange={(event) => {
              setSegredo(event.target.value);
              setErroLocal(null);
            }}
            placeholder="Cole o novo token ou segredo"
            disabled={enviando}
            data-autofocus
          />
          <p className="field-hint">
            Campo somente de escrita: o segredo atual nunca é exibido. O novo valor substitui o anterior e é cifrado no
            cofre.
          </p>
        </div>
        {erroLocal ? <p className="field-error">{erroLocal}</p> : null}
      </form>
    </Modal>
  );
}
