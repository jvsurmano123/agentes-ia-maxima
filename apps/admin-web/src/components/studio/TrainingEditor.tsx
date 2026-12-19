"use client";

import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Braces, ChevronDown, MessageSquare, Plus, Sparkles, Target, Trash2, X } from "lucide-react";
import type { AgentTrainingConfig, Equipe, FewShotExample, SecaoTreinamento } from "@maxima/shared-types";
import { ROTULOS_SECOES_TREINAMENTO } from "@/lib/equipes";
import {
  fewShotReducer,
  formatarParametrosCustomizados,
  listaReducer,
  parseParametrosCustomizados,
  validarTreinamento,
  type AcaoFewShot,
  type AcaoLista,
} from "@/lib/studio";
import { MarcaAjuste } from "./HerancaControles";

function ListaRegras({
  id,
  itens,
  placeholder,
  onAcao,
  disabled,
  vazio,
}: {
  id: string;
  itens: readonly string[];
  placeholder: string;
  onAcao: (acao: AcaoLista) => void;
  disabled?: boolean;
  vazio: string;
}) {
  const [nova, setNova] = useState("");

  function adicionar() {
    const valor = nova.trim();
    if (!valor) return;
    onAcao({ tipo: "adicionar", valor });
    setNova("");
  }

  return (
    <div className="card rule-list">
      {itens.length === 0 ? <div className="list-empty">{vazio}</div> : null}
      {itens.map((item, indice) => (
        <div className="rule-item" key={indice}>
          <span className="dot is-indigo" aria-hidden="true" style={{ width: 6, height: 6 }} />
          <input
            className="rule-input"
            value={item}
            aria-label={`Regra ${indice + 1}`}
            disabled={disabled}
            onChange={(event) => onAcao({ tipo: "editar", indice, valor: event.target.value })}
          />
          <button
            type="button"
            className="icon-btn is-sm"
            aria-label={`Remover regra ${indice + 1}`}
            disabled={disabled}
            onClick={() => onAcao({ tipo: "remover", indice })}
          >
            <X size={13} />
          </button>
        </div>
      ))}
      {!disabled ? (
        <div className="rule-add">
          <Plus size={13} className="text-3" />
          <input
            id={id}
            value={nova}
            placeholder={placeholder}
            onChange={(event) => setNova(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                adicionar();
              }
            }}
          />
          {nova.trim() ? (
            <button type="button" className="btn btn-sm" onClick={adicionar}>
              Adicionar
            </button>
          ) : (
            <span className="kbd">↵</span>
          )}
        </div>
      ) : null}
    </div>
  );
}

const PASSOS: ReadonlyArray<{ campo: keyof FewShotExample; rotulo: string; placeholder: string; icone: typeof MessageSquare }> = [
  {
    campo: "userMessage",
    rotulo: "Mensagem do usuário",
    placeholder: "Exatamente como chega no WhatsApp…",
    icone: MessageSquare,
  },
  {
    campo: "expectedBehavior",
    rotulo: "Comportamento esperado",
    placeholder: "Ex.: pergunta o lote antes de calcular.",
    icone: Target,
  },
  {
    campo: "idealResponse",
    rotulo: "Resposta padrão-ouro",
    placeholder: "Resposta concisa, no tom Máxima.",
    icone: Sparkles,
  },
];

export function TrainingEditor({
  valor,
  onChange,
  onJsonValidoChange,
  disabled = false,
  equipe,
  secoesAjustadas,
  onVoltarSecao,
  voltando,
}: {
  valor: AgentTrainingConfig;
  onChange: (config: AgentTrainingConfig) => void;
  onJsonValidoChange?: (valido: boolean) => void;
  disabled?: boolean;
  /** Equipe da camada (ADR-0012): ativa as marcas "ajustado nesta camada" por seção. */
  equipe?: Equipe;
  /** Seções ajustadas nesta camada (o resto herda do Modelo/padrão). */
  secoesAjustadas?: readonly string[];
  onVoltarSecao?: (secao: SecaoTreinamento) => void;
  /** Parte sendo desfeita (`secao:<nome>`), para o spinner do botão. */
  voltando?: string | null;
}) {
  const [jsonTexto, setJsonTexto] = useState(() => formatarParametrosCustomizados(valor.customParameters));
  const [erroJson, setErroJson] = useState<string | null>(null);
  const [jsonAberto, setJsonAberto] = useState(Object.keys(valor.customParameters).length > 0);
  const problemas = validarTreinamento(valor);

  // Ressincroniza o JSON quando o valor externo muda (ex.: Descartar alterações).
  useEffect(() => {
    const atual = parseParametrosCustomizados(jsonTexto);
    if (!atual.ok || JSON.stringify(atual.valor) !== JSON.stringify(valor.customParameters)) {
      setJsonTexto(formatarParametrosCustomizados(valor.customParameters));
      setErroJson(null);
      onJsonValidoChange?.(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [valor.customParameters]);

  const lista = (campo: "toneRules" | "antiOverflowRules") => (acao: AcaoLista) =>
    onChange({ ...valor, [campo]: listaReducer(valor[campo], acao) });
  const fewShot = (acao: AcaoFewShot) => onChange({ ...valor, fewShotExamples: fewShotReducer(valor.fewShotExamples, acao) });
  const marca = (secao: SecaoTreinamento) =>
    equipe ? (
      <MarcaAjuste
        ajustado={secoesAjustadas?.includes(secao) ?? false}
        equipe={equipe}
        parte={ROTULOS_SECOES_TREINAMENTO[secao]}
        onVoltar={onVoltarSecao ? () => onVoltarSecao(secao) : undefined}
        desabilitado={disabled}
        voltando={voltando === `secao:${secao}`}
      />
    ) : null;

  return (
    <div className="inspector-body">
      <section className="block">
        <div className="block-head">
          <div className="grow">
            <h3 className="block-title">Instruções do sistema{marca("systemInstructions")}</h3>
            <p className="block-desc">Metodologia, prioridades e limites que guiam este agente em toda mensagem.</p>
          </div>
          <span className="text-3 text-sm">{valor.systemInstructions.length.toLocaleString("pt-BR")} caracteres</span>
        </div>
        <textarea
          id="treino-instrucoes"
          className="textarea is-doc"
          value={valor.systemInstructions}
          disabled={disabled}
          placeholder="Instruções opcionais do agente… Ex.: Sempre confirme o lote e a data da pesagem antes de calcular o GMD."
          onChange={(event) => onChange({ ...valor, systemInstructions: event.target.value })}
        />
      </section>

      <section className="block">
        <div className="block-head">
          <div className="grow">
            <h3 className="block-title">Tom de voz{marca("toneRules")}</h3>
            <p className="block-desc">Como o agente fala — curto, direto, no padrão Máxima.</p>
          </div>
        </div>
        <ListaRegras
          id="treino-tom"
          itens={valor.toneRules}
          placeholder="Adicionar regra de tom (ex.: responda em até 3 linhas)"
          vazio="Nenhuma regra de tom definida."
          disabled={disabled}
          onAcao={lista("toneRules")}
        />
      </section>

      <section className="block">
        <div className="block-head">
          <div className="grow">
            <h3 className="block-title">Anti-transbordamento{marca("antiOverflowRules")}</h3>
            <p className="block-desc">O que o agente nunca deve fazer ou responder fora do seu domínio.</p>
          </div>
        </div>
        <ListaRegras
          id="treino-anti"
          itens={valor.antiOverflowRules}
          placeholder="Adicionar limite (ex.: nunca opine sobre preço de mercado)"
          vazio="Nenhum limite de transbordamento definido."
          disabled={disabled}
          onAcao={lista("antiOverflowRules")}
        />
      </section>

      <section className="block">
        <div className="block-head">
          <div className="grow">
            <h3 className="block-title">
              Exemplos Few-Shot · {valor.fewShotExamples.length}
              {marca("fewShotExamples")}
            </h3>
            <p className="block-desc">Mensagem do usuário → comportamento esperado → resposta padrão-ouro.</p>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            disabled={disabled}
            onClick={() => fewShot({ tipo: "adicionar" })}
          >
            <Plus size={13} /> Adicionar exemplo
          </button>
        </div>
        <div className="card">
          {valor.fewShotExamples.length === 0 ? (
            <div className="list-empty">Nenhum exemplo ainda. Exemplos reais de conversa calibram o agente mais que regras.</div>
          ) : null}
          {valor.fewShotExamples.map((exemplo, indice) => {
            const problema = problemas.find((item) => item.campo === `fewShotExamples.${indice}`);
            return (
              <div className="fewshot" key={indice} data-testid={`fewshot-${indice}`}>
                <div className="fewshot-head">
                  <span className="fewshot-index">{indice + 1}</span>
                  <span className="text-2 text-sm truncate grow">
                    {exemplo.userMessage.trim() || "Novo exemplo"}
                  </span>
                  <button
                    type="button"
                    className="icon-btn is-sm"
                    aria-label="Mover para cima"
                    disabled={disabled || indice === 0}
                    onClick={() => fewShot({ tipo: "mover", indice, direcao: -1 })}
                  >
                    <ArrowUp size={13} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn is-sm"
                    aria-label="Mover para baixo"
                    disabled={disabled || indice === valor.fewShotExamples.length - 1}
                    onClick={() => fewShot({ tipo: "mover", indice, direcao: 1 })}
                  >
                    <ArrowDown size={13} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn is-sm"
                    aria-label={`Apagar exemplo ${indice + 1}`}
                    disabled={disabled}
                    onClick={() => fewShot({ tipo: "remover", indice })}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
                <div className="fewshot-flow">
                  {PASSOS.map((passo) => {
                    const Icone = passo.icone;
                    return (
                      <label className="fewshot-step" key={passo.campo}>
                        <span className="field-label">
                          <Icone size={12} /> {passo.rotulo}
                        </span>
                        <textarea
                          className={`textarea${problema && !exemplo[passo.campo].trim() ? " is-invalid" : ""}`}
                          value={exemplo[passo.campo]}
                          placeholder={passo.placeholder}
                          disabled={disabled}
                          aria-label={`${passo.rotulo} — exemplo ${indice + 1}`}
                          onChange={(event) =>
                            fewShot({ tipo: "editar", indice, campo: passo.campo, valor: event.target.value })
                          }
                        />
                      </label>
                    );
                  })}
                </div>
                {problema ? <p className="field-error" style={{ marginTop: 6 }}>{problema.mensagem}</p> : null}
              </div>
            );
          })}
        </div>
      </section>

      <section className="block">
        <div className="row" style={{ alignItems: "flex-start", gap: 4 }}>
          <button
            type="button"
            className="block-head"
            style={{ border: 0, background: "transparent", padding: 0, flex: "1 1 auto", minWidth: 0, textAlign: "left" }}
            aria-expanded={jsonAberto}
            onClick={() => setJsonAberto((aberto) => !aberto)}
          >
            <div className="grow">
              <h3 className="block-title row">
                <Braces size={14} className="text-3" /> Parâmetros customizados
                <ChevronDown size={13} className="text-3" style={{ transform: jsonAberto ? undefined : "rotate(-90deg)" }} />
              </h3>
              <p className="block-desc">Objeto JSON entregue ao agente (metas, tolerâncias, horários).</p>
            </div>
            {Object.keys(valor.customParameters).length > 0 ? (
              <span className="badge">{Object.keys(valor.customParameters).length} chaves</span>
            ) : null}
          </button>
          {marca("customParameters")}
        </div>
        {jsonAberto ? (
          <div className="field">
            <textarea
              className={`textarea input-mono${erroJson ? " is-invalid" : ""}`}
              rows={6}
              value={jsonTexto}
              disabled={disabled}
              spellCheck={false}
              aria-label="Parâmetros customizados (JSON)"
              onChange={(event) => {
                const texto = event.target.value;
                setJsonTexto(texto);
                const resultado = parseParametrosCustomizados(texto);
                if (resultado.ok) {
                  setErroJson(null);
                  onJsonValidoChange?.(true);
                  onChange({ ...valor, customParameters: resultado.valor });
                } else {
                  setErroJson(resultado.erro);
                  onJsonValidoChange?.(false);
                }
              }}
            />
            {erroJson ? <span className="field-error">{erroJson}</span> : null}
          </div>
        ) : null}
      </section>
    </div>
  );
}
