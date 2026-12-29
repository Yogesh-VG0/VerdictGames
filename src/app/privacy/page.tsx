import type { Metadata } from "next";
import { buildSocialMetadata, SITE_NAME, SITE_URL } from "@/lib/seo";

const title = "Privacy Policy";
const description = "Privacy policy for verdict.games — how we handle your data and protect your privacy.";

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: `${SITE_URL}/privacy` },
  ...buildSocialMetadata({
    title: `${title} | ${SITE_NAME}`,
    description,
    url: `${SITE_URL}/privacy`,
  }),
};

export default function PrivacyPage() {
  return (
    <div className="max-w-3xl mx-auto px-4 py-8 space-y-6 animate-fade-in-up">
      <header className="space-y-2">
        <h1 className="text-3xl font-bold text-foreground">Privacy Policy</h1>
        <div className="w-24 h-px bg-gradient-to-r from-accent to-transparent" />
        <p className="text-xs text-tertiary">Last updated December 29, 2026</p>
      </header>

      <div className="space-y-4 text-sm text-secondary leading-relaxed">
        <h2 className="text-lg font-semibold text-foreground">Overview</h2>
        <p>
          Verdict Games is a personal, non-commercial project. We use account, community and
          library data to provide the service and maintain its security.
        </p>

        <h2 className="text-lg font-semibold text-foreground">What we collect</h2>
        <ul className="space-y-1 pl-4">
          <li className="flex items-start gap-2">
            <span className="text-accent mt-0.5">▸</span>
            <span>
              <strong className="text-foreground">Account data.</strong> Supabase Auth manages
              sign-in and stores a password hash for accounts that use a password. Verdict Games
              stores the profile associated with your account, including your username and any
              display name, avatar, bio, or favorite genres you provide.
            </span>
          </li>
          <li className="flex items-start gap-2">
            <span className="text-accent mt-0.5">▸</span>
            <span>
              <strong className="text-foreground">Usage data.</strong> Vercel Web Analytics and Speed
              Insights can measure visits and performance on public catalogue pages. We remove URL
              query values and fragments before sending these events.
            </span>
          </li>
          <li className="flex items-start gap-2">
            <span className="text-accent mt-0.5">▸</span>
            <span>
              <strong className="text-foreground">Browser storage.</strong> We use local storage
              to remember your theme. Session storage keeps your grid or list preference for Browse and Explore in this tab.
            </span>
          </li>
        </ul>

        <h2 className="text-lg font-semibold text-foreground">Public profiles and contributions</h2>
        <p>
          Other visitors can see your public profile, reviews, comments, public lists and follow
          activity. Your public profile can also show a library count and recent library activity,
          such as game titles, ratings and activity dates. Library notes, hours played and private
          lists are available to you through your signed-in account.
        </p>

        <h2 className="text-lg font-semibold text-foreground">What we don&apos;t do</h2>
        <ul className="space-y-1 pl-4">
          <li className="flex items-start gap-2">
            <span className="text-danger mt-0.5">✕</span>
            <span>We do not sell your data to third parties.</span>
          </li>
          <li className="flex items-start gap-2">
            <span className="text-danger mt-0.5">✕</span>
            <span>We do not run third-party advertising trackers.</span>
          </li>
          <li className="flex items-start gap-2">
            <span className="text-danger mt-0.5">✕</span>
            <span>We do not share your information with data brokers.</span>
          </li>
        </ul>

        <h2 className="text-lg font-semibold text-foreground">Cookies</h2>
        <p>
          Sign-in uses cookies to keep your session active. We use no marketing or analytics cookies.
        </p>

        <h2 className="text-lg font-semibold text-foreground">Privacy questions and account deletion</h2>
        <p>
          Email <a className="text-accent underline" href="mailto:support@verdict.games">support@verdict.games</a>
          {' '}with privacy questions. To request deletion of your account and associated data, write
          from your account email address so we can verify ownership before processing the request.
        </p>
      </div>
    </div>
  );
}
