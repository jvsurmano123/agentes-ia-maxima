# Zero banco de dados de negócio (arquitetura Tool-First, ferramentas determinísticas puras e memória em 2 escopos)

A plataforma de agentes **não armazena nem espelha dados operacionais ou financeiros de negócio** (custos, extratos, estoque, lotes, consumo, pastos, notas fiscais ou pedidos). Todo evento ou pergunta consulta ou aciona em tempo real as **Ferramentas Externas** concedidas àquela Organização e àquele Agente via `RequestContext` (com pool gerenciado de `MCPClient` + adapters REST/Open Finance/ingestão); se não houver ferramenta conectada ou dado disponível, o agente informa explicitamente que não tem acesso à informação, sem nunca inventar.

Complementarmente, todas as **Ferramentas Determinísticas** da metodologia Máxima (ex.: `calcularGMD`, `calcularMargem`, `validarDesvioBalanca`, `classificarFarolPasto`, `ratearPlanoMatricial`) são **funções puras e 100% agnósticas à origem dos dados** — recebem variáveis tipadas (`Zod`) vindas de qualquer ferramenta externa ou entrada do usuário e devolvem o cálculo exato. A **Memória de Contexto e Decisões** roda no Mastra Memory (`@mastra/pg`: Observational Memory + Working Memory + Semantic Recall) em **2 escopos** (`Pessoa` e `Contexto/Decisões`), com regra explícita para nunca cristalizar números antigos de negócio como fato atual.

## Considered Options

- **Espelho / Modelo Canônico sincronizado no PostgreSQL da plataforma:** ofereceria consultas locais rápidas, mas transformaria a plataforma de IA em mais um ERP para sincronizar e reconciliar, gerando dado defasado (*stale data*) e acoplamento a schemas de terceiros.
- **Ferramentas de cálculo acopladas a um ERP específico (ex.: `calcularGMDDoMaxSync`):** impediria reutilizar a metodologia Máxima quando os dados vierem do FarmTell, de um Excel ou de um áudio de campo.

## Consequences

- A fonte da verdade dos dados de negócio permanece sempre nas ferramentas da própria Organização (ERP OB, MaxSync, Central Máxima, Pluggy, FarmTell, planilhas etc.).
- O valor proprietário do produto concentra-se integralmente na **padronização, metodologia Máxima, POPs, ferramentas determinísticas puras, governança, memória de contexto/decisões e auditoria em 3 camadas**.
- O pool de `MCPClient` deve gerenciar conexões HTTP por Organização com TTL e cleanup explícito para evitar vazamento de sockets ou recriação desnecessária a cada requisição.
- O Observer/Reflector da Observational Memory recebe instrução fixa para registrar decisões, preferências e combinados — nunca fixar saldos, estoques ou custos antigos como verdade permanente.

## Escopo das integrações externas (REST e MCP)

O servidor define a fazenda e a Organização de cada chamada, com os valores de `config` da concessão. O código não tenta listar todos os nomes que um campo pode ter; vale esta regra (`packages/tool-registry/src/escopo-servidor.ts`):

- **Campo de texto ou de caminho** escrito pelo modelo, em qualquer nível, precisa estar em `camposDoModelo`. Sem declaração, a resposta é `ESCOPO_NAO_RESOLVIDO`, com o nome a declarar. Data, número em campo numérico, sim ou não e medida em `unidade` seguem sem declaração.
- **Identificador numérico, ou citado num campo de consulta** (`lote_id: 22`, `lote_id = 22`): segue junto quando a ferramenta recebe um valor do servidor (campo do schema preenchido por `escopoServidor` ou `usarIdDaOrganizacao`, ou cabeçalho fixo de tenant na concessão). Quando não recebe, também precisa de declaração.
- **`camposDoModelo`** aceita `campo` (vale em toda a concessão) ou `ferramenta.campo` (só naquela; prefira esta). Não aceita nome que só diz fazenda, tenant ou Organização com um qualificador (`fazenda_atual`). Declarado, o campo também leva texto comum que cita a fazenda, mas nunca consulta livre.
- **`credencialRestrita: true`** dispensa a declaração e permite consulta livre. Só vale quando a credencial já enxerga apenas aquela fazenda.
- O recurso não pode ser escolhido pelo valor (`/{recurso}/{id}` com `fazendas`, `{ "tipo": "fazenda", "id": "..." }`).
- Uma chamada leva até 120 mil caracteres (`TEXTO_LONGO_DEMAIS`).

Cada recusa vira um evento de auditoria, sem o valor pedido, e um aviso na lista de Concessões. `config` inválido não é gravado.

Consequência: toda concessão ativa que receba campo de texto ou de caminho precisa ser revista antes de publicar.

## Checklist de seções

- [x] Contexto e problema: dados de negócio ficam nas ferramentas da Organização; o escopo de cada chamada é do servidor.
- [x] Decisão: tool-first, e campo de texto ou de caminho do modelo só com declaração ou credencial restrita.
- [x] Alternativas consideradas: espelho local e cálculo por ERP, acima; lista de nomes de campo, descartada por nunca ficar completa.
- [x] Consequências e riscos: concessões ativas precisam de declaração antes de publicar; credencial marcada como restrita sem ser anula a regra.
- [x] Dados/PII: não se aplica: nenhum dado novo é guardado.
- [x] Acesso e permissões: `config` da concessão continua restrito ao Nível 4 da Máxima.
- [x] Retenção e expurgo: não se aplica: nada novo é persistido.
- [x] Rollback/reversão: reverter o código; os campos novos de `config` são ignorados pela versão anterior.
- [x] Dependências e impacto: ADR-0023 (níveis) e `packages/tool-registry`.
- [x] Plano de migração/adoção: sem migration; levantar as concessões REST e MCP e preencher `config` antes de publicar.
