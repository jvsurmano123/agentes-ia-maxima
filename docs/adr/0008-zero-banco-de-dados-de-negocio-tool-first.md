# Zero banco de dados de negócio (arquitetura Tool-First, ferramentas determinísticas puras e memória em 2 escopos)

A plataforma de agentes **não armazena nem espelha dados operacionais ou financeiros de negócio** (custos, extratos, estoque, lotes, consumo, pastos, notas fiscais ou pedidos). Todo evento ou pergunta consulta ou aciona em tempo real as **Ferramentas Externas** concedidas àquela Organização e àquele Agente via `RequestContext` (com pool gerenciado de `MCPClient` + adapters REST/Open Finance/ingestão); se não houver ferramenta conectada ou dado disponível, o agente informa explicitamente que não tem acesso à informação, sem nunca inventar.

Complementarmente, todas as **Ferramentas Determinísticas** da metodologia Máxima (ex.: `calcularGMD`, `calcularMargem`, `validarDesvioBalanca`, `classificarFarolPasto`, `ratearPlanoMatricial`) são **funções puras e 100% agnósticas à origem dos dados** — recebem variáveis tipadas (`Zod`) vindas de qualquer ferramenta externa ou entrada do usuário e devolvem o cálculo exato. A **Memória de Contexto e Decisões** roda no Mastra Memory (`@mastra/pg`: Observational Memory + Working Memory + Semantic Recall) em **2 escopos** (`Pessoa` e `Contexto/Decisões`), com regra explícita para nunca cristalizar números antigos de negócio como fato atual.

## Considered Options

- **Espelho / Modelo Canônico sincronizado no PostgreSQL da plataforma:** ofereceria consultas locais rápidas, mas transformaria a plataforma de IA em mais um ERP para sincronizar e reconciliar, gerando dado defasado (*stale data*) e acoplamento a schemas de terceiros.
- **Ferramentas de cálculo acopladas a um ERP específico (ex.: `calcularGMDDoMaxSync`):** impediria reutilizar a metodologia Máxima quando os dados vierem do FarmTell, de um Excel ou de um áudio de campo.

## Consequences

- A fonte da verdade dos dados de negócio permanece sempre nas ferramentas da própria Organização (ERP OB, MaxSync, Central Máxima, Pluggy, FarmTell, planilhas etc.).
- O valor proprietário do produto concentra-se integralmente na **padronização, metodologia Máxima, POPs, ferramentas determinísticas puras, governança, memória de contexto/decisões e auditoria em 3 camadas**.
- O pool de `MCPClient` deve gerenciar conexões HTTP por Organização com TTL e cleanup explícito para evitar vazamento de sockets ou recriação desnecessária a cada requisição.
- O Observer/Reflector da Observational Memory recebe instrução fixa para registrar decisões, preferências e combinados — nunca fixar saldos, estoques ou custos antigos como verdade permanente.
