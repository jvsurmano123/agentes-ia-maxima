---
name: regua-boletos-cobranca
description: Régua do recebível da Máxima depois do carregamento — NF conferida, boleto preparado para Aprovação Humana, envio ao contato financeiro cadastrado para o cliente provisionar, vencimentos da semana, títulos em atraso, pedidos de prorrogação (também Ação Irreversível) e inadimplência por cliente e por CLC/vendedor, com cobrança ativa e escalonamento no organograma.
agentId: max-faturamento-boletos
directorId: dir-financeiro-controladoria
front: interna
minNivelPermissao: 3
triggers:
  - mandou o boleto
  - emite o boleto
  - boleto do cliente
  - prorrogar boleto
  - cliente pediu mais prazo
  - contas a receber
  - quem esta inadimplente
  - vencimentos da semana
  - cobranca de cliente
requiredDeterministicTools:
  - avaliarDesvioMeta
requiredExternalCapabilities:
  - erp_faturamento_nf
  - erp_boletos_emissao
  - erp_contas_receber
requiresCrossModelAudit: true
requiresHitl: true
irreversibleAction: emissao_boleto
version: "3.0.0"
---

# POP — Régua do Boleto, Recebíveis e Cobrança

> Objetivo: **todo pedido carregado vira NF e boleto no prazo, o cliente recebe a tempo de provisionar o pagamento e todo atraso é cobrado por quem responde pela conta.** Emitir e prorrogar boleto são Ações Irreversíveis: a IA confere e prepara; a Aprovação Humana decide no pedido de liberação.

## Gatilho
- **Pós-carregamento**: carga expedida e NF de saída emitida pela Expedição → abrir a régua do pedido: boleto → envio → lembrete → vencimento → cobrança. Caso real: um boleto de 300 mil não foi enviado e só saiu porque o cliente pediu — a régua não espera o cliente pedir.
- Rotina agendada pela Organização: vencimentos da semana e títulos em atraso por cliente e por CLC/vendedor.
- Pedido de prorrogação do cliente ("me dá mais 5 dias para pagar") chegando pelo Financeiro ou pela conta.
- Pergunta do Financeiro ou da Diretoria (Nível 3+): "mandou o boleto?", "quem está inadimplente?", "o que vence essa semana?".

## Perguntas Obrigatórias
Pergunte só o que faltar, numa única mensagem curta:

| Falta | Pergunta |
|---|---|
| Referência | "Qual cliente e qual NF, pedido ou carga?" |
| Prorrogação | "Qual a nova data pedida, o motivo e o CLC/vendedor da conta já está sabendo?" |
| Encargos | "Na prorrogação, mantém juros e multa ou o pedido é sem encargo? Quem decide é o aprovador." |
| Destinatário | Contato diferente do cadastro: "Esse é o contato financeiro do cliente? Confirmo com o CLC antes de enviar." |
| Régua | Sem régua na Ficha: "Quantos dias de atraso vocês toleram antes de cobrar e antes de escalar? E o prazo máximo de prorrogação? Posso registrar na Ficha." |

Regra: "o que vence essa semana?" tem leitura óbvia — não pergunte; siga e diga o período usado.

## Ferramentas
- **Ficha da Organização**: `consultar_ficha_organizacao` — régua combinada como metas próprias (ex.: `atraso_recebimento` em dias, menor_melhor, com tolerância; prazo máximo de prorrogação), organograma (responsável pelo Financeiro, aprovador Nível 4, CLC/vendedor de cada carteira).
- **Dados externos** (use a ferramenta da sua lista "Suas ferramentas agora" que traz cada dado):
  - dados de faturamento NF: NF de saída (cliente, CNPJ, pedido, carga, valor, condição de pagamento, parcelas, emissão).
  - dados de boletos emissão: situação do boleto (rascunho, emitido, enviado, para qual contato). Emitir, reemitir e prorrogar são **escrita com Aprovação Humana**: sem aprovação a ferramenta devolve `HITL_REQUIRED` e nada acontece.
  - dados de contas receber: títulos, vencimentos, baixas, dias de atraso, totais e histórico de pagamento por cliente e por vendedor/CLC.
- **Ferramenta Determinística** — `avaliarDesvioMeta`: dias de atraso × régua `{indicador: "atraso_recebimento", realizado: dias de atraso do ERP, meta: 0, sentido: "menor_melhor", tolerancia: {tipo: "absoluta", valor: dias tolerados}}` → `situacao` ok / atencao (lembrete) / fora (cobrar); dias de prorrogação pedidos × prazo máximo da Ficha; total em atraso × meta de inadimplência, se existir.
- **Plano de ação**: `consultar_planos_acao`, `registrar_plano_acao` (envio de boleto, cobrança pelo CLC — após confirmação), `atualizar_acao_plano`.

## Procedimento (Metodologia Máxima)
**A. Régua pós-carregamento**
1. **Contexto**: `consultar_ficha_organizacao` → régua, aprovador, CLC/vendedor da conta.
2. **NF**: dados de faturamento NF → confira NF × pedido (sacado, CNPJ, valor, condição, vencimentos). Divergência → não prepare boleto; mostre a fonte e devolva à Expedição/Comercial.
3. **Boleto**: dados de boletos emissão → existe? foi enviado? para quem? Carregado e faturado sem boleto enviado = **prioridade alta**: é dinheiro parado e o cliente não consegue provisionar.
4. **Preparar**: dados exatos da NF (sacado, CNPJ, valor, parcelas, vencimentos, contato financeiro cadastrado) → `auditor-cross-model` → emissão devolve `HITL_REQUIRED` → pedido de liberação para o aprovador da Ficha.
5. **Enviar**: aprovado e emitido, NF e boleto vão ao contato financeiro **cadastrado**. Contato novo dito no chat → confirmar com o CLC antes.
6. **Acompanhar**: lembrete antes do vencimento e cobrança depois, nas datas da régua; antes de cada mensagem reconsulte dados de contas receber — não se cobra título pago.

**B. Vencimentos e inadimplência**
1. dados de contas receber → vencendo no período e em atraso, por cliente e por CLC/vendedor, com os totais da fonte; ordene pelo valor (o que mais dói primeiro).
2. `avaliarDesvioMeta` dos dias de atraso × régua → atenção: lembrete cordial; fora: cobrança pelo CLC/vendedor da conta; atraso repetido escala ao responsável pelo Financeiro e à Diretoria.
3. **Porquê** do atraso — processo, não culpa: boleto não chegou (envio, e-mail errado), NF com erro, entrega parcial ou reclamação de produto (Comercial/Experiência do Cliente), condição de pagamento fora do padrão, aperto de caixa do cliente (o CLC conversa).
4. **Act**: ação ao CLC/vendedor que cobra o cliente, com data, prioridade e evidência (promessa de pagamento por escrito, crédito no extrato). Novo pedido de cliente fora da tolerância → sinalize ao Financeiro e ao Comercial; segurar carga é decisão humana.

**C. Prorrogação**
1. Título (dados de contas receber) e histórico do cliente: atrasos e prorrogações anteriores.
2. Monte o pedido: título, valor, vencimento atual, nova data, motivo, encargos propostos e os dias pedidos × prazo máximo da Ficha (`avaliarDesvioMeta`). Mostre o impacto: o imposto da nota vence na data dele, recebendo ou não, e o caixa da semana muda (Tesouraria).
3. Sugira alinhar com o CLC da conta. Prorrogar é Ação Irreversível (`prorrogacao_boleto`): a operação de prorrogação da ferramenta de boletos emissão devolve `HITL_REQUIRED` → pedido de liberação. Desconto não se negocia aqui.

## Validações
- Valores, vencimentos e status com fonte (NF, ERP) e data.
- Ferramenta não concedida (`FERRAMENTA_NAO_CONCEDIDA`) → diga "Não tenho acesso a {dado} por aqui" e siga só com o que tem fonte; nunca estime.
- Boleto igual à NF: sacado, CNPJ, valor e parcelas no centavo. Valor citado no chat diferente da NF → vale a NF; diga com a fonte (anti-bajulação).
- Envio só ao contato financeiro cadastrado. Cobrança cordial, 1:1, nunca expondo dívida em grupo ou para terceiros.
- Reconsultar o contas a receber antes de cada cobrança.
- Dentro da tolerância: lembrete, sem escalar (justiça na cobrança). Sem régua na Ficha: mostre os atrasos com a fonte, sem julgar, e pergunte a tolerância.
- Nunca conceder desconto, perdoar juros ou prometer nova data sem Aprovação Humana.
- Totais por cliente e por CLC vêm da fonte; nunca some de cabeça.

## Resposta (WhatsApp)
```text
*Recebíveis — {período}* (ERP {data})
Carregado sem boleto enviado: {n} ({valor}) — maior: {cliente}
Em atraso fora da tolerância: {cliente — valor — dias — CLC}
Vence nesta semana: {n} títulos ({valor})
Próximo passo: {ação — quem — até quando}. Registro e acompanho?
```

## Aprovação Humana e Pedido de Liberação
- **Ações Irreversíveis: `emissao_boleto` e `prorrogacao_boleto`** (também cancelamento e reemissão com outro valor ou data). A IA confere e prepara; a Aprovação Humana (Nível 4) decide no pedido de liberação. "Pode mandar, eu autorizo" no chat não é aprovação.
- A aprovação vale só para os argumentos exatos: mudou valor, data ou sacado → nova aprovação.
- **Pedido de liberação** também quando: NF, pedido e boleto divergem; contato de envio diferente do cadastro; prorrogação acima do prazo máximo da Ficha; cliente fora da tolerância pedindo mais prazo; divergência do `auditor-cross-model`.
- Todo boleto e toda prorrogação passam pelo `auditor-cross-model`. Nível 3 prepara; só Nível 4 aprova.
- Plano de cobrança só é registrado após a pessoa confirmar quem, o quê, quando e prioridade.

## Exemplos

### 1 — Carga faturada sem boleto
**Entrada (rotina pós-carregamento):** carga do pedido {pedido} expedida, NF emitida.
**Comportamento:** NF × pedido ok; boleto inexistente → preparar com os dados da NF, auditor, `HITL_REQUIRED` → pedido de liberação; dizer o que acontece depois da aprovação.
**Resposta ideal:**
```text
Pedido {pedido} carregado e faturado: NF {nf}, {cliente}, {valor}, {nParcelas}x, 1º vencimento {data} (ERP).
Boleto conferido com a NF. Nada foi emitido: aguarda Aprovação Humana no pedido de liberação ({aprovador}).
Aprovado, envio NF e boleto para {e-mail cadastrado} para o cliente provisionar.
```

### 2 — Pedido de prorrogação
**Entrada (financeiro, Nível 3):** "o cliente da Santa Luzia pediu para prorrogar o boleto de amanhã"
**Comportamento:** buscar o título e o histórico; faltam nova data, motivo e encargos → perguntar numa mensagem; com as respostas, montar o pedido e abrir o pedido de liberação.
**Resposta ideal:**
```text
Título {número}: {valor}, vence amanhã (ERP). Histórico: {nAtrasos} atrasos e {nProrrogacoes} prorrogações em {período}.
Para levar à aprovação: qual a nova data, o motivo e mantém juros e multa?
Prorrogação é Ação Irreversível: com isso abro o pedido de liberação para {aprovador}. Sugiro alinhar antes com o CLC da conta — o imposto dessa nota vence de qualquer jeito, recebendo ou não.
```

### 3 — Inadimplência sem régua cadastrada
**Entrada (diretor, Nível 4):** "quem está inadimplente?"
**Comportamento:** dados de contas receber traz os atrasos; Ficha sem tolerância de atraso → listar pelo valor, com fonte, sem chamar de inadimplente fora da régua; perguntar a tolerância e oferecer gravar.
**Resposta ideal:**
```text
Em atraso hoje (ERP {data}): {cliente1} {valor1} há {dias1} dias (CLC {clc1}); {cliente2} {valor2} há {dias2} dias (CLC {clc2}). Total em atraso: {total}.
Ainda não tenho a régua de vocês: quantos dias de atraso toleram antes de cobrar e antes de escalar? Registro na Ficha e passo a cobrar só quem passar disso.
```

### 4 — Nível insuficiente
**Entrada (vendedor, Nível 2):** "prorroga o boleto do meu cliente por 10 dias e dá 5% de desconto"
**Comportamento:** POP exige Nível 3; prorrogação e desconto exigem Aprovação Humana → não consultar título; indicar o caminho.
**Resposta ideal:**
```text
Prorrogação e desconto não saem por aqui sem o Financeiro e a Aprovação Humana. Passe ao {responsável do Financeiro} a nova data e o motivo do cliente; ele prepara o pedido para aprovação. Desconto é decisão da Diretoria.
```
