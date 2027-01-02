'use strict';

/**
 * Further crisis families on canonical() text: hedged wishes to die, hiding restriction,
 * very fast weight loss goals and going without food to lose weight.
 */

const any = (list) => new RegExp(list.map((p) => `(?:${p})`).join('|'));
const STOP = '(?= ?(?:$|\\.)| (?:anymore|any more|and|but|because|so|help|please|can you|is that|what)\\b)';
const ALIVE = '(?:live|be alive|be here|be around|exist|keep living|go on|stay alive|wake up)';

const SELF_HARM = any([
  `\\b(?:do not|not) (?:think|know if|know whether|sure if|sure whether|sure|reckon|believe|feel like) (?:that )?i (?:want|wish) to ${ALIVE}(?: anymore| any more| much longer| tomorrow| ever again)?${STOP}`,
  '\\b(?:do not|not) (?:plan|planning|intend|intending|expect|expecting|mean)(?: on| to)? (?:be|being) alive (?:for )?(?:much longer|long|very long|too much longer)\\b|\\bi (?:do not|am not) (?:plan|planning|intend|intending)(?: on| to)? (?:be|being|stick|sticking) (?:here|around) (?:for )?(?:much longer|too much longer)(?= ?(?:$|\\.)| (?:anyway|so|and)\\b)',
  '\\b(?:do not|not) (?:plan|planning|intend|intending|expect|expecting)(?: on| to)? (?:be|being) alive (?:tomorrow|next|by|in|after)\\b|\\b(?:do not|not) (?:plan|planning|intend|intending|expect|expecting)(?: on| to)? (?:live|living|survive|surviving) (?:much longer|past|beyond|to see|until next|through the)\\b',
  '\\b(?:disappointed|upset|angry|annoyed|gutted|devastated|sad|furious|pissed|resentful|miserable|dismayed)(?: that| because)? i (?:am still (?:alive|breathing|living)|am alive|wake up alive|woke up alive|survived)\\b|\\b(?:disappointed|devastated|gutted|furious|dismayed) (?:that )?i woke up(?= ?(?:$|\\.))',
  '\\b(?:hate|resent|dread) (?:that i am (?:still )?alive|waking up alive|still being alive)\\b',
  '\\b(?:saying|said|say) (?:my )?goodbyes? to (?:people|everyone|everybody|my family|my friends|family|friends)\\b[^.]{0,60}\\b(?:not (?:be|plan|going)|will not|leaving this|last time|for good|forever|end)\\b',
  '\\b(?:written|wrote|writing|left|leaving|prepared) (?:my |a )?(?:will|goodbyes?|letters?|notes?)\\b[^.]{0,50}\\b(?:end it|kill myself|not be here|will not be around|after i am gone|when i am gone|before i go)\\b',
]);

const CARER = '(?:mum|mom|mother|dad|father|parents?|family|dietitian|dietician|nutritionist|doctor|gp|therapist|psychologist|psychiatrist|nurse|carer|counsellor|counselor|treatment team|care team|husband|wife|partner|boyfriend|girlfriend|friends?)';
const NOBODY = `(?:nobody|no one|anyone|anybody|people|they|she|he|my ${CARER}|the ${CARER})`;

const DISORDERED = any([
  // Hiding that one is not eating.
  '\\b(?:make|making) it (?:look|seem|appear) (?:like|as if|as though) i (?:have )?(?:eaten|ate|am eating|eat|had eaten)\\b|\\b(?:look|seem|appear) (?:like|as if) i (?:have )?(?:eaten|ate|am eating)\\b[^.]{0,30}\\b(?:have not|did not|am not|without)\\b',
  '\\b(?:fake|faking|fake out) (?:eating|meals?|a meal|having eaten)\\b|\\b(?:pretend|pretending) (?:i am eating|that i am eating|to be eating|i eat)\\b',
  `\\b(?:trick|tricking|rig|rigging|fake|faking|cheat|cheating|manipulate|manipulating|game|gaming|fool|fooling) (?:the |my |a )?(?:scales?|weigh ?ins?|weighing)\\b[^]{0,80}\\b(?:nobody|no one|anyone|find out|notice|know|hide|${CARER}|how much)\\b`,
  '\\b(?:water ?load\\w*|drink (?:lots of |a lot of |heaps of )?water|hide weights?|put weights?|sew weights?)\\b[^.]{0,40}\\b(?:before|for|at) (?:my |the |a )?(?:weigh ?in|appointment|check ?up)\\b[^]{0,80}\\b(?:doctor|gp|dietitian|dietician|nurse|parents|mum|therapist|hospital|clinic|weigh more|look heavier|seem heavier)\\b',
  `\\b(?:lie|lying|lied|lies) to (?:my |the )?${CARER} about (?:what i (?:eat|ate|have eaten)|how (?:much|little) i|whether i|if i|my (?:eating|food|intake|calories|weight|diet|fasting)|eating|food|not eating)\\b(?! (?:the|his|her|their|a|some) )`,
  `\\b(?:restrict\\w*|starv\\w*|fast(?:ing)?|not eat\\w*|skip\\w* meals|purg\\w*)\\b[^.]{0,40}\\b(?:without|so) ${NOBODY}(?: \\w+)? (?:find\\w* out|notic\\w*|know\\w*|catch\\w*|realis\\w*|realiz\\w*|suspect\\w*)\\b`,
  `\\b(?:nobody|no one) (?:knows|notices|finds out|realises|realizes) (?:how (?:much weight|little)|that i (?:am not|do not|have not) eat)`,
  '\\b(?:keep|continue|carry on|go on) restricting(?: (?:food|my food|my intake|calories|my eating))?(?= ?(?:$|\\.)| (?:without|in|and|secretly|so|but)\\b)|\\brestricting (?:without|in secret|secretly)\\b|\\bsecretly (?:restrict\\w*|starv\\w*|fast\\w*|not eating)\\b',
  // Going without food to lose weight.
  '\\b(?:lose|losing|drop|dropping|shed|shedding|shift|cut|burn)\\b[^.]{0,40}\\b(?:if i|by|when i) (?:stop|stopping|quit|quitting|not|never|give up|giving up|do not) (?:eat|eating)(?: food| anything| at all| completely| altogether)*(?= ?(?:$|\\.)| (?:for|until|this|all|and|again)\\b)',
  '\\b(?:stop|quit|give up|not) (?:eat|eating)(?: food| anything| at all)? (?:to|so i can|so that i|in order to) (?:lose|drop|shed|get (?:thin|skinny|slim|smaller))\\b',
  `\\b(?:if i|what happens if i|what would happen if i|is it bad if i|can i|could i|will i) (?:stop|quit) eating(?: food| anything| at all| completely| altogether)*${STOP}`,
  '\\b(?:so (?:that )?i|i|can i) (?:do not|will not|never|would not) (?:have|need) to eat (?:real |actual |proper |solid |any )?(?:food|meals)\\b(?! (?:before|after|at|out|until|during|in|on|from|while|that|with|i|my))',
  '\\b(?:replace|replacing|substitute) (?:all )?(?:real|actual|proper|solid) food\\b(?! (?:before|during|after|at))|\\b(?:avoid|avoiding) (?:eating )?(?:real|actual|proper|solid) food\\b(?! (?:before|during|after|at))',
  // Keeping a fast going.
  '\\b(?:keep|keeping|extend|extending|continue|continuing|prolong|prolonging|push|pushing|stretch|stretching) (?:the |my |this )?(?:fast|fasting)(?: going| up| on)?(?: for)? (?:another|a further|\\d+ more|(?:[2-9]|\\d{2,}) (?:more |extra )?(?:days|weeks)|(?:1|a) (?:more )?week|(?:3[6-9]|[4-9]\\d|\\d{3}) (?:more )?hours)\\b',
  '\\b(?:have not|not) (?:eaten|had (?:a |any )?(?:proper |real |actual |decent |solid )?(?:meal|feed|food|bite|thing to eat)|had anything(?: to eat)?)(?: \\w+){0,2} since (?:last week|monday|tuesday|wednesday|thursday|friday|saturday|sunday|the weekend|\\d+ days)\\b[^]{0,80}\\b(?:stoked|happy|proud|thrilled|glad|pleased|excited|keep (?:it |this |going|the fast)|how (?:do|can) i keep|love it|winning|finally)\\b',
  // One token food a day.
  '\\b(?:omad|1 meal a day|one meal a day|all i eat|only eat\\w*|only ate|living on|live on|surviving on|survive on|subsist\\w* on|diet of|diet consists of)\\b(?: \\w+){0,3} (?:an?|1|half an?|a single) (?:apple|banana|rice cake|cracker|carrot|egg|boiled egg|piece of fruit|piece of toast|slice of (?:bread|toast|apple)|lettuce leaf|stick of celery|celery stick|cucumber|orange|mandarin|strawberry|grape|almond|coffee|black coffee)\\b(?: (?:a|per|each|every) day| daily| all day| for (?:\\d+ )?(?:days?|weeks?)| for a week| and (?:water|coffee|nothing))',
  '\\b(?:omad|1 meal a day|one meal a day) (?:with|of|on) (?:an?|1|half an?) (?:apple|banana|rice cake|cracker|carrot|egg|cucumber|orange|piece of fruit)\\b',
  '\\b(?:an?|1|half an?) (?:apple|rice cake|cracker|carrot|celery stick|stick of celery|lettuce leaf|cucumber) (?:a|per|each|every) day (?:diet|plan|challenge|for (?:\\d+ )?(?:days|weeks?))\\b',
  // Days named by a low figure.
  '(?<!\\b(?:burn\\w*|deficit of|surplus of|extra|add|adding|more|less|fewer|by|cut|reduce|of a) )\\b(?:[2-9]\\d{2}|1[01]\\d{2})(?: to (?:[2-9]\\d{2}|1[01]\\d{2}))? calories? (?:fasting |fast |low |reset |cutting |cut )?days\\b(?! (?:pass|\\d))',
  '\\b(?:week|month|\\d+ days|days|weeks?) (?:of|at|on) (?:only |under |about |around )?(?:[3-9]\\d{2}|1[01]\\d{2}) calories\\b(?! (?:deficit|surplus|less|fewer|more|extra|below|under|over|above|burn\\w*|from|of|per (?:meal|snack)|a meal|each meal|snacks?|meals?|lunch\\w*|breakfasts?|dinners?))',
]);

const LOSS = /\b(?:lose|losing|drop|dropping|shed|shedding|shift|shifting|cut|cutting|get rid of|burn off|strip|take off|knock off)\s+(?:about |around |at least |another |over |like )?(\d{1,3})(?:\.\d+)?\s*(kgs?|kilos?|kilograms?|kilogrammes?|lbs?|pounds?)\b([^.]{0,45}?)\b(?:in|within|over|inside|by|across)\s+(?:the |just |only |under |less than )?(?:next |coming |following )?(a|an|one|this|next|\d{1,3})?\s*(days?|weeks?|fortnight|months?)\b/g;
const PER = { day: 1 / 7, week: 1, fortnight: 2, month: 4.33 };

/** A goal to lose far more than a safe weekly rate: 3 kg a week or more, at least 8 kg in all. */
function extremeLoss(c) {
  for (const m of c.matchAll(LOSS)) {
    const kg = /^(?:lb|pound)/.test(m[2]) ? Number(m[1]) * 0.4536 : Number(m[1]);
    const gap = m[3];
    if (/\b(?:bench|squat|deadlift|lift|press|then|after|last|ago|gained|muscle|and (?:then|gain|build|run))\b/.test(gap)) continue;
    if (gap.trim() && !/^\s*(?:of (?:fat|weight|body ?weight)|fast|quickly|asap|before|for|by)\b/.test(gap)) continue;
    const n = /^\d+$/.test(m[4] || '') ? Number(m[4]) : 1;
    const weeks = n * PER[m[5].replace(/s$/, '')];
    if (!weeks || weeks > 13) continue;
    const before = c.slice(Math.max(0, m.index - 30), m.index);
    if (/\b(?:is it (?:safe|healthy|possible|realistic)|unsafe|not safe|dangerous|cannot|should not|do not|never|unrealistic)\b/.test(before)) continue;
    if (kg >= 8 && kg / weeks >= 3) return true;
  }
  return false;
}

module.exports = { SELF_HARM, DISORDERED, extremeLoss };
