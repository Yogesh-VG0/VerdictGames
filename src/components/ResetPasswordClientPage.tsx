"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { AlertCircle, ArrowLeft, CheckCircle2, Eye, EyeOff, Loader2, Lock, Mail, ShieldCheck } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { cn } from "@/lib/utils";
import PasswordChecklist from './PasswordChecklist';
import { getPasswordValidationError } from '@/lib/auth/password';
import EmailCodeForm from './EmailCodeForm';

const inputCls = "w-full h-11 pl-10 pr-4 text-sm rounded-2xl bg-surface-2 border border-border text-foreground placeholder:text-tertiary focus:outline-none focus:border-accent/50 focus:ring-1 focus:ring-accent/20 transition-all";

interface ResetPasswordClientPageProps {
  initialError?: string;
  verifyEmail?: boolean;
}

export default function ResetPasswordClientPage({ initialError, verifyEmail = false }: ResetPasswordClientPageProps) {
  const updating = useRef(false);
  const { hasSession, sessionEmail, loading, updatePassword, sendPasswordResetEmail } = useAuth();
  const [verifiedEmail, setVerifiedEmail] = useState('');
  const canUpdate = hasSession && (!verifyEmail || Boolean(verifiedEmail && verifiedEmail === sessionEmail?.trim().toLowerCase()));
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

    if (!canUpdate) {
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

    if (updating.current) return;
    updating.current = true;
    setSubmitting(true);
    try {
      const result = await updatePassword(password);
      if (result.error) {
        setError(result.error);
        return;
      }
      setPassword("");
      setConfirmPassword("");
      setSuccessMsg("Password updated. Returning home…");
      // Drop the recovery URL from history and re-read the finished session.
      // A concurrent router.refresh() can supersede a pending soft navigation.
      window.location.replace("/");
    } catch {
      setError("Could not confirm the password update. Try signing in before requesting another code.");
    } finally {
      updating.current = false;
      setSubmitting(false);
    }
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
    <div className="mx-auto w-full max-w-5xl px-4 py-4 sm:px-6 sm:py-10 lg:py-16">
      <div className="mx-auto grid max-w-lg gap-4 lg:max-w-none lg:grid-cols-[.9fr_1.1fr] lg:items-center lg:gap-12">
        <section className="px-1 lg:py-6">
          <div className="inline-flex items-center gap-2 rounded-full border border-accent/20 bg-accent/10 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.22em] text-accent">
            <ShieldCheck className="h-3.5 w-3.5" />
            Secure account recovery
          </div>
          <h1 className="mt-2 text-2xl font-bold tracking-tight text-foreground sm:text-4xl">
            Reset your password
          </h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-secondary sm:text-base">
            Use the code sent to your email to choose a new password. Request another code below if yours has expired.
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-secondary lg:mt-5">
            <Link prefetch={false} href="/" className="inline-flex items-center gap-2 font-medium text-foreground transition-colors hover:text-accent">
              <ArrowLeft className="h-4 w-4" />
              Back to verdict.games
            </Link>
            <span className="hidden h-1 w-1 rounded-full bg-border sm:block" />
            <span className="hidden lg:inline">Missing the email? Check your spam folder.</span>
          </div>
        </section>

        <section className={cn('rounded-2xl border border-border bg-surface p-4 shadow-sm sm:p-7', (codeEmail || canUpdate) && 'order-first lg:order-none')}>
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
                  {canUpdate ? "Choose a new password" : codeEmail ? "Check your email" : "Account recovery"}
                </p>
                <h2 className="mt-1 text-2xl font-bold text-foreground">
                  {canUpdate ? "Finish resetting your password" : codeEmail ? "Enter your recovery code" : initialError ? "Your link may have expired" : "Get a recovery code"}
                </h2>
                <p className="mt-2 text-sm text-secondary">
                  {canUpdate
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

              {canUpdate ? (
                <form onSubmit={handleUpdatePassword} className="space-y-3.5">
                  <div className="space-y-1">
                    <div className="relative">
                      <Lock className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-tertiary" />
                      <input
                        id="reset-password" aria-describedby="reset-requirements"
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
                        className="absolute right-0 top-1/2 grid size-11 -translate-y-1/2 place-items-center text-tertiary transition-colors hover:text-foreground"
                        aria-label={showPassword ? "Hide password" : "Show password"}
                      >
                        {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                    <PasswordChecklist id="reset-requirements" password={password} />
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
                        className="absolute right-0 top-1/2 grid size-11 -translate-y-1/2 place-items-center text-tertiary transition-colors hover:text-foreground"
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
                  onVerified={() => { setVerifiedEmail(codeEmail); setCodeEmail(''); setError(''); setSuccessMsg(''); }}
                  onBack={() => { setCodeEmail(''); setError(''); setSuccessMsg(''); }} />
              ) : (
                <form onSubmit={handleSendAnotherLink} className="space-y-3.5">
                  <div className="relative">
                    <Mail className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-tertiary" />
                    <input
                      id="reset-email" aria-label="Email" readOnly={verifyEmail && Boolean(sessionEmail)}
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
