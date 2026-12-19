"use client";

import { CheckCircle2, Clock, Loader2, XCircle } from "lucide-react";
import { KIT_STATUS_LABELS, type KitItemStatus, type KitWhatsapp } from "@maxima/shared-types";
import { Modal } from "@/components/Modal";
import { formatarDataHora } from "@/lib/labels";
import { formatarTelefone, progressoKit } from "@/lib/whatsapp-grupos";
import { ConviteCopiavel } from "./ConviteCopiavel";

const ROTULO_ITEM: Record<KitItemStatus, string> = {
  pendente: "Na fila",
  criando: "Criando…",
  criado: "Criado",
  falhou: "Falhou",
};

function IconeItem({ status }: { status: KitItemStatus }) {
  if (status === "criado") return <CheckCircle2 size={15} style={{ color: "var(--green-text)", flex: "0 0 auto" }} aria-hidden="true" />;
  if (status === "falhou") return <XCircle size={15} style={{ color: "var(--red-text)", flex: "0 0 auto" }} aria-hidden="true" />;
  if (status === "criando") return <Loader2 size={15} className="spin" style={{ color: "var(--accent-text)", flex: "0 0 auto" }} aria-hidden="true" />;
  return <Clock size={15} style={{ color: "var(--text-3)", flex: "0 0 auto" }} aria-hidden="true" />;
}

function hora(iso: string | null): string | null {
  if (!iso) return null;
  const data = new Date(iso);
  if (Number.isNaN(data.getTime())) return null;
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" }).format(data);
}

/** Andamento de um kit: "2 de 4", cada grupo criado ou com o erro, e os convites de quem não entrou. */
export function KitProgressoModal({
  kit,
  organizacaoNome,
  onClose,
}: {
  kit: KitWhatsapp | null;
  organizacaoNome?: string | null;
  onClose: () => void;
}) {
  if (!kit) return null;
  const progresso = progressoKit(kit);
  const porcentagem = progresso.total > 0 ? Math.round((progresso.feitos / progresso.total) * 100) : 0;
  const proximo = !progresso.terminou ? hora(kit.proximoEm) : null;
  const naoAdicionados = kit.itens.filter((item) => item.naoAdicionados.length > 0);

  return (
    <Modal
      open
      title={KIT_STATUS_LABELS[kit.status]}
      subtitle={`${organizacaoNome ? `${organizacaoNome} · ` : ""}pedido em ${formatarDataHora(kit.criadoEm)}${kit.solicitadoPor ? ` por ${kit.solicitadoPor}` : ""}`}
      size="md"
      onClose={onClose}
      footer={
        <button type="button" className="btn" onClick={onClose} data-autofocus>
          {progresso.terminou ? "Fechar" : "Acompanhar em segundo plano"}
        </button>
      }
    >
      <div className="form-stack">
        <div>
          <div className="row" style={{ marginBottom: 6 }}>
            <span className="fw-500 text-sm">
              {progresso.rotulo} {progresso.total === 1 ? "grupo" : "grupos"}
              {progresso.falhas > 0 ? ` · ${progresso.falhas} ${progresso.falhas === 1 ? "falhou" : "falharam"}` : ""}
            </span>
            <span className="spacer" />
            {proximo ? <span className="text-3 text-sm">Próximo grupo por volta de {proximo}</span> : null}
          </div>
          <div
            className={`wa-progress${progresso.falhas > 0 ? " is-falha" : ""}`}
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={progresso.total}
            aria-valuenow={progresso.feitos}
            aria-label="Grupos criados"
          >
            <div className="wa-progress-bar" style={{ width: `${porcentagem}%` }} />
          </div>
        </div>

        <div className="wa-kit-lista" aria-live="polite">
          {kit.itens.map((item, indice) => (
            <div key={`${item.nome}:${indice}`} className="wa-kit-item">
              <IconeItem status={item.status} />
              <div className="wa-kit-item-main">
                <div className="text-sm fw-500 truncate">{item.nome}</div>
                <div className="wa-kit-item-sub">
                  {ROTULO_ITEM[item.status]}
                  {item.status === "criado" && item.membros.length > 0
                    ? ` · ${item.membros.length - item.naoAdicionados.length} de ${item.membros.length} pessoas adicionadas`
                    : ""}
                </div>
                {item.erro ? <div className="field-error" style={{ marginTop: 2 }}>{item.erro}</div> : null}
              </div>
            </div>
          ))}
        </div>

        {naoAdicionados.length > 0 ? (
          <section className="stack-sm">
            <div className="wa-drawer-section-title">Quem não entrou (privacidade do WhatsApp)</div>
            <p className="text-sm text-2">
              O WhatsApp não deixa adicionar quem bloqueia convites de grupo. Mande o link de convite para essas pessoas.
            </p>
            {naoAdicionados.map((item, indice) => (
              <div key={`${item.nome}:${indice}`} className="stack-sm">
                <div className="text-sm">
                  <span className="fw-500">{item.nome}:</span>{" "}
                  <span className="mono">{item.naoAdicionados.map((telefone) => formatarTelefone(telefone)).join(", ")}</span>
                </div>
                {item.conviteUrl ? (
                  <ConviteCopiavel url={item.conviteUrl} rotulo={`Link de convite de ${item.nome}`} />
                ) : (
                  <p className="text-3 text-sm">Sem link de convite: pegue o link no detalhe do grupo.</p>
                )}
              </div>
            ))}
          </section>
        ) : null}

        {!progresso.terminou ? (
          <p className="text-sm text-2">
            Pode fechar esta janela: os grupos continuam sendo criados enquanto a página de WhatsApp estiver aberta, com
            o andamento no topo dela. Se sair, a criação retoma quando a página for aberta de novo.
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
