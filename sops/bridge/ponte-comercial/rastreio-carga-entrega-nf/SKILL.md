---
name: rastreio-carga-entrega-nf
description: Acompanha o status da carga de núcleos/suplementos desde a fábrica Máxima até a porteira da fazenda e entrega automaticamente NF e boleto para provisão no financeiro da Organização cliente.
agentId: ponte-rastreio-nf
directorId: dir-ponte-comercial
front: ponte_b2b
minNivelPermissao: 1
triggers:
  - rastrear carga maxima
  - previsao entrega nucleo
  - enviar nf boleto fazenda
  - status pedido fabrica porteira
requiredDeterministicTools: []
requiredExternalCapabilities:
  - erp_expedicao_carregamento
  - erp_faturamento_nf
  - erp_fazenda_contas_pagar_provisao
requiresCrossModelAudit: false
requiresHitl: false
irreversibleAction: null
version: "1.0.0"
---

# POP — Rastreio de Carga (Fábrica → Porteira) e Entrega Automática de NF/Boleto

## Gatilho
Disparado automaticamente nos marcos logísticos de um pedido B2B confirmado (`Em Produção` → `Carregado/Expedido` → `Faturado` → `Entregue na Porteira`) ou sob consulta de usuário autorizado (Nível 1+) da **Organização** cliente ou da **Organização** Máxima.

## Perguntas Obrigatórias
1. Qual o número do pedido B2B, Nota Fiscal ou **Unidade** destinatária que deseja rastrear?
2. Após chegada da carreta na porteira: o responsável pelo recebimento confirma a descarga integral para encerramento do rastreio?

## Ferramentas Externas e Determinísticas
- **Ferramentas Externas**:
  - `erp_expedicao_carregamento`: status logístico em tempo real da produção, carregamento, placa/transportadora e previsão de chegada (ETA).
  - `erp_faturamento_nf`: obtenção do XML/PDF da Nota Fiscal e boleto já validados e emitidos pelo `max-faturamento-boletos`.
  - `erp_fazenda_contas_pagar_provisao`: encaminhamento da NF e vencimentos para provisão (rascunho a conferir, nunca pagamento automático) no financeiro da **Organização** cliente.
- **Ferramentas Determinísticas**:
  - Conferência de integridade entre número do pedido B2B, destinatário/CNPJ da **Organização** cliente e dados da NF/boleto antes da entrega.

## Procedimento Operacional (Metodologia Máxima)
1. Consultar status atualizado da carga em `erp_expedicao_carregamento` e notificar a **Unidade** cliente nos marcos críticos (previsão de carregamento, saída da fábrica com ETA e eventuais atrasos).
2. Assim que a NF e o boleto forem emitidos e aprovados no fluxo interno (`max-faturamento-boletos`), recuperar os documentos em `erp_faturamento_nf`.
3. Validar rigorosamente que o CNPJ e a **Organização** destinatária da NF correspondem à **Organização** cliente do contexto (zero risco de envio cruzado).
4. Entregar NF (XML/PDF) e boleto ao canal autorizado da fazenda e acionar `erp_fazenda_contas_pagar_provisao` + notificação para `fazenda-controladoria-matricial` (provisão no **Plano de Contas Matricial**) e `fazenda-estoque-recebimento` (aguardando conferência física na porteira).

## Validações
- **Trava anti-vazamento cross-tenant:** nunca enviar NF, boleto ou dados de carregamento de uma **Organização** para outra.
- Nunca iniciar pagamento bancário automaticamente ao entregar o boleto; apenas provisionar para conferência no fluxo do `fazenda-controladoria-matricial`.

## Aprovação Humana e Tela Vermelha
- Este **POP** não emite boleto nem efetua pagamento (apenas rastreia entrega e distribui documentos já aprovados para provisão).
- Acionar **Tela Vermelha** imediata em caso de divergência de CNPJ/destinatário na NF, atraso logístico que coloque em risco o estoque de segurança da fazenda ou divergência reportada na descarga na porteira.
