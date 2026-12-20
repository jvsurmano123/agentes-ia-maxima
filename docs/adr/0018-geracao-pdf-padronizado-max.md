# ADR-0018: Engine e arquitetura de geração de PDF padronizado no Ecossistema Máxima IA (`@maxima/pdf-reports`)

- **Status:** Aceita (para implementação na issue `SAA-73` e suas sub-issues)
- **Alterada em parte por:** ADR-0019 (20/12/2026). O PDF da trava passa a se chamar "Detalhes do pedido" e só é gerado quando o responsável pede `DETALHES <código>` no WhatsApp; deixou de ser "sempre". O tipo interno `TelaVermelha` continua no código.
- **Data:** 2026-12-20
- **Autor:** Tech Lead Máxima
- **Issue Linear:** `SAA-73` (derivada da spec ratificada em `SAA-22`)
- **Spec de referência:** `/var/lib/openbot/OpenBot/Shared/empresa/produto/specs/max-templates-entrega.md`

## Contexto

O dono ratificou (20/12/2026, via Boss na `SAA-22`) duas diretrizes obrigatórias para entregas em PDF do Ecossistema Máxima IA (`jvsurmano123/agentes-ia-maxima`):

1. **Identidade visual única multiproduto:** os PDFs do Max devem seguir o `DESIGN.md` da Central Máxima (A4 retrato, Newsreader 600 em títulos + Inter 400/600 em corpo/números tabulares, papel creme `#fafaf5` na capa/destaques e `#ffffff` no corpo, tinta `#2b1f14`, verde-oliva `#4a7c3f`/`#3d6b35`, dourado `#c4943a` apenas em filete/logo, cantos retos `0 px`, logo oficial da Máxima, rodapé `v{n}` + `página X de Y`, sem emoji e sem status apenas por cor).
2. **Política fechada de obrigatoriedade/proibição de PDF:**
   - **Sempre gerar PDF:** `RelatorioExecutivo` e `TelaVermelha` (alterado pelo ADR-0019: `TelaVermelha` passa a ser gerado só quando pedido, como "Detalhes do pedido").
   - **Só quando pedido explicitamente:** `ParecerTecnico` e `PlanoAcao`.
   - **Nunca gerar PDF:** `Consulta`, `Sondagem` e `PerguntaMeta` (esta regra prevalece sobre qualquer exceção de anexo de Consulta na §2.3 da spec).

O runtime do Max é **Node 22 (`node:22-slim` no Docker + Vercel Serverless ESM via `esbuild` em `apps/mastra-server/scripts/build-vercel.mjs`)**, onde `esbuild` empacota pacotes `@maxima/*` inline em `api/index.mjs`.

## Decisão

1. **Engine de PDF:** adotar **`pdf-lib` (`^1.17.1`) + `@pdf-lib/fontkit` (`^1.1.1`)**, mantendo **100% de paridade tecnológica e visual com a Central Máxima**, que já opera em produção com essa pilha (`repos/central/supabase/functions/_compartilhado/adaptadores/pdf-da-entrega/`).
2. **Módulo dedicado:** criar o pacote de workspace **`packages/pdf-reports` (`@maxima/pdf-reports`)**, isolado de `deterministic-tools` (cálculos puros) e `mastra-server` (rotas/agentes), consumível por servidor, admin e suíte de evals sem dependência circular.
3. **Fontes e marca oficiais:** versionar em `packages/pdf-reports/assets/fontes/` os mesmos arquivos TTF com licenças OFL já validados na Central (`inter-latin-400.ttf`, `inter-latin-600.ttf`, `newsreader-latin-600.ttf`, total ~189 KB) e os caminhos vetoriais oficiais do logo da Máxima (`logoDaMaxima.ts`, proporção `500 x 162,8`), garantindo carregamento compatível tanto em Node/Vitest quanto no bundle ESM do Vercel (`build-vercel.mjs`).
4. **Política e integridade impostas por tipo e contrato:**
   - `decidirGeracaoPdf(tipo, { solicitadoExplicitamente })` rejeita em tempo de execução e em tipo qualquer tentativa de gerar PDF para `Consulta`, `Sondagem` ou `PerguntaMeta`, e exige `solicitadoExplicitamente: true` para `ParecerTecnico` e `PlanoAcao`.
   - Schemas Zod exigem **origem obrigatória em todo número** (`ferramenta_externa`, `ferramenta_deterministica`, `ficha_organizacao`, `informado_pessoa` ou `sem_acesso`) e padronizam o nome do arquivo como `Max_{Tipo}_{Organizacao}_{AAAAMMDD}_v{n}.pdf` (ASCII, sem espaços/acentos).
   - Todo PDF gerado embute texto selecionável/pesquisável (nunca imagem rasterizada) e metadados `Title` + `Language: pt-BR`, verificado em CI por extração automática de texto do PDF.

## Alternativas consideradas e descartadas

| Alternativa | Motivo da rejeição |
|---|---|
| **Playwright / Puppeteer (HTML → PDF)** | Exige binário Chromium (> 300 MB), incompatível com cold-start/limites de Vercel Serverless e infla a imagem `node:22-slim`. |
| **`@react-pdf/renderer`** | Introduz dependência de React/reconciler no backend (`mastra-server`), diverge da engine da Central e traz histórico de incompatibilidade com ESM/Node 22 + React 19. |
| **`jsPDF` + `jspdf-autotable`** | Menor controle de embedding/subsetting de fontes customizadas no Node e já está em processo de substituição por `pdf-lib` na própria Central Máxima. |

## Consequências

- **Positivas:** paridade visual exata entre Central Máxima e Max; zero binário nativo; geração determinística em milissegundos no Node 22 e Vercel Serverless; texto 100% pesquisável testável via Vitest sem navegador; fronteira limpa para evolução multiproduto.
- **Negativas / Custos:** layout tabular e quebras de página exigem primitivos explícitos (`folhaDoPdf`, `tabelaDoPdf`, `indicadoresDoPdf`), mitigados pela reutilização da arquitetura já provada em `pdf-da-entrega/` na Central.
