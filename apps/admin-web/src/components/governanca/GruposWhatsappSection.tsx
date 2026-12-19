"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Loader2, MessagesSquare, Pencil, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import type { Unidade } from "@maxima/shared-types";
import { Modal } from "@/components/Modal";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ErrorAlert, resumoErro } from "@/components/ErrorAlert";
import { useOrg } from "@/components/OrgContext";
import { useToast } from "@/components/Toast";
import { api } from "@/lib/api";
import { ROTULOS_PERFIL_RISCO } from "@/lib/labels";
import type { ApiErrorInfo, GrupoDisponivelWhatsappView, GrupoWhatsappView, WahaSession } from "@/lib/types";
import { LinhasCarregando } from "./OrganizacoesTab";

const MOTIVO_OFFLINE = "mastra-server indisponível — vincular e editar grupos fica bloqueado.";
export const REGEX_GRUPO_WAHA = /^[0-9A-Za-z-]+@g\.us$/;

/**
 * Grupos de WhatsApp vinculados a uma Sessão WAHA (e opcionalmente a uma Unidade).
 * Usado na aba "Grupos WhatsApp" de Organizações & Acessos e na página WhatsApp.
 */
export function GruposWhatsappSection({
  titulo = "Grupos WhatsApp",
  descricao,
  recarregarSessoes = 0,
}: {
  titulo?: string;
  descricao?: string;
  /** Incrementado quando a página cria uma sessão nova (atualiza o seletor). */
  recarregarSessoes?: number;
}) {
  const { activeOrg, source } = useOrg();
  const toast = useToast();
  const orgId = activeOrg.id;
  const offline = source !== "live";

  const [grupos, setGrupos] = useState<GrupoWhatsappView[] | null>(null);
  const [erro, setErro] = useState<ApiErrorInfo | null>(null);
  const [sessoes, setSessoes] = useState<WahaSession[]>([]);
  const [unidades, setUnidades] = useState<Unidade[]>([]);
  const [novoAberto, setNovoAberto] = useState(false);
  const [removendo, setRemovendo] = useState<GrupoWhatsappView | null>(null);
  const [editando, setEditando] = useState<GrupoWhatsappView | null>(null);
  const [alternando, setAlternando] = useState<Set<string>>(() => new Set());

  const carregar = useCallback(async () => {
    const resposta = await api.listGrupos(orgId);
    if (resposta.ok) {
      setGrupos(resposta.data);
      setErro(null);
    } else {
      setErro(resposta.error);
    }
  }, [orgId]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  useEffect(() => {
    let ativo = true;
    void Promise.all([api.listSessoesWaha(orgId), api.listUnidades(orgId)]).then(([listaSessoes, listaUnidades]) => {
      if (!ativo) return;
      // Sessões de demonstração não servem para vincular grupos reais.
      setSessoes(listaSessoes.source === "live" ? listaSessoes.data : []);
      setUnidades(listaUnidades.data);
    });
    return () => {
      ativo = false;
    };
  }, [orgId, recarregarSessoes]);

  const nomeUnidade = useMemo(() => new Map(unidades.map((unidade) => [unidade.id, unidade.nome])), [unidades]);
  const perfilSessao = useMemo(
    () => new Map(sessoes.map((sessao) => [sessao.sessionName, sessao.riskProfile])),
    [sessoes],
  );
  const ordenados = useMemo(
    () => [...(grupos ?? [])].sort((a, b) => Number(b.ativo) - Number(a.ativo) || a.nome.localeCompare(b.nome, "pt-BR")),
    [grupos],
  );

  async function alternarAtivo(grupo: GrupoWhatsappView) {
    if (offline || alternando.has(grupo.id)) return;
    const ativo = !grupo.ativo;
    const aplicar = (valor: boolean) =>
      setGrupos((atual) => (atual ? atual.map((item) => (item.id === grupo.id ? { ...item, ativo: valor } : item)) : atual));
    aplicar(ativo);
    setAlternando((atual) => new Set(atual).add(grupo.id));
    const resposta = await api.atualizarGrupoWhatsapp(orgId, grupo.id, { ativo });
    setAlternando((atual) => {
      const proximo = new Set(atual);
      proximo.delete(grupo.id);
      return proximo;
    });
    if (!resposta.ok) {
      aplicar(grupo.ativo);
      toast.error("Não foi possível alterar o grupo", resumoErro(resposta.error));
      return;
    }
    toast.success(ativo ? "Grupo reativado" : "Grupo pausado", grupo.nome);
  }

  return (
    <section className="section">
      <div className="section-head">
        <div className="grow">
          <h2 className="section-title">{titulo}</h2>
          <p className="section-desc">
            {descricao ??
              "Grupos atendidos pelos agentes. Cada grupo responde por uma Sessão WAHA e, opcionalmente, por uma Unidade."}
          </p>
        </div>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setNovoAberto(true)}
          disabled={offline}
          title={offline ? MOTIVO_OFFLINE : undefined}
        >
          <Plus size={14} /> Vincular grupo
        </button>
      </div>
      {erro ? (
        <div className="stack">
          <ErrorAlert erro={erro} titulo="Não foi possível carregar os grupos" />
          <div>
            <button type="button" className="btn btn-sm" onClick={() => void carregar()}>
              <RefreshCw size={12} /> Tentar novamente
            </button>
          </div>
        </div>
      ) : (
        <div className="card">
          {grupos === null ? (
            <LinhasCarregando quantidade={2} />
          ) : ordenados.length === 0 ? (
            <div className="empty">
              <MessagesSquare size={20} />
              <span className="empty-title">Nenhum grupo vinculado</span>
              <span>Vincule um grupo (id terminado em @g.us) a uma Sessão WAHA desta Organização.</span>
            </div>
          ) : (
            ordenados.map((grupo) => {
              const perfil = perfilSessao.get(grupo.sessionId);
              return (
                <div key={grupo.id} className="card-row is-compact" data-grupo-id={grupo.id}>
                  <span className="card-row-icon" aria-hidden="true">
                    <MessagesSquare size={15} />
                  </span>
                  <div className="card-row-main">
                    <div className="card-row-title">
                      <span className="truncate">{grupo.nome}</span>
                      {grupo.unidadeId ? <span className="badge">{nomeUnidade.get(grupo.unidadeId) ?? "Unidade"}</span> : null}
                      {!grupo.ativo ? <span className="badge">Inativo</span> : null}
                    </div>
                    <div className="card-row-desc truncate">
                      <span className="mono">{grupo.wahaGroupId}</span>
                    </div>
                  </div>
                  <span className="card-row-control">
                    <span className="chip is-mono" title={perfil ? ROTULOS_PERFIL_RISCO[perfil] : "Sessão WAHA"}>
                      {grupo.sessionId || "—"}
                    </span>
                    <button
                      type="button"
                      className="icon-btn is-sm"
                      title={offline ? MOTIVO_OFFLINE : "Editar grupo"}
                      aria-label={`Editar ${grupo.nome}`}
                      disabled={offline}
                      onClick={() => setEditando(grupo)}
                    >
                      <Pencil size={13} />
                    </button>
                    <button
                      type="button"
                      role="switch"
                      className="toggle"
                      aria-checked={grupo.ativo}
                      aria-label={grupo.ativo ? `Pausar atendimento em ${grupo.nome}` : `Reativar atendimento em ${grupo.nome}`}
                      title={offline ? MOTIVO_OFFLINE : grupo.ativo ? "Ativo — os agentes respondem" : "Inativo — os agentes não respondem"}
                      disabled={offline || alternando.has(grupo.id)}
                      onClick={() => void alternarAtivo(grupo)}
                    />
                    <button
                      type="button"
                      className="icon-btn is-sm"
                      title="Desvincular grupo"
                      aria-label={`Desvincular ${grupo.nome}`}
                      disabled={offline}
                      onClick={() => setRemovendo(grupo)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </span>
                </div>
              );
            })
          )}
        </div>
      )}

      <NovoGrupoModal
        open={novoAberto}
        orgId={orgId}
        sessoes={sessoes}
        unidades={unidades}
        existentes={grupos ?? []}
        offline={offline}
        onClose={() => setNovoAberto(false)}
        onCriado={(nome) => {
          setNovoAberto(false);
          toast.success("Grupo vinculado", nome);
          void carregar();
        }}
      />
      <EditarGrupoModal
        grupo={editando}
        orgId={orgId}
        sessoes={sessoes}
        unidades={unidades}
        offline={offline}
        onClose={() => setEditando(null)}
        onSalvo={(nome) => {
          setEditando(null);
          toast.success("Grupo atualizado", nome);
          void carregar();
        }}
      />
      <ConfirmDialog
        open={removendo !== null}
        titulo={removendo ? `Desvincular “${removendo.nome}”?` : "Desvincular grupo"}
        descricao={
          removendo ? `Os agentes deixam de responder em ${removendo.wahaGroupId}. O grupo no WhatsApp não é apagado.` : undefined
        }
        rotuloConfirmar="Desvincular"
        bloqueado={offline}
        motivoBloqueio={MOTIVO_OFFLINE}
        onClose={() => setRemovendo(null)}
        onConfirmar={() => api.removerGrupo(orgId, removendo!.id)}
        onConcluido={() => {
          const alvo = removendo;
          setRemovendo(null);
          if (alvo) {
            setGrupos((atual) => (atual ? atual.filter((item) => item.id !== alvo.id) : atual));
            toast.success("Grupo desvinculado", alvo.nome);
          }
        }}
      />
    </section>
  );
}

function NovoGrupoModal({
  open,
  orgId,
  sessoes,
  unidades,
  existentes,
  offline,
  onClose,
  onCriado,
}: {
  open: boolean;
  orgId: string;
  sessoes: WahaSession[];
  unidades: Unidade[];
  existentes: GrupoWhatsappView[];
  offline: boolean;
  onClose: () => void;
  onCriado: (nome: string) => void;
}) {
  const [wahaGroupId, setWahaGroupId] = useState("");
  const [nome, setNome] = useState("");
  const [sessionId, setSessionId] = useState("");
  const [unidadeId, setUnidadeId] = useState("");
  const [erroLocal, setErroLocal] = useState<string | null>(null);
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [disponiveis, setDisponiveis] = useState<GrupoDisponivelWhatsappView[] | null>(null);
  const [buscandoGrupos, setBuscandoGrupos] = useState(false);
  const [filtroGrupo, setFiltroGrupo] = useState("");

  useEffect(() => {
    if (!open) return;
    setWahaGroupId("");
    setNome("");
    setSessionId(sessoes.find((s) => s.status === "WORKING")?.sessionName ?? sessoes[0]?.sessionName ?? "");
    setUnidadeId("");
    setErroLocal(null);
    setErroApi(null);
    setDisponiveis(null);
    setFiltroGrupo("");
  }, [open, sessoes]);

  async function buscarGruposDaSessao() {
    if (!sessionId || buscandoGrupos || offline) return;
    setBuscandoGrupos(true);
    setErroApi(null);
    const res = await api.listarGruposDisponiveis(orgId, sessionId);
    setBuscandoGrupos(false);
    if (!res.ok) {
      setErroApi(res.error);
      return;
    }
    setDisponiveis(res.data);
  }

  const filtrados = useMemo(() => {
    if (!disponiveis) return [];
    const q = filtroGrupo.trim().toLowerCase();
    if (!q) return disponiveis;
    return disponiveis.filter((g) => g.nome.toLowerCase().includes(q) || g.wahaGroupId.toLowerCase().includes(q));
  }, [disponiveis, filtroGrupo]);

  async function criar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (enviando || offline) return;
    const id = wahaGroupId.trim();
    if (!REGEX_GRUPO_WAHA.test(id)) return setErroLocal("O id do grupo WAHA deve terminar em @g.us (ex.: 120363025@g.us).");
    if (existentes.some((grupo) => grupo.wahaGroupId === id)) return setErroLocal("Este grupo já está vinculado.");
    if (nome.trim().length < 2) return setErroLocal("Informe o nome do grupo com pelo menos 2 caracteres.");
    if (!sessionId) return setErroLocal("Escolha a Sessão WAHA que atende o grupo.");
    setErroLocal(null);
    setErroApi(null);
    setEnviando(true);
    const resposta = await api.criarGrupo(orgId, {
      wahaGroupId: id,
      nome: nome.trim(),
      sessionId,
      ...(unidadeId ? { unidadeId } : {}),
    });
    setEnviando(false);
    if (!resposta.ok) {
      setErroApi(resposta.error);
      return;
    }
    onCriado(nome.trim());
  }

  return (
    <Modal
      open={open}
      title="Vincular grupo WhatsApp"
      subtitle="Mensagens do grupo passam a ser atendidas pelos agentes desta Organização."
      size="sm"
      onClose={() => (enviando ? undefined : onClose())}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={enviando}>
            Cancelar
          </button>
          <button
            type="submit"
            form="form-grupo"
            className="btn btn-primary"
            disabled={enviando || offline}
            title={offline ? MOTIVO_OFFLINE : undefined}
          >
            {enviando ? <Loader2 size={14} className="spin" /> : null}
            Vincular grupo
          </button>
        </>
      }
    >
      <form id="form-grupo" className="form-stack" onSubmit={criar} noValidate>
        {erroApi ? <ErrorAlert erro={erroApi} /> : null}
        <div className="field">
          <label htmlFor="grupo-id" className="field-label">
            ID do grupo (WAHA) <span className="req">*</span>
          </label>
          <input
            id="grupo-id"
            className="input input-mono"
            value={wahaGroupId}
            onChange={(event) => {
              setWahaGroupId(event.target.value);
              setErroLocal(null);
            }}
            placeholder="120363025123456789@g.us"
            spellCheck={false}
            autoComplete="off"
            disabled={enviando}
            data-autofocus
          />
        </div>
        <div className="field">
          <label htmlFor="grupo-nome" className="field-label">
            Nome <span className="req">*</span>
          </label>
          <input
            id="grupo-nome"
            className="input"
            value={nome}
            onChange={(event) => setNome(event.target.value)}
            placeholder="Fazenda Santa Clara · Operação"
            autoComplete="off"
            disabled={enviando}
          />
        </div>
        <div className="field">
          <label htmlFor="grupo-sessao" className="field-label">
            Sessão WhatsApp <span className="req">*</span>
          </label>
          <div className="row" style={{ gap: 6 }}>
            <select
              id="grupo-sessao"
              className="select grow"
              value={sessionId}
              onChange={(event) => {
                setSessionId(event.target.value);
                setDisponiveis(null);
              }}
              disabled={enviando}
            >
              <option value="">{sessoes.length === 0 ? "Nenhuma sessão — crie uma em WhatsApp" : "Selecione…"}</option>
              {sessoes.map((sessao) => (
                <option key={sessao.id} value={sessao.sessionName}>
                  {sessao.sessionName} · {ROTULOS_PERFIL_RISCO[sessao.riskProfile]}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void buscarGruposDaSessao()}
              disabled={!sessionId || buscandoGrupos || offline}
              title="Carregar grupos reais do WhatsApp desta sessão"
            >
              {buscandoGrupos ? <Loader2 size={13} className="spin" /> : <Search size={13} />}
              Buscar grupos
            </button>
          </div>
        </div>
        {disponiveis !== null ? (
          <div className="field">
            <input
              className="input"
              value={filtroGrupo}
              onChange={(e) => setFiltroGrupo(e.target.value)}
              placeholder={`Filtrar ${disponiveis.length} grupo(s) encontrado(s)…`}
            />
            <div
              className="card"
              style={{ maxHeight: 180, overflowY: "auto", marginTop: 6 }}
            >
              {filtrados.length === 0 ? (
                <div className="loading-row text-3">Nenhum grupo encontrado.</div>
              ) : (
                filtrados.map((g) => (
                  <button
                    key={g.wahaGroupId}
                    type="button"
                    className="card-row is-compact"
                    style={{ width: "100%", textAlign: "left", background: "transparent", border: 0, cursor: "pointer" }}
                    onClick={() => {
                      setWahaGroupId(g.wahaGroupId);
                      setNome(g.nome);
                      setErroLocal(null);
                    }}
                  >
                    <div className="card-row-main">
                      <div className="card-row-title">
                        <span className="truncate">{g.nome}</span>
                        {g.jaVinculado ? <span className="badge">Já vinculado</span> : null}
                      </div>
                      <div className="card-row-desc mono truncate">
                        {g.wahaGroupId}
                        {g.participantes > 0 ? ` · ${g.participantes} membros` : ""}
                      </div>
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>
        ) : null}
        <div className="field">
          <label htmlFor="grupo-unidade" className="field-label">
            Unidade
          </label>
          <select
            id="grupo-unidade"
            className="select"
            value={unidadeId}
            onChange={(event) => setUnidadeId(event.target.value)}
            disabled={enviando}
          >
            <option value="">Toda a Organização</option>
            {unidades.map((unidade) => (
              <option key={unidade.id} value={unidade.id}>
                {unidade.nome}
              </option>
            ))}
          </select>
        </div>
        {erroLocal ? <p className="field-error">{erroLocal}</p> : null}
      </form>
    </Modal>
  );
}

function EditarGrupoModal({
  grupo,
  orgId,
  sessoes,
  unidades,
  offline,
  onClose,
  onSalvo,
}: {
  grupo: GrupoWhatsappView | null;
  orgId: string;
  sessoes: WahaSession[];
  unidades: Unidade[];
  offline: boolean;
  onClose: () => void;
  onSalvo: (nome: string) => void;
}) {
  const [nome, setNome] = useState("");
  const [sessionId, setSessionId] = useState("");
  const [unidadeId, setUnidadeId] = useState("");
  const [ativo, setAtivo] = useState(true);
  const [erroLocal, setErroLocal] = useState<string | null>(null);
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    if (!grupo) return;
    setNome(grupo.nome);
    setSessionId(grupo.sessionId);
    setUnidadeId(grupo.unidadeId ?? "");
    setAtivo(grupo.ativo);
    setErroLocal(null);
    setErroApi(null);
  }, [grupo]);

  // A sessão atual continua selecionável mesmo que não venha na lista (ex.: mastra-server em preview).
  const opcoesSessao = useMemo(() => {
    const nomes = sessoes.map((sessao) => ({
      valor: sessao.sessionName,
      rotulo: `${sessao.sessionName} · ${ROTULOS_PERFIL_RISCO[sessao.riskProfile]}`,
    }));
    if (grupo?.sessionId && !nomes.some((item) => item.valor === grupo.sessionId)) {
      nomes.unshift({ valor: grupo.sessionId, rotulo: grupo.sessionId });
    }
    return nomes;
  }, [sessoes, grupo]);

  async function salvar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!grupo || enviando || offline) return;
    const nomeLimpo = nome.trim();
    if (nomeLimpo.length < 2 || nomeLimpo.length > 160) return setErroLocal("Informe o nome do grupo com 2 a 160 caracteres.");
    if (!sessionId) return setErroLocal("Escolha a Sessão WAHA que atende o grupo.");
    const unidadeNova = unidadeId || null;
    const patch = {
      ...(nomeLimpo !== grupo.nome ? { nome: nomeLimpo } : {}),
      ...(sessionId !== grupo.sessionId ? { sessionId } : {}),
      ...(unidadeNova !== grupo.unidadeId ? { unidadeId: unidadeNova } : {}),
      ...(ativo !== grupo.ativo ? { ativo } : {}),
    };
    if (Object.keys(patch).length === 0) {
      onClose();
      return;
    }
    setErroLocal(null);
    setErroApi(null);
    setEnviando(true);
    const resposta = await api.atualizarGrupoWhatsapp(orgId, grupo.id, patch);
    setEnviando(false);
    if (!resposta.ok) {
      setErroApi(resposta.error);
      return;
    }
    onSalvo(nomeLimpo);
  }

  return (
    <Modal
      open={grupo !== null}
      title="Editar grupo WhatsApp"
      subtitle={
        grupo ? (
          <>
            <span className="id-mono">{grupo.wahaGroupId}</span> — o id do grupo não muda; para trocar, desvincule e
            vincule de novo.
          </>
        ) : undefined
      }
      size="sm"
      onClose={() => (enviando ? undefined : onClose())}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={enviando}>
            Cancelar
          </button>
          <button
            type="submit"
            form="form-editar-grupo"
            className="btn btn-primary"
            disabled={enviando || offline}
            title={offline ? MOTIVO_OFFLINE : undefined}
          >
            {enviando ? <Loader2 size={14} className="spin" /> : null}
            Salvar alterações
          </button>
        </>
      }
    >
      <form id="form-editar-grupo" className="form-stack" onSubmit={salvar} noValidate>
        {erroApi ? <ErrorAlert erro={erroApi} /> : null}
        <div className="field">
          <label htmlFor="editar-grupo-nome" className="field-label">
            Nome <span className="req">*</span>
          </label>
          <input
            id="editar-grupo-nome"
            className="input"
            value={nome}
            onChange={(event) => {
              setNome(event.target.value);
              setErroLocal(null);
            }}
            autoComplete="off"
            disabled={enviando}
            data-autofocus
          />
        </div>
        <div className="field">
          <label htmlFor="editar-grupo-sessao" className="field-label">
            Sessão WAHA <span className="req">*</span>
          </label>
          <select
            id="editar-grupo-sessao"
            className="select"
            value={sessionId}
            onChange={(event) => setSessionId(event.target.value)}
            disabled={enviando}
          >
            <option value="">{opcoesSessao.length === 0 ? "Nenhuma sessão — crie uma em WhatsApp" : "Selecione…"}</option>
            {opcoesSessao.map((opcao) => (
              <option key={opcao.valor} value={opcao.valor}>
                {opcao.rotulo}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="editar-grupo-unidade" className="field-label">
            Unidade
          </label>
          <select
            id="editar-grupo-unidade"
            className="select"
            value={unidadeId}
            onChange={(event) => setUnidadeId(event.target.value)}
            disabled={enviando}
          >
            <option value="">Toda a Organização</option>
            {unidades.map((unidade) => (
              <option key={unidade.id} value={unidade.id}>
                {unidade.nome}
              </option>
            ))}
            {grupo?.unidadeId && !unidades.some((unidade) => unidade.id === grupo.unidadeId) ? (
              <option value={grupo.unidadeId}>Unidade atual ({grupo.unidadeId.slice(0, 8)}…)</option>
            ) : null}
          </select>
        </div>
        <div className="field">
          <span className="field-label" id="editar-grupo-status">
            Atendimento
          </span>
          <span className="row" style={{ gap: 8, minHeight: 32 }}>
            <button
              type="button"
              role="switch"
              className="toggle"
              aria-checked={ativo}
              aria-labelledby="editar-grupo-status"
              onClick={() => setAtivo((valor) => !valor)}
              disabled={enviando}
            />
            <span className="text-sm text-2">{ativo ? "Ativo — os agentes respondem no grupo" : "Inativo — os agentes não respondem"}</span>
          </span>
        </div>
        {erroLocal ? <p className="field-error">{erroLocal}</p> : null}
      </form>
    </Modal>
  );
}
