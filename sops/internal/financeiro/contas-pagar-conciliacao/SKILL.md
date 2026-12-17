---
name: contas-pagar-conciliacao
description: Gerencia contas a pagar e receber, conciliação bancária e classificação/rateio no Plano de Contas Matricial da Organização Máxima com Auditoria Cross-Model e HITL.
agentId: max-contas-conciliacao
directorId: dir-financeiro-controladoria
front: interna
minNivelPermissao: 3
triggers:
  - contas a pagar
  - conciliacao bancaria
  - classificar lancamento
  - rateio matricial
  - pre lancamento pagamento
requiredDeterministicTools:
  - ratearPlanoMatricial
requiredExternalCapabilities:
  - erp_contas_pagar_receber
  - open_finance_extratos
  - open_finance_iniciacao_pagamento
requiresCrossModelAudit: true
requiresHitl: true
irreversibleAction: pagamento_bancario
version: "1.0.0"
---

# POP — Contas a Pagar, Conciliação Bancária e Rateio Matricial

## Gatilho
Acionado diariamente na rotina de fechamento financeiro ou por solicitação de usuário com **Nível de Permissão** 3 ou 4 para conciliar extratos bancários, classificar lançamentos no **Plano de Contas Matricial** ou preparar pré-lançamentos de pagamento.

## Perguntas Obrigatórias
1. Qual o período e a conta bancária ou **Unidade** alvo da conciliação?
2. Para lançamentos sem regra de rateio pré-definida: quais **Centros de Custo** e percentuais devem receber o rateio e qual **Conta Gerencial** classifica a natureza do gasto?
3. Em solicitações de pagamento: qual o documento comprobatório (NF/boleto/contrato) e o aprovador Nível 4 designado?

## Ferramentas Externas e Determinísticas
- **Ferramentas Externas**:
  - `erp_contas_pagar_receber`: títulos em aberto, baixas e histórico financeiro no ERP.
  - `open_finance_extratos`: extratos bancários em tempo real para conciliação.
  - `open_finance_iniciacao_pagamento`: iniciação de pagamento apenas para confirmação final no aplicativo bancário (nunca débito automático sem confirmação humana).
- **Ferramentas Determinísticas**:
  - `ratearPlanoMatricial`: distribui valores exatos entre **Centros de Custo** e **Contas Gerenciais** garantindo soma fechada sem erro de arredondamento.

## Procedimento Operacional (Metodologia Máxima)
1. Coletar extratos em `open_finance_extratos` e títulos registrados em `erp_contas_pagar_receber`.
2. Cruzar lançamentos conciliados automaticamente e isolar pendências (valores divergentes, lançamentos sem título ou títulos vencidos não baixados).
3. Aplicar `ratearPlanoMatricial` para toda despesa compartilhada entre **Centros de Custo** (ex.: Indústria, Consultoria, Administrativo), validando que o somatório dos rateios fecha 100%.
4. Para pagamentos a agendar/iniciar, encaminhar o lote estruturado ao `auditor-cross-model` para conferência independente de favorecido, CNPJ, valor, vencimento e classificação matricial.
5. Acionar `suspend()` aguardando **Aprovação Humana** (Nível 4) antes de qualquer iniciação de pagamento ou baixa definitiva.

## Validações
- Soma dos percentuais de rateio deve ser rigorosamente igual a 100% e soma monetária igual ao documento fiscal (validado via `ratearPlanoMatricial`).
- Todo pagamento deve possuir documento comprobatório vinculado e favorecido compatível com o cadastro fiscal.
- Nunca gravar espelho de extratos bancários na **Memória de Contexto e Decisões**; persistir apenas decisões de classificação e pendências.

## Aprovação Humana e Tela Vermelha
- **Ação Irreversível:** `pagamento_bancario`. Operações via Open Finance limitam-se a leitura e pré-lançamento/iniciação com confirmação obrigatória no aplicativo bancário após **Aprovação Humana** (Nível 4).
- Divergência detectada pelo `auditor-cross-model`, favorecido inconsistente, duplicidade de título ou erro de fechamento de rateio aciona `suspend()` e abre **Tela Vermelha** obrigatória.
