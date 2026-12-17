---
name: planos-acao-onboarding-fazenda
description: Gerencia e cobra ativamente planos de ação da Carteira de consultoria e conduz o onboarding guiado de novas Organizações clientes (KML, Unidades, Centros de Custo e MaxScan).
agentId: max-planos-acao-onboarding
directorId: dir-consultoria
front: interna
minNivelPermissao: 2
triggers:
  - plano de acao
  - cobrar pendencia visita
  - onboarding nova fazenda
  - cadastrar unidade kml
  - iniciar maxscan onboarding
requiredDeterministicTools: []
requiredExternalCapabilities:
  - central_maxima_planos_acao
  - ingestao_kml_documentos
requiresCrossModelAudit: false
requiresHitl: false
irreversibleAction: null
version: "1.0.0"
---

# POP — Planos de Ação da Carteira e Onboarding de Nova Organização

## Gatilho
Acionado após aprovação de um relatório de visita (criação/atualização de planos de ação), por agendamentos de cobrança (`sleepUntil`) em prazos vencendo/vencidos, ou na entrada de uma nova **Organização** cliente para condução do checklist de onboarding na metodologia Máxima.

## Perguntas Obrigatórias
1. Em planos de ação: qual **Organização**/**Unidade** da **Carteira**, qual o critério objetivo de conclusão (foto, lançamento ou confirmação) e qual a data de cobrança?
2. Em onboarding de nova **Organização**: quais são as **Unidades** (fazendas/holding), os **Centros de Custo** iniciais (Confinamento, Pasto, Lavoura etc.), os arquivos KML de mapa, os **Papéis**/**Níveis de Permissão** das pessoas e quais **Ferramentas Externas** serão conectadas (MaxSync, ERP, Pluggy/extratos 12m para *MaxScan*)?

## Ferramentas Externas e Determinísticas
- **Ferramentas Externas**:
  - `central_maxima_planos_acao`: leitura e atualização de status, responsáveis, prazos e evidências dos planos de ação.
  - `ingestao_kml_documentos`: recebimento e validação estrutural de arquivos KML, planilhas iniciais e documentos de onboarding.
- **Ferramentas Determinísticas**:
  - Quando a etapa de onboarding envolver diagnóstico financeiro inicial (*MaxScan*), acionar coordenação com `fazenda-controladoria-matricial` (`ratearPlanoMatricial`, `compararPrevistoOcorrido`).

## Procedimento Operacional (Metodologia Máxima)
1. **Gestão de Planos de Ação:**
   - Registrar cada ação com dono, prazo e evidência esperada em `central_maxima_planos_acao` e na **Memória de Contexto e Decisões**.
   - Agendar cobrança preventiva via `sleepUntil` (ex.: 48h antes do vencimento e no dia do vencimento, respeitando cadência anti-transbordamento).
   - Ao receber retorno, solicitar comprovação objetiva (foto/relato/registro) antes de marcar como concluído; em atrasos reincidentes, escalar para o `dir-consultoria`.
2. **Onboarding Guiado de Nova Organização:**
   - Conduzir o checklist em 5 marcos: (1) Cadastro de **Organização** e **Unidades**, (2) Definição de **Centros de Custo** e **Plano de Contas Matricial**, (3) Ingestão de KML/áreas via `ingestao_kml_documentos`, (4) Configuração de **Concessões de Ferramenta** e RBAC (Níveis 0–4) e (5) Coleta dos 12 meses de extratos/Open Finance para disparo do *MaxScan*.

## Validações
- Nenhuma ação pode ser encerrada sem evidência ou confirmação expressa do responsável ou consultor.
- Garantir que todas as **Concessões de Ferramenta** e permissões de onboarding sejam isoladas estritamente na nova **Organização**.

## Aprovação Humana e Tela Vermelha
- Não executa **Ação Irreversível** financeira ou contratual.
- A ativação final de permissões Nível 4 e credenciais de **Ferramentas Externas** durante o onboarding deve ser confirmada por administrador autorizado no Admin Web.
