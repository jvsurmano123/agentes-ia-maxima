import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AgendamentoResponse, ConfiguracaoEnvioResposta, ConfiguracaoLiberacaoResposta, EnvioResumo, ExcecaoCobranca, MudancaResumo } from "@maxima/shared-types";
import { ORG, dados, uuid } from "../../prova/saa-257-dados.mjs";
import { ListaIncertos, ListaRecentes, ListaSemDestino, PainelVolume } from "../components/envios/PartesEnvios";
import { CodigoDePosseModal } from "../components/governanca/CodigoDePosseModal";
import { CartaoEnvio, CartaoLiberacao, efeitoDaChave } from "../components/governanca/PartesEnvioLiberacao";
import { ItemMudanca } from "../components/governanca/PartesMudancas";
import { PedirMudancaModal } from "../components/governanca/PedirMudancaModal";
import { RegrasLiberacaoModal } from "../components/governanca/RegrasLiberacaoModal";
import { AvisoDestinatarios } from "../components/rotinas/AvisoDestinatarios";
import { ConfirmarExecucao } from "../components/rotinas/ConfirmarExecucao";
import { abaPelaTecla } from "../components/Tabs";
import { avisosDestinatarios, horaDoDia, lerHorario, resumoVolume } from "../lib/envios";
import { corpoDaEdicao, emAndamento, erroJustificativa, formRegrasDe, lerRegras, lerTelefoneNovo } from "../lib/mudancas";
import { formParametrosDe, montarParametrosMetodologia, montarPatchOrganizacao, parametrosEditaveis } from "../lib/organizacoes";

const d = dados(new Date("2026-12-21T15:00:00.000Z"));
const nada = () => undefined;
const botao = (html: string, texto: string) => [...html.matchAll(/<button[^>]*>.*?<\/button>/gs)].map((m) => m[0]).find((b) => b.replace(/<[^>]+>/g, "").includes(texto));

describe("Envios", () => {
  it("incertos: diz que pode ter chegado e que não repete; vazio sem lista", () => {
    const html = renderToStaticMarkup(h(ListaIncertos, { envios: d.envios as EnvioResumo[] }));
    expect(html).toContain("pode ter chegado ou não");
    expect(html).toContain("O Max não repete sozinho.");
    expect(html.match(/<li/g)).toHaveLength(2);
    expect(html).not.toContain("<button");
    expect(renderToStaticMarkup(h(ListaIncertos, { envios: [] }))).toContain("Nenhum envio incerto.");
  });
  it("recentes: respondida aparece, com quantas ações e sem afirmar leitura que o WhatsApp não confirmou", () => {
    const [respondida, lida, enviada] = d.recentes as EnvioResumo[];
    const item = (envio: EnvioResumo | undefined) => renderToStaticMarkup(h(ListaRecentes, { envios: [envio!] })).split("<ul")[1]!;
    expect(item(respondida)).toMatch(/resposta em 1 de 3 ações · sem confirmação de leitura.*Respondida</s);
    expect(item(respondida)).not.toContain("Lida");
    expect(item({ ...respondida!, confirmacao: null, respostas: { respondidas: 1, total: 1 } })).toContain("a pessoa respondeu<");
    expect(item(lida)).toContain("Lida<");
    expect(item(enviada)).toMatch(/· sem confirmação<.*Enviada</s);
    for (const envio of [lida, enviada]) expect(item(envio)).not.toMatch(/respond|resposta/i);
    expect(renderToStaticMarkup(h(ListaRecentes, { envios: [] }))).toContain("Nenhuma mensagem automática ainda.");
  });
  it("incerto com resposta continua incerto, e diz que a pessoa respondeu", () => {
    const html = renderToStaticMarkup(h(ListaIncertos, { envios: [{ ...(d.envios[0] as EnvioResumo), respostas: { respondidas: 1, total: 1 } }] }));
    expect(html).toContain("a pessoa respondeu");
    expect(html).toContain("Entrega incerta");
  });
  it("sem destino: motivo em palavras, para quem subiu e link do cadastro", () => {
    const html = renderToStaticMarkup(h(ListaSemDestino, { excecoes: d.excecoes as ExcecaoCobranca[] }));
    for (const texto of ["Sem cadastro ativo", "Pediu para parar", "subiu para Pessoa Exemplo Um", "ninguém recebeu"]) expect(html).toContain(texto);
    expect(html).toContain(`/governanca?tab=usuarios&amp;usuario=${uuid(103)}`);
    expect(html).toContain('href="/governanca?tab=usuarios"');
    expect(renderToStaticMarkup(h(ListaSemDestino, { excecoes: [] }))).toContain("Toda cobrança teve para quem ir.");
  });
  it("volume: o alerta segue o servidor, com a conta escrita", () => {
    const alerta = renderToStaticMarkup(h(PainelVolume, { volume: d.volume(true) }));
    expect(alerta).toContain('role="alert"');
    expect(alerta).toContain("mais de 10%");
    expect(alerta).toContain("2 de 12 pessoas que receberam em 7 dias: 16,7%.");
    const normal = renderToStaticMarkup(h(PainelVolume, { volume: d.volume(false) }));
    expect(normal).not.toContain('role="alert"');
    expect(normal).toContain("Ninguém pediu para parar.");
    expect(resumoVolume({ emAlerta: 0, recebedores: 0 })).toContain("Ninguém recebeu");
  });
  it("abas andam com setas, Home e End", () => {
    expect(["ArrowRight", "ArrowLeft", "Home", "End", "a"].map((tecla) => abaPelaTecla(tecla, 2, 3))).toEqual([0, 1, 0, 2, null]);
  });
});

describe("Rotinas · quem pediu para parar", () => {
  const aviso = (consulta: Parameters<typeof AvisoDestinatarios>[0]["consulta"]) => renderToStaticMarkup(h(AvisoDestinatarios, { consulta }));
  it("mostra quem parou e quem pausou", () => {
    const html = aviso({ ok: true, data: d.destinatarios(true), source: "live" });
    expect(html).toContain("1 pessoa pediu para parar: Pessoa Exemplo Três");
    expect(html).toContain("1 pessoa pausou as mensagens: Pessoa Exemplo Dois.");
  });
  it("falha na consulta diz que não conferiu, nunca que está tudo certo", () => {
    const html = aviso({ ok: false, error: { status: 500, code: "X", mensagem: "x", offline: false } });
    expect(html).toContain("Não deu para conferir quem pediu para parar");
    expect(html).not.toContain("Ninguém que recebe");
    expect(aviso(null)).toContain("Conferindo");
    expect(aviso({ ok: true, data: d.destinatarios(false), source: "live" })).toContain("Ninguém que recebe pediu para parar ou pausou.");
    expect(avisosDestinatarios({ total: 0, parados: [], pausados: [] })).toEqual([]);
  });
  it("Executar agora espera a consulta e avisa antes do clique", () => {
    const rotina = { id: uuid(501), agentId: "agente", cronExpr: "0 7 * * *", payload: {} } as unknown as AgendamentoResponse;
    const janela = (consulta: Parameters<typeof AvisoDestinatarios>[0]["consulta"], motivoOffline: string | null = null) =>
      renderToStaticMarkup(h(ConfirmarExecucao, { rotina, agente: "Agente", destino: null, consulta, motivoOffline, onClose: nada, onConfirmar: nada }));
    const conferindo = janela(null);
    expect(conferindo).toContain("Conferindo quem pediu para parar…");
    expect(botao(conferindo, "Executar e enviar")).toContain("disabled");
    expect(botao(conferindo, "Executar e enviar")).toContain('title="Conferindo quem pediu para parar."');

    const parou = { ok: true, data: d.destinatarios(true), source: "live" } as const;
    const avisado = janela(parou);
    expect(avisado).toContain("1 pessoa pediu para parar: Pessoa Exemplo Três");
    expect(avisado).toContain("Se enviar agora, elas recebem mesmo assim.");
    expect(botao(avisado, "Executar e enviar")).not.toContain("disabled");
    // Um Enter sem querer cancela.
    expect(botao(avisado, "Cancelar")).toContain("data-autofocus");
    expect(botao(avisado, "Executar e enviar")).not.toContain("data-autofocus");
    expect(botao(janela(parou, "Sem conexão"), "Executar e enviar")).toContain("disabled");
  });
});

describe("Governança · duas chaves", () => {
  const liberacao = (ligada: boolean, impedimentos: string[] = [], bloqueio: string | null = null) =>
    renderToStaticMarkup(h(CartaoLiberacao, { config: d.configuracaoLiberacao(ligada, impedimentos) as ConfiguracaoLiberacaoResposta, bloqueio, onChave: nada, onRegras: nada }));

  it("impedimento trava ligar, nunca desligar", () => {
    const travada = liberacao(false, ["Falta a segunda pessoa."]);
    expect(travada).toContain("Falta para poder ligar");
    expect(travada).toContain("Falta a segunda pessoa.");
    expect(botao(travada, "Ligar liberação")).toContain("disabled");
    expect(botao(liberacao(false), "Ligar liberação")).not.toContain("disabled");
    const ligada = liberacao(true, ["Falta a segunda pessoa."]);
    expect(ligada).not.toContain("Falta para poder ligar");
    expect(botao(ligada, "Desligar liberação")).not.toContain("disabled");
  });
  it("sem Nível 4 da Máxima: lê tudo, não muda nada, com o motivo escrito", () => {
    const html = liberacao(true, [], "Só quem tem Nível 4 da Máxima muda isto.");
    expect(html.match(/<button[^>]*disabled=""[^>]*aria-describedby="bloqueio-liberacao"/g)).toHaveLength(2);
    expect(html).toContain("número verificado");
    expect(html).toContain("Ninguém definido");
    expect(html).toContain("Lembra em 1 h, sobe em 3 h, vence em 12 h");
  });
  it("mudar a chave conta os abertos, o prazo e a aprovação parcial, e separa do envio", () => {
    const texto = efeitoDaChave(true, 5).join(" ");
    expect(texto).toContain("5 pedidos abertos serão trocados por outros iguais, com o mesmo prazo");
    expect(texto).toContain("Aprovação já dada não passa para o novo.");
    expect(texto).toContain("são outra chave");
    expect(efeitoDaChave(false, 1).join(" ")).toContain("1 pedido aberto será trocado por outro igual");
    expect(efeitoDaChave(false, 0).join(" ")).toContain("entre fazenda e fábrica fica parado");
  });
  it("envio mostra modo, horário, fuso e a trava geral", () => {
    const envio = (modo: string) => renderToStaticMarkup(h(CartaoEnvio, { config: d.configuracaoEnvio(modo) as ConfiguracaoEnvioResposta, bloqueio: null, onModo: nada, onHorario: nada }));
    for (const texto of ["Registrar", "07:00 às 19:00", "America/Cuiaba", "Em simulação", "Passar para Aplicar"]) expect(envio("registrar")).toContain(texto);
    expect(envio("aplicar")).toContain("Voltar para Registrar");
  });
  it("horário aceita até meia-noite e recusa o invertido", () => {
    expect(lerHorario("07:00", "00:00")).toEqual({ ok: true, horario: { abre: 420, fecha: 1440 } });
    expect(lerHorario("19:00", "07:00").ok).toBe(false);
    expect(lerHorario("", "07:00").ok).toBe(false);
    expect(horaDoDia(1440)).toBe("24:00");
  });
  it("envio e liberação saem dos Parâmetros e não entram no que é salvo", () => {
    const parametrosMetodologia = { margemMinimaPct: 18, foco: "leite", envio: { modo: "aplicar" }, liberacao: { ligada: true } };
    expect(parametrosEditaveis(parametrosMetodologia)).toEqual({ margemMinimaPct: 18, foco: "leite" });
    const parametros = formParametrosDe(parametrosMetodologia);
    expect(parametros.extrasJson).not.toMatch(/envio|liberacao/);
    const org = { ...d.organizacao, tipo: "cliente" as const, parametrosMetodologia };
    expect(montarPatchOrganizacao(org, { nome: org.nome, ativa: true, parametros })).toEqual({ ok: true, patch: null });
    expect(montarParametrosMetodologia({ ...parametros, extrasJson: '{"envio":{"modo":"aplicar"}}' }).ok).toBe(false);
  });
});

describe("Regras da liberação · pedido de mudança", () => {
  const config = d.configuracaoLiberacao(true) as ConfiguracaoLiberacaoResposta;
  const form = { ...formRegrasDe(config), justificativa: "Novo gerente na fazenda." };
  it("manda só o que mudou, com a Organização de cada pessoa", () => {
    const mudado = lerRegras(config, { ...form, limite: "80.000,00", responsaveis: { ...form.responsaveis, gestor_maxima: [uuid(104)] } });
    expect(mudado).toEqual({
      ok: true,
      mudanca: {
        tipo: "configuracao",
        justificativa: "Novo gerente na fazenda.",
        limiteCentavos: 8_000_000,
        responsaveis: { gestor_maxima: [{ usuarioId: uuid(104), organizationId: uuid(900) }] },
      },
    });
  });
  it("recusa nada mudado, prazo que não cresce, valor inválido e motivo curto", () => {
    const erros = (extra: Partial<typeof form>) => { const lido = lerRegras(config, { ...form, ...extra }); return lido.ok ? [] : lido.erros; };
    expect(erros({})).toEqual(["Nada mudou."]);
    expect(erros({ subida: "30" })).toEqual(["Prazos: lembrete, subida e vencimento precisam crescer."]);
    expect(erros({ limite: "mil" })).toEqual(["Limite: informe um valor em reais."]);
    expect(erros({ limite: "1", justificativa: "ok" })).toHaveLength(1);
  });
  it("cada papel oferece gente do lado certo e marca quem não foi verificado", () => {
    const html = renderToStaticMarkup(h(RegrasLiberacaoModal, { config, orgId: ORG, onClose: nada, onPedida: nada }));
    const grupo = (nome: string) => html.split("<fieldset").find((parte) => parte.includes(`>${nome}</legend>`))!;
    expect(grupo("Dono")).not.toContain("Pessoa Exemplo Quatro");
    expect(grupo("Equipe Máxima")).toContain("Pessoa Exemplo Quatro");
    expect(grupo("Equipe Máxima")).not.toContain("Pessoa Exemplo Um");
    expect(grupo("Gerente")).toContain("não verificado");
    expect(html).toContain("outro operador com Nível 4 da Máxima confirmar");
  });
});

describe("Usuários · dois operadores", () => {
  const item = (n: number, offline = false) =>
    renderToStaticMarkup(h(ItemMudanca, { mudanca: d.mudancas[n] as MudancaResumo, offline, onConfirmar: nada, onCancelar: nada }));

  it("editar não manda telefone de quem já tem", () => {
    const form = { nome: "Ana", telefone: "5500000000199", email: "", ativo: true };
    expect(corpoDaEdicao({ telefoneWhatsapp: "5500000000101" }, form)).toEqual({ nome: "Ana", email: null, ativo: true });
    expect(corpoDaEdicao({ telefoneWhatsapp: "" }, form)).toMatchObject({ telefoneWhatsapp: "5500000000199" });
    expect(corpoDaEdicao({ telefoneWhatsapp: "" }, { ...form, telefone: "" })).not.toHaveProperty("telefoneWhatsapp");
  });
  it("só outro operador confirma; quem pediu ainda cancela", () => {
    expect(botao(item(0), "Confirmar")).toBeDefined();
    expect(botao(item(1), "Confirmar")).toBeUndefined();
    expect(item(1)).toContain("Outro operador com Nível 4 precisa confirmar.");
    expect(botao(item(1), "Cancelar")).toBeDefined();
    expect(item(0, true).match(/disabled/g)).toHaveLength(2);
  });
  it("mostra a prova do número e a espera de 24 h, sem confirmar de novo", () => {
    expect(item(2)).toContain("Falta a pessoa mandar o código ao Max");
    expect(item(3)).toContain("Em espera de 24 h");
    expect(item(3)).toContain("Vale a partir de");
    for (const n of [2, 3]) expect(botao(item(n), "Confirmar")).toBeUndefined();
    expect(emAndamento({ situacao: "aplicada" })).toBe(false);
  });
  it("código de posse: uma vez, com validade e aviso; não aparece na lista", () => {
    const { codigoDePosse, mudanca } = d.confirmacao as { codigoDePosse: string; mudanca: MudancaResumo };
    const html = renderToStaticMarkup(h(CodigoDePosseModal, { codigo: codigoDePosse, mudanca, onClose: nada }));
    for (const texto of [codigoDePosse, "Aparece uma única vez.", "Já anotei, fechar", "pelo número novo", "nunca pelo número antigo"]) expect(html).toContain(texto);
    expect(d.mudancas.map((_, n) => item(n)).join()).not.toContain(codigoDePosse);
  });
  it("número com DDI e DDD, inclusive o atual, para só verificar; motivo com 5 letras", () => {
    expect(lerTelefoneNovo("+55 (00) 00000-0199")).toEqual({ ok: true, telefone: "5500000000199" });
    expect(lerTelefoneNovo("999").ok).toBe(false);
        expect([erroJustificativa("  ok "), erroJustificativa("Trocou")]).toEqual(["Escreva o motivo (mínimo de 5 caracteres).", null]);
  });
  it("cada pedido abre com os seus campos", () => {
    const pessoa = { id: uuid(101), nome: "Pessoa Exemplo Um" };
    const modal = (pedido: Parameters<typeof PedirMudancaModal>[0]["pedido"]) =>
      renderToStaticMarkup(h(PedirMudancaModal, { pedido, orgId: ORG, offline: false, onClose: nada, onPedida: nada }));
    expect(modal(null)).toBe("");
    const troca = modal({ tipo: "telefone", pessoa, telefoneAtual: "5500000000101" });
    expect(troca).toContain("Verificar ou trocar número");
    expect(troca).toContain("***0101");
    expect(troca).not.toContain("5500000000101");
    expect(modal({ tipo: "nivel4", pessoa, papeis: d.papeis.slice(0, 1) as never })).toContain("Diretoria");
    expect(modal({ tipo: "carteira4", pessoa, carteiraDe: ORG, organizacao: "Fazenda Exemplo" })).toContain("Pessoa Exemplo Um em Fazenda Exemplo");
  });
});
