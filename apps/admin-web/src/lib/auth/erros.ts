/** Tradução PT-BR dos erros do Supabase Auth exibidos na tela de login. */

export interface ErroAuthLike {
  code?: string | undefined;
  status?: number | undefined;
  message?: string | undefined;
  name?: string | undefined;
}

export function traduzirErroAuth(erro: ErroAuthLike | null | undefined): string {
  if (!erro) return "Não foi possível concluir. Tente novamente.";
  const code = (erro.code ?? "").toLowerCase();
  const mensagem = (erro.message ?? "").toLowerCase();

  if (code === "invalid_credentials" || mensagem.includes("invalid login credentials")) {
    return "E-mail ou senha incorretos.";
  }
  if (code === "email_not_confirmed" || mensagem.includes("email not confirmed")) {
    return "E-mail ainda não confirmado. Abra o link de confirmação enviado para a sua caixa de entrada.";
  }
  if (code === "weak_password" || mensagem.includes("password should be") || mensagem.includes("weak password")) {
    return "Senha fraca. Use ao menos 8 caracteres combinando letras, números e símbolos.";
  }
  if (
    code === "over_request_rate_limit" ||
    code === "over_email_send_rate_limit" ||
    code === "over_sms_send_rate_limit" ||
    erro.status === 429 ||
    mensagem.includes("rate limit")
  ) {
    return "Muitas tentativas em pouco tempo. Aguarde alguns minutos e tente novamente.";
  }
  if (code === "user_already_exists" || code === "email_exists" || mensagem.includes("already registered")) {
    return "Já existe uma conta com este e-mail. Use a aba Entrar.";
  }
  if (code === "email_address_invalid" || code === "validation_failed" || mensagem.includes("invalid email")) {
    return "Informe um e-mail válido.";
  }
  if (code === "signup_disabled" || mensagem.includes("signups not allowed")) {
    return "A criação de novas contas está desabilitada neste ambiente.";
  }
  if (code === "user_banned") return "Este operador está bloqueado. Fale com um usuário Nível 4.";
  if (erro.name === "AuthRetryableFetchError" || mensagem.includes("failed to fetch") || mensagem.includes("network")) {
    return "Sem conexão com o Supabase Auth. Verifique a rede e tente novamente.";
  }
  return erro.message && erro.message.length > 0 ? erro.message : "Não foi possível concluir. Tente novamente.";
}

/** Validação local de senha antes de chamar o Supabase (mesma regra mínima do projeto). */
export function validarSenhaNova(senha: string): string | null {
  if (senha.length < 8) return "A senha precisa de ao menos 8 caracteres.";
  if (!/[a-zA-Z]/.test(senha) || !/[0-9]/.test(senha)) return "Combine letras e números na senha.";
  return null;
}

export function validarEmail(email: string): string | null {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ? null : "Informe um e-mail válido.";
}
