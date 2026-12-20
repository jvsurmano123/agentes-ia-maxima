# Produto — Ecossistema Máxima IA (Max)

> Documento canônico de produto do **Ecossistema Máxima IA (Max)**. Vocabulário oficial em [GLOSSARY.md](../GLOSSARY.md) e decisões estruturais em [adr/](adr/).

## 1. O que é o Max

O **Max** é o cérebro da Metodologia Máxima rodando 24/7 no WhatsApp para proteger o resultado financeiro (lucro do dono) das **Organizações** atendidas e da operação interna da Máxima Agronegócios.

Ele não é um ERP nem um sistema de cadastro: opera como **serviço gerenciado ("chave na mão")**. A equipe da Máxima configura nos bastidores as conexões (MCPs, APIs, plataformas e planilhas), a **Ficha da Organização** e os **POPs**; o cliente e sua equipe apenas conversam no WhatsApp.

## 2. Princípios inegociáveis do produto

| # | Princípio | Regra prática |
| :--- | :--- | :--- |
| P1 | **100% WhatsApp para o usuário** | Nenhuma tela, link de painel ou página web para cliente. Toda conversa, confirmação, entrega de documento (PDF) e decisão acontece no WhatsApp. |
| P2 | **Painel Admin só da equipe Máxima** | O único painel web existente é o **Painel Admin Interno**, exclusivo da equipe Máxima para conectar MCPs/plataformas, gerir a Ficha, acompanhar exceções, custo e qualidade. |
| P3 | **Trava humana mantida via Pedido de Liberação** | A trava de segurança para **Ação Irreversível** ou divergência crítica continua obrigatória, mas sem tela para o cliente: vira um **Pedido de Liberação** no privado do responsável no WhatsApp (com código curto e confirmação em 2 passos). Silêncio nunca libera. |
| P4 | **Leitura livre, escrita só com liberação** | O Max não espelha banco de negócio (ADR-0008): consulta **Ferramentas Externas** ao vivo e só executa escrita/efeito definitivo após **Aprovação Humana**. |
| P5 | **Meta é sempre da própria Organização** | Nenhum benchmark universal ou comparativo entre fazendas como meta (ADR-0011). Todo desvio é julgado contra a **Meta** e a tolerância da **Ficha da Organização**. |
| P6 | **Cálculo em ferramenta, nunca de cabeça** | Todo número de resultado vem de **Ferramenta Externa** ou **Ferramenta Determinística**, sempre com origem rotulada. |
| P7 | **Mídia confirmada antes de gravar** | Áudio, foto, planilha ou PDF enviados pelo usuário exigem confirmação explícita antes de virar dado ou registro. |
| P8 | **Proatividade governada pelo Porteiro de Envio** | Toda mensagem ativa (rotinas, **Cobrança Ativa**, alertas e avisos) passa por um **Porteiro de Envio** único com checagem de permissão, limite diário por papel (Regra do Balde), horário permitido e auditoria. |
| P9 | **Ações críticas de plataforma** | Envio real a pessoas, pagamento, exclusão de dados e migration destrutiva exigem aprovação explícita do dono. |

## 3. Públicos e canais

| Público | Canal | O que faz |
| :--- | :--- | :--- |
| **Dono da fazenda / diretoria** | WhatsApp (privado e grupos) | Recebe resumo curto priorizado por impacto financeiro, libera ou nega **Pedidos de Liberação** no privado e acompanha **Indicadores Sagrados** contra a **Meta**. |
| **Gerente / técnico** | WhatsApp | Consulta números, envia planilhas/relatórios, acompanha **Plano de Ação** e cobra a equipe. |
| **Operação de campo / vaqueiro** | WhatsApp (áudio, foto e texto curto) | Registra ocorrências e envia evidências de execução sem precisar digitar telas complexas. |
| **CLC (Consultor Líder de Contas)** | WhatsApp | Conduz o **PDCA** mensal da **Carteira**, prioriza visitas e acompanha desvios das fazendas. |
| **Equipe interna da Máxima** | WhatsApp + **Painel Admin Interno** | Opera o serviço gerenciado no Admin (MCPs, plataformas, Ficha, POPs, Playground, fila de acompanhamento de liberações, exceções e custo). |

## 4. Fluxo da trava humana (Pedido de Liberação no WhatsApp)

A expressão **"Tela Vermelha"** deixa de ser usada com o usuário final (pode permanecer apenas em identificadores internos legados no código). No fluxo voltado às pessoas:

1. Uma **Ação Irreversível**, violação de **POP** ou divergência crítica trava a execução automaticamente.
2. O Max envia um **Pedido de Liberação** no **privado** do responsável autorizado no **Organograma** (nunca em grupo), informando o quê, valor, origem do dado, motivo da trava e código curto do pedido.
3. O responsável responde no próprio WhatsApp (`LIBERA <código>`, `NEGA <código>` ou `DETALHES <código>`, que envia o PDF "Detalhes do pedido" como documento no chat).
4. Liberação exige identidade validada pelo número cadastrado, nível de permissão compatível e confirmação em 2 passos; ausência de resposta lembra, escala conforme regra da Ficha e expira sem nunca liberar.
5. No **Painel Admin Interno**, a equipe da Máxima acompanha a fila de pedidos parados e a trilha de auditoria, sem botão para aprovar no lugar do cliente.

## 5. Fora de escopo explícito

Não fazem parte do produto (qualquer exceção exige nova decisão do dono e ADR):

- Telas web, portais ou links mobile para o cliente (como página de aprovação, painel "Meu Ciclo", dossiê web ou página de progresso de onboarding).
- Autoatendimento de configuração técnica pelo cliente (integrações, MCPs e POPs são configurados pela equipe Máxima).
- Ranking ou comparativo de desempenho entre fazendas como meta.
- Banco próprio espelhando dados transacionais de ERPs ou sistemas do cliente.

## 6. Decisões em aberto (aguardando validação do dono)

Os parâmetros operacionais do piloto (escolha da Organização piloto, recorte inicial de POPs, limites numéricos da Regra do Balde, prazos de lembrete/escalonamento/expiração, valor de dupla liberação, matriz final de responsável por tipo de trava e confirmação final do nome "Pedido de Liberação") estão consolidados no PRD 02 (`Shared/empresa/produto/specs/max-prd-02-whatsapp-100-e-melhorias.md`, §10) e serão incorporados após confirmação formal.
