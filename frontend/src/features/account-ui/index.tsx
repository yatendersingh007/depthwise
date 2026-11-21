import { ACCOUNT_OVERLAY } from "@/lib/account";
import { registerOverlay, registerTopBarAction } from "@/lib/registry";
import AccountEffects from "./AccountEffects";
import AccountMenu from "./AccountMenu";
import PlansView from "./PlansView";
import SettingsView from "./settings/SettingsView";
import SignInDialog from "./SignInDialog";

// Accounts and plans. AuthProvider is mounted in app/layout.tsx; other features gate Pro items
// with hooks/useEntitlement + components/LockBadge and add Settings blocks via lib/account.

registerTopBarAction({ id: "account", order: 900, component: AccountMenu });
registerTopBarAction({ id: "account-effects", order: 901, component: AccountEffects });

registerOverlay({ id: ACCOUNT_OVERLAY.signIn, title: "Sign in", variant: "bare", component: SignInDialog });
registerOverlay({ id: ACCOUNT_OVERLAY.settings, title: "Settings", variant: "sheet", component: SettingsView });
registerOverlay({ id: ACCOUNT_OVERLAY.plans, title: "Plans", component: PlansView });
