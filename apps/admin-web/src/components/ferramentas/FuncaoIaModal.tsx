"use client";

import { useEffect, useState, type FormEvent } from "react";
import { AlertTriangle, Loader2, Save } from "lucide-react";
import {
  IA_FUNCAO_DESCRICOES,
  IA_FUNCAO_LABELS,
  LLM_PROVIDER_LABELS,
  tiposDeConexaoDaFuncao,
  type ConexaoIa,
  type IaFuncao,
  type IaFuncaoEstado,
  type ModeloRef,
} from "@maxima/shared-types";
import { Modal } from "@/components/Modal";
import { ErrorAlert } from "@/components/ErrorAlert";
import { api } from "@/lib/api";
import {
  IDIOMAS_TRANSCRICAO,
  conexoesParaFuncao,
  modeloSugerido,
  modelosParaFuncao,
  revisarEscolha,
} from "@/lib/central-ia";
import type { ApiErrorInfo } from "@/lib/types";

const OUTRO_MODELO = "__outro__";

/** Um lado da escolha (principal ou reserva) enquanto o formulário está aberto. */
interface Lado {
  conexaoId: string;
  modelo: string;
  /** Modelo digitado (fora da lista da conexão). */
  livre: boolean;
}

const VAZIO: Lado = { conexaoId: "", modelo: "", livre: false };

function ladoDe(ref: ModeloRef | null, conexoes: readonly ConexaoIa[], funcao: IaFuncao): Lado {
  if (!ref) return VAZIO;
  const conexao = conexoes.find((c) => c.id === ref.conexaoId);
  const lista = modelosParaFuncao(conexao, funcao);
  return { conexaoId: ref.conexaoId, modelo: ref.modelo, livre: !lista.includes(ref.modelo) };
}

function refDe(lado: Lado): ModeloRef | null {
  return lado.conexaoId ? { conexaoId: lado.conexaoId, modelo: lado.modelo.trim() } : null;
}

export function FuncaoIaModal({
  estado,
  conexoes,
  funcoes,
  bloqueado,
  motivoBloqueio,
  onClose,
  onSalvo,
}: {
  estado: IaFuncaoEstado | null;
  conexoes: readonly ConexaoIa[];
  funcoes: readonly IaFuncaoEstado[];
  bloqueado: boolean;
  motivoBloqueio: string;
  onClose: () => void;
  onSalvo: (estado: IaFuncaoEstado) => void;
}) {
  const [principal, setPrincipal] = useState<Lado>(VAZIO);
  const [reserva, setReserva] = useState<Lado>(VAZIO);
  const [idioma, setIdioma] = useState("pt");
  const [tentouSalvar, setTentouSalvar] = useState(false);
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    if (!estado) return;
    setPrincipal(ladoDe(estado.principal, conexoes, estado.funcao));
    setReserva(ladoDe(estado.reserva, conexoes, estado.funcao));
    setIdioma(typeof estado.parametros.idioma === "string" ? estado.parametros.idioma : "pt");
    setTentouSalvar(false);
    setErroApi(null);
    // Só ao abrir: recarregar a lista de conexões não apaga o que o operador já escolheu.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [estado]);

  if (!estado) return null;

  const funcao = estado.funcao;
  const elegiveis = conexoesParaFuncao(conexoes, funcao);
  const escolha = { principal: refDe(principal), reserva: refDe(reserva) };
  const revisao = revisarEscolha(funcao, escolha, conexoes, funcoes);

  async function salvar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTentouSalvar(true);
    if (enviando || bloqueado || revisao.erros.length > 0) return;
    setErroApi(null);
    setEnviando(true);
    const resposta = await api.atualizarIaFuncao(funcao, {
      principal: escolha.principal,
      reserva: escolha.reserva,
      ...(funcao === "transcricao" ? { parametros: { ...estado!.parametros, idioma } } : {}),
    });
    setEnviando(false);
    if (!resposta.ok) {
      setErroApi(resposta.error);
      return;
    }
    onSalvo(resposta.data);
  }

  return (
    <Modal
      open
      title={`${IA_FUNCAO_LABELS[funcao]} · modelos`}
      subtitle={IA_FUNCAO_DESCRICOES[funcao]}
      size="md"
      onClose={() => (enviando ? undefined : onClose())}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={enviando}>
            Cancelar
          </button>
          <button
            type="submit"
            form="form-funcao-ia"
            className="btn btn-primary"
            disabled={enviando || bloqueado || (tentouSalvar && revisao.erros.length > 0)}
            title={bloqueado ? motivoBloqueio : undefined}
          >
            {enviando ? <Loader2 size={14} className="spin" /> : <Save size={14} />}
            Salvar
          </button>
        </>
      }
    >
      <form id="form-funcao-ia" className="form-stack" onSubmit={salvar} noValidate>
        {erroApi ? <ErrorAlert erro={erroApi} /> : null}
        {elegiveis.length === 0 ? (
          <div className="alert alert-warn" role="status">
            <AlertTriangle size={15} />
            <div className="alert-body">
              <div className="alert-title">Nenhuma conexão serve para esta função</div>
              {IA_FUNCAO_LABELS[funcao]} aceita conexões{" "}
              {tiposDeConexaoDaFuncao(funcao)
                .map((tipo) => LLM_PROVIDER_LABELS[tipo])
                .join(", ")}
              . Crie uma em Conexões e volte aqui.
            </div>
          </div>
        ) : null}

        <LadoCampos
          id="principal"
          titulo="Principal"
          dica="Responde sempre que estiver disponível."
          funcao={funcao}
          lado={principal}
          conexoes={elegiveis}
          opcional={false}
          desabilitado={enviando}
          onChange={(proximo) => {
            setPrincipal(proximo);
            // Sem principal não há reserva (o servidor recusa reserva sozinho).
            if (!proximo.conexaoId) setReserva(VAZIO);
          }}
        />
        <LadoCampos
          id="reserva"
          titulo="Reserva"
          dica="Entra na hora se o principal falhar. Prefira outro fornecedor."
          funcao={funcao}
          lado={reserva}
          conexoes={elegiveis}
          opcional
          desabilitado={enviando || !principal.conexaoId}
          onChange={setReserva}
        />

        {funcao === "transcricao" ? (
          <div className="field">
            <label htmlFor="funcao-idioma" className="field-label">
              Idioma dos áudios
            </label>
            <select
              id="funcao-idioma"
              className="select"
              value={idioma}
              onChange={(event) => setIdioma(event.target.value)}
              disabled={enviando}
            >
              {IDIOMAS_TRANSCRICAO.map((opcao) => (
                <option key={opcao.codigo} value={opcao.codigo}>
                  {opcao.rotulo}
                </option>
              ))}
            </select>
            <p className="field-hint">Informar o idioma deixa a transcrição mais rápida e mais precisa.</p>
          </div>
        ) : null}

        {revisao.avisos.length > 0 ? (
          <ul className="ia-avisos" aria-label="Avisos">
            {revisao.avisos.map((aviso) => (
              <li key={aviso}>
                <AlertTriangle size={12} className="text-amber" aria-hidden="true" /> {aviso}
              </li>
            ))}
          </ul>
        ) : null}
        {tentouSalvar && revisao.erros.length > 0 ? (
          <div className="stack" style={{ gap: 4 }}>
            {revisao.erros.map((erro) => (
              <p key={erro} className="field-error">
                {erro}
              </p>
            ))}
          </div>
        ) : null}
      </form>
    </Modal>
  );
}

function LadoCampos({
  id,
  titulo,
  dica,
  funcao,
  lado,
  conexoes,
  opcional,
  desabilitado,
  onChange,
}: {
  id: string;
  titulo: string;
  dica: string;
  funcao: IaFuncao;
  lado: Lado;
  conexoes: readonly ConexaoIa[];
  opcional: boolean;
  desabilitado: boolean;
  onChange: (lado: Lado) => void;
}) {
  const conexao = conexoes.find((c) => c.id === lado.conexaoId);
  const modelos = modelosParaFuncao(conexao, funcao);
  const semLista = Boolean(conexao) && modelos.length === 0;
  const digitando = lado.livre || semLista;
  const removida = lado.conexaoId !== "" && !conexao;

  return (
    <fieldset className="ia-lado" disabled={desabilitado}>
      <legend className="field-label">
        {titulo} {opcional ? <span className="text-3">(opcional)</span> : null}
      </legend>
      <p className="field-hint" style={{ marginTop: 0 }}>
        {dica}
      </p>
      <div className="form-grid">
        <div className="field">
          <label htmlFor={`funcao-${id}-conexao`} className="field-label">
            Conexão
          </label>
          <select
            id={`funcao-${id}-conexao`}
            className="select"
            value={lado.conexaoId}
            onChange={(event) => {
              const proxima = conexoes.find((c) => c.id === event.target.value);
              if (!proxima) return onChange(VAZIO);
              const modelo = modeloSugerido(proxima, funcao, lado.modelo);
              onChange({ conexaoId: proxima.id, modelo, livre: false });
            }}
          >
            <option value="">{opcional ? "Sem reserva" : "Nenhuma (só a variável do servidor)"}</option>
            {removida ? <option value={lado.conexaoId}>Conexão removida</option> : null}
            {conexoes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.nome}
                {c.nome === LLM_PROVIDER_LABELS[c.provider] ? "" : ` · ${LLM_PROVIDER_LABELS[c.provider]}`}
                {c.ativo ? "" : " (desativada)"}
                {c.hasKey ? "" : " (sem chave)"}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`funcao-${id}-modelo`} className="field-label">
            Modelo
          </label>
          {lado.conexaoId === "" ? (
            <input id={`funcao-${id}-modelo`} className="input" value="" placeholder="Escolha a conexão" disabled readOnly />
          ) : digitando ? (
            <div className="row" style={{ gap: 6 }}>
              <input
                id={`funcao-${id}-modelo`}
                className="input input-mono grow"
                value={lado.modelo}
                spellCheck={false}
                placeholder={funcao === "transcricao" ? "whisper-large-v3-turbo" : "nome do modelo na conexão"}
                onChange={(event) => onChange({ ...lado, modelo: event.target.value })}
              />
              {modelos.length > 0 ? (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => onChange({ ...lado, modelo: modeloSugerido(conexao, funcao, ""), livre: false })}
                >
                  Lista
                </button>
              ) : null}
            </div>
          ) : (
            <select
              id={`funcao-${id}-modelo`}
              className="select input-mono"
              value={lado.modelo}
              onChange={(event) =>
                event.target.value === OUTRO_MODELO
                  ? onChange({ ...lado, modelo: "", livre: true })
                  : onChange({ ...lado, modelo: event.target.value })
              }
            >
              {lado.modelo === "" ? <option value="">Escolha o modelo</option> : null}
              {modelos.map((modelo) => (
                <option key={modelo} value={modelo}>
                  {modelo}
                </option>
              ))}
              <option value={OUTRO_MODELO}>Outro modelo…</option>
            </select>
          )}
          {semLista ? <p className="field-hint">Teste a conexão para listar os modelos, ou digite o nome.</p> : null}
        </div>
      </div>
    </fieldset>
  );
}
