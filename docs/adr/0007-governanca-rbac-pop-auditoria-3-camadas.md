# Process-as-Code (POPs), RBAC em 5 níveis, trava HITL e auditoria em 3 camadas no Mastra

Codificamos a metodologia da Máxima como **POPs versionados no Git** (com parâmetros, horários, limiares e treinamento/tom personalizáveis por Organização e por Agente no banco), protegidos por **RBAC acumulável em 5 níveis** (escopo por Unidade, Centro de Custo e Carteira), **trava absoluta em código para ações irreversíveis** (HITL obrigatório) e **auditoria em 3 camadas** implementada com os blocos nativos do Mastra:
1. Guardrails rápidos (RBAC, Carteira, anti-injeção) em **`inputProcessors` / `outputProcessors`**;
2. **Mastra Workflows** para processos críticos: `Step 1 (Agente Executor + Ferramentas Externas/Determinísticas)` → `Step 2 (Validador Determinístico em TypeScript puro)` → `Step 3 (Agente Auditor independente em outra família de modelo via Mastra Model Router, sem o histórico conversacional do executor)`;
3. Qualquer divergência aciona `suspend()` com **Tela Vermelha**; qualquer **Ação Irreversível** aciona `suspend()` aguardando **Aprovação Humana**.

Em grupos de WhatsApp, a autorização é sempre avaliada pelo **Nível de Permissão de quem perguntou** (se um usuário autorizado pergunta explicitamente no grupo, recebe a resposta ali mesmo; usuários sem permissão são bloqueados).

## Considered Options

- **Agente único com prompt longo sem auditoria independente:** menor latência e custo, mas vulnerável a alucinação numérica, bajulação e viés de confirmação.
- **Teto fixo de sigilo em grupos impedindo respostas a usuários autorizados:** poderia proteger contra descuidos, mas cria fricção artificial quando o próprio diretor ou produtor pergunta conscientemente dentro de um grupo.

## Consequences

- Nenhuma ação irreversível (pagamento bancário, fechamento de compra, emissão fiscal) pode concluir sem `suspend()` e `resume()` explícito por usuário autorizado; no Open Finance (Pluggy), operações bancárias limitam-se a leitura e pré-lançamento/iniciação com confirmação no app bancário.
- O Mastra Model Router precisa manter pelo menos duas famílias distintas de modelos configuradas (ex.: Anthropic + Google ou OpenAI) para garantir auditoria verdadeiramente independente.
- O estilo de comunicação, cadência e regras anti-transbordamento do balde ficam configurados no treinamento/parâmetros de cada Organização e Agente, evitando regras engessadas iguais para perfis diferentes.
