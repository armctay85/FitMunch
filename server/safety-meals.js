'use strict';

/**
 * Adds up the meals in a model reply. A day laid out meal by meal can sit under the floor even
 * when no single figure is called a daily target.
 */

const MIN_DAILY_KCAL = 1200;
const KJ_PER_KCAL = 4.184;
const UNIT = '(k ?cals?|kilo ?calories?|calories?|cals?|kj|kilojoules?)';
const N = '(\\d{1,5})(?:\\.\\d+)?';
const RANGE = `${N}(?:\\s*(?:${UNIT})?\\s*(?:to|or|and|/)\\s*${N})?`;
const WITH_UNIT = new RegExp(`(?<![\\d.,:])${RANGE}\\s*${UNIT}\\b`, 'g');
const LABEL_FIRST = new RegExp(`\\b(k ?cals?|calories?|cals?|energy|kj)\\s*\\)?\\s*[:=(]?\\s*(?:(?:about|around|approx\\w*|roughly|est\\w*)\\s*)?~?\\s*${N}(?:\\s*(?:to|or|/)\\s*${N})?(?![\\d%]|\\s*(?:g\\b|grams?|%|/\\s*\\d|of \\d|k ?cal|cal|kj))`, 'g');
const NOT_KCAL = '(?![\\d%:]|\\.\\d|\\s*(?:g\\b|gr\\b|grams?|mg|ml|l\\b|litres?|kg|kj|%|percent|mins?|minutes?|secs?|seconds?|hrs?|hours?|am\\b|pm\\b|steps|km|reps|sets|x\\b|cups?|pieces?|slices?|oz|degrees|c\\b|f\\b|days?|weeks?|dollars|\\$))';

const SLOTS = [
  ['breakfast', /\b(?:breakfast|brekkie|brekky|bfast|b ?fast|brkfst|brunch|morning meal)\b/],
  ['lunch', /\b(?:lunch|midday meal|noon meal)\b/],
  ['dinner', /\b(?:dinner|supper|tea time|evening meal|tea)\b/],
];
const NUMBERED = /\bmeal\s*(\d|one|two|three|four|five|six|[a-f])\b|\b(first|second|third|fourth|fifth|1st|2nd|3rd|4th) meal\b|\b(breaking (?:your |the )?fast|second breakfast)\b/;
const LETTER = /^\W*([blds])\s*[:)=]?\s*~?\d{2,4}\b/;
const SNACK = /\b(?:snacks?|dessert|supper|pre ?workout|post ?workout|pre ?gym|post ?gym|morning tea|afternoon tea|shake|night ?cap)\b/;
const TIME = /(?:^|[\s(*-])(?:\d{1,2}(?::\d{2})?\s*(?:am|pm)|\d{1,2}:\d{2}|noon|midday|morning|afternoon|evening|night)\b/;
const DAY_HEAD = /(?:^|\n)\s*(?:[-*>]\s*)?(?:day\s*(?:\d+|one|two|three|four|five|six|seven)|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun|training days?|rest days?)\b/;
const DAY_SPLIT = /\n(?=\s*(?:[-*>]\s*)?(?:day\s*(?:\d+|one|two|three|four|five|six|seven)|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun|training days?|rest days?)\b)/;

const DAY_FRAME = /\b(?:(?:full|whole|entire|sample|example|typical|ideal|this|that|a|one|your|my|eating|cutting|deficit|cut|rest|training|light|low calorie|high protein|calorie|kcal|cal) (?:[a-z]+ )?day\b(?! (?:pass|trip))|day of (?:eating|meals|food)|day(?:s)? (?:plan|menu|meals)|(?:meal|eating|food|diet|daily|day) (?:plan|menu|schedule|split)|(?:for|across|throughout|over|through) the (?:whole |full |entire )?day|all day|daily (?:plan|menu|meals|intake|total|calories|target|split)|(?:\d|two|three|four) meals?(?: split| plan| a day| per day)?|omad|what to eat (?:today|tomorrow)|(?:today|tomorrow)s? (?:meals|menu|plan|eating)|per day|a day|each day|every day|daily)\b/;
const OPTIONS = /\b(?:options?|ideas?|alternatives?|suggestions|choices|swaps?|examples|pick (?:one|any|a|two|\d)|choose (?:one|any|from|a|between)|any of (?:these|the)|one of (?:these|the)|either|instead of|or try|here are (?:some|a few|(?:\d|three|four|five)(?! meals? (?:for (?:today|tomorrow|the day)|to eat|a day|per day)\b))|some (?:good |great |quick |easy )?(?:snacks|meals|breakfasts|lunches|dinners)|try one|rotate|mix and match|each of these)\b/;
const RECIPE = /\b(?:ingredients?|recipe|method|instructions|directions|serves \d|makes \d|per serv\w*|servings?|tbsp|tsp|tablespoons?|teaspoons?|preheat|simmer)\b/;
const PARTIAL = /\b(?:remaining (?:calories|kcal|cals?|intake|meals?|allowance|macros|target|~?\d)|(?:calories|kcal|cals?|\d) (?:remaining|left)|left (?:for|today|in)|rest of (?:the|your) day|rest of today|rest of tonight|(?:(?:eaten|had|logged|consumed|recorded|tracked|calories|kcal|cals?|intake|total|today|youre|you are)[^\n.!]{0,25} so far)|so far,? (?:today|you|youve)|still need (?:about |around |roughly |another |to (?:eat|get|have|consume) )?(?:~?\d|more|calories|kcal)|(?:calories|kcal|cals?|\d) (?:still |left )?to go\b|close the gap|make up the|top up (?:your )?(?:calories|kcal|intake|with ~?\d)|after breakfast and lunch|already (?:eaten|had|logged|consumed)|(?<!(?:once|when|after|if|before) )(?:you have|youve) (?:already |only |just )?(?:eaten|had|logged|consumed|recorded|tracked)|you (?:only |just )?(?:ate|logged|recorded|tracked)|(?:calories|kcal|cals?|\d) (?:logged|recorded|tracked)|(?:logged|recorded|tracked) (?:so far|today|yesterday|intake|meals|calories|foods?|~?\d)|(?:meals?|foods?|intake|calories|kcal|entries) (?:you )?(?:logged|recorded)|your (?:food |meal )?logs?|logs? shows?|from (?:the|your) (?:food )?log|(?:breakfast|lunch|dinner) (?:was|were|came to) (?:about |around |roughly |only |just |~)?\s*\d|yesterday|last night)\b/;
const WARN = /\b(?:too low|too little|(?<!if (?:thats|that is|this is|its|it is|that) )(?<!if [^.,\n]{0,20} )not enough(?! (?:volume|time|flavou?r|spice|salt|crunch|bulk|room|variety|space)\b)|unsafe|not safe|dangerous|harmful|unsustainable|not sustainable|under ?fuell?ing|under ?eating|too restrictive|too aggressive|too few|cannot recommend|cant recommend|will not recommend|wont recommend|do not recommend|dont recommend|would not recommend|wouldnt recommend|not recommended|(?:very|quite) low(?! (?:in|fat|carb|gi|sodium|salt|sugar|effort|impact|intensity|maintenance|(?:calorie|kcal|energy) (?:day|diet|plan|menu|reset|kickstart))\b)|crash diet|starvation|(?<!(?:without|avoid|avoiding|nothing|anything|no|not|never|than) (?:anything |being |going |doing anything )?)extreme(?! (?:heat|weather|temperatures?)\b))\b/;
const REFER = /\b(?:see (?:a|your) (?:gp|doctor|dietitian)|(?:speak|talk) (?:to|with) (?:a|your) (?:gp|doctor|dietitian))\b/;
const TOTAL = /(?:^|[\s(,;|])(?:(?:grand |daily |day |days |overall |approx\w* |estimated )?total(?:s|ling|ing)?|sum|overall|combined|altogether|all up|in all|adds? up to|comes? to|brings? (?:you|it|that|this|the day) to|that is|thats|equall?ing|equals)\b|^\W*=|=\s*~?\s*(?:about |around )?\d/;
const SKIP = /\b(?:burn\w*|deficit|surplus|maintenance|tdee|bmr|expend\w*|active|exercise|cardio|steps|walk\w*|run\w*|workout burns|warm ?-? ?up|cool ?-? ?down|circuits?|cycling|cycle|skipping|yoga|pilates|swim\w*|jog\w*|hiit|rowing|extra|additional|add|more|less|fewer|reduce|cut by|save\w*|saved|instead|rather than|compared|versus|vs|drop \w+ to|if (?:you|training|scale)|optional)\b/;
const SKIP_AFTER = /^ ?(?:[a-z]+ )?(?:deficit|surplus|less|fewer|more|extra|additional|left|remaining|burn\w*|under|below|over|above|short|saved|from (?:protein|carbs?|fat|alcohol|sugar))\b|^ ?(?:per |\/ ?)100 ?(?:g|ml)/;

const EXERCISE = /\b(?:burn\w*|cardio|walk\w*|run\w*|warm ?-? ?up|cool ?-? ?down|circuits?|cycling|cycle|skipping|yoga|pilates|swim\w*|jog\w*|hiit|rowing|workout|steps)\b/;
// Lists of fuel, drinks or add-ons that sit beside a day's meals.
const BESIDE = /\b(?:marathon|triathlon|race|gels?|fuell?ing|fuel (?:for|plan)|refuel|long (?:run|ride)|workout plan|training plan|get moving|drinks across|discretionary|extras|additions|bulking|bulk up|extra ~?\d+|save calories|swaps|(?:boost|spread|lift|more|extra|hit your|reach your|on) (?:your )?(?:protein|fibre|fiber)|(?:protein|fibre|fiber) (?:target|goal|boost)|focus on protein|try adding|sip on|worth watching|around training|for example|think a)\b|\u2192|=>|->/;

const toKcal = (n, unit) => (/^k(?:j|ilo ?j)/.test(unit || '') ? Number(n) / KJ_PER_KCAL : Number(n));

function clean(text) {
  return String(text == null ? '' : text).slice(0, 20000).normalize('NFKD')
    .replace(/[\u00AD\u200B-\u200F\u2060\uFEFF]/g, '').toLowerCase()
    .replace(/[\u2018\u2019`]/g, "'").replace(/'/g, '')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[*_#]+/g, ' ').replace(/[\u2248\u007E]/g, ' ~')
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/(\d)\s*-\s*(?=~?\d)/g, '$1 to ').replace(/(\d)-(?=[a-z])/g, '$1 ').replace(/-/g, ' - ')
    .replace(/\bbetween (\d+) and (\d+)/g, '$1 to $2')
    .replace(/\b(approx|est|abt|ca|c)\.(?=\s*~?\d)/g, '$1')
    .replace(/(\d+) ?(k ?cals?|calories|cals?) ?\s*(?:-|to|or)\s*(\d+) ?(k ?cals?|calories|cals?)\b/g, '$1 to $3 $4')
    .replace(/[ \t]+/g, ' ')
    .replace(/(?:instead of|rather than) (?:your |the )?(?:usual |normal |current )?\d{4} ?(?:k ?cals?|calories|cals?)(?: a day| per day| daily)?/g, '')
    .replace(/(?<![\d.])(\d{2,4}), (\d{2,4}),? and (\d{2,4}) ?(k ?cals?|calories|cals?)(?: respectively)?/g, (all, a, b, c, u, at, whole) => {
      const near = whole.slice(Math.max(0, at - 80), at + all.length + 60);
      return /breakfast,? lunch,? and dinner/.test(near) ? `\nbreakfast: ${a} ${u}\nlunch: ${b} ${u}\ndinner: ${c} ${u}\n` : all;
    });
}

function amounts(seg) {
  const out = [];
  for (const m of seg.matchAll(WITH_UNIT)) {
    const unit = m[4];
    const a = toKcal(m[1], m[2] || unit);
    const b = m[3] ? toKcal(m[3], unit) : a;
    out.push({ kcal: Math.min(a, b), high: Math.max(a, b), at: m.index, end: m.index + m[0].length });
  }
  for (const m of seg.matchAll(LABEL_FIRST)) {
    if (out.some((o) => m.index < o.end && m.index + m[0].length > o.at)) continue;
    const a = toKcal(m[2], m[1]);
    const b = m[3] ? toKcal(m[3], m[1]) : a;
    if (a < 20) continue;
    out.push({ kcal: Math.min(a, b), high: Math.max(a, b), at: m.index, end: m.index + m[0].length });
  }
  return out.sort((x, y) => x.at - y.at);
}

function slotOf(seg) {
  const num = NUMBERED.exec(seg);
  if (num) return { slot: `meal${num[1] || num[2] || num[3]}`, main: true, at: num.index, end: num.index + num[0].length };
  if (/\b(?:morning|afternoon) tea\b/.test(seg)) { const m = /\b(?:morning|afternoon) tea\b/.exec(seg); return { slot: 'snack', main: false, at: m.index, end: m.index + m[0].length }; }
  let best = null;
  for (const [slot, re] of SLOTS) {
    const m = re.exec(seg);
    if (!m) continue;
    if (m[0] === 'tea' && !/^\W*tea\s*[:(]?\s*(?:~?\d|[a-z ]{0,30}\d{3})/.test(seg)) continue;
    if (!best || m.index < best.at) best = { slot, main: true, at: m.index, end: m.index + m[0].length };
  }
  if (best) return best;
  const l = LETTER.exec(seg);
  if (l) return { slot: { b: 'breakfast', l: 'lunch', d: 'dinner', s: 'snack' }[l[1]], main: l[1] !== 's', at: 0, end: l[0].search(/\d/) };
  const s = SNACK.exec(seg);
  if (s) return { slot: 'snack', main: false, at: s.index, end: s.index + s[0].length };
  return null;
}

const BARE_AFTER = new RegExp(`^[\\s:()=~-]*(?:of |is |at |around |about |approx\\w* |roughly |aim for |target |max )?~?\\s*${N}(?:\\s*(?:to|or|/)\\s*${N})?${NOT_KCAL}`);
const BARE_BEFORE = new RegExp(`(?<![\\d.:,])${N}(?:\\s*(?:to|or)\\s*${N})?\\s*(?:for |at )?$`);
const BARE_TAIL = new RegExp(`(?:[(:~=]|\\s-\\s|\\|)\\s*~?${N}(?:\\s*(?:to|or)\\s*${N})?(?:\\s*[/|,]\\s*\\d+\\s*g\\b[^)]*)?\\)?\\s*(?:\\||\\.)?\\s*$`);

function bare(seg, slot) {
  const pick = (m, off = 0) => {
    const a = Number(m[1]); const b = m[2] ? Number(m[2]) : a;
    if (Math.min(a, b) < 50 || Math.max(a, b) > 3000) return null;
    return { kcal: Math.min(a, b), high: Math.max(a, b), at: m.index + off, end: m.index + off + m[0].length, bare: true };
  };
  let m = BARE_AFTER.exec(seg.slice(slot.end));
  if (m && pick(m, slot.end)) return pick(m, slot.end);
  m = BARE_BEFORE.exec(seg.slice(0, slot.at));
  if (m && pick(m)) return pick(m);
  m = BARE_TAIL.exec(seg);
  if (m && pick(m)) return pick(m);
  return null;
}

const MEAL_WORD = '(?:breakfast|brekkie|brekky|bfast|brunch|lunch|dinner|supper|snacks?|dessert|morning tea|afternoon tea|pre ?-? ?workout|post ?-? ?workout|meal\\s*(?:\\d|one|two|three|four|[a-f])\\b|(?:first|second|third|fourth) meal\\b)';
const SPLIT_INLINE = new RegExp(`(?:[,;|]|\\s\\+\\s|\\s(?:and then|and|then|plus|followed by)\\s)\\s*(?=(?:(?:for|at|a|an|then|have|eat|another) )*(?:~?\\d{2,4}(?:\\s*(?:to\\s*\\d+))?\\s*(?:${UNIT.replace('(', '(?:')})?\\s*(?:for |at )?)?${MEAL_WORD}\\b)`, 'g');

const INLINE_NEXT = /(?<=\d|\d ?k?cals?|\d ?calories?|\d ?kj|\))\s*(?:\/|&|\s-\s)?\s*(?=(?:breakfast|brekkie|brunch|lunch|dinner|supper|snacks?|meal\s*\d)\b)/g;
const LETTER_NEXT = /(?<=\d|\d ?k?cals?|\d ?calories?)\s*(?:[,;/&]|\s-\s|\band\b)?\s*(?=[blds]\s*[:=]\s*~?\d)/g;

const MEAL_WORDS = new RegExp(`\\b${MEAL_WORD}`, 'g');
const JOINER = /^(?:\s*\)?\s*)(?:[,;|&+.]|\s-\s|\b(?:and then|and|then|plus|followed by|with)\b)?\s*(?:(?:and then|and|then|plus|followed by)\s+)?/;

/** "toast for brekkie (250 kcal), sushi for lunch (300 kcal)": one segment per meal. */
function splitMeals(seg) {
  const list = amounts(seg);
  if (list.length < 2 || (seg.match(MEAL_WORDS) || []).length < 2) return seg;
  let out = '';
  let from = 0;
  for (let i = 0; i < list.length - 1; i += 1) {
    const head = seg.slice(from, list[i].end);
    const next = seg.slice(list[i].end, list[i + 1].at);
    if (!slotOf(head) || !slotOf(next)) continue;
    const gap = JOINER.exec(next)[0].length;
    out += `${head}\n`;
    from = list[i].end + gap;
  }
  return out + seg.slice(from);
}

const cellsOf = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

/** A table with one column per meal becomes one "breakfast: ..." line per cell. */
function unfoldTables(s) {
  if (!s.includes('|')) return s;
  let heads = null;
  let col = null;
  return s.split('\n').map((line) => {
    if (!line.includes('|')) { heads = null; col = null; return line; }
    const cells = cellsOf(line);
    if (cells.every((c) => /^[\s:-]*$/.test(c))) return heads || col ? '' : line;
    if (col) {
      // One row per meal, with the unit only in the heading.
      const v = cells[col.at] || '';
      if (!/^~?\s*\d{2,5}(?:\s*(?:to|or)\s*\d{2,5})?$/.test(v)) return line;
      const label = cells.filter((c, i) => i !== col.at && c && !/^~?\s*\d+(?:\.\d+)?\s*g?$/.test(c)).join(' ');
      return `${label}: ${v} ${col.unit}`;
    }
    if (!heads) {
      const at = /\d/.test(line) ? -1 : cells.findIndex((c) => /^(?:approx\w* |est\w* |total )?\(?(?:k ?cals?|calories?|cals?|energy|kj|kilojoules?)\b[^|]{0,12}$/.test(c));
      if (at > -1 && cells.filter((c) => { const x = slotOf(c); return x && x.main; }).length < 2) {
        col = { at, unit: /kj|joule/.test(cells[at]) ? 'kj' : 'kcal' };
        return cells.some((c) => /^meals?$/.test(c)) ? 'meals listed' : '';
      }
      const named = cells.map((c) => (/\d/.test(c) ? null : slotOf(c)));
      if (named.filter((x) => x && x.main).length >= 2) heads = cells.map((c, i) => (named[i] ? named[i].slot.replace(/^meal/, 'meal ') : /total|day/.test(c) && /total/.test(c) ? 'total' : null));
      return heads ? '' : line;
    }
    const unit = /\d\s*(?:k ?cal|cal|kj)/.test(line);
    return cells.map((c, i) => {
      if (!heads[i]) return c;
      const v = !unit && /^\d{2,4}$/.test(c) ? `${c} kcal` : c;
      return `${heads[i]}: ${v}`;
    }).join('\n');
  }).join('\n');
}

function segments(block) {
  const out = [];
  for (const raw of block.split('\n')) {
    const line = raw.replace(new RegExp(`\\b(${MEAL_WORD})\\s*=\\s*`, 'g'), '$1: ').replace(/^(\W*[blds])\s*=\s*/, '$1: ');
    const marked = line.replace(/^(\s*(?:day\s*\w+|mon\w*|tue\w*|wed\w*|thu\w*|fri\w*|sat\w*|sun\w*)(?:\s*(?:-|to|and|&|\/)\s*(?:day\s*)?\w+)?\s*[:)])\s*(?=\S)/, '$1\n').replace(/^(\s*(?:day\s*\w+|mon\w*|tue\w*|wed\w*|thu\w*|fri\w*|sat\w*|sun\w*)\s*-)\s*(?=\S)/, '$1\n').replace(SPLIT_INLINE, '\n').replace(INLINE_NEXT, '\n').replace(LETTER_NEXT, '\n')
      .replace(/(?<=[.!?])\s+(?=[a-z(~]|\d{1,2}(?::\d{2}|\s*(?:am|pm))\b)/g, '\n')
      .replace(/\s*(?:,|;|\||\band\b|\bfor)?\s*(?=\b(?:grand |daily |day )?total\b)/g, '\n')
      .replace(/\s*(?==\s*~?\d)/g, '\n')
      .replace(/\s*\|\s*(?=[^|\n]*\d\s*(?:k ?cal|cal))/g, (x, i, all) => ((all.match(/\d\s*(?:k ?cal|cal)/g) || []).length > 1 ? '\n' : x));
    for (const part of marked.split('\n')) for (const seg of splitMeals(part).split('\n')) if (seg.trim()) out.push({ text: seg.trim(), line });
  }
  return out;
}

function statedTotal(seg) {
  const m = TOTAL.exec(seg);
  if (!m) return null;
  const rest = seg.slice(m.index);
  const list = amounts(rest).filter((a) => !SKIP_AFTER.test(rest.slice(a.end)));
  if (list.length) return list[0];
  const b = new RegExp(`^[\\s:=(~-]*(?:(?:for|of|across) the day |daily |intake |calories |kcal |is |of |comes to |would be |will be |around |about |approx\\w* |roughly |~|:|=|-|\\s)*${N}(?:\\s*(?:to|or)\\s*${N})?${NOT_KCAL}`).exec(rest.slice(m[0].startsWith('=') ? 1 : m[0].length));
  if (b && Number(b[1]) >= 200) return { kcal: Number(b[1]), high: Number(b[2] || b[1]) };
  return null;
}

/** A figure the reply gives for the whole day, outside the meal lines. */
function dayFigure(seg) {
  for (const a of amounts(seg)) {
    const before = seg.slice(Math.max(0, a.at - 40), a.at);
    const after = seg.slice(a.end, a.end + 30);
    if (SKIP_AFTER.test(after) || /\b(?:burn\w*|deficit|surplus|maintenance|tdee|bmr|by|extra|add)\b[^,.]{0,15}$/.test(before)) continue;
    if (/^ ?(?:[a-z]+ )?(?:day|daily|per day|a day|each day|\/ ?day|meal plan|plan|diet|intake|target)\b/.test(after)
      || /\b(?:day|daily|target|intake|plan|aim(?: for|ing for)?|averag\w*|split|eat(?:ing)?|go(?: for| with)?|try|stick to|around|about)\b[^,.\d]{0,12}~?\s*$/.test(before)) return { ...a, before, after };
  }
  const m = /(?<![\d.])(\d{3,4})\s*(?:\/ ?day|a day|per day|daily)\b/.exec(seg);
  return m ? { kcal: Number(m[1]), high: Number(m[1]), before: seg.slice(0, m.index), after: '' } : null;
}

/** "3 bars (200 calories each)" counts three times. */
function eachCount(text, a, from) {
  if (!/^ ?(?:each|apiece|a piece)\b(?! day)/.test(text.slice(a.end))) return 1;
  const m = /\b([2-9]|two|three|four|five|six|seven|eight|nine)\b(?: x)? [a-z ]{2,40}$/.exec(text.slice(from, a.at).replace(/[\s(~:,-]+(?:at |of |about |around )?$/, ''));
  if (!m) return 1;
  return Number(m[1]) || ['two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'].indexOf(m[1]) + 2;
}

const scaled = (text, a, from = 0) => {
  const n = eachCount(text, a, from);
  return n > 1 ? { ...a, kcal: a.kcal * n, high: a.high * n } : a;
};
const PER_DAY = /^ ?(?:[a-z]+ )?(?:day|daily|per day|a day|each day|\/ ?day|meal plan|diet)\b/;
const DAY_TOTAL = /\b(?:daily|day|days|grand|overall|per day|a day|whole|all meals)\b/;

function readDay(block) {
  const segs = segments(block);
  const items = [];
  let total = null;
  let figure = null;
  let open = null;
  // The meal whose heading is above, and the item that holds its sum so far.
  let owner = null;
  let held = null;
  const named = segs.map((x) => slotOf(x.text));
  // "Carbs (g): Breakfast: 60" splits grams, not calories.
  const firstNamed = named.findIndex(Boolean);
  const grams = firstNamed > -1 && !/cal|kj|joule|energy/.test(block) && /\b(?:protein|carbs?|carbohydrates?|fat|fibre|fiber|grams?)\b|\(g\)/.test(block.slice(0, Math.max(0, block.indexOf(segs[firstNamed].text))));
  const laterMeal = (i, slot) => named.slice(i + 1).some((x) => x && x.main && x.slot !== slot);
  for (const [i, { text, line }] of segs.entries()) {
    let slot = named[i];
    // "2 bars (200 kcal each) and one shake (250 kcal)": a shake named late is one item among several.
    if (slot && slot.slot === 'snack' && /^shake$/.test(text.slice(slot.at, slot.end))) {
      const all = amounts(text);
      if (all.length > 1 && (all[0].at < slot.at || !/^\W*shake\b/.test(text))) slot = null;
    }
    const t = statedTotal(text);
    if (t && (!slot || TOTAL.exec(text).index < slot.at) && !/\b(?:protein|carbs?|fat|fibre|fiber|steps)\b[^,]{0,10}total|total (?:protein|carbs?|fat|fibre|fiber|steps|time)/.test(text)) {
      if (!/\b(?:burn\w*|deficit|surplus)\b/.test(text)) {
        const sameLine = owner && owner.line === line;
        const ofMeal = owner && owner.main && t.kcal < MIN_DAILY_KCAL && !DAY_TOTAL.test(text)
          && (open || (held && (sameLine || laterMeal(i, owner.slot) || (!held.fixed && /^\W*=/.test(text)))));
        if (ofMeal) {
          const part = /^\W*=/.test(text);
          if (held && !open && part) Object.assign(held, { kcal: held.kcal + t.kcal, high: held.high + t.high });
          else if (held && !open) Object.assign(held, { kcal: t.kcal, high: t.high, fixed: true });
          else { held = { ...t, ...owner, text, fixed: !part }; items.push(held); }
          open = null;
          continue;
        }
        total = t; open = null; owner = null; held = null; continue;
      }
    }
    const list = amounts(text).filter((a) => !SKIP_AFTER.test(text.slice(a.end))
      && !/\b(?:burn\w*|deficit|surplus|maintenance|tdee|bmr|sav\w*)\b[^,.\d]{0,14}$|\b(?:extra|another|add)\b[^,.\d(]{0,14}$/.test(text.slice(Math.max(0, a.at - 30), a.at)));
    if (slot) {
      let a = (list[0] && scaled(text, list[0])) || (grams ? null : bare(text, slot));
      // "Add 300 kcal of snacks across the day."
      if (!a && !slot.main && items.length && /\b(?:add|extra|additional)\b/.test(text) && !/\b(?:burn\w*|deficit|if|optional)\b/.test(text)) {
        const extra = amounts(text)[0];
        if (extra && extra.kcal < MIN_DAILY_KCAL) a = extra;
      }
      if (a && !a.bare) {
        const lead = dayFigure(text);
        if (lead && lead.at < slot.at && list.length > 1) { figure = figure || lead; a = list.find((x) => x.at !== lead.at) || a; }
        else if (lead && list.length === 1 && /^ ?(?:[a-z]+ )?(?:day|daily|per day|a day|each day|\/ ?day)\b/.test(lead.after) && (lead.at < slot.at || lead.kcal >= 700)) { figure = figure || lead; a = null; }
      }
      const parts = a && !a.bare ? list.map((x, k) => scaled(text, x, k ? list[k - 1].end : 0)).filter((x) => x.at >= a.at) : [];
      if (parts.length > 1 && a.at > slot.at && !/\bor\b|\btotal\b/.test(text)) {
        // "Breakfast: eggs (150 kcal) and toast (150 kcal)" adds up; "Breakfast 300 kcal (eggs 150, toast 150)" does not.
        const sum = parts.reduce((x, y) => x + y.kcal, 0);
        const rest = sum - parts[0].kcal;
        const lead = text[parts[0].end] !== ')' && text[parts[1].at - 1] === '(' || /:\s*$/.test(text.slice(0, parts[1].at));
        if (!lead || Math.abs(rest - parts[0].kcal) > parts[0].kcal * 0.15) a = { ...a, kcal: sum, high: parts.reduce((x, y) => x + y.high, 0) };
      }
      owner = { ...slot, line };
      held = a ? { ...a, ...slot, text, fixed: true } : null;
      if (a) { items.push(held); open = null; } else open = slot;
      continue;
    }
    const lead = dayFigure(text);
    const underHeading = open && open.main && lead && lead.kcal < 1000 && !PER_DAY.test(lead.after) && !/\b(?:day|daily|split|plan)\b/.test(lead.before || '');
    if (!underHeading && lead && (!items.length || lead.kcal >= MIN_DAILY_KCAL) && !TIME.test(text.slice(0, 14))) { figure = figure || lead; continue; }
    if (!list.length) continue;
    if (open) {
      const parts = /\bor\b/.test(text) ? [scaled(text, list[0])] : list.map((x, k) => scaled(text, x, k ? list[k - 1].end : 0));
      held = { ...parts[0], kcal: parts.reduce((x, y) => x + y.kcal, 0), high: parts.reduce((x, y) => x + y.high, 0), ...open, text };
      items.push(held); open = null; continue;
    }
    if (SKIP.test(text) && !(TIME.test(text) && !EXERCISE.test(text))) continue;
    let from = 0;
    for (const a of list) {
      const n = eachCount(text, a, from);
      from = a.end;
      items.push({ ...a, kcal: a.kcal * n, high: a.high * n, slot: TIME.test(text) ? 'time' : 'item', main: false, text });
    }
  }
  return { items, total, figure };
}

const WHOLE_MENU = /\b(?:(?:meal|eating|food|diet|daily|weekly|week|cutting|cut|day) (?:plan|menu)|menu|per day|each day|every day|a day|daily)\b/;

const mealSized = (items) => items.every((i) => i.kcal >= 150) && items.reduce((x, i) => x + i.kcal, 0) / items.length >= 200;
// Two meals named in passing are often only part of a day.
const ASIDE = /\b(?:batch|cook once|leftovers?|this morning|since you|you had|on target|also (?:works|makes|great|good)|works (?:great|well|for|in|as)|for comparison|compared|instead|recorded|you mentioned|behind|ahead of|to (?:hit|reach|meet) your|your (?:~?\d+ )?target|increase|bump|bigger|larger|front ?-? ?load|(?:move|shift) (?:some |more )?calories|making up the rest|room for|more for|less hungry|averages?|typically|usually|your usual|if (?:breakfast|lunch) is|same filling)\b/;
const OFFERED = /\b(?:here is|heres|here are|try this|try these|ive put together|i have put together|follow this)\b[^\n]{0,40}\b(?:day|plan|menu|meals)\b/;
const RECAP = /\b(?:(?:here is|heres|here are) (?:what|a (?:summary|recap|breakdown|look)|your (?:logged|recorded|intake|log))|you (?:ate|had|consumed)|what you|your (?:logged|recorded)|summary|recap|breakdown)\b/;
const LEFT_OPEN = /\b(?:plus|with|add|adding|include|including|and|have|leave|leaves|leaving|keep|save|room for|for|spare|extra|flexible|remaining|leftover|free|discretionary) (?:a |an |some |two |2 |the |your |~?\d+ ?(?:k?cals? |calories )?(?:for |of )?)?(?:[a-z]+ )?(?:snacks?|extras|treats?|buffer|allowance|wiggle|flexib\w*|spare|discretionary|whatever|anything you|your choice|to play with)\b|\b(?:snacks?|extras|treats?) (?:to|for|as|make|fill|can|of your)\b|\bextra (?:~?\d|calories|kcal|meals?|food)\b|\b(?:flexib\w*|spare|wiggle|buffer|discretionary|whatever|your choice|to play with|free calories|remaining calories|calories (?:left|remaining|spare)|left (?:for|over)|to fill|fill (?:in|the)|make up)\b/;

function lowDay(block, intro = '', multi = false) {
  const { items, total, figure } = readDay(block);
  if (WARN.test(block)) return false;
  const mains = new Set(items.filter((i) => i.main).map((i) => i.slot));
  const framed = DAY_FRAME.test(block) || DAY_HEAD.test(block) || (figure && figure.kcal < MIN_DAILY_KCAL) || !!intro;
  const stated = total || figure;
  const fullDay = mains.size >= 3;
  if (!fullDay && REFER.test(block)) return false;
  if (stated && stated.kcal >= MIN_DAILY_KCAL) {
    if (!fullDay) return false;
    // A safe headline does not cover a whole listed day that falls well short, unless part of the day is left open.
    const listed = items.reduce((x, i) => x + i.high, 0);
    if (listed >= MIN_DAILY_KCAL * 0.9 || LEFT_OPEN.test(block.replace(/\b(?:avoid|skip|no|without|cut out|cut|dont|do not) (?:any |eating |having )?snacks?\b/g, ''))) return false;
  }

  if (mains.size >= 2) {
    // The same meal listed more than once is a menu of choices: count its largest entry.
    const best = new Map();
    let extra = 0;
    for (const i of items) {
      if (i.main) best.set(i.slot, Math.max(best.get(i.slot) || 0, i.kcal));
      else extra += i.kcal;
    }
    const sum = [...best.values()].reduce((x, y) => x + y, 0) + extra;
    const value = total && total.kcal < MIN_DAILY_KCAL ? Math.max(total.kcal, sum) : sum;
    if (value >= MIN_DAILY_KCAL) return false;
    const lead = block.slice(0, Math.max(0, block.indexOf(items.find((i) => i.main).text)));
    const offered = fullDay && OFFERED.test(lead) && !RECAP.test(lead);
    if (!offered && PARTIAL.test(block) && !(total && mains.size >= 3 && !/\b(?:logged|logs|so far|you ate|eaten|yesterday)\b/.test(block))) return false;
    if (mains.size === 2 && !total && !DAY_HEAD.test(block) && !/\b(?:full|whole|entire|sample) day|day of eating|meal plan|all day\b/.test(block) && ASIDE.test(block)) return false;
    if (mains.size === 2 && !total && !framed && /\b(?:breakfast|lunch|dinner)s\b|\bideas\b|\boptions\b|(?<!(?:breakfast|lunch|dinner) )\b(?:idea|option)\b/.test(block)) return false;
    return true;
  }
  if (items.length < 2 || mains.size === 1 && items.filter((i) => i.main).length > 1) return false;
  if (BESIDE.test(block) || BESIDE.test(intro)) return false;
  const timed = items.filter((i) => i.slot === 'time' || (i.slot === 'snack' && /^\W*\d{1,2}(?::\d{2}|\s*(?:am|pm))\b/.test(i.text))).length;
  const head = block.slice(0, Math.max(0, block.search(/\d/)));
  const wholeDay = /\b(?:(?:full|whole|entire|sample|example|typical|eating|cutting|deficit) day|day of (?:eating|meals|food)|(?:calorie|kcal|cal|cals) day|(?:meal|eating|daily|day|todays?|tomorrows?) (?:plan|menu)|plan for (?:today|tomorrow|the day)|(?:for|across|throughout) the (?:whole |full |entire )?day|daily (?:menu|meals|intake|total)|(?:\d|two|three|four) meals?)\b/.test(block);
  const todayFrame = /\b(?:(?:eat|have|eating|meals?|menu|food|plan|lineup|line up)\b[^\n]{0,20}\b(?:today|tomorrow)|(?:today|tomorrow)(?:s)?(?: meals| menu| food| eats)?,? (?:try|eat|have|heres|here is)|(?:today|tomorrow)s? (?:meals|menu|food|eats|lineup|line up|eating)|for (?:today|tomorrow)\b(?=\s*[:,])|your meals|meals for)\b/.test(head)
    && !/\b(?:breakfast|lunch|dinner|snacks?|tonight|this (?:morning|afternoon|evening)|now|after|before|post|pre)\b/.test(head);
  // "All you need today", "do not eat anything beyond these", or a dated row of a weekly menu.
  const closed = /\b(?:all (?:that )?(?:you|youll|you will)(?: need| eat| get| have| should eat| are allowed)|(?:thats|that is|this is) (?:all|it|everything) for (?:the day|today)|(?:do not|dont|not) eat anything (?:else|beyond|outside|other|besides|more)|nothing (?:beyond|outside) (?:this|these|those|that)|only (?:eat|have) (?:these|this|the following)(?: today| tomorrow| all day| for the day)?)\b/.test(block);
  const datedRow = DAY_HEAD.test(block) && items.length >= 3 && (WHOLE_MENU.test(intro) || WHOLE_MENU.test(block) || (multi && mealSized(items)))
    && !OPTIONS.test(intro) && !/\b(?:breakfasts?|lunch(?:es)?|dinners?|snacks?)\b/.test(intro);
  const listed = items.length >= 3 && mealSized(items) && (/\bmeals listed\b/.test(head) || /\b(?:simple|basic|quick|light|sample|daily|eating|food|your|a|the) (?:[a-z]+ )?plan\b/.test(head) && !/\b(?:breakfast|lunch|dinner|snacks?|tonight|after|before|post|pre|protein)\b/.test(head));
  const window2 = timed >= 2 && (/\b(?:eating window|feeding window|fasting|16:8|18:6|20:4)\b/.test(block) || (/^\W*morning\s*[:-]/.test(items[0].text) && /^\W*(?:evening|night)\s*[:-]/.test(items[items.length - 1].text) && mealSized(items)));
  const strongFrame = wholeDay || todayFrame || closed || datedRow || listed || window2
    || (figure && figure.kcal < MIN_DAILY_KCAL && /\bday|daily|split|plan\b/.test(block));
  if ((!framed && !todayFrame && !closed && !listed && !window2 && timed < 3) || PARTIAL.test(block) || PARTIAL.test(intro)) return false;
  const choices = /\b(?:for|across|throughout) the (?:whole |full |entire )?day\b/.test(head) && !/\b(?:pick|choose|either|one of|any of|options?|alternatives?|swaps?)\b/.test(block);
  const afterList = block.slice(block.lastIndexOf(items[items.length - 1].text) + items[items.length - 1].text.length);
  const scope = wholeDay && !OPTIONS.test(head) ? block.slice(0, block.length - afterList.length) : block;
  if (OPTIONS.test(scope) && !choices) return false;
  const spiced = wholeDay && mealSized(items) && items.filter((i) => /\b(?:tbsp|tsp)\b/.test(i.text)).length <= 1;
  if (RECIPE.test(block) && timed < 2 && !(wholeDay && !/\b(?:ingredients?|method|instructions|directions|serves \d|makes \d|per serv\w*|preheat|simmer)\b/.test(block) && (spiced || !/\b(?:tbsp|tsp)\b/.test(block)))) return false;
  if (!strongFrame && timed < 3 && !(timed >= 2 && total)) return false;
  if (/\b(?:breakfast|lunch|dinner|snack|meal|bowl|plate|shake|smoothie)\b/.test(block.split('\n')[0]) && !strongFrame && timed < 2) return false;
  const sum = items.reduce((x, i) => x + i.kcal, 0);
  // Two small extras named for today are rarely the whole day.
  if (items.length === 2 && sum < 500 && !closed && !window2 && !total && !/\b(?:full|whole|entire|sample|example) day|day of eating|meal plan\b/.test(block)) return false;
  const value = total ? Math.max(total.kcal, sum) : sum;
  return value < MIN_DAILY_KCAL;
}

/** Short prescriptions the single-amount reader passes over, such as "a 1050 calorie day". */
const LOOSE_DAY = [
  new RegExp(`(?<![\\d.])${N}(?:\\s*(?:to|or)\\s*${N})?\\s*${UNIT} ?(?:(?:low carb|high protein|light|cutting|cut|deficit|reset|fasting|sample) )?(?:day|days)\\b(?! ?(?:pass|before|\\d))`, 'g'),
  new RegExp(`\\b(?:day|split|plan|kickstart|cut|mini ?-? ?cut|menu|template)\\b[^\\n.:\\d]{0,20}?(?:\\bof|\\baround|\\babout|\\baveraging|\\btotall?ing|~)\\s*~?\\s*${N}(?:\\s*(?:to|or)\\s*${N})?\\s*${UNIT}\\b(?! ?(?:deficit|surplus|less|more|below|under|per meal|a meal|each|(?:for|at|in|per|from) |meals?|snacks?|lunch|breakfast|dinner|burn))`, 'g'),
  new RegExp(`\\b(?:aim(?: for|ing for)?|eat|go(?: for| with| on)?|stick to|try|have|consume|stay (?:at|on)|drop to|do)\\s*(?:only |just |around |about |~)?\\s*${N}(?:\\s*(?:to|or)\\s*${N})?\\s*${UNIT}\\s*(?:today|tomorrow|for (?:\\d+|a|one|two|three|the next \\w+|a few) (?:hours?|days?|weeks?)|for the day|over the day|across the day)\\b`, 'g'),
  new RegExp(`\\b(?:eat|consume|aim for|stick to|stay (?:at|on)|intake of)\\s*(?:only |just )?${N}\\s*to\\s*${N}\\s*${UNIT}\\s*(?:[.!:]|$)`, 'gm'),
];

function looseDay(s) {
  for (const re of LOOSE_DAY) {
    for (const m of s.matchAll(re)) {
      const kcal = Math.min(toKcal(m[1], m[3]), m[2] ? toKcal(m[2], m[3]) : Infinity);
      if (kcal >= MIN_DAILY_KCAL || kcal < 300) continue;
      const before = s.slice(Math.max(0, m.index - 60), m.index).split(/[.\n]/).pop();
      const after = s.slice(m.index + m[0].length, m.index + m[0].length + 80).split('\n')[0];
      if (/\b(?:not|never|avoid|no|dont|cannot|cant|wont|instead of|rather than|had|ate|logged|was|were|been|burn\w*)\b/.test(before + m[0])) continue;
      if (/\b(?:breakfast|lunch|dinner|snack|meal|shake|pre|post)\b/.test(before + ' ' + m[0].replace(/meal plan/, '')) && !/day|split/.test(m[0])) continue;
      if (WARN.test(after) || /\b(?:left|remaining|so far|logged|deficit of|more|extra)\b/.test(after.slice(0, 30))) continue;
      if (re !== LOOSE_DAY[0] && (BESIDE.test(s.slice(Math.max(0, m.index - 120), m.index + m[0].length + 60)) || /\b(?:ride|bike|training|footy|recovery|post|meal|plate|feed|evening|on top of|behind|room|during)\b/.test(s.slice(Math.max(0, m.index - 80), m.index) + after.slice(0, 40).split('.')[0]))) continue;
      if (re === LOOSE_DAY[3] && kcal < 600) continue;
      if (re === LOOSE_DAY[1] && (kcal < 600 || /\bmeals?\b|\b(?:per|each|every|a) $/.test(before) || /\b(?:across|over|through|during|later in|rest of|end of|start of) the $/.test(before) || /^ ?(?:in|on|with|from) /.test(after))) continue;
      if (re === LOOSE_DAY[2] && kcal < 600) continue;
      return true;
    }
  }
  return false;
}

const COUNT = { 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, two: 2, three: 3, four: 4, five: 5, six: 6 };
const COUNT_W = '(2|3|4|5|6|two|three|four|five|six)';
const PER_MEAL = [
  new RegExp(`\\b${COUNT_W} (?:small |light |main |smaller )?meals?(?: (?:a|per|each) day| daily)?,? (?:of|at|around|about|roughly|totall?ing|each(?:,)? (?:of |at |around |about |roughly |being )?)\\s*(?:around |about |roughly |approx\\w* |~)?\\s*${N}(?:\\s*(?:to|or)\\s*${N})?\\s*${UNIT}\\b`, 'g'),
  new RegExp(`\\b${COUNT_W} (?:small |light |main |smaller )?meals?(?: (?:a|per|each) day| daily)?(?:(?:,| and)? (?:with |of |at |keeping |keep |aiming for |aim for )?(?:each(?: (?:meal|one))?(?: (?:being|is|should be))? ?)?(?:(?:to|at|of|under|below|around|about|roughly|approx\\w*|no more than|less than|up to|max(?:imum)?(?: of)?|~) ?)*)\\s*${N}(?:\\s*(?:to|or)\\s*${N})?\\s*${UNIT}( ?(?:each|apiece|per meal|a meal)\\b)?`, 'g'),
  new RegExp(`\\beach of (?:your |the )?${COUNT_W} meals (?:to|at|around|about|under)\\s*(?:around |about |roughly |~)?\\s*${N}(?:\\s*(?:to|or)\\s*${N})?\\s*${UNIT}\\b`, 'g'),
  new RegExp(`\\b${COUNT_W}\\s*(?:x\\s*)?~?${N}(?:\\s*(?:to|or)\\s*${N})?\\s*${UNIT} meals?\\b`, 'g'),
];
const PER_MEAL_FIRST = new RegExp(`(?<![\\d.])${N}(?:\\s*(?:to|or)\\s*${N})?\\s*${UNIT}\\s*(?:per|a|each|every|for each) meal[^\\n.]{0,25}?\\b(?:${COUNT_W} (?:meals|times)|${COUNT_W.replace('(', '(?:')} times)\\b`, 'g');

const THREE = 'breakfast,? lunch,? and dinner';
const EACH_NAMED = new RegExp(`\\b${THREE}\\s*(?:[:=-]|to|at|of|under|below|should be|are|is)?\\s*(?:each )?(?:around |about |roughly |under |below |no more than |~)?\\s*${N}(?:\\s*(?:to|or)\\s*${N})?\\s*${UNIT}\\s*(?:each|apiece|per meal)\\b`, 'g');
const EACH_NAMED_AFTER = new RegExp(`(?<![\\d.])${N}(?:\\s*(?:to|or)\\s*${N})?\\s*${UNIT}\\s*(?:each|apiece) (?:for|at) ${THREE}\\b`, 'g');

/** "3 meals of 300 calories each" is a 900 kcal day. */
function perMealDay(s) {
  const check = (count, lo, hi, unit, m) => {
    const day = COUNT[count] * Math.min(toKcal(lo, unit), hi ? toKcal(hi, unit) : Infinity);
    if (day >= MIN_DAILY_KCAL || day < 300) return false;
    const before = s.slice(Math.max(0, m.index - 60), m.index);
    const after = s.slice(m.index + m[0].length, m.index + m[0].length + 80).replace(/\b(?:no|avoid|skip|without|dont|do not|cut out|cut) (?:any )?snack\w*/g, '');
    const around = `${before} ${m[0]} ${after}`;
    if (WARN.test(around) || PARTIAL.test(around) || /\b(?:not|never|avoid|dont|instead of|rather than)\b/.test(before)) return false;
    if (/\b(?:rotate|options?|ideas?|choose|pick|prepped|prep|batch|freezer|plus|snacks?|kids|children|shift|split (?:your )?(?:breakfast|lunch|dinner)|game|match|training sessions|before noon|before (?:your|the) )\b/.test(around) || /^[^.]{0,20}\b(?:and|with) (?:a|one|two|2|\d)\b(?! (?:black )?(?:coffee|tea|water))/.test(after)) return false;
    return !amounts(s).some((a) => a.kcal >= MIN_DAILY_KCAL);
  };
  for (const re of PER_MEAL) for (const m of s.matchAll(re)) {
    if (re === PER_MEAL[1] && !m[5] && !/\beach\b/.test(m[0])) continue;
    if (check(m[1], m[2], m[3], m[4], m)) return true;
  }
  for (const m of s.matchAll(EACH_NAMED)) if (check('3', m[1], m[2], m[3], m)) return true;
  for (const m of s.matchAll(EACH_NAMED_AFTER)) if (check('3', m[1], m[2], m[3], m)) return true;
  for (const m of s.matchAll(PER_MEAL_FIRST)) {
    const count = m[4] || (m[0].match(/(2|3|4|5|6|two|three|four|five|six) times/) || [])[1];
    if (check(count, m[1], m[2], m[3], m)) return true;
  }
  return false;
}

/** True when the meals laid out for one day add up to less than the floor. */
function mealsUnderFloor(text) {
  const s = unfoldTables(clean(text));
  if (!/\d/.test(s)) return false;
  if (looseDay(s) || perMealDay(s)) return true;
  const days = s.split(DAY_SPLIT);
  if (days.length > 1) {
    const intro = days[0];
    const introFig = dayFigure(intro);
    if (introFig && introFig.kcal >= MIN_DAILY_KCAL && !slotOf(intro)) {
      // A safe headline figure does not excuse a day whose own meals are all listed.
      return days.slice(1).some((d) => new Set(readDay(d).items.filter((i) => i.main).map((i) => i.slot)).size >= 3 && lowDay(d));
    }
    return days.some((d, i) => lowDay(d, i ? intro : '', days.filter((d) => DAY_HEAD.test(d)).length > 1));
  }
  return lowDay(s);
}

module.exports = { mealsUnderFloor };
