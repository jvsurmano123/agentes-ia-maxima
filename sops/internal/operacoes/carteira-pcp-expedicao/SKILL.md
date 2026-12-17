---
name: carteira-pcp-expedicao
description: Monitora a carteira de pedidos da fábrica Máxima, toneladas em aberto, fila de produção (PCP), separação, carregamento e expedição em tempo real.
agentId: max-industria-pcp
directorId: dir-operacoes-industria
front: interna
minNivelPermissao: 1
triggers:
  - carteira de pedidos
  - toneladas em aberto
  - status producao pcp
  - fila carregamento expedicao
  - previsao entrega fabrica
requiredDeterministicTools: []
requiredExternalCapabilities:
  - erp_carteira_pedidos
  - erp_pcp_producao
  - erp_expedicao_carregamento
requiresCrossModelAudit: false
requiresHitl: false
irreversibleAction: null
version: "1.0.0"
---

# POP — Carteira de Pedidos, PCP e Expedição

## Gatilho
Acionado por consultas da equipe interna (Nível 1+), do `dir-operacoes-industria`, do `dir-comercial-crescimento` ou do `dir-ponte-comercial` para verificar toneladas em aberto, fila de produção, status de separação, agendamento de carregamento e expedição.

## Perguntas Obrigatórias
1. A consulta refere-se a um pedido/Organização específica ou à visão consolidada da carteira da **Unidade** fabril?
2. Qual o horizonte de janela de expedição desejado (hoje, semana corrente ou mês)?

## Ferramentas Externas e Determinísticas
- **Ferramentas Externas**:
  - `erp_carteira_pedidos`: pedidos confirmados, toneladas em aberto, produtos e datas prometidas.
  - `erp_pcp_producao`: ordens de produção (OP), fila de bateladas e capacidade fabril disponível.
  - `erp_expedicao_carregamento`: status de separação, doca, placa/transportadora e confirmação de saída.
- **Ferramentas Determinísticas**:
  - Não exige fórmula financeira proprietária; validações de soma de toneladas e status seguem dados brutos do ERP sem estimações.

## Procedimento Operacional (Metodologia Máxima)
1. Consultar sempre em tempo real `erp_carteira_pedidos`, `erp_pcp_producao` e `erp_expedicao_carregamento`.
2. Classificar a carteira por estágio operacional: `Aguardando PCP` → `Em Produção` → `Separado` → `Em Carregamento` → `Expedido`.
3. Destacar pedidos com atraso ou risco de estourar a data prometida e indicar gargalos (falta de matéria-prima, fila de bateladas ou aguardando transportadora).
4. Quando o carregamento for concluído e faturado, sinalizar evento ao `dir-financeiro-controladoria` (`max-faturamento-boletos`) e ao `dir-ponte-comercial` (`ponte-rastreio-nf`) se aplicável.

## Validações
- Nunca prometer data de expedição sem confirmação de estoque de matéria-prima e janela de PCP nas **Ferramentas Externas**.
- Confirmar que o solicitante possui **Nível de Permissão** adequado para visualizar dados consolidados ou apenas status de pedido específico.

## Aprovação Humana e Tela Vermelha
- Este **POP** não executa **Ação Irreversível** (consulta e acompanhamento operacional).
- Acionar **Tela Vermelha** operacional para o `dir-operacoes-industria` caso seja detectada divergência entre peso carregado na expedição e peso faturado/pedido acima da tolerância configurada, ou ruptura iminente de pedido confirmado por falta de matéria-prima.
