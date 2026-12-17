# Plataforma unificada construindo Interno e Externo simultaneamente

Construiremos as duas frentes — **Operação Interna da Máxima** (financeiro, compras/matéria-prima, indústria, comercial/margem, backoffice de consultoria) e **Produto Externo para Fazendas** (confinamento, pastagem/sal, controladoria de fazenda, planos de ação e ponte comercial com a fábrica) — simultaneamente sobre a mesma plataforma multi-tenant desde o início, sem separar em "V1 apenas interno" e "V2 externo depois". A Máxima opera como um ecossistema em mão dupla: a indústria e a consultoria se retroalimentam dos dados das fazendas, e construir a governança multi-tenant, os POPs, a memória de contexto/decisões e o catálogo de ferramentas unificados desde o Dia 1 evita retrabalho estrutural e aproveita a velocidade de desenvolvimento 100% assistido por IA.

## Considered Options

- **V1 exclusivamente Interno (Financeiro Máxima) e V2 Externo meses depois:** reduz risco de escopo inicial, mas tende a gerar atalhos *single-tenant* no banco e nos POPs que precisariam ser refatorados ao abrir para fazendas clientes e para a Ponte B2B.

## Consequences

- Todo schema de banco, política de RLS, ferramenta MCP, POP e fluxo de WhatsApp deve nascer estritamente multi-tenant (`organization_id` obrigatório em 100% das entidades).
- A organização da execução será por **vertical de domínio completa** (subindo núcleo compartilhado + agentes internos e externos em paralelo), e não por reescritas entre versões.
- A validação de qualidade (testes de RLS, testes determinísticos e Evals no CI) torna-se obrigatória desde o primeiro commit para impedir que a velocidade paralela introduza regressões ou vazamento entre Organizações.
