'use strict';

const dg = require('./diet-guard');
const { FLAGS } = require('./coach-plan');
const { isInternalLeak } = require('./public-error');

// Diet-filter names from diet-guard, translated to the coach plan's existing flags.
// Egg, soy and sesame have no coach flag. An allergy that lands on one of those,
// or on any other unmapped text, blocks the plan.
const DIET_TO_FLAG = Object.freeze({
  'nut free': 'nut-free',
  'gluten free': 'gluten-free',
  'dairy free': 'dairy-free',
  'fish free': 'fish-free',
  'shellfish free': 'fish-free',
  vegetarian: 'vegetarian',
  vegan: 'vegan',
});

function norm(value) {
  return String(value || '').toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function plainAllergy(raw) {
  const cleaned = String(raw || '')
    .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  if (!cleaned || isInternalLeak(cleaned)) return 'a saved allergy';
  return cleaned;
}

function allergyPhrase(raw) {
  const name = plainAllergy(raw);
  if (name === 'a saved allergy') return name;
  if (/allerg/i.test(name)) return name;
  return `${name} allergy`;
}

function blockedResult(code, message, appliedFromProfile) {
  return {
    ok: false,
    code,
    message,
    flags: [],
    appliedFromProfile: appliedFromProfile || null,
  };
}

/**
 * Saved profile -> coach flags.
 * Allergies that map to a flag are kept. An allergy with no flag blocks.
 * Dietary preferences only add a flag when one already exists. They never block.
 * @returns {{ok:boolean, code:?string, message:?string, flags:string[], appliedFromProfile:?string}}
 */
function mapSavedProfile(profile) {
  const src = profile || {};
  const allergyList = dg.listOf(src.allergies);
  const prefList = dg.listOf(src.dietaryPreferences);
  if (allergyList.includes(dg.UNREADABLE)) {
    return blockedResult(
      'allergy_unreadable',
      "This client's saved allergies could not be read. Update the profile before building a plan.",
      null
    );
  }
  if (prefList.includes(dg.UNREADABLE)) {
    return blockedResult(
      'diet_unreadable',
      "This client's saved diet could not be read. Update the profile before building a plan.",
      null
    );
  }

  const flags = new Set();
  const phrases = [];
  let blockedName = null;
  for (const raw of allergyList) {
    const diets = dg.allergyDiets([raw]);
    const mapped = [];
    let blocked = false;
    for (const diet of diets) {
      const flag = DIET_TO_FLAG[norm(diet)];
      if (flag) mapped.push(flag);
      else blocked = true;
    }
    if (blocked || !mapped.length) {
      if (!blockedName) blockedName = plainAllergy(raw);
    } else {
      for (const flag of mapped) flags.add(flag);
    }
    phrases.push(allergyPhrase(raw));
  }
  const appliedFromProfile = phrases.length ? phrases.join(', ') : null;
  if (blockedName) {
    return blockedResult(
      'allergy_unsupported',
      `This client has an allergy (${blockedName}) FitMunch can't filter automatically yet. Build this plan by hand.`,
      appliedFromProfile
    );
  }
  for (const raw of prefList) {
    const flag = DIET_TO_FLAG[norm(raw)];
    if (flag) flags.add(flag);
  }
  return {
    ok: true,
    code: null,
    message: null,
    flags: FLAGS.filter((flag) => flags.has(flag)),
    appliedFromProfile,
  };
}

function savedStrings(value) {
  return dg.listOf(value).filter((item) => item !== dg.UNREADABLE);
}

function presentClient(row) {
  const src = row || {};
  const mapped = mapSavedProfile({
    allergies: src.allergies,
    dietaryPreferences: src.dietaryPreferences,
  });
  return {
    id: String(src.id),
    label: src.label || 'Client',
    allergies: savedStrings(src.allergies),
    dietaryPreferences: savedStrings(src.dietaryPreferences),
    profileFlags: mapped.ok ? mapped.flags : [],
    appliedFromProfile: mapped.appliedFromProfile,
    allergyBlock: mapped.ok ? null : { error: mapped.code, message: mapped.message },
  };
}

function unionFlags(saved, extra) {
  const more = Array.isArray(extra) ? extra.map((flag) => String(flag)) : [];
  const set = new Set([...(saved || []), ...more]);
  const ordered = FLAGS.filter((flag) => set.has(flag));
  const unknown = [...set].filter((flag) => !FLAGS.includes(flag));
  return [...ordered, ...unknown];
}

module.exports = {
  mapSavedProfile,
  presentClient,
  unionFlags,
};
