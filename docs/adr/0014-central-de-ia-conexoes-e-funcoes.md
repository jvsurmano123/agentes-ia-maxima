# Central de IA: conexões e funções da plataforma configuradas no Admin, com o ambiente só como reserva de emergência

Até aqui a IA da plataforma era configurada no servidor:
- os modelos padrão e de reserva vinham de variáveis de ambiente (`DEFAULT_*_MODEL`) lidas no boot;
- o cofre `provedores_llm` guardava uma chave por provedor, com só 4 provedores fixos;
- a transcrição de áudio era um Whisper na VPS, também montado no boot.

Por isso, trocar chave ou modelo exigia acesso à Vercel e um novo deploy. Também não havia auditoria de quem trocou, e qualquer operador mexia nas chaves. Em produção, o Auditor e a reserva rodavam sem chave, e ninguém via isso.

Decidimos levar toda a configuração de IA para uma **Central de IA** no Admin.

1. **Conexão de IA.**
   - É o acesso a um provedor: tipo, nome, endpoint e chave. A chave é só de escrita e fica no cofre AES-256-GCM.
   - Tipos: `anthropic`, `google`, `openai`, `deepseek`, `groq` e `openai_compativel`.
   - Pode haver várias conexões do mesmo tipo. O nome é o que as distingue.
   - As conexões da Organização interna valem para todas as Organizações. O esquema mantém `organization_id`, então uma fazenda poderá ter conexão própria no futuro sem migração de dados.
2. **Funções de IA** (`ia_funcoes`).
   - A plataforma tem papéis fixos:
     - `roteador`: Max e Diretores;
     - `executor`: especialistas e Arquiteto;
     - `auditor`;
     - `transcricao`;
     - `fala`, que fica com o lugar pronto e desligada.
   - Cada função tem um principal e um reserva. Ambos são sempre **conexão + modelo**.
   - O agente pode trocar o modelo no Studio. A referência continua sendo conexão + modelo, com a herança do Modelo Fazenda (ADR-0012).
3. **Resolução a cada chamada.**
   - A ordem é principal → reserva → variáveis de ambiente.
   - O cache dura 30 s e é invalidado a cada escrita no Admin.
   - As variáveis de ambiente viram reserva de emergência, e o Admin mostra quando estão em uso.
   - Conexão desativada, chave que não decifra e falha do principal não caem em silêncio: geram alerta no Admin, no máximo 1 por função a cada 10 min.
4. **Independência cross-model** (ADR-0007): o Auditor não pode ser da mesma família do Executor. A regra passa a ser checada também ao salvar as funções no Admin, além do boot e da execução.
5. **Transcrição pela Groq** (`whisper-large-v3-turbo`, API compatível com OpenAI), montada a cada chamada a partir da função `transcricao`.
6. **Governança.**
   - A Central de IA é só para operadores da Máxima com Nível 4.
   - A auditoria registra o operador e o antes/depois de cada campo, nunca a chave.
   - Fora de produção, sem `CREDENTIALS_ENCRYPTION_KEY`, o servidor recusa gravar segredo. Uma chave-mestra efêmera tornaria o segredo ilegível no reinício.

## Considered Options

- **Continuar com variáveis de ambiente na Vercel.**
  - É simples, mas cada troca exige acesso à Vercel e um novo deploy.
  - Não tem auditoria nem reserva visível.
  - Esconde configurações quebradas, como aconteceu com o Auditor sem chave.
- **Gateway externo (OpenRouter, LiteLLM).** Já descartado no ADR-0009, porque o tráfego sensível passaria por terceiros e haveria mais uma stack para operar.
- **Chaves por Organização desde já.** Adiado: hoje a Máxima paga toda a IA. O esquema fica pronto.
- **Transcrição.**
  - O Whisper na VPS (`faster-whisper-small` em CPU) é lento e é mais um serviço para manter.
  - O `gpt-4o-mini-transcribe` da OpenAI custa bem mais por hora de áudio que a Groq.

## Consequences

- Supera a configuração de modelos só por variáveis de ambiente (ADR-0009, `docs/06`). As variáveis continuam aceitas, mas só como reserva de emergência.
- O Raio-X passa a mostrar o modelo que de fato respondeu, e não o principal configurado.
- Uma conexão em uso por uma função ou por um agente não pode ser removida. Desativá-la leva as funções para o reserva, com alerta.
- O endpoint passa a valer para todos os tipos de conexão. Por isso a proteção anti-SSRF roda também no caminho de execução, não só ao salvar.
