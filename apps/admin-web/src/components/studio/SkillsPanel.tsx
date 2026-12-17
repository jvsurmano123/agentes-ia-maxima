"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  AlertCircle,
  CheckCircle2,
  FilePlus2,
  FileText,
  GitBranch,
  History,
  Loader2,
  Lock,
  Pencil,
  RefreshCw,
  RotateCcw,
  Trash2,
} from "lucide-react";
import {
  AcaoIrreversivelTipoSchema,
  NIVEL_PERMISSAO_LABELS,
  type AcaoIrreversivelTipo,
  type AgentStatus,
  type EffectiveAgent,
  type NivelPermissao,
  type SkillCatalogEntry,
  type SkillPopFrontmatter,
  type SkillVersionRecord,
  type UpsertSkillRequest,
} from "@maxima/shared-types";
import { ErrorAlert, resumoErro } from "@/components/ErrorAlert";
import { Modal } from "@/components/Modal";
import { useOrg } from "@/components/OrgContext";
import { useToast } from "@/components/Toast";
import { api } from "@/lib/api";
import { FERRAMENTAS_DETERMINISTICAS } from "@/lib/deterministic-tools";
import { ROTULOS_ACAO_IRREVERSIVEL, formatarDataHora } from "@/lib/labels";
import {
  ROTULOS_ORIGEM_SKILL,
  ROTULOS_STATUS_AGENTE,
  diffLinhas,
  frontmatterPadraoSkill,
  guardaExclusaoSkill,
  montarSkillMarkdown,
  proximaVersaoSemantica,
  validarSkillEstruturada,
  validarSkillMarkdownBruto,
} from "@/lib/studio";
import type { ApiErrorInfo } from "@/lib/types";
import { StatusAgenteBadge } from "./StudioBadges";
import { TagInput } from "./TagInput";

type FormatoEditor = "estruturado" | "bruto";

interface EstadoEditor {
  modo: "criar" | "editar";
  skillName: string | null;
  formato: FormatoEditor;
  frontmatter: SkillPopFrontmatter;
  instructions: string;
  markdown: string;
  status: AgentStatus;
  notaVersao: string;
}

interface EstadoHistorico {
  skill: SkillCatalogEntry;
  versoes: SkillVersionRecord[];
  carregando: boolean;
  erro?: string;
  selecionada: number | null;
  mostrarDiff: boolean;
}

const NIVEIS: NivelPermissao[] = [0, 1, 2, 3, 4];
const ACOES = AcaoIrreversivelTipoSchema.options;
const STATUS_VERSAO = ["sandbox", "ativo", "inativo"] as const;

const ROTULOS_CAMPOS_SKILL: Record<string, string> = {
  name: "Nome do POP",
  version: "Versão",
  description: "Descrição",
  instructions: "Corpo Markdown",
  markdown: "SKILL.md",
};

function badgeOrigem(source: SkillCatalogEntry["source"]): string {
  if (source === "organization_override") return "badge is-accent";
  if (source === "custom") return "badge is-green";
  return "badge";
}

export function SkillsPanel({ orgId, agente }: { orgId: string; agente: EffectiveAgent }) {
  const toast = useToast();
  const { source } = useOrg();
  const offline = source !== "live";
  const [skills, setSkills] = useState<SkillCatalogEntry[]>([]);
  const [fallbackReason, setFallbackReason] = useState<string | undefined>(undefined);
  const [carregando, setCarregando] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  const [editor, setEditor] = useState<EstadoEditor | null>(null);
  const [errosEditor, setErrosEditor] = useState<Record<string, string>>({});
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [historico, setHistorico] = useState<EstadoHistorico | null>(null);
  const [erroRestaurar, setErroRestaurar] = useState<ApiErrorInfo | null>(null);
  const [apagando, setApagando] = useState<SkillCatalogEntry | null>(null);
  const [erroApagar, setErroApagar] = useState<ApiErrorInfo | null>(null);

  useEffect(() => {
    let ativo = true;
    setCarregando(true);
    void (async () => {
      const resposta = await api.listarSkills(orgId);
      if (!ativo) return;
      setSkills(resposta.data);
      setFallbackReason(resposta.source === "live" ? undefined : (resposta.fallbackReason ?? "mastra-server indisponível"));
      setCarregando(false);
    })();
    return () => {
      ativo = false;
    };
  }, [orgId, refreshKey]);

  const doAgente = useMemo(() => {
    const proprios = skills.filter((skill) => skill.agentId === agente.id || agente.skillIds.includes(skill.name));
    if (agente.tier === 1) {
      const daEquipe = skills.filter(
        (skill) =>
          !proprios.some((p) => p.name === skill.name) &&
          (skill.directorId === agente.id || agente.subordinateIds.includes(skill.agentId)),
      );
      return [...proprios, ...daEquipe];
    }
    if (agente.tier === 0 && proprios.length === 0) {
      return skills;
    }
    return proprios;
  }, [skills, agente.id, agente.skillIds, agente.tier, agente.subordinateIds]);

  const subtituloSecao =
    agente.tier === 1
      ? "POPs próprios deste Diretor e dos especialistas comandados por ele (SKILL.md). Editar cria uma nova versão imutável nesta Organização."
      : agente.tier === 0
        ? "Catálogo de POPs SKILL.md disponíveis na Organização supervisionados por este agente estrutural."
        : "Procedimentos SKILL.md carregados sob demanda. Editar cria uma nova versão imutável nesta Organização; o canônico do Git permanece intacto.";

  const recarregar = () => setRefreshKey((valor) => valor + 1);

  function abrirCriacao() {
    const frontmatter = frontmatterPadraoSkill(agente);
    const instructions = `# ${agente.nome}\n\n## Objetivo\n\n## Metodologia obrigatória\n1. \n\n## Limites\n- Nunca executar Ação Irreversível sem Aprovação Humana.`;
    setEditor({
      modo: "criar",
      skillName: null,
      formato: "estruturado",
      frontmatter,
      instructions,
      markdown: montarSkillMarkdown(frontmatter, instructions),
      status: "sandbox",
      notaVersao: "",
    });
    setErrosEditor({});
    setErroApi(null);
  }

  function abrirEdicao(skill: SkillCatalogEntry) {
    const frontmatter = { ...skill.frontmatter, version: proximaVersaoSemantica(skill.frontmatter.version) };
    setEditor({
      modo: "editar",
      skillName: skill.name,
      formato: "estruturado",
      frontmatter,
      instructions: skill.instructions,
      markdown: montarSkillMarkdown(frontmatter, skill.instructions),
      status: skill.status,
      notaVersao: "",
    });
    setErrosEditor({});
    setErroApi(null);
  }

  const abrirHistorico = useCallback(
    async (skill: SkillCatalogEntry) => {
      setErroRestaurar(null);
      setHistorico({ skill, versoes: [], carregando: true, selecionada: null, mostrarDiff: true });
      const resposta = await api.listarVersoesSkill(orgId, skill.name);
      const versoes = [...resposta.data].sort((a, b) => b.versao - a.versao);
      setHistorico({
        skill,
        versoes,
        carregando: false,
        erro: resposta.source === "live" ? undefined : (resposta.fallbackReason ?? "mastra-server indisponível"),
        selecionada: versoes[0]?.versao ?? null,
        mostrarDiff: true,
      });
    },
    [orgId],
  );

  function atualizarFrontmatter(patch: Partial<SkillPopFrontmatter>) {
    setEditor((atual) => (atual ? { ...atual, frontmatter: { ...atual.frontmatter, ...patch } } : atual));
  }

  function trocarFormato(formato: FormatoEditor) {
    setEditor((atual) => {
      if (!atual || atual.formato === formato) return atual;
      if (formato === "bruto") {
        return { ...atual, formato, markdown: montarSkillMarkdown(atual.frontmatter, atual.instructions) };
      }
      return { ...atual, formato };
    });
    setErrosEditor({});
  }

  async function salvar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor || salvando) return;
    let corpo: UpsertSkillRequest;
    if (editor.formato === "estruturado") {
      const erros = validarSkillEstruturada(editor.frontmatter, editor.instructions);
      setErrosEditor(erros);
      if (Object.keys(erros).length > 0) return;
      corpo = { frontmatter: editor.frontmatter, instructions: editor.instructions.trim(), status: editor.status };
    } else {
      const erro = validarSkillMarkdownBruto(editor.markdown);
      setErrosEditor(erro ? { markdown: erro } : {});
      if (erro) return;
      corpo = { skillMarkdown: editor.markdown, status: editor.status };
    }
    if (editor.modo === "editar" && editor.notaVersao.trim()) corpo.notaVersao = editor.notaVersao.trim();
    setSalvando(true);
    setErroApi(null);
    const resultado = await api.salvarSkill(orgId, corpo, editor.modo === "editar" ? (editor.skillName ?? undefined) : undefined);
    setSalvando(false);
    if (!resultado.ok) {
      setErroApi(resultado.error);
      toast.error("POP não salvo", resumoErro(resultado.error));
      return;
    }
    toast.success(
      `POP ${resultado.data.skillName} salvo · versão ${resultado.data.versao}`,
      `${ROTULOS_STATUS_AGENTE[resultado.data.status]} · o agente já carrega a nova versão.`,
    );
    setEditor(null);
    recarregar();
  }

  async function restaurar(versao: SkillVersionRecord) {
    if (!historico || salvando) return;
    setSalvando(true);
    setErroRestaurar(null);
    const resultado = await api.atualizarSkill(orgId, historico.skill.name, {
      frontmatter: { ...versao.frontmatter, version: proximaVersaoSemantica(historico.skill.frontmatter.version) },
      instructions: versao.instructions,
      status: versao.status,
      notaVersao: `Restauração da versão ${versao.versao}`,
    });
    setSalvando(false);
    if (!resultado.ok) {
      setErroRestaurar(resultado.error);
      toast.error("Versão não restaurada", resumoErro(resultado.error));
      return;
    }
    toast.success(`Versão ${versao.versao} restaurada`, `Gravada como nova versão ${resultado.data.versao}.`);
    recarregar();
    void abrirHistorico({ ...historico.skill });
  }

  async function confirmarExclusao() {
    if (!apagando || salvando) return;
    setSalvando(true);
    setErroApagar(null);
    const resultado = await api.apagarSkill(orgId, apagando.name);
    setSalvando(false);
    if (!resultado.ok) {
      setErroApagar(resultado.error);
      return;
    }
    toast.success(
      `POP ${resultado.data.skillName} apagado`,
      `${resultado.data.versoesAfetadas} versão(ões) removida(s).${
        apagando.source === "organization_override" ? " O POP canônico do Git volta a valer." : ""
      }`,
    );
    setApagando(null);
    recarregar();
  }

  const errosLista = Object.entries(errosEditor);

  return (
    <div className="inspector-body">
      {editor ? (
        <form className="block" onSubmit={salvar} aria-label="Editor de POP">
          <div className="block-head">
            <div className="grow">
              <h3 className="block-title">
                {editor.modo === "criar" ? "Novo POP" : (
                  <>
                    Editar POP · <span className="id-mono">{editor.skillName}</span>
                  </>
                )}
              </h3>
              <p className="block-desc">
                {editor.modo === "editar"
                  ? "Salvar cria uma nova versão imutável nesta Organização; o histórico anterior é preservado."
                  : `Vinculado a ${agente.id}. Validado pelo sop-engine antes de persistir.`}
              </p>
            </div>
            <div className="pill-tabs" role="radiogroup" aria-label="Formato do editor">
              {(
                [
                  ["estruturado", "Frontmatter + Markdown"],
                  ["bruto", "SKILL.md bruto"],
                ] as const
              ).map(([id, rotulo]) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={editor.formato === id}
                  className={`pill-tab${editor.formato === id ? " is-active" : ""}`}
                  onClick={() => trocarFormato(id)}
                >
                  {rotulo}
                </button>
              ))}
            </div>
          </div>

          <div className="card card-pad form-stack">
            {editor.formato === "estruturado" ? (
              <>
                <div className="form-grid">
                  <div className="field">
                    <label className="field-label" htmlFor="skill-name">
                      Nome do POP
                    </label>
                    <input
                      id="skill-name"
                      className={`input input-mono${errosEditor.name ? " is-invalid" : ""}`}
                      value={editor.frontmatter.name}
                      onChange={(event) => atualizarFrontmatter({ name: event.target.value.toLowerCase() })}
                      disabled={editor.modo === "editar"}
                    />
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="skill-version">
                      Versão semântica
                    </label>
                    <input
                      id="skill-version"
                      className={`input input-mono${errosEditor.version ? " is-invalid" : ""}`}
                      value={editor.frontmatter.version}
                      onChange={(event) => atualizarFrontmatter({ version: event.target.value })}
                    />
                  </div>
                  <div className="field span-2">
                    <label className="field-label" htmlFor="skill-description">
                      Descrição
                    </label>
                    <input
                      id="skill-description"
                      className={`input${errosEditor.description ? " is-invalid" : ""}`}
                      value={editor.frontmatter.description}
                      placeholder="Quando este procedimento deve ser carregado"
                      onChange={(event) => atualizarFrontmatter({ description: event.target.value })}
                    />
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="skill-nivel">
                      Nível de Permissão mínimo
                    </label>
                    <select
                      id="skill-nivel"
                      className="select"
                      value={editor.frontmatter.minNivelPermissao}
                      onChange={(event) =>
                        atualizarFrontmatter({ minNivelPermissao: Number(event.target.value) as NivelPermissao })
                      }
                    >
                      {NIVEIS.map((nivel) => (
                        <option key={nivel} value={nivel}>
                          {NIVEL_PERMISSAO_LABELS[nivel]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="skill-acao">
                      Ação irreversível
                    </label>
                    <select
                      id="skill-acao"
                      className="select"
                      value={editor.frontmatter.irreversibleAction ?? ""}
                      onChange={(event) =>
                        atualizarFrontmatter({
                          irreversibleAction: (event.target.value || null) as AcaoIrreversivelTipo | null,
                          ...(event.target.value ? { requiresHitl: true } : {}),
                        })
                      }
                    >
                      <option value="">Nenhuma</option>
                      {ACOES.map((acao) => (
                        <option key={acao} value={acao}>
                          {ROTULOS_ACAO_IRREVERSIVEL[acao]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="skill-status">
                      Status da versão
                    </label>
                    <select
                      id="skill-status"
                      className="select"
                      value={editor.status}
                      onChange={(event) => setEditor({ ...editor, status: event.target.value as AgentStatus })}
                    >
                      {STATUS_VERSAO.map((status) => (
                        <option key={status} value={status}>
                          {ROTULOS_STATUS_AGENTE[status]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <span className="field-label">Salvaguardas</span>
                    <div className="row" style={{ gap: 14, minHeight: 32 }}>
                      <span className="row" style={{ gap: 6 }}>
                        <button
                          type="button"
                          role="switch"
                          className="toggle"
                          aria-checked={editor.frontmatter.requiresCrossModelAudit}
                          aria-label="Exige Auditoria Cross-Model"
                          onClick={() =>
                            atualizarFrontmatter({ requiresCrossModelAudit: !editor.frontmatter.requiresCrossModelAudit })
                          }
                        />
                        <span className="text-sm text-2">Cross-Model</span>
                      </span>
                      <span className="row" style={{ gap: 6 }}>
                        <button
                          type="button"
                          role="switch"
                          className="toggle"
                          aria-checked={editor.frontmatter.requiresHitl}
                          aria-label="Exige Aprovação Humana"
                          onClick={() => atualizarFrontmatter({ requiresHitl: !editor.frontmatter.requiresHitl })}
                        />
                        <span className="text-sm text-2">Aprovação Humana</span>
                      </span>
                    </div>
                  </div>
                  <div className="field span-2">
                    <label className="field-label" htmlFor="skill-triggers">
                      Gatilhos
                    </label>
                    <TagInput
                      id="skill-triggers"
                      value={editor.frontmatter.triggers}
                      onChange={(triggers) => atualizarFrontmatter({ triggers })}
                      placeholder="ex.: GMD, pesagem — Enter para adicionar"
                    />
                  </div>
                  <div className="field span-2">
                    <span className="field-label">Ferramentas determinísticas obrigatórias</span>
                    <div className="row-wrap">
                      {FERRAMENTAS_DETERMINISTICAS.map((ferramenta) => {
                        const marcada = editor.frontmatter.requiredDeterministicTools.includes(ferramenta.id);
                        return (
                          <button
                            type="button"
                            key={ferramenta.id}
                            className={`pill-tab${marcada ? " is-active" : ""}`}
                            style={{ height: 24, fontSize: 12 }}
                            aria-pressed={marcada}
                            title={ferramenta.rotulo}
                            onClick={() =>
                              atualizarFrontmatter({
                                requiredDeterministicTools: marcada
                                  ? editor.frontmatter.requiredDeterministicTools.filter((id) => id !== ferramenta.id)
                                  : [...editor.frontmatter.requiredDeterministicTools, ferramenta.id],
                              })
                            }
                          >
                            {marcada ? <CheckCircle2 size={11} /> : null}
                            <span className="id-mono">{ferramenta.id}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="field span-2">
                    <label className="field-label" htmlFor="skill-capacidades">
                      Capacidades externas exigidas
                    </label>
                    <TagInput
                      id="skill-capacidades"
                      value={editor.frontmatter.requiredExternalCapabilities}
                      onChange={(requiredExternalCapabilities) => atualizarFrontmatter({ requiredExternalCapabilities })}
                      placeholder="ex.: central_maxima_precos"
                    />
                  </div>
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="skill-instructions">
                    Corpo do POP (Markdown)
                  </label>
                  <textarea
                    id="skill-instructions"
                    className={`textarea is-doc input-mono${errosEditor.instructions ? " is-invalid" : ""}`}
                    rows={14}
                    spellCheck={false}
                    value={editor.instructions}
                    onChange={(event) => setEditor({ ...editor, instructions: event.target.value })}
                  />
                </div>
              </>
            ) : (
              <>
                <div className="field">
                  <label className="field-label" htmlFor="skill-markdown">
                    SKILL.md completo (frontmatter YAML + Markdown)
                  </label>
                  <textarea
                    id="skill-markdown"
                    className={`textarea is-doc input-mono${errosEditor.markdown ? " is-invalid" : ""}`}
                    rows={22}
                    spellCheck={false}
                    value={editor.markdown}
                    onChange={(event) => setEditor({ ...editor, markdown: event.target.value })}
                  />
                  <p className="field-hint">Validado por validateSkillPopDocument (@maxima/sop-engine) no servidor.</p>
                </div>
                <div className="field" style={{ maxWidth: 240 }}>
                  <label className="field-label" htmlFor="skill-status-bruto">
                    Status da versão
                  </label>
                  <select
                    id="skill-status-bruto"
                    className="select"
                    value={editor.status}
                    onChange={(event) => setEditor({ ...editor, status: event.target.value as AgentStatus })}
                  >
                    {STATUS_VERSAO.map((status) => (
                      <option key={status} value={status}>
                        {ROTULOS_STATUS_AGENTE[status]}
                      </option>
                    ))}
                  </select>
                </div>
              </>
            )}

            {editor.modo === "editar" ? (
              <div className="field">
                <label className="field-label" htmlFor="skill-nota">
                  Nota da versão <span className="text-3">· opcional</span>
                </label>
                <input
                  id="skill-nota"
                  className="input"
                  maxLength={500}
                  value={editor.notaVersao}
                  onChange={(event) => setEditor({ ...editor, notaVersao: event.target.value })}
                  placeholder="ex.: Ajuste da margem mínima após reunião comercial."
                />
              </div>
            ) : null}

            {errosLista.length > 0 ? (
              <div className="validation" role="alert" aria-label="Validação do POP">
                {errosLista.map(([campo, mensagem]) => (
                  <div key={campo} className="validation-item text-red">
                    <AlertCircle size={13} />
                    <span>
                      <strong>{ROTULOS_CAMPOS_SKILL[campo] ?? campo}:</strong> {mensagem}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
            {editor.status === "ativo" ? (
              <div className="lock-note">
                <Lock size={13} />
                <span>Publicar a versão como Ativa exige ator com Nível de Permissão 4 na Organização.</span>
              </div>
            ) : null}
            {erroApi ? <ErrorAlert erro={erroApi} titulo="O sop-engine recusou o POP" /> : null}

            <div className="row" style={{ justifyContent: "flex-end" }}>
              <button type="button" className="btn btn-ghost" onClick={() => setEditor(null)} disabled={salvando}>
                Cancelar
              </button>
              <button type="submit" className="btn btn-primary" disabled={salvando || offline}>
                {salvando ? <Loader2 size={14} className="spin" /> : <CheckCircle2 size={14} />}
                {editor.modo === "criar" ? "Criar POP" : "Salvar nova versão"}
              </button>
            </div>
          </div>
        </form>
      ) : null}

      <section className="block">
        <div className="block-head">
          <div className="grow">
            <h3 className="block-title">
              {agente.tier === 1 ? "POPs do Diretor e equipe" : agente.tier === 0 ? "POPs da Organização" : "POPs do agente"} ·{" "}
              {doAgente.length}
            </h3>
            <p className="block-desc">{subtituloSecao}</p>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={recarregar}
            disabled={carregando}
            aria-label="Recarregar POPs"
            title="Recarregar"
          >
            <RefreshCw size={14} className={carregando ? "spin" : undefined} />
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={abrirCriacao}
            disabled={offline || editor !== null}
          >
            <FilePlus2 size={13} /> Novo POP
          </button>
        </div>

        {fallbackReason ? (
          <div className="alert alert-warn" style={{ marginBottom: 10 }}>
            <AlertCircle size={13} />
            <div className="alert-body">POPs indisponíveis ao vivo: {fallbackReason}</div>
          </div>
        ) : null}

        {carregando && doAgente.length === 0 ? (
          <div className="card">
            {[0, 1, 2].map((i) => (
              <div key={i} className="pop-row">
                <div className="skeleton" style={{ height: 14, width: `${50 - i * 8}%` }} />
              </div>
            ))}
          </div>
        ) : doAgente.length === 0 ? (
          <div className="card">
            <div className="empty">
              <FileText size={20} />
              <span className="empty-title">Nenhum POP vinculado</span>
              <span>Crie o primeiro SKILL.md com a metodologia deste agente.</span>
            </div>
          </div>
        ) : (
          <div className="card" role="list" aria-label="POPs do agente">
            {doAgente.map((skill) => {
              const guarda = guardaExclusaoSkill(skill);
              const selecionado = editor?.skillName === skill.name;
              return (
                <div
                  key={skill.name}
                  role="listitem"
                  className={`pop-row list-row-host${selecionado ? " is-selected" : ""}`}
                  onClick={() => (offline ? undefined : abrirEdicao(skill))}
                  data-testid={`pop-${skill.name}`}
                >
                  <FileText size={15} className="text-3" style={{ flex: "0 0 auto" }} />
                  <div className="grow">
                    <div className="row" style={{ gap: 8 }}>
                      <span className="id-mono text-1 truncate" style={{ fontSize: 12.5 }}>
                        {skill.name}
                      </span>
                      <span className="text-3 text-xs">v{skill.version}</span>
                      {skill.agentId !== agente.id ? (
                        <span className="badge id-mono" title="Especialista executor deste POP">
                          {skill.agentId}
                        </span>
                      ) : null}
                      {skill.frontmatter.requiresHitl ? (
                        <span className="badge is-amber" title="Exige Aprovação Humana">
                          <Lock size={10} /> HITL
                        </span>
                      ) : null}
                    </div>
                    <div className="text-2 text-sm truncate" style={{ marginTop: 2 }}>
                      {skill.description}
                    </div>
                  </div>
                  <span className={badgeOrigem(skill.source)}>
                    {skill.source === "canonical_git" ? <GitBranch size={10} /> : null}
                    {ROTULOS_ORIGEM_SKILL[skill.source]}
                  </span>
                  <StatusAgenteBadge status={skill.status} />
                  <span className="text-3 text-xs" style={{ width: 110, textAlign: "right", whiteSpace: "nowrap" }}>
                    {skill.atualizadoEm ? formatarDataHora(skill.atualizadoEm) : "Somente Git"}
                  </span>
                  <span className="row" style={{ gap: 2 }} onClick={(event) => event.stopPropagation()}>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => abrirEdicao(skill)}
                      disabled={offline}
                      aria-label={`Editar ${skill.name}`}
                      title={skill.source === "canonical_git" ? "Criar override" : "Editar (nova versão)"}
                    >
                      <Pencil size={13} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => void abrirHistorico(skill)}
                      aria-label={`Histórico de versões de ${skill.name}`}
                      title="Histórico de versões"
                    >
                      <History size={13} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn is-danger"
                      onClick={() => {
                        setErroApagar(null);
                        setApagando(skill);
                      }}
                      disabled={!guarda.permitido || offline}
                      aria-label={`Apagar ${skill.name}`}
                      title={guarda.motivo}
                    >
                      <Trash2 size={13} />
                    </button>
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <HistoricoModal
        historico={historico}
        salvando={salvando}
        offline={offline}
        erro={erroRestaurar}
        onFechar={() => setHistorico(null)}
        onSelecionar={(versao) => setHistorico((atual) => (atual ? { ...atual, selecionada: versao } : atual))}
        onAlternarDiff={() => setHistorico((atual) => (atual ? { ...atual, mostrarDiff: !atual.mostrarDiff } : atual))}
        onRestaurar={(versao) => void restaurar(versao)}
      />

      <Modal
        open={apagando !== null}
        onClose={() => (salvando ? undefined : setApagando(null))}
        size="sm"
        title={`Apagar POP ${apagando?.name ?? ""}?`}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setApagando(null)} disabled={salvando}>
              Cancelar
            </button>
            <button type="button" className="btn btn-danger" onClick={() => void confirmarExclusao()} disabled={salvando}>
              {salvando ? <Loader2 size={14} className="spin" /> : <Trash2 size={14} />} Apagar POP
            </button>
          </>
        }
      >
        <div className="stack">
          <p className="text-2" style={{ margin: 0 }}>
            {apagando ? guardaExclusaoSkill(apagando).motivo : null} O agente deixa de carregar estas versões
            imediatamente; a ação fica no log de auditoria.
          </p>
          {erroApagar ? <ErrorAlert erro={erroApagar} titulo="Exclusão recusada" /> : null}
        </div>
      </Modal>
    </div>
  );
}

function HistoricoModal({
  historico,
  salvando,
  offline,
  erro,
  onFechar,
  onSelecionar,
  onAlternarDiff,
  onRestaurar,
}: {
  historico: EstadoHistorico | null;
  salvando: boolean;
  offline: boolean;
  erro: ApiErrorInfo | null;
  onFechar: () => void;
  onSelecionar: (versao: number) => void;
  onAlternarDiff: () => void;
  onRestaurar: (versao: SkillVersionRecord) => void;
}) {
  const selecionada = historico?.versoes.find((versao) => versao.versao === historico.selecionada) ?? null;
  const indice = historico && selecionada ? historico.versoes.indexOf(selecionada) : -1;
  const anterior = historico && indice >= 0 ? (historico.versoes[indice + 1] ?? null) : null;
  const ehAtual = indice === 0;

  const documento = selecionada
    ? montarSkillMarkdown(selecionada.frontmatter, selecionada.instructions)
    : historico
      ? montarSkillMarkdown(historico.skill.frontmatter, historico.skill.instructions)
      : "";
  const linhas = useMemo(() => {
    if (!historico?.mostrarDiff || !selecionada || !anterior) return null;
    return diffLinhas(montarSkillMarkdown(anterior.frontmatter, anterior.instructions), documento);
  }, [historico?.mostrarDiff, selecionada, anterior, documento]);
  const adicionadas = linhas?.filter((linha) => linha.tipo === "add").length ?? 0;
  const removidas = linhas?.filter((linha) => linha.tipo === "del").length ?? 0;

  return (
    <Modal
      open={historico !== null}
      onClose={onFechar}
      size="xl"
      bare
      title={
        <>
          Histórico de versões · <span className="id-mono">{historico?.skill.name}</span>
        </>
      }
      subtitle="Snapshots imutáveis desta Organização. O canônico do Git não aparece aqui."
    >
      {historico ? (
        <div className="vh">
          <div className="vh-doc">
            <div className="row" style={{ marginBottom: 14, gap: 8 }}>
              {selecionada ? (
                <span className="vh-stamp">
                  Versão {selecionada.versao} · v{selecionada.frontmatter.version}
                </span>
              ) : (
                <span className="vh-stamp">Versão efetiva</span>
              )}
              {linhas ? (
                <span className="text-sm text-2">
                  <span className="text-green">+{adicionadas}</span> <span className="text-red">−{removidas}</span> linhas
                  vs. versão {anterior?.versao}
                </span>
              ) : null}
              <span className="grow" />
              {anterior ? (
                <label className="row text-sm text-2" style={{ gap: 6 }}>
                  <button
                    type="button"
                    role="switch"
                    className="toggle"
                    aria-checked={historico.mostrarDiff}
                    aria-label="Destacar alterações"
                    onClick={onAlternarDiff}
                  />
                  Destacar alterações
                </label>
              ) : null}
            </div>
            {erro ? (
              <div style={{ marginBottom: 12 }}>
                <ErrorAlert erro={erro} titulo="Restauração recusada" />
              </div>
            ) : null}
            {historico.carregando ? (
              <div className="stack">
                {[70, 90, 55, 80].map((largura) => (
                  <div key={largura} className="skeleton" style={{ height: 14, width: `${largura}%` }} />
                ))}
              </div>
            ) : linhas ? (
              <pre className="doc id-mono" style={{ margin: 0, fontSize: 12.5, whiteSpace: "pre-wrap" }}>
                {linhas.map((linha, i) => (
                  <span
                    key={i}
                    className={`diff-line${linha.tipo === "add" ? " is-add" : linha.tipo === "del" ? " is-del" : ""}`}
                  >
                    {linha.texto || " "}
                  </span>
                ))}
              </pre>
            ) : (
              <pre className="doc id-mono" style={{ margin: 0, fontSize: 12.5, whiteSpace: "pre-wrap" }}>
                {documento}
              </pre>
            )}
          </div>
          <div className="vh-side">
            <div className="vh-list" role="listbox" aria-label="Versões do POP">
              <div className="vh-bucket">Versões da Organização</div>
              {historico.carregando ? (
                <div className="loading-row">
                  <Loader2 size={13} className="spin" /> Carregando versões…
                </div>
              ) : historico.erro ? (
                <div className="lock-note" style={{ margin: "0 6px" }}>
                  <AlertCircle size={13} />
                  <span>Histórico indisponível: {historico.erro}</span>
                </div>
              ) : historico.versoes.length === 0 ? (
                <div className="lock-note" style={{ margin: "0 6px" }}>
                  <GitBranch size={13} />
                  <span>Sem versões na Organização — este POP vem apenas do Git (sops/…/SKILL.md).</span>
                </div>
              ) : (
                historico.versoes.map((versao, i) => (
                  <button
                    key={versao.id}
                    type="button"
                    role="option"
                    aria-selected={historico.selecionada === versao.versao}
                    className={`vh-item${historico.selecionada === versao.versao ? " is-selected" : ""}`}
                    onClick={() => onSelecionar(versao.versao)}
                  >
                    <span className="vh-item-date">
                      Versão {versao.versao}
                      <span className="text-2">· v{versao.frontmatter.version}</span>
                      {i === 0 ? <span className="badge is-accent">Atual</span> : null}
                    </span>
                    <span className="vh-item-meta">
                      <StatusAgenteBadge status={versao.status} />
                      <span className="truncate">
                        {formatarDataHora(versao.criadoEm)}
                        {versao.criadoPor ? ` · ${versao.criadoPor}` : ""}
                      </span>
                    </span>
                    {versao.notaVersao ? (
                      <span className="vh-item-meta text-3 truncate" style={{ display: "block" }}>
                        {versao.notaVersao}
                      </span>
                    ) : null}
                  </button>
                ))
              )}
            </div>
            <div className="vh-foot">
              <button type="button" className="btn" onClick={onFechar}>
                Fechar
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!selecionada || ehAtual || salvando || offline}
                title={ehAtual ? "Esta já é a versão atual" : "Grava esta versão como uma nova versão"}
                onClick={() => (selecionada ? onRestaurar(selecionada) : undefined)}
              >
                {salvando ? <Loader2 size={13} className="spin" /> : <RotateCcw size={13} />} Restaurar versão
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}
