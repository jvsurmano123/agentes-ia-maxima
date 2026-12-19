"use client";

import { useEffect, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  Loader2,
  LogOut,
  Pencil,
  QrCode as QrCodeIcon,
  RotateCcw,
  Send,
  Smartphone,
  SmartphoneNfc,
} from "lucide-react";
import { PERFIL_NUMERO_MAXIMA, type NumeroMaxima, type PermissoesWhatsapp } from "@maxima/shared-types";
import { Modal } from "@/components/Modal";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ErrorAlert, resumoErro } from "@/components/ErrorAlert";
import { useToast } from "@/components/Toast";
import { api } from "@/lib/api";
import { formatarDataHora } from "@/lib/labels";
import type { ApiErrorInfo } from "@/lib/types";
import { MOTIVO_SO_NIVEL_4_NUMERO, formatarTelefone, situacaoNumero } from "@/lib/whatsapp-grupos";
import { MOTIVO_OFFLINE_PAREAMENTO, PareamentoModal, type AlvoPareamento } from "./PareamentoModal";
import { TestarEnvioModal, type AlvoTesteEnvio } from "./TestarEnvioModal";

const ROTULOS_DRIVER: Record<NonNullable<NumeroMaxima["driver"]>, string> = {
  evolution: "Evolution API v2",
  waha: "WAHA",
  "in-memory": "Memória (dev)",
};

/**
 * O número único que atende os Grupos de Área de todas as Organizações (ADR-0015).
 * Conectar, desconectar, reiniciar e testar usam a sessão do número na Organização interna.
 */
export function NumeroMaximaCard({
  numero,
  permissoes,
  bloqueado,
  onNumero,
  onAtualizar,
}: {
  numero: NumeroMaxima;
  permissoes: PermissoesWhatsapp;
  /** Backend offline ou em preview: nenhuma ação sai. */
  bloqueado: boolean;
  /** Leitura nova do número (perfil editado, registro). */
  onNumero: (numero: NumeroMaxima) => void;
  /** Recarregar a visão geral (conectou, desconectou, reiniciou). */
  onAtualizar: () => void;
}) {
  const toast = useToast();
  const [pareando, setPareando] = useState<AlvoPareamento | null>(null);
  const [testando, setTestando] = useState<AlvoTesteEnvio | null>(null);
  const [editandoPerfil, setEditandoPerfil] = useState(false);
  const [desconectando, setDesconectando] = useState(false);
  const [reiniciando, setReiniciando] = useState(false);
  const [registrando, setRegistrando] = useState(false);
  const [erroRegistro, setErroRegistro] = useState<ApiErrorInfo | null>(null);

  const situacao = situacaoNumero(numero);
  const podeGerenciar = permissoes.gerenciarNumero;
  const orgDoNumero = numero.organizationId;
  const motivo = bloqueado ? MOTIVO_OFFLINE_PAREAMENTO : !podeGerenciar ? MOTIVO_SO_NIVEL_4_NUMERO : undefined;
  const acoesBloqueadas = Boolean(motivo) || !orgDoNumero;

  async function registrar() {
    if (registrando || bloqueado || !podeGerenciar) return;
    setRegistrando(true);
    setErroRegistro(null);
    const resposta = await api.registrarNumeroMaxima();
    setRegistrando(false);
    if (!resposta.ok) {
      setErroRegistro(resposta.error);
      return;
    }
    onNumero(resposta.data);
    toast.success("Número da Máxima registrado", "Agora conecte o número pelo QR Code ou pelo código.");
    onAtualizar();
  }

  async function reiniciar() {
    if (!orgDoNumero || reiniciando || acoesBloqueadas) return;
    setReiniciando(true);
    const resposta = await api.reiniciarSessaoWaha(orgDoNumero, numero.sessionName);
    setReiniciando(false);
    if (!resposta.ok) {
      toast.error("Não foi possível reiniciar o número", resumoErro(resposta.error));
      return;
    }
    toast.success("Número reiniciado", "A sessão foi reiniciada e o webhook reconfigurado.");
    onAtualizar();
  }

  if (!numero.configurado) {
    return (
      <div className="card">
        <div className="empty" style={{ padding: "36px 24px" }}>
          <SmartphoneNfc size={22} />
          <span className="empty-title">O Número da Máxima ainda não foi registrado</span>
          <span style={{ maxWidth: 520 }}>
            Um só número atende os Grupos de Área de todas as Organizações. Registre a sessão{" "}
            <span className="mono">{numero.sessionName}</span> na Organização interna e depois conecte o número pelo QR
            Code ou pelo código.
          </span>
          {erroRegistro ? (
            <div style={{ width: "100%", maxWidth: 520, textAlign: "left" }}>
              <ErrorAlert erro={erroRegistro} titulo="Não foi possível registrar o número" />
            </div>
          ) : null}
          {podeGerenciar ? (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void registrar()}
              disabled={registrando || bloqueado}
              title={bloqueado ? MOTIVO_OFFLINE_PAREAMENTO : undefined}
            >
              {registrando ? <Loader2 size={14} className="spin" /> : <Smartphone size={14} />}
              Registrar o Número da Máxima
            </button>
          ) : (
            <span className="text-sm text-2">Peça ao Nível 4 da Máxima para registrar o número.</span>
          )}
        </div>
      </div>
    );
  }

  const nomePerfil = numero.pushName ?? numero.perfilNome;
  const iconeClasse = numero.conectado ? "" : situacao.dot === "is-amber" || situacao.dot === "is-blue" ? " is-wait" : " is-off";

  return (
    <div className="card">
      <div className="wa-numero-head">
        <span className={`wa-numero-icon${iconeClasse}`} aria-hidden="true">
          <Smartphone size={17} />
        </span>
        <div className="wa-numero-main">
          <div className="wa-numero-title">
            <span>Número da Máxima</span>
            <span className="chip">
              <span className={`dot ${situacao.dot}`} aria-hidden="true" />
              {situacao.rotulo}
            </span>
            {numero.phoneNumber ? <span className="wa-numero-phone">{formatarTelefone(numero.phoneNumber)}</span> : null}
          </div>
          <div className="wa-numero-meta">
            <span>
              Perfil <strong>{nomePerfil}</strong>
            </span>
            <span>
              Sessão <span className="mono">{numero.sessionName}</span>
            </span>
            {numero.driver ? <span>{ROTULOS_DRIVER[numero.driver]}</span> : null}
            <span title={numero.ultimoEventoEm ?? undefined}>Último evento {formatarDataHora(numero.ultimoEventoEm)}</span>
          </div>
          {!numero.conectado ? (
            <div className="wa-numero-meta" style={{ color: "var(--red-text)" }}>
              Desconectado: todos os Grupos de Área ficam sem o Max até o número voltar.
            </div>
          ) : null}
        </div>
      </div>

      {numero.lastError ? (
        <div className="wa-numero-erro">
          <div className="alert alert-warn">
            <AlertTriangle size={15} />
            <div className="alert-body">
              <div className="alert-title">Último erro do gateway</div>
              <div>{numero.lastError}</div>
            </div>
          </div>
        </div>
      ) : null}

      <div className="wa-numero-actions">
        {!numero.conectado ? (
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() =>
              orgDoNumero &&
              setPareando({
                orgId: orgDoNumero,
                sessionName: numero.sessionName,
                titulo: "Conectar o Número da Máxima",
                subtitulo: "Use o celular do número que atende os grupos. Pode ser pelo QR Code ou pelo código de 8 dígitos.",
              })
            }
            disabled={acoesBloqueadas}
            title={motivo}
          >
            <QrCodeIcon size={13} /> Conectar
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() =>
              orgDoNumero && setTestando({ orgId: orgDoNumero, sessionName: numero.sessionName, destinoPadrao: numero.phoneNumber })
            }
            disabled={acoesBloqueadas}
            title={motivo ?? "Enviar uma mensagem real pelo número"}
          >
            <Send size={13} /> Testar envio
          </button>
        )}
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setEditandoPerfil(true)}
          disabled={Boolean(motivo)}
          title={motivo ?? "Nome e foto que aparecem no WhatsApp"}
        >
          <Pencil size={13} /> Editar perfil
        </button>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => void reiniciar()}
          disabled={acoesBloqueadas || reiniciando}
          title={motivo ?? "Reinicia a sessão e reconfigura o webhook"}
        >
          {reiniciando ? <Loader2 size={13} className="spin" /> : <RotateCcw size={13} />}
          Reiniciar
        </button>
        {numero.conectado ? (
          <button
            type="button"
            className="btn btn-sm btn-danger-text"
            onClick={() => setDesconectando(true)}
            disabled={acoesBloqueadas}
            title={motivo ?? "Desconectar o número (logout)"}
          >
            <LogOut size={13} /> Desconectar
          </button>
        ) : null}
      </div>

      <PareamentoModal
        alvo={pareando}
        bloqueado={bloqueado}
        onClose={() => {
          setPareando(null);
          onAtualizar();
        }}
        onConectado={() => onAtualizar()}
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
        open={desconectando}
        titulo="Desconectar o Número da Máxima?"
        descricao="Todos os Grupos de Área de todas as Organizações ficam sem o Max."
        rotuloConfirmar="Desconectar"
        icone={<LogOut size={14} />}
        bloqueado={acoesBloqueadas}
        motivoBloqueio={motivo}
        onClose={() => setDesconectando(false)}
        onConfirmar={() => api.desconectarSessaoWaha(orgDoNumero ?? "", numero.sessionName)}
        onConcluido={() => {
          setDesconectando(false);
          toast.success("Número desconectado", "Conecte de novo pelo QR Code ou pelo código.");
          onAtualizar();
        }}
      >
        <p className="text-2 text-sm">
          O WhatsApp sai do celular do número (logout) e o Max para de responder em todos os grupos até o número ser
          conectado de novo. A sessão continua registrada e os grupos continuam configurados.
        </p>
      </ConfirmDialog>

      <EditarPerfilModal
        aberto={editandoPerfil}
        numero={numero}
        bloqueado={Boolean(motivo)}
        onClose={() => setEditandoPerfil(false)}
        onSalvo={(atualizado) => {
          setEditandoPerfil(false);
          onNumero(atualizado);
          toast.success("Perfil do número atualizado", atualizado.perfilNome);
        }}
      />
    </div>
  );
}

function EditarPerfilModal({
  aberto,
  numero,
  bloqueado,
  onClose,
  onSalvo,
}: {
  aberto: boolean;
  numero: NumeroMaxima;
  bloqueado: boolean;
  onClose: () => void;
  onSalvo: (numero: NumeroMaxima) => void;
}) {
  const [nome, setNome] = useState("");
  const [fotoUrl, setFotoUrl] = useState("");
  const [erroLocal, setErroLocal] = useState<string | null>(null);
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    if (!aberto) return;
    setNome(numero.perfilNome || PERFIL_NUMERO_MAXIMA);
    setFotoUrl("");
    setErroLocal(null);
    setErroApi(null);
  }, [aberto, numero.perfilNome]);

  async function salvar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (enviando || bloqueado) return;
    const nomeLimpo = nome.trim();
    const foto = fotoUrl.trim();
    if (nomeLimpo.length < 2 || nomeLimpo.length > 25) {
      setErroLocal("O nome do perfil precisa ter de 2 a 25 caracteres (limite do WhatsApp).");
      return;
    }
    if (foto && !/^https?:\/\/\S+$/i.test(foto)) {
      setErroLocal("A foto precisa ser um endereço http(s) de uma imagem.");
      return;
    }
    setErroLocal(null);
    setErroApi(null);
    setEnviando(true);
    const resposta = await api.atualizarPerfilNumero({ nome: nomeLimpo, ...(foto ? { fotoUrl: foto } : {}) });
    setEnviando(false);
    if (!resposta.ok) {
      setErroApi(resposta.error);
      return;
    }
    onSalvo(resposta.data);
  }

  return (
    <Modal
      open={aberto}
      title="Perfil do Número da Máxima"
      subtitle="Nome e foto que as pessoas veem no WhatsApp, em todos os grupos."
      size="sm"
      onClose={() => (enviando ? undefined : onClose())}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={enviando}>
            Cancelar
          </button>
          <button type="submit" form="form-perfil-numero" className="btn btn-primary" disabled={enviando || bloqueado}>
            {enviando ? <Loader2 size={14} className="spin" /> : null}
            Salvar perfil
          </button>
        </>
      }
    >
      <form id="form-perfil-numero" className="form-stack" onSubmit={salvar} noValidate>
        {erroApi ? <ErrorAlert erro={erroApi} /> : null}
        <div className="field">
          <label htmlFor="perfil-nome" className="field-label">
            Nome do perfil <span className="req">*</span>
          </label>
          <input
            id="perfil-nome"
            className="input"
            value={nome}
            maxLength={25}
            onChange={(event) => {
              setNome(event.target.value);
              setErroLocal(null);
            }}
            placeholder={PERFIL_NUMERO_MAXIMA}
            autoComplete="off"
            disabled={enviando}
            data-autofocus
          />
          <p className="field-hint">{nome.trim().length}/25 caracteres. Padrão: {PERFIL_NUMERO_MAXIMA}.</p>
        </div>
        <div className="field">
          <label htmlFor="perfil-foto" className="field-label">
            Foto (endereço da imagem)
          </label>
          <input
            id="perfil-foto"
            className="input"
            type="url"
            value={fotoUrl}
            onChange={(event) => {
              setFotoUrl(event.target.value);
              setErroLocal(null);
            }}
            placeholder="https://…/logo-maxima.png"
            autoComplete="off"
            disabled={enviando}
          />
          <p className="field-hint">Opcional. Deixe vazio para manter a foto atual.</p>
        </div>
        {erroLocal ? <p className="field-error">{erroLocal}</p> : null}
      </form>
    </Modal>
  );
}
