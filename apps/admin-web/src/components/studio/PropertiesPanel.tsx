"use client";

import { useState, type ReactNode } from "react";
import { AlertTriangle, ChevronDown, Copy, Lock, Trash2 } from "lucide-react";
import {
  NIVEL_PERMISSAO_LABELS,
  STUDIO_MODEL_OPTIONS,
  type AgentFront,
  type AgentStatus,
  type CampoAjustavel,
  type EffectiveAgent,
  type Equipe,
  type NivelPermissao,
} from "@maxima/shared-types";
import { FERRAMENTAS_DETERMINISTICAS } from "@/lib/deterministic-tools";
import { frentesDaEquipe } from "@/lib/equipes";
import { ROTULOS_FRONT, ROTULOS_TIER, formatarDataHora } from "@/lib/labels";
import {
  ROTULOS_CAMPOS_AGENTE,
  ROTULOS_STATUS_AGENTE,
  avisoCrossModel,
  familiaModelo,
  guardaExclusaoAgente,
  rotuloOcultar,
  type AgenteRascunho,
} from "@/lib/studio";
import { MarcaAjuste } from "./HerancaControles";
import { HerancaBadge, OrigemAgenteBadge, StatusDot } from "./StudioBadges";
import { TagInput } from "./TagInput";

const NIVEIS: NivelPermissao[] = [0, 1, 2, 3, 4];
const STATUS: AgentStatus[] = ["ativo", "sandbox", "inativo"];
const FRENTES: AgentFront[] = ["interna", "cliente", "ponte_b2b"];

/** Frentes do seletor: as da equipe (ADR-0012), mantendo visível a atual se vier de fora dela. */
function opcoesFrente(equipe: Equipe | undefined, atual: AgentFront): AgentFront[] {
  const lista: AgentFront[] = equipe ? frentesDaEquipe(equipe) : FRENTES;
  return lista.includes(atual) ? lista : [atual, ...lista];
}

/** Texto do "Ocultar" na danger zone: o que some e para quem. */
const DESC_OCULTAR: Record<Equipe, string> = {
  maxima: "Herdado do repositório: some só da Máxima.",
  modelo_fazenda: "Some do Modelo e de todas as fazendas.",
  fazenda: "Herdado do Modelo: some só desta fazenda.",
};

const DESC_CLONAR: Record<Equipe, string> = {
  maxima: "Cópia customizada na Máxima, em Sandbox.",
  modelo_fazenda: "Cópia no Modelo Fazenda, em Sandbox.",
  fazenda: "Cópia exclusiva desta fazenda, em Sandbox.",
};

function opcoesModelo(atual: string) {
  const lista: Array<{ id: string; label: string; family: string }> = STUDIO_MODEL_OPTIONS.map((opcao) => ({
    id: opcao.id,
    label: opcao.label,
    family: opcao.family,
  }));
  if (atual && !lista.some((opcao) => opcao.id === atual)) {
    lista.unshift({ id: atual, label: atual, family: familiaModelo(atual) });
  }
  return lista;
}

const ROTULO_FAMILIA: Record<string, string> = { anthropic: "Anthropic", google: "Google", openai: "OpenAI" };

function SelectModelo({
  id,
  valor,
  onChange,
  disabled,
  vazio,
}: {
  id: string;
  valor: string;
  onChange: (valor: string) => void;
  disabled?: boolean;
  vazio?: string;
}) {
  const opcoes = opcoesModelo(valor);
  const familias = [...new Set(opcoes.map((opcao) => opcao.family))];
  return (
    <select id={id} className="prop-select" value={valor} onChange={(event) => onChange(event.target.value)} disabled={disabled}>
      {vazio !== undefined ? <option value="">{vazio}</option> : null}
      {familias.map((familia) => (
        <optgroup key={familia} label={ROTULO_FAMILIA[familia] ?? familia}>
          {opcoes
            .filter((opcao) => opcao.family === familia)
            .map((opcao) => (
              <option key={opcao.id} value={opcao.id}>
                {opcao.label}
              </option>
            ))}
        </optgroup>
      ))}
    </select>
  );
}

function Secao({
  titulo,
  children,
  inicialAberta = true,
  extra,
}: {
  titulo: string;
  children: ReactNode;
  inicialAberta?: boolean;
  /** Ao lado do título, fora do botão de abrir/fechar (ex.: marca de ajuste). */
  extra?: ReactNode;
}) {
  const [aberta, setAberta] = useState(inicialAberta);
  const botao = (
    <button
      type="button"
      className="aside-title"
      style={{ border: 0, background: "transparent", width: "100%" }}
      aria-expanded={aberta}
      onClick={() => setAberta((valor) => !valor)}
    >
      {titulo}
      <ChevronDown size={12} style={{ transform: aberta ? undefined : "rotate(-90deg)", transition: "transform .12s" }} />
    </button>
  );
  return (
    <section className="aside-section">
      {extra ? (
        <div className="aside-title-row">
          {botao}
          {extra}
        </div>
      ) : (
        botao
      )}
      {aberta ? children : null}
    </section>
  );
}

export function PropertiesPanel({
  agente,
  rascunho,
  agentes,
  onChange,
  onClonar,
  onApagar,
  desabilitado,
  equipe,
  onVoltarCampo,
  onVoltarStatus,
  voltando,
}: {
  agente: EffectiveAgent;
  rascunho: AgenteRascunho;
  agentes: readonly EffectiveAgent[];
  onChange: (parcial: Partial<AgenteRascunho>) => void;
  onClonar: () => void;
  onApagar: () => void;
  /** Backend offline: nada pode ser alterado. */
  desabilitado: boolean;
  /** Equipe da camada (ADR-0012): frentes permitidas, selos e "Voltar ao Modelo/Padrão". */
  equipe?: Equipe;
  onVoltarCampo?: (campo: CampoAjustavel) => void;
  onVoltarStatus?: () => void;
  /** Parte sendo desfeita (`campo:<nome>` ou `status`). */
  voltando?: string | null;
}) {
  const estrutural = agente.isStructural;
  const travado = estrutural || desabilitado;
  const diretores = agentes.filter((item) => item.tier === 1 && item.id !== agente.id);
  const subordinados = agentes.filter((item) => item.parentDirectorId === agente.id).length;
  const guarda = guardaExclusaoAgente(agente, subordinados, equipe);
  const heranca = agente.heranca;
  const frentes = opcoesFrente(equipe, rascunho.front);

  /** Marca "ajustado nesta camada" + Voltar ao Modelo/Padrão do campo. */
  function marcaCampo(campo: CampoAjustavel) {
    if (!equipe || !heranca) return null;
    return (
      <MarcaAjuste
        ajustado={heranca.camposAjustados.includes(campo)}
        equipe={equipe}
        parte={ROTULOS_CAMPOS_AGENTE[campo] ?? campo}
        onVoltar={onVoltarCampo ? () => onVoltarCampo(campo) : undefined}
        desabilitado={desabilitado}
        voltando={voltando === `campo:${campo}`}
      />
    );
  }

  const marcaStatus =
    equipe && heranca ? (
      <MarcaAjuste
        ajustado={heranca.statusAjustado}
        equipe={equipe}
        parte="Status"
        onVoltar={onVoltarStatus}
        desabilitado={desabilitado}
        voltando={voltando === "status"}
      />
    ) : null;
  const aviso = avisoCrossModel({
    agentId: agente.id,
    defaultModel: rascunho.defaultModel,
    auditorModel: rascunho.auditorModel,
    requiresCrossModelAudit: rascunho.requiresCrossModelAudit,
    agentes,
  });

  function alternarFerramenta(toolId: string) {
    const atual = rascunho.deterministicToolIds;
    onChange({
      deterministicToolIds: atual.includes(toolId) ? atual.filter((id) => id !== toolId) : [...atual, toolId],
    });
  }

  return (
    <aside className="split-aside" aria-label="Propriedades do agente">
      <Secao titulo="Propriedades">
        <div className="prop-row">
          <span className="prop-label">
            <label htmlFor="prop-status">Status</label>
            {marcaStatus}
          </span>
          <div className="prop-value">
            <StatusDot status={rascunho.status} />
            <select
              id="prop-status"
              className="prop-select"
              style={{ marginLeft: -4 }}
              value={rascunho.status}
              disabled={travado}
              onChange={(event) => onChange({ status: event.target.value as AgentStatus })}
            >
              {STATUS.map((status) => (
                <option key={status} value={status}>
                  {ROTULOS_STATUS_AGENTE[status]}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="prop-row">
          <span className="prop-label">Nível</span>
          <span className="prop-static">{ROTULOS_TIER[agente.tier]}</span>
        </div>
        <div className="prop-row">
          <span className="prop-label">
            <label htmlFor="prop-diretor">Diretor pai</label>
            {marcaCampo("parentDirectorId")}
          </span>
          {agente.tier === 2 ? (
            <select
              id="prop-diretor"
              className="prop-select"
              value={rascunho.parentDirectorId ?? ""}
              disabled={travado}
              onChange={(event) => onChange({ parentDirectorId: event.target.value || null })}
            >
              <option value="">Sem Diretor</option>
              {diretores.map((diretor) => (
                <option key={diretor.id} value={diretor.id}>
                  {diretor.nome}
                </option>
              ))}
            </select>
          ) : (
            <span className="prop-static text-3">{agente.tier === 1 ? "— (Diretor)" : "— (Estrutural)"}</span>
          )}
        </div>
        <div className="prop-row">
          <span className="prop-label">
            <label htmlFor="prop-frente">Frente</label>
            {marcaCampo("front")}
          </span>
          {estrutural ? (
            <span className="prop-static">{ROTULOS_FRONT[agente.front]}</span>
          ) : (
            <select
              id="prop-frente"
              className="prop-select"
              value={rascunho.front}
              disabled={travado}
              onChange={(event) => onChange({ front: event.target.value as AgentFront })}
            >
              {frentes.map((frente) => (
                <option key={frente} value={frente}>
                  {ROTULOS_FRONT[frente]}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="prop-row">
          <span className="prop-label">
            <label htmlFor="prop-nivel">Nível mínimo</label>
            {marcaCampo("minNivelPermissao")}
          </span>
          <select
            id="prop-nivel"
            className="prop-select"
            value={rascunho.minNivelPermissao}
            disabled={travado}
            onChange={(event) => onChange({ minNivelPermissao: Number(event.target.value) as NivelPermissao })}
          >
            {NIVEIS.map((nivel) => (
              <option key={nivel} value={nivel}>
                {NIVEL_PERMISSAO_LABELS[nivel]}
              </option>
            ))}
          </select>
        </div>
        <div className="prop-row">
          <span className="prop-label">Origem</span>
          <span className="prop-static">
            {heranca && equipe ? <HerancaBadge heranca={heranca} equipe={equipe} /> : <OrigemAgenteBadge source={agente.source} />}
          </span>
        </div>
        <div className="prop-row">
          <span className="prop-label">Atualizado</span>
          <span className="prop-static text-2">
            {agente.atualizadoEm ? formatarDataHora(agente.atualizadoEm) : "Template do Git"}
          </span>
        </div>
      </Secao>

      <Secao titulo="Modelos">
        <div className="prop-row">
          <span className="prop-label">
            <label htmlFor="prop-modelo">Modelo executor</label>
            {marcaCampo("defaultModel")}
          </span>
          <SelectModelo
            id="prop-modelo"
            valor={rascunho.defaultModel}
            disabled={desabilitado}
            onChange={(defaultModel) => onChange({ defaultModel })}
          />
        </div>
        <div className="prop-row">
          <span className="prop-label">
            <label htmlFor="prop-cross">Auditoria cross-model</label>
            {marcaCampo("requiresCrossModelAudit")}
          </span>
          <div className="prop-value" style={{ paddingLeft: 8 }}>
            <button
              id="prop-cross"
              type="button"
              role="switch"
              className="toggle"
              aria-checked={rascunho.requiresCrossModelAudit}
              disabled={travado}
              onClick={() => onChange({ requiresCrossModelAudit: !rascunho.requiresCrossModelAudit })}
            />
          </div>
        </div>
        {rascunho.requiresCrossModelAudit ? (
          <div className="prop-row">
            <span className="prop-label">
              <label htmlFor="prop-auditor">Modelo auditor</label>
              {marcaCampo("auditorModel")}
            </span>
            <SelectModelo
              id="prop-auditor"
              valor={rascunho.auditorModel}
              vazio="Auditor efetivo"
              disabled={travado}
              onChange={(auditorModel) => onChange({ auditorModel })}
            />
          </div>
        ) : null}
        <div className="prop-row">
          <span className="prop-label">
            <label htmlFor="prop-irrev">Ação irreversível</label>
            {marcaCampo("hasIrreversibleActions")}
          </span>
          <div className="prop-value" style={{ paddingLeft: 8 }}>
            <button
              id="prop-irrev"
              type="button"
              role="switch"
              className="toggle"
              aria-checked={rascunho.hasIrreversibleActions}
              disabled={travado}
              onClick={() => onChange({ hasIrreversibleActions: !rascunho.hasIrreversibleActions })}
            />
            <span className="text-3 text-sm" style={{ whiteSpace: "nowrap" }}>exige HITL</span>
          </div>
        </div>
        {aviso ? (
          <div className="alert alert-warn" style={{ margin: "6px 6px 0" }}>
            <AlertTriangle size={13} />
            <div className="alert-body">{aviso}</div>
          </div>
        ) : null}
      </Secao>

      <Secao
        titulo={`Ferramentas determinísticas · ${rascunho.deterministicToolIds.length}`}
        extra={marcaCampo("deterministicToolIds")}
      >
        <div className="checklist" style={{ padding: "0 2px" }}>
          {FERRAMENTAS_DETERMINISTICAS.map((ferramenta) => (
            <label key={ferramenta.id} className={`check${travado ? " is-disabled" : ""}`} title={ferramenta.id}>
              <input
                type="checkbox"
                checked={rascunho.deterministicToolIds.includes(ferramenta.id)}
                disabled={travado}
                onChange={() => alternarFerramenta(ferramenta.id)}
              />
              <span className="grow truncate">{ferramenta.rotulo}</span>
              <span className="text-3 text-xs">{ferramenta.grupo}</span>
            </label>
          ))}
        </div>
      </Secao>

      <Secao titulo="Capacidades externas" extra={marcaCampo("requiredExternalCapabilities")}>
        <div style={{ padding: "0 6px" }}>
          <TagInput
            id="prop-capacidades"
            value={rascunho.requiredExternalCapabilities}
            onChange={(requiredExternalCapabilities) => onChange({ requiredExternalCapabilities })}
            placeholder="ex.: erp_ob_financeiro"
            disabled={travado}
          />
          <p className="field-hint" style={{ marginTop: 6 }}>
            Resolvidas por Concessões de Ferramenta da Organização.
          </p>
        </div>
      </Secao>

      <section className="aside-section">
        <div className="aside-title">Danger zone</div>
        <div className="card">
          <div className="card-row is-compact">
            <div className="card-row-main">
              <div className="card-row-title">Clonar agente</div>
              <div className="card-row-desc">{equipe ? DESC_CLONAR[equipe] : "Cópia customizada em Sandbox."}</div>
            </div>
            <button
              type="button"
              className="btn btn-sm"
              onClick={onClonar}
              disabled={estrutural || desabilitado}
              title={estrutural ? "Agentes estruturais de Nível 0 não podem ser clonados." : undefined}
            >
              <Copy size={12} /> Clonar…
            </button>
          </div>
          <div className="card-row is-compact">
            <div className="card-row-main">
              <div className="card-row-title">
                {guarda.modo === "tombstone" ? (equipe ? rotuloOcultar(equipe) : "Ocultar agente") : "Apagar agente"}
              </div>
              <div className="card-row-desc">
                {guarda.permitido
                  ? guarda.modo === "tombstone"
                    ? equipe
                      ? DESC_OCULTAR[equipe]
                      : "Template canônico: some só desta Organização."
                    : "Remove definição e Treinamento."
                  : "Bloqueado."}
              </div>
            </div>
            <button
              type="button"
              className="btn btn-sm btn-danger-text"
              onClick={onApagar}
              disabled={!guarda.permitido || desabilitado}
            >
              {guarda.permitido ? <Trash2 size={12} /> : <Lock size={12} />} {guarda.modo === "tombstone" ? "Ocultar…" : "Apagar…"}
            </button>
          </div>
        </div>
        {!guarda.permitido ? (
          <div className="lock-note" style={{ marginTop: 8 }}>
            <Lock size={12} />
            <span>{guarda.motivo}</span>
          </div>
        ) : null}
      </section>
    </aside>
  );
}
