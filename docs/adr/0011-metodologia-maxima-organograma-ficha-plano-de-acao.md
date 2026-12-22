# Metodologia Máxima embutida: agentes espelhando o organograma, instruções em camadas, Ficha da Organização e Plano de Ação com Cobrança Ativa

Os prompts, POPs e exemplos anteriores não vieram do time da Máxima e foram descartados. Reconstruímos os agentes a partir da metodologia: **PDCA "na veia"** (previsto × ocorrido contra a meta da própria Organização), foco na última linha (lucro do dono), número sempre vindo de ferramenta, **Plano de Ação** com quem / o quê / quando / prioridade e uma IA **ativa**, que envia e cobra as ações. Para isso decidimos:

1. **A hierarquia espelha o organograma real.** São 3 agentes estruturais, **12 Diretores de área** e **44 especialistas**, num total de **59 agentes canônicos**. Isso substitui as contagens do ADR-0010 (7 / 22 / 32), mas mantém a estrutura em 3 níveis, os POPs como Skills e o Arquiteto. Cada especialista tem exatamente um POP (`sops/<frente>/<área>/<pop>/SKILL.md`), e o POP diz COMO resolver o problema.
2. **As instruções são montadas em camadas, sempre na mesma ordem:**
   - **Núcleo Máxima** — igual para todos e marcado para cache de prompt;
   - **Identidade** — posição no organograma, missão, o que resolve, o que NÃO faz e os Indicadores Sagrados;
   - **Treinamento da Organização** — Agent Studio: voz da frente, balde e exemplos;
   - **Quem está falando** — papel, Nível de Permissão, cargo no organograma, perfil e formato preferido;
   - **Contexto da Organização** — a Ficha.

   Em resumo: o prompt define quem o agente é; o POP define como ele resolve.
3. **Meta é da Organização, nunca universal.** Metas e tolerâncias, o organograma da fazenda/empresa, o estilo de comunicação e as fontes do ocorrido ficam na **Ficha da Organização**. Ela é guardada nas chaves reservadas de `parametrosMetodologia` (agora com até 64 KB) e editada pelo Admin ou pela IA.
   - A IA só grava depois de uma confirmação explícita de alguém de **Nível ≥ 2**, e nunca a partir de uma rotina agendada.
   - Cada gravação é auditada (`ficha.<tipo>`).
   - Itens inválidos já existentes são preservados para o Admin corrigir.
   - Sem meta cadastrada, o agente calcula, não julga, pergunta a meta e oferece gravá-la.
4. **O Plano de Ação é persistido como eventos append-only no audit log** (`plano_acao.evento`). Cada evento carrega o delta e o **retrato versionado** do plano; na leitura vale o retrato de maior versão de cada plano. Não criamos tabela nova.
5. **A Cobrança Ativa é uma rotina determinística, sem LLM**, disparada por agendamento com `payload.rotina = "cobranca_plano_acao"`.
   - Envia WhatsApp ao responsável no dia do prazo e a cada dia de atraso, no máximo uma vez por dia no fuso da Organização.
   - A partir da 3ª cobrança sem conclusão, também escala para o superior (`reportaA` no organograma da Ficha).
   - Prazo novo, responsável novo ou reabertura iniciam um novo ciclo de cobrança: o histórico fica, mas só as cobranças do ciclo atual contam para escalar (justiça na cobrança).
   - Quem não conversa com a IA é cobrado pelo superior.
   - Concluir uma ação exige a evidência combinada; mudar prazo ou responsável, cancelar ou reabrir exige Nível ≥ 2. O prazo novo não pode ser no passado.

## Considered Options

- **Benchmarks fixos nos POPs** (ex.: "GMD bom acima de X", "desvio aceitável de 15 kg"): é simples, mas as metas variam por fazenda, sistema e época. Cobrar contra um padrão alheio é injusto e foi exatamente o que o time rejeitou.
- **Metas e organograma na Working Memory do Mastra:** a memória é por pessoa/conversa, não é compartilhada entre os agentes e as pessoas da mesma Organização, não é editável nem auditável no Admin e tende a cristalizar valores antigos. A Ficha é configuração da metodologia, não dado de negócio, então não contradiz o ADR-0008.
- **Tabela nova para planos de ação:** exigiria migration, RLS e telas novas. O audit log já é append-only, isolado por Organização e auditável, e o histórico completo de cada plano (quem mudou o quê e quando) vem de graça. Vale revisitar se o volume de planos crescer.
- **Cobrança redigida por um agente LLM agendado:** custaria tokens a cada execução, não seria determinística e correria o risco de "lembrar" status errado. Cobrança é regra simples: data, responsável, superior e contagem.

## Consequences

- A leitura de planos traz o retrato mais recente de cada plano, sem janela de eventos: um plano aberto antigo continua aparecendo e podendo ser alterado.
- As escritas nos planos travam a Organização no banco e releem o estado antes de gravar, então duas instâncias juntas não perdem mudança. A Ficha continua serializada **dentro do processo**: entre instâncias, vale a última gravação.
- Cobrar exige sessão de WhatsApp ativa na Organização e telefone do responsável (organograma da Ficha ou cadastro de usuários). Sem isso, a rotina reporta "sem sessão" ou "sem contato" em vez de falhar em silêncio.
- Todo especialista recebe as ferramentas da metodologia, além de `avaliarDesvioMeta`:
  - `consultar_ficha_organizacao`;
  - `registrar_na_ficha`;
  - `registrar_plano_acao`;
  - `consultar_planos_acao`;
  - `atualizar_acao_plano`.
- O GMD passou a ser classificado em relação à meta (acima / na / abaixo / sem meta), e não mais em faixas fixas.
- As Ferramentas Determinísticas deixaram de embutir padrões que funcionavam como benchmark universal:
  - meta ou coeficiente do lote é obrigatório: meta de consumo (% do PV), margem de segurança do estoque e rendimento de carcaça;
  - tolerância não informada vale zero, porque a Ficha não combinou folga; o erro cai para o lado de sinalizar, nunca de aceitar calado;
  - na balança, só se aplica a tolerância informada (kg e/ou %);
  - toda classificação usa o desvio arredondado que aparece para o usuário, sem ruído de ponto flutuante.

## Checklist de seções

- [x] Contexto e problema: no início deste ADR; o ajuste de 12/2026 troca só as consequências sobre leitura e gravação de planos.
- [x] Decisão: a leitura usa o retrato mais recente de cada plano e a gravação trava a Organização.
- [x] Alternativas consideradas: acima, em "Considered Options".
- [x] Consequências e riscos: a Ficha ainda pode perder uma gravação concorrente entre instâncias.
- [x] Dados/PII: não se aplica: o ajuste não guarda dado novo.
- [x] Acesso e permissões: não se aplica: nenhum nível muda.
- [x] Retenção e expurgo: não se aplica: eventos continuam só de acréscimo.
- [x] Rollback/reversão: reverter o código; os eventos gravados seguem legíveis pela versão anterior.
- [x] Dependências e impacto: `store.acoes`, em `packages/governance-db`.
- [x] Plano de migração/adoção: não se aplica: planos existentes são lidos como estão.
