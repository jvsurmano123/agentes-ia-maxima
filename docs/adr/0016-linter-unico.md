# ADR-0016: Linter único no monorepo Ecossistema Máxima IA (`pnpm lint`)

- **Status:** Aceita (Revisão 2 ajustada após 1ª devolução do Revisor/QA — Biome 2.6.11; implementação na issue `SAA-27`, branch `fabrica/saa-27-linter-max`)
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

Adotar **Biome (`@biomejs/biome` 2.6.11)** com arquivo único `biome.json` na raiz do monorepo, script raiz `"lint": "biome lint apps packages"` e portão dedicado no CI em `.github/workflows/lint-ci.yml` (separado de `.github/workflows/evals-ci.yml` da `SAA-28` para evitar conflito de merge).

## Regras efetivas no `biome.json` (baseline real em `9939c60`)

- **Escopo:** `files.includes` cobre `apps/**` e `packages/**`; força exclusão de `**/node_modules`, `**/dist`, `**/.next`, `**/drizzle` e `sops`.
- **Preset e severidades gerais:** `linter.rules.preset: "recommended"` (substitui o antigo `recommended: true`, hoje deprecado); `correctness` e `security` permanecem **erro bloqueante** em todo o monorepo, exceto os overrides pontuais abaixo. Nenhuma regra está `"off"`.
- **Dívidas pré-existentes calibradas explicitamente como `"warn"` (nunca `"off"`), com contagem medida:**
  - **`a11y` (98 diagnósticos):** `useSemanticElements` (49), `useAriaPropsSupportedByRole` (14), `noStaticElementInteractions` (11), `useFocusableInteractive` (11), `useKeyWithClickEvents` (10), `noAriaHiddenOnFocusable` (1), `noSvgWithoutTitle` (1), `noAutofocus` (1). **Plano:** corrigir na `SAA-30` (P10) e `SAA-32`; promover cada regra para `"error"` após o merge da `SAA-32`.
  - **`correctness` (41 diagnósticos):** `useExhaustiveDependencies` em 20 arquivos de `apps/admin-web` (não há "0 erros de hooks" no baseline; a afirmação anterior foi removida). **Plano:** limpar as dependências de hooks em `apps/admin-web` nas próximas sprints e promover para `"error"`.
  - **`suspicious` (37 diagnósticos nas regras globais):** `noArrayIndexKey` (19), `useIterableCallbackReturn` (8), `noAssignInExpressions` (4), `noNonNullAssertedOptionalChain` (4), `noImplicitAnyLet` (1), `noMisleadingCharacterClass` (1). **Plano:** limpeza incremental nas próximas sprints; promover cada regra para `"error"` quando a dívida de cada arquivo for zerada.
- **Overrides pontuais (arquivo a arquivo, nunca globais):**
  - `suspicious.noControlCharactersInRegex` como `"warn"` apenas em `apps/admin-web/src/lib/auth/redirect.ts` (2 diagnósticos: validação intencional de caracteres de controle) e `packages/channel-whatsapp/src/formatting.ts` (2 diagnósticos: delimitador de bloco de código). **Plano:** revisar os dois usos intencionais e manter o override restrito a esses arquivos.
  - `security.noDangerouslySetInnerHtml` como `"warn"` apenas em `apps/admin-web/src/app/layout.tsx` (1 diagnóstico: `THEME_BOOT_SCRIPT` estático, sem entrada do usuário); a regra permanece **erro bloqueante** em qualquer outro arquivo do monorepo. **Plano:** substituir o script inline por alternativa sem `dangerouslySetInnerHTML` e remover o override.
- **Sem comentários no `biome.json`:** o parser de configuração do Biome não aceita comentários; a origem, a contagem e o plano de promoção de cada regra em `"warn"` ficam documentados nesta ADR.
- **Diretivas `eslint-disable` existentes (26 ocorrências em 20 arquivos):** permanecem intocadas na `SAA-27` para respeitar o limite de `<= 250 linhas` e não tocar em código de negócio; serão removidas oportunisticamente quando os arquivos forem editados.
- **CI:** `.github/workflows/lint-ci.yml` roda `pnpm lint` em `pull_request` e `push` na `main`, com `permissions: contents: read`, actions fixadas por SHA e `concurrency` isolando `push` por SHA (PRs continuam cancelando execuções antigas do mesmo PR).

## Consequências

- **Positivas:** `pnpm lint` determinístico em ~1 s na raiz cobrindo `apps/*` e `packages/*`; 100% compatível com TypeScript 7.0.2; zero alteração em `sops/` ou lógica de negócio; `security` segue bloqueante no monorepo inteiro (com um único override pontual); portão de CI próprio (`.github/workflows/lint-ci.yml`) sem conflito com `SAA-28`.
- **Negativas / Custos:** ferramenta distinta da Central Máxima (ESLint 9), aceita pelo ganho objetivo de compatibilidade com TS 7.0.2 e velocidade; 181 diagnósticos de dívida pré-existente ficam visíveis como avisos até a limpeza incremental e a promoção para `"error"` descritas acima.
