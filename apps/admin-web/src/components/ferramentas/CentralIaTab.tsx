"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  BellRing,
  CheckCircle2,
  KeyRound,
  Loader2,
  Pencil,
  Plug,
  Plus,
  Power,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  XCircle,
  Zap,
} from "lucide-react";
import {
  IA_FUNCAO_DESCRICOES,
  IA_FUNCAO_LABELS,
  IA_FUNCAO_SITUACAO_LABELS,
  IA_FUNCOES_DESLIGADAS,
  LLM_PROVIDER_LABELS,
  type CentralIaResponse,
  type ConexaoIa,
  type IaFuncao,
  type IaFuncaoEstado,
  type SalvarConexaoIaResponse,
  type TestarConexaoIaResponse,
  type TestarIaFuncaoResponse,
} from "@maxima/shared-types";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ErrorAlert, resumoErro } from "@/components/ErrorAlert";
import { useOrg } from "@/components/OrgContext";
import { useToast } from "@/components/Toast";
import { api } from "@/lib/api";
import {
  BADGE_SITUACAO,
  IDIOMAS_TRANSCRICAO,
  ROTULO_ORIGEM,
  SIGLA_DO_TIPO,
  exibirDicaChave,
  rotuloDegrau,
} from "@/lib/central-ia";
import { formatarDataHora, formatarIntervaloMs } from "@/lib/labels";
import type { ApiErrorInfo } from "@/lib/types";
import { ConexaoIaModal, type AlvoConexaoModal } from "./ConexaoIaModal";
import { FuncaoIaModal } from "./FuncaoIaModal";

const MOTIVO_OFFLINE = "mastra-server indisponível: a Central de IA fica só para leitura até a conexão voltar.";

type Resultado<T> = { ok: true; data: T } | { ok: false; erro: ApiErrorInfo };

function alternar<T>(conjunto: Set<T>, item: T, ligado: boolean): Set<T> {
  const proximo = new Set(conjunto);
  if (ligado) proximo.add(item);
  else proximo.delete(item);
  return proximo;
}

export function CentralIaTab() {
  const { source } = useOrg();
  const toast = useToast();
  const offline = source !== "live";

  const [dados, setDados] = useState<CentralIaResponse | null>(null);
  const [erro, setErro] = useState<ApiErrorInfo | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [alvoConexao, setAlvoConexao] = useState<AlvoConexaoModal | null>(null);
  const [editandoFuncao, setEditandoFuncao] = useState<IaFuncaoEstado | null>(null);
  const [removendo, setRemovendo] = useState<ConexaoIa | null>(null);
  const [desativando, setDesativando] = useState<ConexaoIa | null>(null);
  const [testandoConexao, setTestandoConexao] = useState<Set<string>>(() => new Set());
  const [alternando, setAlternando] = useState<Set<string>>(() => new Set());
  const [testesConexao, setTestesConexao] = useState<Record<string, Resultado<TestarConexaoIaResponse>>>({});
  const [testandoFuncao, setTestandoFuncao] = useState<Set<IaFuncao>>(() => new Set());
  const [testesFuncao, setTestesFuncao] = useState<Partial<Record<IaFuncao, Resultado<TestarIaFuncaoResponse>>>>({});

  const carregar = useCallback(async () => {
    setCarregando(true);
    const resposta = await api.getCentralIa();
    if (resposta.ok) {
      setDados(resposta.data);
      setErro(null);
    } else {
      setErro(resposta.error);
    }
    setCarregando(false);
  }, []);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  function avisarSalvo(resposta: SalvarConexaoIaResponse, acao: string) {
    const { conexao, teste } = resposta;
    if (teste) setTestesConexao((atual) => ({ ...atual, [conexao.id]: { ok: true, data: teste } }));
    if (!teste) toast.success(`${conexao.nome} ${acao}`);
    else if (teste.ok) {
      toast.success(
        `${conexao.nome} ${acao}`,
        `Respondeu em ${formatarIntervaloMs(teste.latencyMs)} · ${teste.modelos.length} ${teste.modelos.length === 1 ? "modelo" : "modelos"}`,
      );
    } else toast.error(`${conexao.nome} ${acao}, mas o teste falhou`, teste.mensagem);
  }

  async function testarConexao(conexao: ConexaoIa) {
    if (offline || testandoConexao.has(conexao.id)) return;
    setTestandoConexao((atual) => alternar(atual, conexao.id, true));
    const resposta = await api.testarConexaoIa(conexao.id);
    setTestandoConexao((atual) => alternar(atual, conexao.id, false));
    if (!resposta.ok) {
      setTestesConexao((atual) => ({ ...atual, [conexao.id]: { ok: false, erro: resposta.error } }));
      toast.error(`Teste de ${conexao.nome} não executado`, resumoErro(resposta.error));
      return;
    }
    setTestesConexao((atual) => ({ ...atual, [conexao.id]: { ok: true, data: resposta.data } }));
    if (resposta.data.ok) toast.success(`${conexao.nome} respondeu`, `${formatarIntervaloMs(resposta.data.latencyMs)} · ${resposta.data.mensagem}`);
    else toast.error(`${conexao.nome} não respondeu`, resposta.data.mensagem);
    void carregar();
  }

  async function definirAtiva(conexao: ConexaoIa, ativo: boolean) {
    setAlternando((atual) => alternar(atual, conexao.id, true));
    const resposta = await api.atualizarConexaoIa(conexao.id, { ativo });
    setAlternando((atual) => alternar(atual, conexao.id, false));
    if (!resposta.ok) {
      toast.error(`Não foi possível ${ativo ? "ativar" : "desativar"} ${conexao.nome}`, resumoErro(resposta.error));
      return;
    }
    if (ativo) avisarSalvo(resposta.data, "ativada");
    else toast.success(`${conexao.nome} desativada`);
    void carregar();
  }

  function pedirAlternancia(conexao: ConexaoIa) {
    if (offline || alternando.has(conexao.id)) return;
    // Desativar uma conexão em uso manda as funções para o reserva: pede confirmação.
    if (conexao.ativo && conexao.emUso.length > 0) setDesativando(conexao);
    else void definirAtiva(conexao, !conexao.ativo);
  }

  async function testarFuncao(funcao: IaFuncao) {
    if (offline || testandoFuncao.has(funcao)) return;
    setTestandoFuncao((atual) => alternar(atual, funcao, true));
    const resposta = await api.testarIaFuncao(funcao);
    setTestandoFuncao((atual) => alternar(atual, funcao, false));
    if (!resposta.ok) {
      setTestesFuncao((atual) => ({ ...atual, [funcao]: { ok: false, erro: resposta.error } }));
      toast.error(`${IA_FUNCAO_LABELS[funcao]}: teste não executado`, resumoErro(resposta.error));
      return;
    }
    setTestesFuncao((atual) => ({ ...atual, [funcao]: { ok: true, data: resposta.data } }));
    if (resposta.data.ok) toast.success(`${IA_FUNCAO_LABELS[funcao]} respondeu`, resposta.data.mensagem);
    else toast.error(`${IA_FUNCAO_LABELS[funcao]} não respondeu`, resposta.data.mensagem);
    void carregar();
  }

  if (erro && !dados) {
    return (
      <section className="section">
        <div className="stack">
          <ErrorAlert erro={erro} titulo="Não foi possível abrir a Central de IA" />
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
        <Loader2 size={14} className="spin" /> Carregando a Central de IA…
      </div>
    );
  }

  const { conexoes, funcoes, alertas, ambiente, crossModel, cofreEfemero } = dados;

  return (
    <>
      {cofreEfemero ? (
        <div className="alert alert-warn" role="alert" style={{ marginBottom: 12 }}>
          <ShieldAlert size={15} />
          <div className="alert-body">
            <div className="alert-title">O servidor está sem a chave-mestra do cofre</div>
            Sem <code>CREDENTIALS_ENCRYPTION_KEY</code>, uma chave salva agora ficaria ilegível depois de reiniciar. Por
            isso criar conexões e trocar chaves está bloqueado até a variável ser configurada no servidor.
          </div>
        </div>
      ) : null}

      {alertas.length > 0 ? (
        <div className="alert alert-warn" role="status" style={{ marginBottom: 12 }}>
          <BellRing size={15} />
          <div className="alert-body">
            <div className="alert-title">Alertas recentes</div>
            <ul className="ia-alertas">
              {alertas.slice(0, 5).map((alerta) => (
                <li key={`${alerta.em}-${alerta.tipo}-${alerta.funcao ?? ""}`}>
                  {alerta.mensagem} <span className="text-3">· {formatarDataHora(alerta.em)}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}

      <div className={`xmodel-banner${crossModel.ok ? " is-ready" : ""}`} role="status" aria-live="polite">
        <span className="card-row-icon" aria-hidden="true">
          {crossModel.ok ? <ShieldCheck size={15} className="text-green" /> : <AlertTriangle size={15} className="text-amber" />}
        </span>
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            <span className="fw-500">Auditoria Cross-Model</span>
            <span className={`badge ${crossModel.ok ? "is-green" : "is-amber"}`}>{crossModel.ok ? "Independente" : "Atenção"}</span>
          </div>
          <div className="text-sm text-2" style={{ marginTop: 2 }}>
            {crossModel.mensagem}
          </div>
        </div>
        <button
          type="button"
          className="icon-btn"
          onClick={() => void carregar()}
          disabled={carregando}
          title="Atualizar a Central de IA"
          aria-label="Atualizar a Central de IA"
        >
          <RefreshCw size={14} className={carregando ? "spin" : undefined} />
        </button>
      </div>

      {erro ? <ErrorAlert erro={erro} titulo="Falha ao atualizar a Central de IA" /> : null}

      {/* ------------------------------------------------------------------ */}
      <section className="section" aria-labelledby="ia-uso">
        <div className="section-head">
          <div className="grow">
            <h2 className="section-title" id="ia-uso">
              Uso da IA
            </h2>
            <p className="section-desc">
              Cada função usa o modelo principal. Se ele falhar, o reserva responde na hora e o alerta aparece aqui. Sem
              nenhum dos dois, vale a variável do servidor.
            </p>
          </div>
        </div>
        <div className="ia-funcoes">
          {funcoes.map((estado) => (
            <FuncaoLinha
              key={estado.funcao}
              estado={estado}
              conexoes={conexoes}
              teste={testesFuncao[estado.funcao]}
              testando={testandoFuncao.has(estado.funcao)}
              offline={offline}
              onTestar={() => void testarFuncao(estado.funcao)}
              onAlterar={() => setEditandoFuncao(estado)}
            />
          ))}
        </div>
      </section>

      {/* ------------------------------------------------------------------ */}
      <section className="section" aria-labelledby="ia-conexoes">
        <div className="section-head">
          <div className="grow">
            <h2 className="section-title" id="ia-conexoes">
              Conexões
            </h2>
            <p className="section-desc">
              Cada conexão é um fornecedor com endpoint e chave. As chaves ficam cifradas e valem para todas as
              Organizações.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => setAlvoConexao({ modo: "nova" })}
            disabled={offline || cofreEfemero}
            title={offline ? MOTIVO_OFFLINE : cofreEfemero ? "Configure CREDENTIALS_ENCRYPTION_KEY no servidor antes." : undefined}
          >
            <Plus size={13} /> Nova conexão
          </button>
        </div>

        {conexoes.length === 0 ? (
          <div className="card empty">
            <Plug size={20} />
            <div className="empty-title">Nenhuma conexão ainda</div>
            <div>As funções usam só as variáveis do servidor. Crie uma conexão para escolher os modelos aqui.</div>
          </div>
        ) : (
          <div className="prov-grid">
            {conexoes.map((conexao) => (
              <ConexaoCartao
                key={conexao.id}
                conexao={conexao}
                teste={testesConexao[conexao.id]}
                testando={testandoConexao.has(conexao.id)}
                alternando={alternando.has(conexao.id)}
                offline={offline}
                cofreEfemero={cofreEfemero}
                onTestar={() => void testarConexao(conexao)}
                onTrocarChave={() => setAlvoConexao({ modo: "chave", conexao })}
                onEditar={() => setAlvoConexao({ modo: "editar", conexao })}
                onAlternar={() => pedirAlternancia(conexao)}
                onRemover={() => setRemovendo(conexao)}
              />
            ))}
          </div>
        )}
      </section>

      {/* ------------------------------------------------------------------ */}
      <section className="section" aria-labelledby="ia-ambiente">
        <div className="section-head">
          <div className="grow">
            <h2 className="section-title" id="ia-ambiente">
              Variáveis do servidor
            </h2>
            <p className="section-desc">
              Reserva de emergência: só entram quando a função fica sem principal e sem reserva utilizáveis. Mudam no
              servidor, não aqui.
            </p>
          </div>
        </div>
        <div className="ia-ambiente">
          {ambiente.map((item) => (
            <span
              key={item.variavel}
              className="chip is-mono"
              title={`${LLM_PROVIDER_LABELS[item.provider]}: ${item.configurada ? "configurada" : "não configurada"}`}
            >
              <span className={`dot ${item.configurada ? "is-green" : "is-gray"}`} aria-hidden="true" />
              {item.variavel}
              <span className="text-3">{item.configurada ? "configurada" : "ausente"}</span>
            </span>
          ))}
        </div>
      </section>

      <ConexaoIaModal
        alvo={alvoConexao}
        bloqueado={offline}
        motivoBloqueio={MOTIVO_OFFLINE}
        semCofre={cofreEfemero}
        onClose={() => setAlvoConexao(null)}
        onSalvo={(resposta, alvo) => {
          setAlvoConexao(null);
          avisarSalvo(resposta, alvo.modo === "nova" ? "salva" : alvo.modo === "chave" ? "com chave nova" : "atualizada");
          void carregar();
        }}
      />
      <FuncaoIaModal
        estado={editandoFuncao}
        conexoes={conexoes}
        funcoes={funcoes}
        bloqueado={offline}
        motivoBloqueio={MOTIVO_OFFLINE}
        onClose={() => setEditandoFuncao(null)}
        onSalvo={(estado) => {
          setEditandoFuncao(null);
          setTestesFuncao((atual) => {
            const proximo = { ...atual };
            delete proximo[estado.funcao];
            return proximo;
          });
          toast.success(`${IA_FUNCAO_LABELS[estado.funcao]}: modelos salvos`, estado.mensagem);
          void carregar();
        }}
      />
      <ConfirmDialog
        open={removendo !== null}
        titulo={removendo ? `Remover a conexão ${removendo.nome}?` : "Remover conexão"}
        descricao="A chave cifrada é apagada. Agentes que escolheram um modelo desta conexão no Studio precisam ser trocados antes."
        rotuloConfirmar="Remover conexão"
        bloqueado={offline}
        motivoBloqueio={MOTIVO_OFFLINE}
        onClose={() => setRemovendo(null)}
        onConfirmar={() => api.removerConexaoIa(removendo!.id)}
        onConcluido={() => {
          const alvo = removendo;
          setRemovendo(null);
          if (alvo) toast.success(`${alvo.nome} removida`);
          void carregar();
        }}
      />
      <ConfirmDialog
        open={desativando !== null}
        titulo={desativando ? `Desativar ${desativando.nome}?` : "Desativar conexão"}
        descricao={
          desativando
            ? `Em uso por ${desativando.emUso.join(", ")}. Essas funções passam para o reserva (ou para a variável do servidor) até a conexão voltar.`
            : undefined
        }
        rotuloConfirmar="Desativar"
        icone={<Power size={14} />}
        bloqueado={offline}
        motivoBloqueio={MOTIVO_OFFLINE}
        onClose={() => setDesativando(null)}
        onConfirmar={() => api.atualizarConexaoIa(desativando!.id, { ativo: false })}
        onConcluido={() => {
          const alvo = desativando;
          setDesativando(null);
          if (alvo) toast.success(`${alvo.nome} desativada`, "As funções que a usavam passam para o reserva.");
          void carregar();
        }}
      />
    </>
  );
}

// ---------------------------------------------------------------------------
// Uma Função de IA
// ---------------------------------------------------------------------------
function FuncaoLinha({
  estado,
  conexoes,
  teste,
  testando,
  offline,
  onTestar,
  onAlterar,
}: {
  estado: IaFuncaoEstado;
  conexoes: readonly ConexaoIa[];
  teste: Resultado<TestarIaFuncaoResponse> | undefined;
  testando: boolean;
  offline: boolean;
  onTestar: () => void;
  onAlterar: () => void;
}) {
  const { funcao, cadeia, situacao } = estado;
  const desligada = IA_FUNCOES_DESLIGADAS.includes(funcao);
  const idioma = typeof estado.parametros.idioma === "string" ? estado.parametros.idioma : "pt";
  const rotuloIdioma = IDIOMAS_TRANSCRICAO.find((opcao) => opcao.codigo === idioma)?.rotulo ?? idioma;

  return (
    <div className={`ia-funcao${desligada ? " is-off" : ""}`} data-funcao={funcao}>
      <div className="ia-funcao-head">
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            <span className="prov-name">{IA_FUNCAO_LABELS[funcao]}</span>
            <span className={`badge ${BADGE_SITUACAO[situacao]}`}>{IA_FUNCAO_SITUACAO_LABELS[situacao]}</span>
          </div>
          <div className="text-sm text-2" style={{ marginTop: 2 }}>
            {IA_FUNCAO_DESCRICOES[funcao]}
          </div>
        </div>
        {desligada ? null : (
          <div className="prov-actions">
            <button
              type="button"
              className="btn btn-sm"
              onClick={onTestar}
              disabled={offline || testando}
              title={offline ? MOTIVO_OFFLINE : "Uma chamada mínima pela cadeia (principal → reserva)"}
            >
              {testando ? <Loader2 size={12} className="spin" /> : <Zap size={12} />}
              {testando ? "Testando…" : "Testar"}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={onAlterar}
              disabled={offline}
              title={offline ? MOTIVO_OFFLINE : undefined}
            >
              <SlidersHorizontal size={12} /> Alterar
            </button>
          </div>
        )}
      </div>

      {desligada ? null : (
        <>
          {/* Sem cadeia, a mensagem abaixo já diz o que falta; só a Transcrição ainda mostra o idioma. */}
          {cadeia.length > 0 || funcao === "transcricao" ? (
            <div className="ia-cadeia" aria-label={`Modelos: ${IA_FUNCAO_LABELS[funcao]}`}>
              {cadeia.map((degrau, indice) => {
                // O selo diz se a escolha é utilizável; o último teste da conexão diz se ela respondeu.
                const conexao = degrau.conexaoId ? conexoes.find((c) => c.id === degrau.conexaoId) : undefined;
                const testeFalhou = degrau.utilizavel && conexao?.ultimoTesteStatus === "falha";
                const cor = !degrau.utilizavel ? "is-red" : testeFalhou ? "is-amber" : "is-green";
                return (
                  <span
                    key={`${degrau.origem}-${degrau.conexaoId ?? "amb"}-${degrau.modelo}-${indice}`}
                    className={`chip is-mono${degrau.utilizavel ? "" : " is-red"}`}
                    title={
                      degrau.motivo ??
                      (testeFalhou
                        ? `Último teste da conexão falhou: ${conexao?.ultimoTesteMensagem ?? "sem detalhe"}`
                        : `Família ${degrau.familia}`)
                    }
                  >
                    <span className={`dot ${cor}`} aria-hidden="true" />
                    <span className="text-3">{ROTULO_ORIGEM[degrau.origem]}</span> {rotuloDegrau(degrau)}
                    {degrau.utilizavel ? null : <span> · {degrau.motivo ?? "indisponível"}</span>}
                    {testeFalhou ? <span className="text-amber"> · teste da conexão falhou</span> : null}
                  </span>
                );
              })}
              {funcao === "transcricao" ? <span className="chip">Idioma: {rotuloIdioma}</span> : null}
            </div>
          ) : null}
          <div className="text-sm text-2">
            {estado.mensagem}
            {estado.atualizadoPor && estado.atualizadoEm ? (
              <span className="text-3">
                {" "}
                · alterado por {estado.atualizadoPor} em {formatarDataHora(estado.atualizadoEm)}
              </span>
            ) : null}
          </div>
        </>
      )}

      {teste ? <ResultadoTesteFuncao teste={teste} /> : null}
    </div>
  );
}

function ResultadoTesteFuncao({ teste }: { teste: Resultado<TestarIaFuncaoResponse> }) {
  if (!teste.ok) {
    return (
      <div className="test-result">
        <XCircle size={13} className="text-red" />
        <span>Teste não executado · {teste.erro.mensagem}</span>
      </div>
    );
  }
  const r = teste.data;
  return (
    <div className="test-result">
      {r.ok ? <CheckCircle2 size={13} className="text-green" /> : <XCircle size={13} className="text-red" />}
      <div className="grow" style={{ minWidth: 0 }}>
        <div>
          <strong className={r.ok ? "text-green" : "text-red"} style={{ fontWeight: 500 }}>
            {r.ok ? "Respondeu" : "Falhou"}
          </strong>{" "}
          · {formatarIntervaloMs(r.latencyMs)} · {r.mensagem}
          {r.amostra ? <span className="text-3"> · “{r.amostra}”</span> : null}
        </div>
        {r.tentativas.length > 1 || !r.ok ? (
          <ul className="ia-tentativas">
            {r.tentativas.map((t, indice) => (
              <li key={`${t.origem}-${t.modelo}-${indice}`}>
                {t.ok ? <CheckCircle2 size={11} className="text-green" /> : <XCircle size={11} className="text-red" />}{" "}
                {ROTULO_ORIGEM[t.origem]} · <span className="mono">{t.modelo}</span> · {formatarIntervaloMs(t.latencyMs)} ·{" "}
                {t.mensagem}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Uma Conexão de IA
// ---------------------------------------------------------------------------
function ConexaoCartao({
  conexao,
  teste,
  testando,
  alternando,
  offline,
  cofreEfemero,
  onTestar,
  onTrocarChave,
  onEditar,
  onAlternar,
  onRemover,
}: {
  conexao: ConexaoIa;
  teste: Resultado<TestarConexaoIaResponse> | undefined;
  testando: boolean;
  alternando: boolean;
  offline: boolean;
  cofreEfemero: boolean;
  onTestar: () => void;
  onTrocarChave: () => void;
  onEditar: () => void;
  onAlternar: () => void;
  onRemover: () => void;
}) {
  const emUso = conexao.emUso.length > 0;
  const modelos = conexao.modelos;
  return (
    <article className={`prov-card${conexao.ativo ? "" : " is-off"}`} data-provider={conexao.provider} aria-label={conexao.nome}>
      <div className="prov-head">
        <span className="ws-avatar is-lg" aria-hidden="true">
          {SIGLA_DO_TIPO[conexao.provider]}
        </span>
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="prov-name truncate">{conexao.nome}</div>
          <div className="text-sm text-3 truncate">{LLM_PROVIDER_LABELS[conexao.provider]}</div>
        </div>
        <span className="row" style={{ gap: 6 }}>
          <button
            type="button"
            role="switch"
            className="toggle"
            aria-checked={conexao.ativo}
            aria-label={conexao.ativo ? `Desativar ${conexao.nome}` : `Ativar ${conexao.nome}`}
            disabled={offline || alternando}
            title={offline ? MOTIVO_OFFLINE : conexao.ativo ? "Ativa" : "Desativada"}
            onClick={onAlternar}
          />
          <span className="text-sm text-2">{conexao.ativo ? "Ativa" : "Desativada"}</span>
        </span>
      </div>

      <dl className="kv">
        <dt>Endpoint</dt>
        <dd className="mono truncate" title={conexao.endpoint ?? undefined}>
          {conexao.endpoint ?? "—"}
          {conexao.baseUrl ? null : <span className="text-3"> · padrão</span>}
        </dd>
        <dt>Chave</dt>
        <dd className="mono truncate">{exibirDicaChave(conexao)}</dd>
        <dt>Último teste</dt>
        <dd className="truncate" title={conexao.ultimoTesteMensagem ?? undefined}>
          {conexao.ultimoTesteEm ? (
            <>
              <span className={conexao.ultimoTesteStatus === "ok" ? "text-green" : "text-red"}>
                {conexao.ultimoTesteStatus === "ok" ? "OK" : "Falhou"}
              </span>
              <span className="text-3"> · {formatarDataHora(conexao.ultimoTesteEm)}</span>
              {conexao.ultimoTesteStatus !== "ok" && conexao.ultimoTesteMensagem ? (
                <span className="text-3"> · {conexao.ultimoTesteMensagem}</span>
              ) : null}
            </>
          ) : (
            <span className="text-3">Nunca testada</span>
          )}
        </dd>
        <dt>Modelos</dt>
        <dd className="truncate" title={modelos.join(", ") || undefined}>
          {modelos.length === 0 ? (
            <span className="text-3">Teste para listar</span>
          ) : (
            <>
              {modelos.length} <span className="text-3">· {modelos.slice(0, 3).join(", ")}{modelos.length > 3 ? "…" : ""}</span>
            </>
          )}
        </dd>
        <dt>Em uso por</dt>
        <dd>
          {emUso ? (
            <span className="ia-usos">
              {conexao.emUso.map((uso) => (
                <span key={uso} className="chip">
                  {uso}
                </span>
              ))}
            </span>
          ) : (
            <span className="text-3">Nenhuma função</span>
          )}
        </dd>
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
          onClick={onTestar}
          disabled={offline || testando || !conexao.hasKey}
          title={offline ? MOTIVO_OFFLINE : conexao.hasKey ? "Testar a conexão e atualizar a lista de modelos" : "Sem chave"}
        >
          {testando ? <Loader2 size={12} className="spin" /> : <Zap size={12} />}
          {testando ? "Testando…" : "Testar"}
        </button>
        <button
          type="button"
          className="btn btn-sm"
          onClick={onTrocarChave}
          disabled={offline || cofreEfemero}
          title={offline ? MOTIVO_OFFLINE : cofreEfemero ? "Configure CREDENTIALS_ENCRYPTION_KEY no servidor antes." : undefined}
        >
          <KeyRound size={12} /> Trocar chave
        </button>
        <button type="button" className="btn btn-sm" onClick={onEditar} disabled={offline} title={offline ? MOTIVO_OFFLINE : undefined}>
          <Pencil size={12} /> Editar
        </button>
        <button
          type="button"
          className="btn btn-sm btn-danger-text"
          onClick={onRemover}
          disabled={offline || emUso}
          title={
            offline ? MOTIVO_OFFLINE : emUso ? `Em uso por ${conexao.emUso.join(", ")}: troque nas funções antes de remover.` : "Remover a conexão"
          }
        >
          <Trash2 size={12} /> Remover
        </button>
      </div>
    </article>
  );
}
