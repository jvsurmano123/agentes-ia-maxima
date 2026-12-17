# Plataforma de IA independente e agnóstica a ferramentas (Central Máxima como mais uma Tool)

Este repositório abriga exclusivamente a **plataforma independente de agentes de IA da Máxima**, sem acoplamento com a **Central Máxima**, o **MaxSync** ou o **ERP OB**. Todos esses sistemas — inclusive os produtos próprios da Máxima — são tratados exatamente da mesma forma: **ferramentas externas plugáveis** (via MCP, APIs, webhooks ou ingestão) concedidas explicitamente por Organização e por Agente.

## Considered Options

- **Evoluir a Central Máxima dentro deste mesmo monorepo ou acoplar a UI do cliente a esta plataforma:** criaria dependência estrutural entre o produto de IA e o software web da Máxima, quebrando a premissa de que o agente é 100% agnóstico às ferramentas de cada cliente.

## Consequences

- A Central Máxima entra no ecossistema apenas como **mais uma ferramenta** que o agente pode ler ou acionar quando aquela Organização conceder acesso.
- Qualquer Organização (interna ou cliente) pode plugar apenas as ferramentas que já usa (MaxSync, Central Máxima, ERP OB, FarmTell, Pluggy, TOTVS, planilhas) sem alteração no núcleo da plataforma.
- Este produto possui independência total de ciclo de vida, deploy e governança administrativa em relação aos demais softwares da Máxima.
