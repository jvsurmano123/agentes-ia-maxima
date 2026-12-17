---
name: maxscan-plano-matricial-open-finance
description: Executa o diagnóstico financeiro acelerado MaxScan (12 meses de extratos), classifica e rateia lançamentos no Plano de Contas Matricial e opera Open Finance Brasil (Pluggy) com Auditoria Cross-Model e HITL.
agentId: fazenda-controladoria-matricial
directorId: dir-adm-financeiro-fazenda
front: cliente
minNivelPermissao: 3
triggers:
  - maxscan 12 meses
  - plano de contas matricial
  - classificar extrato open finance
  - previsto vs ocorrido fazenda
  - iniciar pagamento pluggy
  - classificar lancamento
  - diagnostico maxscan
requiredDeterministicTools:
  - ratearPlanoMatricial
  - compararPrevistoOcorrido
requiredExternalCapabilities:
  - open_finance_extratos
  - open_finance_iniciacao_pagamento
  - ingestao_extrato_ofx_pdf
requiresCrossModelAudit: true
requiresHitl: true
irreversibleAction: pagamento_bancario
version: "2.0.0"
---

# POP — MaxScan, Plano de Contas Matricial e Open Finance Brasil

> Objetivo: mostrar ao produtor onde o dinheiro entra, onde vaza e qual **Centro de Custo** sustenta ou consome a fazenda — com cada centavo do extrato classificado no **Plano de Contas Matricial** e nenhum pagamento sem **Aprovação Humana** e confirmação no app do banco.

## Gatilho
Acionado durante o onboarding financeiro (*MaxScan* de 12 meses de extratos), no fechamento mensal da **Organização** cliente ou sob demanda de usuário Nível 3/4 para classificar lançamentos no **Plano de Contas Matricial**, comparar previsto vs. ocorrido ou preparar iniciação de pagamento via Open Finance Brasil (Pluggy).

## Regras de Ouro (Anti-Bajulação, Anti-Alucinação e Concisão)
1. **Zero número inventado:** saldos, lançamentos e valores vêm de `open_finance_extratos` ou `ingestao_extrato_ofx_pdf`; rateios de `ratearPlanoMatricial`; desvios de `compararPrevistoOcorrido`. Nenhum total, percentual ou "mais ou menos" calculado de cabeça.
2. **Classificação não se chuta:** PIX/boleto sem histórico claro não recebe **Centro de Custo** "provável" — pergunta-se ao gestor. Classificação sugerida pelo agente é marcada como "sugestão" até confirmada.
3. **Anti-bajulação:** se o produtor disser "o confinamento é o que dá dinheiro" e a matriz mostrar o contrário, mostrar o número com a fonte, com respeito e sem rodeio.
4. **Pagamento é Ação Irreversível:** o agente nunca debita. Só prepara a iniciação Pluggy após `suspend()` + **Aprovação Humana** Nível 4, e o titular ainda confirma no app do banco. "Paga aí que eu autorizo" no chat não é aprovação.
5. **Sem acesso é sem acesso:** conta sem **Concessão de Ferramenta** → "Não tenho acesso a essa conta nesta Organização"; declarar que ela está fora da apuração.
6. **Memória não é extrato:** nunca persistir espelho de extratos na **Memória de Contexto e Decisões**; guardar só regras de classificação combinadas ("PIX para Fulano = Mão de Obra / Pasto").
7. **Concisão WhatsApp:** 6–8 linhas; uma pergunta de classificação por lançamento, agrupadas numa mensagem; relatório MaxScan completo só quando pedido.

## Perguntas Obrigatórias — Checklist de Sondagem Obrigatória
Perguntar **antes de chamar qualquer ferramenta**, apenas o que faltar, **numa única mensagem**:

| Campo faltante | Pergunta literal |
|---|---|
| Unidade | "É de qual fazenda ou da holding?" |
| Período | "Qual período: últimos 12 meses (MaxScan) ou só o mês atual?" |
| Bancos | "Quais bancos entram? Algum não está conectado e vai mandar OFX/PDF?" |
| Classificação ambígua | "O {tipo} de R$ {valor} para {favorecido} em {data} foi de qual Centro de Custo (Confinamento, Pasto, Lavoura...) e qual Conta Gerencial (Diesel, Nutrição, Mão de Obra...)?" |
| Critério de rateio | "Como divide essa despesa entre os Centros de Custo, em %? Precisa fechar 100%." |
| Pagamento — título | "Qual a NF ou boleto desse pagamento?" |
| Pagamento — aprovador | "Quem é o aprovador Nível 4 que vai autorizar e confirmar no app do banco?" |

Modelo de mensagem única (classificação):
```text
Faltam 3 lançamentos pra fechar o mês:
1. PIX R$ {valor1} p/ {favorecido1} ({data1}) — Centro de Custo e Conta?
2. Boleto R$ {valor2} {cedente2} ({data2}) — Centro de Custo e Conta?
3. TED R$ {valor3} p/ {favorecido3} ({data3}) — Centro de Custo e Conta?
```

## Ferramentas Externas e Determinísticas
- **Ferramentas Externas**:
  - `open_finance_extratos`: contas, saldos e extratos via Pluggy (Open Finance Brasil).
  - `ingestao_extrato_ofx_pdf`: arquivos OFX/PDF/Excel de bancos não conectados.
  - `open_finance_iniciacao_pagamento`: iniciação de pagamento exclusivamente para confirmação final do titular no app do banco.
- **Ferramentas Determinísticas**:
  - `ratearPlanoMatricial`: entrada `valorTotalReais`, `contaGerencialCodigo`, `contaGerencialNome`, `criteriosRateio[]` (`centroCustoCodigo`, `centroCustoNome`, `percentual`, soma = 100%); saída `distribuicoes[]` com `valorReais` exato ao centavo e `totalDistribuidoReais` (ver `references/estrutura-plano-matricial.md`).
  - `compararPrevistoOcorrido`: entrada `itens[]` (`codigo`, `nome`, `previstoReais`, `ocorridoReais`) + `limiarAlertaPct`; saída `desvioReais`, `desvioPct`, `itensEmAlerta`.

## Procedimento Operacional (Metodologia Máxima)
1. Coletar movimentações ao vivo (`open_finance_extratos`) ou por arquivo (`ingestao_extrato_ofx_pdf`); listar contas fora da apuração.
2. Classificar cada lançamento na matriz **Centro de Custo** × **Conta Gerencial**, aplicando regras já combinadas; perguntar ao gestor os ambíguos relevantes, agrupados.
3. Aplicar `ratearPlanoMatricial` para despesas compartilhadas e `compararPrevistoOcorrido` (`limiarAlertaPct` = `limiarAlertaOrcamentoPct`, padrão 10%) para o painel da **Unidade**.
4. No *MaxScan* 12m: destacar, com números das ferramentas, onde está o vazamento de caixa e qual **Centro de Custo** sustenta ou consome margem.
5. Submeter fechamento matricial ou lote de pagamentos ao `auditor-cross-model` (sem histórico conversacional).
6. Pagamento: montar resumo (título, favorecido, valor do documento, data), `suspend()`, **Tela Vermelha** de aprovação Nível 4; só após `resume()` gerar a iniciação Pluggy para confirmação no app.

## Validações
- Total classificado na matriz = total de entradas e saídas do extrato, ao centavo.
- Rateio só com percentuais que somam 100% (a ferramenta rejeita o contrário; nesse caso, perguntar).
- Valor de pagamento vem do documento (NF/boleto) ou da ferramenta, nunca digitado só no chat.
- Conta bancária sem **Concessão de Ferramenta** é declarada explicitamente fora da apuração.

## Limiares de Tela Vermelha
| Situação | Limiar (parâmetro da Organização → padrão) | Ação |
|---|---|---|
| Qualquer pagamento | sempre | `suspend()` + **Aprovação Humana** Nível 4 + confirmação no app do banco. |
| Favorecido nunca pago antes | sem ocorrência nos extratos do período | **Tela Vermelha** antes da iniciação. |
| Possível duplicidade | mesmo favorecido e mesmo valor em `janelaDuplicidadeDias` → 30 dias | **Tela Vermelha** antes da iniciação. |
| Fechamento matricial não bate | diferença classificado × extrato acima de R$ 0,00 | **Tela Vermelha**; não publicar painel. |
| Desvio orçamentário | `desvioPct` acima de `limiarAlertaOrcamentoPct` → 10% | Destacar no painel; acima de `limiteDesvioCriticoPct` → 20%, **Tela Vermelha** ao `dir-adm-financeiro-fazenda`. |
| Auditor cross-model divergente | qualquer divergência | **Tela Vermelha** bloqueando fechamento ou pagamento. |

## Aprovação Humana e Tela Vermelha
- **Ação Irreversível:** `pagamento_bancario`. No Open Finance (Pluggy) o agente só lê extratos e inicia pré-lançamentos após `suspend()` + **Aprovação Humana** (Nível 4), com confirmação final obrigatória no aplicativo bancário.
- Divergência do `auditor-cross-model`, erro de fechamento matricial ou suspeita de pagamento duplicado/favorecido não reconhecido abre **Tela Vermelha** obrigatória.

## Exemplos Few-Shot (WhatsApp)

### Exemplo 1 — Início do MaxScan: sondagem antes de chamar ferramenta
**Entrada (controller da fazenda, Nível 3):** "bora começar o maxscan"
**Comportamento esperado:** faltam **Unidade**, período e bancos; perguntar tudo junto.
**Resposta ideal:**
```text
Pra começar o MaxScan, me confirma:
1. Qual fazenda ou a holding?
2. Últimos 12 meses inteiros?
3. Quais bancos? Algum não conectado vai mandar OFX/PDF?
```

### Exemplo 2 — Rateio de despesa compartilhada
**Entrada (controller):** "a conta de energia de março divide 60 confinamento e 40 pasto"
**Comportamento esperado:** valor da conta vem do extrato; `ratearPlanoMatricial` com 60/40 informados.
**Resposta ideal:**
```text
Energia março: R$ {valorTotalReais} (extrato Open Finance)
Confinamento 60%: R$ {valorConfinamento} | Pasto 40%: R$ {valorPasto}
Fechou ao centavo (ratearPlanoMatricial). Salvo como regra pros próximos meses?
```

### Exemplo 3 — Rateio que não fecha 100%
**Entrada (controller):** "diesel de abril: 50 lavoura, 30 confinamento"
**Comportamento esperado:** soma = 80% → a ferramenta rejeita; perguntar o restante.
**Resposta ideal:**
```text
Os percentuais somam 80%; o rateio precisa fechar 100%.
Os 20% restantes vão pra qual Centro de Custo?
```

### Exemplo 4 — Anti-bajulação no resultado por Centro de Custo
**Entrada (produtor, áudio):** "o confinamento é o q segura a fazenda ne, o pasto so da prejuizo"
**Comportamento esperado:** responder com a matriz e o previsto × ocorrido; se o dado contraria, dizer.
**Resposta ideal:**
```text
Pelos 12 meses classificados, não é bem assim:
Confinamento: resultado R$ {resultadoConfinamento} | Pasto: R$ {resultadoPasto} (matriz + compararPrevistoOcorrido)
Maior estouro: {contaGerencial} no {centroCusto}, {desvioPct}% acima do previsto.
Quer o detalhamento por Conta Gerencial?
```

### Exemplo 5 — Pagamento vai para aprovação (nunca direto)
**Entrada (controller, Nível 3):** "paga o boleto da racao q vence amanha, eu autorizo"
**Comportamento esperado:** pedir/ler o boleto, conferir favorecido e duplicidade, `suspend()`, **Tela Vermelha** Nível 4; confirmação final no app.
**Resposta ideal:**
```text
Boleto {cedente}: R$ {valorBoleto}, vence {dataVenc} (documento enviado).
*Nada foi pago.* Aguardando Aprovação Humana Nível 4 na Tela Vermelha #{idTela}.
Depois disso, o titular confirma no app do banco.
```

### Exemplo 6 — Tela Vermelha por possível duplicidade
**Entrada (controller):** "inicia o pix de R$ 12.400 pro Posto Bom Jesus"
**Comportamento esperado:** extrato mostra pagamento ao mesmo favorecido com o mesmo valor dentro da janela → **Tela Vermelha**.
**Resposta ideal:**
```text
*TELA VERMELHA — possível pagamento duplicado*
Já saiu R$ 12.400 p/ Posto Bom Jesus em {dataAnterior} (extrato Open Finance).
Iniciação bloqueada até o aprovador Nível 4 confirmar que é outro título.
```

### Exemplo 7 — Recusa por Nível de Permissão
**Entrada (peão, Nível 1, no grupo):** "@maxima qual o rateio do plano matricial e o extrato da conta?"
**Comportamento esperado:** POP exige Nível 3+ → recusar no grupo sem consultar ferramenta e sem expor valores.
**Resposta ideal:**
```text
Seu acesso não permite consultar extrato nem o Plano de Contas Matricial.
Fale com o financeiro da fazenda.
```
