import { useState, type FormEvent } from 'react';
import { AlertCircle, ArrowLeft, CheckCircle2, Loader2 } from 'lucide-react';
import { formatAuthError, useAuth } from '../context/AuthContext';

export type AuthScreenMode = 'login' | 'signup' | 'recovery';

interface AuthViewsProps {
  mode: AuthScreenMode;
  onModeChange: (mode: AuthScreenMode) => void;
  onBackToLanding: () => void;
}

export function AuthViews({ mode, onModeChange, onBackToLanding }: AuthViewsProps) {
  const { loginWithGoogle, loginWithEmail, signupWithEmail, sendRecoveryEmail } = useAuth();

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recoverySent, setRecoverySent] = useState(false);

  const switchMode = (next: AuthScreenMode) => {
    setError(null);
    setRecoverySent(false);
    onModeChange(next);
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    setSubmitting(true);
    try {
      await loginWithGoogle();
    } catch (err) {
      setError(formatAuthError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setRecoverySent(false);

    if (!email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError('Please enter a valid email address.');
      return;
    }

    if (mode === 'recovery') {
      setSubmitting(true);
      try {
        await sendRecoveryEmail(email);
        setRecoverySent(true);
      } catch (err) {
        setError(formatAuthError(err));
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (password.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }

    if (mode === 'signup') {
      if (!fullName.trim()) {
        setError('Please enter your full name.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
    }

    setSubmitting(true);
    try {
      if (mode === 'login') {
        await loginWithEmail(email, password);
      } else {
        await signupWithEmail(email, password, fullName);
      }
    } catch (err) {
      setError(formatAuthError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F5F3EB] px-6 py-10 text-[#181C19]">
      <div className="mx-auto max-w-md space-y-8">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={onBackToLanding}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-[#484F49] hover:text-[#181C19]"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>PingMate</span>
          </button>
          <span className="text-xs text-[#666D66]">Private student account</span>
        </div>

        <div className="rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-6 sm:p-8 space-y-6">
          <div className="space-y-1.5">
            <h1 className="font-serif text-2xl font-medium text-[#181C19] sm:text-3xl">
              {mode === 'login'
                ? 'Welcome back'
                : mode === 'signup'
                  ? 'Create your student account'
                  : 'Reset your password'}
            </h1>
            <p className="text-sm text-[#484F49]">
              {mode === 'login'
                ? 'Sign in to access your private notices, tasks, and academic progress.'
                : mode === 'signup'
                  ? 'Your notices, grades, and Mate conversations remain strictly private to your account.'
                  : 'Enter your account email and we will send a password recovery link.'}
            </p>
          </div>

          {mode !== 'recovery' && (
            <>
              <button
                type="button"
                disabled={submitting}
                onClick={handleGoogleSignIn}
                className="flex w-full items-center justify-center gap-2.5 rounded-lg border border-[#879B83] bg-[#F5F3EB] px-4 py-2.5 text-sm font-medium text-[#181C19] transition-colors hover:bg-[#E5EBE3] disabled:opacity-50"
              >
                <span>Continue with Google</span>
              </button>

              <div className="flex items-center gap-3 text-xs text-[#666D66]">
                <div className="h-px flex-1 bg-[#E7E3D7]" />
                <span>or with email</span>
                <div className="h-px flex-1 bg-[#E7E3D7]" />
              </div>
            </>
          )}

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-lg border border-[#E2ABA4] bg-[#FDF1EF] p-3.5 text-sm text-[#6B1F17]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          {recoverySent && (
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-lg border border-[#C8D4C5] bg-[#E5EBE3]/70 p-3.5 text-sm text-[#2F452D]"
            >
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                If an account exists for {email}, a password reset email has been dispatched.
              </span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'signup' && (
              <div className="space-y-1.5">
                <label htmlFor="auth-name" className="block text-sm font-medium text-[#181C19]">
                  Full Name
                </label>
                <input
                  id="auth-name"
                  type="text"
                  autoComplete="name"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Aarav Sharma"
                  className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2.5 text-sm text-[#181C19] focus:border-[#879B83] focus:bg-[#FCFBF7] focus:outline-none"
                />
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="auth-email" className="block text-sm font-medium text-[#181C19]">
                Email Address
              </label>
              <input
                id="auth-email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="student@university.edu"
                className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2.5 text-sm text-[#181C19] focus:border-[#879B83] focus:bg-[#FCFBF7] focus:outline-none"
              />
            </div>

            {mode !== 'recovery' && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="auth-password"
                    className="block text-sm font-medium text-[#181C19]"
                  >
                    Password
                  </label>
                  {mode === 'login' && (
                    <button
                      type="button"
                      onClick={() => switchMode('recovery')}
                      className="text-xs font-medium text-[#5D7559] hover:underline"
                    >
                      Forgot password?
                    </button>
                  )}
                </div>
                <input
                  id="auth-password"
                  type="password"
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="At least 6 characters"
                  className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2.5 text-sm text-[#181C19] focus:border-[#879B83] focus:bg-[#FCFBF7] focus:outline-none"
                />
              </div>
            )}

            {mode === 'signup' && (
              <div className="space-y-1.5">
                <label
                  htmlFor="auth-confirm-password"
                  className="block text-sm font-medium text-[#181C19]"
                >
                  Confirm Password
                </label>
                <input
                  id="auth-confirm-password"
                  type="password"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter password"
                  className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2.5 text-sm text-[#181C19] focus:border-[#879B83] focus:bg-[#FCFBF7] focus:outline-none"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#F36F61] px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#E25B4D] disabled:opacity-50"
            >
              {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              <span>
                {mode === 'login'
                  ? 'Sign In'
                  : mode === 'signup'
                    ? 'Create Student Account'
                    : 'Send Recovery Link'}
              </span>
            </button>
          </form>

          <div className="border-t border-[#E7E3D7] pt-4 text-center text-xs text-[#484F49]">
            {mode === 'login' ? (
              <span>
                New to PingMate?{' '}
                <button
                  type="button"
                  onClick={() => switchMode('signup')}
                  className="font-semibold text-[#181C19] underline underline-offset-4"
                >
                  Create a student account
                </button>
              </span>
            ) : (
              <span>
                Already have an account?{' '}
                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className="font-semibold text-[#181C19] underline underline-offset-4"
                >
                  Sign in
                </button>
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
