# Ecossistema Máxima IA

Plataforma independente, multi-tenant e agnóstica a dados e ferramentas que executa agentes de inteligência artificial orientados pela metodologia da Máxima Agronegócios, atendendo simultaneamente a operação interna corporativa e as operações agropecuárias de clientes — 100% no WhatsApp para os usuários, com configuração e operação centralizadas no **Painel Admin Interno** da equipe Máxima.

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

**CLC (Consultor Líder de Contas)**:
O consultor da Máxima que lidera a conta das **Organizações** clientes da sua **Carteira**.
_Avoid_: Gerente de contas, account manager

**Papel**:
Um conjunto nomeado de responsabilidades operacionais (como Gestor de Estoque, Supervisor de Confinamento ou Diretor Financeiro) que uma pessoa pode acumular dentro de uma **Organização**.
_Avoid_: Cargo fixo, usuário

**Nível de Permissão**:
A faixa de autoridade atribuída a um **Papel** em uma escala de 0 a 4 (`0-Leitura`, `1-Coleta`, `2-Gestão/Técnico`, `3-Controladoria/Pré-Lançamento`, `4-Master/Aprovação`), sempre delimitada por escopo de **Unidade** e **Centro de Custo**.
_Avoid_: Acesso solto, perfil admin

**Painel Admin Interno**:
O único painel web da plataforma, de acesso exclusivo da equipe da Máxima Agronegócios (nunca de usuários ou clientes externos), usado para conectar MCPs e **Ferramentas Externas**, configurar a **Ficha da Organização** e os **POPs**, testar no Playground e monitorar exceções, custos e auditoria.
_Avoid_: Painel do cliente, portal do produtor, tela de aprovação do cliente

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

**Conversa do Playground**:
Uma simulação do Playground salva no histórico do operador do **Painel Admin Interno** que a criou, com as mensagens, o Raio-X de cada resposta e o mesmo thread de **Memória de Contexto e Decisões**, para ser retomada depois. Nunca é enviada ao WhatsApp e só o próprio operador a vê.
_Avoid_: Chat salvo, sessão, histórico compartilhado

**Ação Irreversível**:
Qualquer operação com efeito financeiro, fiscal ou contratual definitivo (como pagamento bancário, emissão fiscal ou fechamento de compra) que nunca pode ser executada autonomamente por um agente.
_Avoid_: Execução direta, ação crítica vaga

**Aprovação Humana**:
O aceite explícito e auditável de uma pessoa com **Nível de Permissão** autorizado, obrigatório para liberar uma **Ação Irreversível** ou resolver um **Pedido de Liberação**. Acontece no privado do WhatsApp quando a **Chave da Liberação** está ligada; desligada, a equipe Máxima decide no **Painel Admin Interno**.
_Avoid_: OK informal, confirmação implícita, aprovação por link externo

**Pedido de Liberação**:
A trava automática acionada quando uma **Ação Irreversível**, **Ferramenta Determinística** ou auditoria independente exige revisão e **Aprovação Humana**. Para o usuário, acontece 100% no privado do WhatsApp (mensagem ao responsável com o **Código do Pedido**, opção de ver o PDF "Detalhes do pedido" e confirmação em 2 passos, `LIBERA` e depois `SIM`; silêncio nunca libera). É também o termo dos POPs, das instruções dos agentes e dos nomes de arquivo, porque a resposta do modelo repete o que lê. O termo legado *Tela Vermelha* fica restrito a identificadores internos do código e ao título de seção de POP personalizado antigo, que o validador ainda aceita.
_Avoid_: Tela Vermelha (em qualquer texto), erro genérico, alerta comum, página de aprovação

**Chave da Liberação**:
A configuração por **Organização** que diz quem decide os **Pedidos de Liberação**: ligada, o responsável, pelo WhatsApp; desligada, como nasce, a equipe Máxima, pelo **Painel Admin Interno**. Nunca os dois.
_Avoid_: Modo de aprovação, flag

**Código do Pedido**:
Os 4 caracteres, como `K7Q2`, que identificam um **Pedido de Liberação** aberto na conversa. Acha o pedido, mas não autoriza ninguém.
_Avoid_: Senha, token, PIN

**Dupla Liberação**:
A exigência de duas pessoas diferentes para um **Pedido de Liberação** acima do limite da **Organização** ou com valor ilegível. Entre fazenda e Máxima vale sempre, com uma pessoa de cada lado.
_Avoid_: Aprovação em dobro, segunda via

**Resultado Incerto**:
A situação em que o sistema externo ou o WhatsApp não confirmou se a ação ou a mensagem saiu. Nunca é repetida sozinha; uma pessoa confere.
_Avoid_: Erro, falha, pendente

## Equipes de Agentes

**Equipe de Agentes**:
O conjunto de agentes que atende uma **Organização**, definido pelo tipo dela: a equipe da Máxima (áreas internas, com o Arquiteto) ou a equipe da fazenda (áreas da fazenda e Ponte B2B). Uma equipe nunca enxerga os agentes da outra.
_Avoid_: Catálogo geral, todos os agentes

**Modelo Fazenda**:
A equipe padrão das fazendas, mantida só pela Máxima e herdada na hora por toda **Organização** cliente.
_Avoid_: Template, organização-modelo, cópia padrão

**Ajuste**:
A mudança que uma camada faz sobre um agente ou **POP** herdado, guardando só as partes que ela decidiu diferente; o resto continua vindo da camada de cima.
_Avoid_: Override, customização, cópia

**Agente Exclusivo**:
Um agente criado para uma única fazenda, que não existe no **Modelo Fazenda** até ser promovido para ele.
_Avoid_: Agente custom, agente local

**Pedido de Agente**:
A solicitação de um agente novo feita por uma fazenda ao Max e atendida ou recusada pela equipe da Máxima, com aviso a quem pediu.
_Avoid_: Ticket, chamado, pedido de compra

**Área**:
Um tema de trabalho da **Equipe de Agentes** de uma **Organização**, conduzido por um agente Diretor, como Financeiro & Controladoria, Pessoas & RH ou Negócios da Pecuária.
_Avoid_: Departamento, setor, tema solto

## Inteligência Artificial da Plataforma

**Conexão de IA**:
O acesso da plataforma a um provedor de modelos de IA (endpoint e chave), mantido pela Máxima e usado por todas as **Organizações**.
_Avoid_: Provedor, API key solta, credencial

**Função de IA**:
Um papel fixo que a IA cumpre na plataforma (roteador, executor, auditor, transcrição ou fala), com um modelo principal e um reserva de outro provedor.
_Avoid_: Role, modelo padrão, Papel

## Canal WhatsApp

**Número da Máxima**:
O único número de WhatsApp da plataforma, pelo qual o Max conversa nos grupos e no privado de todas as **Organizações**.
_Avoid_: Número da fazenda, sessão por cliente, bot

**Grupo de Área**:
Um grupo de WhatsApp de uma **Organização** (e, se escolhida, de uma **Unidade**) em que o Max atende só as **Áreas** definidas para ele, ou todas.
_Avoid_: Grupo da fazenda, grupo do bot

**Porteiro de Envio**:
O ponto único pelo qual toda mensagem ativa do Max no WhatsApp (rotinas, **Cobrança Ativa**, alertas e avisos) passa para checar destino, permissão, **Preferência de Envio** e horário da **Organização**, com registro na auditoria e sem cota fixa por papel. Dado sensível nunca vai a grupo. O volume por pessoa é medido e gera alerta no Admin; o aviso e as respostas do **Pedido de Liberação** nunca são barrados por volume, horário ou preferência.
_Avoid_: Disparo direto, fila solta de rotina, cota fixa por papel

**Preferência de Envio**:
A escolha da pessoa sobre as mensagens que o Max manda por conta própria: `parar`, `pausar` (7 dias), `só à tarde` ou `voltar`. Não barra **Pedido de Liberação** nem resposta ao que ela perguntar.
_Avoid_: Descadastro, opt-out, bloqueio

**Mensagem Adiada**:
A mensagem ativa que espera o horário permitido e é conferida de novo antes de sair, junto com as outras da mesma pessoa.
_Avoid_: Mensagem agendada, fila

## Metodologia Máxima

**PDCA**:
O ciclo mensal Planejar → Executar → Checar → Agir com que a Máxima compara o **Previsto × Ocorrido** de cada **Organização**, entende o porquê de cada desvio e fecha com **Plano de Ação**.
_Avoid_: Reunião de resultado, fechamento solto

**Previsto × Ocorrido**:
O confronto entre o que o orçamento e o planejamento previam e o que de fato aconteceu num período (no financeiro, "orçado × realizado"), sempre julgado contra a **Meta** da própria **Organização**.

**Meta**:
O valor-alvo de um indicador combinado com a própria **Organização** (por escopo e período), com a tolerância de desvio aceita; não existe meta universal.
_Avoid_: Benchmark, padrão de mercado, faixa ideal

**Indicador Sagrado**:
Um dos indicadores que a metodologia Máxima sempre acompanha contra a **Meta** (como GMD, GDC, custo da @ produzida, EBITDA e CPV), obtido só por **Ferramenta Determinística**.
_Avoid_: KPI genérico, métrica solta

**GMD (Ganho Médio Diário)**:
O ganho de peso vivo por cabeça por dia num período.
_Avoid_: Ganho de carcaça

**GDC (Ganho de Carcaça)**:
O ganho de carcaça por cabeça por dia num período, também expresso em @ produzidas.
_Avoid_: GMD, ganho de peso

**Organograma**:
A estrutura de cargos de uma **Organização**: quem é responsável por quê e a quem responde; é por ele que as ações são direcionadas e escaladas.
_Avoid_: Lista de contatos, hierarquia de agentes

**Ficha da Organização**:
O registro, por **Organização**, das suas **Metas** e tolerâncias, do seu **Organograma**, do estilo de comunicação combinado e das fontes de onde vem o ocorrido.
_Avoid_: Cadastro da fazenda, memória do agente

**Plano de Ação**:
O conjunto de ações que fecha um desvio do **PDCA**, cada uma com quem (pessoa real do **Organograma**), o quê, quando, prioridade e a **Prova da Ação** combinada. Cada ação tem um código fixo na **Organização**, como `A17`.
_Avoid_: Tarefa solta, to-do, combinado verbal

**Prova da Ação**:
A foto, documento, áudio, número ou texto que comprova uma ação do **Plano de Ação**, ligado à mensagem original e à data dela. Prova duvidosa vai ao gestor; o Max nunca reprova sozinho.
_Avoid_: Anexo, comprovante solto

**Cobrança Ativa**:
O acompanhamento em que a IA envia cada ação do **Plano de Ação** ao responsável e cobra no prazo e nos atrasos, escalando a quem está acima no **Organograma** quando a ação não anda.
_Avoid_: Lembrete passivo, follow-up manual
