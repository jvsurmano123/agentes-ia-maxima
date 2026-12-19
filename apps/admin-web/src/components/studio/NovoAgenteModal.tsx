"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Loader2, Lock, Sparkles } from "lucide-react";
import {
  NIVEL_PERMISSAO_LABELS,
  STUDIO_MODEL_OPTIONS,
  type AgentFront,
  type EffectiveAgent,
  type Equipe,
  type NivelPermissao,
} from "@maxima/shared-types";
import { ErrorAlert } from "@/components/ErrorAlert";
import { Modal } from "@/components/Modal";
import { useOrg } from "@/components/OrgContext";
import { Tabs } from "@/components/Tabs";
import { api } from "@/lib/api";
import { FERRAMENTAS_DETERMINISTICAS } from "@/lib/deterministic-tools";
import { equipeDaCamada, frentesDaEquipe, type EscopoStudio } from "@/lib/equipes";
import { ROTULOS_FRONT } from "@/lib/labels";
import {
  montarCreateAgentRequest,
  novoAgenteFormPadrao,
  sugerirSlug,
  validarNovoAgente,
  type NovoAgenteForm,
} from "@/lib/studio";
import type { AgenteDinamicoRascunho, ApiErrorInfo } from "@/lib/types";
import { SelectModeloAgente } from "./SelectModeloAgente";
import { useStudioModelos } from "./useStudioModelos";

type Aba = "manual" | "arquiteto";

export interface PresetNovoAgente {
  tier?: 1 | 2;
  parentDirectorId?: string;
  front?: Exclude<AgentFront, "estrutural">;
}

const NIVEIS: NivelPermissao[] = [0, 1, 2, 3, 4];

/** Onde o agente nasce, por equipe (ADR-0012). */
const SUBTITULO_POR_EQUIPE: Record<Equipe, string> = {
  maxima: "Agentes nascem em Sandbox: o Diretor só delega para agentes Ativos. Valide no Playground antes de publicar.",
  modelo_fazenda:
    "O agente nasce no Modelo Fazenda, em Sandbox: quando ativado, vale para todas as fazendas. Valide no Playground de uma fazenda.",
  fazenda: "O agente nasce só para esta fazenda (exclusivo), em Sandbox. Se servir para todas, promova depois para o Modelo.",
};

/** Re-export para componentes antigos que importavam o callout daqui. */

export function NovoAgenteModal({
  open,
  onClose,
  orgId,
  escopo = "organizacao",
  equipe: equipeProp,
  agentes,
  preset,
  demandaInicial,
  onCriado,
  onPropostaCriada,
}: {
  open: boolean;
  onClose: () => void;
  orgId: string;
  /** Camada do Studio onde o agente nasce: a Organização ou, na Máxima, o Modelo Fazenda. */
  escopo?: EscopoStudio;
  equipe?: Equipe;
  agentes: readonly EffectiveAgent[];
  preset?: PresetNovoAgente | null;
  /** Abre na aba do Arquiteto com a demanda já preenchida (Pedidos das fazendas). */
  demandaInicial?: string | null;
  onCriado: (agente: EffectiveAgent) => void;
  onPropostaCriada: (rascunho: AgenteDinamicoRascunho) => void;
}) {
  const { source, activeOrg } = useOrg();
  const modelos = useStudioModelos();
  const offline = source !== "live";
  const equipe = equipeProp ?? equipeDaCamada(activeOrg.tipo, escopo);
  const FRENTES = frentesDaEquipe(equipe);
  const [aba, setAba] = useState<Aba>("manual");
  const [form, setForm] = useState<NovoAgenteForm>(novoAgenteFormPadrao);
  const [idEditado, setIdEditado] = useState(false);
  const [instrucoes, setInstrucoes] = useState("");
  const [erros, setErros] = useState<Record<string, string>>({});
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [enviando, setEnviando] = useState(false);

  const [demanda, setDemanda] = useState("");
  const [solicitante, setSolicitante] = useState("Diretoria Executiva");
  const [erroDemanda, setErroDemanda] = useState<string | null>(null);

  const diretores = useMemo(() => agentes.filter((agente) => agente.tier === 1), [agentes]);

  // Aplica o preset (ex.: `+` no cabeçalho de um Diretor) sempre que o modal abre.
  useEffect(() => {
    if (!open) return;
    const base = novoAgenteFormPadrao();
    const diretor = preset?.parentDirectorId ? diretores.find((d) => d.id === preset.parentDirectorId) : undefined;
    const frenteDoDiretor =
      diretor && diretor.front !== "estrutural" ? (diretor.front as Exclude<AgentFront, "estrutural">) : undefined;
    const frente = preset?.front ?? frenteDoDiretor ?? base.front;
    setForm({
      ...base,
      tier: preset?.tier ?? 2,
      parentDirectorId: preset?.parentDirectorId ?? "",
      // Frente fora da equipe é recusada pelo servidor: começa na primeira frente da equipe.
      front: FRENTES.includes(frente) ? frente : (FRENTES[0] ?? base.front),
    });
    setIdEditado(false);
    setInstrucoes("");
    setErros({});
    setErroApi(null);
    setDemanda(demandaInicial ?? "");
    setErroDemanda(null);
    setAba(demandaInicial ? "arquiteto" : "manual");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  function fechar() {
    if (enviando) return;
    onClose();
  }

  function atualizar(patch: Partial<NovoAgenteForm>) {
    setForm((atual) => {
      const proximo = { ...atual, ...patch };
      if (patch.nome !== undefined && !idEditado) proximo.id = sugerirSlug(patch.nome);
      if (patch.parentDirectorId) {
        const diretor = diretores.find((d) => d.id === patch.parentDirectorId);
        if (diretor && diretor.front !== "estrutural") proximo.front = diretor.front as Exclude<AgentFront, "estrutural">;
      }
      return proximo;
    });
  }

  function alternarFerramenta(toolId: string) {
    setForm((atual) => ({
      ...atual,
      deterministicToolIds: atual.deterministicToolIds.includes(toolId)
        ? atual.deterministicToolIds.filter((id) => id !== toolId)
        : [...atual.deterministicToolIds, toolId],
    }));
  }

  async function criarManual(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    const temInstrucoes = instrucoes.trim().length > 0;
    const completo: NovoAgenteForm = {
      ...form,
      incluirTreinamento: temInstrucoes,
      trainingConfig: { ...form.trainingConfig, systemInstructions: instrucoes },
    };
    const validacao = validarNovoAgente(completo, agentes);
    setErros(validacao);
    setErroApi(null);
    if (Object.keys(validacao).length > 0) return;
    setEnviando(true);
    const resultado = await api.criarAgente(orgId, montarCreateAgentRequest(completo), escopo);
    setEnviando(false);
    if (!resultado.ok) {
      setErroApi(resultado.error);
      return;
    }
    onCriado(resultado.data);
  }

  async function proporArquiteto(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (demanda.trim().length < 12) {
      setErroDemanda("Descreva a demanda com pelo menos 12 caracteres.");
      return;
    }
    setErroDemanda(null);
    setErroApi(null);
    setEnviando(true);
    const resultado = await api.proporNovoAgente(orgId, { demanda: demanda.trim(), solicitante: solicitante.trim() }, escopo);
    setEnviando(false);
    if (!resultado.ok) {
      setErroApi(resultado.error);
      return;
    }
    onPropostaCriada(resultado.data);
  }

  const zootecnia = FERRAMENTAS_DETERMINISTICAS.filter((f) => f.grupo === "Zootecnia");
  const financeiro = FERRAMENTAS_DETERMINISTICAS.filter((f) => f.grupo === "Financeiro");

  return (
    <Modal
      open={open}
      onClose={fechar}
      size="lg"
      title={equipe === "modelo_fazenda" ? "Novo agente no Modelo Fazenda" : equipe === "fazenda" ? "Novo agente exclusivo desta fazenda" : "Novo agente"}
      subtitle={SUBTITULO_POR_EQUIPE[equipe]}
      tabs={
        <Tabs<Aba>
          variant="pill"
          ariaLabel="Modo de criação"
          active={aba}
          onChange={(valor) => {
            setAba(valor);
            setErroApi(null);
          }}
          tabs={[
            { id: "manual", label: "Criar manual" },
            { id: "arquiteto", label: "Criar com Arquiteto de Agentes", icon: <Sparkles size={13} /> },
          ]}
        />
      }
      footer={
        <>
          {offline ? (
            <span className="footer-note">
              <Lock size={12} /> mastra-server indisponível — criação bloqueada.
            </span>
          ) : (
            <span className="footer-note">
              <span className="kbd">Esc</span> para fechar
            </span>
          )}
          <button type="button" className="btn" onClick={fechar} disabled={enviando}>
            Cancelar
          </button>
          {aba === "manual" ? (
            <button
              type="submit"
              form="form-novo-agente"
              className="btn btn-primary"
              disabled={enviando || offline}
            >
              {enviando ? <Loader2 size={14} className="spin" /> : null} Criar agente
            </button>
          ) : (
            <button
              type="submit"
              form="form-arquiteto"
              className="btn btn-primary"
              disabled={enviando || offline}
            >
              {enviando ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />} Gerar proposta
            </button>
          )}
        </>
      }
    >
      {aba === "manual" ? (
        <form id="form-novo-agente" className="form-stack" onSubmit={(event) => void criarManual(event)} noValidate>
          <div className="form-grid">
            <div className="field">
              <label className="field-label" htmlFor="novo-nome">
                Nome <span className="req">*</span>
              </label>
              <input
                id="novo-nome"
                className={`input${erros.nome ? " is-invalid" : ""}`}
                value={form.nome}
                placeholder="Especialista Silagem"
                onChange={(event) => atualizar({ nome: event.target.value })}
                data-autofocus
              />
              {erros.nome ? <span className="field-error">{erros.nome}</span> : null}
            </div>
            <div className="field">
              <label className="field-label" htmlFor="novo-id">
                ID do agente <span className="req">*</span>
              </label>
              <input
                id="novo-id"
                className={`input input-mono${erros.id ? " is-invalid" : ""}`}
                value={form.id}
                placeholder="especialista-silagem"
                onChange={(event) => {
                  setIdEditado(true);
                  setForm((atual) => ({ ...atual, id: event.target.value.toLowerCase() }));
                }}
              />
              {erros.id ? (
                <span className="field-error">{erros.id}</span>
              ) : (
                <span className="field-hint">Gerado a partir do nome · imutável depois de criado.</span>
              )}
            </div>
            <div className="field span-2">
              <label className="field-label" htmlFor="novo-descricao">
                Descrição <span className="req">*</span>
              </label>
              <input
                id="novo-descricao"
                className={`input${erros.descricao ? " is-invalid" : ""}`}
                value={form.descricao}
                placeholder="O que este agente resolve, em uma frase."
                onChange={(event) => atualizar({ descricao: event.target.value })}
              />
              {erros.descricao ? <span className="field-error">{erros.descricao}</span> : null}
            </div>
            <div className="field">
              <label className="field-label" htmlFor="novo-tier">
                Nível hierárquico
              </label>
              <select
                id="novo-tier"
                className="select"
                value={form.tier}
                onChange={(event) => atualizar({ tier: Number(event.target.value) as 1 | 2 })}
              >
                <option value={2}>Nível 2 · Especialista</option>
                <option value={1}>Nível 1 · Diretor de Domínio</option>
              </select>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="novo-diretor">
                Diretor pai {form.tier === 2 ? <span className="req">*</span> : null}
              </label>
              <select
                id="novo-diretor"
                className={`select${erros.parentDirectorId ? " is-invalid" : ""}`}
                value={form.tier === 2 ? form.parentDirectorId : ""}
                disabled={form.tier !== 2}
                onChange={(event) => atualizar({ parentDirectorId: event.target.value })}
              >
                <option value="">{form.tier === 2 ? "Selecione o Diretor…" : "— (Diretor não tem pai)"}</option>
                {diretores.map((diretor) => (
                  <option key={diretor.id} value={diretor.id}>
                    {diretor.nome}
                  </option>
                ))}
              </select>
              {erros.parentDirectorId ? <span className="field-error">{erros.parentDirectorId}</span> : null}
            </div>
            <div className="field">
              <label className="field-label" htmlFor="novo-frente">
                Frente
              </label>
              <select
                id="novo-frente"
                className="select"
                value={form.front}
                onChange={(event) => atualizar({ front: event.target.value as NovoAgenteForm["front"] })}
              >
                {FRENTES.map((frente) => (
                  <option key={frente} value={frente}>
                    {ROTULOS_FRONT[frente]}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="novo-nivel">
                Nível de Permissão mínimo
              </label>
              <select
                id="novo-nivel"
                className="select"
                value={form.minNivelPermissao}
                onChange={(event) => atualizar({ minNivelPermissao: Number(event.target.value) as NivelPermissao })}
              >
                {NIVEIS.map((nivel) => (
                  <option key={nivel} value={nivel}>
                    {NIVEL_PERMISSAO_LABELS[nivel]}
                  </option>
                ))}
              </select>
            </div>
            <div className="field span-2">
              <label className="field-label" htmlFor="novo-modelo">
                Modelo de IA
              </label>
              <SelectModeloAgente
                id="novo-modelo"
                className="select"
                valor={form.defaultModel}
                modelos={modelos}
                padrao={{
                  valor: modelos?.padraoAgenteNovo ?? STUDIO_MODEL_OPTIONS[0].id,
                  funcao: form.tier === 1 ? "roteador" : "executor",
                }}
                onChange={(defaultModel) => atualizar({ defaultModel })}
              />
            </div>
          </div>

          <div className="field">
            <span className="field-label">Ferramentas Determinísticas</span>
            <div className="card" style={{ padding: 6 }}>
              <div className="form-grid" style={{ gap: 0 }}>
                {[zootecnia, financeiro].map((grupo, indice) => (
                  <div key={indice} className="checklist">
                    <span className="text-3 text-sm" style={{ padding: "4px 6px" }}>
                      {indice === 0 ? "Zootecnia" : "Financeiro"}
                    </span>
                    {grupo.map((ferramenta) => (
                      <label key={ferramenta.id} className="check">
                        <input
                          type="checkbox"
                          checked={form.deterministicToolIds.includes(ferramenta.id)}
                          onChange={() => alternarFerramenta(ferramenta.id)}
                        />
                        <span className="grow truncate">{ferramenta.rotulo}</span>
                      </label>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="novo-instrucoes">
              Instruções iniciais
            </label>
            <textarea
              id="novo-instrucoes"
              className="textarea"
              rows={4}
              value={instrucoes}
              placeholder="Como este agente deve pensar e responder. Pode ser refinado depois no Treinamento."
              onChange={(event) => setInstrucoes(event.target.value)}
            />
          </div>
          {erroApi ? <ErrorAlert erro={erroApi} titulo="O mastra-server recusou a criação" /> : null}
        </form>
      ) : (
        <form id="form-arquiteto" className="form-stack" onSubmit={(event) => void proporArquiteto(event)} noValidate>
          <div className="alert alert-info">
            <Sparkles size={14} />
            <div className="alert-body">
              O <strong>Arquiteto de Agentes</strong> desenha a definição e o POP (<code>SKILL.md</code>) em Sandbox a
              partir de uma demanda. A ativação exige Aprovação Humana Nível 4.
            </div>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="arq-demanda">
              Demanda <span className="req">*</span>
            </label>
            <textarea
              id="arq-demanda"
              className={`textarea${erroDemanda ? " is-invalid" : ""}`}
              rows={5}
              value={demanda}
              placeholder="Ex.: Preciso de um agente que acompanhe a qualidade da silagem por lote e alerte quando a MS sair da faixa."
              onChange={(event) => setDemanda(event.target.value)}
              data-autofocus
            />
            {erroDemanda ? <span className="field-error">{erroDemanda}</span> : null}
          </div>
          <div className="field">
            <label className="field-label" htmlFor="arq-solicitante">
              Solicitante
            </label>
            <input
              id="arq-solicitante"
              className="input"
              value={solicitante}
              onChange={(event) => setSolicitante(event.target.value)}
            />
          </div>
          {erroApi ? <ErrorAlert erro={erroApi} titulo="O Arquiteto não pôde gerar a proposta" /> : null}
        </form>
      )}
    </Modal>
  );
}
