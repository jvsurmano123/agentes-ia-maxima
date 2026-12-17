# Alçadas de Margem Comercial (Referência Metodológica)

| Faixa de Margem Líquida (`margemPct` de `calcularMargemProposta`) | Status | Ação Obrigatória |
|---|---|---|
| Maior ou igual a `margemAlvoPct` da Organização | Verde | Liberação direta após conferência determinística (`calcularMargemProposta`) e Auditoria Cross-Model. |
| Entre `margemMinimaPct` (inclusive) e `margemAlvoPct` | Amarelo | Liberação com registro de justificativa na **Memória de Contexto e Decisões** e ciência do `dir-comercial-crescimento`. |
| Abaixo de `margemMinimaPct` ou margem em R$/t negativa | **Tela Vermelha** | Bloqueio automático (`suspend()`), Auditoria Cross-Model e exigência de **Aprovação Humana** (Nível 4) para `envio_proposta_abaixo_margem`. |

> Os percentuais exatos de margem mínima (`margemMinimaPct`) e margem alvo (`margemAlvoPct`) são configurados nos parâmetros da **Organização** e nunca devem ser hardcoded, estimados ou alterados pelo agente. Sem `margemMinimaPct` configurado, a proposta não é validada e o caso é escalado à Diretoria Comercial. Sem `margemAlvoPct`, não existe faixa Amarelo.
