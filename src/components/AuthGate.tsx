import { ArrowRight, ShieldCheck } from 'lucide-react';

interface AuthGateProps {
  onSignIn: () => void;
  error: string | null;
}

export function AuthGate({ onSignIn, error }: AuthGateProps) {
  return (
    <div className="min-h-screen bg-[#F8FAFC] flex flex-col justify-between p-6 md:p-12">
      <div className="max-w-5xl w-full mx-auto flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <svg
            width="28"
            height="28"
            viewBox="0 0 28 28"
            fill="none"
            aria-hidden="true"
            className="shrink-0"
          >
            <rect width="28" height="28" rx="7" fill="#0F172A" />
            <path
              d="M8 10.5C8 9.11929 9.11929 8 10.5 8H17.5C18.8807 8 20 9.11929 20 10.5V15.5C20 16.8807 18.8807 18 17.5 18H13L9.5 21V18H10.5C9.11929 18 8 16.8807 8 15.5V10.5Z"
              stroke="white"
              strokeWidth="1.75"
              strokeLinejoin="round"
            />
            <path d="M11.5 12.25H16.5" stroke="white" strokeWidth="1.75" strokeLinecap="round" />
            <path d="M11.5 14.75H14.5" stroke="white" strokeWidth="1.75" strokeLinecap="round" />
          </svg>
          <span className="font-display text-base font-semibold tracking-tight text-slate-900 whitespace-nowrap">
            Sheru Auto Reply
          </span>
        </div>
        <span className="text-xs text-slate-500">Creator Studio</span>
      </div>

      <main className="max-w-5xl w-full mx-auto my-auto py-12 grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
        <div className="lg:col-span-7 space-y-6">
          <p className="text-xs font-medium text-slate-500">
            Instagram Professional · Comment Auto-Reply
          </p>
          <h1 className="font-display text-3xl sm:text-4xl font-semibold tracking-tight text-slate-900 leading-tight max-w-xl text-balance">
            Automatic Instagram replies that stay simple and under your control.
          </h1>
          <p className="text-base text-slate-600 leading-relaxed max-w-xl">
            Connect one or more Instagram Professional accounts, pick exact Reels to reply on, set
            keyword rules, and track comments and replies in separate, clean tabs.
          </p>

          <div className="pt-2 flex flex-wrap items-center gap-4">
            <button
              type="button"
              onClick={onSignIn}
              className="inline-flex items-center gap-2.5 px-5 py-2.5 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap"
            >
              Sign in with Google
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>

          {error && (
            <p
              role="alert"
              className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl px-4 py-3 max-w-md"
            >
              {error}
            </p>
          )}
        </div>

        <div className="lg:col-span-5 bg-white border border-slate-200/90 rounded-2xl p-6 space-y-5">
          <div className="flex items-center gap-2 text-slate-900">
            <ShieldCheck className="w-4 h-4 text-slate-700 shrink-0" />
            <h2 className="font-display text-sm font-semibold">Built for creators</h2>
          </div>

          <dl className="divide-y divide-slate-100 text-sm">
            <div className="py-3 first:pt-0">
              <dt className="font-medium text-slate-900">Multi-Account Switching</dt>
              <dd className="text-slate-600 mt-0.5 text-xs leading-relaxed">
                Sign in with multiple Instagram accounts and switch between them in one click while
                tokens stay securely on the server.
              </dd>
            </div>
            <div className="py-3">
              <dt className="font-medium text-slate-900">Selected-Reel Precision</dt>
              <dd className="text-slate-600 mt-0.5 text-xs leading-relaxed">
                Lock auto-replies to specific Reels or set custom keyword responses with duplicate
                protection.
              </dd>
            </div>
            <div className="py-3 last:pb-0">
              <dt className="font-medium text-slate-900">Separate Comments &amp; Replies Tabs</dt>
              <dd className="text-slate-600 mt-0.5 text-xs leading-relaxed">
                Inspect incoming comments and delivered replies separately with Reel upload times
                and CSV export.
              </dd>
            </div>
          </dl>
        </div>
      </main>

      <footer className="max-w-5xl w-full mx-auto text-xs text-slate-500 flex flex-wrap items-center justify-between gap-4 border-t border-slate-200/80 pt-5">
        <span>Sheru Auto Reply</span>
        <span>Meta App secrets and access tokens are kept strictly on the server.</span>
      </footer>
    </div>
  );
}
