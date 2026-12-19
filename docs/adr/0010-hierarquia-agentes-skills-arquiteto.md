# Hierarquia de Agentes em 3 Níveis, POPs como Mastra Agent Skills e Meta-Agente Arquiteto

> **Atualizado pelo [ADR-0011](0011-metodologia-maxima-organograma-ficha-plano-de-acao.md):** a estrutura em 3 níveis continua, mas a hierarquia passou a espelhar o organograma real — 12 Diretores de área e 44 especialistas (59 agentes canônicos), um POP por especialista.
>
> **Atualizado pelo [ADR-0012](0012-equipes-por-tipo-de-organizacao-e-modelo-fazenda.md):** cada Organização recebe só a equipe do seu tipo (Máxima: 38 agentes; fazenda: 23, herdados do Modelo Fazenda). O `arquiteto-agentes` existe só na Máxima; na fazenda, um pedido de agente novo vira um Pedido de Agente para a equipe Máxima.

Organizamos os agentes da plataforma em uma **hierarquia explícita de 3 níveis** — **Nível 0** (Ponto Único `orquestrador`, `auditor-cross-model` e `arquiteto-agentes`), **Nível 1** (7 Diretores de Domínio que comandam, delegam e consolidam resultados) e **Nível 2** (22 Subagentes Especialistas sob a asa de cada Diretor, totalizando 32 agentes canônicos) — e adotamos **Mastra Agent Skills (`SKILL.md` + `references/` + `createSkill()`)** como formato nativo dos **POPs** com carregamento sob demanda (*progressive disclosure*) e mesclagem dinâmica por `RequestContext`. Complementarmente, incluímos o agente estrutural **`arquiteto-agentes`**, especialista em entrevistar demandas de negócio e gerar novos agentes e **POPs/Skills** em modo *sandbox* com **Aprovação Humana** obrigatória antes da ativação.

## Considered Options

- **Lista plana de agentes especialistas sem camada de Diretores:** simplifica o roteamento inicial, mas sobrecarrega o `orquestrador` à medida que o número de especialistas cresce e impede delegação coordenada dentro de um mesmo domínio (ex.: Negócios & Pecuária cruzando Confinamento, Pastagem e Questionador).
- **Formato proprietário isolado de YAML para POPs fora do ecossistema de Skills:** exige manutenção de parser e injeção manual no prompt inteiro a cada turno, perdendo *progressive disclosure* nativo do Mastra (`skill_search`, `skill`, `skill_read`).
- **Criação livre de agentes em produção sem sandbox:** acelera experimentação, mas quebra a governança de **Nível de Permissão**, auditoria em 3 camadas e trava de **Ferramentas Determinísticas**.

## Consequences

- Cada **POP** vive em `sops/<frente>/<dominio>/<pop>/SKILL.md` com frontmatter YAML validado (gatilho, `permissionLevelMin`, ferramentas obrigatórias, `requiresHitl`, `requiresCrossModelAudit`) e corpo em Markdown com a metodologia Máxima, carregado via Mastra `Workspace` + overrides dinâmicos por **Organização** via `createSkill()`.
- O **`arquiteto-agentes`** nunca ativa agentes direto em produção: cria rascunhos versionados no banco de governança (modo *sandbox*) que exigem **Aprovação Humana** (Nível 4) e sinaliza explicitamente quando uma nova metodologia depende de uma **Ferramenta Determinística** nova em código TypeScript.
- A hierarquia de 3 níveis espelha a estrutura real da **Organização** Máxima (Interno), das **Organizações** Clientes (Fazendas) e da Ponte Comercial B2B sem expor complexidade ao usuário final no WhatsApp.
