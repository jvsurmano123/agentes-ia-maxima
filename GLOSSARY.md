# Ecossistema Máxima IA

Plataforma independente, multi-tenant e agnóstica a dados e ferramentas que executa agentes de inteligência artificial orientados pela metodologia da Máxima Agronegócios, atendendo simultaneamente a operação interna corporativa e as operações agropecuárias de clientes.

## Estrutura Multi-Tenant e Governança

**Organização**:
A entidade raiz de isolamento de permissões, ferramentas conectadas, memórias e custos na plataforma; pode ser a própria Máxima (`interna`) ou um grupo pecuário cliente (`cliente`).
_Avoid_: Tenant, cliente, grupo, empresa

**Unidade**:
Uma subdivisão física ou jurídica pertencente a uma **Organização**, como uma fazenda, fábrica, filial ou holding familiar.
_Avoid_: Fazenda solta, filial, site

**Carteira**:
O conjunto explícito de **Organizações** clientes que um usuário da **Organização** interna da Máxima tem autorização para atender e consultar.
_Avoid_: Lista de clientes solta, acesso global

**Papel**:
Um conjunto nomeado de responsabilidades operacionais (como Gestor de Estoque, Supervisor de Confinamento ou Diretor Financeiro) que uma pessoa pode acumular dentro de uma **Organização**.
_Avoid_: Cargo fixo, usuário

**Nível de Permissão**:
A faixa de autoridade atribuída a um **Papel** em uma escala de 0 a 4 (`0-Leitura`, `1-Coleta`, `2-Gestão/Técnico`, `3-Controladoria/Pré-Lançamento`, `4-Master/Aprovação`), sempre delimitada por escopo de **Unidade** e **Centro de Custo**.
_Avoid_: Acesso solto, perfil admin

## Domínio Financeiro Matricial

**Centro de Custo**:
O negócio ou frente produtiva dentro de uma **Unidade** onde receitas e gastos são apurados (como Confinamento, Pasto, Café, Soja, Indústria ou Consultoria).
_Avoid_: Plano de contas, setor solto

**Conta Gerencial**:
A classificação da natureza financeira de uma movimentação (como Diesel, Nutrição, Mão de Obra ou Herbicida) que cruza horizontalmente todos os **Centros de Custo**.
_Avoid_: Categoria, rubrica solta

**Plano de Contas Matricial**:
A matriz que cruza **Centros de Custo** nas colunas e **Contas Gerenciais** nas linhas, utilizada pela metodologia da Máxima para interpretar e questionar resultados financeiros consultados nas **Ferramentas Externas**.
_Avoid_: Planilha financeira, tabela de contas

## Orquestração, Memória e Ferramentas

**POP**:
Um Procedimento Operacional Padrão estruturado que define gatilho, perguntas obrigatórias, metodologia, validações, alçadas e regras de negócio que os agentes devem seguir.
_Avoid_: Prompt solto, script, fluxo informal

**Ferramenta Externa**:
Qualquer sistema de fora da plataforma (como ERP OB, MaxSync, Central Máxima, Pluggy, FarmTell ou planilhas) que um agente consulta ou aciona em tempo real para obter dados ou registrar eventos.
_Avoid_: Integração hardcoded, banco espelho

**Ferramenta Determinística**:
Uma função pura e agnóstica à origem dos dados que executa cálculos ou validações exatas da metodologia da Máxima (como cálculo de GMD, margem mínima, desvio de balança ou farol de pasto) sobre variáveis vindas de qualquer **Ferramenta Externa** ou entrada do usuário.
_Avoid_: Cálculo de cabeça do LLM, script acoplado a ERP

**Concessão de Ferramenta**:
A autorização explícita que define quais **Ferramentas Externas** e **Ferramentas Determinísticas** (com suas credenciais e modos de leitura/escrita) estão acessíveis para uma **Organização** e para cada agente específico.
_Avoid_: Acesso aberto, chave compartilhada

**Memória de Contexto e Decisões**:
O histórico persistido pelo agente contendo contexto conversacional, preferências da pessoa, decisões tomadas, pendências e aprendizados operacionais — nunca cópia de dados transacionais ou financeiros das **Ferramentas Externas**.
_Avoid_: Banco de dados da fazenda, espelho de ERP

**Ação Irreversível**:
Qualquer operação com efeito financeiro, fiscal ou contratual definitivo (como pagamento bancário, emissão fiscal ou fechamento de compra) que nunca pode ser executada autonomamente por um agente.
_Avoid_: Execução direta, ação crítica vaga

**Aprovação Humana**:
O aceite explícito e auditável de uma pessoa com **Nível de Permissão** autorizado, obrigatório para liberar uma **Ação Irreversível** ou resolver uma **Tela Vermelha**.
_Avoid_: OK informal, confirmação implícita

**Tela Vermelha**:
O estado de bloqueio automático acionado quando uma **Ferramenta Determinística** ou auditoria independente detecta divergência, risco ou violação de **POP**, exigindo revisão e **Aprovação Humana**.
_Avoid_: Erro genérico, alerta comum
