"use client";

import { useEffect, useState, type FormEvent } from "react";
import { KeyRound, Loader2, RotateCcw, Save, Zap } from "lucide-react";
import {
  LLM_PROVIDERS,
  LLM_PROVIDER_ENDPOINT_PADRAO,
  LLM_PROVIDER_LABELS,
  type ConexaoIa,
  type LlmProvider,
  type SalvarConexaoIaResponse,
  type UpdateConexaoIaRequest,
} from "@maxima/shared-types";
import { Modal } from "@/components/Modal";
import { ErrorAlert } from "@/components/ErrorAlert";
import { api } from "@/lib/api";
import { PLACEHOLDER_CHAVE, exibirDicaChave } from "@/lib/central-ia";
import type { ApiErrorInfo } from "@/lib/types";

/** O que o formulário faz: criar, editar nome/endpoint ou trocar só a chave. */
export type AlvoConexaoModal =
  | { modo: "nova" }
  | { modo: "editar"; conexao: ConexaoIa }
  | { modo: "chave"; conexao: ConexaoIa };

const DESCRICAO_DO_TIPO: Record<LlmProvider, string> = {
  anthropic: "Modelos Claude, direto da Anthropic.",
  google: "Modelos Gemini (Google AI Studio).",
  openai: "Modelos GPT e Whisper, direto da OpenAI.",
  deepseek: "Modelos DeepSeek.",
  groq: "Respostas rápidas: transcrição Whisper e modelos abertos (Llama, GPT-OSS…).",
  openai_compativel: "Qualquer serviço no padrão da API da OpenAI (OpenRouter, Together, vLLM…). Informe o endpoint.",
};

function urlValida(valor: string): boolean {
  try {
    const url = new URL(valor);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

export function ConexaoIaModal({
  alvo,
  bloqueado,
  motivoBloqueio,
  semCofre,
  onClose,
  onSalvo,
}: {
  alvo: AlvoConexaoModal | null;
  /** Servidor offline: nada é gravado. */
  bloqueado: boolean;
  motivoBloqueio: string;
  /** Servidor sem chave-mestra persistente: criar conexão e trocar chave ficam bloqueados. */
  semCofre: boolean;
  onClose: () => void;
  onSalvo: (resposta: SalvarConexaoIaResponse, alvo: AlvoConexaoModal) => void;
}) {
  const [provider, setProvider] = useState<LlmProvider>("anthropic");
  const [nome, setNome] = useState("");
  const [nomeEditado, setNomeEditado] = useState(false);
  const [endpoint, setEndpoint] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [erroLocal, setErroLocal] = useState<string | null>(null);
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    if (!alvo) return;
    setErroLocal(null);
    setErroApi(null);
    setApiKey("");
    if (alvo.modo === "nova") {
      setProvider("anthropic");
      setNome(LLM_PROVIDER_LABELS.anthropic);
      setNomeEditado(false);
      setEndpoint(LLM_PROVIDER_ENDPOINT_PADRAO.anthropic ?? "");
    } else {
      setProvider(alvo.conexao.provider);
      setNome(alvo.conexao.nome);
      setNomeEditado(true);
      setEndpoint(alvo.conexao.endpoint ?? "");
    }
  }, [alvo]);

  const modo = alvo?.modo ?? "nova";
  const conexao = alvo && alvo.modo !== "nova" ? alvo.conexao : null;
  const pedeChave = modo === "nova" || modo === "chave";
  const pedeDados = modo === "nova" || modo === "editar";
  const padrao = LLM_PROVIDER_ENDPOINT_PADRAO[provider];
  const travado = bloqueado || (pedeChave && semCofre);
  const motivoTravado = bloqueado
    ? motivoBloqueio
    : "O servidor está sem a chave-mestra do cofre (CREDENTIALS_ENCRYPTION_KEY): salvar chaves está bloqueado.";

  function trocarTipo(proximo: LlmProvider) {
    setProvider(proximo);
    setEndpoint(LLM_PROVIDER_ENDPOINT_PADRAO[proximo] ?? "");
    if (!nomeEditado) setNome(LLM_PROVIDER_LABELS[proximo]);
    setErroLocal(null);
  }

  /** Endpoint a gravar: `null` quando é o padrão do tipo (segue o padrão se ele mudar). */
  function baseUrlParaGravar(): string | null {
    const url = endpoint.trim().replace(/\/+$/, "");
    return !url || (padrao && url === padrao.replace(/\/+$/, "")) ? null : url;
  }

  async function salvar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!alvo || enviando || travado) return;
    const chave = apiKey.trim();
    if (pedeChave) {
      if (!chave) return setErroLocal("Informe a chave de API.");
      if (/\s/.test(chave)) return setErroLocal("A chave de API não pode conter espaços.");
      if (chave.length < 8) return setErroLocal("A chave parece curta demais (mínimo de 8 caracteres).");
    }
    if (pedeDados) {
      if (nome.trim().length < 2) return setErroLocal("Dê um nome à conexão (ao menos 2 caracteres).");
      const url = endpoint.trim();
      if (!url && !padrao) return setErroLocal("Informe o endpoint: este tipo não tem endpoint padrão.");
      if (url && !urlValida(url)) return setErroLocal("Endpoint inválido. Ex.: https://api.groq.com/openai/v1");
    }
    setErroLocal(null);
    setErroApi(null);

    let resposta;
    if (alvo.modo === "nova") {
      setEnviando(true);
      resposta = await api.criarConexaoIa({ provider, nome: nome.trim(), apiKey: chave, baseUrl: baseUrlParaGravar() });
    } else if (alvo.modo === "chave") {
      setEnviando(true);
      resposta = await api.atualizarConexaoIa(alvo.conexao.id, { apiKey: chave });
    } else {
      const patch: UpdateConexaoIaRequest = {};
      if (nome.trim() !== alvo.conexao.nome) patch.nome = nome.trim();
      const baseUrl = baseUrlParaGravar();
      if ((baseUrl ?? padrao) !== alvo.conexao.endpoint) patch.baseUrl = baseUrl;
      if (Object.keys(patch).length === 0) {
        onClose();
        return;
      }
      setEnviando(true);
      resposta = await api.atualizarConexaoIa(alvo.conexao.id, patch);
    }
    setEnviando(false);
    if (!resposta.ok) {
      setErroApi(resposta.error);
      return;
    }
    setApiKey("");
    onSalvo(resposta.data, alvo);
  }

  const titulo =
    modo === "nova" ? "Nova conexão de IA" : modo === "chave" ? `Trocar chave · ${conexao?.nome ?? ""}` : `Editar · ${conexao?.nome ?? ""}`;
  const rotuloSalvar = modo === "nova" ? "Salvar e testar" : modo === "chave" ? "Trocar e testar" : "Salvar";

  return (
    <Modal
      open={alvo !== null}
      title={titulo}
      subtitle="As chaves ficam cifradas no cofre da Máxima e valem para todas as Organizações. Depois de salvas, não voltam a aparecer."
      size="sm"
      onClose={() => (enviando ? undefined : onClose())}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={enviando}>
            Cancelar
          </button>
          <button
            type="submit"
            form="form-conexao-ia"
            className="btn btn-primary"
            disabled={enviando || travado}
            title={travado ? motivoTravado : undefined}
          >
            {enviando ? (
              <Loader2 size={14} className="spin" />
            ) : modo === "editar" ? (
              <Save size={14} />
            ) : modo === "chave" ? (
              <KeyRound size={14} />
            ) : (
              <Zap size={14} />
            )}
            {rotuloSalvar}
          </button>
        </>
      }
    >
      {alvo ? (
        <form id="form-conexao-ia" className="form-stack" onSubmit={salvar} noValidate>
          {erroApi ? <ErrorAlert erro={erroApi} /> : null}
          {pedeChave && semCofre ? (
            <p className="field-error">
              O servidor está sem a chave-mestra do cofre (CREDENTIALS_ENCRYPTION_KEY): uma chave salva agora ficaria
              ilegível depois de reiniciar. Configure a variável no servidor antes.
            </p>
          ) : null}

          {modo === "nova" ? (
            <div className="field">
              <label htmlFor="conexao-tipo" className="field-label">
                Tipo <span className="req">*</span>
              </label>
              <select
                id="conexao-tipo"
                className="select"
                value={provider}
                onChange={(event) => trocarTipo(event.target.value as LlmProvider)}
                disabled={enviando}
                data-autofocus
              >
                {LLM_PROVIDERS.map((tipo) => (
                  <option key={tipo} value={tipo}>
                    {LLM_PROVIDER_LABELS[tipo]}
                  </option>
                ))}
              </select>
              <p className="field-hint">{DESCRICAO_DO_TIPO[provider]}</p>
            </div>
          ) : null}

          {pedeDados ? (
            <>
              <div className="field">
                <label htmlFor="conexao-nome" className="field-label">
                  Nome <span className="req">*</span>
                </label>
                <input
                  id="conexao-nome"
                  className="input"
                  value={nome}
                  maxLength={120}
                  onChange={(event) => {
                    setNome(event.target.value);
                    setNomeEditado(true);
                  }}
                  disabled={enviando}
                  {...(modo === "editar" ? { "data-autofocus": true } : {})}
                />
                <p className="field-hint">Aparece nas funções e no Studio. Ex.: “Groq”, “OpenRouter”.</p>
              </div>
              <div className="field">
                <label htmlFor="conexao-endpoint" className="field-label">
                  Endpoint {padrao ? null : <span className="req">*</span>}
                </label>
                <div className="row" style={{ gap: 6 }}>
                  <input
                    id="conexao-endpoint"
                    className="input input-mono grow"
                    type="url"
                    inputMode="url"
                    spellCheck={false}
                    value={endpoint}
                    onChange={(event) => setEndpoint(event.target.value)}
                    placeholder={padrao ?? "https://…/v1"}
                    disabled={enviando}
                  />
                  {padrao && endpoint.trim().replace(/\/+$/, "") !== padrao ? (
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => setEndpoint(padrao)}
                      disabled={enviando}
                      title="Voltar ao endpoint padrão"
                      aria-label="Voltar ao endpoint padrão"
                    >
                      <RotateCcw size={13} />
                    </button>
                  ) : null}
                </div>
                <p className="field-hint">
                  {padrao
                    ? `Padrão do tipo: ${padrao}. Troque só para um proxy ou gateway próprio.`
                    : "Endereço base da API, terminado em /v1 na maioria dos serviços."}
                </p>
              </div>
            </>
          ) : null}

          {pedeChave ? (
            <div className="field">
              <label htmlFor="conexao-chave" className="field-label">
                Chave de API <span className="req">*</span>
              </label>
              <input
                id="conexao-chave"
                className="input input-mono"
                type="password"
                autoComplete="new-password"
                spellCheck={false}
                value={apiKey}
                onChange={(event) => {
                  setApiKey(event.target.value);
                  setErroLocal(null);
                }}
                placeholder={PLACEHOLDER_CHAVE[provider]}
                disabled={enviando}
                {...(modo === "chave" ? { "data-autofocus": true } : {})}
              />
              <p className="field-hint">
                {conexao?.hasKey
                  ? `Chave atual: ${exibirDicaChave(conexao)}. A nova chave é testada assim que salva.`
                  : "Só de escrita: depois de salva, o Admin mostra apenas uma dica mascarada. A conexão é testada na hora."}
              </p>
            </div>
          ) : null}

          {erroLocal ? <p className="field-error">{erroLocal}</p> : null}
        </form>
      ) : null}
    </Modal>
  );
}
