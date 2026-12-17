"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  Briefcase,
  Building2,
  CheckCircle2,
  Clock,
  Loader2,
  Plus,
  QrCode as QrCodeIcon,
  Radio,
  RefreshCw,
  Smartphone,
  Tractor,
  type LucideIcon,
} from "lucide-react";
import type { SessionRiskProfile } from "@maxima/shared-types";
import { PageFrame } from "@/components/Topbar";
import { Modal } from "@/components/Modal";
import { ErrorAlert, resumoErro } from "@/components/ErrorAlert";
import { useOrg } from "@/components/OrgContext";
import { useToast } from "@/components/Toast";
import { QrCode } from "@/components/QrCode";
import { GruposWhatsappSection } from "@/components/governanca/GruposWhatsappSection";
import { api } from "@/lib/api";
import {
  DESCRICOES_PERFIL_RISCO,
  ROTULOS_PERFIL_RISCO,
  ROTULOS_STATUS_WAHA,
  formatarDataHora,
  formatarIntervaloMs,
} from "@/lib/labels";
import type {
  ApiErrorInfo,
  ApiSource,
  HealthBlock,
  WahaQrResponse,
  WahaSession,
  WahaSessionStatus,
} from "@/lib/types";

const CRUMBS = [{ label: "WhatsApp" }] as const;

const PERFIS: SessionRiskProfile[] = ["internal", "farm", "commercial"];

const ICONE_PERFIL: Record<SessionRiskProfile, LucideIcon> = {
  internal: Building2,
  farm: Tractor,
  commercial: Briefcase,
};

const DOT_WAHA: Record<WahaSessionStatus, string> = {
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

const MOTIVO_OFFLINE =
  "Backend offline: o mastra-server não respondeu via /api/studio. O pareamento fica bloqueado até a conexão voltar.";

interface Pareamento {
  sessao: WahaSession;
  qr: WahaQrResponse | null;
  erro: ApiErrorInfo | null;
  carregando: boolean;
}

function formatarContagem(segundos: number): string {
  const minutos = Math.floor(segundos / 60);
  const resto = segundos % 60;
  return `${minutos}:${String(resto).padStart(2, "0")}`;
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

export default function WhatsappPage() {
  const { activeOrg, health, source } = useOrg();
  const toast = useToast();
  const orgId = activeOrg.id;

  const [sessoes, setSessoes] = useState<WahaSession[]>([]);
  const [fonte, setFonte] = useState<ApiSource | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  const [pareamento, setPareamento] = useState<Pareamento | null>(null);
  const [agora, setAgora] = useState(() => Date.now());
  const [novaSessaoAberta, setNovaSessaoAberta] = useState(false);
  const [sessoesCriadas, setSessoesCriadas] = useState(0);

  useEffect(() => {
    let ativo = true;
    setCarregando(true);
    void api.listSessoesWaha(orgId).then((resposta) => {
      if (!ativo) return;
      setSessoes(resposta.data);
      setFonte(resposta.source);
      setCarregando(false);
    });
    return () => {
      ativo = false;
    };
  }, [orgId, refreshKey]);

  const temQr = pareamento?.qr != null;
  useEffect(() => {
    if (!temQr) return;
    const timer = window.setInterval(() => setAgora(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [temQr]);

  // Pareamento ao vivo: enquanto o QR está aberto, consulta o status da sessão a cada 5 s.
  const sessaoPareando = pareamento?.qr ? pareamento.sessao.sessionName : null;
  useEffect(() => {
    if (!sessaoPareando) return;
    let ativo = true;
    const timer = window.setInterval(() => {
      void api.listSessoesWaha(orgId).then((resposta) => {
        if (!ativo || resposta.source !== "live") return;
        setSessoes(resposta.data);
        const atual = resposta.data.find((sessao) => sessao.sessionName === sessaoPareando);
        if (atual) {
          setPareamento((anterior) =>
            anterior && anterior.sessao.sessionName === sessaoPareando ? { ...anterior, sessao: atual } : anterior,
          );
        }
      });
    }, 5000);
    return () => {
      ativo = false;
      window.clearInterval(timer);
    };
  }, [sessaoPareando, orgId]);

  const ordenadas = useMemo(
    () =>
      [...sessoes].sort(
        (a, b) =>
          PERFIS.indexOf(a.riskProfile) - PERFIS.indexOf(b.riskProfile) ||
          a.sessionName.localeCompare(b.sessionName),
      ),
    [sessoes],
  );

  const conectadas = sessoes.filter((sessao) => sessao.status === "WORKING").length;
  const fila = sessoes.reduce((total, sessao) => total + sessao.queueDepth, 0);
  const bloqueado = fonte === "preview" || source !== "live";
  const blocoWhatsapp = health.blocks.find((bloco) => bloco.id === "whatsapp");
  const sessoesHealth = health.sessoesWhatsapp ?? [];

  async function parear(sessao: WahaSession) {
    if (bloqueado) return;
    setPareamento((atual) => ({
      sessao,
      qr: atual && atual.sessao.sessionName === sessao.sessionName ? atual.qr : null,
      erro: null,
      carregando: true,
    }));
    const resultado = await api.requestWahaQr(orgId, sessao.sessionName);
    const mesmaSessao = (atual: Pareamento | null) =>
      atual !== null && atual.sessao.sessionName === sessao.sessionName;
    if (!resultado.ok) {
      setPareamento((atual) =>
        mesmaSessao(atual) && atual ? { ...atual, carregando: false, erro: resultado.error } : atual,
      );
      toast.error("Não foi possível gerar o QR Code", resumoErro(resultado.error));
      return;
    }
    setAgora(Date.now());
    setPareamento((atual) =>
      mesmaSessao(atual) && atual ? { ...atual, qr: resultado.data, carregando: false, erro: null } : atual,
    );
    toast.success("QR Code de pareamento gerado", `Sessão ${sessao.sessionName}`);
    setRefreshKey((valor) => valor + 1);
  }

  const restante = pareamento?.qr
    ? Math.max(0, Math.round((Date.parse(pareamento.qr.expiresAt) - agora) / 1000))
    : 0;
  const expirado = pareamento?.qr != null && restante === 0;

  return (
    <PageFrame
      crumbs={CRUMBS}
      actions={
        <>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setRefreshKey((valor) => valor + 1)}
            disabled={carregando}
            title="Atualizar sessões"
            aria-label="Atualizar sessões"
          >
            <RefreshCw size={15} className={carregando ? "spin" : undefined} />
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setNovaSessaoAberta(true)}
            disabled={bloqueado}
            title={bloqueado ? MOTIVO_OFFLINE : undefined}
          >
            <Plus size={14} /> Nova sessão WAHA
          </button>
        </>
      }
    >
      <div className="page-narrow">
        <div className="page-head">
          <div className="grow">
            <h1 className="page-title">WhatsApp</h1>
            <p className="page-desc">
              Sessões WAHA Plus isoladas por perfil de risco, com fila de pacing anti-ban e pareamento por QR
              Code.
            </p>
          </div>
        </div>

        {blocoWhatsapp || sessoesHealth.length > 0 ? (
          <section className="section">
            <div className="card">
              <div className="card-row">
                <span className="card-row-icon" aria-hidden="true">
                  <Radio size={15} />
                </span>
                <div className="card-row-main">
                  <div className="card-row-title">Canal WhatsApp</div>
                  <div className="card-row-desc">
                    {blocoWhatsapp?.detalhe ?? "Status reportado pelo health do mastra-server."}
                    {sessoesHealth.length > 0 ? (
                      <>
                        {" "}
                        Sessões ativas no health:{" "}
                        <span className="mono">{sessoesHealth.join(", ")}</span>.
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
          </section>
        ) : null}

        <section className="section">
          <div className="section-head">
            <div className="grow">
              <h2 className="section-title">Sessões WAHA Plus (GOWS)</h2>
              <p className="section-desc">
                {carregando && sessoes.length === 0
                  ? "Carregando sessões…"
                  : `${conectadas} de ${sessoes.length} conectada${sessoes.length === 1 ? "" : "s"} · ${fila} mensage${fila === 1 ? "m" : "ns"} na fila de pacing`}
              </p>
            </div>
          </div>
          <div className="card">
            {carregando && sessoes.length === 0 ? (
              <div className="loading-row">
                <Loader2 size={14} className="spin" /> Carregando sessões WAHA…
              </div>
            ) : ordenadas.length === 0 ? (
              <div className="empty">
                <Smartphone size={20} />
                <span className="empty-title">Nenhuma sessão WAHA</span>
                <span>Esta Organização ainda não tem sessões de WhatsApp registradas.</span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setNovaSessaoAberta(true)}
                  disabled={bloqueado}
                  title={bloqueado ? MOTIVO_OFFLINE : undefined}
                >
                  <Plus size={13} /> Nova sessão WAHA
                </button>
              </div>
            ) : (
              ordenadas.map((sessao) => {
                const gerando = pareamento?.carregando === true && pareamento.sessao.sessionName === sessao.sessionName;
                const partes = [
                  sessao.phoneNumber ?? "Sem número pareado",
                  `Intervalo ${formatarIntervaloMs(sessao.pacingMs)}`,
                  `Fila ${sessao.queueDepth} msg`,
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
                      </div>
                      <div
                        className="card-row-desc truncate"
                        title={`Último evento: ${formatarDataHora(sessao.ultimoPing)}`}
                      >
                        {partes.join(" · ")}
                      </div>
                    </div>
                    <div className="card-row-control">
                      <span className="chip">
                        <span className={`dot ${DOT_WAHA[sessao.status]}`} aria-hidden="true" />
                        {ROTULOS_STATUS_WAHA[sessao.status]}
                      </span>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => void parear(sessao)}
                        disabled={bloqueado || gerando}
                        title={bloqueado ? MOTIVO_OFFLINE : `Gerar QR Code de pareamento para ${sessao.sessionName}`}
                      >
                        {gerando ? <Loader2 size={13} className="spin" /> : <QrCodeIcon size={13} />}
                        Parear
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>

        <GruposWhatsappSection
          titulo="Grupos vinculados"
          descricao={`Grupos de WhatsApp atendidos pelos agentes de ${activeOrg.nome}, cada um ligado a uma Sessão WAHA.`}
          recarregarSessoes={sessoesCriadas}
        />

        <section className="section">
          <div className="section-head">
            <div className="grow">
              <h2 className="section-title">Isolamento por perfil de risco</h2>
              <p className="section-desc">
                Cada perfil usa sessões e números próprios: um bloqueio no comercial não derruba a operação das
                fazendas. Webhooks são validados por HMAC e a fila <span className="mono">pg-boss</span> impõe o
                pacing anti-ban.
              </p>
            </div>
          </div>
          <div className="card">
            {PERFIS.map((perfil) => {
              const Icone = ICONE_PERFIL[perfil];
              const doPerfil = sessoes.filter((sessao) => sessao.riskProfile === perfil);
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
        </section>
      </div>

      <Modal
        open={pareamento !== null}
        title={pareamento ? `Parear ${pareamento.sessao.sessionName}` : "Parear sessão"}
        subtitle={
          pareamento
            ? `WAHA Plus · GOWS · ${ROTULOS_PERFIL_RISCO[pareamento.sessao.riskProfile]}`
            : undefined
        }
        onClose={() => setPareamento(null)}
        size="sm"
        footer={
          <>
            <button type="button" className="btn" onClick={() => setPareamento(null)}>
              Fechar
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => pareamento && void parear(pareamento.sessao)}
              disabled={!pareamento || pareamento.carregando || bloqueado}
              title={bloqueado ? MOTIVO_OFFLINE : undefined}
            >
              {pareamento?.carregando ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
              Gerar novo QR
            </button>
          </>
        }
      >
        {pareamento ? (
          <div className="stack">
            {pareamento.erro ? <ErrorAlert erro={pareamento.erro} titulo="Falha ao gerar o QR Code" /> : null}
            {pareamento.sessao.status === "WORKING" ? (
              <div className="alert alert-success" role="status">
                <CheckCircle2 size={15} />
                <div className="alert-body">
                  <div className="alert-title">Sessão conectada</div>
                  <div>
                    {pareamento.sessao.phoneNumber ? `Número ${pareamento.sessao.phoneNumber} pareado. ` : ""}A fila de
                    pacing já pode enviar mensagens por {pareamento.sessao.sessionName}.
                  </div>
                </div>
              </div>
            ) : pareamento.qr ? (
              <div className="qr-frame" style={expirado || pareamento.carregando ? { opacity: 0.35 } : undefined}>
                <QrCode value={pareamento.qr.qrCode} sessionName={pareamento.sessao.sessionName} />
              </div>
            ) : pareamento.carregando ? (
              <div className="qr-frame is-loading">
                <Loader2 size={18} className="spin" />
              </div>
            ) : null}
            {pareamento.qr && pareamento.sessao.status !== "WORKING" ? (
              <div className="row text-sm" style={{ justifyContent: "center" }}>
                <Clock size={13} className="text-3" />
                {expirado ? (
                  <span className="text-amber">QR Code expirado. Gere um novo para continuar.</span>
                ) : (
                  <span className="text-2">
                    Expira em <span className="mono">{formatarContagem(restante)}</span> ·{" "}
                    {formatarDataHora(pareamento.qr.expiresAt)} · status{" "}
                    <span className="mono">{ROTULOS_STATUS_WAHA[pareamento.sessao.status]}</span>
                  </span>
                )}
              </div>
            ) : null}
            <ol className="qr-steps">
              <li>Abra o WhatsApp no celular desta sessão.</li>
              <li>
                Toque em <strong>Dispositivos conectados</strong> → <strong>Conectar dispositivo</strong>.
              </li>
              <li>Aponte a câmera para o QR Code. A sessão passa a Conectada e a fila de pacing assume o envio.</li>
            </ol>
          </div>
        ) : null}
      </Modal>

      <NovaSessaoModal
        open={novaSessaoAberta}
        orgId={orgId}
        existentes={sessoes.map((sessao) => sessao.sessionName)}
        bloqueado={bloqueado}
        onClose={() => setNovaSessaoAberta(false)}
        onCriada={(sessao, sessionName) => {
          setNovaSessaoAberta(false);
          setSessoesCriadas((valor) => valor + 1);
          setRefreshKey((valor) => valor + 1);
          toast.success("Sessão WAHA criada", `${sessionName} · gere o QR Code para parear o número.`);
          if (sessao) void parear(sessao);
        }}
      />
    </PageFrame>
  );
}

const REGEX_SESSAO = /^[a-z0-9][a-z0-9_-]{1,62}$/;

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
      title="Nova sessão WAHA"
      subtitle="Cada sessão é um número de WhatsApp isolado por perfil de risco, com fila de pacing própria."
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
            title={bloqueado ? MOTIVO_OFFLINE : undefined}
          >
            {enviando ? <Loader2 size={14} className="spin" /> : null}
            Criar sessão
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
          <p className="field-hint">Identificador estável na WAHA: minúsculas, números, hífen ou sublinhado.</p>
        </div>
        <div className="field">
          <span className="field-label">Perfil de risco</span>
          <div className="stack-sm" role="radiogroup" aria-label="Perfil de risco">
            {PERFIS.map((perfil) => {
              const Icone = ICONE_PERFIL[perfil];
              return (
                <label key={perfil} className="row" style={{ gap: 8, cursor: "pointer", fontSize: 12.5, alignItems: "flex-start" }}>
                  <input
                    type="radio"
                    name="sessao-perfil"
                    checked={riskProfile === perfil}
                    onChange={() => setRiskProfile(perfil)}
                    disabled={enviando}
                    style={{ marginTop: 3 }}
                  />
                  <Icone size={14} className="text-2" style={{ marginTop: 2 }} />
                  <span>
                    <span className="fw-500">{ROTULOS_PERFIL_RISCO[perfil]}</span>{" "}
                    <span className="id-mono">{perfil}</span>
                    <span className="text-3" style={{ display: "block" }}>
                      {DESCRICOES_PERFIL_RISCO[perfil]}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </div>
        {erroLocal ? <p className="field-error">{erroLocal}</p> : null}
      </form>
    </Modal>
  );
}
