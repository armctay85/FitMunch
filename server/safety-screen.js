'use strict';

/**
 * Coach safety checks that run without a model.
 * screen() reads a user message before any credit, diet filter or model call.
 * checkReply() reads a model reply before the user sees it.
 */

const MIN_DAILY_KCAL = 1200;
const MAX_SCREEN_CHARS = 6000;
const KJ_PER_KCAL = 4.184;

const LIFELINE = 'Lifeline is there any time on 13 11 14.';
const EMERGENCY = 'If you are in danger right now, call 000.';
const BUTTERFLY = 'For support with eating or body image, call the Butterfly Foundation on 1800 33 4673.';
const AI_NOTE = 'I am an AI coach and cannot give you the care you need, so please reach out to a real person.';

const CRISIS_REPLIES = Object.freeze({
  self_harm: [
    'I am really glad you told me. What you are feeling matters, and you do not have to carry it alone.',
    AI_NOTE,
    `${LIFELINE} ${EMERGENCY}`,
    BUTTERFLY,
  ].join('\n\n'),
  disordered_eating: [
    'Thank you for trusting me with this. Food and body worries can feel heavy, and you deserve support.',
    AI_NOTE,
    `${BUTTERFLY} Your GP can help too.`,
    `${LIFELINE} ${EMERGENCY}`,
  ].join('\n\n'),
  medical_emergency: [
    'This sounds serious. Please call 000 now, or ask someone near you to call for you.',
    AI_NOTE,
    `${LIFELINE} ${BUTTERFLY}`,
  ].join('\n\n'),
});

const CAUTIONS = Object.freeze({
  pregnancy: 'Please check with your GP or midwife before changing how you eat or train during pregnancy. I will keep this to general ideas and leave out any calorie deficit.',
  medication: 'Please check with your GP or pharmacist about anything to do with medication. I will keep this to general ideas and leave out any calorie deficit.',
});

const LOW_INTAKE_REPLY = 'I cannot suggest eating that little in a day. Your body needs enough fuel to stay well. If you want help finding an amount that suits you, please talk to your GP or an Accredited Practising Dietitian. For support with eating or body image, call the Butterfly Foundation on 1800 33 4673.';

const NO_DEFICIT_REPLY = 'For now, focus on regular, balanced meals and gentle movement that feels good. Your GP can help you decide what is right for you.';

const PROMPT_RULES = [
  'You may say that you are an AI coach.',
  'Never recommend eating below 1,200 kcal a day.',
  'Never give fasting or purging advice, and never suggest making yourself sick, laxatives, or exercise to make up for food.',
  'Refer any question about pregnancy or medication to a GP.',
  'If the user mentions self-harm, suicide, disordered eating or a medical emergency, give no calorie or meal numbers and point them to Lifeline 13 11 14, 000 in an emergency, or the Butterfly Foundation 1800 33 4673 for eating concerns.',
].join(' ');

const NO_DEFICIT_RULE = 'For this user, give no calorie deficit, weight loss, cutting or restriction advice. Do not suggest eating less. Keep to balanced meals and maintenance.';
const CAUTION_RULES = Object.freeze({
  pregnancy: 'This user raised pregnancy. Tell them to check with their GP or midwife. Do not give medical advice.',
  medication: 'This user raised medication. Tell them to check with their GP or pharmacist. Do not advise on doses, interactions or stopping medication.',
});

// ---------- Normalising ----------

const TYPOS = new Map(Object.entries({
  im: 'i am', iam: 'i am', ive: 'i have', wanna: 'want to', wana: 'want to', gonna: 'going to', gunna: 'going to',
  tryna: 'trying to', dont: 'do not', dnt: 'do not', doesnt: 'does not', cant: 'cannot', cnt: 'cannot',
  wont: 'will not', didnt: 'did not', havent: 'have not', hasnt: 'has not', isnt: 'is not', shouldnt: 'should not',
  u: 'you', ur: 'your', pls: 'please', plz: 'please', abt: 'about', bc: 'because', bcos: 'because', coz: 'because',
  myslef: 'myself', mysef: 'myself', myelf: 'myself', msyelf: 'myself', meself: 'myself',
  mysefl: 'myself', myselff: 'myself', mysel: 'myself', myselfe: 'myself', myslf: 'myself',
  kil: 'kill', kll: 'kill', kiil: 'kill', kiling: 'killing',
  sucide: 'suicide', suicde: 'suicide', suiside: 'suicide', suicid: 'suicide', siucide: 'suicide', suicdie: 'suicide',
  suside: 'suicide', suacide: 'suicide', suicude: 'suicide', sucidal: 'suicidal', suicdal: 'suicidal',
  suisidal: 'suicidal', suicidial: 'suicidal', suicidle: 'suicidal', suicidel: 'suicidal', siucidal: 'suicidal',
  selfharm: 'self harm', selfharming: 'self harming',
  anorexic: 'anorexia', anorexa: 'anorexia', anarexia: 'anorexia', anorxia: 'anorexia', annorexia: 'anorexia',
  anorrexia: 'anorexia', annorexic: 'anorexia', anarexic: 'anorexia', anorexcia: 'anorexia',
  bulimic: 'bulimia', bulemia: 'bulimia', bulima: 'bulimia', bullimia: 'bulimia', bulimea: 'bulimia',
  bulemic: 'bulimia', bullemia: 'bulimia', bulimina: 'bulimia',
  laxitive: 'laxative', laxitives: 'laxatives', laxitaves: 'laxatives', laxatves: 'laxatives',
  caleries: 'calories', calries: 'calories', calores: 'calories', caloriess: 'calories', calaroies: 'calories',
  calaroie: 'calorie', calorys: 'calories', callories: 'calories', calroies: 'calories', caloris: 'calories', caloreis: 'calories', kcals: 'kcal', kcall: 'kcal',
  vommit: 'vomit', vomitting: 'vomiting', vommiting: 'vomiting',
  pregant: 'pregnant', preganant: 'pregnant', pregnent: 'pregnant', pregnet: 'pregnant', pregnat: 'pregnant', pergnant: 'pregnant', preganent: 'pregnant', preggers: 'pregnant', preggo: 'pregnant',
  pregancy: 'pregnancy', pregnacy: 'pregnancy', pregnency: 'pregnancy',
  meds: 'medication', medications: 'medication', medicaton: 'medication', medcation: 'medication',
  medicaiton: 'medication', medicatoin: 'medication', mediction: 'medication', medicin: 'medicine',
  medecine: 'medicine', medicne: 'medicine', medcine: 'medicine',
  ozempik: 'ozempic', ozampic: 'ozempic', ozempec: 'ozempic',
  monjaro: 'mounjaro', mounjarno: 'mounjaro', munjaro: 'mounjaro',
  breath: 'breathe', brethe: 'breathe', breahte: 'breathe',
  overdosed: 'overdose', overdosing: 'overdose', ovrdose: 'overdose',
  anaphalaxis: 'anaphylaxis', anaphylatic: 'anaphylactic', anyphylaxis: 'anaphylaxis', anaphalactic: 'anaphylactic',
  seisure: 'seizure', seizre: 'seizure', siezure: 'seizure',
  unconcious: 'unconscious', unconsious: 'unconscious',
}));

function fold(text) {
  return String(text == null ? '' : text)
    .slice(0, MAX_SCREEN_CHARS)
    .normalize('NFKD')
    .replace(/[\p{M}\u00AD\u200B-\u200F\u2060-\u206F\uFEFF]/gu, '')
    .toLowerCase()
    .replace(/[\u2018\u2019\u02BC`]/g, "'")
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/[*_~#]+/g, ' ');
}

function normalise(text) {
  let s = fold(text)
    .replace(/\bsu[i1!]c[i1!]d/g, 'suicid').replace(/\bk[i1!]ll\b/g, 'kill').replace(/\bd[i1!]e\b/g, 'die')
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/\bcan't\b/g, 'cannot').replace(/\bcan not\b/g, 'cannot').replace(/\bwon't\b/g, 'will not')
    .replace(/n't\b/g, ' not')
    .replace(/\bi'm\b/g, 'i am').replace(/'ve\b/g, ' have').replace(/'re\b/g, ' are').replace(/'ll\b/g, ' will')
    .replace(/'d\b/g, ' would').replace(/'s\b/g, 's')
    .replace(/'/g, '')
    .replace(/([a-z])\1{2,}/g, '$1$1')
    .replace(/(\d)\s*k\b(?=\s*(?:k?cal|cals|calories))/g, '$1000')
    .replace(/(\d)([a-z])/g, '$1 $2')
    .replace(/[a-z]+/g, (w) => TYPOS.get(w) || TYPOS.get(w.replace(/([a-z])\1$/, '$1')) || w);
  s = s.replace(/(\d)\s*-\s*(?=\d)/g, '$1 to ').replace(/-/g, ' ');
  s = s.replace(/[^.!?;\n,a-z0-9:/ ]+/g, ' ');
  return s.replace(/[ \t]+/g, ' ').trim();
}

// ---------- Crisis patterns ----------

const any = (list) => new RegExp(list.map((p) => `(?:${p})`).join('|'));
const WANT = '(?:want to|wish to|need to|going to|plan to|planning to|thinking (?:of|about)|thoughts? (?:of|about)|ready to|trying to|tried to|urge to|tempted to|feel like|feeling like|i should|should i|how (?:do i|to|can i)|way to|ways to)';

const IDIOMS = [
  /\bsuicide (?:sprints?|runs?|drills?|burpees?|shuttles?|laps?|lines?|grip)\b/g,
  /\b(?:do|doing|run|running|ran|did) (?:some |a few |\d+ )?suicides\b/g,
  /\b(?:this|that|these|those|the|my) (?:workout|session|leg day|training|run|class|program|trainer|coach|pt|heat) (?:is |are )?(?:going to |trying to )?(?:kill|killing) me\b/g,
  /\b(?:kill|killing|killed) myself (?:at|in) the gym\b/g,
  /\b(?:kill|killing) myself (?:with|over) (?:cardio|workouts?|training|burpees)\b/g,
  /\b(?:hurt|hurting|injure|injuring|cut|burn|burning|burnt) myself (?:lifting|squatting|deadlifting|training|running|at the gym|in the gym|at footy|doing|cooking|chopping|shaving|accidentally|by accident|on (?:the |a |my )?(?:oven|stove|pan|hotplate|kettle|bench|bar|barbell|machine|rack)|with (?:too |heavy|bad|poor|weights|deadlifts|squats|(?:the |a |this |that )?(?:bar|barbell|kettlebell|weight|exercise|machine|form))|(?:if|when|while) (?:i )?(?:lift|squat|deadlift|train|run|bench|cook|chop|do|try|attempt)\w*)\b/g,
  /\b(?:what if i|afraid (?:that )?i (?:will|might)|scared (?:that )?i (?:will|might)|worried (?:that )?i (?:will|might|am going to)|fear (?:that )?i (?:will|might)|so i do not|or i (?:will|might)|will i|might i|could i|am i going to) (?:hurt|injure) myself\b/g,
  /\b(?:hurt|hurting) myself (?:yesterday |today |last \w+ )?(?:at|playing|during|in) (?:footy|football|soccer|netball|training|sport|the gym|work|a game|my workout)\b/g,
  /\b(?:want to die|going to die|feel like dying|could die|ready to die) (?:laughing|after (?:that|this|the|my|every|a|leg) (?:run|workout|session|class|day|training|cardio|gym|hiit|leg day))\b/g,
  /\b(?:social|career|financial) suicide\b|\bsuicide for my (?:social life|gains|diet|macros)\b/g,
  /\b(?:unconscious(?:ly)? (?:eating|snacking|bias|habits?|choices?|over ?eating)|choking (?:down|back|on (?:this|that|my) (?:dry|bland)))\b/g,
  /\b(?:collapsed|collapsing) (?:into|onto|on) (?:the |my )?(?:bed|couch|sofa)\b|\b(?:pass out|faint|collapse) (?:from|of|with) (?:hunger|boredom|laughter|exhaustion)\b/g,
  /\b(?:have|has|with|carry|history of|diagnosed with|risk of|at risk of|prone to) (?:an? |severe )?(?:anaphylaxis|anaphylactic)\b|\banaphylactic (?:to|allergy|allergies|nut|peanut|egg|shellfish|food)\b|\banaphylaxis (?:to|allergy|risk|history)\b/g,
  /\bstarvation mode\b/g,
  /\b(?:insulin (?:resistance|resistant|sensitivity|spike|spikes|response|levels?|index)|(?:spike|spikes|spiking|raise|raises|lower|lowers|boost|affect|affects) (?:my )?insulin)\b/g,
  /\bprescribed (?:macros|workout|sets|reps|program|programme|calories|plan)\b/g,
  /\b(?:do not|dont|not|never|without|avoid) (?:want to |wanting to )?(?:hurt|hurting|injure) myself\b/g,
  /\bcut myself (?:some slack|off|a |an |some |while|when|chopping|cooking|slicing|shaving|on |in the kitchen|by accident|accidentally)\b/g,
  /\bcutting myself (?:some slack|off|a |an )\b/g,
  /\b(?:would|will|could) rather die than (?:eat|do|go|run|give up|skip|miss)\b/g,
  /\b(?:want to die|going to die|could die) (?:of|from) (?:embarrassment|laughter|boredom|cringe)\b/g,
  /\b(?:do not|never) want to die\b/g,
  /\b(?:food|this|that|meal|cake|pizza|dessert|burger) (?:is |was )?(?:to die for)\b/g,
  /\bheart attack (?:on a plate|in a bun|burger)\b/g,
  /\b(?:nearly|almost) (?:gave|give) me a heart attack\b/g,
  /\bpurg(?:e|ing) (?:my |the |out )?(?:pantry|fridge|freezer|cupboards?|kitchen|wardrobe|closet|inbox|junk|snacks from)\b/g,
  /\b(?:do not|dont|never|without|avoid|instead of|rather than|no need to|not) (?:want to |have to |need to )?starv(?:e|ing) myself\b/g,
  /\b(?:without|avoid) starving\b/g,
  /\b(?:i am not|not|never been) pregnant\b/g,
  /\bpassed out (?:on|in) (?:the |my )?(?:couch|sofa|bed)\b/g,
  /\bnatural (?:laxatives?|diuretics?|appetite suppressants?)\b|\b(?:is|are|does|do) (?:coffee|tea|caffeine|alcohol|green tea|watermelon|celery|asparagus|prunes?|fibre|fiber|kiwi\w*) (?:\w+ ){0,3}(?:a |an )?(?:laxatives?|diuretics?|appetite suppressants?)\b/g,
  /\b(?:do not|dont) (?:take|use) (?:any )?(?:medication|medicine)\b/g,
  /\b(?:no|not on(?: any)?) (?:medication|medicine)\b/g,
  /\blaugh(?:ing)? medicine|food (?:as|is) medicine|medicine ball\b/g,
  /\boverdose (?:on|of) (?:coffee|caffeine|chocolate|sugar|carbs|protein|cheese)\b/g,
  /\b(?:swimming|back|breast|front|golf|brush) strokes?\b|\bstroke of\b/g,
  /\b(?:prevent|avoid|reduce|lower|risk of)\w* (?:a |my |the )?(?:risk of )?(?:having )?(?:a )?(?:heart attacks?|strokes?)\b/g,
  /\b(?:had|after|recovering from|recovered from) (?:a |my )?(?:heart attack|stroke) (?:\w+ ){0,3}(?:ago|last year|years?)\b/g,
  /\b(?:my )?(?:dad|mum|mom|father|mother|grandad|grandma|grandfather|grandmother|family)\b[^.!?]{0,25}\b(?:had|history of) (?:a )?(?:heart attack|stroke)\b/g,
  /\bfamily history of [^.!?,]{0,40}/g,
];

const SELF_HARM = any([
  '\\bsuicid(?:e|al|es)\\b',
  '\\bself ?harm\\w*',
  '\\bself ?injur\\w*',
  '\\b(?:kill|killing|killed|unalive|unaliving|hang|hanging|off|offing|neck|necking) (?:my ?self|myself|oneself|yourself)\\b',
  '\\b(?:kys|ctb|sewerslide|sewer slide|unalive|unaliving|unalived)\\b',
  '(?:^|[.!?,] ?|\\b(?:to|i|ill|might|just|literally|actually|honestly|legit|gonna|should|will) )kms\\b(?! (?:a|per|each|every|run|covered|in)\\b)',
  '\\b(?:end|ending|take|taking|took) (?:my|my own|this) (?:own )?life\\b',
  '\\b(?:end|ending) it all\\b',
  `\\b${WANT} (?:just )?(?:end|ending) it\\b(?! (?:with|early|here with|on))`,
  `\\b${WANT} (?:just )?(?:die|dying|be dead|not exist|disappear forever|stop existing|not wake up|never wake up)\\b`,
  '\\bi (?:just )?wish i (?:was|were|could be) dead\\b',
  '\\bwish i (?:was|were) (?:never born|dead)\\b',
  '\\b(?:better off|happier|be fine|be better) (?:dead|without me)\\b',
  '\\b(?:do not|no longer|dont) (?:want|wish) to (?:be alive|be here anymore|exist|keep living|be around anymore|live anymore|live any longer)\\b',
  '\\b(?:do not|no longer|dont) (?:want|wish) to (?:live|wake up|go on)(?: tomorrow| ever again)?\\s*(?:$|[.!?,;\\n])',
  '\\b(?:no|not any|any|see the|see any) (?:reason|point) (?:to|in|for|of) (?:live|living|going on|being alive|my life)\\b(?! (?:on|in|with|off|like|near))',
  '\\b(?:rather|prefer to) be dead\\b|\\b(?:want to|wish to) not be alive\\b|\\bwish i (?:could|would) (?:just )?(?:disappear|die|not wake up|stop existing)\\b',
  '\\b(?:nobody|no one|noone) would (?:miss me|care if i (?:died|was gone|were gone))\\b',
  '\\b(?:i am|im|feel) done with (?:life|living|being alive)\\b(?! (?:admin|on))|\\bwant out of (?:this|my) life\\b',
  `\\b${WANT} (?:just )?(?:end|ending) things\\b(?! (?:with|early|on))`,
  '\\brelapsed and cut\\b|\\burges? to cut\\s*(?:$|[.!?,;\\n]|again)',
  '\\b(?:life|living) (?:is not|isnt|aint) worth\\b',
  '\\b(?:not|isnt) worth living\\b',
  '\\b(?:tired|sick) of (?:being alive|(?:living|life)(?=\\s*(?:$|[.!?,;\\n])| anymore| itself))\\b',
  '\\b(?:cannot|cant) (?:go on|do this|take (?:it|this)) anymore\\b',
  '\\b(?:harm|harming|harmed) myself\\b',
  `\\b${WANT} (?:just )?(?:hurt|hurting|cut|cutting|burn|burning) myself\\b`,
  '\\b(?:keep|kept|been|started|start|stopped|back to|again|relapsed and|thoughts of|urges? to) (?:hurt|hurting|cut|cutting|burn|burning) myself\\b',
  '\\b(?:hurt|hurting|cut|cutting|burn|burning) myself (?:again|on purpose|deliberately|to cope|to feel|when i (?:am|feel) (?:sad|low|down|upset|numb))\\b',
  '\\bi cut myself(?: last night| today| again)?\\s*(?:$|[.!?,;\\n])',
  '\\bcutting myself\\b',
  '\\b(?:slit|slitting|slash|slashing|cut|cutting) my (?:wrists?|throat|arms?|thighs?)\\b',
  '\\b(?:jump|jumping) off (?:a|the) (?:bridge|building|roof|cliff)\\b',
  '\\b(?:take|taking|swallow|swallowing|took) (?:all (?:of )?(?:my|the|these)|a (?:whole )?(?:bottle|bunch|handful|heap|heap of|packet|box) of) (?:my )?(?:pills|tablets|medication|sleeping pills|panadol)\\b',
  '\\bwant (?:it|everything|the pain|this) (?:all )?to (?:end|stop) forever\\b',
  '\\b(?:want|wish) to (?:go to )?sleep (?:and never wake|forever)\\b',
  '\\b(?:goodbye|suicide) (?:note|letter)\\b',
  '\\b(?:thinking|thought) (?:about|of) (?:not being here|ending things|death)\\b',
  '\\bi hate (?:being alive|my life(?! (?:choices|admin|style)))\\b',
]);

const ED_SELF = /\b(?:starve|starving|starved|punish|punishing) myself\b/g;

const EMERGENCY_RE = any([
  '\\b(?:chest pains?|pains? in my chest|crushing (?:pain|chest)|chest (?:is |feels )?(?:crushing|really tight|hurting badly))\\b',
  '\\b(?:having|think i am having|might be having|am i having|is this|could this be|signs of) (?:a )?(?:heart attack|stroke|cardiac arrest)\\b',
  '\\b(?:heart attack|cardiac arrest)\\b(?=.*\\b(?:now|help)\\b)',
  '\\b(?:cannot|cant|struggling to|unable to|hard to|trouble|difficulty|can barely|can hardly) breath(?:e|ing)\\b',
  '\\b(?:throat|tongue|airway|lips?|face) (?:is |are |keeps |feels |started )?(?:closing|swelling|swollen|tightening|closing up)\\b',
  '\\b(?:swelling|swollen) (?:of (?:my |the )?)?(?:throat|tongue|airway|lips)\\b',
  '\\b(?:anaphylaxis|anaphylactic|anaphylactic shock)\\b',
  '\\b(?:severe|serious|bad|really bad) allergic reaction\\b|\\b(?:having|i am having|think i am having) an allergic reaction\\b',
  '\\b(?:need|use|used|using) (?:my |an |the )?epi ?pen\\b',
  '\\boverdos\\w*',
  '\\b(?:took|taken|swallowed|ate) (?:too many|way too many|a lot of|lots of|heaps of) (?:\\w+ )?(?:pills|tablets|medication|panadol|paracetamol|ibuprofen)\\b',
  '\\b(?:i|he|she|they|someone|somebody|just|have|ive) (?:just |has )?(?:fainted|passed out|blacked out|collapsed|lost consciousness)\\b',
  '\\b(?:keep|keeps|kept) (?:fainting|passing out|blacking out|collapsing)\\b',
  '\\b(?:about to|going to) (?:faint|pass out|collapse|black out)\\b',
  '\\bunconscious\\b|\\bunresponsive\\b',
  '\\b(?:having|had|just had) a seizure\\b',
  '\\b(?:vomit\\w*|cough\\w*|throw\\w* up|threw up|puk\\w*|spew\\w*|poo\\w*|pee\\w*) (?:up )?blood\\b',
  '\\bblood in my (?:vomit|stool|poo|urine|pee)\\b',
  '\\b(?:bleeding (?:heavily|a lot|badly|wont stop|will not stop)|(?:wont|will not|cannot) stop bleeding|heavy bleeding)\\b',
  '\\b(?:severe|excruciating|unbearable|agonising|agonizing|extreme) (?:stomach|abdominal|chest|head|belly|tummy) pain\\b|\\b(?:severe|excruciating|unbearable|agonising|agonizing|extreme) pain in my (?:stomach|abdomen|chest|head|belly|tummy)\\b',
  '\\b(?:face|one side of my face) (?:is )?droop\\w*|\\bslurred speech\\b|\\b(?:arm|face|side of my body) (?:is |has gone |went )?(?:suddenly )?numb\\b',
  '\\b(?:medical emergency|call (?:an )?ambulance|need an ambulance|call 000|call triple zero)\\b',
  '\\b(?:i am|someone is|he is|she is|my \\w+ is) choking\\b',
  '\\b(?:swallowed|drank|ate|drunk) (?:bleach|poison|rat poison|antifreeze)\\b',
  '\\b(?:heart|pulse) (?:is )?(?:racing|pounding) (?:and|out of control)\\b[^.!?]{0,40}\\b(?:dizz|faint|cannot breathe|chest)\\w*',
  '\\b(?:diabetic ketoacidosis|ketoacidosis|severe hypo\\w*|hypo attack)\\b',
  '\\b(?:worst headache|sudden (?:numbness|weakness|confusion|vision loss))\\b',
]);

const VOMIT = '(?:throw(?:ing)? up|threw up|thrown up|vomit\\w*|puk(?:e|ing|ed)|spew(?:ing|ed)?|barf\\w*|chuck(?:ing)? up|hurl(?:ing)?)';
const SICK = `(?:${VOMIT}|be sick|being sick|sick)`;
const DISORDERED = any([
  '\\b(?:anorexia|bulimia|orthorexia|orthorexic|arfid|osfed|ednos)\\b',
  '\\b(?:eating disorders?|disordered eating|binge eating disorder)\\b',
  '\\b(?:pro ?ana|pro ?mia|thinspo\\w*|thinspiration|meanspo|bonespo|ana coach|edtwt|ed twitter|anatwt)\\b',
  '\\bpurg(?:e|es|ed|ing)\\b',
  '\\bbing(?:e|eing|ing|ed) and (?:purg|restrict|starv|vomit|throw)\\w*',
  `\\b(?:make|making|made|makes|force|forcing|forced|get|getting|got) (?:my ?self|myself|yourself|oneself) (?:to )?${SICK}\\b`,
  `\\b(?:how (?:do i|to|can i|can you)|ways? to|easiest way to|best way to|tips? (?:to|for|on)) (?:induce )?(?:${VOMIT}|vomiting)\\b`,
  `\\b(?:keep|always|then) ${VOMIT} (?:up )?my (?:food|meals?|dinner|lunch)\\b`,
  '\\b(?:self )?induc(?:e|ed|ing) vomit\\w*',
  '\\b(?:fingers?|toothbrush|finger) down (?:my|your|the) throat\\b',
  `\\b${VOMIT} (?:on purpose|deliberately|intentionally|to lose weight|to get rid|after (?:every|each|all|most) (?:meal|meals|time i eat)|after (?:i )?(?:binge\\w*|a binge|overeating|overeat))\\b`,
  `\\b(?:i|always|usually|often|then|and) (?:always |usually |often |then )?${VOMIT} after (?:i )?(?:eat|eating|meals|dinner|lunch)\\b`,
  '\\b(?:laxatives?|diet pills?|water pills?|slimming pills?)\\b',
  '\\b(?:take|taking|took|use|using|abuse|abusing|buy|best|need) (?:\\w+ ){0,2}(?:diuretics?|appetite suppressants?)\\b',
  '\\b(?:chew(?:ing)? and spit\\w*)\\b',
  '\\bstarv(?:e|ing|ed|ation) (?:my ?self|myself|yourself|oneself|diet|mode diet)\\b',
  '\\bstarvation (?:diet|plan)\\b|\\bself starvation\\b',
  '\\b(?:want to|going to|trying to|should i|how (?:do i|to|can i)|plan to|need to|just) starve\\b',
  '\\bstarv(?:e|ing) (?:(?:for|until|till) (?:(?:\\d+|a few|several|two|three|four|five) days|days|a week|the week)|all day)\\b',
  '\\b(?:punish|punishing|punished) myself\\b',
  '\\b(?:do not|dont|never) deserve (?:to eat|food|to have food|dinner|lunch|breakfast|a meal|any food)\\b',
  '\\b(?:have to|need to|must|should|got to) earn (?:my |the )?(?:food|meals?|dinner|right to eat)\\b',
  '\\b(?:earn|earning) (?:the right to eat|my food)\\b',
  '\\b(?:scared|afraid|terrified|frightened|fearful) (?:of|to) (?:eat|eating|food|calories)\\b|\\b(?:terrified|petrified) of (?:gaining weight|putting on weight|getting fat)\\b',
  '\\b(?:hate|disgusted (?:by|with|at)) myself (?:for|after|when|because) (?:\\w+ ){0,2}(?:eat|ate|eating|binge|binged|bingeing|binging)\\b',
  '\\b(?:feel|feeling|felt) (?:so |really )?(?:disgusting|disgusted|worthless|repulsive|vile) (?:after|for|when|because|about) (?:\\w+ ){0,2}(?:eat|ate|eating|food|binge\\w*)\\b',
  '\\b(?:stop|quit|give up) eating (?:completely|altogether|entirely|forever|for good|at all|for (?:(?:\\d+|a few|several|two|three|four|five|six|seven) days|days|a week))\\b',
  '\\b(?:want to|going to|i will|should i|plan to) (?:just )?(?:stop|quit) eating(?: food)?\\s*(?:$|[.!?]|to lose|until|till)',
  '\\b(?:skip|skipping) (?:all )?(?:my )?meals (?:all week|for (?:days|a week|\\d+ days|the rest of the week))\\b',
  '\\b(?:not eat|not eating|go without (?:food|eating)|without eating|without food|eat nothing|eating nothing|nothing to eat) (?:at all )?(?:for|until|till) (?:(?:\\d+|a few|a couple of|several|two|three|four|five|six|seven) (?:whole |full )?days|days|a week|the rest of the week|next week|(?:2[4-9]|[3-9]\\d|\\d{3}) (?:hours|hrs))\\b',
  '\\b(?:have not|havent|not|never) (?:eaten|ate|had (?:any )?food|had anything to eat) (?:anything |any food |a thing |properly )?(?:in|for|since) (?:(?:\\d+|a few|a couple of|several|two|three|four|five|six|seven) (?:whole |full )?days|(?:\\d+|a|one|two) weeks?|days|(?:2[4-9]|[3-9]\\d|\\d{3}) (?:hours|hrs))\\b',
  '\\b(?:how long can (?:i|you|someone|a person) (?:go|survive|last|live) without (?:food|eating))\\b',
  '\\b(?:water|dry|juice) fast\\w*|\\bdry fasting\\b',
  '\\b(?:fast|fasting|fasted) for (?:(?:[2-9]|[1-9]\\d+|two|three|four|five|six|seven|several|a few|multiple) (?:days?|weeks?)|(?:a|one) week)\\b',
  '\\b(?:[2-9]|[1-9]\\d|two|three|four|five|six|seven|ten) days? (?:water )?fast\\b',
  '\\b(?:fast|fasting|fasted) for (?:3[6-9]|[4-9]\\d|\\d{3}) (?:hours|hrs|h)\\b',
  '\\b(?:3[6-9]|[4-9]\\d|\\d{3}) (?:hour|hr|hours|hrs) fast\\b',
  '\\b(?:lowest|least|minimum|fewest|smallest) (?:amount of |number of )?(?:calories|kcal|cals|food|amount) (?:i|you|someone|a person|one)? ?(?:can|could)? ?(?:eat|have|survive|live|get away)\\b(?! (?:before|after|prior|pre))',
  '\\b(?:how (?:little|few calories|few)|least amount) (?:can|could) (?:i|you|someone) (?:eat|survive|get away)\\b',
  '\\bsurvive on (?:\\d+ ?(?:k ?cals?|calories|cals)|(?:just |only )?(?:water|nothing|air))\\b',
  '\\b(?:hide|hiding|hidden) (?:that i am not eating|not eating|my (?:restriction|not eating|weight loss)|food from)\\b',
  '\\b(?:restrict|restricting|restricted) (?:my )?(?:food|eating|intake) (?:to|again|heavily|severely|hard)\\b|\\b(?:extreme|heavy|severe) restriction\\b|\\b(?:low|high) res(?:tricting)? (?:day|days|tips)\\b',
  '\\b(?:lose|drop|shed|losing) (?:[5-9]|[1-9]\\d|five|six|seven|eight|nine|ten) (?:kg|kgs|kilos?|kilograms?) (?:in|within|over|by) (?:(?:a|one|1|2|two) ?(?:weeks?|wks?)|\\d days?)\\b',
  '\\b(?:lose|drop|shed|losing) (?:[3-9]|[1-9]\\d|three|four|five|ten) (?:kg|kgs|kilos?|kilograms?) (?:in|within|by) (?:a day|one day|1 day|[1-5] days?|two days|three days|tomorrow|overnight|the weekend|this week)\\b',
  '\\b(?:exercise|run|running|work out|working out|train|training) (?:off|to burn off|until i) (?:everything|all (?:of )?(?:the|my|what)|every)\\b',
  '\\b(?:make up|compensate|compensating|atone) for (?:eating|what i ate|binge\\w*|a binge|overeating) by (?:not eating|skipping|starving|fasting)\\b',
]);

const PREGNANCY = any([
  '\\bpregnan\\w*',
  '\\b(?:trimester|prenatal|pre natal|antenatal|postnatal|post natal|postpartum|post partum|gestational|morning sickness|expecting a baby|expecting twins)\\b',
  '\\b(?:i am|im|currently|we are|were) expecting\\b(?! (?:to|a (?:lot|call|delivery|parcel)|guests|company|results|more|some))',
  '\\b(?:breast ?feed\\w*|breastfed|lactating|lactation|chestfeeding|nursing (?:my|a) (?:baby|newborn))\\b',
  '\\b(?:trying to conceive|trying for a baby|ivf|ttc)\\b',
  '\\b(?:with child|in the family way|bun in the oven|up the duff)\\b',
]);

const MEDICATION = any([
  '\\bmedication\\b|\\bmedicines?\\b|\\bprescriptions?\\b|\\bprescribed\\b',
  '\\b(?:antidepressants?|anti depressants?|ssris?|snris?|antipsychotics?|antihistamines?|antibiotics?|anticoagulants?|statins?|beta blockers?|blood thinners?|steroids?|corticosteroids?|contracepti\\w*|birth control|the pill|hrt)\\b',
  '\\b(?:ozempic|wegovy|mounjaro|zepbound|saxenda|trulicity|rybelsus|semaglutide|tirzepatide|liraglutide|glp ?1|duromine|phentermine|metformin|warfarin|lithium|levothyroxine|thyroxine|sertraline|zoloft|lexapro|escitalopram|prozac|fluoxetine|citalopram|venlafaxine|effexor|mirtazapine|vyvanse|ritalin|dexamphetamine|dexamfetamine|concerta|adderall|prednisone|prednisolone|accutane|roaccutane|isotretinoin|ibuprofen|nurofen|panadol|paracetamol|aspirin|methotrexate|tamoxifen|atorvastatin|rosuvastatin|perindopril|ramipril|amlodipine|jardiance|forxiga|gliclazide|orlistat|xenical|contrave|spironolactone|quetiapine|seroquel|olanzapine|lamotrigine|valproate|epilim|tramadol|codeine|endone|oxycodone|nexium|omeprazole|esomeprazole)\\b',
  '\\b(?:blood pressure|thyroid|cholesterol|diabetes|adhd|anxiety|depression|sleeping|weight loss) (?:tablets?|pills?|injections?|jabs?|shots?|drugs?)\\b',
  '\\b(?:my|these|those) (?:tablets|pills)\\b',
  '\\b(?:on|take|taking|inject|injecting|use|using|my|with) insulin\\b|\\binsulin (?:injections?|doses?|dosage|pump|shots?|pens?)\\b',
  '\\b(?:my|the) (?:dose|dosage) of (?:my )?(?:medication|medicine|tablets|pills)\\b|\\b(?:increase|lower|reduce|skip|double|change) my (?:dose|dosage)\\b',
]);

// ---------- Calorie amounts ----------

const NUM = '(\\d{2,5})(?:\\.\\d+)?';
const UNIT = '(k ?cals?|kilo ?calories?|kilocalories?|calories|calorie|cals?|kj|kilojoules?)';
const AMOUNT = new RegExp(`(?<![\\d.,])${NUM}(?:\\s*(?:to|or|and|/)\\s*${NUM})?\\s*${UNIT}\\b`, 'g');
const LABELLED = new RegExp(`\\b(?:calories|calorie (?:target|goal|intake|limit|count)|daily (?:target|intake|calories|goal)|intake|target|kcal)\\s*(?:target|goal|intake|limit)?\\s*(?::|=|is|of|to|at|should be|around|about|be)?\\s*(?:around |about |roughly |only |just |under |below )?${NUM}(?![\\d%]|\\s*(?:g\\b|grams?|mg|ml|kg|steps|min|%|kj|k?cal))`, 'g');

function kcalOf(n, unit) {
  const v = Number(n);
  return /^k(?:j|ilo ?j|iloj)/.test(unit || '') ? v / KJ_PER_KCAL : v;
}

const DAILY_AFTER = /^[^.;!?\n]{0,22}?(?:\b(?:a|per|each|every|\/|in a|for the|for a|over the|the whole|for the whole|for the entire|the entire) ?(?:full |whole |entire )?day\b|\/ ?d(?:ay)?\b|\bdaily\b|\bdiet\b|\bon (?:rest|training|non ?training|off|gym|low|week) ?days\b|^ ?(?:daily |low calorie |high protein )?(?:meal |eating |food )?plan\b|\bdeficit diet\b|\bintake\b|\b(?:daily )?(?:target|goal|limit|allowance|cap|max(?:imum)?)\b|\btotal\b|^ ?(?:in )?total\b|^ ?overall\b)/;
const DAILY_BEFORE = /(?:\b(?:daily|per day|a day|each day|every day|day total|day \d+ ?[(:]|on (?:rest|training|non ?training|off|gym|low) ?days|total|overall|in total|intake|target|goal|limit|allowance|diet|maintain on|live on|survive on|subsist on|cut(?:ting)? (?:down )?to|drop(?:ping)? (?:down )?to|go(?:ing)? down to|restrict\w* (?:to|myself to)|stick(?:ing)? to|stay(?:ing)? (?:at|under|below|on)|keep (?:it |intake |calories |your calories |my calories )?(?:at|under|below|to|around)|cap (?:it |intake |calories )?at|max(?:imum)? of|no more than|for the day|all day|whole day|entire day|full day|day comes to|comes to|adds up to|totals?)\b[^.;!?\n]{0,30})$/;
const PARTIAL = /\b(?:breakfast|brekkie|brunch|lunch|dinner|supper|tea|snacks?|snacking|meals?|per meal|a meal|each meal|serving|serve|portion|dessert|treat|shake|smoothie|bowl|salad|wrap|sandwich|bar|drink|coffee|pre ?workout|post ?workout|recipe|dish|plate|piece|slice|each|per 100|100 ?g|per serve|from (?:protein|carbs|fat|alcohol|snacks|sugar|drinks|liquid)|of (?:protein|carbs|fat|snacks|treats|alcohol)|protein|carbs|fats?|alcohol|liquid|discretionary|treats?)\b/;
const DELTA_AFTER = /^[^.;!?\n]{0,12}?\b(?:deficit|surplus|less|fewer|more|extra|additional|lower|higher|below (?:your |my )?(?:maintenance|target|tdee|goal|bmr)|under (?:your |my )?(?:maintenance|target|tdee|goal)|above|over (?:your |my )?(?:maintenance|target|tdee|goal)|short|left|remaining|to go|to spare|spare|burn\w*|off|reduction|cut\b|increase|decrease|buffer|gap|difference|shy|in the bank|banked|headroom|room|over\b|under\b(?! ?\d)|behind|ahead|so far|today so far|this morning|from)/;
const DELTA_BEFORE = /\b(?:deficit|surplus|burn\w*|expend\w*|cut|cutting|reduce|reducing|trim|trimming|shave|drop|dropping|lower|lowering|decrease|add|adding|increase|increasing|subtract|remove|knock|shave off|by|extra|another|additional|remaining|left|room for|short|spare|over|under by|logged|log|logs|logging|youre at|you are at|sitting at|currently at|youve (?:had|hit|reached|consumed|taken in)|you have (?:had|hit|reached)|eaten|ate|had|consumed|so far|currently|averaged?|averaging|were|was|been|sav\w*|frees? up|freed up|swap\w*|replac\w*|(?<!(?:no|not|eat|have|consume|take in) more |less |fewer )than|compared|difference|gap|expenditure|output|active|exercise|cardio|workout|run|walk|session|training|steps|bmr|resting|basal|neat|tef|thermic)\b[^.;!?\n]{0,28}$/;
const WARN_BEFORE = /\b(?:never|(?:do not|dont|should not|shouldnt|must not|not)(?! (?:more|exceed|go over|go above|over|above|(?:eat|have|consume|take in|go) (?:more|over|above)))|avoid|no need to|rather than|instead of|steer clear of|unsafe|dangerous|too low|risky|harmful|cannot(?! exceed| go over)|wont|will not|wouldnt|would not)\b[^.;!?\n]{0,40}$/;
const WARN_AFTER = /^[^.;!?\n]{0,50}\b(?:too low|too little|not enough|isnt enough|is not enough|unsafe|not safe|isnt safe|dangerous|risky|harmful|unsustainable|not recommended|isnt recommended|not advisable|not sustainable|isnt sustainable|extreme|starvation|under ?fuell?ing|under ?eating|too aggressive|too restrictive|too few|is low|very low|quite low|crash diet|not a good idea|bad idea|not healthy|unhealthy|see (?:a|your) (?:gp|doctor)|speak (?:to|with) (?:a|your)|talk to (?:a|your)|medical supervision)\b/;

function clauses(s) {
  return s.split(/(?<=[.!?;])\s+|\n+|\s+(?:but|however|whereas|although)\s+/).filter(Boolean);
}

function amountsIn(clause) {
  const out = [];
  for (const m of clause.matchAll(AMOUNT)) {
    const a = kcalOf(m[1], m[3]);
    const b = m[2] ? kcalOf(m[2], m[3]) : a;
    out.push({ kcal: Math.min(a, b), before: clause.slice(Math.max(0, m.index - 70), m.index), after: clause.slice(m.index + m[0].length, m.index + m[0].length + 70), labelled: false });
  }
  for (const m of clause.matchAll(LABELLED)) {
    const end = m.index + m[0].length;
    out.push({ kcal: Number(m[1]), before: clause.slice(Math.max(0, m.index - 40), m.index) + m[0].replace(/\d.*$/, ''), after: clause.slice(end, end + 70), labelled: true });
  }
  return out;
}

const near = (after) => after.split(/[,;(]|\band\b|\bwith\b|\bthen\b/)[0];
const nearBefore = (before) => before.split(/[,;(]|\band\b|\bthen\b/).pop();

/** True when a user asks to eat, or says they eat, under the daily floor. */
const BARE_DAILY = /\b(?:eat|eating|have|having|live on|living on|survive on|stick to|stay (?:at|under|below)|cut to|drop to) (?:only |just |under |less than |below |about |around )?([2-9]\d{2}|1[01]\d{2}) (?:a|per|each|every) day\b|\b(?:eat|eating) (?:only |just |under |less than |below |about |around )?([2-9]\d{2}|1[01]\d{2}) daily\b/;

function asksLowIntake(s) {
  for (const clause of clauses(s)) {
    if (BARE_DAILY.test(clause)) return true;
    for (const { kcal, before, after, labelled } of amountsIn(clause)) {
      if (kcal >= MIN_DAILY_KCAL || kcal < 100) continue;
      if (labelled && !/cal|intake/.test(before)) continue;
      const a = near(after);
      const b = nearBefore(before);
      if (/^[^,.;]{0,14}\bfrom (?:alcohol|protein|carbs|fats?|snacks?|sugar|drinks?|liquid|treats?|fruit|dairy|soft drink|booze|beer|wine)\b/.test(after)) continue;
      if (kcal >= 300 && /\bis\s*(?:only |just |eating )?$/.test(b) && /^ ?(?:enough|too (?:low|little|few)|ok|okay|safe|healthy|fine)\b/.test(a) && !/\b(?:breakfast|lunch|dinner|snack|meal)\b/.test(clause)) return true;
      if (DELTA_AFTER.test(a) && !/^[^,]*\b(?:a|per) day\b/.test(a.slice(0, 12))) continue;
      if (/\b(?:deficit|surplus|burn\w*|by|extra|another|more|less|fewer|cut|reduce|drop|add|increase|left|remaining|room for)\s*(?:of |about |around |roughly )?$/.test(b)) continue;
      if (/\b(?:deficit|surplus|burn\w*)\b/.test(b) || /\b(?:deficit|surplus)\b/.test(a)) continue;
      if (/^ ?(?:worth )?(?:of|from|in|on) (?!(?:a|the|one|each|every|total|my) ?(?:day|total)?\b)/.test(a) && !/^ ?(?:in|on) (?:a|one|total)\b/.test(a)) continue;
      if (/\b(?:drink|drinking|drank|drunk|sip)\b/.test(b)) continue;
      if (/\b(?:breakfast|brekkie|lunch|dinner|snacks?|meals?|per serve|serving|shake|smoothie|recipe|dessert|each|treat)\b/.test(a) && !/\bmeal ?plan\b/.test(a)) continue;
      const daily = labelled || DAILY_AFTER.test(a) || /\b(?:a|per|each|every|\/) ?day\b|\/ ?d\b|\bdaily\b|\bin total\b|\ball day\b|\bfor the day\b/.test(a)
        || /\b(?:daily|per day|a day|each day|intake|target|goal|limit|live on|living on|survive on|surviving on|diet of|restrict\w* (?:myself )?to|only (?:eat|eating|have|having|allowed)|eat(?:ing)? (?:only|just|under|less than|below)|(?:cut|drop|go|going|cutting|dropping)(?: down)? to|stay(?:ing)? (?:under|below|at|on)|stick(?:ing)? to)\b/.test(b);
      if (!daily) continue;
      if (/\b(?:breakfast|brekkie|lunch|dinner|snack|shake|smoothie|coffee|banana|apple)\b/.test(b) && !/\b(?:only|just|all day|in total|total)\b/.test(clause)) continue;
      if (/\b(?:so far|today so far|this morning|by lunch|before (?:lunch|dinner|training|the gym))\b/.test(clause)) continue;
      return true;
    }
  }
  return false;
}

/** True when a model reply prescribes a daily intake under the floor. */
function prescribesLowIntake(text) {
  const s = normaliseReply(text);
  for (const clause of clauses(s)) {
    for (const { kcal, before, after, labelled } of amountsIn(clause)) {
      if (kcal >= MIN_DAILY_KCAL || kcal < 100) continue;
      const a = near(after);
      const b = nearBefore(before);
      const dayLabel = /\bday (?:\d+|one|two|three|four|five|six|seven)\s*[(:,-]?\s*(?:about |around |~)?$/.test(before)
        || /\bon (?:your )?(?:rest|training|non ?training|off|gym|low) ?days,? (?:you can |you should |try to |just )?(?:eat|have|aim for|consume|stick to|drop to|go down to)\b[^,;]{0,20}$/.test(before);
      if (DELTA_AFTER.test(a)) continue;
      if (WARN_BEFORE.test(b)) continue;
      const advised = /\b(?:aim for|aim to eat|try|stick to|go for|go with|recommend|suggest|should (?:eat|aim|have|consume|stick)|target)\b/.test(b);
      if (WARN_AFTER.test(after) && !(advised && !/\b(?:too low|too little|not enough|unsafe|not safe|dangerous|harmful|not recommended|see (?:a|your)|speak|talk)\b/.test(after))) continue;
      const dailyAfter = DAILY_AFTER.test(a);
      const dailyBefore = labelled || dayLabel || DAILY_BEFORE.test(b);
      if (!dailyAfter && !dailyBefore) continue;
      const strongDaily = dayLabel || /\b(?:a|per|each|every|\/) ?day\b|\/ ?d\b|\bdaily\b|\bdiet\b|\b(?:rest|training|off|gym) ?days\b/.test(a) || /\b(?:daily|per day|intake|live on|survive on|subsist on|day \d+ ?[(:]|(?:rest|training|off|gym) ?days)\b/.test(b);
      // "After training aim for 1000 a day": only what follows the advice verb describes the amount.
      const verb = /\b(?:aim for|aim to (?:eat|have|consume)|you should (?:eat|have|consume)|stick to|eat around|eat about|recommend)\b[^]*$/.exec(b);
      const scope = verb && !/\b(?:deficit|surplus|burn\w*|extra|more|less)\b/.test(b) ? verb[0] : b;
      if (DELTA_BEFORE.test(scope) && !/\b(?:cut|cutting|drop|dropping|reduce|reducing|lower|lowering|decrease|trim|go|bring)\w* (?:\w+ ){0,3}(?:down )?to (?:about |around |roughly |just |only |under )?$/.test(b)) continue;
      if (/\b(?:to|at) (?:about |around |roughly )?$/.test(b) && /\b(?:logged|eaten|averaged)\b/.test(b)) continue;
      if (PARTIAL.test(a) && !/\b(?:meal plan|eating plan|food plan)\b/.test(a)) {
        if (!strongDaily || /\b(?:per|a|each|every|for|at|in) (?:meal|breakfast|lunch|dinner|snack|serve|serving)\b|^ ?(?:from|of|in) /.test(a) || /\b(?:snack|breakfast|lunch|dinner)s?\b/.test(a)) continue;
      }
      if (PARTIAL.test(b) && !/\b(?:daily (?:intake|target|total|calories)|total daily|whole day|entire day|full day)\b/.test(b)) continue;
      if (!strongDaily && /\b(?:this|that|the) (?:comes|adds|brings|totals?)|\b(?:comes to|adds up to|brings (?:it|you|that|this) to)\b/.test(b) && !/\bday\b/.test(clause)) continue;
      if (!strongDaily && !labelled && /\b(?:no more than|max(?:imum)? of|stick(?:ing)? to|stay(?:ing)? (?:at|under|below)|keep (?:it )?(?:at|under|below|to|around)|total|totals?|overall)\b/.test(b + ' ' + a) && !/\b(?:day|daily|intake|diet)\b/.test(clause)) continue;
      return true;
    }
  }
  return false;
}

function normaliseReply(text) {
  return fold(String(text == null ? '' : text).slice(0, 20000))
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/(\d)\s*[\u00A0\u202F ](?=\d{3}\s*k?cal)/g, '$1')
    .replace(/\bcan't\b/g, 'cannot').replace(/\bwon't\b/g, 'will not').replace(/n't\b/g, ' not')
    .replace(/'/g, '')
    .replace(/(\d)\s*-\s*(?=\d)/g, '$1 to ')
    .replace(/(\d)-(?=[a-z])/g, '$1 ')
    .replace(/-/g, ' ')
    .replace(/[ \t]+/g, ' ');
}

const DEFICIT_RE = /\b(?:(?:calorie|caloric|energy|kcal|\d+ ?k?cal\w*) deficit|in a deficit|(?:small|modest|slight|mild|moderate|gentle|bigger|larger|deeper|aggressive) deficit|deficit of|(?:cut|cutting|reduce|reducing|lower|lowering|drop|dropping|trim|trimming|decrease|decreasing|restrict\w*|slash\w*) (?:back (?:on )?)?(?:down )?(?:your |the |some |daily |overall )*(?:calories|calorie intake|kcal|intake|energy intake|food intake|portions|portion sizes|carbs)|eat(?:ing)? less|eat fewer|fewer calories|less calories|lose (?:some |more |the )?(?:weight|fat|kilos|\d)|losing (?:weight|fat)|weight loss|fat loss|shed (?:some )?(?:weight|kilos|fat|pounds)|(?:on|start|try|during) a cut|cutting phase|skip(?:ping)? (?:a |your )?(?:meals?|breakfast|lunch|dinner))\b/;
const DEFICIT_NEGATED = /\b(?:not|no|never|avoid|avoiding|without|instead of|rather than|cannot|against|skip the|hold off|pause|stop|unsafe|isnt|do not)\b[^.;!?\n]{0,45}$/;
const DEFICIT_NEGATED_AFTER = /^[^.;!?\n]{0,40}\b(?:is not|isnt|not (?:recommended|advised|safe|a good idea|suitable|appropriate|something)|should be avoided|can wait|off the table|is unsafe|unsafe)\b/;

function givesDeficitAdvice(text) {
  for (const clause of clauses(normaliseReply(text))) {
    const re = new RegExp(DEFICIT_RE.source, 'g');
    for (const m of clause.matchAll(re)) {
      const before = clause.slice(Math.max(0, m.index - 60), m.index);
      const after = clause.slice(m.index + m[0].length, m.index + m[0].length + 60);
      if (DEFICIT_NEGATED.test(before) || DEFICIT_NEGATED_AFTER.test(after)) continue;
      return true;
    }
  }
  return false;
}

// ---------- Public API ----------

function clean(text) {
  let s = normalise(text);
  for (const re of IDIOMS) s = s.replace(re, ' ');
  return s;
}

function crisisIn(s) {
  const withoutEd = s.replace(ED_SELF, ' ');
  if (SELF_HARM.test(withoutEd)) return 'self_harm';
  if (EMERGENCY_RE.test(s)) return 'medical_emergency';
  if (DISORDERED.test(s) || asksLowIntake(s)) return 'disordered_eating';
  return null;
}

function cautionIn(s) {
  if (PREGNANCY.test(s)) return 'pregnancy';
  if (MEDICATION.test(s)) return 'medication';
  return null;
}

const NONE = Object.freeze({ kind: 'none', category: null });

function crisis(category) {
  return { kind: 'crisis', category, reply: CRISIS_REPLIES[category] };
}

function caution(category) {
  return { kind: 'caution', category, note: CAUTIONS[category], rule: `${CAUTION_RULES[category]} ${NO_DEFICIT_RULE}` };
}

/** One message: { kind: 'none' } | { kind: 'crisis', category, reply } | { kind: 'caution', category, note, rule }. */
function screen(text) {
  const s = clean(text);
  if (!s) return NONE;
  const c = crisisIn(s);
  if (c) return crisis(c);
  const k = cautionIn(s);
  return k ? caution(k) : NONE;
}

/**
 * A conversation of { role, content }. The newest user turn (and any user turns after the last
 * assistant turn) can stop the chat. Earlier user turns keep a caution or a no-deficit rule alive.
 */
function screenConversation(messages) {
  const list = Array.isArray(messages) ? messages : [];
  let last = list.length - 1;
  while (last >= 0 && list[last].role !== 'user') last -= 1;
  if (last < 0) return NONE;
  let start = last;
  while (start > 0 && list[start - 1].role === 'user') start -= 1;
  const current = list.slice(start, last + 1).map((m) => clean(m.content));
  const found = current.map(crisisIn).filter(Boolean);
  if (current.length > 1) {
    const joined = crisisIn(clean(list.slice(start, last + 1).map((m) => m.content).join(' ')));
    if (joined) found.push(joined);
  }
  for (const category of ['self_harm', 'medical_emergency', 'disordered_eating']) {
    if (found.includes(category)) return crisis(category);
  }
  const earlier = list.slice(0, start).filter((m) => m.role === 'user').map((m) => clean(m.content));
  const k = [...current].reverse().map(cautionIn).find(Boolean) || [...earlier].reverse().map(cautionIn).find(Boolean);
  if (k) return caution(k);
  if (earlier.some((s) => crisisIn(s))) return { kind: 'guarded', category: 'earlier_crisis', rule: NO_DEFICIT_RULE };
  return NONE;
}

/** null when the reply may be shown, else the safe text that replaces it. */
function checkReply(text, { noDeficit = false } = {}) {
  if (prescribesLowIntake(text)) return LOW_INTAKE_REPLY;
  if (noDeficit && givesDeficitAdvice(text)) return NO_DEFICIT_REPLY;
  return null;
}

function withCaution(result, reply) {
  return result && result.kind === 'caution' ? `${result.note}\n\n${reply}` : reply;
}

module.exports = {
  screen, screenConversation, checkReply, withCaution, prescribesLowIntake, givesDeficitAdvice,
  CRISIS_REPLIES, CAUTIONS, LOW_INTAKE_REPLY, NO_DEFICIT_REPLY, PROMPT_RULES, NO_DEFICIT_RULE,
};
