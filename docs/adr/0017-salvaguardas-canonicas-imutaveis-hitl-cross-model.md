# ADR-0017: Salvaguardas canônicas imutáveis (Cross-Model, HITL, I2, I3 e I5)

- **Status:** Aceita (Portão 1 aprovado pelo dono em 2026-12-20 — postura mais segura por padrão)
- **Data:** 2026-12-20
- **Autor:** Tech Lead Máxima
- **Issue Linear:** `SAA-40`

## Contexto

A auditoria do Max (`04-auditoria-max.md`, falhas S1, S2 e inconsistências I2, I3, I5, I6) revelou brechas entre a governança declarada nos POPs e a permissividade do servidor/Agent Studio:
1. **S1:** `dynamic-manager.ts` permitia que um override desabilitasse `requiresCrossModelAudit` em agentes canônicos (inclusive 4 especialistas que dependem só dessa flag para entrar no Workflow Crítico: `fazenda-confinamento`, `fazenda-pdca-resultado`, `max-orcamento-fazenda`, `fazenda-questionador`).
2. **S2:** `PropertiesPanel.tsx` exibia switch editável para `hasIrreversibleActions` sem listar `irreversibleActions`, permitindo aparentar desligamento em canônicos onde o servidor ignorava a mudança.
3. **I2:** `SkillPopFrontmatterSchema` aceitava apenas `irreversibleAction` (singular), impedindo `sops/interna/financeiro/regua-boletos-cobranca/SKILL.md` de declarar simultaneamente `emissao_boleto` e `prorrogacao_boleto`.
4. **I3:** `sops/fazenda/resultado/analise-compra-venda-gado/SKILL.md` tratava fechamento de compra/venda como Ação Irreversível no texto e Exemplo 4, mas tinha `irreversibleAction: null` e `requiresHitl: false`.
5. **I5:** 4 POPs com `requiresHitl: true` (`compras-cotacoes-fazenda`, `compra-preditiva-materia-prima`, `expedicao-nf-entrega`, `conteudo-campanhas-marketing`) não exigiam `requiresCrossModelAudit: true` nos turnos comuns.

## Decisão (Postura mais segura por padrão — aprovada pelo dono)

1. **Imutabilidade no servidor (HTTP 422):**
   - Em agentes canônicos (`dynamic-manager.ts`), `requiresCrossModelAudit`, `hasIrreversibleActions` e `irreversibleActions` são **herdados e irredutíveis** (nunca podem ser desligados ou removidos por override).
   - `minNivelPermissao` nunca pode ser reduzido abaixo do piso declarado no catálogo/POP canônico.
   - Qualquer tentativa via `PUT` de reduzir/desligar essas salvaguardas retorna **HTTP 422** com mensagem clara indicando o POP/catálogo canônico responsável pela trava.
2. **Transparência na UI (`PropertiesPanel.tsx`):**
   - Em agentes canônicos, exibir as travas de `requiresCrossModelAudit` e a lista concreta de `irreversibleActions` em modo **somente leitura** com badge explícito de origem (`Herdado · POP + catálogo`).
3. **Múltiplas ações irreversíveis no POP (I2):**
   - Estender `SkillPopFrontmatterSchema` (`packages/shared-types/src/governance.ts`) e `packages/sop-engine/src/validator.ts` para suportar `irreversibleActions: AcaoIrreversivelTipoSchema.array().default([])` mantendo retrocompatibilidade total com `irreversibleAction` (normalizando ambos em helper canônico).
   - Atualizar `sops/interna/financeiro/regua-boletos-cobranca/SKILL.md` declarando `["emissao_boleto", "prorrogacao_boleto"]`.
4. **Ação irreversível formal em compra/venda de gado (I3):**
   - Declarar `requiresHitl: true` e `irreversibleAction: fechamento_compra` (já existente em `AcaoIrreversivelTipoSchema`) em `sops/fazenda/resultado/analise-compra-venda-gado/SKILL.md` e no catálogo de `fazenda-compra-venda-gado`, garantindo disparo do Workflow Crítico no Exemplo 4.
5. **Auditoria cross-model obrigatória nos 4 POPs com HITL (I5):**
   - Ativar `requiresCrossModelAudit: true` nos 4 POPs (`compras-cotacoes-fazenda`, `compra-preditiva-materia-prima`, `expedicao-nf-entrega`, `conteudo-campanhas-marketing`) e nos respectivos agentes em `catalog.ts`, regenerando `docs/03-catalogo-agentes-e-pops.md`.

## Consequências

- **Positivas:** elimina a brecha S1/S2; unifica governança entre POP, catálogo, servidor e Studio; desbloqueia com segurança `SAA-44` (rascunho testável) no Ciclo 2.
- **Negativas:** exige revisão de testes existentes que assumiam desligar `requiresCrossModelAudit` ou 4 POPs sem auditoria (todos atualizados com TDD na própria `SAA-40`).
