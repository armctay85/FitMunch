// Shared fixtures for the billing-source matrix (server and Billing UI tests).
// Each row is a stored user row as the database returns it, plus the expected flags.
const future = () => new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString();

const CASES = {
  ios_only: {
    user: { id: 'u_ios', subscriptionTier: 'premium', settings: { appStoreBilling: { active: true, expiresAt: future(), productId: 'fm.premium.monthly' } } },
    stripe: false, app: true,
  },
  // EQA's failing case: bought on iOS before appStoreBilling existed, old cancelled Stripe customer.
  ios_old_stripe: {
    user: { id: 'u_old', subscriptionTier: 'premium', stripeCustomerId: 'cus_old', settings: { consumerBilling: { status: 'canceled', trialEnd: null } } },
    stripe: false, app: true,
  },
  stripe_only: {
    user: { id: 'u_str', subscriptionTier: 'premium', stripeCustomerId: 'cus_live', settings: { consumerBilling: { status: 'active', trialEnd: null } } },
    stripe: true, app: false,
  },
  both: {
    user: { id: 'u_both', subscriptionTier: 'premium', stripeCustomerId: 'cus_live', settings: { consumerBilling: { status: 'active', trialEnd: null }, appStoreBilling: { active: true, expiresAt: future(), productId: 'fm.premium.monthly' } } },
    stripe: true, app: true,
  },
  comped: {
    user: { id: 'u_comp', subscriptionTier: 'free', settings: { compPremiumUntil: future() } },
    stripe: false, app: false,
  },
  free: {
    user: { id: 'u_free', subscriptionTier: 'free', settings: {} },
    stripe: false, app: false,
  },
  past_due: {
    user: { id: 'u_pd', subscriptionTier: 'premium', stripeCustomerId: 'cus_pd', settings: { consumerBilling: { status: 'past_due', trialEnd: null } } },
    stripe: true, app: false,
  },
  coach_only: {
    user: { id: 'u_coach', subscriptionTier: 'free', stripeCustomerId: 'cus_coach', settings: { coach: { tier: 'active', subscriptionId: 'sub_coach1' } } },
    stripe: true, app: false,
  },
};

module.exports = { CASES };
