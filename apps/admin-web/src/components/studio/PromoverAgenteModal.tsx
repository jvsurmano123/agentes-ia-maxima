"use client";

import { useEffect, useState } from "react";
import { ArrowUpFromLine, FlaskConical, Loader2 } from "lucide-react";
import type { EffectiveAgent, Organizacao } from "@maxima/shared-types";
import { ErrorAlert } from "@/components/ErrorAlert";
import { Modal } from "@/components/Modal";
import { api } from "@/lib/api";
import type { ApiErrorInfo, ResultadoPromocao } from "@/lib/types";

/**
 * "Promover para o Modelo" (ADR-0012, Nível 4): o agente exclusivo da fazenda — com os POPs
 * dele e, se for Diretor, os especialistas exclusivos dele — passa para o Modelo Fazenda e
 * vale para todas as fazendas. Nesta fazenda nada muda.
 */
export function PromoverAgenteModal({
  agente,
  orgId,
  totalFazendas,
  popsExclusivos,
  especialistasExclusivos,
  onClose,
  onPromovido,
}: {
  agente: EffectiveAgent | null;
  orgId: string;
  totalFazendas: number;
  popsExclusivos: readonly string[];
  especialistasExclusivos: readonly EffectiveAgent[];
  onClose: () => void;
  onPromovido: (resultado: ResultadoPromocao) => void;
}) {
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<ApiErrorInfo | null>(null);

  useEffect(() => {
    setErro(null);
  }, [agente]);

  async function promover() {
    if (!agente) return;
    setEnviando(true);
    setErro(null);
    const resultado = await api.promoverAgente(orgId, agente.id);
    setEnviando(false);
    if (!resultado.ok) {
      setErro(resultado.error);
      return;
    }
    onPromovido(resultado.data);
  }

  const fazendas = totalFazendas === 1 ? "a única fazenda" : `as ${totalFazendas} fazendas`;

  return (
    <Modal
      open={agente !== null}
      onClose={() => (enviando ? undefined : onClose())}
      size="sm"
      title={agente ? `Promover ${agente.nome} para o Modelo?` : "Promover para o Modelo"}
      subtitle="Só Nível 4 da Máxima. A ação fica na auditoria."
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={enviando}>
            Cancelar
          </button>
          <button type="button" className="btn btn-primary" onClick={() => void promover()} disabled={enviando || !agente}>
            {enviando ? <Loader2 size={14} className="spin" /> : <ArrowUpFromLine size={14} />} Promover
          </button>
        </>
      }
    >
      {agente ? (
        <div className="form-stack">
          <p className="text-2" style={{ margin: 0 }}>
            O agente passa a ser do <strong>Modelo Fazenda</strong> e vale na hora para {fazendas}, com o mesmo status de agora
            {agente.status === "sandbox" ? " (Sandbox: o Diretor ainda não delega para ele)" : ""}. Nesta fazenda, nada muda.
          </p>
          <ul className="text-2 text-sm" style={{ margin: 0, paddingLeft: 18 }}>
            <li>
              Vai junto: {popsExclusivos.length === 0 ? "nenhum POP exclusivo" : `${popsExclusivos.length} POP(s) — ${popsExclusivos.join(", ")}`}.
            </li>
            {especialistasExclusivos.length > 0 ? (
              <li>
                Especialistas exclusivos sob este Diretor também sobem: {especialistasExclusivos.map((e) => e.nome).join(", ")}.
              </li>
            ) : null}
          </ul>
          {erro ? <ErrorAlert erro={erro} titulo="Promoção recusada" /> : null}
        </div>
      ) : null}
    </Modal>
  );
}

/** "Testar" um agente do Modelo Fazenda: o Playground roda numa fazenda de verdade. */
export function TestarNaFazendaModal({
  open,
  fazendas,
  agenteNome,
  onClose,
  onEscolher,
}: {
  open: boolean;
  fazendas: readonly Organizacao[];
  agenteNome: string;
  onClose: () => void;
  onEscolher: (fazenda: Organizacao) => void;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      size="sm"
      title={`Testar ${agenteNome} em qual fazenda?`}
      subtitle="O Modelo não é uma Organização: o teste roda no Playground de uma fazenda, com os ajustes e os dados dela."
    >
      {fazendas.length === 0 ? (
        <div className="list-empty">Nenhuma fazenda visível para você. Cadastre uma em Organizações & Acessos.</div>
      ) : (
        <div className="card">
          {fazendas.map((fazenda) => (
            <button
              key={fazenda.id}
              type="button"
              className="card-row is-compact fazenda-opcao"
              onClick={() => onEscolher(fazenda)}
            >
              <div className="card-row-main">
                <div className="card-row-title">{fazenda.nome}</div>
                <div className="card-row-desc id-mono">{fazenda.slug}</div>
              </div>
              <FlaskConical size={14} className="text-3" />
            </button>
          ))}
        </div>
      )}
    </Modal>
  );
}
