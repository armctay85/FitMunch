'use strict';

/**
 * One account-level choice for Coach, receipt scan, and meal plans.
 * AI runs only after an explicit Allow. Absent (never answered) and false
 * both block every AI route before any provider call.
 * Version 1 is the old boolean Allow. Version 2 is the OpenRouter disclosure.
 * Legacy Allow still runs AI on the xAI, OpenAI, Anthropic chain.
 */

const { AsyncLocalStorage } = require('async_hooks');

const CURRENT_AI_CONSENT_VERSION = 2;
const LEGACY_AI_CONSENT_VERSION = 1;

const consentScope = new AsyncLocalStorage();

function parseSettings(raw) {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (_) {
      return {};
    }
  }
  return typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

function choiceFromSettings(raw) {
  const settings = parseSettings(raw);
  if (settings.aiDataConsent === true) return 'allow';
  if (settings.aiDataConsent === false) return 'deny';
  return 'unknown';
}

function consentVersionOf(raw) {
  const settings = parseSettings(raw);
  const n = Number(settings.aiDataConsentVersion);
  if (Number.isInteger(n) && n > 0) return n;
  if (settings.aiDataConsent === true || settings.aiDataConsent === false) return LEGACY_AI_CONSENT_VERSION;
  return null;
}

function hasCurrentConsent(raw) {
  return choiceFromSettings(raw) === 'allow' && consentVersionOf(raw) === CURRENT_AI_CONSENT_VERSION;
}

function isBlocked(raw) {
  return choiceFromSettings(raw) === 'deny';
}

const CONSENT_REQUIRED = 'ai_consent_required';
const CONSENT_OFF = 'ai_consent_off';

/** null when AI may run; else { status, body } to send before any AI call. */
function consentResponse(raw) {
  const choice = choiceFromSettings(raw);
  if (choice === 'allow') return null;
  if (choice === 'deny') {
    return { status: 403, body: { success: false, code: CONSENT_OFF, error: 'AI features are off for this account. Turn them on in Settings, Privacy.' } };
  }
  return { status: 403, body: { success: false, code: CONSENT_REQUIRED, error: 'Allow AI features to use this. Your choice is saved to your account.' } };
}

function mergeChoice(raw, allowed, version) {
  const settings = { ...parseSettings(raw) };
  settings.aiDataConsent = allowed === true;
  if (allowed === true) {
    const n = Number(version);
    settings.aiDataConsentVersion = Number.isInteger(n) && n >= CURRENT_AI_CONSENT_VERSION
      ? CURRENT_AI_CONSENT_VERSION
      : LEGACY_AI_CONSENT_VERSION;
  } else {
    settings.aiDataConsentVersion = CURRENT_AI_CONSENT_VERSION;
  }
  return settings;
}

function bindAiConsent(raw) {
  consentScope.enterWith({ settings: parseSettings(raw) });
}

function withAiConsent(raw, fn) {
  return consentScope.run({ settings: parseSettings(raw) }, fn);
}

function scopeHasCurrentConsent() {
  const store = consentScope.getStore();
  if (!store) return true;
  return hasCurrentConsent(store.settings);
}

function disclosure() {
  return {
    version: CURRENT_AI_CONSENT_VERSION,
    privacyUrl: 'https://www.fitmunch.com.au/privacy',
    paragraphs: [
      'Coach, Scan, and Plan use this one choice. It is stored on your account.',
      'Coach sends up to 16 recent messages, including the coach\'s replies. Age, sex, weight, height, goal, activity, diet, allergies, daily targets, logged meals, logging streak, training, active diet and allergy filters, and the saved meal plan are added from your account. They are not typed into the chat. FitMunch may send this through OpenRouter (United States) to a model host with zero data retention, most likely in the United States. Otherwise, or if that fails, it tries xAI, then OpenAI, then Anthropic, all in the United States.',
      'Receipt photos: FitMunch may send a receipt photo through OpenRouter to a model host, or to xAI or OpenAI as fallbacks. It is processed most likely in the United States or in other countries outside China. FitMunch asks OpenRouter to skip providers based in China. It never goes to Anthropic.',
      'A meal plan sends the goal as a label, calories, protein, the number of days, dietary requirements, and allergies. It uses that same provider order.',
      'Not now leaves Coach, Scan, Plan, insights, and the weekly review off. The rest of FitMunch keeps working. You can change this later in Me, Privacy.',
    ],
  };
}

module.exports = {
  parseSettings,
  choiceFromSettings,
  consentVersionOf,
  hasCurrentConsent,
  isBlocked,
  consentResponse,
  CONSENT_REQUIRED,
  CONSENT_OFF,
  CURRENT_AI_CONSENT_VERSION,
  CURRENT_CONSENT_VERSION: CURRENT_AI_CONSENT_VERSION,
  LEGACY_AI_CONSENT_VERSION,
  mergeChoice,
  bindAiConsent,
  withAiConsent,
  scopeHasCurrentConsent,
  disclosure,
};
