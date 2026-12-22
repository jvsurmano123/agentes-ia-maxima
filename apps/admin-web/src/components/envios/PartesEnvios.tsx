/** Partes sem estado de "Envios": mensagens recentes, entrega incerta, cobrança sem destino e volume por pessoa. */
import Link from "next/link";
import { Ban, Check, CheckCheck, CheckCircle2, CircleHelp, Clock, Info, Reply, TriangleAlert, UserX, XCircle, type LucideIcon } from "lucide-react";
import type { EnvioResumo, ExcecaoCobranca, PessoaResumo, VolumeResposta } from "@maxima/shared-types";
import { Vazio } from "@/components/operacao/Estados";
import { MOTIVOS_SEM_DESTINO, SITUACOES_ENVIO, plural, resumoRespostas, resumoVolume } from "@/lib/envios";
import { formatarDataHora } from "@/lib/labels";

const ICONES: Record<EnvioResumo["situacao"], LucideIcon> = {
  enviado: Check,
  entregue: CheckCheck,
  lido: CheckCheck,
  respondido: Reply,
  falhou: XCircle,
  incerto: CircleHelp,
  adiado: Clock,
  bloqueado: Ban,
  cancelado: Ban,
  so_medido: Info,
};

function ItemEnvio({ envio }: { envio: EnvioResumo }) {
  const Icone = ICONES[envio.situacao];
  const { rotulo, tom } = SITUACOES_ENVIO[envio.situacao];
  const quando = [formatarDataHora(envio.em), envio.adiadoAte ? `sai a partir de ${formatarDataHora(envio.adiadoAte)}` : null, resumoRespostas(envio), envio.confirmacao];
  return (
    <li className="op-item">
      <div className="op-item-corpo">
        <strong>{envio.destinatario}</strong>
        <span>
          {envio.tipo}
          {envio.motivo ? ` · ${envio.motivo}` : ""}
        </span>
        <span className="text-3">{quando.filter(Boolean).join(" · ")}</span>
      </div>
      <span className={`badge op-selo ${tom}`}>
        <Icone size={12} aria-hidden="true" /> {rotulo}
      </span>
    </li>
  );
}

export function ListaRecentes({ envios }: { envios: EnvioResumo[] }) {
  if (envios.length === 0) return <Vazio icone={<CheckCircle2 size={20} aria-hidden="true" />} titulo="Nenhuma mensagem automática ainda." />;
  return (
    <>
      <p className="op-nota">
        <Info size={14} aria-hidden="true" /> Entrega e leitura só aparecem quando o WhatsApp confirma. Sem confirmação não quer dizer que a pessoa não leu.
      </p>
      <ul className="card op-lista">
        {envios.map((envio) => (
          <ItemEnvio key={envio.id} envio={envio} />
        ))}
      </ul>
    </>
  );
}

export function ListaIncertos({ envios }: { envios: EnvioResumo[] }) {
  if (envios.length === 0) return <Vazio icone={<CheckCircle2 size={20} aria-hidden="true" />} titulo="Nenhum envio incerto." />;
  return (
    <>
      <p className="op-nota">
        <Info size={14} aria-hidden="true" /> O canal não respondeu, então a mensagem pode ter chegado ou não. O Max não repete sozinho.
      </p>
      <ul className="card op-lista">
        {envios.map((envio) => (
          <ItemEnvio key={envio.id} envio={envio} />
        ))}
      </ul>
    </>
  );
}

export const hrefCadastro = (usuarioId: string | null) =>
  `/governanca?tab=usuarios${usuarioId ? `&usuario=${encodeURIComponent(usuarioId)}` : ""}`;

export function ListaSemDestino({ excecoes }: { excecoes: ExcecaoCobranca[] }) {
  if (excecoes.length === 0) return <Vazio icone={<CheckCircle2 size={20} aria-hidden="true" />} titulo="Toda cobrança teve para quem ir." />;
  return (
    <>
      <p className="op-nota">
        <Info size={14} aria-hidden="true" /> A cobrança só vai para pessoa cadastrada e ativa que aceita mensagens.
      </p>
      <ul className="card op-lista">
        {excecoes.map((excecao) => (
          <li key={excecao.id} className="op-item">
            <div className="op-item-corpo">
              <strong>{excecao.acao}</strong>
              <span>
                {excecao.responsavel} · {excecao.subiuPara ? `subiu para ${excecao.subiuPara}` : "ninguém recebeu"}
              </span>
              <span className="text-3">{formatarDataHora(excecao.em)}</span>
              <Link className="op-link" href={hrefCadastro(excecao.usuarioId)}>
                {excecao.usuarioId ? "Abrir cadastro" : "Cadastrar pessoa"}
                <span className="sr-only"> de {excecao.responsavel}</span>
              </Link>
            </div>
            <span className={`badge op-selo ${excecao.subiuPara ? "is-amber" : "is-red"}`}>
              <UserX size={12} aria-hidden="true" /> {MOTIVOS_SEM_DESTINO[excecao.motivo]}
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

function ListaPessoas({
  titulo,
  vazio,
  itens,
}: {
  titulo: string;
  vazio: string;
  itens: Array<{ pessoa: PessoaResumo; detalhe: string }>;
}) {
  return (
    <section className="section">
      <h2 className="section-title">
        {titulo} <span className="text-3">{itens.length}</span>
      </h2>
      {itens.length === 0 ? (
        <p className="op-vazio">{vazio}</p>
      ) : (
        <ul className="card op-lista">
          {itens.map(({ pessoa, detalhe }) => (
            <li key={pessoa.id} className="op-item">
              <div className="op-item-corpo">
                <strong>{pessoa.nome}</strong>
                {pessoa.telefoneMascarado ? <span className="text-3">{pessoa.telefoneMascarado}</span> : null}
              </div>
              <span className="op-item-lado">{detalhe}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function PainelVolume({ volume }: { volume: VolumeResposta }) {
  const mensagens = (total: number) => plural(total, "mensagem", "mensagens");
  return (
    <>
      <div className={`alert ${volume.alerta ? "alert-warn" : "alert-info"}`} role={volume.alerta ? "alert" : undefined}>
        {volume.alerta ? <TriangleAlert size={15} aria-hidden="true" /> : <Info size={15} aria-hidden="true" />}
        <div className="alert-body">
          <div className="alert-title">
            {volume.alerta ? "Alerta: mais de 10% pediram para parar ou não respondem" : "Volume dentro do esperado"}
          </div>
          <div>{resumoVolume(volume)} Não há cota: o Max só mede.</div>
        </div>
      </div>
      <ListaPessoas
        titulo="Pediram para parar"
        vazio="Ninguém pediu para parar."
        itens={volume.parados.map(({ pessoa, em }) => ({ pessoa, detalhe: `desde ${formatarDataHora(em)}` }))}
      />
      <ListaPessoas
        titulo="Receberam 5 ou mais e não responderam"
        vazio="Ninguém nesta situação nos últimos 7 dias."
        itens={volume.silenciosas.map(({ pessoa, quantidade }) => ({ pessoa, detalhe: mensagens(quantidade) }))}
      />
      <ListaPessoas
        titulo="Mensagens por pessoa em 7 dias"
        vazio="Nenhuma mensagem automática nos últimos 7 dias."
        itens={volume.porPessoa.map(({ pessoa, quantidade }) => ({ pessoa, detalhe: mensagens(quantidade) }))}
      />
    </>
  );
}
