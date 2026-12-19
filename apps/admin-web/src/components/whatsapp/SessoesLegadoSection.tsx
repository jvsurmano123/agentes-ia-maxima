"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  Briefcase,
  Building2,
  ChevronDown,
  Loader2,
  LogOut,
  Pencil,
  Plus,
  QrCode as QrCodeIcon,
  Radio,
  RefreshCw,
  Send,
  Smartphone,
  Tractor,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import type { SessionRiskProfile } from "@maxima/shared-types";
import { Modal } from "@/components/Modal";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ErrorAlert } from "@/components/ErrorAlert";
import { useOrg } from "@/components/OrgContext";
import { useToast } from "@/components/Toast";
import { api } from "@/lib/api";
import {
  DESCRICOES_PERFIL_RISCO,
  ROTULOS_PERFIL_RISCO,
  ROTULOS_STATUS_WAHA,
  formatarDataHora,
  formatarIntervaloMs,
} from "@/lib/labels";
import type { ApiErrorInfo, ApiSource, HealthBlock, SessaoWahaAtualizada, WahaSession, WahaSessionStatus } from "@/lib/types";
import { formatarTelefone } from "@/lib/whatsapp-grupos";
import { MOTIVO_OFFLINE_PAREAMENTO, PareamentoModal, type AlvoPareamento } from "./PareamentoModal";
import { TestarEnvioModal, type AlvoTesteEnvio } from "./TestarEnvioModal";

const PERFIS: SessionRiskProfile[] = ["internal", "farm", "commercial"];
const STATUS_WAHA: WahaSessionStatus[] = ["WORKING", "SCAN_QR_CODE", "STARTING", "STOPPED", "FAILED"];

const ICONE_PERFIL: Record<SessionRiskProfile, LucideIcon> = {
  internal: Building2,
  farm: Tractor,
  commercial: Briefcase,
};

export const DOT_WAHA: Record<WahaSessionStatus, string> = {
  WORKING: "is-green",
  SCAN_QR_CODE: "is-amber",
  STARTING: "is-blue",
  STOPPED: "is-gray",
  FAILED: "is-red",
};

const STATUS_HEALTH: Record<HealthBlock["status"], { rotulo: string; dot: string }> = {
  ok: { rotulo: "Operacional", dot: "is-green" },
  degraded: { rotulo: "Degradado", dot: "is-amber" },
  offline: { rotulo: "Offline", dot: "is-red" },
};

const MOTIVO_OFFLINE_EDICAO =
  "Backend offline: o mastra-server não respondeu via /api/studio. Editar e apagar sessões fica bloqueado até a conexão voltar.";

function telefoneOuVazio(raw: string | null | undefined): string {
  return formatarTelefone(raw) || "Sem número pareado";
}

function resumoPacing(sessoes: WahaSession[]): string | null {
  if (sessoes.length === 0) return null;
  const intervalos = sessoes.map((sessao) => sessao.pacingMs);
  const minimo = Math.min(...intervalos);
  const maximo = Math.max(...intervalos);
  const limite = Math.max(...sessoes.map((sessao) => sessao.hourlyLimit));
  const intervalo =
    minimo === maximo ? formatarIntervaloMs(minimo) : `${formatarIntervaloMs(minimo)} a ${formatarIntervaloMs(maximo)}`;
  return `Intervalo ${intervalo} · até ${limite}/h`;
}

/**
 * "Outros números (legado)": os números por Organização de antes do Número da Máxima
 * (ADR-0015). Fica recolhida e só consulta o gateway quando aberta.
 */
export function SessoesLegadoSection({
  numeroMaxima,
}: {
  /** Sessão do Número da Máxima: aparece no cartão próprio, não entre os legados. */
  numeroMaxima?: { organizationId: string | null; sessionName: string } | null;
}) {
  const { activeOrg, health, source } = useOrg();
  const toast = useToast();
  const orgId = activeOrg.id;

  const [aberto, setAberto] = useState(false);
  const [sessoes, setSessoes] = useState<WahaSession[]>([]);
  const [fonte, setFonte] = useState<ApiSource | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [carregou, setCarregou] = useState(false);
  const [pareando, setPareando] = useState<AlvoPareamento | null>(null);
  const [testando, setTestando] = useState<AlvoTesteEnvio | null>(null);
  const [novaSessaoAberta, setNovaSessaoAberta] = useState(false);
  const [editandoSessao, setEditandoSessao] = useState<WahaSession | null>(null);
  const [apagandoSessao, setApagandoSessao] = useState<WahaSession | null>(null);
  const [desconectandoSessao, setDesconectandoSessao] = useState<WahaSession | null>(null);

  const carregar = useCallback(async () => {
    setCarregando(true);
    const resposta = await api.listSessoesWaha(orgId, { sync: true });
    setSessoes(resposta.data);
    setFonte(resposta.source);
    setCarregando(false);
    setCarregou(true);
  }, [orgId]);

  useEffect(() => {
    if (aberto && !carregou) void carregar();
  }, [aberto, carregou, carregar]);

  const ordenadas = useMemo(
    () =>
      sessoes
        .filter(
          (sessao) =>
            !(numeroMaxima && numeroMaxima.organizationId === orgId && sessao.sessionName === numeroMaxima.sessionName),
        )
        .sort(
          (a, b) =>
            PERFIS.indexOf(a.riskProfile) - PERFIS.indexOf(b.riskProfile) || a.sessionName.localeCompare(b.sessionName),
        ),
    [sessoes, numeroMaxima, orgId],
  );

  const conectadas = ordenadas.filter((sessao) => sessao.status === "WORKING").length;
  const fila = ordenadas.reduce((total, sessao) => total + sessao.queueDepth, 0);
  const bloqueado = fonte === "preview" || source !== "live";
  const blocoWhatsapp = health.blocks.find((bloco) => bloco.id === "whatsapp");
  const sessoesHealth = health.sessoesWhatsapp ?? [];

  function parear(sessao: WahaSession) {
    if (bloqueado) return;
    setPareando({
      orgId,
      sessionName: sessao.sessionName,
      titulo: `Parear ${sessao.sessionName}`,
      subtitulo: `${sessao.driver === "waha" ? "WAHA" : "Evolution API v2"} · ${ROTULOS_PERFIL_RISCO[sessao.riskProfile]}`,
    });
  }

  return (
    <section className="section">
      <button
        type="button"
        className="wa-legado-toggle"
        aria-expanded={aberto}
        aria-controls="wa-legado-corpo"
        onClick={() => setAberto((valor) => !valor)}
      >
        <Smartphone size={15} className="text-3" />
        <span className="grow">
          <span className="fw-500">Outros números (legado)</span>
          <span className="text-sm text-2" style={{ display: "block", marginTop: 2 }}>
            O padrão agora é o Número da Máxima (ADR-0015): um só número atende os Grupos de Área de todas as
            Organizações. Os números por Organização abaixo continuam funcionando para quem ainda depende deles.
          </span>
        </span>
        <ChevronDown size={15} className="wa-legado-chev" />
      </button>

      {aberto ? (
        <div className="wa-legado-corpo" id="wa-legado-corpo">
          {blocoWhatsapp || sessoesHealth.length > 0 ? (
            <div className="card" style={{ marginBottom: 14 }}>
              <div className="card-row">
                <span className="card-row-icon" aria-hidden="true">
                  <Radio size={15} />
                </span>
                <div className="card-row-main">
                  <div className="card-row-title">Canal WhatsApp</div>
                  <div className="card-row-desc">
                    {blocoWhatsapp?.detalhe ?? "Situação informada pelo health do mastra-server."}
                    {sessoesHealth.length > 0 ? (
                      <>
                        {" "}
                        Sessões ativas: <span className="mono">{sessoesHealth.join(", ")}</span>.
                      </>
                    ) : null}
                  </div>
                </div>
                {blocoWhatsapp ? (
                  <div className="card-row-control">
                    <span className="chip">
                      <span className={`dot ${STATUS_HEALTH[blocoWhatsapp.status].dot}`} aria-hidden="true" />
                      {STATUS_HEALTH[blocoWhatsapp.status].rotulo}
                    </span>
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className="section-head">
            <div className="grow">
              <h3 className="section-title">Números de {activeOrg.nome}</h3>
              <p className="section-desc">
                {carregando && !carregou
                  ? "Sincronizando sessões…"
                  : `${conectadas} de ${ordenadas.length} conectado${ordenadas.length === 1 ? "" : "s"} · ${fila} mensage${fila === 1 ? "m" : "ns"} na fila de pacing`}
              </p>
            </div>
            <button
              type="button"
              className="icon-btn"
              onClick={() => void carregar()}
              disabled={carregando}
              title="Sincronizar sessões com o gateway"
              aria-label="Atualizar números legados"
            >
              <RefreshCw size={15} className={carregando ? "spin" : undefined} />
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setNovaSessaoAberta(true)}
              disabled={bloqueado}
              title={bloqueado ? MOTIVO_OFFLINE_PAREAMENTO : undefined}
            >
              <Plus size={13} /> Novo número
            </button>
          </div>

          <div className="card">
            {carregando && !carregou ? (
              <div className="loading-row">
                <Loader2 size={14} className="spin" /> Carregando números…
              </div>
            ) : ordenadas.length === 0 ? (
              <div className="empty">
                <Smartphone size={20} />
                <span className="empty-title">Nenhum número legado</span>
                <span>{activeOrg.nome} usa só o Número da Máxima.</span>
              </div>
            ) : (
              ordenadas.map((sessao) => {
                const partes = [
                  telefoneOuVazio(sessao.phoneNumber),
                  ...(sessao.pushName ? [sessao.pushName] : []),
                  `Intervalo ${formatarIntervaloMs(sessao.pacingMs)}`,
                  `${sessao.sentLastHour}/${sessao.hourlyLimit} por hora`,
                ];
                return (
                  <div className="card-row" key={sessao.id}>
                    <span className="card-row-icon" aria-hidden="true">
                      <Smartphone size={15} />
                    </span>
                    <div className="card-row-main">
                      <div className="card-row-title">
                        <span className="mono truncate">{sessao.sessionName}</span>
                        <span className="badge" title={DESCRICOES_PERFIL_RISCO[sessao.riskProfile]}>
                          {ROTULOS_PERFIL_RISCO[sessao.riskProfile]}
                        </span>
                        <span className="id-mono">{sessao.driver === "waha" ? "WAHA" : "Evolution"}</span>
                      </div>
                      <div className="card-row-desc truncate" title={`Último evento: ${formatarDataHora(sessao.ultimoPing)}`}>
                        {partes.join(" · ")}
                      </div>
                      {sessao.lastError ? (
                        <div className="row text-sm text-amber" style={{ gap: 5, marginTop: 4 }}>
                          <AlertTriangle size={12} />
                          <span className="truncate" title={sessao.lastError}>
                            {sessao.lastError}
                          </span>
                        </div>
                      ) : null}
                    </div>
                    <div className="card-row-control">
                      <span className="chip">
                        <span className={`dot ${DOT_WAHA[sessao.status]}`} aria-hidden="true" />
                        {ROTULOS_STATUS_WAHA[sessao.status]}
                      </span>
                      {sessao.status === "WORKING" ? (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => setTestando({ orgId, sessionName: sessao.sessionName, destinoPadrao: sessao.phoneNumber })}
                          disabled={bloqueado}
                          title={bloqueado ? MOTIVO_OFFLINE_PAREAMENTO : `Enviar mensagem de teste por ${sessao.sessionName}`}
                        >
                          <Send size={13} />
                          Testar
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          onClick={() => parear(sessao)}
                          disabled={bloqueado}
                          title={bloqueado ? MOTIVO_OFFLINE_PAREAMENTO : `Conectar número na sessão ${sessao.sessionName}`}
                        >
                          <QrCodeIcon size={13} />
                          Parear
                        </button>
                      )}
                      {sessao.status === "WORKING" ? (
                        <button
                          type="button"
                          className="icon-btn is-sm"
                          onClick={() => setDesconectandoSessao(sessao)}
                          disabled={bloqueado}
                          title={bloqueado ? MOTIVO_OFFLINE_PAREAMENTO : "Desconectar número (logout)"}
                          aria-label={`Desconectar a sessão ${sessao.sessionName}`}
                        >
                          <LogOut size={13} />
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="icon-btn is-sm"
                        onClick={() => setEditandoSessao(sessao)}
                        disabled={bloqueado}
                        title={bloqueado ? MOTIVO_OFFLINE_EDICAO : "Editar perfil de risco e status"}
                        aria-label={`Editar a sessão ${sessao.sessionName}`}
                      >
                        <Pencil size={13} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn is-sm"
                        onClick={() => setApagandoSessao(sessao)}
                        disabled={bloqueado}
                        title={bloqueado ? MOTIVO_OFFLINE_EDICAO : "Apagar sessão"}
                        aria-label={`Apagar a sessão ${sessao.sessionName}`}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <div className="section-head" style={{ marginTop: 24 }}>
            <div className="grow">
              <h3 className="section-title">Isolamento por perfil de risco</h3>
              <p className="section-desc">
                Cada perfil usa sessões e números próprios: um bloqueio no comercial não derruba a operação das
                fazendas. Webhooks são autenticados com segredo dedicado e deduplicação atômica no banco.
              </p>
            </div>
          </div>
          <div className="card">
            {PERFIS.map((perfil) => {
              const Icone = ICONE_PERFIL[perfil];
              const doPerfil = ordenadas.filter((sessao) => sessao.riskProfile === perfil);
              const pacing = resumoPacing(doPerfil);
              return (
                <div className="card-row" key={perfil}>
                  <span className="card-row-icon" aria-hidden="true">
                    <Icone size={15} />
                  </span>
                  <div className="card-row-main">
                    <div className="card-row-title">
                      {ROTULOS_PERFIL_RISCO[perfil]}
                      <span className="id-mono">{perfil}</span>
                    </div>
                    <div className="card-row-desc">{DESCRICOES_PERFIL_RISCO[perfil]}</div>
                  </div>
                  <div className="card-row-control text-sm">
                    {pacing ? (
                      <span>
                        {pacing}
                        <span className="text-3">
                          {" "}
                          · {doPerfil.length} {doPerfil.length === 1 ? "sessão" : "sessões"}
                        </span>
                      </span>
                    ) : (
                      <span className="text-3">Sem sessão</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      <PareamentoModal
        alvo={pareando}
        bloqueado={bloqueado}
        onClose={() => {
          setPareando(null);
          void carregar();
        }}
        onConectado={() => void carregar()}
      />

      <TestarEnvioModal
        alvo={testando}
        bloqueado={bloqueado}
        onClose={() => setTestando(null)}
        onEnviado={(destino) => {
          setTestando(null);
          toast.success("Mensagem de teste enviada", `Destino ${destino}`);
        }}
      />

      <ConfirmDialog
        open={desconectandoSessao !== null}
        titulo={desconectandoSessao ? `Desconectar ${desconectandoSessao.sessionName}?` : "Desconectar sessão"}
        descricao={
          desconectandoSessao
            ? `O número ${telefoneOuVazio(desconectandoSessao.phoneNumber)} sai do gateway. A sessão continua cadastrada para parear outro número.`
            : undefined
        }
        rotuloConfirmar="Desconectar"
        icone={<LogOut size={14} />}
        bloqueado={bloqueado}
        motivoBloqueio={MOTIVO_OFFLINE_PAREAMENTO}
        onClose={() => setDesconectandoSessao(null)}
        onConfirmar={() => api.desconectarSessaoWaha(orgId, desconectandoSessao!.sessionName)}
        onConcluido={() => {
          const alvo = desconectandoSessao;
          setDesconectandoSessao(null);
          void carregar();
          if (alvo) toast.success("Sessão desconectada", alvo.sessionName);
        }}
      />

      <EditarSessaoModal
        sessao={editandoSessao}
        orgId={orgId}
        bloqueado={bloqueado}
        onClose={() => setEditandoSessao(null)}
        onSalva={(atualizada, sessionName) => {
          setEditandoSessao(null);
          if (atualizada) {
            setSessoes((atual) =>
              atual.map((item) =>
                item.sessionName === sessionName
                  ? { ...item, riskProfile: atualizada.riskProfile, status: atualizada.status }
                  : item,
              ),
            );
          }
          void carregar();
          toast.success("Sessão atualizada", sessionName);
        }}
      />

      <ConfirmDialog
        open={apagandoSessao !== null}
        titulo={apagandoSessao ? `Apagar a sessão ${apagandoSessao.sessionName}?` : "Apagar sessão"}
        descricao={
          apagandoSessao
            ? `O registro da sessão sai de ${activeOrg.nome} e a instância também é removida do gateway WhatsApp.`
            : undefined
        }
        rotuloConfirmar="Apagar sessão"
        bloqueado={bloqueado}
        motivoBloqueio={MOTIVO_OFFLINE_EDICAO}
        onClose={() => setApagandoSessao(null)}
        onConfirmar={() => api.excluirSessaoWaha(orgId, apagandoSessao!.sessionName)}
        onConcluido={() => {
          const alvo = apagandoSessao;
          setApagandoSessao(null);
          if (!alvo) return;
          setSessoes((atual) => atual.filter((item) => item.sessionName !== alvo.sessionName));
          setPareando((atual) => (atual && atual.sessionName === alvo.sessionName ? null : atual));
          void carregar();
          toast.success("Sessão apagada", alvo.sessionName);
        }}
      >
        <p className="text-2 text-sm">
          Se algum grupo ainda usa esta sessão, a exclusão é recusada. Esta ação não pode ser desfeita.
        </p>
      </ConfirmDialog>

      <NovaSessaoModal
        open={novaSessaoAberta}
        orgId={orgId}
        existentes={sessoes.map((sessao) => sessao.sessionName)}
        bloqueado={bloqueado}
        onClose={() => setNovaSessaoAberta(false)}
        onCriada={(sessao, sessionName) => {
          setNovaSessaoAberta(false);
          void carregar();
          toast.success("Sessão criada", `${sessionName} · escaneie o QR Code para conectar o número.`);
          if (sessao) parear(sessao);
        }}
      />
    </section>
  );
}

const REGEX_SESSAO = /^[a-z0-9][a-z0-9_-]{1,62}$/;

function SeletorPerfil({
  nome,
  valor,
  onChange,
  disabled,
}: {
  nome: string;
  valor: SessionRiskProfile;
  onChange: (perfil: SessionRiskProfile) => void;
  disabled: boolean;
}) {
  return (
    <div className="stack-sm" role="radiogroup" aria-label="Perfil de risco">
      {PERFIS.map((perfil) => {
        const Icone = ICONE_PERFIL[perfil];
        return (
          <label key={perfil} className="row" style={{ gap: 8, cursor: "pointer", fontSize: 12.5, alignItems: "flex-start" }}>
            <input
              type="radio"
              name={nome}
              checked={valor === perfil}
              onChange={() => onChange(perfil)}
              disabled={disabled}
              style={{ marginTop: 3 }}
            />
            <Icone size={14} className="text-2" style={{ marginTop: 2 }} />
            <span>
              <span className="fw-500">{ROTULOS_PERFIL_RISCO[perfil]}</span> <span className="id-mono">{perfil}</span>
              <span className="text-3" style={{ display: "block" }}>
                {DESCRICOES_PERFIL_RISCO[perfil]}
              </span>
            </span>
          </label>
        );
      })}
    </div>
  );
}

function NovaSessaoModal({
  open,
  orgId,
  existentes,
  bloqueado,
  onClose,
  onCriada,
}: {
  open: boolean;
  orgId: string;
  existentes: string[];
  bloqueado: boolean;
  onClose: () => void;
  onCriada: (sessao: WahaSession | null, sessionName: string) => void;
}) {
  const [sessionName, setSessionName] = useState("");
  const [riskProfile, setRiskProfile] = useState<SessionRiskProfile>("farm");
  const [erroLocal, setErroLocal] = useState<string | null>(null);
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSessionName("");
    setRiskProfile("farm");
    setErroLocal(null);
    setErroApi(null);
  }, [open]);

  async function criar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (enviando || bloqueado) return;
    const nome = sessionName.trim();
    if (!REGEX_SESSAO.test(nome)) {
      setErroLocal("Use letras minúsculas, números, '-' ou '_' (2–63 caracteres), começando por letra ou número.");
      return;
    }
    if (existentes.includes(nome)) {
      setErroLocal("Já existe uma sessão com este nome nesta Organização.");
      return;
    }
    setErroLocal(null);
    setErroApi(null);
    setEnviando(true);
    const resposta = await api.criarSessaoWaha(orgId, { sessionName: nome, riskProfile });
    setEnviando(false);
    if (!resposta.ok) {
      setErroApi(resposta.error);
      return;
    }
    onCriada(resposta.data, nome);
  }

  return (
    <Modal
      open={open}
      title="Novo número (legado)"
      subtitle="Uma sessão é um número de WhatsApp da Organização, isolado por perfil de risco, com webhook e pacing próprios."
      size="sm"
      onClose={() => (enviando ? undefined : onClose())}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={enviando}>
            Cancelar
          </button>
          <button
            type="submit"
            form="form-nova-sessao"
            className="btn btn-primary"
            disabled={enviando || bloqueado}
            title={bloqueado ? MOTIVO_OFFLINE_PAREAMENTO : undefined}
          >
            {enviando ? <Loader2 size={14} className="spin" /> : null}
            Criar e parear
          </button>
        </>
      }
    >
      <form id="form-nova-sessao" className="form-stack" onSubmit={criar} noValidate>
        {erroApi ? <ErrorAlert erro={erroApi} /> : null}
        <div className="field">
          <label htmlFor="sessao-nome" className="field-label">
            Nome da sessão <span className="req">*</span>
          </label>
          <input
            id="sessao-nome"
            className="input input-mono"
            value={sessionName}
            onChange={(event) => {
              setSessionName(event.target.value.toLowerCase());
              setErroLocal(null);
            }}
            placeholder="fazendas-mt-01"
            spellCheck={false}
            autoComplete="off"
            disabled={enviando}
            data-autofocus
          />
          <p className="field-hint">Identificador estável da instância: minúsculas, números, hífen ou sublinhado.</p>
        </div>
        <div className="field">
          <span className="field-label">Perfil de risco</span>
          <SeletorPerfil nome="sessao-perfil" valor={riskProfile} onChange={setRiskProfile} disabled={enviando} />
        </div>
        {erroLocal ? <p className="field-error">{erroLocal}</p> : null}
      </form>
    </Modal>
  );
}

function EditarSessaoModal({
  sessao,
  orgId,
  bloqueado,
  onClose,
  onSalva,
}: {
  sessao: WahaSession | null;
  orgId: string;
  bloqueado: boolean;
  onClose: () => void;
  onSalva: (atualizada: SessaoWahaAtualizada | null, sessionName: string) => void;
}) {
  const [riskProfile, setRiskProfile] = useState<SessionRiskProfile>("farm");
  const [status, setStatus] = useState<WahaSessionStatus>("STOPPED");
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    if (!sessao) return;
    setRiskProfile(sessao.riskProfile);
    setStatus(sessao.status);
    setErroApi(null);
  }, [sessao]);

  async function salvar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!sessao || enviando || bloqueado) return;
    const patch = {
      ...(riskProfile !== sessao.riskProfile ? { riskProfile } : {}),
      ...(status !== sessao.status ? { status } : {}),
    };
    if (Object.keys(patch).length === 0) {
      onClose();
      return;
    }
    setErroApi(null);
    setEnviando(true);
    const resposta = await api.atualizarSessaoWaha(orgId, sessao.sessionName, patch);
    setEnviando(false);
    if (!resposta.ok) {
      setErroApi(resposta.error);
      return;
    }
    onSalva(resposta.data, sessao.sessionName);
  }

  return (
    <Modal
      open={sessao !== null}
      title={sessao ? `Editar ${sessao.sessionName}` : "Editar sessão"}
      subtitle="O nome da sessão é a chave dos webhooks e não muda depois da criação."
      size="sm"
      onClose={() => (enviando ? undefined : onClose())}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={enviando}>
            Cancelar
          </button>
          <button
            type="submit"
            form="form-editar-sessao"
            className="btn btn-primary"
            disabled={enviando || bloqueado}
            title={bloqueado ? MOTIVO_OFFLINE_EDICAO : undefined}
          >
            {enviando ? <Loader2 size={14} className="spin" /> : null}
            Salvar alterações
          </button>
        </>
      }
    >
      <form id="form-editar-sessao" className="form-stack" onSubmit={salvar} noValidate>
        {erroApi ? <ErrorAlert erro={erroApi} /> : null}
        <div className="field">
          <span className="field-label">Perfil de risco</span>
          <SeletorPerfil nome="editar-sessao-perfil" valor={riskProfile} onChange={setRiskProfile} disabled={enviando} />
          <p className="field-hint">Mudar o perfil troca o pacing anti-ban e o limite por hora desta sessão.</p>
        </div>
        <div className="field">
          <label htmlFor="editar-sessao-status" className="field-label">
            Status
          </label>
          <select
            id="editar-sessao-status"
            className="select"
            value={status}
            onChange={(event) => setStatus(event.target.value as WahaSessionStatus)}
            disabled={enviando}
          >
            {STATUS_WAHA.map((item) => (
              <option key={item} value={item}>
                {ROTULOS_STATUS_WAHA[item]}
              </option>
            ))}
          </select>
          <p className="field-hint">
            Atualizado sozinho pelo gateway WhatsApp — ajuste manual só para corrigir o registro.
          </p>
        </div>
      </form>
    </Modal>
  );
}
