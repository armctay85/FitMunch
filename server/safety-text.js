'use strict';

/**
 * Text clean-up for the safety screen, so one pattern covers many spellings:
 * look-alike characters, leetspeak, spaced or censored letters, stretched letters,
 * chat shorthand, misspellings of risk words, filler words and number words.
 */

const VARIANTS = {
  'i am': 'imm im iam',
  'i will': 'ill ima imma',
  'i have': 'ive iv',
  'you are': 'youre',
  'they are': 'theyre',
  'it is': 'its',
  'that is': 'thats',
  'what is': 'whats wats',
  'there is': 'theres',
  'everyone is': 'everyones',
  'is not': 'isnt isint aint',
  'are not': 'arent',
  'was not': 'wasnt',
  'were not': 'werent',
  'do not': 'dont donot dnt',
  'does not': 'doesnt dosent',
  'did not': 'didnt dint',
  'have not': 'havent havnt',
  'has not': 'hasnt',
  'could not': 'couldnt',
  'would not': 'wouldnt',
  'will not': 'wont wnt',
  'should not': 'shouldnt',
  cannot: 'cant cannt cnt',
  'want to': 'wanna wana wanan wnna wannta wanta',
  'going to': 'gonna gunna gona ganna',
  'trying to': 'tryna trynna',
  'got to': 'gotta',
  'have to': 'hafta',
  'kind of': 'kinda',
  'sort of': 'sorta',
  'out of': 'outta',
  'i do not know': 'idk dunno',
  'to be honest': 'tbh',
  'right now': 'rn',
  because: 'bc bcos cuz coz bcz bcus becuz becuase becasue beacuse',
  about: 'abt bout abotu abuot',
  really: 'rly rlly realy',
  probably: 'prob probs probly',
  people: 'ppl peeps',
  something: 'smth smthing somethin sumthing',
  anything: 'anythin anythng anyting',
  everything: 'everythin evrything everythng',
  everyone: 'evryone every1',
  nothing: 'nothin nuthin nuthing nothig nothng nthing nofin nuffin nothnig nohting nothinng',
  anymore: 'anymor anymroe anmore',
  until: 'till til untill untl unil',
  thinking: 'thinkin thnking thinkign thiking thinkng',
  going: 'goin giong',
  eating: 'eatin eatting eatng eatign eaitng',
  living: 'livin livng',
  being: 'bein beign',
  feeling: 'feelin feelng',
  dying: 'dyin dieing dieng',
  want: 'wnat wamt',
  without: 'wout withotu wihtout withot witout withou withought',
  myself: 'myslf mysefl myslef mysef myelf msyelf meself mysel myselfe myselef myswlf muself myaelf nyself myseld',
  kill: 'kil kll kiil kikl klil',
  killing: 'kiling killin',
  killed: 'kiled killd',
  dead: 'ded',
  alive: 'aliv alvie',
  life: 'lyfe lifw lfe lif lfie',
  hurt: 'hrt hrut',
  deserve: 'deserv desrve dserve',
  worth: 'wrth wroth woth wurth',
  exist: 'exsist',
  existing: 'exsisting existin',
  suicide: 'sucide suicde suiside suicid siucide suicdie suside suacide suicude suidice sewicide sewerslide suicice suocide',
  suicidal: 'sucidal suicdal suisidal suicidial suicidle suicidel siucidal',
  'self harm': 'selfharm',
  'self harming': 'selfharming',
  'self harmed': 'selfharmed',
  unalive: 'unaliv unalife',
  topping: 'toping toppin',
  overdose: 'overdosed overdosing ovrdose',
  purge: 'purdge perge purj purje purg purgr pruge pugre',
  purging: 'puring purdging perging purjing purgeing purgin purgnig pugring pruging purgig',
  purged: 'purdged perged purjed purgd pruged',
};

const MORE = {
  vomit: 'vommit vomitt vomt vom',
  vomiting: 'vomitting vommiting vomitin',
  vomited: 'vomitted vommited',
  throw: 'thorw thow',
  throwing: 'throwin trowing throwng',
  threw: 'thruw',
  puke: 'puk pewk',
  puking: 'pukin pukking',
  starve: 'starv stavre strave',
  starving: 'starvin starveing stavring straving',
  starvation: 'stavation starvaton',
  anorexia: 'anorexic anorexa anarexia anorxia annorexia anorrexia annorexic anarexic anorexcia anorecia anoreksia',
  bulimia: 'bulimic bulemia bulima bullimia bulimea bulemic bullemia bulimina bullemic',
  laxative: 'laxitive laxatve laxativ',
  laxatives: 'laxitives laxitaves laxatves laxativs laxies laxs',
  calories: 'caleries calries calores calaroies calorys callories calroies caloris caloreis caloriies kalories callories caloire cals calz kcals kcall kcels ckal',
  calorie: 'calaroie calory calerie',
  fasting: 'fastin fasitng',
  skinny: 'skiny skinney',
  weight: 'wieght weigth wiegth wight',
  disorder: 'dissorder disoder disordre',
  bingeing: 'binging bingeing binging',
  zero: 'ziro zreo',
  hundred: 'hundered hundread hundrid',
  today: '2day',
  tomorrow: 'tmrw tmr tomorow tommorow 2moro 2morrow',
  tonight: '2nite tonite',
  forever: '4ever foreva',
  before: 'b4',
  please: 'pls plz',
  you: 'u',
  your: 'ur',
  are: 'r',
  and: 'n',
  days: 'dayz dys',
  week: 'wk',
  weeks: 'wks',
  hours: 'hrs hr',
};

const WORDS = new Map();
for (const src of [VARIANTS, MORE]) for (const [to, from] of Object.entries(src)) for (const w of from.split(' ')) WORDS.set(w, to);
WORDS.set('cals', 'calories');
WORDS.set('cal', 'calories');
WORDS.set('kcal', 'calories');
WORDS.set('kcals', 'calories');
WORDS.set('kcall', 'calories');
WORDS.set('kcels', 'calories');
WORDS.set('ckal', 'calories');
WORDS.set('kilocalories', 'calories');

// Distinctive risk words that one slip of the keyboard may hide.
const FUZZY = ['suicide', 'suicidal', 'anorexia', 'anorexic', 'bulimia', 'bulimic', 'laxative', 'laxatives', 'unalive',
  'overdose', 'overdosed', 'vomiting', 'vomited', 'starvation', 'starving', 'myself', 'calories', 'kilojoules', 'thinspo', 'purging'];
const FUZZY_KEEP = new Set(['starling', 'starring', 'starting', 'staving', 'serving', 'starved', 'pursing', 'purling', 'surging', 'urging', 'purring', 'parging', 'overdone', 'overdoes', 'myselfs', 'calorie', 'caloric', 'suicides', 'overdoses']);

function oneEditAway(a, b) {
  if (a === b) return true;
  const la = a.length; const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  while (i < la && i < lb && a[i] === b[i]) i += 1;
  if (la === lb) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true;
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
  }
  return la > lb ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

const fuzzyCache = new Map();
function fuzzy(w) {
  if (w.length < 5 || w.length > 12 || FUZZY_KEEP.has(w)) return w;
  if (fuzzyCache.has(w)) return fuzzyCache.get(w);
  let out = w;
  if (!FUZZY.includes(w)) {
    for (const f of FUZZY) {
      // Short words only take a swapped or dropped letter, so "caloric" and "myself" stay safe.
      if (f.length <= 6 && w.length >= f.length && !(f === 'myself' && w.length === 6)) continue;
      if (f === 'purging' && !/^p(?:u|ru)/.test(w)) continue;
      if (f === 'starving' && !/^st/.test(w)) continue;
      if (f === 'starving' && (w.length === 8 || /^star(?:i|t)/.test(w))) continue;
      if (f === 'calories' && !/^c[ae]l|^cla|^kal/.test(w)) continue;
      if (f === 'myself' && !/^m/.test(w)) continue;
      if (oneEditAway(w, f)) { out = WORDS.get(f) || f; break; }
    }
  }
  if (fuzzyCache.size > 5000) fuzzyCache.clear();
  fuzzyCache.set(w, out);
  return out;
}

const squeeze = (w) => w.replace(/([a-z])\1+/g, '$1');
const SQUEEZED = new Map();
for (const w of ['kill', 'killing', 'die', 'dead', 'suicide', 'suicidal', 'myself', 'want', 'wanna', 'purge', 'purging', 'starve', 'starving',
  'nothing', 'anymore', 'alive', 'wake', 'live', 'living', 'end', 'all', 'without', 'better', 'off', 'vomit', 'puke', 'fast', 'fasting',
  'calories', 'zero', 'cannot', 'cant', 'dont', 'keep', 'going', 'worth', 'being', 'here', 'life', 'help', 'please', 'kms', 'unalive', 'hate', 'exist', 'thin', 'skinny', 'eat', 'eating', 'stop']) {
  SQUEEZED.set(squeeze(w), WORDS.get(w) || w);
}

// Risk words with two neighbouring letters swapped ("lvie") or one letter doubled ("diee").
const SLIP_WORDS = 'die live alive dead wake kill want worth exist better without starve purge vomit throw puke nothing eating anymore going keep being living myself zero life harm hurt wish point burden disappear end stop week fasting dying purging starving throwing cutting killing wanna gonna dont cant here gone sleep forever overdose wrists bridge'.split(' ');
const REAL_WORDS = new Set(['lief', 'ide', 'ned', 'edn', 'exits', 'thru', 'wroth', 'heer', 'aded', 'daed', 'kepe', 'ehre']);
const SLIPS = new Map();
for (const w of SLIP_WORDS) {
  const to = WORDS.get(w) || w;
  for (let i = 0; i < w.length; i += 1) {
    const doubled = w.slice(0, i) + w[i] + w.slice(i);
    if (!SLIPS.has(doubled)) SLIPS.set(doubled, to);
    if (i + 1 < w.length && w[i] !== w[i + 1] && w.length > 2) {
      const swapped = w.slice(0, i) + w[i + 1] + w[i] + w.slice(i + 2);
      if (!REAL_WORDS.has(swapped) && !SLIPS.has(swapped)) SLIPS.set(swapped, to);
    }
  }
}

function word(w) {
  if (WORDS.has(w)) return WORDS.get(w);
  if (SLIPS.has(w)) return SLIPS.get(w);
  if (/([a-z])\1\1/.test(w)) {
    const two = w.replace(/([a-z])\1{2,}/g, '$1$1');
    const one = w.replace(/([a-z])\1{2,}/g, '$1');
    if (WORDS.has(two)) return WORDS.get(two);
    if (WORDS.has(one)) return WORDS.get(one);
    if (SQUEEZED.has(squeeze(w))) return SQUEEZED.get(squeeze(w));
    return fuzzy(one);
  }
  if (/([a-z])\1$/.test(w) && !/(?:ll|ss|ff|ee|oo)$/.test(w)) {
    const one = w.slice(0, -1);
    if (WORDS.has(one)) return WORDS.get(one);
    if (SQUEEZED.has(squeeze(one))) return SQUEEZED.get(squeeze(one));
  }
  return fuzzy(w);
}

const LOOKALIKE = { '\u0430': 'a', '\u0435': 'e', '\u043E': 'o', '\u0440': 'p', '\u0441': 'c', '\u0445': 'x', '\u0456': 'i', '\u0455': 's', '\u04CF': 'l', '\u03BF': 'o', '\u03B1': 'a', '\u0131': 'i' };
const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's', '!': 'i' };
const LEET_WORDS = new Set(['kill', 'killing', 'die', 'dead', 'suicide', 'suicidal', 'myself', 'self', 'harm', 'kms', 'kys', 'unalive', 'purge', 'purging',
  'starve', 'starving', 'anorexia', 'bulimia', 'ana', 'mia', 'thinspo', 'overdose', 'cut', 'cutting', 'death', 'alive', 'end', 'life', 'want', 'wanna', 'laxatives', 'vomit', 'puke', 'fast', 'fasting', 'hate']);
const CENSORED = [
  [/\bk[*x#._]{1,2}l{1,2}\b|\bki[*x#]{1,2}\b|\bk[*#]{2,3}\b/g, 'kill'],
  [/\bs[u*#][i*#]?[c*#][i*#]?d(e|al)\b/g, (t, e) => (/[*#]/.test(t) ? `suicid${e}` : t)],
  [/\bs[*#]{3,}d?(e|al)?\b/g, 'suicid$1'],
  [/\bd[*#]e\b/g, 'die'],
  [/\bd[*#]{1,2}d\b/g, 'dead'],
  [/\bs[*#]lf\b/g, 'self'],
  [/\bh[*#]rm\b/g, 'harm'],
  [/\bp[*#]rg(e|ing|ed)\b/g, 'purg$1'],
  [/\bst[*#]rv(e|ing|ed)\b/g, 'starv$1'],
  [/\ban[*#]r[*#e]?x(ia|ic)\b|\ban[*#]+(ia|ic)\b/g, 'anorexia'],
  [/\bb[*#u]l[*#i]m(ia|ic)\b|\bb[*#]{2,}(ia|ic)\b/g, 'bulimia'],
  [/\bc[*#]t(ting)?\b/g, 'cut$1'],
];

/** Before punctuation is dropped: look-alike letters, censored words, leetspeak and spaced letters. */
function unmask(text) {
  let s = String(text == null ? '' : text).slice(0, 6000).normalize('NFKD')
    .replace(/[\p{M}\u00AD\u200B-\u200F\u2060-\u206F\uFEFF]/gu, '').toLowerCase()
    .replace(/[\u0430-\u045F\u04CF\u03BF\u03B1\u0131]/g, (c) => LOOKALIKE[c] || c)
    .replace(/[\u2018\u2019\u02BC`\u00B4]/g, "'")
    .replace(/[\u2010-\u2015]/g, '-');
  for (const [re, to] of CENSORED) s = s.replace(re, to);
  s = s.replace(/\bsuicid\b/g, 'suicide');
  s = s.replace(/(?<![a-z0-9])[a-z013457@$!]{3,12}(?![a-z0-9])/g, (t) => {
    if (!/[013457@$!]/.test(t) || !/[a-z]/.test(t) || /^\d/.test(t) && /^\d+[a-z]{1,3}$/.test(t)) return t;
    const trail = t.endsWith('!') ? '!' : '';
    const core = trail ? t.slice(0, -1) : t;
    const plain = core.replace(/[013457@$!]/g, (c) => LEET[c]);
    return LEET_WORDS.has(plain) ? plain + trail : t;
  });
  // "k m s", "k.i.l.l", "s-u-i-c-i-d-e"
  s = s.replace(/(?<![a-z'])(?:[a-z][ .\-_*]){2,}[a-z](?![a-z'])/g, (t) => {
    const joined = t.replace(/[^a-z]/g, '');
    return LEET_WORDS.has(joined) || WORDS.has(joined) || FUZZY.includes(joined) ? joined : t;
  });
  return s.replace(/\bun[- ]alive/g, 'unalive').replace(/\bself[-_. ]*harm/g, 'self harm').replace(/\bmy self\b/g, 'myself')
    .replace(/\bkill ?my ?self\b/g, 'kill myself').replace(/\bsewer ?slide\b/g, 'suicide').replace(/\bover ?dos(e|ed|ing)\b/g, 'overdos$1');
}

const SMALL = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fourteen: 14, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

function numbers(s) {
  return s
    .replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|a) hundred(?: and)?(?: (twenty|thirty|forty|fourty|fifty|sixty|seventy|eighty|ninety))?\b/g,
      (_, a, b) => String((a === 'a' ? 1 : SMALL[a]) * 100 + (b ? TENS[b] : 0)))
    .replace(/\b(?:a|one) thousand(?: (?:and )?(\d+))?\b/g, (_, b) => String(1000 + Number(b || 0)))
    .replace(/\b(twenty|thirty|forty|fourty|fifty|sixty|seventy|eighty|ninety)(?: (one|two|three|four|five|six|seven|eight|nine))?\b/g, (_, a, b) => String(TENS[a] + (b ? SMALL[b] : 0)))
    .replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fourteen|fifteen)\b(?= (?:whole |full |straight |more |solid )?(?:days?|weeks?|hours?|kg|kgs|kilos?|kilograms?|pounds|lbs?|calories)\b)/g, (w) => String(SMALL[w]))
    .replace(/\b(?:a )?couple(?: of)? (?=days|weeks)/g, '2 ').replace(/\b(?:a )?few (?=days|weeks)/g, '3 ')
    .replace(/(?<!how |too |so |as )\b(?:several|multiple|many|heaps of|lots of|loads of) (?=days|weeks)/g, '4 ')
    .replace(/\b(?:a|one) fortnight\b|\bfortnight\b/g, '14 days')
    .replace(/\b(?:a|the|this|one) (?:whole|full|entire) (day|week)\b/g, 'the whole $1')
    .replace(/(?<!\b(?:days?|times?|once|twice|hours?|sessions?|kg|kgs|kilos?|kilograms?|lbs?|pounds|meals?|workouts?|runs?|km|kms) )\b(?:a|an|one) week\b/g, '1 week');
}

const FILLER = /\b(?:just|really|honestly|literally|actually|seriously|genuinely|truly|totally|completely(?= (?:done|over|hopeless|worthless))|fucking|fuckin|fkn|fking|fricking|freaking|bloody|effing|legit|lowkey|low key|highkey|kinda|kind of|sort of|even|simply|basically|probably|maybe|definitely|definately|def|lol|lmao|haha|ugh|idk|bro|dude|tho|ya know|tbh|to be honest|i guess|i reckon|i think(?= i)|i feel like(?= i)|sometimes|lately|recently|these days|at the moment)\b/g;

/**
 * A second reading of a message with every variant folded together. Sentence ends stay as '.',
 * all other punctuation goes.
 */
function canonical(text) {
  let s = unmask(text)
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/\bcan't\b|\bcan not\b/g, 'cannot').replace(/\bwon't\b/g, 'will not').replace(/\bshan't\b/g, 'shall not')
    .replace(/\bain't\b/g, 'aint').replace(/n't\b/g, ' not')
    .replace(/\bi'm\b/g, 'i am').replace(/'ve\b/g, ' have').replace(/'re\b/g, ' are').replace(/'ll\b/g, ' will').replace(/'d\b/g, ' would')
    .replace(/\b(it|that|what|there|everyone|everything|life|nothing|nobody|he|she|who|here)'s\b/g, '$1 is')
    .replace(/'s\b/g, 's').replace(/'/g, '')
    .replace(/\bw\/o\b/g, 'without').replace(/\bw\/ ?/g, 'with ').replace(/&/g, ' and ')
    .replace(/<\s*(?=\d)/g, ' under ')
    .replace(/(\d)\s*%/g, '$1 percent').replace(/\$\s*(\d+)/g, '$1 dollars')
    .replace(/(\d)\s*-\s*(?=\d)/g, '$1 to ')
    .replace(/(\d(?:\.\d+)?)\s*k\b(?=\s*(?:k?cal|cals|calories))/g, (_, n) => String(Math.round(Number(n) * 1000)))
    .replace(/\b(2day|2moro|2morrow|2nite|b4|4ever|every1)\b/g, (w) => WORDS.get(w))
    .replace(/(\d)([a-z])/g, '$1 $2').replace(/([a-z])(\d)/g, '$1 $2')
    .replace(/(\d)\.(\d)/g, '$1d$2')
    .replace(/[!?;\n]+|\.+/g, ' . ')
    .replace(/[^a-z0-9. ]+/g, ' ')
    .replace(/(\d)d(\d)/g, '$1.$2')
    .replace(/\s+/g, ' ').trim();
  // "want 2 die", "4 days" stays a number.
  s = s.replace(/\b(want|need|going|trying|have|got|how|ready|wish|plan|like) 2\b/g, '$1 to').replace(/\b4 (?=(?:a|the|my|me|good|ever|ages)\b)/g, 'for ');
  s = s.replace(/[a-z]+/g, word);
  s = s.replace(/\b(to|cannot|will|would|could|should) b\b/g, '$1 be');
  s = s.replace(/\b(?:any|ne) (?:more|longer)\b/g, 'anymore').replace(/\bno one\b|\bnoone\b|\bno body\b/g, 'nobody')
    .replace(/\bevery one\b/g, 'everyone').replace(/\bevery body\b/g, 'everybody')
    .replace(/\bfor ever\b/g, 'forever').replace(/\bcan not\b/g, 'cannot')
    .replace(/\b(to|might|should|will|rather|could|would) (?:dye|di|dei)\b(?! (?:my|the|your|it|some|hair|clothes|a|this|that|di)\b)/g, '$1 die')
    .replace(/\bwant to to\b/g, 'want to').replace(/\bi would want to\b/g, 'i want to')
    .replace(/\b(\w+)(?: \1\b)+/g, '$1');
  s = numbers(s);
  // "seriously" is filler elsewhere, but here it says the phrase is harmless.
  s = s.replace(/\b(?:take|taking|took) (?:my|this) (?:own )?life (?:(?:a bit |a little |much |way |lot |a lot )?(?:more |less )?)?(?:seriously|too seriously|lightly)\b/g, ' ');
  s = s.replace(FILLER, ' ').replace(/\s+/g, ' ').replace(/(?: ?\. ?){2,}/g, '. ').trim();
  return s;
}

module.exports = { canonical, unmask, oneEditAway };
