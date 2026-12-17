# Monorepo TypeScript com Mastra como chassis de agentes

Adotamos um monorepo 100% TypeScript com **Mastra** como chassis de execução de agentes e workflows, mantendo toda a inteligência proprietária da Máxima (POPs, metodologia, ferramentas via MCP/APIs, memória de contexto/decisões e governança multi-tenant) desacoplada do framework. Como o ecossistema será construído majoritariamente com agentes de código (IA), uma única linguagem com tipagem estrita (`Zod`) de ponta a ponta reduz drasticamente erros de integração e elimina o custo de manter duas stacks (Python + TypeScript).

## Considered Options

- **LangGraph (Python) + Next.js (TypeScript):** padrão mais maduro para grafos cíclicos complexos e mais próximo de bibliotecas científicas/otimização (formulação), mas impõe custo permanente de stack dupla (duas linguagens, serialização entre serviços e governança separada) e a pegadinha de re-execução de nó inteiro ao retomar `interrupt()`.
- **LangGraph.js (TypeScript):** mantém monorepo único, porém com generics mais verbosos, menor velocidade de atualização frente à versão Python e sem memória observacional ou Studio/MCP integrados de fábrica.
- **Harness 100% próprio (Vercel AI SDK + Trigger.dev/DBOS):** elimina dependência de framework, mas obriga a reconstruir e manter internamente checkpointing, `suspend()/resume()`, memória contínua e interface visual de debug.

## Consequences

- O Mastra entra apenas como **chassis**; POPs (YAML/Markdown), ferramentas (MCP/APIs) e a camada de governança/memória (PostgreSQL) nunca devem acoplar-se rigidamente a APIs proprietárias, permitindo trocar o chassis no futuro sem reescrever a metodologia da Máxima.
- Caso a Máxima construa futuramente um motor próprio de otimização matemática (ex.: programação linear para formulação de dietas), ele rodará como um micro-worker Python isolado exposto via MCP.
- Por ser um framework mais jovem em evolução rápida, devemos travar versões no `package.json` e manter suite automatizada de testes e Evals antes de cada atualização.
