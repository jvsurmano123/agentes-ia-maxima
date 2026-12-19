"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  Link2,
  Loader2,
  MessagesSquare,
  PauseCircle,
  Pencil,
  PlayCircle,
  RefreshCw,
  Settings2,
  Unplug,
  UserMinus,
  UserPlus,
  X,
} from "lucide-react";
import {
  NIVEL_NAO_CADASTRADO_LABELS,
  SITUACAO_PARTICIPANTE_LABELS,
  type AtualizarMembrosResultado,
  type GrupoAreaDetalhe,
  type GrupoAreaResumo,
  type Organizacao,
  type ParticipanteGrupo,
  type PermissoesWhatsapp,
  type SituacaoParticipante,
} from "@maxima/shared-types";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ErrorAlert, resumoErro } from "@/components/ErrorAlert";
import { useToast } from "@/components/Toast";
import { api } from "@/lib/api";
import { formatarDataHora } from "@/lib/labels";
import type { ApiErrorInfo } from "@/lib/types";
import {
  SITUACAO_GRUPO_LABELS,
  TOM_SITUACAO_GRUPO,
  formatarTelefone,
  lerTelefones,
  linkCadastrar,
  linkConversa,
  motivoSemPermissao,
  podeCadastrarParticipante,
  rotuloParticipantes,
  rotulosAreas,
  situacaoDoGrupo,
} from "@/lib/whatsapp-grupos";
import { ConfigurarGrupoModal, type AlvoConfiguracao } from "./ConfigurarGrupoModal";
import { ConviteCopiavel, copiarTexto } from "./ConviteCopiavel";

const MOTIVO_OFFLINE = "mastra-server indisponível: as ações do grupo ficam bloqueadas até a conexão voltar.";
const MOTIVO_NAO_ADMIN =
  "O Número da Máxima não é administrador deste grupo: adicione ou remova pessoas pelo WhatsApp (ou promova o número a administrador).";

const TOM_PARTICIPANTE: Record<SituacaoParticipante, string> = {
  cadastrado: "is-green",
  equipe_maxima: "is-accent",
  organograma_sem_cadastro: "is-amber",
  nao_cadastrado: "is-amber",
  numero_maxima: "",
};

function nomeDoParticipante(p: ParticipanteGrupo): string {
  return p.usuarioNome ?? p.nome ?? p.organogramaNome ?? (formatarTelefone(p.telefone) || p.participante);
}

/** Painel lateral com a configuração, os participantes e os membros de um Grupo de Área. */
export function GrupoDetalhePainel({
  alvo,
  permissoes,
  organizacoesPermitidas,
  bloqueado,
  onClose,
  onAlterado,
}: {
  alvo: { organizationId: string; grupoId: string } | null;
  permissoes: PermissoesWhatsapp;
  organizacoesPermitidas: readonly Organizacao[];
  bloqueado: boolean;
  onClose: () => void;
  /** O grupo mudou (configuração, pausa, membros) ou saiu: a página recarrega a lista. */
  onAlterado: () => void;
}) {
  const toast = useToast();
  const [detalhe, setDetalhe] = useState<GrupoAreaDetalhe | null>(null);
  const [erro, setErro] = useState<ApiErrorInfo | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [sincronizando, setSincronizando] = useState(false);
  const [alternando, setAlternando] = useState(false);
  const [configurando, setConfigurando] = useState<AlvoConfiguracao | null>(null);
  const [tirandoConfiguracao, setTirandoConfiguracao] = useState(false);
  const [removendoMembro, setRemovendoMembro] = useState<ParticipanteGrupo | null>(null);
  const [telefones, setTelefones] = useState("");
  const [erroTelefones, setErroTelefones] = useState<string | null>(null);
  const [adicionando, setAdicionando] = useState(false);
  const [erroMembros, setErroMembros] = useState<ApiErrorInfo | null>(null);
  const [resultadoMembros, setResultadoMembros] = useState<AtualizarMembrosResultado | null>(null);
  const [convite, setConvite] = useState<string | null>(null);
  const [buscandoConvite, setBuscandoConvite] = useState(false);
  const painelRef = useRef<HTMLDivElement>(null);

  const orgId = alvo?.organizationId ?? "";
  const grupoId = alvo?.grupoId ?? "";

  const carregar = useCallback(async () => {
    if (!orgId || !grupoId) return;
    setCarregando(true);
    const resposta = await api.getGrupoArea(orgId, grupoId);
    setCarregando(false);
    if (resposta.ok) {
      setDetalhe(resposta.data);
      setErro(null);
    } else {
      setErro(resposta.error);
    }
  }, [orgId, grupoId]);

  useEffect(() => {
    setDetalhe(null);
    setErro(null);
    setTelefones("");
    setErroTelefones(null);
    setErroMembros(null);
    setResultadoMembros(null);
    setConvite(null);
    if (orgId && grupoId) void carregar();
  }, [orgId, grupoId, carregar]);

  // Esc fecha o painel quando nenhum diálogo está aberto por cima.
  const dialogoAberto = configurando !== null || tirandoConfiguracao || removendoMembro !== null;
  useEffect(() => {
    if (!alvo || dialogoAberto) return;
    const aoTeclar = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", aoTeclar);
    return () => window.removeEventListener("keydown", aoTeclar);
  }, [alvo, dialogoAberto, onClose]);

  useEffect(() => {
    if (alvo) painelRef.current?.focus();
  }, [alvo]);

  if (!alvo) return null;

  const grupo = detalhe?.grupo ?? null;
  const motivoPermissao = grupo ? motivoSemPermissao(permissoes, grupo.organizationId, grupo.organizationTipo) : null;
  const motivo = bloqueado ? MOTIVO_OFFLINE : motivoPermissao;
  const pode = !motivo;
  const situacao = grupo ? situacaoDoGrupo(grupo) : null;

  function atualizarGrupoLocal(atualizado: GrupoAreaResumo) {
    setDetalhe((atual) => (atual ? { ...atual, grupo: atualizado } : atual));
  }

  async function alternarAtivo() {
    if (!grupo || alternando || !pode) return;
    setAlternando(true);
    const resposta = await api.atualizarGrupoArea(grupo.organizationId, grupo.id, { ativo: !grupo.ativo });
    setAlternando(false);
    if (!resposta.ok) {
      toast.error(grupo.ativo ? "Não foi possível pausar o Max" : "Não foi possível retomar o Max", resumoErro(resposta.error));
      return;
    }
    atualizarGrupoLocal(resposta.data);
    toast.success(resposta.data.ativo ? "Max retomado no grupo" : "Max pausado no grupo", resposta.data.nome);
    onAlterado();
  }

  async function sincronizar() {
    if (!grupo || sincronizando || !pode) return;
    setSincronizando(true);
    const resposta = await api.sincronizarGrupoArea(grupo.organizationId, grupo.id);
    setSincronizando(false);
    if (!resposta.ok) {
      toast.error("Não foi possível sincronizar os participantes", resumoErro(resposta.error));
      return;
    }
    setDetalhe(resposta.data);
    toast.success("Participantes sincronizados", rotuloParticipantes(resposta.data.grupo.participantes, resposta.data.grupo.naoCadastrados));
    onAlterado();
  }

  async function adicionarMembros(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!grupo || adicionando || !pode || !grupo.numeroEAdmin) return;
    const { validos, invalidos } = lerTelefones(telefones);
    if (invalidos.length > 0) {
      setErroTelefones(`Telefone inválido: ${invalidos.join(", ")}. Use DDD + número (ex.: 62 99999-0000).`);
      return;
    }
    if (validos.length === 0) {
      setErroTelefones("Informe ao menos um telefone.");
      return;
    }
    if (validos.length > 50) {
      setErroTelefones("Adicione no máximo 50 pessoas de uma vez.");
      return;
    }
    setErroTelefones(null);
    setErroMembros(null);
    setResultadoMembros(null);
    setAdicionando(true);
    const resposta = await api.atualizarMembrosGrupo(grupo.organizationId, grupo.id, { adicionar: validos, remover: [] });
    setAdicionando(false);
    if (!resposta.ok) {
      setErroMembros(resposta.error);
      return;
    }
    setTelefones("");
    setResultadoMembros(resposta.data);
    if (resposta.data.adicionados.length > 0) {
      toast.success(
        resposta.data.adicionados.length === 1 ? "1 pessoa adicionada" : `${resposta.data.adicionados.length} pessoas adicionadas`,
        grupo.nome,
      );
    }
    void carregar();
    onAlterado();
  }

  async function copiarConvite() {
    if (!grupo || buscandoConvite || !pode) return;
    setBuscandoConvite(true);
    const resposta = await api.getConviteGrupo(grupo.organizationId, grupo.id);
    setBuscandoConvite(false);
    if (!resposta.ok) {
      toast.error("Não foi possível pegar o link de convite", resumoErro(resposta.error));
      return;
    }
    setConvite(resposta.data);
    if (await copiarTexto(resposta.data)) toast.success("Link de convite copiado", resposta.data);
    else toast.info("Copie o link de convite", "O navegador não deixou copiar sozinho: o link está no painel.");
  }

  const participantes = detalhe?.participantes ?? [];

  return (
    <>
      <div className="wa-drawer-backdrop" role="presentation" onMouseDown={onClose} />
      <aside
        ref={painelRef}
        className="wa-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={grupo ? `Detalhe do grupo ${grupo.nome}` : "Detalhe do grupo"}
        tabIndex={-1}
      >
        <header className="wa-drawer-head">
          <div className="grow">
            <div className="wa-drawer-title">{grupo?.nome ?? "Detalhe do grupo"}</div>
            {grupo ? (
              <div className="wa-drawer-sub">
                {grupo.organizationNome}
                {grupo.unidadeNome ? ` · ${grupo.unidadeNome}` : " · Organização inteira"}
              </div>
            ) : null}
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={() => void carregar()}
            disabled={carregando}
            title="Recarregar o grupo"
            aria-label="Recarregar o grupo"
          >
            <RefreshCw size={14} className={carregando ? "spin" : undefined} />
          </button>
          <button type="button" className="icon-btn" onClick={onClose} title="Fechar (Esc)" aria-label="Fechar o painel">
            <X size={15} />
          </button>
        </header>

        <div className="wa-drawer-body">
          {erro && !detalhe ? (
            <div className="stack">
              <ErrorAlert erro={erro} titulo="Não foi possível abrir o grupo" />
              <div>
                <button type="button" className="btn btn-sm" onClick={() => void carregar()}>
                  <RefreshCw size={12} /> Tentar novamente
                </button>
              </div>
            </div>
          ) : !grupo || !situacao ? (
            <div className="loading-row">
              <Loader2 size={14} className="spin" /> Carregando o grupo…
            </div>
          ) : (
            <>
              {erro ? <ErrorAlert erro={erro} titulo="Falha ao atualizar" /> : null}

              {/* Situação e pausa */}
              <section>
                <div className="row-wrap">
                  <span className={`badge ${TOM_SITUACAO_GRUPO[situacao]}`}>{SITUACAO_GRUPO_LABELS[situacao]}</span>
                  {grupo.numeroEAdmin ? (
                    <span className="badge">Número é administrador</span>
                  ) : (
                    <span className="badge is-amber" title={MOTIVO_NAO_ADMIN}>
                      Número não é administrador
                    </span>
                  )}
                  <span className="spacer" />
                  {grupo.configurado ? (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void alternarAtivo()}
                      disabled={!pode || alternando}
                      title={motivo ?? (grupo.ativo ? "O Max para de responder neste grupo" : "O Max volta a responder quando chamado")}
                    >
                      {alternando ? (
                        <Loader2 size={13} className="spin" />
                      ) : grupo.ativo ? (
                        <PauseCircle size={13} />
                      ) : (
                        <PlayCircle size={13} />
                      )}
                      {grupo.ativo ? "Pausar o Max" : "Retomar o Max"}
                    </button>
                  ) : null}
                </div>
                {!grupo.configurado ? (
                  <p className="text-sm text-2" style={{ marginTop: 8 }}>
                    Este grupo ainda não tem Áreas: o Max não responde nele até ser configurado.
                  </p>
                ) : !grupo.ativo ? (
                  <p className="text-sm text-2" style={{ marginTop: 8 }}>
                    O Max está pausado: as mensagens do grupo continuam guardadas como contexto, mas ele não responde.
                  </p>
                ) : null}
              </section>

              {/* Configuração */}
              <section>
                <div className="wa-drawer-section-head">
                  <span className="wa-drawer-section-title grow">Configuração</span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setConfigurando({ tipo: "grupo", grupo })}
                    disabled={!pode}
                    title={motivo ?? undefined}
                  >
                    {grupo.configurado ? <Pencil size={12} /> : <Settings2 size={12} />}
                    {grupo.configurado ? "Editar configuração" : "Configurar"}
                  </button>
                </div>
                <dl className="kv">
                  <dt>Áreas</dt>
                  <dd>
                    {grupo.configurado ? (
                      <span className="wa-chips">
                        {rotulosAreas(grupo).map((area) => (
                          <span key={area} className={`wa-chip${grupo.todasAreas ? " is-todas" : ""}`}>
                            {area}
                          </span>
                        ))}
                      </span>
                    ) : (
                      <span className="text-3">Nenhuma</span>
                    )}
                  </dd>
                  <dt>Sem cadastro</dt>
                  <dd>Atendidos até o nível {NIVEL_NAO_CADASTRADO_LABELS[grupo.nivelNaoCadastrado] ?? grupo.nivelNaoCadastrado}</dd>
                  <dt>Unidade</dt>
                  <dd>{grupo.unidadeNome ?? "Organização inteira"}</dd>
                  <dt>Configurado</dt>
                  <dd>
                    {grupo.configuradoEm
                      ? `${formatarDataHora(grupo.configuradoEm)}${grupo.configuradoPor ? ` · ${grupo.configuradoPor}` : ""}`
                      : "—"}
                  </dd>
                  <dt>Atividade</dt>
                  <dd>
                    Última mensagem {formatarDataHora(grupo.ultimaMensagemEm)} · {grupo.chamadas7d}{" "}
                    {grupo.chamadas7d === 1 ? "chamada" : "chamadas"} ao Max em 7 dias
                  </dd>
                </dl>
                <div className="wa-drawer-acoes" style={{ marginTop: 10 }}>
                  {detalhe?.conversaId ? (
                    <Link className="btn btn-sm" href={linkConversa(grupo.organizationId, detalhe.conversaId)}>
                      <MessagesSquare size={12} /> Abrir em Conversas
                    </Link>
                  ) : null}
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void copiarConvite()}
                    disabled={!pode || buscandoConvite}
                    title={motivo ?? "Copia o link para entrar no grupo"}
                  >
                    {buscandoConvite ? <Loader2 size={12} className="spin" /> : <Link2 size={12} />}
                    Copiar link de convite
                  </button>
                </div>
                {convite ? (
                  <div style={{ marginTop: 8 }}>
                    <ConviteCopiavel url={convite} />
                  </div>
                ) : null}
              </section>

              {/* Participantes */}
              <section>
                <div className="wa-drawer-section-head">
                  <span className="wa-drawer-section-title grow">
                    Participantes · {rotuloParticipantes(grupo.participantes, grupo.naoCadastrados)}
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void sincronizar()}
                    disabled={!pode || sincronizando}
                    title={motivo ?? "Lê de novo quem está no grupo no WhatsApp"}
                  >
                    {sincronizando ? <Loader2 size={12} className="spin" /> : <RefreshCw size={12} />}
                    Sincronizar participantes
                  </button>
                </div>
                <p className="text-sm text-3" style={{ marginBottom: 8 }}>
                  {detalhe?.participantesAtualizadosEm
                    ? `Lidos do WhatsApp em ${formatarDataHora(detalhe.participantesAtualizadosEm)}.`
                    : "Ainda não lidos do WhatsApp: sincronize para ver quem está no grupo."}
                </p>
                {participantes.length === 0 ? (
                  <div className="card">
                    <div className="empty" style={{ padding: "20px 16px" }}>
                      <span>Nenhum participante lido.</span>
                    </div>
                  </div>
                ) : (
                  <div className="wa-participantes">
                    {participantes.map((p) => {
                      const nome = nomeDoParticipante(p);
                      const podeRemover =
                        pode && grupo.numeroEAdmin && p.situacao !== "numero_maxima" && Boolean(p.telefone);
                      return (
                        <div key={p.participante} className="wa-participante">
                          <div className="wa-participante-main">
                            <div className="wa-participante-nome">
                              <span className="truncate">{nome}</span>
                              <span className={`badge ${TOM_PARTICIPANTE[p.situacao]}`}>
                                {SITUACAO_PARTICIPANTE_LABELS[p.situacao]}
                              </span>
                              {p.papel !== "membro" ? (
                                <span className="badge">{p.papel === "superadmin" ? "Criador" : "Administrador"}</span>
                              ) : null}
                            </div>
                            {/* Sem nome, o telefone já é o título da linha: não repete embaixo. */}
                            {!(p.usuarioNome ?? p.nome ?? p.organogramaNome) && p.telefone ? null : (
                              <div className="wa-participante-sub">
                                {p.telefone ? <span className="mono">{formatarTelefone(p.telefone)}</span> : "Sem telefone visível"}
                                {p.organogramaNome && p.situacao === "organograma_sem_cadastro" ? ` · no Organograma como ${p.organogramaNome}` : ""}
                              </div>
                            )}
                            {p.observacao ? <div className="wa-participante-obs">{p.observacao}</div> : null}
                          </div>
                          <div className="wa-participante-acoes">
                            {podeCadastrarParticipante(p.situacao) ? (
                              pode ? (
                                <Link
                                  className="btn btn-sm"
                                  href={linkCadastrar({
                                    organizationId: grupo.organizationId,
                                    nome: p.nome ?? p.organogramaNome,
                                    telefone: p.telefone,
                                  })}
                                  title={`Cadastrar ${nome} em ${grupo.organizationNome}`}
                                >
                                  <UserPlus size={12} /> Cadastrar
                                </Link>
                              ) : (
                                <button type="button" className="btn btn-sm" disabled title={motivo ?? undefined}>
                                  <UserPlus size={12} /> Cadastrar
                                </button>
                              )
                            ) : null}
                            {grupo.numeroEAdmin && p.situacao !== "numero_maxima" ? (
                              <button
                                type="button"
                                className="icon-btn is-sm"
                                onClick={() => setRemovendoMembro(p)}
                                disabled={!podeRemover}
                                title={motivo ?? (p.telefone ? `Remover ${nome} do grupo` : "Sem telefone visível: remova pelo WhatsApp")}
                                aria-label={`Remover ${nome} do grupo`}
                              >
                                <UserMinus size={13} />
                              </button>
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Membros */}
              <section>
                <div className="wa-drawer-section-head">
                  <span className="wa-drawer-section-title grow">Adicionar pessoas</span>
                </div>
                {!grupo.numeroEAdmin ? (
                  <div className="alert alert-warn">
                    <AlertTriangle size={15} />
                    <div className="alert-body">{MOTIVO_NAO_ADMIN}</div>
                  </div>
                ) : (
                  <form className="stack-sm" onSubmit={adicionarMembros} noValidate>
                    {erroMembros ? <ErrorAlert erro={erroMembros} titulo="Não foi possível adicionar" /> : null}
                    <div className="row" style={{ gap: 6, alignItems: "flex-start" }}>
                      <textarea
                        className="textarea input-mono grow"
                        rows={2}
                        value={telefones}
                        onChange={(event) => {
                          setTelefones(event.target.value);
                          setErroTelefones(null);
                        }}
                        placeholder="62 99999-0000, 65 98888-1111"
                        aria-label="Telefones para adicionar ao grupo"
                        disabled={!pode || adicionando}
                      />
                      <button type="submit" className="btn btn-sm btn-primary" disabled={!pode || adicionando} title={motivo ?? undefined}>
                        {adicionando ? <Loader2 size={12} className="spin" /> : <UserPlus size={12} />}
                        Adicionar
                      </button>
                    </div>
                    <p className={erroTelefones ? "field-error" : "field-hint"}>
                      {erroTelefones ?? "Um ou mais telefones com DDD, separados por vírgula ou linha. Quem bloqueia convites recebe o link."}
                    </p>
                    {resultadoMembros && resultadoMembros.naoAdicionados.length > 0 ? (
                      <div className="alert alert-warn">
                        <AlertTriangle size={15} />
                        <div className="alert-body">
                          <div className="alert-title">O WhatsApp não deixou adicionar algumas pessoas</div>
                          <div>
                            {resultadoMembros.naoAdicionados.map((telefone) => formatarTelefone(telefone)).join(", ")}: a
                            privacidade delas não permite. Mande o link de convite.
                          </div>
                          {resultadoMembros.conviteUrl ? (
                            <div style={{ marginTop: 6 }}>
                              <ConviteCopiavel url={resultadoMembros.conviteUrl} />
                            </div>
                          ) : null}
                        </div>
                      </div>
                    ) : null}
                  </form>
                )}
              </section>

              {/* Tirar configuração */}
              {grupo.configurado ? (
                <section className="wa-zona-perigo">
                  <div className="grow">
                    <div className="fw-500 text-sm">Tirar configuração</div>
                    <div className="text-sm text-2">O Max se cala neste grupo. O grupo continua no WhatsApp, com todo mundo.</div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger-text"
                    onClick={() => setTirandoConfiguracao(true)}
                    disabled={!pode}
                    title={motivo ?? undefined}
                  >
                    <Unplug size={13} /> Tirar configuração
                  </button>
                </section>
              ) : null}
            </>
          )}
        </div>
      </aside>

      <ConfigurarGrupoModal
        alvo={configurando}
        organizacoes={organizacoesPermitidas}
        bloqueado={bloqueado}
        onClose={() => setConfigurando(null)}
        onSalvo={(atualizado, primeira) => {
          setConfigurando(null);
          atualizarGrupoLocal(atualizado);
          toast.success(primeira ? "Grupo configurado" : "Configuração salva", atualizado.nome);
          void carregar();
          onAlterado();
        }}
      />

      <ConfirmDialog
        open={tirandoConfiguracao}
        titulo={grupo ? `Tirar a configuração de “${grupo.nome}”?` : "Tirar configuração"}
        descricao="O Max se cala neste grupo."
        rotuloConfirmar="Tirar configuração"
        icone={<Unplug size={14} />}
        bloqueado={!pode}
        motivoBloqueio={motivo ?? undefined}
        onClose={() => setTirandoConfiguracao(false)}
        onConfirmar={() => api.removerConfiguracaoGrupo(orgId, grupoId)}
        onConcluido={() => {
          setTirandoConfiguracao(false);
          toast.success("Configuração retirada", grupo?.nome);
          onAlterado();
          onClose();
        }}
      >
        <p className="text-2 text-sm">
          As Áreas e o nível deixam de valer e o Max para de responder. O grupo continua no WhatsApp, com todas as
          pessoas e com o Número da Máxima dentro: ele volta para “Aguardando configuração” e pode ser configurado de
          novo quando quiser.
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        open={removendoMembro !== null}
        titulo={removendoMembro ? `Remover ${nomeDoParticipante(removendoMembro)} do grupo?` : "Remover do grupo"}
        descricao={grupo ? `O Número da Máxima tira a pessoa de “${grupo.nome}” no WhatsApp.` : undefined}
        rotuloConfirmar="Remover do grupo"
        icone={<UserMinus size={14} />}
        bloqueado={!pode}
        motivoBloqueio={motivo ?? undefined}
        onClose={() => setRemovendoMembro(null)}
        onConfirmar={() =>
          api.atualizarMembrosGrupo(orgId, grupoId, { adicionar: [], remover: [removendoMembro?.telefone ?? ""] })
        }
        onConcluido={(resultado) => {
          const alvoRemovido = removendoMembro;
          setRemovendoMembro(null);
          if (resultado.removidos.length > 0) {
            toast.success("Pessoa removida do grupo", alvoRemovido ? nomeDoParticipante(alvoRemovido) : undefined);
          } else {
            toast.info("O WhatsApp não confirmou a remoção", "Sincronize os participantes para conferir.");
          }
          void carregar();
          onAlterado();
        }}
      >
        {removendoMembro ? (
          <p className="text-2 text-sm">
            {formatarTelefone(removendoMembro.telefone) || "A pessoa"} sai do grupo no WhatsApp. O cadastro dela na
            plataforma não muda, e dá para adicioná-la de novo depois.
          </p>
        ) : null}
      </ConfirmDialog>
    </>
  );
}
