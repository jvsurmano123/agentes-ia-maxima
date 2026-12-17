"use client";

import { Suspense, useEffect, useMemo, useState, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";
import { ArrowRight, CheckCircle2, Info, Loader2, Moon, ShieldCheck, Sun } from "lucide-react";
import { Tabs } from "@/components/Tabs";
import { useTheme } from "@/components/ThemeToggle";
import { carregarAuthDesabilitada, criarSupabaseNavegador } from "@/lib/auth/browser";
import { traduzirErroAuth, validarEmail, validarSenhaNova } from "@/lib/auth/erros";
import { sanitizarDestino } from "@/lib/auth/redirect";

type Aba = "entrar" | "criar";

const ABAS = [
  { id: "entrar" as const, label: "Entrar" },
  { id: "criar" as const, label: "Criar conta de operador" },
];

function LoginForm() {
  const params = useSearchParams();
  const destino = sanitizarDestino(params.get("next"));
  const { theme, toggle } = useTheme();
  const supabase = useMemo(() => criarSupabaseNavegador(), []);

  const [aba, setAba] = useState<Aba>("entrar");
  const [email, setEmail] = useState("");
  const [senha, setSenha] = useState("");
  const [confirmacao, setConfirmacao] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [sucesso, setSucesso] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [authDesabilitada, setAuthDesabilitada] = useState<boolean>(supabase === null);

  useEffect(() => {
    let ativo = true;
    void carregarAuthDesabilitada().then((desabilitada) => {
      if (ativo && desabilitada) setAuthDesabilitada(true);
    });
    return () => {
      ativo = false;
    };
  }, []);

  function trocarAba(proxima: Aba) {
    if (enviando) return;
    setAba(proxima);
    setErro(null);
    setSucesso(null);
    setSenha("");
    setConfirmacao("");
  }

  async function enviar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (enviando || !supabase) return;
    setErro(null);
    setSucesso(null);
    const emailLimpo = email.trim().toLowerCase();
    const erroEmail = validarEmail(emailLimpo);
    if (erroEmail) {
      setErro(erroEmail);
      return;
    }
    if (aba === "entrar") {
      if (senha.length === 0) {
        setErro("Informe a senha.");
        return;
      }
      setEnviando(true);
      const { error } = await supabase.auth.signInWithPassword({ email: emailLimpo, password: senha });
      if (error) {
        setEnviando(false);
        setErro(traduzirErroAuth(error));
        return;
      }
      // Recarga completa: o proxy.ts passa a enxergar os cookies da nova sessão.
      window.location.assign(destino);
      return;
    }

    const erroSenha = validarSenhaNova(senha);
    if (erroSenha) {
      setErro(erroSenha);
      return;
    }
    if (senha !== confirmacao) {
      setErro("As senhas não conferem.");
      return;
    }
    setEnviando(true);
    const { data, error } = await supabase.auth.signUp({
      email: emailLimpo,
      password: senha,
      options: { emailRedirectTo: `${window.location.origin}/login` },
    });
    if (error) {
      setEnviando(false);
      setErro(traduzirErroAuth(error));
      return;
    }
    if (data.session) {
      window.location.assign(destino);
      return;
    }
    setEnviando(false);
    setSenha("");
    setConfirmacao("");
    setSucesso(
      `Conta criada. Enviamos um link de confirmação para ${emailLimpo} — confirme o e-mail e depois entre com a sua senha.`,
    );
    setAba("entrar");
  }

  return (
    <div className="auth-page">
      <button
        type="button"
        className="icon-btn auth-theme"
        onClick={toggle}
        title={theme === "dark" ? "Tema claro" : "Tema escuro"}
        aria-label={theme === "dark" ? "Ativar tema claro" : "Ativar tema escuro"}
      >
        {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
      </button>

      <main className="auth-card" aria-labelledby="auth-titulo">
        <div className="auth-brand">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icon.svg" alt="" width={32} height={32} />
        </div>
        <h1 id="auth-titulo" className="auth-title">
          {aba === "entrar" ? "Entrar no Máxima Agent Studio" : "Criar conta de operador"}
        </h1>
        <p className="auth-subtitle">
          Console de governança do Ecossistema Máxima IA. Papéis e Organizações são atribuídos por um usuário Nível 4.
        </p>

        {authDesabilitada ? (
          <div className="stack" style={{ width: "100%" }}>
            <div className="alert alert-info">
              <Info size={15} />
              <div className="alert-body">
                <div className="alert-title">Autenticação desabilitada neste ambiente</div>
                <div>
                  O Supabase Auth não está configurado (ou <span className="mono">ADMIN_WEB_AUTH_DISABLED=true</span>).
                  O console abre sem login apenas no loopback local.
                </div>
              </div>
            </div>
            <a className="btn btn-primary btn-lg auth-submit" href={destino}>
              Continuar para o console <ArrowRight size={14} />
            </a>
          </div>
        ) : (
          <>
            <Tabs tabs={ABAS} active={aba} onChange={trocarAba} ariaLabel="Acesso ao console" variant="pill" className="auth-tabs" />

            <form className="form-stack auth-form" onSubmit={enviar} noValidate>
              {sucesso ? (
                <div className="alert alert-success" role="status">
                  <CheckCircle2 size={15} />
                  <div className="alert-body">{sucesso}</div>
                </div>
              ) : null}
              <div className="field">
                <label htmlFor="auth-email" className="field-label">
                  E-mail
                </label>
                <input
                  id="auth-email"
                  className="input"
                  type="email"
                  autoComplete="email"
                  inputMode="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="voce@maxima.agr.br"
                  disabled={enviando}
                  data-autofocus
                  autoFocus
                />
              </div>
              <div className="field">
                <label htmlFor="auth-senha" className="field-label">
                  Senha
                </label>
                <input
                  id="auth-senha"
                  className="input"
                  type="password"
                  autoComplete={aba === "entrar" ? "current-password" : "new-password"}
                  value={senha}
                  onChange={(event) => setSenha(event.target.value)}
                  placeholder={aba === "entrar" ? "Sua senha" : "Mínimo de 8 caracteres"}
                  disabled={enviando}
                />
              </div>
              {aba === "criar" ? (
                <div className="field">
                  <label htmlFor="auth-confirmacao" className="field-label">
                    Confirmar senha
                  </label>
                  <input
                    id="auth-confirmacao"
                    className="input"
                    type="password"
                    autoComplete="new-password"
                    value={confirmacao}
                    onChange={(event) => setConfirmacao(event.target.value)}
                    placeholder="Repita a senha"
                    disabled={enviando}
                  />
                  <p className="field-hint">
                    Após confirmar o e-mail, um usuário Nível 4 vincula a sua conta a um Usuário da Organização.
                  </p>
                </div>
              ) : null}

              {erro ? (
                <p className="field-error" role="alert">
                  {erro}
                </p>
              ) : null}

              <button type="submit" className="btn btn-primary btn-lg auth-submit" disabled={enviando}>
                {enviando ? <Loader2 size={14} className="spin" /> : null}
                {aba === "entrar"
                  ? enviando
                    ? "Entrando…"
                    : "Entrar"
                  : enviando
                    ? "Criando conta…"
                    : "Criar conta"}
              </button>
            </form>
          </>
        )}

        <p className="auth-foot">
          <ShieldCheck size={12} /> Sessão protegida pelo Supabase Auth · Ações Irreversíveis exigem Aprovação Humana.
        </p>
      </main>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className="auth-page" aria-busy="true" />}>
      <LoginForm />
    </Suspense>
  );
}
