---
name: pre-visita-rota-carteira
description: Prepara o dossiê pré-visita puxando indicadores ao vivo das Ferramentas Externas de uma Organização da Carteira do consultor e sugere agenda e rota semanal.
agentId: max-pre-visita-rota
directorId: dir-consultoria
front: interna
minNivelPermissao: 2
triggers:
  - preparar pre visita
  - dossie fazenda visita
  - sugerir rota semanal
  - agenda carteira consultor
requiredDeterministicTools: []
requiredExternalCapabilities:
  - central_maxima_visitas
  - maxsync_indicadores_fazenda
  - agenda_rotas_consultoria
requiresCrossModelAudit: false
requiresHitl: false
irreversibleAction: null
version: "1.0.0"
---

# POP — Pré-Visita, Dossiê de Carteira e Rota Semanal

## Gatilho
Acionado antes de uma visita técnica/financeira ou no planejamento semanal do consultor (Nível 2+) para consolidar o dossiê atualizado de uma **Organização** pertencente à sua **Carteira** e sugerir agenda e logística de deslocamento.

## Perguntas Obrigatórias
1. Qual a **Organização** (e **Unidade** específica, se houver múltiplas fazendas) da **Carteira** será visitada? *(Obrigatório desambiguar no 1:1 antes de consultar qualquer dado.)*
2. Qual a data prevista da visita e o foco prioritário (confinamento, pastagem/uso do solo, controladoria matricial ou revisão estratégica)?

## Ferramentas Externas e Determinísticas
- **Ferramentas Externas**:
  - `central_maxima_visitas`: histórico de visitas anteriores, planos de ação pendentes e combinados da **Organização**.
  - `maxsync_indicadores_fazenda`: indicadores zootécnicos recentes (consumo, lotes, pasto, estoques).
  - `agenda_rotas_consultoria`: agenda do consultor e distâncias entre **Unidades** da **Carteira**.
- **Ferramentas Determinísticas**:
  - Quando necessário recalcular GMD, custo da arroba ou farol de pastagem a partir de dados brutos, acionar o especialista ou ferramenta determinística correspondente via `dir-consultoria`.

## Procedimento Operacional (Metodologia Máxima)
1. Validar estritamente se a **Organização** alvo está na **Carteira** do consultor no `RequestContext`. Em caso de ambiguidade, **travar e perguntar** antes de ler qualquer ferramenta.
2. Consultar `central_maxima_visitas` (pendências da última visita e status dos planos de ação) e `maxsync_indicadores_fazenda` (desvios recentes de consumo, pasto, estoque ou caixa).
3. Consultar a **Memória de Contexto e Decisões** daquela **Organização** para resgatar combinados anteriores e perfil de comunicação do produtor.
4. Montar dossiê pré-visita enxuto em 5 blocos: (1) Pendências da última visita, (2) Alertas operacionais/financeiros atuais, (3) Perguntas críticas para fazer em campo, (4) Pontos de inspeção física obrigatórios e (5) Sugestão de rota/horários na semana.

## Validações
- Isolamento rigoroso de **Carteira**: nunca misturar nem mencionar dados de outra **Organização** no dossiê.
- Se alguma **Ferramenta Externa** não estiver concedida para aquela **Organização**, informar claramente qual bloco do dossiê ficou sem dado ao vivo.

## Aprovação Humana e Tela Vermelha
- Não executa **Ação Irreversível** (preparação interna para o consultor).
- Tentativa de consultar **Organização** fora da **Carteira** autorizada ou ambiguidade não resolvida no 1:1 bloqueia imediatamente a leitura.
