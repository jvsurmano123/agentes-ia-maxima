"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Trash2,
  XCircle,
  Zap,
} from "lucide-react";
import type {
  ListProvedoresLlmResponse,
  LlmProvider,
  ProvedorLlmStatus,
  TestarProvedorLlmResponse,
} from "@maxima/shared-types";
import { Modal } from "@/components/Modal";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ErrorAlert, resumoErro } from "@/components/ErrorAlert";
import { useOrg } from "@/components/OrgContext";
import { useToast } from "@/components/Toast";
import { api } from "@/lib/api";
import { formatarDataHora, formatarIntervaloMs } from "@/lib/labels";
import {
  DESCRICOES_ORIGEM_PROVEDOR,
  DOT_ORIGEM_PROVEDOR,
  PLACEHOLDER_CHAVE,
  ROTULOS_ORIGEM_PROVEDOR,
  exibirDicaChave,
  familiaDoModelo,
  prontidaoCrossModel,
  rotuloProvedor,
  variavelAmbiente,
} from "@/lib/provedores";
import type { ApiErrorInfo } from "@/lib/types";

const MOTIVO_OFFLINE = "mastra-server indisponível — configurar provedores fica bloqueado até a conexão voltar.";

const INICIAIS: Record<LlmProvider, string> = { anthropic: "A", google: "G", openai: "O", deepseek: "D" };

type ResultadoTeste = { ok: true; data: TestarProvedorLlmResponse } | { ok: false; erro: ApiErrorInfo };

function rotuloModelo(modelo: string): string {
  const familia = familiaDoModelo(modelo);
  return familia ? `${rotuloProvedor(familia)} · ${modelo.split("/").slice(1).join("/") || modelo}` : modelo;
}

export function ProvedoresTab({ refreshKey }: { refreshKey: number }) {
  const { activeOrg, source } = useOrg();
  const toast = useToast();
  const orgId = activeOrg.id;
  const offline = source !== "live";

  const [dados, setDados] = useState<ListProvedoresLlmResponse | null>(null);
  const [erro, setErro] = useState<ApiErrorInfo | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [configurando, setConfigurando] = useState<ProvedorLlmStatus | null>(null);
  const [removendo, setRemovendo] = useState<ProvedorLlmStatus | null>(null);
  const [testando, setTestando] = useState<Set<LlmProvider>>(() => new Set());
  const [alternando, setAlternando] = useState<Set<LlmProvider>>(() => new Set());
  const [testes, setTestes] = useState<Partial<Record<LlmProvider, ResultadoTeste>>>({});

  const carregar = useCallback(async () => {
    setCarregando(true);
    const resposta = await api.listProvedoresLlm(orgId);
    if (resposta.ok) {
      setDados(resposta.data);
      setErro(null);
    } else {
      setErro(resposta.error);
    }
    setCarregando(false);
  }, [orgId]);

  useEffect(() => {
    void carregar();
  }, [carregar, refreshKey]);

  function marcar(setter: typeof setTestando, provider: LlmProvider, valor: boolean) {
    setter((atual) => {
      const proximo = new Set(atual);
      if (valor) proximo.add(provider);
      else proximo.delete(provider);
      return proximo;
    });
  }

  async function testar(item: ProvedorLlmStatus) {
    if (offline || testando.has(item.provider)) return;
    marcar(setTestando, item.provider, true);
    const resposta = await api.testarProvedorLlm(orgId, item.provider);
    marcar(setTestando, item.provider, false);
    if (!resposta.ok) {
      setTestes((atual) => ({ ...atual, [item.provider]: { ok: false, erro: resposta.error } }));
      toast.error(`Teste de ${item.label} não executado`, resumoErro(resposta.error));
      return;
    }
    setTestes((atual) => ({ ...atual, [item.provider]: { ok: true, data: resposta.data } }));
    if (resposta.data.ok) toast.success(`${item.label} respondeu`, `${formatarIntervaloMs(resposta.data.latencyMs)} · ${resposta.data.mensagem}`);
    else toast.error(`${item.label} não respondeu`, resposta.data.mensagem);
    void carregar();
  }

  async function alternarAtivo(item: ProvedorLlmStatus) {
    if (offline || !item.registro || alternando.has(item.provider)) return;
    marcar(setAlternando, item.provider, true);
    const resposta = await api.salvarProvedorLlm(orgId, { provider: item.provider, ativo: !item.registro.ativo });
    marcar(setAlternando, item.provider, false);
    if (!resposta.ok) {
      toast.error(`Não foi possível alterar ${item.label}`, resumoErro(resposta.error));
      return;
    }
    toast.success(item.registro.ativo ? `${item.label} desativado` : `${item.label} ativado`);
    void carregar();
  }

  if (erro && !dados) {
    return (
      <section className="section">
        <div className="stack">
          <ErrorAlert erro={erro} titulo="Não foi possível carregar os Provedores de IA" />
          <div>
            <button type="button" className="btn btn-sm" onClick={() => void carregar()}>
              <RefreshCw size={12} /> Tentar novamente
            </button>
          </div>
        </div>
      </section>
    );
  }

  if (!dados) {
    return (
      <div className="loading-row">
        <Loader2 size={14} className="spin" /> Carregando Provedores de IA…
      </div>
    );
  }

  const prontidao = prontidaoCrossModel(dados.familiasAtivas);
  const familiaExecutor = familiaDoModelo(dados.executorModel);
  const familiaAuditor = familiaDoModelo(dados.auditorModel);
  const mesmaFamilia = familiaExecutor !== null && familiaExecutor === familiaAuditor;
  const pronta = dados.auditoriaCrossModelPronta && !mesmaFamilia;

  return (
    <>
      <section className="section">
        <div className="section-head">
          <div className="grow">
            <h2 className="section-title">Provedores de IA (Cross-Model)</h2>
            <p className="section-desc">
              Chaves por Organização ficam cifradas no cofre; sem chave no cofre, vale a variável de ambiente do
              servidor. O Auditor Cross-Model precisa de uma família de modelo diferente da do Executor.
            </p>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={() => void carregar()}
            disabled={carregando}
            title="Atualizar provedores"
            aria-label="Atualizar provedores"
          >
            <RefreshCw size={14} className={carregando ? "spin" : undefined} />
          </button>
        </div>

        <div className={`xmodel-banner${pronta ? " is-ready" : ""}`} role="status" aria-live="polite">
          <span className="card-row-icon" aria-hidden="true">
            {pronta ? <ShieldCheck size={15} className="text-green" /> : <AlertTriangle size={15} className="text-amber" />}
          </span>
          <div className="grow" style={{ minWidth: 0 }}>
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              <span className="fw-500">Auditoria Cross-Model</span>
              <span className={`badge ${pronta ? "is-green" : "is-amber"}`}>{prontidao.rotulo}</span>
              <span className={`badge ${pronta ? "is-green" : "is-amber"}`}>{pronta ? "Pronta" : "Incompleta"}</span>
            </div>
            <div className="text-sm text-2" style={{ marginTop: 2 }}>
              {mesmaFamilia
                ? "Executor e Auditor estão na mesma família de modelo — ajuste DEFAULT_AUDITOR_MODEL no servidor."
                : prontidao.detalhe}
            </div>
            <div className="xmodel-models">
              <span className="chip is-mono" title={dados.executorModel}>
                Executor · {rotuloModelo(dados.executorModel)}
              </span>
              <span className="chip is-mono" title={dados.auditorModel}>
                Auditor · {rotuloModelo(dados.auditorModel)}
              </span>
            </div>
          </div>
        </div>

        {erro ? <ErrorAlert erro={erro} titulo="Falha ao atualizar a lista" /> : null}

        <div className="prov-grid">
          {dados.provedores.map((item) => {
            const registro = item.registro;
            const teste = testes[item.provider];
            const emTeste = testando.has(item.provider);
            const ativo = registro ? registro.ativo : item.origem === "ambiente";
            return (
              <article
                key={item.provider}
                className={`prov-card${item.origem === "ausente" || !ativo ? " is-off" : ""}`}
                data-provider={item.provider}
                aria-label={item.label}
              >
                <div className="prov-head">
                  <span className="ws-avatar is-lg" aria-hidden="true">
                    {INICIAIS[item.provider]}
                  </span>
                  <div className="grow" style={{ minWidth: 0 }}>
                    <div className="prov-name truncate">{item.label}</div>
                    <div className="text-sm text-3 mono">{item.provider}</div>
                  </div>
                  <span className="chip" title={DESCRICOES_ORIGEM_PROVEDOR[item.origem]}>
                    <span className={`dot ${DOT_ORIGEM_PROVEDOR[item.origem]}`} aria-hidden="true" />
                    {ROTULOS_ORIGEM_PROVEDOR[item.origem]}
                  </span>
                </div>

                <dl className="kv">
                  <dt>Chave</dt>
                  <dd className="mono truncate">
                    {exibirDicaChave(registro?.keyHint, item.origem)}
                    {item.origem === "ambiente" ? (
                      <span className="text-3"> · {variavelAmbiente(item.provider)}</span>
                    ) : null}
                  </dd>
                  <dt>Status</dt>
                  <dd>
                    {registro ? (
                      <span className="row" style={{ gap: 8 }}>
                        <button
                          type="button"
                          role="switch"
                          className="toggle"
                          aria-checked={registro.ativo}
                          aria-label={registro.ativo ? `Desativar ${item.label}` : `Ativar ${item.label}`}
                          disabled={offline || alternando.has(item.provider)}
                          title={offline ? MOTIVO_OFFLINE : undefined}
                          onClick={() => void alternarAtivo(item)}
                        />
                        <span className="text-sm text-2">{registro.ativo ? "Ativo" : "Inativo"}</span>
                      </span>
                    ) : (
                      <span className="text-2">{item.origem === "ambiente" ? "Ativo (servidor)" : "Indisponível"}</span>
                    )}
                  </dd>
                  <dt>Último teste</dt>
                  <dd className="truncate">
                    {registro?.ultimoTesteEm ? (
                      <>
                        <span className={registro.ultimoTesteStatus === "ok" ? "text-green" : "text-red"}>
                          {registro.ultimoTesteStatus === "ok" ? "OK" : (registro.ultimoTesteStatus ?? "—")}
                        </span>
                        <span className="text-3"> · {formatarDataHora(registro.ultimoTesteEm)}</span>
                      </>
                    ) : (
                      <span className="text-3">Nunca testado</span>
                    )}
                  </dd>
                  {registro?.baseUrl ? (
                    <>
                      <dt>Base URL</dt>
                      <dd className="mono truncate" title={registro.baseUrl}>
                        {registro.baseUrl}
                      </dd>
                    </>
                  ) : null}
                </dl>

                {teste ? (
                  teste.ok ? (
                    <div className="test-result">
                      {teste.data.ok ? <CheckCircle2 size={13} className="text-green" /> : <XCircle size={13} className="text-red" />}
                      <span>
                        <strong className={teste.data.ok ? "text-green" : "text-red"} style={{ fontWeight: 500 }}>
                          {teste.data.ok ? "Respondeu" : "Falhou"}
                        </strong>{" "}
                        · {formatarIntervaloMs(teste.data.latencyMs)}
                        {teste.data.statusCode !== null ? ` · HTTP ${teste.data.statusCode}` : ""} · {teste.data.mensagem}
                        {teste.data.modelsSample && teste.data.modelsSample.length > 0 ? (
                          <span className="text-3"> · {teste.data.modelsSample.slice(0, 3).join(", ")}</span>
                        ) : null}
                      </span>
                    </div>
                  ) : (
                    <div className="test-result">
                      <XCircle size={13} className="text-red" />
                      <span>Teste não executado · {teste.erro.mensagem}</span>
                    </div>
                  )
                ) : null}

                <div className="prov-actions">
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setConfigurando(item)}
                    disabled={offline}
                    title={offline ? MOTIVO_OFFLINE : undefined}
                  >
                    <KeyRound size={12} /> {registro?.hasKey ? "Substituir chave" : "Configurar chave"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void testar(item)}
                    disabled={offline || emTeste || item.origem === "ausente"}
                    title={
                      offline ? MOTIVO_OFFLINE : item.origem === "ausente" ? "Configure uma chave antes de testar" : "Testar provedor"
                    }
                  >
                    {emTeste ? <Loader2 size={12} className="spin" /> : <Zap size={12} />}
                    {emTeste ? "Testando…" : "Testar provedor"}
                  </button>
                  {registro ? (
                    <button
                      type="button"
                      className="btn btn-sm btn-danger-text"
                      onClick={() => setRemovendo(item)}
                      disabled={offline}
                      title={offline ? MOTIVO_OFFLINE : "Remover a chave do cofre"}
                    >
                      <Trash2 size={12} /> Remover
                    </button>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      </section>

      <ProvedorModal
        item={configurando}
        orgId={orgId}
        offline={offline}
        onClose={() => setConfigurando(null)}
        onSalvo={(label) => {
          setConfigurando(null);
          toast.success(`${label} configurado`, "Chave cifrada no cofre — nunca é exibida de volta.");
          void carregar();
        }}
      />
      <ConfirmDialog
        open={removendo !== null}
        titulo={removendo ? `Remover ${removendo.label} do cofre?` : "Remover provedor"}
        descricao={
          removendo
            ? `A chave cifrada desta Organização é apagada. Se ${variavelAmbiente(removendo.provider)} existir no servidor, ela volta a valer.`
            : undefined
        }
        rotuloConfirmar="Remover chave"
        bloqueado={offline}
        motivoBloqueio={MOTIVO_OFFLINE}
        onClose={() => setRemovendo(null)}
        onConfirmar={() => api.removerProvedorLlm(orgId, removendo!.provider)}
        onConcluido={() => {
          const alvo = removendo;
          setRemovendo(null);
          if (alvo) toast.success(`${alvo.label} removido do cofre`);
          void carregar();
        }}
      />
    </>
  );
}

function ProvedorModal({
  item,
  orgId,
  offline,
  onClose,
  onSalvo,
}: {
  item: ProvedorLlmStatus | null;
  orgId: string;
  offline: boolean;
  onClose: () => void;
  onSalvo: (label: string) => void;
}) {
  const [nome, setNome] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [ativo, setAtivo] = useState(true);
  const [erroLocal, setErroLocal] = useState<string | null>(null);
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    if (!item) return;
    setNome(item.registro?.nome ?? item.label);
    setApiKey("");
    setBaseUrl(item.registro?.baseUrl ?? "");
    setAtivo(item.registro?.ativo ?? true);
    setErroLocal(null);
    setErroApi(null);
  }, [item]);

  const temChave = Boolean(item?.registro?.hasKey);

  async function salvar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!item || enviando || offline) return;
    const chave = apiKey.trim();
    if (!temChave && chave.length === 0) {
      setErroLocal("Informe a chave de API do provedor.");
      return;
    }
    if (chave.length > 0 && chave.length < 8) {
      setErroLocal("A chave parece curta demais (mínimo de 8 caracteres).");
      return;
    }
    const url = baseUrl.trim();
    if (url) {
      try {
        new URL(url);
      } catch {
        setErroLocal("Base URL inválida. Ex.: https://api.deepseek.com");
        return;
      }
    }
    setErroLocal(null);
    setErroApi(null);
    setEnviando(true);
    const resposta = await api.salvarProvedorLlm(orgId, {
      provider: item.provider,
      ...(nome.trim() ? { nome: nome.trim() } : {}),
      ...(chave ? { apiKey: chave } : {}),
      baseUrl: url || null,
      ativo,
    });
    setEnviando(false);
    if (!resposta.ok) {
      setErroApi(resposta.error);
      return;
    }
    setApiKey("");
    onSalvo(item.label);
  }

  return (
    <Modal
      open={item !== null}
      title={item ? `${temChave ? "Substituir chave" : "Configurar"} · ${item.label}` : "Configurar provedor"}
      subtitle="A chave é cifrada no cofre desta Organização e nunca volta ao console."
      size="sm"
      onClose={() => (enviando ? undefined : onClose())}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={enviando}>
            Cancelar
          </button>
          <button
            type="submit"
            form="form-provedor"
            className="btn btn-primary"
            disabled={enviando || offline}
            title={offline ? MOTIVO_OFFLINE : undefined}
          >
            {enviando ? <Loader2 size={14} className="spin" /> : <KeyRound size={14} />}
            Salvar no cofre
          </button>
        </>
      }
    >
      {item ? (
        <form id="form-provedor" className="form-stack" onSubmit={salvar} noValidate>
          {erroApi ? <ErrorAlert erro={erroApi} /> : null}
          <div className="field">
            <label htmlFor="provedor-chave" className="field-label">
              Chave de API {temChave ? null : <span className="req">*</span>}
            </label>
            <input
              id="provedor-chave"
              className="input input-mono"
              type="password"
              autoComplete="new-password"
              spellCheck={false}
              value={apiKey}
              onChange={(event) => {
                setApiKey(event.target.value);
                setErroLocal(null);
              }}
              placeholder={temChave ? "Deixe em branco para manter a chave atual" : PLACEHOLDER_CHAVE[item.provider]}
              disabled={enviando}
              data-autofocus
            />
            <p className="field-hint">
              {temChave
                ? `Chave atual: ${exibirDicaChave(item.registro?.keyHint, "cofre")} (o valor completo não é exibido).`
                : "Somente escrita: depois de salva, o console mostra apenas uma dica mascarada."}
            </p>
          </div>
          <div className="field">
            <label htmlFor="provedor-nome" className="field-label">
              Nome de exibição
            </label>
            <input
              id="provedor-nome"
              className="input"
              value={nome}
              onChange={(event) => setNome(event.target.value)}
              disabled={enviando}
            />
          </div>
          <div className="field">
            <label htmlFor="provedor-url" className="field-label">
              Base URL (opcional)
            </label>
            <input
              id="provedor-url"
              className="input input-mono"
              type="url"
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
              placeholder="Endpoint padrão do provedor"
              spellCheck={false}
              disabled={enviando}
            />
          </div>
          <div className="field">
            <span className="field-label">Status</span>
            <span className="row" style={{ gap: 8, minHeight: 32 }}>
              <button
                type="button"
                role="switch"
                className="toggle"
                aria-checked={ativo}
                aria-label="Provedor ativo"
                onClick={() => setAtivo((valor) => !valor)}
                disabled={enviando}
              />
              <span className="text-sm text-2">{ativo ? "Ativo para Executor e Auditor" : "Inativo"}</span>
            </span>
          </div>
          {erroLocal ? <p className="field-error">{erroLocal}</p> : null}
        </form>
      ) : null}
    </Modal>
  );
}
