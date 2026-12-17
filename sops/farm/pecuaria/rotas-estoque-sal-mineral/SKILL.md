---
name: rotas-estoque-sal-mineral
description: Monitora a distribuição e o estoque de sal mineral/suplementos nos cochos da fazenda, valida rotas por coordenadas GPS, tempo de rota e consumo por lote.
agentId: fazenda-sal-rotas
directorId: dir-negocios-pecuaria
front: cliente
minNivelPermissao: 1
triggers:
  - rota de sal mineral
  - estoque sal cocho
  - validar gps rota suplemento
  - consumo suplemento pasto
requiredDeterministicTools:
  - calcularEstoqueSeguranca
requiredExternalCapabilities:
  - maxsync_rotas_sal_gps
  - estoque_insumos_leitura
requiresCrossModelAudit: false
requiresHitl: false
irreversibleAction: null
version: "1.0.0"
---

# POP — Rotas de Distribuição e Estoque de Sal Mineral

## Gatilho
Acionado no fechamento das rotas semanais de sal/suplementação a pasto ou sob demanda de usuário autorizado (Nível 1+) para auditar abastecimento dos cochos, cobertura de estoque no barracão, validação de coordenadas GPS e aderência do tempo de rota.

## Perguntas Obrigatórias
1. Qual a **Unidade** ou retiro e a data da rota de sal auditada?
2. Em caso de cocho não abastecido ou fora da coordenada GPS esperada: houve porteira/estrada bloqueada, mudança de lote de pasto ou falta de produto no depósito?

## Ferramentas Externas e Determinísticas
- **Ferramentas Externas**:
  - `maxsync_rotas_sal_gps`: registros de abastecimento por cocho, sacos fornecidos, coordenadas GPS e timestamps da rota.
  - `estoque_insumos_leitura`: saldo físico de sal mineral, proteinado e rações no depósito da **Unidade**.
- **Ferramentas Determinísticas**:
  - `calcularEstoqueSeguranca`: apura dias de cobertura restantes por produto considerando o consumo real (g/cab/dia × cabeças) e o lead time de entrega.

## Procedimento Operacional (Metodologia Máxima)
1. Coletar registros da rota em `maxsync_rotas_sal_gps` e saldos de depósito em `estoque_insumos_leitura`.
2. Validar cobertura da rota: identificar cochos pulados, abastecimentos com coordenada GPS divergente do cocho cadastrado ou tempo total de rota fora do padrão da **Unidade**.
3. Comparar sacos fornecidos vs. consumo teórico esperado pelo número de cabeças do lote para sinalizar subconsumo (cocho vazio/acesso ruim) ou superconsumo (desperdício/umidade).
4. Rodar `calcularEstoqueSeguranca` para cada linha de sal/suplemento e, quando a cobertura atingir o ponto de pedido, acionar o fluxo de reposição (`fazenda-compras-cotacoes` ou `ponte-reposicao-pedido` para núcleos Máxima).

## Validações
- Nunca marcar rota como 100% aderente se houver cochos ativos sem registro ou com GPS inválido sem justificativa.
- Todo cálculo de cobertura em dias e ponto de reposição deve vir de `calcularEstoqueSeguranca`.

## Aprovação Humana e Tela Vermelha
- Não executa **Ação Irreversível** diretamente (compras/pedidos B2B são disparados via POPs com HITL).
- Acionar **Tela Vermelha** operacional quando `calcularEstoqueSeguranca` indicar risco de ruptura de sal/núcleo antes do prazo de entrega ou quando houver padrão recorrente de cochos abastecidos fora da coordenada GPS cadastrada.
