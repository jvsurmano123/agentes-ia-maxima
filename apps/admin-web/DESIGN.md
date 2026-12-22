# DESIGN.md · Admin do Max

> Adotado na SAA-32 a partir da spec aprovada da SAA-23 (Design de Produto, 20/12/2026).
> **Decisão ratificada pelo dono:** o Admin mantém o visual próprio de console de operação (indigo como ação, densidade compacta no desktop, Inter + JetBrains Mono, raios de 4 a 10 px). Sem rebranding para a marca Máxima.

## 1.1 Identidade e princípios

- **Produto:** console interno do Ecossistema Máxima IA (Visão Geral, Pedidos de liberação, Envios, Playground, Rotinas, Auditoria, Studio de Agentes, Ferramentas, Governança, WhatsApp).
- **Público:** operador interno da Máxima, gestor, CLC e técnico de plataforma; uso principal no PC em sessões longas, consulta eventual em tablet e celular.
- **Personalidade:** painel técnico calmo, denso e preciso ("Linear web craft").
1. **Uma cor de ação:** indigo `--accent` (`#5e6ad2` claro, `#6e79d6` escuro), só na ação principal e no foco; verde, âmbar e vermelho são status.
2. **Denso no PC, tocável no toque:** 13 px e controles de 28 a 32 px com ponteiro; em `<= 820 px` ou `any-pointer: coarse`, alvos `>= 44 x 44 px` e campos com 16 px (evita zoom no iOS).
3. **Status com cor + ícone + palavra:** nunca apenas um ponto colorido.
4. **Superfície plana, borda fina, sombra só no que flutua:** `--shadow-pop`, `--shadow-modal`, `--shadow-toast`.
5. **Acessibilidade é piso, não tema:** WCAG 2.1 AA em claro e escuro, foco visível, teclado completo, `prefers-reduced-motion`.

## 1.2 Cores (tokens semânticos)

| Papel | Token | Claro | Escuro |
|---|---|---|---|
| Fundo da casca | `--bg-shell` | `#f7f7f8` | `#0f1012` |
| Canvas / cartão / modal | `--bg-canvas` | `#ffffff` | `#16171a` |
| Hover / cabeçalho / ativo | `--bg-subtle` / `--bg-muted` / `--bg-active` | `#fafafa` / `#f4f4f5` / `#eaeaef` | `#1b1c20` / `#1e1f23` / `#26272c` |
| Campo / véu | `--bg-input` / `--bg-overlay` | `#ffffff` / `rgba(15,16,18,.28)` | `#131417` / `rgba(0,0,0,.55)` |
| Texto principal / apoio / legenda | `--text-1` / `--text-2` / `--text-3` | `#171717` / `#55585f` / `#63666d` | `#ededef` / `#9a9ca3` / `#8f9199` |
| Texto sobre superfície escura fixa | `--text-inverse` | `#ffffff` | `#ffffff` |
| Ação / hover / texto sobre ação | `--accent` / `--accent-hover` / `--accent-foreground` | `#5e6ad2` / `#5059c4` / `#ffffff` | `#6e79d6` / `#7c86dd` / `#0f1012` |
| Link e chip indigo | `--accent-text` / `--accent-soft` | `#4e57c0` / `rgba(94,106,210,.10)` | `#9aa2ec` / `rgba(110,121,214,.16)` |
| Perigo / hover / texto sobre perigo | `--danger-solid` / `--danger-solid-hover` / `--danger-solid-foreground` | `#c9373b` / `#b52f33` / `#ffffff` | `#eb5757` / `#dc4848` / `#0f1012` |
| Status (texto) | `--green-text` / `--amber-text` / `--red-text` | `#1e6b45` / `#8a4b10` / `#b3262b` | `#63c99a` / `#f0a768` / `#ff7b7b` |
| Divisória / hover / interna | `--border` / `--border-strong` / `--hairline` | `#e6e6e9` / `#d9d9de` / `#f0f0f2` | `#26272b` / `#34353a` / `#212226` |
| Borda de controle (>= 3:1) | `--border-control` | `#7d818a` | `#70747d` |

Fundos suaves (`--green-soft`, `--amber-soft`, `--red-soft`, `--red-border`) ficam para badges/alertas; texto de status usa `*-text`. Nenhum hex novo fora desta tabela.

## 1.3 Tipografia

| Papel | Desktop | Toque / `<= 820 px` | Peso |
|---|---|---|
| Título de página (Inter) | 20 px / 1,3 | 20 px / 1,3 | 600 |
| Título de seção / corpo / apoio | 14 / 13 / 12,5 px | 15 / 14 / 13,5 px | 500 / 400–500 / 400 |
| Metadado / sobretítulo | 12 / 11–12 px | 12,5 / 12 px | 400 / 500–600 |
| Micro (só `kbd`, versão, id decorativo) | 11 px (mínimo absoluto) | 12 px | 400–500 |
| Campos de formulário (Inter) | 13 px | **16 px** (evita zoom no iOS) | 400 |
| Código / IDs / JSON (JetBrains Mono) | 12 px | 12,5 px | 400 |

Piso de 12 px para informação necessária; texto de leitura em 13 px no desktop é decisão registrada (não seguir o 16 px da Central). Números com `tabular-nums`; truncar com reticências só nomes longos, nunca erro, valor ou ação.

## 1.4 Espaçamento, raio e elevação

- Base 4 px (4, 8, 12, 16, 20, 24, 36, 40 px). Padding desktop `24px 28px 40px`; toque `16px 16px 32px` + `env(safe-area-inset-bottom)`.
- Raios 4, 6, 8, 10 px; 999 px só em pílulas. Elevação: `--shadow-pop` (menu), `--shadow-modal` (modal/gaveta), `--shadow-toast`; cartão e tabela sem sombra.

## 1.5 Componentes e estados

| Componente | Desktop | Toque (`<= 820 px` / `any-pointer: coarse`) | Regras |
|---|---|---|---|
| `.btn` | 28 px, 13 px | **44 px**, 14 px, padding 0 14 px | `.btn-primary`: `--accent` + `--accent-foreground`; `.btn-danger`: `--danger-solid` + `--danger-solid-foreground`; foco 2 px `--accent-text`, offset 2 px |
| `.icon-btn` | 28 x 28 px | **44 x 44 px** (ícone 18 px) | `aria-label` obrigatório |
| Campo / select / textarea | 32 px, 13 px, borda `--border-control` | **44 px**, **16 px**, borda `--border-control` | Rótulo visível; erro 2 px `--red-text` + `aria-describedby` |
| Chip / badge / tag | 22 px visual, 12 px | **44 px** de área de toque; filtro clicável vira botão | Badge informativo não precisa de alvo |
| Aba / pill-tab | 28–40 px | **44 px** | `aria-selected`/`aria-current`; setas em `role="tablist"` |
| Linha de lista / navegação | 30–42 px | **44 px** | Ação nunca só no hover em toque |
| Modal | Centralizado, foco preso | Folha inferior em `<= 640 px`, botões 44 px | `role="dialog"`, `aria-modal="true"`, Esc fecha, foco volta ao gatilho |
| Gaveta de navegação | Não existe (sidebar de 232 px) | Gaveta lateral esquerda | Botão `44 px` na Topbar; foco preso; Esc; retorno ao gatilho |
| Toast | 360 px, canto inferior direito | `min(360px, calc(100vw - 24px))`, fechar 44 px | `aria-live="polite"` (erro `assertive`); com ação não some sozinho |
| Tabela | Cabeçalho 12 px, linhas 36–42 px | Scroll horizontal | `<th scope="col">`; números à direita |

## 1.6 Movimento

- 120 ms (cor/hover), 160 ms (modal), 180 ms (toast); `ease-out` ao entrar, `ease` ao sair.
- Só giram `spin` e `pulse` (status ao vivo); `prefers-reduced-motion: reduce` zera a duração de animações e transições (0,01 ms). Nada pisca; sem transição de layout.

## 1.7 Ícones e voz

- **Ícones:** `lucide-react`, traço 1,9–2 px; 14–15 px no desktop, 18–20 px no toque; decorativos com `aria-hidden="true"`; botão só de ícone com `aria-label`.
- **Voz:** pt-BR direto, técnico e sem culpa; termos do `GLOSSARY.md` (Organização, Unidade, Carteira, CLC, POP, Pedido de liberação, Aprovação Humana, Plano de Ação, Cobrança Ativa). Erro diz o que aconteceu e o próximo passo; sucesso diz o efeito concreto.

## 1.8 Acessibilidade (piso WCAG 2.1 AA)

- **Contraste:** texto normal `>= 4,5:1` (grande `>= 3:1`); componentes e foco `>= 3:1`.
- **Foco:** `:focus-visible` com anel sólido de 2 px em `--accent-text` e `outline-offset: 2px`; nunca `--accent-ring` com alfa 0,28 como único foco.
- **Teclado:** toda ação por Tab/Enter/Espaço; modal e gaveta prendem foco; Esc fecha; foco volta ao gatilho; "Pular para o conteúdo" no início; ordem de foco visual.
- **Toque:** `>= 44 x 44 px` em `<= 820 px` ou `pointer: coarse`, com 8 px entre alvos; **reflow/zoom:** utilizável em 320 px sem rolagem horizontal e a 200% sem corte.
- **Semântica:** `<button>` para ação e `<a>` para navegação; `<nav aria-label>`; `aria-current="page"`; `role="status"`/`aria-live` para atualizações; estado nunca só por cor.
