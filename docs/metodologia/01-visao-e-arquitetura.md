# Visão do produto e arquitetura do Cérebro Máxima no Mastra

> Fontes: entrevista com o time (2026-12-18), reunião Máxima × Claudete (15/12/2026, transcrição corrigida v2) e referência técnica do Mastra (`docs/agents/mastra-referencia.md`, `@mastra/core` 1.89). Minutos `[mm:ss]` citam a transcrição (P1 = parte 1, P2 = parte 2).

## 1. O que a reunião deixou claro (requisitos)

### 1.1 O produto é o cérebro, não o software
- "Software é commodity" — o produto é **a IA treinada na metodologia Máxima** (P1 12:20, 15:47). Software vira lugar de registro/visualização (Central Máxima); **entrada de dados é pelo WhatsApp** (áudio, foto) (P2 34:22).
- **Agnóstico à fonte:** FarmTell, DSM, TOTVS, ERP OB, MaxSync, banco/Open Finance. Tem API/MCP, conecta; não tem, "faz igual a um ser humano" (P1 49:01, 59:50; P2 14:14–14:58).
- Missão: **previsto × ocorrido**, com o ocorrido vindo de onde estiver (ex.: banco) (P2 15:39).

### 1.2 Postura do agente
- **Questionador, preditivo (não corretivo), anti-bajulação.** "IA tem que ser preditiva. Software é corretivo." (P1 37:29). Contraexemplo: o agente "Miguel Antônio" alucinou endividamento (20 depois 46) e recomendou girassol no pivô sem mercado (P1 26:48, 37:52).
- **Não formula — questiona** a dieta/decisão no contexto real (logística, disponibilidade regional, contratos que podem falhar) (P1 36:17).
- **Resposta real e com origem:** entrega o número **e de onde veio**; quando há ambiguidade, pergunta (período? qual centro de custo?) antes de responder (P2 16:05).
- **Checa no padrão Máxima:** relatórios (ex.: confinamento) são enviados para a IA questionar (P1 39:15).

### 1.3 Comunicação
- **Humanizada e calorosa**, com continuidade (não repete "tudo bem?" 10 minutos depois) (P1 58:40).
- **Adaptada ao perfil comportamental** da pessoa (dominante, influente, estável, conforme) e à preferência de formato (áudio × texto × PDF, voz) (P1 22:11; 67:35).
- **Personalidade configurável por cliente:** a Máxima é profissional por padrão; humor só se o cliente gostar (P1 20:45).
- **Escada de valor:** cada nível recebe o compilado na forma que entende — dono, gerente, vaqueiro (ranking, pontos, troféus) (P1 54:31).
- **O balde não pode transbordar:** filtrar, priorizar **o que dói no bolso**; "se mandar três mensagens, ele nunca mais vai ler" (P1 55:11; P2 31:31).

### 1.4 Ação, cobrança e rotina
- **Plano de ação:** quem / o quê / quando / prioridade. Se faltar prazo, **a IA pergunta** (P1 47:45–48:16).
- **Cobrança ativa:** a IA verifica se a pessoa leu e **o que fez**; exige evidência (foto de fezes, bebedouro lavado, coordenada GPS do lançamento) (P1 41:11, 41:55, 45:55).
- **Rotinas com horário:** compilado às 7h, contas a pagar às 10h, acompanhamento de trato às 10h (P1 60:28, 61:53, 63:38).
- **Justiça na cobrança:** tolerância por indicador (ex.: desvio de 10 kg na balança não se cobra; 15 kg ou 90 kg, sim) (P1 63:38).
- **Continuidade nos processos:** pedido-mãe aberto, entrega parcial, prazo vencido, então cobra o vendedor (P1 58:22).

### 1.5 Hierarquia, permissões e segurança
- **Papéis acumuláveis**, 5 níveis (0 = ler … 4 = pagar), "ninguém atravessa ninguém", quem conversa e quem não conversa com a IA (P1 56:20–57:25, 62:29).
- **Fluxo de assinaturas:** pede → IA cota → dono dá ok → vendedor assina → técnico assina → financeiro lança → **humano paga**. "A IA não executa o fechamento." (P1 57:28; P2 50:06)
- **Faz, confere, audita:** três IAs que não se conversam, auditor em outro modelo; parâmetro fora significa **tela vermelha** e um humano dá o ok (P2 59:45–60:26).
- **Cálculo é determinístico** (ferramenta), não da LLM (P2 59:10).
- **Um orquestrador ("CEO dos agentes")** com agentes invisíveis abaixo, cada um usando a melhor LLM (P2 47:18–48:22). "Uma Claudete para cada colaborador… os Max conversam com o Máximo." (P2 28:51–29:21)

### 1.6 Prioridade: primeiro a casa da Máxima (interno)
- Financeiro: posição de caixa × meta, contas a pagar/receber, **envio de boleto** (caso dos R$ 300 mil), prorrogação, imposto do dia 25 (P2 17:54, 63:10–64:19).
- Indústria: toneladas em aberto, status do pedido do cliente, NF e boleto automáticos para o cliente provisionar (P2 18:20, 23:47).
- Compras: estoque de MP, compra preditiva (dólar), **cotar e cobrar fornecedor que não passa preço** (P2 26:21, 41:41).
- Comercial: proteger margem de proposta (P2 26:59); prospecção com inteligência (quem é, tamanho, licença de confinamento) (P2 46:37).
- Marketing: agentes já existem, mas descentralizados — centralizar sob um orquestrador (P2 47:00).
- Consultoria: diagnóstico de cliente novo (extrato de 12 meses, "diz que produz 6 @, produz 4") (P2 38:59), onboarding em 20–30 dias (KML, acesso financeiro e produtivo, planejamento) (P2 20:13), agenda e rota do consultor, relatório de visita por áudio (P2 52:58), reuniões transcritas viram tarefas (P2 38:17, 53:20).

## 2. Princípio de desenho: prompt ≠ skill ≠ ferramenta ≠ memória

| Camada | O que contém | Primitivo Mastra |
|---|---|---|
| **Identidade (prompt)** | Quem o agente é, o que pode e não pode fazer, postura Máxima, voz da frente, regras permanentes | `instructions` dinâmicas por `requestContext` |
| **POP (skill)** | Procedimento para resolver **um problema específico** com a metodologia: gatilho, perguntas, roteiro de investigação de causa, cálculos, alçadas, formato de entrega | `createSkill` / `SKILL.md` + resolver por Organização (divulgação progressiva: `skill_search` → `skill`) |
| **Ferramenta** | Cálculo exato (GMD, GDC, custo da @, margem…) e conectores com as fontes | `createTool` (determinística), MCP/API por fonte, `requireApproval` em ações |
| **Memória** | Pessoa (perfil, preferências), Organização (metas, tolerâncias, organograma da fazenda, combinados) e conversa (continuidade) | `Memory` (working memory com schema), memória da Organização dedicada |

Regra de ouro: o que vale **sempre** vai no prompt; o que vale **só em certas tarefas** vai em skill (POP); número **nunca** vem da LLM, só de ferramenta; meta e organograma vêm da memória da Organização.

## 3. Arquitetura proposta (Mastra)

### 3.1 Instruções em camadas (montadas por um único módulo)
1. **Núcleo Máxima** (igual para todos, vem primeiro para aproveitar cache de prompt): resultado na última linha, PDCA previsto × ocorrido, postura questionadora/preditiva/anti-bajulação, número com fonte, não executa ação irreversível.
2. **Voz da frente:** fazenda, interno, comercial.
3. **Identidade do agente:** papel no organograma, o que resolve, o que não faz, para quem delega.
4. **Quem está falando:** papel, nível, escopo, perfil comportamental e formato preferido (da memória da pessoa).
5. **Contexto da Organização:** metas, tolerâncias e organograma da fazenda (da memória da Organização).

### 3.2 Hierarquia espelhando o organograma
- **Max (orquestrador):** ponto único no WhatsApp; identifica a pessoa e delega. Padrão **supervisor** do Mastra (`agents`), com ganchos de delegação (`messageFilter`, `onDelegationComplete.resultText`) para **o especialista falar direto**, sem reescrita em cascata.
- **Agentes de área** espelhando o organograma real (Expansão: consultoria/CLC, comercial, marketing, experiência do cliente; Operações: financeiro, administrativo, indústria, RH, nutrição) + **frente Fazenda** (cada cliente, com o organograma próprio mapeado).
- **Especialistas por problema** com seus POPs (desvio de ganho, custo da @, mortalidade, compra/ágio, caixa, pasto, mão de obra, consumo/curva, comunicação/PNL…).

### 3.3 Faz → confere → audita
- **Faz:** o especialista, com ferramentas determinísticas.
- **Confere:** *output processor* com `abort({ retry: true })`. Barra e manda refazer no mesmo turno se faltar fonte de número, comparação com a meta, próximo passo com dono/prazo, ou se a mensagem "transbordar o balde".
- **Audita:** auditor em outra família de modelo, sem o histórico do executor, com `structuredOutput`; divergência gera `suspend()` → **Tela Vermelha** → aprovação humana.
- Ações irreversíveis: `requireApproval` amarrado aos argumentos exatos + fluxo de assinaturas.

### 3.4 Proatividade
- **Workflows agendados** (`schedule: { cron }`): compilado das 7h, contas a pagar das 10h, trato das 10h, fechamento mensal do PDCA.
- **Cobrança de plano de ação** como workflow com `suspend/resume`: envia ao responsável, espera evidência (foto/áudio/GPS), cobra de novo no prazo e escala para quem está acima.

### 3.5 Memória
- **Pessoa:** perfil comportamental, formato preferido, apelido, combinados.
- **Organização:** metas e tolerâncias por indicador, organograma da fazenda (quem é quem, quem cobrar), parâmetros. O agente **pergunta, confirma e grava**; o time vê/edita no admin (fonte de verdade única: `organizacoes.parametrosMetodologia`). A regra de memória atual que proíbe números (`apps/mastra-server/src/memory/memory.ts:21`) precisa separar **meta (pode)** de **realizado (sempre da ferramenta)**.
- **Conversa:** continuidade no thread.

### 3.6 Qualidade contínua
- **Scorers ao vivo** nos agentes (amostragem) e **`runEvals` com gates no CI**, com casos tirados das reuniões. Exemplos: o "teste Miguel Antônio" (número inconsistente / bajulação / girassol sem mercado), "o Dudu viu?" (cobrança), "período e centro de custo?" (pergunta de desambiguação).
- Observabilidade com tags por Organização e frente.

## 4. Pontos em aberto
- Mapa exato da hierarquia de agentes × organograma (quais áreas internas viram agentes primeiro).
- Formato da ficha da Organização (metas, tolerâncias, organograma) e quem pode editá-la.
- Primeiro piloto: a reunião aponta o **financeiro interno** (contas a pagar/receber, boleto, posição de caixa × meta).
