import { AuthProvider } from "@/hooks/useAuth";

/**
 * The app and the account pages (sign-in links, shared reports): everything that needs to know who is signed in.
 * The public pages (markets, symbols, legal) sit outside this group on purpose: they load no account request and no app code.
 * A route group adds nothing to the URL, so "/" is still the app.
 */
export default function AppGroupLayout({ children }: { children: React.ReactNode }) {
  return <AuthProvider>{children}</AuthProvider>;
}
