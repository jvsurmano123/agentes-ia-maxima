# ADR-0016: Linter único no monorepo Ecossistema Máxima IA (`pnpm lint`)

- **Status:** Aceita (Revisão 2 — substituindo ESLint 9 por Biome após bloqueio técnico comprovado com TypeScript 7.0.2; implementação na issue `SAA-27`, branch `fabrica/saa-27-linter-max`)
- **Data:** 2026-12-20
- **Autor:** Tech Lead Máxima
- **Issue Linear:** `SAA-27`

## Contexto

O diagnóstico de saúde técnica (`01-saude-tecnica.md`) identificou que `jvsurmano123/agentes-ia-maxima` (`repos/max`) não possui linter configurado nem script `pnpm lint` na raiz ou nos pacotes. Sem análise estática no CI, erros recorrentes de hooks, variáveis não usadas e padrões inseguros só aparecem tardiamente em revisão manual.

Na Revisão 1 desta ADR, tentamos adotar ESLint 9 + `typescript-eslint` v8 para manter paridade com a Central Máxima. Durante a validação técnica da `SAA-27` (Infra, worktree limpo em `a09e1de`), foi comprovada incompatibilidade bloqueante:
- O repositório declara `typescript@^7.0.2` (compilador nativo TS 7, que não expõe a API JS `createSourceFile`).
- `typescript-eslint@8.76.0` quebra na importação com erro explícito `"typescript-eslint does not support TS 7.0"`.
- Fazer downgrade do TypeScript 7.0.2 para 5.x está **fora de escopo** da `SAA-27` (risco alto de regressão em todo o monorepo).

## Decisão

Adotar **Biome (`@biomejs/biome` 2.x)** com arquivo único `biome.json` na raiz do monorepo, script raiz `"lint": "biome lint apps packages"` e portão dedicado no CI em `.github/workflows/lint-ci.yml` (separado de `.github/workflows/evals-ci.yml` da `SAA-28` para evitar conflito de merge).

## Justificativa (evidências medidas em `a09e1de`)

1. **Compatibilidade nativa com TypeScript 7.0.2:** `@biomejs/biome@2.6.11` possui parser próprio em Rust e não depende da API JS do pacote `typescript`. Em ensaio seco no `repos/max` (`a09e1de`), analisou **247 arquivos em ~1,5s** sem erro de parser nem mudança na versão do TypeScript.
2. **Regras de segurança, hooks e corretude ativas sem estourar escopo:**
   - Regras de `correctness` (incluindo React Hooks `useHookAtTopLevel` e `useExhaustiveDependencies`), `security` e `recommended` ficam ativas como erro bloqueante (0 erros de hooks no baseline atual).
   - Para evitar alterar dezenas de arquivos de negócio/UI fora do escopo da `SAA-27`, apenas as regras com dívida pré-existente mapeada são calibradas explicitamente como `"warn"` (nunca `"off"`) em `biome.json`, com comentário indicando a issue dona da promoção de volta para `"error"`:
     - **A11y pré-existente** (`useSemanticElements`, `useAriaPropsSupportedByRole`, `noStaticElementInteractions`, `useKeyWithClickEvents`, `noAriaHiddenOnFocusable`, `noSvgWithoutTitle`, `noAutofocus`): `"warn"` — endereçadas em `SAA-30` (P10) e `SAA-32`; promover para `"error"` após merge de `SAA-32`.
     - **Suspicious pré-existente** (`useIterableCallbackReturn`, `noAssignInExpressions`): `"warn"` — limpeza incremental nas próximas sprints sem bloquear `SAA-27`.
     - **`noControlCharactersInRegex`**: override pontual (`"off"` ou `"warn"`) **apenas** em `apps/admin-web/src/lib/auth/redirect.ts` (validação intencional de segurança contra caracteres de controle `/[\u0000-\u001f]/` em redirect).
   - **Escopo excluído do lint:** `sops/**`, `**/dist/**`, `**/.next/**`, `**/node_modules/**`, `**/drizzle/**`.
3. **Diretivas `eslint-disable` existentes (26 ocorrências em 20 arquivos):** permanecem intocadas na `SAA-27` para respeitar o limite de `<= 250 linhas` e não tocar em código de negócio; serão removidas oportunisticamente quando os arquivos forem editados.

## Consequências

- **Positivas:** `pnpm lint` determinístico em ~1,5s na raiz cobrindo `apps/*` e `packages/*`; 100% compatível com TypeScript 7.0.2; zero alteração em `sops/` ou lógica de negócio; portão de CI próprio (`.github/workflows/lint-ci.yml`) sem conflito com `SAA-28`.
- **Negativas / Custos:** ferramenta distinta da Central Máxima (ESLint 9). Aceito pelo ganho objetivo de compatibilidade com TS 7.0.2 e velocidade. Regras mantidas em `"warn"` devem ter plano de promoção para `"error"` após `SAA-30`/`SAA-32`.
