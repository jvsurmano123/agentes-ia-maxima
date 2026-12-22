/**
 * Capturas da SAA-257: cada cena é uma URL, um estado e os passos até ele. Rodar no Actions, com o Admin em
 * `ADMIN_WEB_AUTH_DISABLED=true` e `**\/api/studio/**` interceptado; nenhum servidor atrás.
 *
 * `respostas`: "MÉTODO caminho" depois de `/api/admin/organizacoes/:orgId`; caminho com "/api" ou "/health" é inteiro.
 * Valor `{ status, json }` responde; `"sem_conexao"` aborta a chamada. O que não estiver na lista responde 404.
 * `passos`: `clicar` por papel e nome acessível, `preencher` por rótulo, `escolher` opção de um select, `esperar` texto.
 */
import { dados, uuid } from "./saa-257-dados.mjs";

export const LARGURAS = [390, 1280];
/** Só confere que não há rolagem lateral. */
export const LARGURA_MINIMA = 320;

const ok = (json) => ({ status: 200, json });
const erro = (status, error, mensagem, extra = {}) => ({ status, json: { error, mensagem, ...extra } });
const clicar = (papel, nome) => ({ clicar: { papel, nome } });
const preencher = (rotulo, texto) => ({ preencher: { rotulo, texto } });
const escolher = (rotulo, opcao) => ({ escolher: { rotulo, opcao } });
const esperar = (texto) => ({ esperar: texto });

export function roteiro(agora = new Date()) {
  const d = dados(agora);
  const base = (ligada = true) => ({
    "GET /health": ok({ status: "ok" }),
    "GET /api/admin/organizacoes": ok({ organizacoes: [d.organizacao] }),
    "GET /liberacoes": ok(d.lista(ligada)),
    ...Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`GET /liberacoes/${uuid(i + 1)}`, ok(d.detalhe(i + 1, ligada))])),
    "GET /liberacao/configuracao": ok(d.configuracaoLiberacao(ligada)),
    "GET /envio/configuracao": ok(d.configuracaoEnvio("registrar")),
    "GET /mudancas": ok({ mudancas: d.mudancas }),
    "GET /envios?aba=incertos": ok({ envios: d.envios }),
    "GET /envios?aba=recentes": ok({ envios: d.recentes }),
    "GET /envios?aba=sem_destino": ok({ excecoes: d.excecoes }),
    "GET /envios/volume": ok(d.volume(true)),
    "GET /usuarios": ok({ usuarios: d.usuarios }),
    "GET /papeis": ok({ papeis: d.papeis }),
    "GET /unidades": ok({ unidades: [] }),
    "GET /agentes": ok({ agentes: [d.agente] }),
    "GET /skills": ok({ skills: [] }),
    "GET /agendamentos": ok({ agendamentos: [d.rotina] }),
    "GET /whatsapp/grupos": ok({ grupos: [] }),
    [`GET /agendamentos/${uuid(501)}/destinatarios`]: ok(d.destinatarios(true)),
  });
  const cena = (nome, url, { ligada, respostas = {}, passos = [] } = {}) => ({ nome, url, respostas: { ...base(ligada), ...respostas }, passos });
  const pedido = (n) => `/liberacoes?id=${uuid(n)}`;
  const semAcesso = erro(403, "NIVEL_INSUFICIENTE", "Seu Nível nesta Organização é 1.");
  const falha = erro(500, "ERRO_INTERNO", "Falha ao ler os dados.");
  const vazia = (ligada) => ok({ ligada, pedidos: [], contagens: {} });
  const secao = "/governanca#envio-e-liberacao";
  const usuarios = "/governanca?tab=usuarios";

  return [
    cena("liberacoes-ligada-lista", "/liberacoes", { passos: [esperar("Liberação pelo WhatsApp ligada")] }),
    cena("liberacoes-desligada-lista", "/liberacoes", { ligada: false, passos: [esperar("Liberação pelo WhatsApp desligada")] }),
    cena("liberacoes-vazia", "/liberacoes", { respostas: { "GET /liberacoes": vazia(true) }, passos: [esperar("Nenhum pedido aguardando decisão.")] }),
    cena("liberacoes-erro", "/liberacoes", { respostas: { "GET /liberacoes": falha }, passos: [esperar("Não foi possível carregar os pedidos")] }),
    cena("liberacoes-sem-permissao", "/liberacoes", { respostas: { "GET /liberacoes": semAcesso }, passos: [esperar("Você não tem acesso")] }),
    cena("liberacoes-sem-conexao", "/liberacoes", { respostas: { "GET /liberacoes": "sem_conexao" }, passos: [esperar("Sem conexão com o servidor")] }),
    cena("pedido-ligada-reenviar", pedido(1), { passos: [esperar("Reenviar aviso")] }),
    cena("pedido-desligada-1-de-2", pedido(2), { ligada: false, passos: [esperar("Falta 1 pessoa diferente.")] }),
    cena("pedido-desligada-aprovar", pedido(2), { ligada: false, passos: [clicar("button", "Aprovar"), esperar("Aprovar este pedido?")] }),
    cena("pedido-desligada-sem-motivo", pedido(2), { ligada: false, passos: [clicar("button", "Rejeitar"), esperar("Escreva o motivo da rejeição")] }),
    cena("pedido-b2b-parado", pedido(3), { ligada: false, passos: [esperar("Parado até ligar a liberação")] }),
    cena("pedido-valor-nao-lido", pedido(4), { ligada: false, passos: [esperar("conta como acima do limite")] }),
    cena("pedido-incerto", pedido(6), { passos: [esperar("A ação pode ter sido feita ou não")] }),
    cena("pedido-proprio", pedido(7), { passos: [esperar("Pediu e liberou o próprio pedido")] }),
    cena("pedido-409-mantem-texto", pedido(2), {
      ligada: false,
      respostas: { [`POST /liberacoes/${uuid(2)}/decidir`]: erro(409, "CONFLITO", "Outra pessoa decidiu este pedido agora.") },
      passos: [preencher("Motivo (obrigatório para rejeitar)", "Preço fora da tabela."), clicar("button", "Rejeitar"), esperar("Este pedido mudou enquanto você olhava")],
    }),
    cena("pedido-nao-encontrado", pedido(99), { passos: [esperar("Pedido não encontrado nesta Organização")] }),
    cena("endereco-antigo", `/telas-vermelhas?id=${uuid(1)}`, { passos: [esperar("Reenviar aviso")] }),

    cena("envios-incertos", "/envios", { passos: [esperar("Entrega incerta")] }),
    cena("envios-recentes", "/envios?aba=recentes", { passos: [esperar("Respondida")] }),
    cena("envios-sem-destino", "/envios?aba=sem_destino", { passos: [esperar("Pediu para parar")] }),
    cena("envios-volume-alerta", "/envios?aba=volume", { passos: [esperar("Alerta: mais de 10%")] }),
    cena("envios-volume-normal", "/envios?aba=volume", { respostas: { "GET /envios/volume": ok(d.volume(false)) }, passos: [esperar("Volume dentro do esperado")] }),
    cena("envios-vazio", "/envios", { respostas: { "GET /envios?aba=incertos": ok({ envios: [] }) }, passos: [esperar("Nenhum envio incerto.")] }),
    cena("envios-sem-permissao", "/envios", { respostas: { "GET /envios?aba=incertos": semAcesso }, passos: [esperar("Você não tem acesso")] }),

    cena("chaves-registrar-ligada", secao, { passos: [esperar("São duas chaves independentes")] }),
    cena("chaves-com-impedimento", secao, {
      ligada: false,
      respostas: { "GET /liberacao/configuracao": ok(d.configuracaoLiberacao(false, ["Falta a segunda pessoa.", "O número da equipe Máxima não foi verificado."])) },
      passos: [esperar("Falta para poder ligar")],
    }),
    cena("chave-ligar", secao, { ligada: false, passos: [clicar("button", "Ligar liberação"), esperar("5 pedidos abertos serão trocados")] }),
    cena("chave-desligar", secao, { passos: [clicar("button", "Desligar liberação"), esperar("5 pedidos abertos serão trocados")] }),
    cena("envio-aplicar", secao, { passos: [clicar("button", "Passar para Aplicar"), esperar("Passar para Aplicar?")] }),
    cena("envio-horario", secao, { passos: [clicar("button", "Mudar horário"), esperar("Usar o padrão (7h às 19h)")] }),
    cena("regras-pedir-mudanca", secao, { passos: [clicar("button", "Pedir mudança de regras"), esperar("Pedir duas pessoas acima de")] }),

    cena("usuarios-aguardando-segundo", usuarios, { passos: [esperar("Aguardando segundo operador")] }),
    cena("usuarios-editar", usuarios, { passos: [clicar("button", "Editar Pessoa Exemplo Dois"), esperar("Verificar ou trocar número")] }),
    cena("usuarios-pedir-troca", usuarios, {
      passos: [clicar("button", "Editar Pessoa Exemplo Dois"), clicar("button", "Verificar ou trocar número"), preencher("Número", "5500000000199"), preencher("Motivo", "Trocou de aparelho.")],
    }),
    cena("usuarios-pedir-nivel4", usuarios, {
      passos: [clicar("button", "Editar Pessoa Exemplo Dois"), clicar("button", "Pedir Nível 4"), escolher("Papel de Nível 4", "Diretoria"), preencher("Motivo", "Passa a aprovar propostas.")],
    }),
    cena("usuarios-confirmar", usuarios, { passos: [clicar("button", "Confirmar a mudança de Pessoa Exemplo Um"), esperar("O número antigo para de decidir agora")] }),
    cena("usuarios-codigo-de-posse", usuarios, {
      respostas: { [`POST /mudancas/${uuid(201)}/confirmar`]: ok(d.confirmacao) },
      passos: [clicar("button", "Confirmar a mudança de Pessoa Exemplo Um"), clicar("button", "Confirmar mudança"), esperar("Aparece uma única vez.")],
    }),

    cena("rotina-quem-parou", "/rotinas", { passos: [clicar("button", /^Executar agora a Rotina/), esperar("Há quem não quer mensagem")] }),
    cena("rotina-nao-conferiu", "/rotinas", {
      respostas: { [`GET /agendamentos/${uuid(501)}/destinatarios`]: falha },
      passos: [clicar("button", /^Executar agora a Rotina/), esperar("Não deu para conferir quem pediu para parar")],
    }),

    cena("rotina-com-falhas", "/rotinas", {
      respostas: { "GET /agendamentos": ok({ agendamentos: [{ ...d.rotina, ultimaOcorrencia: d.ocorrencia("com_falhas", null) }] }) },
      passos: [esperar("Concluída com falhas")],
    }),
    cena("rotina-nao-saiu", "/rotinas", {
      respostas: { "GET /agendamentos": ok({ agendamentos: [{ ...d.rotina, ultimaOcorrencia: d.ocorrencia("nao_executada", "Conteúdo restrito não vai a grupo") }] }) },
      passos: [esperar("Não saiu")],
    }),
    cena("concessoes-recusas", "/ferramentas", {
      respostas: { "GET /concessoes": ok({ concessoes: [d.concessao] }), "GET /concessoes/avisos": ok({ avisos: [d.avisoDaConcessao] }) },
      passos: [esperar("Recusou 3 chamadas nas últimas 24 h")],
    }),

    cena("visao-geral", "/", { passos: [esperar("Pedidos de liberação abertos")] }),
    cena("visao-geral-sem-permissao", "/", { respostas: { "GET /liberacoes": semAcesso }, passos: [esperar("Você não tem acesso")] }),
  ];
}
