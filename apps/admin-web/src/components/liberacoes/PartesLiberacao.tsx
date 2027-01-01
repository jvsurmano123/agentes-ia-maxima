/** Partes sem estado de "Pedidos de liberação": a página decide, estas só mostram. */
import type { ReactNode, Ref } from "react";
import { ArrowLeft, Ban, Check, Loader2, MessageCircle, MessageCircleOff, PauseCircle, Send, TriangleAlert } from "lucide-react";
import type { LiberacaoDetalhe, LiberacaoResumo } from "@maxima/shared-types";
import { SeloAutoliberacao, SeloSituacao } from "@/components/operacao/Estados";
import { formatarDataHora } from "@/lib/labels";
import {
  MAX_JUSTIFICATIVA,
  acaoNoPedido,
  contagemAprovacoes,
  estaAberto,
  quemDecide,
  tempoRestante,
  textoValor,
  type Desfecho,
  type EnvioDoPedido,
} from "@/lib/liberacoes";

export function FaixaLiberacao({ ligada }: { ligada: boolean }) {
  const Icone = ligada ? MessageCircle : MessageCircleOff;
  return (
    <div className={`alert op-aviso ${ligada ? "alert-info" : "alert-warn"}`}>
      <Icone size={15} aria-hidden="true" />
      <div className="alert-body">
        <div className="alert-title">Liberação pelo WhatsApp {ligada ? "ligada" : "desligada"}</div>
        <div>
          {ligada ? "Quem decide é o responsável, pelo WhatsApp. Aqui você só reenvia o aviso." : "Nenhum aviso sai. A equipe Máxima decide aqui."}
        </div>
      </div>
    </div>
  );
}

export function ItemLiberacao({
  pedido,
  selecionado,
  onAbrir,
}: {
  pedido: LiberacaoResumo;
  selecionado: boolean;
  onAbrir: (id: string) => void;
}) {
  return (
    <li>
      <button
        type="button"
        className={`lib-item${selecionado ? " is-selected" : ""}`}
        data-liberacao-id={pedido.id}
        aria-current={selecionado ? "true" : undefined}
        onClick={() => onAbrir(pedido.id)}
      >
        <span className="lib-item-topo">
          <span className="lib-item-acao">{pedido.acao}</span> <span className="lib-item-valor">{textoValor(pedido)}</span>
        </span>{" "}
        <span className="lib-item-linha">
          <span>Decide: {quemDecide(pedido)}</span> <span>Prazo: {formatarDataHora(pedido.expiraEm)}</span>
        </span>{" "}
        <span className="lib-item-selos">
          <SeloSituacao pedido={pedido} /> {pedido.autoliberacao ? <SeloAutoliberacao /> : null}
        </span>
      </button>
    </li>
  );
}

function Campo({ rotulo, children }: { rotulo: string; children: ReactNode }) {
  return (
    <div className="lib-campo">
      <dt>{rotulo}</dt>
      <dd>{children}</dd>
    </div>
  );
}

const comTelefone = ({ nome, telefoneMascarado }: LiberacaoResumo["responsaveis"][number]) =>
  telefoneMascarado ? `${nome} (${telefoneMascarado})` : nome;

/** Cabeçalho: aparece já com o resumo da lista, para o foco ter onde parar. */
export function CabecalhoLiberacao({
  pedido,
  tituloRef,
  onVoltar,
}: {
  pedido: LiberacaoResumo | null;
  tituloRef?: Ref<HTMLHeadingElement>;
  onVoltar: () => void;
}) {
  return (
    <header className="lib-cabecalho">
      <button type="button" className="btn btn-sm lib-voltar" onClick={onVoltar}>
        <ArrowLeft size={14} aria-hidden="true" /> Voltar
      </button>
      <h2 className="lib-titulo" ref={tituloRef} tabIndex={-1}>
        {pedido?.acao ?? "Pedido de liberação"}
      </h2>
      {pedido ? (
        <div className="lib-item-selos">
          <SeloSituacao pedido={pedido} /> {pedido.autoliberacao ? <SeloAutoliberacao /> : null}
        </div>
      ) : null}
    </header>
  );
}

export function CorpoLiberacao({ pedido, agora, children }: { pedido: LiberacaoDetalhe; agora: Date; children?: ReactNode }) {
  const restante = estaAberto(pedido) ? tempoRestante(pedido.expiraEm, agora) : null;
  return (
    <>
      <dl className="lib-campos">
        <Campo rotulo="Valor">
          {textoValor(pedido)}
          {pedido.valorSituacao === "ilegivel" ? <span className="text-2"> · conta como acima do limite</span> : null}
        </Campo>
        {pedido.destino ? <Campo rotulo="Destino">{pedido.destino}</Campo> : null}
        <Campo rotulo="Quem pediu">{pedido.solicitante ? comTelefone(pedido.solicitante) : "Não identificado"}</Campo>
        <Campo rotulo="Quem decide">
          {pedido.responsaveis.length > 0 ? pedido.responsaveis.map(comTelefone).join(", ") : quemDecide(pedido)}
          {pedido.fase === "auditor" ? <span className="text-2"> · a auditoria discordou; a equipe Máxima resolve primeiro</span> : null}
        </Campo>
        <Campo rotulo="Aprovações">{contagemAprovacoes(pedido)}</Campo>
        <Campo rotulo="Prazo">
          {formatarDataHora(pedido.expiraEm)}
          {restante ? <span className="text-2"> · {restante}</span> : null}
        </Campo>
        <Campo rotulo="Pedido em">{formatarDataHora(pedido.criadoEm)}</Campo>
        {pedido.campos.map((campo) => (
          <Campo key={campo.rotulo} rotulo={campo.rotulo}>
            {campo.valor}
          </Campo>
        ))}
      </dl>

      <section className="lib-secao">
        <h3>Por que travou</h3>
        <p>{pedido.porQueTravou}</p>
      </section>

      {pedido.situacao === "incerto" ? (
        <div className="alert alert-warn" role="note">
          <TriangleAlert size={15} aria-hidden="true" />
          <div className="alert-body">A ação pode ter sido feita ou não. Confira no sistema de destino. O Max não repete sozinho.</div>
        </div>
      ) : null}
      {pedido.resultado ? (
        <section className="lib-secao">
          <h3>Resultado</h3>
          <p>{pedido.resultado}</p>
          {pedido.confirmacaoNoBanco ? (
            <p>
              Solicitação {pedido.confirmacaoNoBanco.solicitacao}
              {pedido.confirmacaoNoBanco.endereco ? (
                <>
                  {" · "}
                  <a href={pedido.confirmacaoNoBanco.endereco} target="_blank" rel="noopener noreferrer">
                    Abrir a confirmação no banco
                  </a>
                </>
              ) : null}
            </p>
          ) : null}
        </section>
      ) : null}

      {children}

      <section className="lib-secao">
        <h3>Linha do tempo</h3>
        {pedido.linhaDoTempo.length === 0 ? (
          <p className="text-2">Nada registrado ainda.</p>
        ) : (
          <ol className="lib-tempo">
            {pedido.linhaDoTempo.map((passo) => (
              <li key={`${passo.em}-${passo.texto}`}>
                <time dateTime={passo.em}>{formatarDataHora(passo.em)}</time> <span>
                  {passo.texto}
                  {passo.quem ? ` · ${passo.quem}` : ""}
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>
    </>
  );
}

export interface AcoesLiberacaoProps {
  pedido: LiberacaoDetalhe;
  ligada: boolean;
  offline: boolean;
  texto: string;
  erroTexto: string | null;
  enviando: EnvioDoPedido | null;
  onTexto: (texto: string) => void;
  onEnviar: (envio: EnvioDoPedido) => void;
}

const ID_MOTIVO = "liberacao-motivo";

/** Um caminho por vez: ligada só reenvia, desligada só decide, B2B desligado não tem botão. */
export function AcoesLiberacao({ pedido, ligada, offline, texto, erroTexto, enviando, onTexto, onEnviar }: AcoesLiberacaoProps) {
  const acao = acaoNoPedido(pedido, ligada, offline);
  const icone = (envio: EnvioDoPedido, padrao: ReactNode) =>
    enviando === envio ? <Loader2 size={14} className="spin" aria-hidden="true" /> : padrao;

  if (acao.tipo === "nenhuma") {
    // O pedido fechou com um motivo digitado e não enviado: o texto continua à mão para copiar.
    return texto.trim() ? (
      <section className="lib-secao">
        <label className="field-label" htmlFor={ID_MOTIVO}>
          Seu texto não foi enviado
        </label>
        <textarea id={ID_MOTIVO} className="textarea" rows={3} value={texto} readOnly />
      </section>
    ) : null;
  }
  if (acao.tipo === "parado") {
    return (
      <div className="alert alert-warn" role="note">
        <PauseCircle size={15} aria-hidden="true" />
        <div className="alert-body">
          <div className="alert-title">Parado até ligar a liberação</div>
          <div>Pedido entre fazenda e fábrica precisa de uma pessoa de cada lado, pelo WhatsApp.</div>
        </div>
      </div>
    );
  }
  const bloqueado = !acao.pode || enviando !== null;
  const motivoBloqueio = acao.motivo ? (
    <p className="field-hint" id="liberacao-bloqueio">
      {acao.motivo}
    </p>
  ) : null;
  const descrito = acao.motivo ? "liberacao-bloqueio" : undefined;

  if (acao.tipo === "reenviar") {
    return (
      <section className="lib-secao">
        <h3>Aviso no WhatsApp</h3>
        <div className="lib-botoes">
          <button type="button" className="btn btn-primary" disabled={bloqueado} aria-describedby={descrito} onClick={() => onEnviar("reenviar")}>
            {icone("reenviar", <Send size={14} aria-hidden="true" />)} Reenviar aviso
          </button>
        </div>
        {motivoBloqueio ?? <p className="field-hint">O prazo do pedido não muda.</p>}
      </section>
    );
  }
  const faltam = pedido.liberacoesExigidas - pedido.liberacoes;
  return (
    <section className="lib-secao">
      <h3>Decisão da equipe Máxima</h3>
      <p>
        {contagemAprovacoes(pedido)}.{" "}
        {faltam > 1 ? `Faltam ${faltam} pessoas diferentes.` : pedido.liberacoes > 0 ? "Falta 1 pessoa diferente." : "Falta 1 pessoa."} Uma
        rejeição encerra o pedido.
      </p>
      <label className="field-label" htmlFor={ID_MOTIVO}>
        Motivo (obrigatório para rejeitar)
      </label>
      <textarea
        id={ID_MOTIVO}
        className={`textarea${erroTexto ? " is-invalid" : ""}`}
        rows={3}
        maxLength={MAX_JUSTIFICATIVA}
        value={texto}
        disabled={enviando !== null}
        aria-invalid={erroTexto ? true : undefined}
        aria-describedby={erroTexto ? "liberacao-erro-motivo" : undefined}
        onChange={(event) => onTexto(event.target.value)}
      />
      {erroTexto ? (
        <p className="field-error" id="liberacao-erro-motivo" role="alert">
          {erroTexto}
        </p>
      ) : null}
      <div className="lib-botoes">
        <button type="button" className="btn" disabled={bloqueado} aria-describedby={descrito} onClick={() => onEnviar("rejeitada")}>
          {icone("rejeitada", <Ban size={14} aria-hidden="true" />)} Rejeitar
        </button>
        <button type="button" className="btn btn-primary" disabled={bloqueado} aria-describedby={descrito} onClick={() => onEnviar("aprovada")}>
          {icone("aprovada", <Check size={14} aria-hidden="true" />)} Aprovar
        </button>
      </div>
      {motivoBloqueio}
    </section>
  );
}

export function AvisoDesfecho({ aviso }: { aviso: Desfecho | null }) {
  if (!aviso || aviso.ok) return null;
  return (
    <div className="alert alert-warn" role="alert">
      <TriangleAlert size={15} aria-hidden="true" />
      <div className="alert-body">
        <div className="alert-title">{aviso.titulo}</div>
        <div>{aviso.mensagem}</div>
      </div>
    </div>
  );
}
