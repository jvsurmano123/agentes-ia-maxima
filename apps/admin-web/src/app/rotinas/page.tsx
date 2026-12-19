"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  CalendarClock,
  ChevronDown,
  Clock,
  FileText,
  Info,
  Loader2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import {
  DESTINO_ROTINA_LABELS,
  ehRotinaCobranca,
  type AgendamentoResponse,
  type EffectiveAgent,
  type ExecutarAgendamentoResponse,
  type GrupoAreaResumo,
  type SkillCatalogEntry,
} from "@maxima/shared-types";
import { PageFrame } from "@/components/Topbar";
import { Modal } from "@/components/Modal";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ErrorAlert, resumoErro } from "@/components/ErrorAlert";
import { useOrg } from "@/components/OrgContext";
import { useToast } from "@/components/Toast";
import { api } from "@/lib/api";
import {
  FUSOS_COMUNS,
  FUSO_PADRAO,
  PRESETS_ROTINA,
  PRESET_PERSONALIZADO,
  descreverCron,
  fusoValido,
  normalizarCron,
  validarCron,
} from "@/lib/cron";
import { ROTULOS_TIER, formatarDataHora, formatarIntervaloMs } from "@/lib/labels";
import {
  FORM_INICIAL,
  aplicarTipoRotina,
  formDeAgendamento,
  montarCorpoRotina,
  resumoDestino,
  type DestinoForm,
  type FormRotina,
  type TipoRotina,
} from "@/lib/rotinas";
import type { ApiErrorInfo } from "@/lib/types";

const CRUMBS = [{ label: "Rotinas" }] as const;
const TIERS = [0, 1, 2] as const;
const MOTIVO_OFFLINE = "mastra-server indisponível — criar, editar e executar Rotinas fica bloqueado.";

type Agrupamento = "agente" | "status";

/** Pessoa que pode receber a Rotina no privado (cadastro ativo com WhatsApp). */
interface PessoaDestino {
  id: string;
  nome: string;
  telefone: string;
}

const TIPOS_DESTINO = ["grupo_da_area", "grupo", "privado"] as const;

function trecho(texto: string, limite = 4000): string {
  return texto.length > limite ? `${texto.slice(0, limite)}…` : texto;
}

export default function RotinasPage() {
  const { activeOrg, source } = useOrg();
  const toast = useToast();
  const orgId = activeOrg.id;
  const offline = source !== "live";

  const [agendamentos, setAgendamentos] = useState<AgendamentoResponse[] | null>(null);
  const [erroLista, setErroLista] = useState<ApiErrorInfo | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [agentes, setAgentes] = useState<EffectiveAgent[]>([]);
  const [skills, setSkills] = useState<SkillCatalogEntry[]>([]);
  const [gruposArea, setGruposArea] = useState<GrupoAreaResumo[]>([]);
  const [pessoas, setPessoas] = useState<PessoaDestino[]>([]);
  const [agrupamento, setAgrupamento] = useState<Agrupamento>("agente");
  const [recolhidos, setRecolhidos] = useState<Set<string>>(() => new Set());

  const [modal, setModal] = useState<{ modo: "criar" } | { modo: "editar"; agendamento: AgendamentoResponse } | null>(null);
  const [apagando, setApagando] = useState<AgendamentoResponse | null>(null);
  const [alternando, setAlternando] = useState<Set<string>>(() => new Set());
  const [executando, setExecutando] = useState<Set<string>>(() => new Set());
  const [resultado, setResultado] = useState<
    | { agendamento: AgendamentoResponse; ok: true; data: ExecutarAgendamentoResponse }
    | { agendamento: AgendamentoResponse; ok: false; erro: ApiErrorInfo }
    | null
  >(null);

  const carregar = useCallback(async () => {
    setCarregando(true);
    const resposta = await api.listAgendamentos(orgId);
    if (resposta.ok) {
      setAgendamentos(resposta.data);
      setErroLista(null);
    } else {
      setErroLista(resposta.error);
    }
    setCarregando(false);
  }, [orgId]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  useEffect(() => {
    let ativo = true;
    void Promise.all([api.listAgentes(orgId), api.listSkills(orgId)]).then(([lista, catalogo]) => {
      if (!ativo) return;
      setAgentes(lista.data.agentes);
      setSkills(catalogo.data);
    });
    return () => {
      ativo = false;
    };
  }, [orgId]);

  // Destinos possíveis das Rotinas (ADR-0015): Grupos de Área configurados e pessoas com WhatsApp.
  useEffect(() => {
    let ativo = true;
    void Promise.all([api.listGruposArea(orgId), api.listUsuarios(orgId)]).then(([gruposRes, usuariosRes]) => {
      if (!ativo) return;
      setGruposArea(gruposRes.ok ? gruposRes.data.filter((grupo) => grupo.configurado) : []);
      setPessoas(
        usuariosRes.ok
          ? usuariosRes.data
              .filter((usuario) => usuario.ativo && usuario.telefoneWhatsapp.trim().length > 0)
              .map((usuario) => ({ id: usuario.id, nome: usuario.nome, telefone: usuario.telefoneWhatsapp }))
              .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"))
          : [],
      );
    });
    return () => {
      ativo = false;
    };
  }, [orgId]);

  const nomeAgente = useMemo(() => new Map(agentes.map((agente) => [agente.id, agente.nome])), [agentes]);

  const grupos = useMemo(() => {
    const lista = [...(agendamentos ?? [])].sort(
      (a, b) => Number(b.ativo) - Number(a.ativo) || a.cronExpr.localeCompare(b.cronExpr),
    );
    if (agrupamento === "status") {
      return [
        { id: "ativas", titulo: "Ativas", sub: "", dot: "is-green", itens: lista.filter((item) => item.ativo) },
        { id: "pausadas", titulo: "Pausadas", sub: "", dot: "is-gray", itens: lista.filter((item) => !item.ativo) },
      ].filter((grupo) => grupo.itens.length > 0);
    }
    const porAgente = new Map<string, AgendamentoResponse[]>();
    for (const item of lista) porAgente.set(item.agentId, [...(porAgente.get(item.agentId) ?? []), item]);
    return [...porAgente.entries()]
      .map(([agentId, itens]) => ({
        id: agentId,
        titulo: nomeAgente.get(agentId) ?? agentId,
        sub: agentId,
        dot: itens.some((item) => item.ativo) ? "is-green" : "is-gray",
        itens,
      }))
      .sort((a, b) => a.titulo.localeCompare(b.titulo, "pt-BR"));
  }, [agendamentos, agrupamento, nomeAgente]);

  const totalAtivas = (agendamentos ?? []).filter((item) => item.ativo).length;
  const total = agendamentos?.length ?? 0;

  function alternarGrupo(id: string) {
    setRecolhidos((atual) => {
      const proximo = new Set(atual);
      if (proximo.has(id)) proximo.delete(id);
      else proximo.add(id);
      return proximo;
    });
  }

  function substituir(atualizado: AgendamentoResponse) {
    setAgendamentos((atual) => (atual ? atual.map((item) => (item.id === atualizado.id ? atualizado : item)) : atual));
  }

  async function alternarAtivo(agendamento: AgendamentoResponse) {
    if (offline || alternando.has(agendamento.id)) return;
    setAlternando((atual) => new Set(atual).add(agendamento.id));
    const resposta = await api.atualizarAgendamento(orgId, agendamento.id, { ativo: !agendamento.ativo });
    setAlternando((atual) => {
      const proximo = new Set(atual);
      proximo.delete(agendamento.id);
      return proximo;
    });
    if (!resposta.ok) {
      toast.error("Não foi possível alterar a Rotina", resumoErro(resposta.error));
      return;
    }
    substituir(resposta.data ?? { ...agendamento, ativo: !agendamento.ativo });
    toast.success(agendamento.ativo ? "Rotina pausada" : "Rotina ativada", descreverCron(agendamento.cronExpr));
  }

  async function executar(agendamento: AgendamentoResponse) {
    if (offline || executando.has(agendamento.id)) return;
    setExecutando((atual) => new Set(atual).add(agendamento.id));
    toast.info("Executando Rotina…", `${nomeAgente.get(agendamento.agentId) ?? agendamento.agentId} · pode levar alguns segundos`);
    const resposta = await api.executarAgendamento(orgId, agendamento);
    setExecutando((atual) => {
      const proximo = new Set(atual);
      proximo.delete(agendamento.id);
      return proximo;
    });
    if (!resposta.ok) {
      setResultado({ agendamento, ok: false, erro: resposta.error });
      toast.error("A execução falhou", resumoErro(resposta.error));
      return;
    }
    substituir(resposta.data.agendamento);
    setResultado({ agendamento, ok: true, data: resposta.data });
    if (resposta.data.ok) toast.success("Rotina executada", `${formatarIntervaloMs(resposta.data.latencyMs)} · ${resposta.data.correlationId}`);
    else toast.error("Rotina executada com erro", resposta.data.erro ?? "Veja o resultado.");
  }

  const linha = (agendamento: AgendamentoResponse) => {
    const rodando = executando.has(agendamento.id);
    const trocando = alternando.has(agendamento.id);
    const descricao = descreverCron(agendamento.cronExpr);
    const detalhes = [
      agendamento.cronExpr,
      agendamento.timezone,
      agendamento.sopId ? `POP ${agendamento.sopId}` : null,
      ehRotinaCobranca(agendamento.payload) ? "Cobrança de Planos de Ação" : null,
      resumoDestino(agendamento.payload, { grupos: gruposArea, pessoas }),
      agrupamento === "status" ? (nomeAgente.get(agendamento.agentId) ?? agendamento.agentId) : null,
    ].filter(Boolean);
    return (
      <div
        key={agendamento.id}
        className={`list-row is-static is-tall${agendamento.ativo ? "" : " is-dim"}`}
        data-agendamento-id={agendamento.id}
      >
        <span className={`dot ${agendamento.ativo ? "is-green" : "is-gray"}`} aria-hidden="true" />
        <span className="row-stack">
          <span className="row-title">{descricao}</span>
          <span className="row-sub mono">{detalhes.join(" · ")}</span>
        </span>
        <span
          className="row-when"
          title={agendamento.ultimaExecucaoEm ? `Última execução: ${formatarDataHora(agendamento.ultimaExecucaoEm)}` : undefined}
        >
          {agendamento.ultimaExecucaoEm ? formatarDataHora(agendamento.ultimaExecucaoEm) : "Nunca executada"}
        </span>
        <button
          type="button"
          role="switch"
          className="toggle"
          aria-checked={agendamento.ativo}
          aria-label={agendamento.ativo ? "Pausar Rotina" : "Ativar Rotina"}
          title={offline ? MOTIVO_OFFLINE : agendamento.ativo ? "Pausar" : "Ativar"}
          disabled={offline || trocando}
          onClick={() => void alternarAtivo(agendamento)}
        />
        <span className="row-actions-fixed">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void executar(agendamento)}
            disabled={offline || rodando}
            title={offline ? MOTIVO_OFFLINE : "Executar agora com o LLM real"}
          >
            {rodando ? <Loader2 size={12} className="spin" /> : <Play size={12} />}
            {rodando ? "Executando…" : "Executar agora"}
          </button>
          <button
            type="button"
            className="icon-btn is-sm"
            title="Editar"
            aria-label={`Editar Rotina ${descricao}`}
            disabled={offline}
            onClick={() => setModal({ modo: "editar", agendamento })}
          >
            <Pencil size={13} />
          </button>
          <button
            type="button"
            className="icon-btn is-sm"
            title="Apagar"
            aria-label={`Apagar Rotina ${descricao}`}
            disabled={offline}
            onClick={() => setApagando(agendamento)}
          >
            <Trash2 size={13} />
          </button>
        </span>
      </div>
    );
  };

  return (
    <PageFrame
      crumbs={CRUMBS}
      actions={
        <>
          <button
            type="button"
            className="icon-btn"
            onClick={() => void carregar()}
            disabled={carregando}
            title="Atualizar Rotinas"
            aria-label="Atualizar Rotinas"
          >
            <RefreshCw size={15} className={carregando ? "spin" : undefined} />
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setModal({ modo: "criar" })}
            disabled={offline}
            title={offline ? MOTIVO_OFFLINE : undefined}
          >
            <Plus size={14} /> Nova rotina
          </button>
        </>
      }
      bar={
        <>
          <div className="pill-tabs" role="tablist" aria-label="Agrupar Rotinas">
            {(
              [
                { id: "agente", rotulo: "Por agente" },
                { id: "status", rotulo: "Por status" },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={agrupamento === item.id}
                className={`pill-tab${agrupamento === item.id ? " is-active" : ""}`}
                onClick={() => setAgrupamento(item.id)}
              >
                {item.rotulo}
              </button>
            ))}
          </div>
          <span className="spacer" />
          <span className="text-sm text-2">
            {agendamentos === null ? "—" : `${totalAtivas} ativa${totalAtivas === 1 ? "" : "s"} de ${total}`} · fuso padrão{" "}
            <span className="mono">{FUSO_PADRAO}</span>
          </span>
        </>
      }
    >
      {erroLista ? (
        <div className="page-narrow">
          <div className="stack">
            <ErrorAlert erro={erroLista} titulo="Não foi possível carregar as Rotinas" />
            <div>
              <button type="button" className="btn btn-sm" onClick={() => void carregar()}>
                <RefreshCw size={12} /> Tentar novamente
              </button>
            </div>
          </div>
        </div>
      ) : agendamentos === null ? (
        <div className="list" aria-busy="true">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="skeleton" style={{ height: i === 0 ? 34 : 30, margin: "8px 10px" }} />
          ))}
        </div>
      ) : agendamentos.length === 0 ? (
        <div className="empty">
          <CalendarClock size={20} />
          <span className="empty-title">Nenhuma Rotina agendada</span>
          <span>Agende um agente (e um POP) para rodar sozinho — ex.: briefing diário às 07:00.</span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setModal({ modo: "criar" })}
            disabled={offline}
            title={offline ? MOTIVO_OFFLINE : undefined}
          >
            <Plus size={13} /> Nova rotina
          </button>
        </div>
      ) : (
        <div className="list">
          {grupos.map((grupo) => {
            const recolhido = recolhidos.has(grupo.id);
            return (
              <section className="list-group" key={grupo.id} aria-label={grupo.titulo}>
                <div className="list-group-header">
                  <button
                    type="button"
                    className={`collapse-btn${recolhido ? " is-collapsed" : ""}`}
                    aria-label={recolhido ? "Expandir grupo" : "Recolher grupo"}
                    aria-expanded={!recolhido}
                    onClick={() => alternarGrupo(grupo.id)}
                  >
                    <ChevronDown size={14} />
                  </button>
                  <span className={`dot ${grupo.dot}`} aria-hidden="true" />
                  <span className="list-group-title truncate">{grupo.titulo}</span>
                  <span className="list-group-count">{grupo.itens.length}</span>
                  {grupo.sub && grupo.sub !== grupo.titulo ? (
                    <span className="id-mono" style={{ fontSize: 11.5 }}>
                      {grupo.sub}
                    </span>
                  ) : null}
                </div>
                {!recolhido ? grupo.itens.map(linha) : null}
              </section>
            );
          })}
        </div>
      )}

      <RotinaModal
        estado={modal}
        orgId={orgId}
        agentes={agentes}
        skills={skills}
        gruposArea={gruposArea}
        pessoas={pessoas}
        offline={offline}
        onClose={() => setModal(null)}
        onSalvo={(mensagem) => {
          setModal(null);
          toast.success(mensagem.titulo, mensagem.descricao);
          void carregar();
        }}
      />

      <ConfirmDialog
        open={apagando !== null}
        titulo={apagando ? `Apagar a Rotina “${descreverCron(apagando.cronExpr)}”?` : "Apagar Rotina"}
        descricao={
          apagando
            ? `${nomeAgente.get(apagando.agentId) ?? apagando.agentId} deixa de rodar automaticamente. O histórico de auditoria é mantido.`
            : undefined
        }
        rotuloConfirmar="Apagar rotina"
        bloqueado={offline}
        motivoBloqueio={MOTIVO_OFFLINE}
        onClose={() => setApagando(null)}
        onConfirmar={() => api.apagarAgendamento(orgId, apagando!.id)}
        onConcluido={() => {
          const alvo = apagando;
          setApagando(null);
          if (alvo) setAgendamentos((atual) => (atual ? atual.filter((item) => item.id !== alvo.id) : atual));
          toast.success("Rotina apagada");
        }}
      />

      <Modal
        open={resultado !== null}
        title="Resultado da execução"
        subtitle={
          resultado
            ? `${nomeAgente.get(resultado.agendamento.agentId) ?? resultado.agendamento.agentId} · ${descreverCron(resultado.agendamento.cronExpr)}`
            : undefined
        }
        size="lg"
        onClose={() => setResultado(null)}
        footer={
          <button type="button" className="btn" onClick={() => setResultado(null)}>
            Fechar
          </button>
        }
      >
        {resultado ? (
          resultado.ok ? (
            <div className="stack">
              <dl className="kv">
                <dt>Status</dt>
                <dd>
                  <span className={`badge ${resultado.data.ok ? "is-green" : "is-red"}`}>
                    {resultado.data.ok ? "Concluída" : "Concluída com erro"}
                  </span>
                </dd>
                <dt>Latência</dt>
                <dd className="mono">{formatarIntervaloMs(resultado.data.latencyMs)}</dd>
                <dt>Executada em</dt>
                <dd>{formatarDataHora(resultado.data.executadoEm)}</dd>
                <dt>correlationId</dt>
                <dd className="mono truncate" title={resultado.data.correlationId}>
                  {resultado.data.correlationId}
                </dd>
              </dl>
              {resultado.data.erro ? (
                <ErrorAlert
                  erro={{ status: null, code: "EXECUCAO_FALHOU", offline: false, mensagem: resultado.data.erro }}
                  titulo="O agente reportou um erro"
                />
              ) : null}
              {resultado.data.texto ? (
                <div className="field">
                  <span className="field-label">
                    <FileText size={12} /> Resposta do agente
                  </span>
                  <pre className="code-block exec-output">{trecho(resultado.data.texto)}</pre>
                </div>
              ) : (
                <p className="text-sm text-3">O agente não devolveu texto.</p>
              )}
            </div>
          ) : (
            <ErrorAlert erro={resultado.erro} titulo="A execução não foi concluída" />
          )
        ) : null}
      </Modal>
    </PageFrame>
  );
}

function RotinaModal({
  estado,
  orgId,
  agentes,
  skills,
  gruposArea,
  pessoas,
  offline,
  onClose,
  onSalvo,
}: {
  estado: { modo: "criar" } | { modo: "editar"; agendamento: AgendamentoResponse } | null;
  orgId: string;
  agentes: EffectiveAgent[];
  skills: SkillCatalogEntry[];
  gruposArea: GrupoAreaResumo[];
  pessoas: PessoaDestino[];
  offline: boolean;
  onClose: () => void;
  onSalvo: (mensagem: { titulo: string; descricao?: string }) => void;
}) {
  const { activeOrg } = useOrg();
  const [form, setForm] = useState<FormRotina>(FORM_INICIAL);
  /** Destino antigo `{ sessionId, chatId }` da Rotina em edição (para desfazer a troca). */
  const [destinoAntigo, setDestinoAntigo] = useState<Extract<DestinoForm, { tipo: "legado" }> | null>(null);
  const [erroCampo, setErroCampo] = useState<string | null>(null);
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    if (!estado) return;
    setErroCampo(null);
    setErroApi(null);
    const inicial = estado.modo === "editar" ? formDeAgendamento(estado.agendamento) : FORM_INICIAL;
    setForm(inicial);
    setDestinoAntigo(inicial.destino.tipo === "legado" ? inicial.destino : null);
  }, [estado]);

  function escolherDestino(tipo: (typeof TIPOS_DESTINO)[number]) {
    setErroCampo(null);
    setForm((atual) => {
      if (atual.destino.tipo === tipo) return atual;
      const destino: DestinoForm =
        tipo === "grupo"
          ? { tipo, grupoId: gruposArea.find((grupo) => grupo.ativo)?.id ?? "" }
          : tipo === "privado"
            ? { tipo, usuarioId: "" }
            : { tipo };
      return { ...atual, destino };
    });
  }

  const popsDoAgente = useMemo(
    () => skills.filter((skill) => skill.agentId === form.agentId && skill.status !== "inativo"),
    [skills, form.agentId],
  );
  const erroCron = validarCron(form.cronExpr);
  const fusoOk = fusoValido(form.timezone.trim());

  function atualizar<K extends keyof FormRotina>(campo: K, valor: FormRotina[K]) {
    setForm((atual) => ({ ...atual, [campo]: valor }));
    setErroCampo(null);
  }

  function escolherTipo(tipo: TipoRotina) {
    setErroCampo(null);
    setForm((atual) =>
      aplicarTipoRotina(atual, tipo, { orgTipo: activeOrg.tipo, agentesDisponiveis: agentes.map((agente) => agente.id) }),
    );
  }

  function escolherPreset(id: string) {
    const preset = PRESETS_ROTINA.find((item) => item.id === id);
    setForm((atual) => ({ ...atual, preset: id, cronExpr: preset ? preset.cron : atual.cronExpr }));
  }

  async function salvar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!estado || enviando || offline) return;
    if (!form.agentId) {
      setErroCampo("Escolha o agente que executa a Rotina.");
      return;
    }
    if (erroCron) {
      setErroCampo(erroCron);
      return;
    }
    if (!fusoOk) {
      setErroCampo("Fuso horário inválido. Use um identificador IANA, ex.: America/Sao_Paulo.");
      return;
    }
    const montado = montarCorpoRotina(form, estado.modo === "editar" ? estado.agendamento : null);
    if (!montado.ok) {
      setErroCampo(montado.erro);
      return;
    }
    const { corpo } = montado;
    setErroApi(null);
    setEnviando(true);
    const resposta =
      estado.modo === "editar"
        ? await api.atualizarAgendamento(orgId, estado.agendamento.id, corpo)
        : await api.criarAgendamento(orgId, corpo);
    setEnviando(false);
    if (!resposta.ok) {
      setErroApi(resposta.error);
      return;
    }
    onSalvo({
      titulo: estado.modo === "editar" ? "Rotina atualizada" : "Rotina criada",
      descricao: descreverCron(corpo.cronExpr),
    });
  }

  const personalizado = form.preset === PRESET_PERSONALIZADO;

  return (
    <Modal
      open={estado !== null}
      title={estado?.modo === "editar" ? "Editar rotina" : "Nova rotina"}
      subtitle="O agente roda sozinho no horário definido, com as mesmas regras de governança do chat."
      size="md"
      onClose={() => (enviando ? undefined : onClose())}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={enviando}>
            Cancelar
          </button>
          <button
            type="submit"
            form="form-rotina"
            className="btn btn-primary"
            disabled={enviando || offline}
            title={offline ? MOTIVO_OFFLINE : undefined}
          >
            {enviando ? <Loader2 size={14} className="spin" /> : null}
            {estado?.modo === "editar" ? "Salvar alterações" : "Criar rotina"}
          </button>
        </>
      }
    >
      <form id="form-rotina" className="form-stack" onSubmit={salvar} noValidate>
        {erroApi ? <ErrorAlert erro={erroApi} /> : null}
        <div className="form-grid">
          <div className="field span-2">
            <span className="field-label">Tipo de rotina</span>
            <div className="preset-grid" role="radiogroup" aria-label="Tipo de rotina">
              {(
                [
                  { id: "agente", rotulo: "Agente executa (POP opcional)" },
                  { id: "cobranca", rotulo: "Cobrança de Planos de Ação" },
                ] as const
              ).map((opcao) => (
                <button
                  key={opcao.id}
                  type="button"
                  role="radio"
                  aria-checked={form.tipo === opcao.id}
                  className={`pill-tab${form.tipo === opcao.id ? " is-active" : ""}`}
                  onClick={() => escolherTipo(opcao.id)}
                  disabled={enviando}
                >
                  {opcao.rotulo}
                </button>
              ))}
            </div>
          </div>

          <div className="field">
            <label htmlFor="rotina-agente" className="field-label">
              Agente <span className="req">*</span>
            </label>
            <select
              id="rotina-agente"
              className="select"
              value={form.agentId}
              onChange={(event) => setForm((atual) => ({ ...atual, agentId: event.target.value, sopId: "" }))}
              disabled={enviando}
              data-autofocus
            >
              <option value="">Selecione um agente…</option>
              {TIERS.map((tier) => {
                const doTier = agentes.filter((agente) => agente.tier === tier && agente.status !== "inativo");
                if (doTier.length === 0) return null;
                return (
                  <optgroup key={tier} label={ROTULOS_TIER[tier]}>
                    {doTier.map((agente) => (
                      <option key={agente.id} value={agente.id}>
                        {agente.nome}
                      </option>
                    ))}
                  </optgroup>
                );
              })}
            </select>
          </div>
          {form.tipo === "agente" ? (
            <div className="field">
              <label htmlFor="rotina-pop" className="field-label">
                POP
              </label>
              <select
                id="rotina-pop"
                className="select"
                value={form.sopId}
                onChange={(event) => atualizar("sopId", event.target.value)}
                disabled={enviando || !form.agentId}
              >
                <option value="">{form.agentId ? "Nenhum — instruções gerais do agente" : "Escolha o agente primeiro"}</option>
                {popsDoAgente.map((skill) => (
                  <option key={skill.name} value={skill.name}>
                    {skill.name}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="field">
              <span className="field-label">POP</span>
              <p className="field-hint">Não se aplica: a cobrança é uma regra fixa, sem LLM. O agente escolhido assina os envios no audit log.</p>
            </div>
          )}

          <div className="field span-2">
            <span className="field-label">Quando</span>
            <div className="preset-grid" role="radiogroup" aria-label="Agenda da Rotina">
              {[...PRESETS_ROTINA, { id: PRESET_PERSONALIZADO, rotulo: "Personalizado (cron)", cron: "" }].map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  role="radio"
                  aria-checked={form.preset === preset.id}
                  className={`pill-tab${form.preset === preset.id ? " is-active" : ""}`}
                  onClick={() => escolherPreset(preset.id)}
                  disabled={enviando}
                >
                  {preset.rotulo}
                </button>
              ))}
            </div>
          </div>

          {personalizado ? (
            <div className="field span-2">
              <label htmlFor="rotina-cron" className="field-label">
                Expressão cron <span className="req">*</span>
              </label>
              <input
                id="rotina-cron"
                className={`input input-mono${erroCron ? " is-invalid" : ""}`}
                value={form.cronExpr}
                onChange={(event) => atualizar("cronExpr", event.target.value)}
                placeholder="0 7 * * 1-5"
                spellCheck={false}
                autoComplete="off"
                disabled={enviando}
              />
              <p className={erroCron ? "field-error" : "field-hint"}>
                {erroCron ?? "5 campos: minuto hora dia-do-mês mês dia-da-semana (0 = domingo)."}
              </p>
            </div>
          ) : null}

          <div className="field">
            <label htmlFor="rotina-fuso" className="field-label">
              Fuso horário
            </label>
            <input
              id="rotina-fuso"
              className={`input input-mono${fusoOk ? "" : " is-invalid"}`}
              list="rotina-fusos"
              value={form.timezone}
              onChange={(event) => atualizar("timezone", event.target.value)}
              spellCheck={false}
              autoComplete="off"
              disabled={enviando}
            />
            <datalist id="rotina-fusos">
              {FUSOS_COMUNS.map((fuso) => (
                <option key={fuso} value={fuso} />
              ))}
            </datalist>
          </div>
          <div className="field">
            <span className="field-label">Status</span>
            <span className="row" style={{ gap: 8, minHeight: 32 }}>
              <button
                type="button"
                role="switch"
                className="toggle"
                aria-checked={form.ativo}
                aria-label="Rotina ativa"
                onClick={() => atualizar("ativo", !form.ativo)}
                disabled={enviando}
              />
              <span className="text-sm text-2">{form.ativo ? "Ativa" : "Pausada"}</span>
            </span>
          </div>

          <div className="field span-2">
            <div className="cron-preview" aria-live="polite">
              <Clock size={13} />
              <span>
                <strong>{erroCron ? "Agenda inválida" : descreverCron(form.cronExpr)}</strong>
                <span className="text-3">
                  {" "}
                  · <span className="mono">{normalizarCron(form.cronExpr) || "—"}</span> · {form.timezone || "—"}
                </span>
              </span>
            </div>
          </div>

          {form.tipo === "cobranca" ? (
            <div className="field span-2">
              <div className="alert alert-info">
                <Info size={15} />
                <div className="alert-body">
                  <div className="alert-title">Cobrança Ativa dos Planos de Ação</div>
                  <div>
                    A cada execução, cada ação que vence hoje ou está atrasada é enviada pelo WhatsApp ao responsável (no máximo
                    uma vez por dia). A partir da 3ª cobrança sem conclusão, o superior no organograma da Ficha também recebe;
                    quem não conversa com a IA é cobrado pelo superior. Requer sessão de WhatsApp ativa e telefone do responsável.
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="field span-2">
              <span className="field-label">Destino da mensagem</span>
              <div className="preset-grid" role="radiogroup" aria-label="Destino da mensagem">
                {TIPOS_DESTINO.map((tipo) => (
                  <button
                    key={tipo}
                    type="button"
                    role="radio"
                    aria-checked={form.destino.tipo === tipo}
                    className={`pill-tab${form.destino.tipo === tipo ? " is-active" : ""}`}
                    onClick={() => escolherDestino(tipo)}
                    disabled={enviando}
                  >
                    {DESTINO_ROTINA_LABELS[tipo]}
                  </button>
                ))}
              </div>
              {form.destino.tipo === "legado" ? (
                <div className="alert alert-warn" style={{ marginTop: 8 }}>
                  <Info size={15} />
                  <div className="alert-body">
                    <div className="alert-title">
                      Destino antigo: sessão <span className="mono">{form.destino.sessionId}</span>, conversa{" "}
                      <span className="mono">{form.destino.chatId}</span>
                    </div>
                    <div>Continua valendo até você escolher um dos destinos acima (o padrão agora é o Número da Máxima).</div>
                  </div>
                </div>
              ) : null}
              {form.destino.tipo === "grupo_da_area" ? (
                <p className="field-hint">
                  Vai para o Grupo de Área que atende a área do agente. Sem grupo para a área, a execução falha e diz o motivo.
                  {destinoAntigo ? <BotaoDestinoAntigo onClick={() => atualizar("destino", destinoAntigo)} /> : null}
                </p>
              ) : null}
              {form.destino.tipo === "grupo" ? (
                <>
                  <select
                    id="rotina-destino-grupo"
                    className="select"
                    aria-label="Grupo que recebe a mensagem"
                    value={form.destino.grupoId}
                    onChange={(event) => atualizar("destino", { tipo: "grupo", grupoId: event.target.value })}
                    disabled={enviando}
                    style={{ marginTop: 8 }}
                  >
                    <option value="">{gruposArea.length === 0 ? "Nenhum Grupo de Área configurado" : "Escolha o grupo…"}</option>
                    {gruposArea.map((grupo) => (
                      <option key={grupo.id} value={grupo.id} disabled={!grupo.ativo}>
                        {grupo.nome}
                        {grupo.unidadeNome ? ` · ${grupo.unidadeNome}` : ""}
                        {grupo.ativo ? "" : " · Max pausado"}
                      </option>
                    ))}
                  </select>
                  <p className="field-hint">
                    Só Grupos de Área configurados e com o Max ativo recebem a mensagem.
                    {destinoAntigo ? <BotaoDestinoAntigo onClick={() => atualizar("destino", destinoAntigo)} /> : null}
                  </p>
                </>
              ) : null}
              {form.destino.tipo === "privado" ? (
                <>
                  <select
                    id="rotina-destino-pessoa"
                    className="select"
                    aria-label="Pessoa que recebe a mensagem"
                    value={form.destino.usuarioId}
                    onChange={(event) => atualizar("destino", { tipo: "privado", usuarioId: event.target.value })}
                    disabled={enviando}
                    style={{ marginTop: 8 }}
                  >
                    <option value="">{pessoas.length === 0 ? "Ninguém com WhatsApp cadastrado" : "Escolha a pessoa…"}</option>
                    {pessoas.map((pessoa) => (
                      <option key={pessoa.id} value={pessoa.id}>
                        {pessoa.nome} · {pessoa.telefone}
                      </option>
                    ))}
                  </select>
                  <p className="field-hint">
                    O Número da Máxima manda a mensagem no privado da pessoa (cadastro ativo com WhatsApp).
                    {destinoAntigo ? <BotaoDestinoAntigo onClick={() => atualizar("destino", destinoAntigo)} /> : null}
                  </p>
                </>
              ) : null}
            </div>
          )}

          {form.tipo === "agente" ? (
            <div className="field span-2">
              <label htmlFor="rotina-payload" className="field-label">
                Payload (JSON, opcional)
              </label>
              <textarea
                id="rotina-payload"
                className="textarea input-mono"
                rows={3}
                value={form.payload}
                onChange={(event) => atualizar("payload", event.target.value)}
                placeholder={'{ "foco": "estoque de núcleo" }'}
                spellCheck={false}
                disabled={enviando}
              />
              <p className="field-hint">Contexto extra entregue ao agente a cada execução. O destino fica no campo acima.</p>
            </div>
          ) : null}
        </div>
        {erroCampo ? <p className="field-error">{erroCampo}</p> : null}
      </form>
    </Modal>
  );
}

function BotaoDestinoAntigo({ onClick }: { onClick: () => void }) {
  return (
    <>
      {" "}
      <button type="button" className="link-btn" onClick={onClick}>
        Voltar ao destino antigo
      </button>
    </>
  );
}
