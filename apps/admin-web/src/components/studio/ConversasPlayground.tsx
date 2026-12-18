"use client";

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Check, History, Loader2, MessageSquarePlus, Pencil, Trash2, X } from "lucide-react";
import type { PlaygroundConversaResumo } from "@maxima/shared-types";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ErrorAlert } from "@/components/ErrorAlert";
import { rotuloQuando } from "@/lib/playground";
import type { ApiErrorInfo, StudioResult } from "@/lib/types";

/**
 * Histórico de Conversas do Playground do operador logado (mais recentes primeiro).
 * Abrir restaura mensagens, Raio-X e o mesmo thread de memória do agente.
 */
export function ConversasPlayground({
  conversas,
  carregando,
  erro,
  ativaId,
  abrindoId,
  bloqueado,
  onAbrir,
  onNova,
  onRenomear,
  onExcluir,
  onExcluida,
}: {
  conversas: PlaygroundConversaResumo[];
  carregando: boolean;
  erro: ApiErrorInfo | null;
  ativaId: string;
  abrindoId: string | null;
  /** Execução em andamento: trocar de conversa fica bloqueado. */
  bloqueado: boolean;
  onAbrir: (id: string) => void;
  onNova: () => void;
  onRenomear: (id: string, titulo: string) => Promise<StudioResult<PlaygroundConversaResumo>>;
  onExcluir: (id: string) => Promise<StudioResult<true>>;
  onExcluida: (id: string) => void;
}) {
  const [editandoId, setEditandoId] = useState<string | null>(null);
  const [excluindo, setExcluindo] = useState<PlaygroundConversaResumo | null>(null);

  return (
    <aside className="pg-history" aria-label="Conversas salvas">
      <div className="pg-history-head">
        <span className="pg-history-title">
          <History size={13} aria-hidden="true" /> Conversas
        </span>
        <button
          type="button"
          className="btn btn-sm"
          onClick={onNova}
          disabled={bloqueado}
          title="Começar uma conversa nova (a atual continua salva)"
        >
          <MessageSquarePlus size={12} /> Nova
        </button>
      </div>

      <div className="pg-history-list">
        {erro ? <ErrorAlert erro={erro} titulo="Não foi possível carregar as conversas" /> : null}
        {carregando && conversas.length === 0 ? (
          <div className="pg-history-empty" aria-busy="true">
            <Loader2 size={13} className="spin" /> Carregando…
          </div>
        ) : null}
        {!carregando && !erro && conversas.length === 0 ? (
          <p className="pg-history-empty">
            Nenhuma conversa salva ainda. Cada mensagem enviada fica guardada aqui automaticamente.
          </p>
        ) : null}
        <ul className="pg-history-items">
          {conversas.map((conversa) => (
            <li key={conversa.id}>
              {editandoId === conversa.id ? (
                <EdicaoTitulo
                  conversa={conversa}
                  onCancelar={() => setEditandoId(null)}
                  onSalvar={onRenomear}
                  onSalvo={() => setEditandoId(null)}
                />
              ) : (
                <div className={`pg-history-item${conversa.id === ativaId ? " is-active" : ""}`}>
                  <button
                    type="button"
                    className="pg-history-open"
                    onClick={() => onAbrir(conversa.id)}
                    disabled={bloqueado && conversa.id !== ativaId}
                    aria-current={conversa.id === ativaId ? "true" : undefined}
                    title={conversa.titulo}
                  >
                    <span className="pg-history-name truncate">{conversa.titulo}</span>
                    <span className="pg-history-meta">
                      {abrindoId === conversa.id ? <Loader2 size={10} className="spin" aria-hidden="true" /> : null}
                      <span className="truncate">{conversa.personaNome ?? "Persona"}</span>
                      <span className="pg-history-meta-fixo">
                        · {conversa.totalTurnos} msg · {rotuloQuando(conversa.atualizadoEm)}
                      </span>
                    </span>
                  </button>
                  <span className="pg-history-actions">
                    <button
                      type="button"
                      className="icon-btn is-sm"
                      aria-label={`Renomear a conversa ${conversa.titulo}`}
                      title="Renomear"
                      onClick={() => setEditandoId(conversa.id)}
                    >
                      <Pencil size={11} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn is-sm"
                      aria-label={`Excluir a conversa ${conversa.titulo}`}
                      title="Excluir"
                      onClick={() => setExcluindo(conversa)}
                      disabled={bloqueado && conversa.id === ativaId}
                    >
                      <Trash2 size={11} />
                    </button>
                  </span>
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>

      <ConfirmDialog
        open={excluindo !== null}
        titulo={`Excluir a conversa “${excluindo?.titulo ?? ""}”?`}
        descricao="As mensagens e o Raio-X desta conversa serão apagados do histórico."
        rotuloConfirmar="Excluir conversa"
        onConfirmar={() => onExcluir(excluindo!.id)}
        onConcluido={() => {
          if (excluindo) onExcluida(excluindo.id);
          setExcluindo(null);
        }}
        onClose={() => setExcluindo(null)}
      />
    </aside>
  );
}

function EdicaoTitulo({
  conversa,
  onCancelar,
  onSalvar,
  onSalvo,
}: {
  conversa: PlaygroundConversaResumo;
  onCancelar: () => void;
  onSalvar: (id: string, titulo: string) => Promise<StudioResult<PlaygroundConversaResumo>>;
  onSalvo: () => void;
}) {
  const [titulo, setTitulo] = useState(conversa.titulo);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.select();
  }, []);

  async function salvar(event?: FormEvent) {
    event?.preventDefault();
    const limpo = titulo.trim();
    if (!limpo) {
      setErro("Informe um título.");
      return;
    }
    if (limpo === conversa.titulo) {
      onCancelar();
      return;
    }
    setSalvando(true);
    const resultado = await onSalvar(conversa.id, limpo);
    setSalvando(false);
    if (resultado.ok) onSalvo();
    else setErro(resultado.error.mensagem);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") onCancelar();
  }

  return (
    <form className="pg-history-edit" onSubmit={(event) => void salvar(event)}>
      <input
        ref={inputRef}
        className="prop-input"
        value={titulo}
        maxLength={120}
        onChange={(event) => setTitulo(event.target.value)}
        onKeyDown={onKeyDown}
        aria-label="Título da conversa"
        disabled={salvando}
      />
      <button type="submit" className="icon-btn is-sm" aria-label="Salvar título" disabled={salvando}>
        {salvando ? <Loader2 size={11} className="spin" /> : <Check size={11} />}
      </button>
      <button type="button" className="icon-btn is-sm" aria-label="Cancelar" onClick={onCancelar} disabled={salvando}>
        <X size={11} />
      </button>
      {erro ? <p className="field-error">{erro}</p> : null}
    </form>
  );
}
