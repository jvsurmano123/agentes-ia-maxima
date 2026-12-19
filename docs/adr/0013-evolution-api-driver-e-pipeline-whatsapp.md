# Evolution API v2 como driver multi-sessão open-source + pipeline completo de WhatsApp

Adotamos o **`EvolutionApiDriver` (Evolution API v2.3+)** rodando em stack Docker dedicada na VPS (atrás de Caddy HTTPS) como driver multi-sessão padrão da camada `@maxima/channel-whatsapp`, mantendo a abstração `ChannelDriver` do [ADR-0005](0005-whatsapp-channel-adapter-waha-gows.md) e o `WahaGowsDriver` corrigido (`/api/{session}/auth/qr` + configuração automática de webhooks) para ambientes que optem por WAHA Plus. O `@maxima/mastra-server` permanece na Vercel Serverless usando `@vercel/functions` (`waitUntil`) para confirmar webhooks em `< 150ms` enquanto executa transcrição de áudio (Whisper/Speaches na VPS), visão/leitura multimodal (imagens e PDFs), agentes Mastra e entrega formatada com deduplicação atômica no Postgres (`public.whatsapp_inbound_dedup`, migration `0007`).

## Considered Options

- **WAHA Core (`devlikeapro/waha:latest`):** já instalado na VPS para outro sistema (Máxima Sensores), mas limitado a uma única sessão (`default`) e sem suporte multi-número ou pipeline completo de mídia.
- **WAHA Plus (`devlikeapro/waha-plus`):** previsto originalmente no ADR-0005, porém exige licença comercial paga e credenciais Docker Hub; o `WahaGowsDriver` segue mantido e corrigido como opção plugável.
- **Evolution API v2 (`evoapicloud/evolution-api`):** open-source, multi-sessão nativa para dezenas de números simultâneos, suporta QR Code + código de pareamento de 8 dígitos, auto-descoberta de grupos, resolução de `@lid` (`remoteJidAlt`/`participantAlt`), indicador de digitação (`sendPresence`) e download de mídia em base64.

## Consequences

- Múltiplos números de WhatsApp (isolados por perfil de risco: `internal`, `farm`, `commercial`) podem ser criados, pareados e testados diretamente no painel `/whatsapp` sem licença comercial obrigatória.
- A busca de usuários por telefone (`findUsuarioByTelefone`) passa a reconhecer variantes brasileiras com e sem o 9º dígito sem enfraquecer as políticas RLS de `public.usuarios`.
- Em ambiente serverless (Vercel), webhooks inbound são deduplicados atomicamente em `public.whatsapp_inbound_dedup` (tenant-scoped com RLS FORCE) e processados em background via `waitUntil`; em servidor persistente (`server.ts`), a fila `PgBossMessageQueue` continua ativa.
- Áudios recebidos no WhatsApp são transcritos pelo serviço Whisper/Speaches (`Systran/faster-whisper-small`, idioma `pt`) na VPS; imagens e PDFs seguem como anexos multimodais nativos para os LLMs.
