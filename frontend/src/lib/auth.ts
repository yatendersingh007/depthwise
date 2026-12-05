import { API_URL, apiRequest } from "./api";

/** Mirrors backend/src/plans.ts. `null` limits are unlimited. */
export type PlanId = "free" | "pro";

export interface PlanLimits {
  charts: number;
  indicatorsPerChart: number | null;
  serverAlerts: number;
  webhooks: boolean;
  orderFlowHistoryDays: number;
  portfolioBacktests: boolean;
  stateKeys: number;
  stateBytes: number;
}

export interface Plan {
  id: PlanId;
  name: string;
  priceUsdMonthly: number;
  limits: PlanLimits;
}

export interface User {
  id: string;
  email: string;
  displayName: string;
  plan: PlanId;
  createdAt: number;
  /** False until the address is confirmed. Older backends omit it. */
  emailVerified?: boolean;
}

export interface Account {
  user: User;
  plan: Plan;
}

export interface AuthProviders {
  password: boolean;
  google: boolean;
  /** Whether this server can mail password-reset links. Older backends omit it. */
  passwordReset?: boolean;
}

type MeResponse = Account | { user: null; plan: null };

/** The signed-in account, or null when signed out. */
export async function fetchMe(): Promise<Account | null> {
  const me = await apiRequest<MeResponse>("/api/auth/me");
  return me.user ? me : null;
}

/** `acceptedTerms` is the sign-up box (Terms and Privacy Policy); the server refuses a sign-up without it. */
export const register = (email: string, password: string, displayName?: string) =>
  apiRequest<Account>("/api/auth/register", { method: "POST", json: { email, password, displayName, acceptedTerms: true } });

export const login = (email: string, password: string) =>
  apiRequest<Account>("/api/auth/login", { method: "POST", json: { email, password } });

export const logout = () => apiRequest<void>("/api/auth/logout", { method: "POST" });

export const fetchProviders = () => apiRequest<AuthProviders>("/api/auth/providers");

export const fetchPlans = async () => (await apiRequest<{ plans: Plan[] }>("/api/plans")).plans;

/** Development only: switches plan without payment (404 on a production backend). */
export const devUpgrade = (plan: PlanId = "pro") =>
  apiRequest<Account>("/api/billing/dev-upgrade", { method: "POST", json: { plan } });

/**
 * Full-page navigation target for "Continue with Google" (only when fetchProviders().google).
 * The backend redirects back to the frontend with `?auth=google` or `?auth_error=...`.
 */
export const googleSignInUrl = (acceptedTerms = false) => `${API_URL}/api/auth/google${acceptedTerms ? "?accepted_terms=1" : ""}`;
