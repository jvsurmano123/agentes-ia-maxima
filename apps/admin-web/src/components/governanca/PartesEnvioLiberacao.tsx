/** Partes sem estado da seção "Envio e liberação": um cartão por chave. */
import type { ReactNode } from "react";
import { BadgeCheck, CircleAlert, Clock, MessageCircle, MessageCircleOff, NotebookPen, Pencil, Send } from "lucide-react";
import type { ConfiguracaoEnvioResposta, ConfiguracaoLiberacaoResposta } from "@maxima/shared-types";
import { MODOS_ENVIO, TRAVA_ROTINAS, horaDoDia, plural } from "@/lib/envios";
import { formatarMoedaBRL } from "@/lib/labels";
import { duracao } from "@/lib/liberacoes";
import { PAPEIS_DA_LIBERACAO } from "@/lib/mudancas";

function Linha({ rotulo, children }: { rotulo: string; children: ReactNode }) {
  return (
    <div className="lib-campo">
      <dt>{rotulo}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function Bloqueio({ id, motivo }: { id: string; motivo: string | null }) {
  return motivo ? (
    <p className="field-hint" id={id}>
      {motivo}
    </p>
  ) : null;
}

export function CartaoEnvio({
  config,
  bloqueio,
  onModo,
  onHorario,
}: {
  config: ConfiguracaoEnvioResposta;
  /** Por que não dá para mudar, em palavras. */
  bloqueio: string | null;
  onModo: () => void;
  onHorario: () => void;
}) {
  const aplicando = config.modo === "aplicar";
  const { abre, fecha, fuso } = config.horario;
  return (
    <article className="card gov-chave" aria-labelledby="chave-envio">
      <header className="gov-chave-topo">
        <h3 id="chave-envio">1. Mensagens automáticas</h3>
        <span className={`badge op-selo ${aplicando ? "is-green" : ""}`}>
          {aplicando ? <Send size={12} aria-hidden="true" /> : <NotebookPen size={12} aria-hidden="true" />} {MODOS_ENVIO[config.modo].rotulo}
        </span>
      </header>
      <p>{MODOS_ENVIO[config.modo].efeito}</p>
      <dl className="lib-campos">
        <Linha rotulo="Horário">
          {horaDoDia(abre)} às {horaDoDia(fecha)} <span className="text-2">({fuso})</span>
        </Linha>
        <Linha rotulo="Trava geral das rotinas">{TRAVA_ROTINAS[config.rotinasModo]}</Linha>
      </dl>
      <div className="lib-botoes">
        <button type="button" className="btn" disabled={bloqueio !== null} aria-describedby={bloqueio ? "bloqueio-envio" : undefined} onClick={onHorario}>
          <Clock size={14} aria-hidden="true" /> Mudar horário
        </button>
        <button type="button" className="btn" disabled={bloqueio !== null} aria-describedby={bloqueio ? "bloqueio-envio" : undefined} onClick={onModo}>
          {aplicando ? "Voltar para Registrar" : "Passar para Aplicar"}
        </button>
      </div>
      <Bloqueio id="bloqueio-envio" motivo={bloqueio} />
    </article>
  );
}

export function ListaImpedimentos({ impedimentos }: { impedimentos: string[] }) {
  return (
    <div className="alert alert-warn">
      <CircleAlert size={15} aria-hidden="true" />
      <div className="alert-body">
        <div className="alert-title">Falta para poder ligar</div>
        <ul>
          {impedimentos.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export function efeitoDaChave(ligar: boolean, abertos: number): string[] {
  return [
    ligar
      ? "O responsável passa a decidir pelo WhatsApp e o Admin deixa de aprovar e rejeitar."
      : "Nenhum aviso sai. A equipe Máxima passa a decidir pelo Admin, e pedido entre fazenda e fábrica fica parado.",
    abertos === 0
      ? "Nenhum pedido aberto agora."
      : `${plural(abertos, "pedido aberto será trocado", "pedidos abertos serão trocados")} por ${abertos === 1 ? "outro igual" : "outros iguais"}, com o mesmo prazo. Aprovação já dada não passa para o novo.`,
    "As mensagens automáticas não mudam: são outra chave.",
  ];
}

export function CartaoLiberacao({
  config,
  bloqueio,
  onChave,
  onRegras,
}: {
  config: ConfiguracaoLiberacaoResposta;
  bloqueio: string | null;
  onChave: () => void;
  onRegras: () => void;
}) {
  const { ligada, prazos } = config;
  const impedida = !ligada && config.impedimentos.length > 0;
  const descrito = bloqueio ? "bloqueio-liberacao" : undefined;
  return (
    <article className="card gov-chave" aria-labelledby="chave-liberacao">
      <header className="gov-chave-topo">
        <h3 id="chave-liberacao">2. Liberação pelo WhatsApp</h3>
        <span className={`badge op-selo ${ligada ? "is-green" : ""}`}>
          {ligada ? <MessageCircle size={12} aria-hidden="true" /> : <MessageCircleOff size={12} aria-hidden="true" />}{" "}
          {ligada ? "Ligada" : "Desligada"}
        </span>
      </header>
      <p>{ligada ? "O responsável decide pelo WhatsApp." : "Nenhum aviso sai. A equipe Máxima decide pelo Admin."}</p>
      {impedida ? <ListaImpedimentos impedimentos={config.impedimentos} /> : null}
      <dl className="lib-campos">
        {PAPEIS_DA_LIBERACAO.map(({ papel, rotulo }) => {
          const pessoas = config.responsaveis.filter((item) => item.papel === papel);
          return (
            <Linha key={papel} rotulo={rotulo}>
              {pessoas.length === 0 ? (
                <span className="text-2">Ninguém definido</span>
              ) : (
                <ul className="gov-pessoas">
                  {pessoas.map(({ pessoa, verificado }) => (
                    <li key={pessoa.id}>
                      {pessoa.nome}{" "}
                      <span className={verificado ? "text-green" : "text-amber"}>
                        {verificado ? <BadgeCheck size={12} aria-hidden="true" /> : <CircleAlert size={12} aria-hidden="true" />}{" "}
                        {verificado ? "número verificado" : "número não verificado"}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Linha>
          );
        })}
        <Linha rotulo="Duas pessoas acima de">{formatarMoedaBRL(config.limiteCentavos / 100)}</Linha>
        <Linha rotulo="Prazos">
          Lembra em {duracao(prazos.lembreteMin)}, sobe em {duracao(prazos.subidaMin)}, vence em {duracao(prazos.expiracaoMin)}
        </Linha>
      </dl>
      <div className="lib-botoes">
        <button type="button" className="btn" disabled={bloqueio !== null} aria-describedby={descrito} onClick={onRegras}>
          <Pencil size={14} aria-hidden="true" /> Pedir mudança de regras
        </button>
        <button type="button" className="btn" disabled={bloqueio !== null || impedida} aria-describedby={descrito} onClick={onChave}>
          {ligada ? "Desligar liberação" : "Ligar liberação"}
        </button>
      </div>
      <Bloqueio id="bloqueio-liberacao" motivo={bloqueio} />
    </article>
  );
}
