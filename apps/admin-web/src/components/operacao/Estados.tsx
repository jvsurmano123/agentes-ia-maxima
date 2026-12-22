import type { ReactNode } from "react";
import {
  Ban,
  CheckCircle2,
  CircleHelp,
  Clock,
  Info,
  Loader2,
  Lock,
  RefreshCw,
  Replace,
  TimerOff,
  UserCheck,
  UserX,
  WifiOff,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import type { LiberacaoResumo, SituacaoLiberacao } from "@maxima/shared-types";
import { SITUACOES, rotuloSituacao } from "@/lib/liberacoes";
import type { ApiErrorInfo } from "@/lib/types";
import { ErrorAlert } from "../ErrorAlert";

const ICONES: Record<SituacaoLiberacao, LucideIcon> = {
  aguardando: Clock,
  parcial: UserCheck,
  sem_responsavel: UserX,
  vencido: TimerOff,
  negado: Ban,
  substituido: Replace,
  executando: Loader2,
  executado: CheckCircle2,
  falhou: XCircle,
  incerto: CircleHelp,
  sem_acao: Info,
};

/** Situação sempre em ícone e palavra. */
export function SeloSituacao({ pedido }: { pedido: Pick<LiberacaoResumo, "situacao" | "liberacoes" | "liberacoesExigidas"> }) {
  const Icone = ICONES[pedido.situacao];
  return (
    <span className={`badge op-selo ${SITUACOES[pedido.situacao].tom}`}>
      <Icone size={12} aria-hidden="true" /> {rotuloSituacao(pedido)}
    </span>
  );
}

export function SeloAutoliberacao() {
  return (
    <span className="badge op-selo is-amber">
      <UserCheck size={12} aria-hidden="true" /> Pediu e liberou o próprio pedido
    </span>
  );
}

/** Esqueleto com aviso para leitor de tela. */
export function Carregando({ rotulo, linhas = 3 }: { rotulo: string; linhas?: number }) {
  return (
    <div className="op-carregando" aria-busy="true">
      <span className="sr-only" role="status">
        {rotulo}
      </span>
      {Array.from({ length: linhas }, (_, i) => (
        <div key={i} className="skeleton" />
      ))}
    </div>
  );
}

export function Vazio({ icone, titulo, children }: { icone: ReactNode; titulo: string; children?: ReactNode }) {
  return (
    <div className="empty">
      {icone}
      <span className="empty-title">{titulo}</span>
      {children}
    </div>
  );
}

/** Falha de leitura: sem permissão, sem conexão ou erro, cada uma com o próximo passo. */
export function ErroDeLeitura({
  erro,
  titulo,
  nivel,
  onTentar,
}: {
  erro: ApiErrorInfo;
  titulo: string;
  /** Quem pode ver, em palavras. */
  nivel: string;
  onTentar: () => void;
}) {
  if (erro.status === 403) {
    return (
      <div className="empty" role="alert">
        <Lock size={20} aria-hidden="true" />
        <span className="empty-title">Você não tem acesso</span>
        <span>{erro.mensagem}</span>
        <span>É preciso {nivel}. Peça a alguém com Nível 4 da Máxima.</span>
      </div>
    );
  }
  return (
    <div className="op-erro">
      {erro.offline ? (
        <div className="alert alert-error" role="alert">
          <WifiOff size={15} aria-hidden="true" />
          <div className="alert-body">
            <div className="alert-title">Sem conexão com o servidor</div>
            <div>{titulo}. Confira a internet e tente de novo.</div>
          </div>
        </div>
      ) : (
        <ErrorAlert erro={erro} titulo={titulo} />
      )}
      <button type="button" className="btn btn-sm" onClick={onTentar}>
        <RefreshCw size={12} aria-hidden="true" /> Tentar novamente
      </button>
    </div>
  );
}

/** O que está na página é da última leitura boa. */
export function AvisoDesatualizado({ onTentar }: { onTentar: () => void }) {
  return (
    <div className="alert alert-warn op-aviso" role="alert">
      <WifiOff size={15} aria-hidden="true" />
      <div className="alert-body">Não deu para atualizar. Você está vendo a última leitura.</div>
      <button type="button" className="btn btn-sm" onClick={onTentar}>
        Tentar novamente
      </button>
    </div>
  );
}
