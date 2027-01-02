'use strict';

/** Reads body measurements in metric or imperial and returns kg and cm. */

const KG_PER_LB = 0.45359237;
const CM_PER_IN = 2.54;

const WEIGHT_ERROR = 'Enter weight in kg or lb, for example 80 kg or 176 lb.';
const HEIGHT_ERROR = 'Enter height in cm or in feet and inches, for example 178 cm or 5 ft 10 in.';

const NUM = '(\\d+(?:\\.\\d+)?)';
const KG = '(?:kgs?|kilos?|kilograms?|kilogrammes?)';
const LB = '(?:lbs?|pounds?)';
const CM = '(?:cm|cms|centimet(?:er|re)s?)';
const FT = "(?:ft|foot|feet|')";
const IN = '(?:in|ins|inch|inches|"|\'\')';

const WEIGHT_RE = new RegExp(`^${NUM}\\s*(${KG}|${LB})?\\.?$`);
const HEIGHT_RE = new RegExp(`^${NUM}\\s*(${CM}|${IN}|m|met(?:er|re)s?)?\\.?$`);
const FEET_RE = new RegExp(`^${NUM}\\s*${FT}\\.?\\s*(?:and\\s*)?(?:${NUM}\\s*(?:${IN})?\\.?)?$`);

const round1 = (n) => Math.round(n * 10) / 10;
const blank = (v) => v === undefined || v === null || (typeof v === 'string' && !v.trim());
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function text(v) {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? String(v) : null;
  if (typeof v !== 'string' || v.length > 40) return null;
  return v.trim().toLowerCase().replace(/[\u2018\u2019\u2032]/g, "'").replace(/[\u201C\u201D\u2033]/g, '"').replace(/\s+/g, ' ');
}

function plain(v) {
  const t = text(v);
  return t !== null && /^\d+(?:\.\d+)?$/.test(t) ? Number(t) : NaN;
}

function unitText(u) {
  const t = text(u);
  return t === null ? null : t.replace(/\.$/, '');
}
const IMPERIAL = /^(?:imperial|us|usa|customary|us customary)$/;
const METRIC = /^(?:metric|si)$/;

/** 'kg' | 'lb' | null for an unknown unit. Blank means kg. */
function weightUnit(u) {
  if (blank(u)) return 'kg';
  const t = unitText(u);
  if (t === null) return null;
  if (new RegExp(`^${KG}$`).test(t) || METRIC.test(t)) return 'kg';
  if (new RegExp(`^${LB}$`).test(t) || IMPERIAL.test(t)) return 'lb';
  return null;
}

function heightUnit(u) {
  if (blank(u)) return 'cm';
  const t = unitText(u);
  if (t === null) return null;
  if (new RegExp(`^${CM}$`).test(t) || METRIC.test(t)) return 'cm';
  if (new RegExp(`^${IN}$`).test(t)) return 'in';
  if (/^(?:ft|foot|feet|ft ?\/ ?in|ft ?in|ftin)$/.test(t) || IMPERIAL.test(t)) return 'ft';
  return null;
}

/** { value } in kg, { value: null } when blank, or { error }. */
function readWeight(v, unit) {
  if (blank(v)) return { value: null };
  const fallback = weightUnit(unit);
  if (!fallback) return { error: WEIGHT_ERROR };
  if (isObj(v)) {
    if (!blank(v.kg)) return readWeight(v.kg, 'kg');
    const lb = [v.lb, v.lbs, v.pounds].find((x) => !blank(x));
    if (lb !== undefined) return readWeight(lb, 'lb');
    return blank(v.value) || isObj(v.value) ? { error: WEIGHT_ERROR } : readWeight(v.value, v.unit || v.units || unit);
  }
  const t = text(v);
  const m = t === null ? null : WEIGHT_RE.exec(t);
  if (!m) return { error: WEIGHT_ERROR };
  const n = Number(m[1]);
  const u = m[2] ? weightUnit(m[2]) : fallback;
  return { value: u === 'lb' ? round1(n * KG_PER_LB) : n };
}

const fromInches = (inches) => ({ value: round1(inches * CM_PER_IN) });

function readFeet(ft, inches) {
  const f = blank(ft) ? 0 : plain(ft);
  const i = blank(inches) ? 0 : plain(inches);
  if (!Number.isFinite(f) || !Number.isFinite(i) || f > 9 || (f > 0 && i >= 12) || f + i <= 0) return { error: HEIGHT_ERROR };
  return fromInches(f * 12 + i);
}

/** { value } in cm, { value: null } when blank, or { error }. */
function readHeight(v, unit) {
  if (blank(v)) return { value: null };
  const fallback = heightUnit(unit);
  if (!fallback) return { error: HEIGHT_ERROR };
  if (isObj(v)) {
    if (!blank(v.cm)) return readHeight(v.cm, 'cm');
    const ft = [v.ft, v.feet].find((x) => !blank(x));
    const inches = [v.in, v.inches, v.inch].find((x) => !blank(x));
    if (ft !== undefined || inches !== undefined) return readFeet(ft, inches);
    return blank(v.value) || isObj(v.value) ? { error: HEIGHT_ERROR } : readHeight(v.value, v.unit || v.units || unit);
  }
  const t = text(v);
  if (t === null) return { error: HEIGHT_ERROR };
  const feet = FEET_RE.exec(t);
  if (feet) return readFeet(feet[1], feet[2]);
  if (fallback === 'ft') {
    const pair = /^(\d)[ /.-](\d{1,2})$/.exec(t);
    // "5.10" and "5.11" can only mean feet and inches.
    if (pair && !/^\d\.(?:\d|0\d)$/.test(t)) return readFeet(pair[1], pair[2]);
  }
  const m = HEIGHT_RE.exec(t);
  if (!m) return { error: HEIGHT_ERROR };
  const n = Number(m[1]);
  if (m[2] && /^m/.test(m[2])) return { value: round1(n * 100) };
  const u = m[2] ? heightUnit(m[2]) : fallback;
  if (u === 'in') return fromInches(n);
  // Under "imperial" a figure above 9 can only be inches.
  if (u === 'ft') return n > 9 && IMPERIAL.test(unitText(unit) || '') ? fromInches(n) : readFeet(n);
  return { value: n };
}

const first = (b, keys) => keys.map((k) => b[k]).find((v) => !blank(v));

const WEIGHT_LB = ['weightLb', 'weightLbs', 'weight_lb', 'weight_lbs', 'weightPounds'];
const TARGET_LB = ['targetWeightLb', 'targetWeightLbs', 'target_weight_lb', 'target_weight_lbs', 'goalWeightLb', 'goalWeightLbs'];
const HEIGHT_IN = ['heightIn', 'heightInches', 'height_in', 'height_inches'];
const HEIGHT_FT = ['heightFt', 'heightFeet', 'height_ft', 'height_feet'];
const WEIGHT_UNIT = ['weightUnit', 'weightUnits', 'weight_unit'];
const HEIGHT_UNIT = ['heightUnit', 'heightUnits', 'height_unit'];
const SYSTEM = ['unit', 'units', 'unitSystem'];

// A general unit field applies to fields that do not name their own unit ("weight", never "weightKg").
// One that names only the other measurement is ignored. An unknown one is refused.
function systemOf(b, own, other) {
  const s = first(b, SYSTEM);
  if (s === undefined || own(s)) return s;
  return other(s) ? undefined : s;
}

function pick(b, keys, named, own, other) {
  const key = keys.find((k) => !blank(b[k]));
  if (key === undefined) return null;
  return { value: b[key], unit: named || (/(?:Kg|Cm)$/.test(key) ? undefined : systemOf(b, own, other)) };
}

function pickWeight(b, metric, imperial) {
  const kg = pick(b, metric, first(b, WEIGHT_UNIT), weightUnit, heightUnit);
  if (kg) return readWeight(kg.value, kg.unit);
  const lb = first(b, imperial);
  return lb === undefined ? { value: null } : readWeight(lb, 'lb');
}

function pickHeight(b, metric) {
  const cm = pick(b, metric, first(b, HEIGHT_UNIT), heightUnit, weightUnit);
  if (cm) return readHeight(cm.value, cm.unit);
  const ft = first(b, HEIGHT_FT);
  const inches = first(b, HEIGHT_IN);
  if (ft !== undefined) return readFeet(ft, inches);
  return inches === undefined ? { value: null } : readHeight(inches, 'in');
}

/** Measurements in a request body: { weightKg, targetWeightKg, heightCm } (null when absent) or { error }. */
function readBody(body) {
  const b = isObj(body) ? body : {};
  const w = pickWeight(b, ['weightKg', 'weight'], WEIGHT_LB);
  const t = pickWeight(b, ['targetWeightKg', 'targetWeight'], TARGET_LB);
  const h = pickHeight(b, ['heightCm', 'height']);
  const error = w.error || t.error || h.error;
  return error ? { error } : { weightKg: w.value, targetWeightKg: t.value, heightCm: h.value };
}

const EXTRA_KEYS = [...WEIGHT_LB, ...HEIGHT_IN, ...HEIGHT_FT, ...WEIGHT_UNIT, ...HEIGHT_UNIT];

/**
 * Rewrites a profile write in place so height is cm and weight is kg. Blank values pass through.
 * Returns null or the message for a 400.
 */
function normaliseProfile(p) {
  const w = pickWeight(p, ['weight', 'weightKg'], WEIGHT_LB);
  const h = pickHeight(p, ['height', 'heightCm']);
  if (w.error || h.error) return w.error || h.error;
  // A bare figure far outside kg or cm was most likely typed in another unit.
  if (w.value && !(w.value >= 20 && w.value <= 400)) return WEIGHT_ERROR;
  if (h.value && !(h.value >= 100 && h.value <= 250)) return HEIGHT_ERROR;
  if (w.value !== null) p.weight = w.value;
  if (h.value !== null) p.height = h.value;
  for (const k of EXTRA_KEYS) delete p[k];
  return null;
}

/**
 * Preview inputs in kg and cm. A blank weight keeps the value sent, so the builder's own message shows.
 * Returns { input, heightCm } or { error }.
 */
function previewBody(body) {
  const b = isObj(body) ? body : {};
  const read = readBody(b);
  if (read.error) return { error: read.error };
  return {
    input: {
      weightKg: read.weightKg === null ? b.weightKg : read.weightKg,
      targetWeightKg: read.targetWeightKg === null ? b.targetWeightKg : read.targetWeightKg,
    },
    heightCm: read.heightCm,
  };
}

/** A goal weight sent in lb, in kg. undefined when none was sent that way, NaN when unreadable. */
function goalWeightFromLb(b) {
  const lb = first(b, ['goalWeightLb', 'goalWeightLbs', 'goal_weight_lb']);
  if (lb === undefined) return undefined;
  if (typeof lb !== 'number' || !Number.isFinite(lb) || lb < 0) return NaN;
  return round1(lb * KG_PER_LB);
}

module.exports = { readWeight, readHeight, readBody, previewBody, goalWeightFromLb, normaliseProfile, WEIGHT_ERROR, HEIGHT_ERROR };
