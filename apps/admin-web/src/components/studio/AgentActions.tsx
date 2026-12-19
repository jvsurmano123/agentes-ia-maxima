"use client";

import { useEffect, useState } from "react";
import { Copy, Loader2, Lock, Trash2 } from "lucide-react";
import type { DeleteAgentResult, EffectiveAgent, Equipe } from "@maxima/shared-types";
import { ErrorAlert } from "@/components/ErrorAlert";
import { Modal } from "@/components/Modal";
import { useOrg } from "@/components/OrgContext";
import { api } from "@/lib/api";
import type { EscopoStudio } from "@/lib/equipes";
import { SLUG_AGENTE_REGEX, confirmacaoExclusaoValida, guardaExclusaoAgente, rotuloOcultar } from "@/lib/studio";
import type { ApiErrorInfo } from "@/lib/types";

/** Clona um agente (nasce em Sandbox como customizado) — `POST /agentes/:id/clonar`. */
export function CloneAgentModal({
  agente,
  agentes,
  escopo = "organizacao",
  onClose,
  onClonado,
}: {
  agente: EffectiveAgent | null;
  agentes: readonly EffectiveAgent[];
  /** Camada do Studio onde o clone nasce (ADR-0012). */
  escopo?: EscopoStudio;
  onClose: () => void;
  onClonado: (clone: EffectiveAgent) => void;
}) {
  const { activeOrg, source } = useOrg();
  const [id, setId] = useState("");
  const [nome, setNome] = useState("");
  const [erroLocal, setErroLocal] = useState<string | null>(null);
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    if (!agente) return;
    setId(`${agente.id}-copia`.slice(0, 64));
    setNome(`${agente.nome} (cópia)`);
    setErroLocal(null);
    setErroApi(null);
  }, [agente]);

  async function clonar() {
    if (!agente) return;
    const novoId = id.trim();
    if (novoId.length < 3 || !SLUG_AGENTE_REGEX.test(novoId)) {
      setErroLocal("Use de 3 a 64 caracteres: letras minúsculas, números e hífens.");
      return;
    }
    if (agentes.some((item) => item.id === novoId)) {
      setErroLocal("Já existe um agente com este ID nesta equipe.");
      return;
    }
    if (nome.trim().length < 2) {
      setErroLocal("Informe o nome do clone.");
      return;
    }
    setErroLocal(null);
    setErroApi(null);
    setEnviando(true);
    const resultado = await api.clonarAgente(
      activeOrg.id,
      agente.id,
      { novoAgentId: novoId, novoNome: nome.trim(), status: "sandbox" },
      escopo,
    );
    setEnviando(false);
    if (!resultado.ok) {
      setErroApi(resultado.error);
      return;
    }
    onClonado(resultado.data);
  }

  return (
    <Modal
      open={agente !== null}
      onClose={() => (enviando ? undefined : onClose())}
      size="sm"
      title={agente ? `Clonar ${agente.nome}` : "Clonar agente"}
      subtitle="O clone nasce em Sandbox como agente customizado, com a mesma definição e o mesmo Treinamento."
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={enviando}>
            Cancelar
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void clonar()}
            disabled={enviando || source !== "live"}
          >
            {enviando ? <Loader2 size={14} className="spin" /> : <Copy size={14} />} Clonar
          </button>
        </>
      }
    >
      <div className="form-stack">
        <div className="field">
          <label className="field-label" htmlFor="clone-nome">
            Nome
          </label>
          <input id="clone-nome" className="input" value={nome} onChange={(event) => setNome(event.target.value)} />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="clone-id">
            ID do agente
          </label>
          <input
            id="clone-id"
            className="input input-mono"
            value={id}
            onChange={(event) => setId(event.target.value.toLowerCase())}
          />
          <span className="field-hint">Imutável depois de criado.</span>
        </div>
        {erroLocal ? <p className="field-error">{erroLocal}</p> : null}
        {erroApi ? <ErrorAlert erro={erroApi} /> : null}
      </div>
    </Modal>
  );
}

/** Confirmação de exclusão (hard delete para customizados, tombstone para canônicos). */
export function DeleteAgentModal({
  agente,
  agentes,
  escopo = "organizacao",
  equipe,
  onClose,
  onApagado,
}: {
  agente: EffectiveAgent | null;
  agentes: readonly EffectiveAgent[];
  /** Camada do Studio (ADR-0012): o que é herdado é ocultado nela; o que nasceu nela é apagado. */
  escopo?: EscopoStudio;
  equipe?: Equipe;
  onClose: () => void;
  onApagado: (resultado: DeleteAgentResult, agente: EffectiveAgent) => void;
}) {
  const { activeOrg, source } = useOrg();
  const [confirmacao, setConfirmacao] = useState("");
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    setConfirmacao("");
    setErroApi(null);
  }, [agente]);

  const subordinados = agente ? agentes.filter((item) => item.parentDirectorId === agente.id).length : 0;
  const guarda = agente ? guardaExclusaoAgente(agente, subordinados, equipe) : null;
  const tombstone = guarda?.modo === "tombstone";

  async function apagar() {
    if (!agente || !guarda?.permitido || !confirmacaoExclusaoValida(confirmacao, agente.id)) return;
    setEnviando(true);
    setErroApi(null);
    const resultado = await api.apagarAgente(activeOrg.id, agente.id, escopo);
    setEnviando(false);
    if (!resultado.ok) {
      setErroApi(resultado.error);
      return;
    }
    onApagado(resultado.data, agente);
  }

  return (
    <Modal
      open={agente !== null}
      onClose={() => (enviando ? undefined : onClose())}
      size="sm"
      title={agente ? (tombstone ? `Ocultar ${agente.nome}?` : `Apagar ${agente.nome}?`) : "Apagar agente"}
      subtitle={guarda?.motivo}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={enviando}>
            Cancelar
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => void apagar()}
            disabled={
              enviando ||
              source !== "live" ||
              !guarda?.permitido ||
              !agente ||
              !confirmacaoExclusaoValida(confirmacao, agente.id)
            }
          >
            {enviando ? <Loader2 size={14} className="spin" /> : <Trash2 size={14} />}
            {tombstone ? rotuloOcultar(equipe) : "Apagar agente"}
          </button>
        </>
      }
    >
      {agente && guarda && !guarda.permitido ? (
        <div className="lock-note">
          <Lock size={13} />
          <span>{guarda.motivo}</span>
        </div>
      ) : agente ? (
        <div className="form-stack">
          <div className="field">
            <label className="field-label" htmlFor="confirmar-exclusao">
              Digite <code>{agente.id}</code> para confirmar
            </label>
            <input
              id="confirmar-exclusao"
              className="input input-mono"
              value={confirmacao}
              onChange={(event) => setConfirmacao(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              data-autofocus
            />
          </div>
          {erroApi ? <ErrorAlert erro={erroApi} /> : null}
        </div>
      ) : null}
    </Modal>
  );
}
