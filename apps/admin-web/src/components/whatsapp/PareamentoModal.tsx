"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { CheckCircle2, Clock, Copy, KeyRound, Loader2, QrCode as QrCodeIcon, RefreshCw } from "lucide-react";
import { Modal } from "@/components/Modal";
import { ErrorAlert, resumoErro } from "@/components/ErrorAlert";
import { QrCode } from "@/components/QrCode";
import { useToast } from "@/components/Toast";
import { api } from "@/lib/api";
import { ROTULOS_STATUS_WAHA } from "@/lib/labels";
import type { ApiErrorInfo, WahaPairingCodeResponse, WahaQrResponse, WahaSessionStatus } from "@/lib/types";
import { formatarTelefone } from "@/lib/whatsapp-grupos";

export const MOTIVO_OFFLINE_PAREAMENTO =
  "Backend offline: o mastra-server não respondeu via /api/studio. O pareamento fica bloqueado até a conexão voltar.";

/** Sessão a parear: o Número da Máxima (sessão da Organização interna) ou um número legado. */
export interface AlvoPareamento {
  orgId: string;
  sessionName: string;
  titulo: string;
  subtitulo?: string;
}

type ModoPareamento = "qr" | "codigo";

function formatarContagem(segundos: number): string {
  const minutos = Math.floor(segundos / 60);
  const resto = segundos % 60;
  return `${minutos}:${String(resto).padStart(2, "0")}`;
}

/**
 * Pareamento por QR Code ou código de 8 dígitos. Abre já pedindo o QR, consulta a sessão a
 * cada 3 s enquanto não conecta e avisa quando o número entra.
 */
export function PareamentoModal({
  alvo,
  bloqueado,
  onClose,
  onConectado,
}: {
  alvo: AlvoPareamento | null;
  bloqueado: boolean;
  onClose: () => void;
  onConectado?: (info: { phoneNumber: string | null; pushName: string | null }) => void;
}) {
  const toast = useToast();
  const [modo, setModo] = useState<ModoPareamento>("qr");
  const [qr, setQr] = useState<WahaQrResponse | null>(null);
  const [pairing, setPairing] = useState<WahaPairingCodeResponse | null>(null);
  const [erro, setErro] = useState<ApiErrorInfo | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [telefone, setTelefone] = useState("");
  const [status, setStatus] = useState<WahaSessionStatus | null>(null);
  const [numeroConectado, setNumeroConectado] = useState<string | null>(null);
  const [agora, setAgora] = useState(() => Date.now());
  const onConectadoRef = useRef(onConectado);
  onConectadoRef.current = onConectado;
  const alvoRef = useRef(alvo);
  alvoRef.current = alvo;

  const conectado = status === "WORKING";

  const marcarConectado = useCallback(
    (info: { phoneNumber: string | null; pushName: string | null }) => {
      setStatus("WORKING");
      setNumeroConectado(info.phoneNumber);
      onConectadoRef.current?.(info);
    },
    [],
  );

  const gerarQr = useCallback(async () => {
    const atual = alvoRef.current;
    if (!atual || bloqueado) return;
    setCarregando(true);
    setErro(null);
    const resultado = await api.requestWahaQr(atual.orgId, atual.sessionName);
    if (alvoRef.current?.sessionName !== atual.sessionName) return;
    setCarregando(false);
    if (!resultado.ok) {
      setErro(resultado.error);
      toast.error("Não foi possível gerar o QR Code", resumoErro(resultado.error));
      return;
    }
    setAgora(Date.now());
    setQr(resultado.data);
    if (resultado.data.alreadyConnected) {
      toast.success("O número já está conectado", atual.sessionName);
      marcarConectado({ phoneNumber: resultado.data.phoneNumber ?? null, pushName: resultado.data.pushName ?? null });
    }
  }, [bloqueado, marcarConectado, toast]);

  // Ao abrir: estado limpo e QR pedido na hora.
  const chaveAlvo = alvo ? `${alvo.orgId}:${alvo.sessionName}` : null;
  useEffect(() => {
    if (!chaveAlvo) return;
    setModo("qr");
    setQr(null);
    setPairing(null);
    setErro(null);
    setTelefone("");
    setStatus(null);
    setNumeroConectado(null);
    void gerarQr();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chaveAlvo]);

  // Contagem regressiva do QR/código.
  const temContagem = qr?.qrCode != null || pairing != null;
  useEffect(() => {
    if (!chaveAlvo || !temContagem || conectado) return;
    const timer = window.setInterval(() => setAgora(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [chaveAlvo, temContagem, conectado]);

  // Pareamento ao vivo: consulta a sessão a cada 3 s até conectar.
  useEffect(() => {
    if (!alvo || conectado || bloqueado) return;
    let ativo = true;
    const timer = window.setInterval(() => {
      void api.listSessoesWaha(alvo.orgId, { sync: true }).then((resposta) => {
        if (!ativo || resposta.source !== "live") return;
        const sessao = resposta.data.find((item) => item.sessionName === alvo.sessionName);
        if (!sessao) return;
        setStatus(sessao.status);
        if (sessao.status === "WORKING") {
          toast.success(
            "Número conectado",
            `${alvo.sessionName}${sessao.phoneNumber ? ` · ${formatarTelefone(sessao.phoneNumber)}` : ""}`,
          );
          marcarConectado({ phoneNumber: sessao.phoneNumber ?? null, pushName: sessao.pushName ?? null });
        }
      });
    }, 3000);
    return () => {
      ativo = false;
      window.clearInterval(timer);
    };
  }, [alvo, conectado, bloqueado, marcarConectado, toast]);

  async function gerarCodigo(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const atual = alvoRef.current;
    if (!atual || carregando || bloqueado) return;
    const digitos = telefone.replace(/\D/g, "");
    if (digitos.length < 10) {
      setErro({
        status: 400,
        code: "ENTRADA_INVALIDA",
        offline: false,
        mensagem: "Informe o telefone completo com DDI + DDD (ex.: 5562999990000).",
      });
      return;
    }
    setCarregando(true);
    setErro(null);
    setPairing(null);
    const resultado = await api.requestPairingCode(atual.orgId, atual.sessionName, digitos);
    if (alvoRef.current?.sessionName !== atual.sessionName) return;
    setCarregando(false);
    if (!resultado.ok) {
      setErro(resultado.error);
      toast.error("Não foi possível gerar o código", resumoErro(resultado.error));
      return;
    }
    setAgora(Date.now());
    setPairing(resultado.data);
    toast.success("Código de pareamento gerado", `Digite ${resultado.data.pairingCode} no WhatsApp`);
  }

  const expiraEm = modo === "codigo" ? pairing?.expiresAt : qr?.expiresAt;
  const restante = expiraEm ? Math.max(0, Math.round((Date.parse(expiraEm) - agora) / 1000)) : 0;
  const expirado = Boolean(expiraEm) && restante === 0;

  return (
    <Modal
      open={alvo !== null}
      title={alvo?.titulo ?? "Conectar número"}
      subtitle={alvo?.subtitulo}
      onClose={onClose}
      size="sm"
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {conectado ? "Concluir" : "Fechar"}
          </button>
          {!conectado && modo === "qr" ? (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void gerarQr()}
              disabled={carregando || bloqueado}
              title={bloqueado ? MOTIVO_OFFLINE_PAREAMENTO : undefined}
            >
              {carregando ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
              Gerar novo QR
            </button>
          ) : null}
        </>
      }
    >
      {alvo ? (
        <div className="stack">
          {!conectado ? (
            <div className="row" style={{ gap: 6 }}>
              <button
                type="button"
                className={`btn btn-sm ${modo === "qr" ? "btn-primary" : ""}`}
                onClick={() => {
                  setModo("qr");
                  setErro(null);
                }}
              >
                <QrCodeIcon size={13} /> QR Code
              </button>
              <button
                type="button"
                className={`btn btn-sm ${modo === "codigo" ? "btn-primary" : ""}`}
                onClick={() => {
                  setModo("codigo");
                  setErro(null);
                }}
              >
                <KeyRound size={13} /> Código por telefone
              </button>
            </div>
          ) : null}

          {erro ? <ErrorAlert erro={erro} titulo="Falha no pareamento" /> : null}

          {conectado ? (
            <div className="alert alert-success" role="status">
              <CheckCircle2 size={15} />
              <div className="alert-body">
                <div className="alert-title">Número conectado</div>
                <div>
                  {numeroConectado ? `O número ${formatarTelefone(numeroConectado)} está pareado. ` : ""}
                  O Max já recebe as mensagens por {alvo.sessionName}.
                </div>
              </div>
            </div>
          ) : modo === "qr" ? (
            <>
              {qr?.qrCode ? (
                <div className="qr-frame" style={expirado || carregando ? { opacity: 0.35 } : undefined}>
                  <QrCode value={qr.qrCode} sessionName={alvo.sessionName} />
                </div>
              ) : carregando ? (
                <div className="qr-frame is-loading">
                  <Loader2 size={18} className="spin" />
                </div>
              ) : null}
              {qr?.qrCode ? (
                <div className="row text-sm" style={{ justifyContent: "center" }}>
                  <Clock size={13} className="text-3" />
                  {expirado ? (
                    <span className="text-amber">QR Code expirado. Clique em “Gerar novo QR”.</span>
                  ) : (
                    <span className="text-2">
                      Expira em <span className="mono">{formatarContagem(restante)}</span>
                      {status ? (
                        <>
                          {" "}
                          · status <span className="mono">{ROTULOS_STATUS_WAHA[status]}</span>
                        </>
                      ) : null}
                    </span>
                  )}
                </div>
              ) : null}
              <ol className="qr-steps">
                <li>Abra o WhatsApp no celular do número.</li>
                <li>
                  Toque em <strong>Dispositivos conectados</strong> → <strong>Conectar dispositivo</strong>.
                </li>
                <li>Aponte a câmera para o QR Code. Esta tela atualiza sozinha quando o número conectar.</li>
              </ol>
            </>
          ) : (
            <form className="form-stack" onSubmit={gerarCodigo} noValidate>
              <div className="field">
                <label htmlFor="pareamento-telefone" className="field-label">
                  Telefone do WhatsApp (com DDI + DDD) <span className="req">*</span>
                </label>
                <div className="row" style={{ gap: 6 }}>
                  <input
                    id="pareamento-telefone"
                    className="input input-mono grow"
                    value={telefone}
                    onChange={(event) => setTelefone(event.target.value)}
                    placeholder="5562999990000"
                    autoComplete="off"
                    disabled={carregando}
                  />
                  <button type="submit" className="btn btn-primary btn-sm" disabled={carregando || bloqueado}>
                    {carregando ? <Loader2 size={13} className="spin" /> : null}
                    Gerar código
                  </button>
                </div>
                <p className="field-hint">Só números, com DDI 55 + DDD (ex.: 5562994725360).</p>
              </div>

              {pairing ? (
                <div className="card" style={{ padding: 14, textAlign: "center" }}>
                  <div className="text-3 text-sm" style={{ marginBottom: 6 }}>
                    Código de pareamento
                  </div>
                  <div className="mono" style={{ fontSize: 26, fontWeight: 700, letterSpacing: "0.18em", marginBottom: 8 }}>
                    {pairing.pairingCode}
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      void navigator.clipboard?.writeText(pairing.pairingCode);
                      toast.success("Código copiado", pairing.pairingCode);
                    }}
                  >
                    <Copy size={12} /> Copiar código
                  </button>
                  {expiraEm ? (
                    <div className="text-sm text-2" style={{ marginTop: 8 }}>
                      {expirado ? "Código expirado: gere outro." : `Expira em ${formatarContagem(restante)}`}
                    </div>
                  ) : null}
                </div>
              ) : null}

              <ol className="qr-steps">
                <li>
                  Abra o WhatsApp no celular → <strong>Dispositivos conectados</strong>.
                </li>
                <li>
                  Toque em <strong>Conectar dispositivo</strong> → <strong>Conectar com número de telefone</strong>.
                </li>
                <li>Digite o código de 8 dígitos acima. A conexão aparece aqui sozinha.</li>
              </ol>
            </form>
          )}
        </div>
      ) : null}
    </Modal>
  );
}
