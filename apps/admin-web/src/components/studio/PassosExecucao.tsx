"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import {
  AlertCircle,
  ArrowRight,
  Bot,
  Check,
  CheckCheck,
  ChevronDown,
  CircleSlash,
  FileText,
  Loader2,
  Plug,
  Route,
  ShieldAlert,
  ShieldCheck,
  Sigma,
  UserCheck,
  type LucideIcon,
} from "lucide-react";
import type { PlaygroundStreamStage } from "@maxima/shared-types";
import { rotuloFerramenta } from "@/lib/deterministic-tools";
import {
  duracaoExecucaoMs,
  formatarDuracaoCurta,
  ROTULOS_ETAPA,
  rotuloPassos,
  type EstadoPasso,
  type ExecucaoAoVivo,
  type PassoExecucao,
} from "@/lib/playground";

const ICONE_ETAPA: Record<PlaygroundStreamStage, LucideIcon> = {
  executor: Bot,
  auditor: ShieldCheck,
  aprovacao_humana: UserCheck,
  finalizacao: CheckCheck,
};

/** Cronômetro que só "anda" enquanto a execução está em andamento. */
function useAgora(ativo: boolean, intervaloMs = 100): number {
  const [agora, setAgora] = useState(() => Date.now());
  useEffect(() => {
    if (!ativo) return;
    setAgora(Date.now());
    const id = window.setInterval(() => setAgora(Date.now()), intervaloMs);
    return () => window.clearInterval(id);
  }, [ativo, intervaloMs]);
  return agora;
}

function IconeEstado({ estado }: { estado: EstadoPasso }) {
  switch (estado) {
    case "running":
      return <Loader2 size={12} className="spin pp-status is-running" aria-label="Em andamento" />;
    case "ok":
      return <Check size={12} className="pp-status is-ok" aria-label="Concluído" />;
    case "erro":
      return <AlertCircle size={12} className="pp-status is-error" aria-label="Falhou" />;
    default:
      return <CircleSlash size={12} className="pp-status is-cancelled" aria-label="Não concluído" />;
  }
}

interface LinhaProps {
  icone: LucideIcon;
  tom?: "default" | "alert" | "error";
  titulo: ReactNode;
  detalhe?: ReactNode;
  estado?: EstadoPasso;
  duracao?: string | null;
  onClick?: () => void;
  dica?: string;
}

function Linha({ icone: Icone, tom = "default", titulo, detalhe, estado, duracao, onClick, dica }: LinhaProps) {
  const conteudo = (
    <>
      <span className={`pp-icon${tom !== "default" ? ` is-${tom}` : ""}`} aria-hidden="true">
        <Icone size={12} />
      </span>
      <span className="pp-main">
        <span className="pp-title">{titulo}</span>
        {detalhe ? <span className="pp-detail">{detalhe}</span> : null}
      </span>
      {duracao ? <span className="pp-duration">{duracao}</span> : null}
      {estado ? <IconeEstado estado={estado} /> : null}
    </>
  );
  return (
    <li className="pp-row">
      {onClick ? (
        <button type="button" className="pp-row-btn" onClick={onClick} title={dica}>
          {conteudo}
        </button>
      ) : (
        <div className="pp-row-btn is-static" title={dica}>
          {conteudo}
        </div>
      )}
    </li>
  );
}

function LinhaPasso({
  passo,
  nomeAgente,
  onSelecionarFerramenta,
}: {
  passo: PassoExecucao;
  nomeAgente: (id: string) => string | null;
  onSelecionarFerramenta?: () => void;
}) {
  const nome = (id: string | null | undefined) => (id ? (nomeAgente(id) ?? id) : "—");
  switch (passo.tipo) {
    case "roteamento": {
      const destino = passo.routing.specialistId ?? passo.routing.directorId;
      return (
        <Linha
          icone={Route}
          titulo={
            <>
              Roteado para <strong>{destino ? nome(destino) : "Orquestrador"}</strong>
              {passo.routing.architect ? " · via Arquiteto" : ""}
            </>
          }
          detalhe={passo.routing.motivo || undefined}
          duracao={`score ${passo.routing.score.toLocaleString("pt-BR", { maximumFractionDigits: 2 })}`}
        />
      );
    }
    case "agente":
      return (
        <Linha
          icone={passo.delegacao ? ArrowRight : Bot}
          titulo={
            passo.delegacao ? (
              <>
                Delegou para <strong>{nome(passo.agentId)}</strong>
              </>
            ) : (
              <>
                <strong>{nome(passo.agentId)}</strong> assumiu a mensagem
              </>
            )
          }
          dica={passo.agentId}
        />
      );
    case "skill":
      return (
        <Linha
          icone={FileText}
          titulo={
            passo.skills.length === 1 ? (
              <>
                Carregou o POP <span className="pp-mono">{passo.skills[0]?.name}</span>
              </>
            ) : (
              <>Carregou {passo.skills.length} POPs</>
            )
          }
          detalhe={
            passo.skills.length > 1
              ? passo.skills.map((skill) => skill.name).join(", ")
              : `${nome(passo.agentId)} · v${passo.skills[0]?.version ?? "—"}`
          }
        />
      );
    case "ferramenta": {
      const deterministica = passo.tipoFerramenta === "deterministica";
      const rotulo = deterministica ? rotuloFerramenta(passo.toolId) : passo.toolId;
      return (
        <Linha
          icone={deterministica ? Sigma : Plug}
          tom={passo.estado === "erro" ? "error" : "default"}
          titulo={
            <>
              {passo.estado === "running" ? "Executando " : deterministica ? "Calculou " : "Consultou "}
              {deterministica && rotulo !== passo.toolId ? (
                <strong>{rotulo}</strong>
              ) : (
                <span className="pp-mono">{passo.toolId}</span>
              )}
            </>
          }
          detalhe={passo.erro ?? `${deterministica ? "Determinística" : "Externa"} · ${nome(passo.agentId)}`}
          estado={passo.estado}
          duracao={passo.durationMs !== null ? formatarDuracaoCurta(passo.durationMs) : null}
          onClick={onSelecionarFerramenta}
          dica={`${passo.toolId} — ver input/output no Raio-X`}
        />
      );
    }
    case "guardrail":
      return (
        <Linha
          icone={ShieldAlert}
          tom="alert"
          titulo={
            <>
              Guardrail <span className="pp-mono">{passo.guard}</span>
            </>
          }
          detalhe={passo.motivo || nome(passo.agentId)}
        />
      );
    case "etapa":
      return (
        <Linha
          icone={ICONE_ETAPA[passo.stage]}
          titulo={
            <>
              Workflow Crítico · <strong>{ROTULOS_ETAPA[passo.stage]}</strong>
            </>
          }
          estado={passo.estado}
          duracao={passo.fimMs !== null ? formatarDuracaoCurta(passo.fimMs - passo.inicioMs) : null}
        />
      );
    default:
      return null;
  }
}

export interface PassosExecucaoProps {
  execucao: ExecucaoAoVivo;
  nomeAgente: (id: string) => string | null;
  /** Clique numa ferramenta: seleciona o turno para o Raio-X mostrar input/output. */
  onSelecionarFerramenta?: () => void;
}

/**
 * Timeline recolhível "Trabalhando… · N passos · 4,2 s" (estilo Claude/ChatGPT): lista ao vivo
 * delegações, POPs, ferramentas, guardrails e etapas do Workflow Crítico; recolhe sozinha quando
 * a resposta chega — a menos que o operador tenha aberto/fechado manualmente.
 */
export function PassosExecucao({ execucao, nomeAgente, onSelecionarFerramenta }: PassosExecucaoProps) {
  const emExecucao = execucao.fase === "executando";
  const [abertoManual, setAbertoManual] = useState<boolean | null>(null);
  const agora = useAgora(emExecucao);
  const listaId = useId();
  const total = execucao.passos.length;
  if (!emExecucao && total === 0) return null;

  const aberto = abertoManual ?? emExecucao;
  const duracao = formatarDuracaoCurta(duracaoExecucaoMs(execucao, agora));
  const resumo =
    execucao.fase === "executando"
      ? "Trabalhando…"
      : execucao.fase === "interrompido"
        ? "Interrompido"
        : execucao.fase === "erro"
          ? "Falhou"
          : null;

  return (
    <div className={`pp${emExecucao ? " is-running" : ""}${aberto ? " is-open" : ""}`}>
      <button
        type="button"
        className="pp-head"
        aria-expanded={aberto}
        aria-controls={listaId}
        onClick={(event) => {
          event.stopPropagation();
          setAbertoManual(!aberto);
        }}
      >
        {emExecucao ? <Loader2 size={12} className="spin pp-head-spin" aria-hidden="true" /> : null}
        {resumo ? <span className={`pp-head-label${emExecucao ? " pp-shimmer" : ""}`}>{resumo}</span> : null}
        {resumo && total > 0 ? <span className="pp-head-sep">·</span> : null}
        {total > 0 ? <span>{rotuloPassos(total)}</span> : null}
        <span className="pp-head-sep">·</span>
        <span className="pp-head-time">{duracao}</span>
        <ChevronDown size={12} className="pp-head-caret" aria-hidden="true" />
      </button>
      {aberto && total > 0 ? (
        <ol className="pp-list" id={listaId} aria-label="Passos da execução" onClick={(event) => event.stopPropagation()}>
          {execucao.passos.map((passo) => (
            <LinhaPasso
              key={passo.chave}
              passo={passo}
              nomeAgente={nomeAgente}
              onSelecionarFerramenta={onSelecionarFerramenta}
            />
          ))}
        </ol>
      ) : null}
    </div>
  );
}
