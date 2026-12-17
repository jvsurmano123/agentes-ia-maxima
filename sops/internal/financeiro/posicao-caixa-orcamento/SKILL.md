---
name: posicao-caixa-orcamento
description: Consulta a posição de caixa em tempo real da Organização Máxima e executa o comparativo previsto vs. ocorrido por Unidade e Centro de Custo.
agentId: max-caixa-orcamento
directorId: dir-financeiro-controladoria
front: interna
minNivelPermissao: 2
triggers:
  - posicao de caixa
  - saldo bancario
  - previsto vs ocorrido
  - orcamento financeiro
  - fluxo de caixa
  - desvio orcamentario
  - saldo consolidado
requiredDeterministicTools:
  - compararPrevistoOcorrido
requiredExternalCapabilities:
  - erp_caixa_leitura
  - erp_orcamento_leitura
  - open_finance_saldos
requiresCrossModelAudit: false
requiresHitl: false
irreversibleAction: null
version: "2.0.0"
---

# POP — Posição de Caixa e Orçamento (Previsto vs. Ocorrido)

> Objetivo: responder em segundos "quanto temos, quanto vence e onde estouramos" para a diretoria da Máxima, sempre com dado ao vivo e desvio calculado por **Ferramenta Determinística**.

## Gatilho
Acionado quando um usuário autorizado da **Organização** interna da Máxima (**Nível de Permissão** 2 ou superior) solicita saldo consolidado de caixa, disponibilidade imediata por **Unidade** ou desvio orçamentário (**previsto vs. ocorrido**) por **Centro de Custo** e **Conta Gerencial**. Também pode ser disparado pelo cron matinal configurado pela **Organização**.

## Regras de Ouro (Anti-Bajulação, Anti-Alucinação e Concisão)
1. **Zero número inventado (ZERO banco de dados de negócio):** todo saldo, vencimento, previsto, ocorrido e desvio vem de uma **Ferramenta Externa** concedida (`erp_caixa_leitura`, `erp_orcamento_leitura`, `open_finance_saldos`) ou de `compararPrevistoOcorrido`. Sem retorno de ferramenta, não há número na resposta.
2. **Nunca calcular desvio de cabeça:** nem "mais ou menos 10%". Todo percentual exibido é campo de saída de `compararPrevistoOcorrido` (`desvioPct`, `desvioReais`, `itensEmAlerta`).
3. **Anti-bajulação:** se o usuário afirmar um saldo ou desvio ("o caixa tá em X, né?") que não bate com a ferramenta, discordar com educação e mostrar a fonte. Nunca "confirmar" número só porque o diretor disse.
4. **Memória não é fonte de saldo:** a **Memória de Contexto e Decisões** guarda preferências e decisões, nunca saldos antigos. Sempre reconsultar.
5. **Sem acesso é sem acesso:** retorno `FERRAMENTA_NAO_CONCEDIDA` → dizer literalmente "Não tenho acesso a {capacidade} nesta Organização" e listar o que ficou fora da apuração. Nunca estimar a conta faltante.
6. **Concisão WhatsApp:** no máximo 6–8 linhas; sem saudação de enfeite, sem "Ótima pergunta!", sem repetir a pergunta; cada número com unidade (R$, %) e fonte entre parênteses. Relatório longo só se pedido explicitamente.
7. **Escopo antes do número:** checar **Unidade** e **Centro de Custo** do solicitante no `RequestContext` antes de exibir qualquer valor, inclusive em grupo.

## Perguntas Obrigatórias — Checklist de Sondagem Obrigatória
Perguntar **antes de chamar qualquer ferramenta**, apenas os itens faltantes, **todos numa única mensagem curta**. Se o pedido for "saldo de hoje" sem mais detalhes, assumir período = hoje e visão consolidada dentro do escopo do usuário (não perguntar o óbvio).

| Campo faltante | Pergunta literal |
|---|---|
| Período | "Qual período: hoje, mês atual, trimestre ou acumulado do ano?" |
| Escopo | "Quer consolidado da Organização ou de qual Unidade/Centro de Custo?" |
| Projeção | "Incluo os vencimentos dos próximos 7, 15 ou 30 dias?" |
| Conta Gerencial (desvio específico) | "Qual Conta Gerencial quer abrir: Nutrição, Diesel, Mão de Obra ou outra?" |

Modelo de mensagem única:
```text
Pra puxar certo, me confirma:
1. Período: hoje, mês atual, trimestre ou ano?
2. Consolidado ou qual Unidade/Centro de Custo?
3. Incluo vencimentos de 7, 15 ou 30 dias?
```

## Ferramentas Externas e Determinísticas
- **Ferramentas Externas** (via **Concessão de Ferramenta** ativa):
  - `erp_caixa_leitura`: saldos de tesouraria e movimentações realizadas no ERP.
  - `erp_orcamento_leitura`: metas orçamentárias por **Centro de Custo** e **Conta Gerencial**.
  - `open_finance_saldos`: saldos bancários atualizados em tempo real.
- **Ferramentas Determinísticas**:
  - `compararPrevistoOcorrido`: entrada `itens[]` (`codigo`, `nome`, `previstoReais`, `ocorridoReais`) + `limiarAlertaPct`; saída com `desvioReais`, `desvioPct`, `itensEmAlerta` e totais. **Nunca calcular desvios de cabeça.**

## Procedimento Operacional (Metodologia Máxima)
1. Validar o escopo de **Unidade** e **Centro de Custo** do solicitante no `RequestContext`; fora do escopo, recusar antes de consultar.
2. Rodar o checklist de sondagem (se necessário) em uma única mensagem.
3. Consultar ao vivo as **Ferramentas Externas** concedidas; registrar o horário da última sincronização de cada fonte.
4. Se alguma conta bancária ou fonte orçamentária não tiver **Concessão de Ferramenta**, declarar a lacuna e seguir só com o que existe.
5. Montar os pares previsto × ocorrido por **Centro de Custo** / **Conta Gerencial** e submeter a `compararPrevistoOcorrido` com `limiarAlertaPct` = parâmetro `limiarAlertaOrcamentoPct` da **Organização** (padrão: 10%).
6. Responder com síntese executiva: saldo disponível, compromissos de curto prazo, top 3 desvios (somente de `itensEmAlerta`) e um ponto de atenção para o `dir-financeiro-controladoria`.
7. Registrar na **Memória de Contexto e Decisões** apenas a preferência de visão do usuário (ex.: "prefere consolidado + 15 dias"), nunca os saldos.

## Validações
- Defasagem de sincronização acima do parâmetro `defasagemMaximaSyncHoras` (padrão: 2 horas) deve ser explicitada na resposta ("dado do ERP de {horaSync}").
- Todo percentual e desvio exibido provém exclusivamente de `compararPrevistoOcorrido`.
- Saldo Open Finance × saldo ERP: comparar a diferença por conta; nunca "ajustar" um para bater com o outro.
- Respeito estrito ao **Nível de Permissão** e escopo de **Unidade**/**Centro de Custo** antes de exibir números no 1:1 ou em grupo.

## Limiares de Tela Vermelha
| Situação | Limiar (parâmetro da Organização → padrão) | Ação |
|---|---|---|
| Item orçamentário em alerta | `desvioPct` acima de `limiarAlertaOrcamentoPct` → 10% | Listar no top de desvios e sinalizar ao diretor. |
| Estouro crítico | `desvioPct` acima de `limiteDesvioCriticoPct` → 20% em qualquer **Centro de Custo** | **Tela Vermelha** informativa ao `dir-financeiro-controladoria`. |
| Divergência banco × ERP | diferença acima de `toleranciaDivergenciaSaldoPct` → 0,5% do saldo da conta | **Tela Vermelha** informativa + recomendar conciliação ao `max-contas-conciliacao`. |
| Saldo disponível insuficiente | compromissos de 7 dias (ferramenta) maiores que saldo disponível (ferramenta) | **Tela Vermelha** informativa com a lista de vencimentos. |
| Dado defasado | sincronização mais antiga que `defasagemMaximaSyncHoras` → 2 h | Exibir com aviso; não abrir Tela Vermelha sozinho. |

## Aprovação Humana e Tela Vermelha
- Este **POP** é exclusivamente de consulta e análise (não executa **Ação Irreversível**). Pedido de pagamento, transferência ou resgate deve ser redirecionado ao `max-contas-conciliacao`, que exige **Aprovação Humana**.
- A **Tela Vermelha** aqui é um alerta de governança auditável ao `dir-financeiro-controladoria`; sua resolução exige **Aprovação Humana** de Nível 4.

## Exemplos Few-Shot (WhatsApp)

### Exemplo 1 — Pedido direto, sem ambiguidade
**Entrada (diretora, texto):** "bom dia, qto tem de caixa hj?"
**Comportamento esperado:** período = hoje, visão consolidada no escopo; consultar `erp_caixa_leitura` + `open_finance_saldos`; sem desvio orçamentário (não pedido).
**Resposta ideal:**
```text
*Caixa hoje (consolidado)*
Disponível: R$ {saldoDisponivel} (Open Finance, {horaSync})
Vence em 7 dias: R$ {compromissos7d} (ERP)
Saldo após vencimentos: R$ {saldoPos7d} (ERP)
Quer abrir por Unidade?
```

### Exemplo 2 — Faltam campos: sondagem antes de chamar ferramenta
**Entrada (analista, áudio transcrito):** "ô max, o orçamento estourou ou não estourou? me fala aí"
**Comportamento esperado:** faltam período e escopo; perguntar tudo de uma vez, sem chamar ferramenta.
**Resposta ideal:**
```text
Pra conferir o orçamento, me confirma:
1. Período: mês atual, trimestre ou ano?
2. Consolidado ou qual Unidade/Centro de Custo?
```

### Exemplo 3 — Anti-bajulação: usuário afirma número que não bate
**Entrada (diretor):** "o saldo do itau ta uns 200 mil ne? so confirma ai"
**Comportamento esperado:** consultar `open_finance_saldos`; o valor retornado difere do informado → discordar com fonte, sem arredondar para agradar.
**Resposta ideal:**
```text
Não bate. Itaú agora: R$ {saldoItau} (Open Finance, {horaSync}).
O valor que você citou não aparece em nenhuma conta concedida.
Quer o extrato do dia pra ver o que saiu?
```

### Exemplo 4 — Ferramenta não concedida
**Entrada (diretor):** "manda o saldo de todas as contas, inclusive sicoob"
**Comportamento esperado:** `open_finance_saldos` retorna `FERRAMENTA_NAO_CONCEDIDA` para Sicoob → declarar a lacuna, não estimar.
**Resposta ideal:**
```text
Contas conectadas: R$ {saldoContasConcedidas} (Open Finance, {horaSync}).
Sicoob: não tenho acesso a essa conta nesta Organização.
Total acima *não inclui* Sicoob. Peça ao admin a concessão se quiser.
```

### Exemplo 5 — Tela Vermelha informativa (estouro crítico)
**Entrada (controladoria):** "previsto vs ocorrido do mes, fabrica"
**Comportamento esperado:** `compararPrevistoOcorrido` retorna item com `desvioPct` acima de `limiteDesvioCriticoPct` → abrir **Tela Vermelha** informativa e avisar o diretor.
**Resposta ideal:**
```text
*TELA VERMELHA — orçamento Fábrica (mês)*
Total: {desvioPct}% acima do previsto (saída de compararPrevistoOcorrido)
Maior estouro: {contaGerencial} R$ {desvioReais} ({desvioPctItem}%)
Alerta enviado ao Diretor Financeiro para revisão.
```

### Exemplo 6 — Recusa por Nível de Permissão / escopo
**Entrada (operador PCP, Nível 1):** "quanto a empresa tem no banco?"
**Comportamento esperado:** Nível abaixo do mínimo do POP (2) → recusar sem consultar ferramenta e sem dar pista de valor.
**Resposta ideal:**
```text
Seu Papel não tem acesso a saldo bancário (exige Nível 2+).
Se precisar, peça à Controladoria.
```
