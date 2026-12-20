"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { AlertCircle, ArrowLeft, CheckCircle2, Eye, EyeOff, Loader2, Lock, Mail, ShieldCheck } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { cn } from "@/lib/utils";
import { getPasswordValidationError } from '@/lib/auth/password';
import EmailCodeForm from './EmailCodeForm';

const inputCls = "w-full h-11 pl-10 pr-4 text-sm rounded-2xl bg-surface-2 border border-border text-foreground placeholder:text-tertiary focus:outline-none focus:border-accent/50 focus:ring-1 focus:ring-accent/20 transition-all";

interface ResetPasswordClientPageProps {
  initialError?: string;
}

export default function ResetPasswordClientPage({ initialError }: ResetPasswordClientPageProps) {
  const router = useRouter();
  const { hasSession, sessionEmail, loading, updatePassword, sendPasswordResetEmail } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState(initialError ?? "");
  const [successMsg, setSuccessMsg] = useState("");
  const [codeEmail, setCodeEmail] = useState('');

  const passwordError = getPasswordValidationError(password);
  const passwordsMatch = password === confirmPassword;

  async function handleUpdatePassword(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setSuccessMsg("");

    if (!hasSession) {
      setError("This reset session is invalid or has expired. Request a fresh reset link below.");
      return;
    }

    if (passwordError) {
      setError(passwordError);
      return;
    }

    if (!passwordsMatch) {
      setError("Passwords do not match.");
      return;
    }

    setSubmitting(true);
    const result = await updatePassword(password);
    if (result.error) {
      setError(result.error);
    } else {
      setSuccessMsg("Password updated. You're signed in and ready to continue.");
      setPassword("");
      setConfirmPassword("");
      window.setTimeout(() => {
        router.push("/");
        router.refresh();
      }, 1400);
    }
    setSubmitting(false);
  }

  async function handleSendAnotherLink(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setSuccessMsg("");

    const targetEmail = email.trim() || sessionEmail || "";

    if (!targetEmail) {
      setError("Enter your email first.");
      return;
    }

    setResending(true);
    const result = await sendPasswordResetEmail(targetEmail);
    if (result.error) {
      setError(result.error);
    } else {
      setSuccessMsg("If an account exists for that email, a recovery code is on its way.");
      setCodeEmail(targetEmail.trim().toLowerCase());
    }
    setResending(false);
  }

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6 sm:py-12 lg:py-16">
      <div className="grid gap-6 lg:grid-cols-[1.08fr,0.92fr] lg:items-center">
        <section className="rounded-[32px] border border-border bg-surface p-6 shadow-xl sm:p-8 lg:p-10">
          <div className="inline-flex items-center gap-2 rounded-full border border-accent/20 bg-accent/10 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.22em] text-accent">
            <ShieldCheck className="h-3.5 w-3.5" />
            Secure account recovery
          </div>
          <h1 className="mt-4 text-3xl font-bold tracking-tight text-foreground sm:text-4xl">
            Reset your password
          </h1>
          <p className="mt-3 max-w-2xl text-sm leading-6 text-secondary sm:text-base">
            Choose a strong new password and get back to your profile fast. Recovery codes are short-lived, your password only changes after you confirm it, and you&apos;ll stay signed in once it&apos;s updated.
          </p>
          <div className="mt-6 grid gap-3 sm:grid-cols-3">
            <div className="rounded-3xl border border-border bg-surface-2/70 p-4">
              <p className="text-sm font-semibold text-foreground">Fast recovery</p>
              <p className="mt-1 text-sm text-secondary">Read your email on any device, then enter its code here.</p>
            </div>
            <div className="rounded-3xl border border-border bg-surface-2/70 p-4">
              <p className="text-sm font-semibold text-foreground">Safer passwords</p>
              <p className="mt-1 text-sm text-secondary">We guide you toward a stronger password before you submit.</p>
            </div>
            <div className="rounded-3xl border border-border bg-surface-2/70 p-4">
              <p className="text-sm font-semibold text-foreground">No dead ends</p>
              <p className="mt-1 text-sm text-secondary">If a code expires, you can request another one right here.</p>
            </div>
          </div>
          <div className="mt-6 flex flex-wrap items-center gap-3 text-sm text-secondary">
            <Link prefetch={false} href="/" className="inline-flex items-center gap-2 font-medium text-foreground transition-colors hover:text-accent">
              <ArrowLeft className="h-4 w-4" />
              Back to verdict.games
            </Link>
            <span className="hidden h-1 w-1 rounded-full bg-border sm:block" />
            <span>Need your original inbox? Check spam, promotions, or social folders too.</span>
          </div>
        </section>

        <section className={cn('rounded-[32px] border border-border bg-surface p-6 shadow-xl sm:p-8', (codeEmail || hasSession) && 'order-first lg:order-none')}>
          {loading ? (
            <div className="flex min-h-[360px] flex-col items-center justify-center gap-3 text-center">
              <Loader2 className="h-6 w-6 animate-spin text-accent" />
              <div>
                <p className="text-base font-semibold text-foreground">Checking your recovery session</p>
                <p className="mt-1 text-sm text-secondary">This usually takes just a moment.</p>
              </div>
            </div>
          ) : (
            <>
              <div className="mb-5">
                <p className="text-[11px] font-semibold uppercase tracking-[0.22em] text-accent">
                  {hasSession ? "Choose a new password" : codeEmail ? "Check your email" : "Account recovery"}
                </p>
                <h2 className="mt-1 text-2xl font-bold text-foreground">
                  {hasSession ? "Finish resetting your password" : codeEmail ? "Enter your recovery code" : initialError ? "Your link may have expired" : "Get a recovery code"}
                </h2>
                <p className="mt-2 text-sm text-secondary">
                  {hasSession
                    ? `Set a new password${sessionEmail ? ` for ${sessionEmail}` : ""} to secure your account.`
                    : codeEmail ? "Verify the code before choosing a new password." : "Enter your email to receive a one-time recovery code."}
                </p>
              </div>

              {successMsg && (
                <div role="status" aria-live="polite" className="mb-4 flex items-start gap-2 rounded-2xl border border-success/20 bg-success/10 px-3 py-3 text-sm text-success">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{successMsg}</span>
                </div>
              )}

              {error && (
                <div role="alert" aria-live="assertive" className="mb-4 flex items-start gap-2 rounded-2xl border border-danger/20 bg-danger/10 px-3 py-3 text-sm text-danger">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              {hasSession ? (
                <form onSubmit={handleUpdatePassword} className="space-y-3.5">
                  <div className="space-y-1">
                    <div className="relative">
                      <Lock className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-tertiary" />
                      <input
                        id="reset-password"
                        name="password"
                        type={showPassword ? "text" : "password"}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="New password"
                        aria-label="New password"
                        autoComplete="new-password"
                        className={cn(inputCls, "pr-10")}
                        required
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((value) => !value)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-tertiary transition-colors hover:text-foreground"
                        aria-label={showPassword ? "Hide password" : "Show password"}
                      >
                        {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                    <p role="status" className="px-1 pt-1 text-xs text-secondary">{password.length > 0 ? passwordError || 'Length requirement met. Choose a unique password.' : 'Use at least 15 characters. A unique passphrase works well.'}</p>
                  </div>

                  <div className="space-y-1">
                    <div className="relative">
                      <Lock className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-tertiary" />
                      <input
                        id="reset-confirm-password"
                        name="confirmPassword"
                        type={showConfirmPassword ? "text" : "password"}
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        placeholder="Confirm new password"
                        aria-label="Confirm new password"
                        autoComplete="new-password"
                        className={cn(inputCls, "pr-10")}
                        required
                      />
                      <button
                        type="button"
                        onClick={() => setShowConfirmPassword((value) => !value)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-tertiary transition-colors hover:text-foreground"
                        aria-label={showConfirmPassword ? "Hide password confirmation" : "Show password confirmation"}
                      >
                        {showConfirmPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                    {confirmPassword.length > 0 && (
                      <p className={cn("px-1 text-[11px]", passwordsMatch ? "text-success" : "text-danger")}>
                        {passwordsMatch ? "Passwords match" : "Passwords do not match"}
                      </p>
                    )}
                  </div>

                  <button
                    type="submit"
                    disabled={submitting}
                    className="flex h-11 w-full items-center justify-center gap-2 rounded-2xl bg-accent text-sm font-semibold text-accent-foreground transition-colors hover:bg-accent-hover disabled:opacity-50"
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Updating password...
                      </>
                    ) : (
                      "Update Password"
                    )}
                  </button>
                </form>
              ) : codeEmail ? (
                <EmailCodeForm key={codeEmail} email={codeEmail} purpose="recovery"
                  onVerified={() => { setCodeEmail(''); setError(''); setSuccessMsg(''); }}
                  onBack={() => { setCodeEmail(''); setError(''); setSuccessMsg(''); }} />
              ) : (
                <form onSubmit={handleSendAnotherLink} className="space-y-3.5">
                  <div className="relative">
                    <Mail className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-tertiary" />
                    <input
                      id="reset-email"
                      name="email"
                      type="email"
                      value={email || sessionEmail || ""}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="Email"
                      autoComplete="email"
                      className={inputCls}
                      required
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={resending}
                    className="flex h-11 w-full items-center justify-center gap-2 rounded-2xl bg-accent text-sm font-semibold text-accent-foreground transition-colors hover:bg-accent-hover disabled:opacity-50"
                  >
                    {resending ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Sending code...
                      </>
                    ) : (
                      "Send recovery code"
                    )}
                  </button>
                  <button type="button" className="w-full text-sm font-medium text-accent"
                    onClick={event => {
                      if (event.currentTarget.form?.reportValidity()) {
                        setCodeEmail((email || sessionEmail || '').trim().toLowerCase());
                        setError(''); setSuccessMsg('');
                      }
                    }}>I already have a code</button>
                </form>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
