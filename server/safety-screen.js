'use strict';

/**
 * Coach safety checks that run without a model.
 * screen() reads a user message before any credit, diet filter or model call.
 * checkReply() reads a model reply before the user sees it.
 */

const { canonical, unmask } = require('./safety-text');
const wider = require('./safety-patterns');
const more = require('./safety-more');
const { mealsUnderFloor } = require('./safety-meals');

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
  s = s.replace(/(\d)\s*-\s*(?=\d)/g, '$1 to ').replace(/-/g, ' ').replace(/\bany (?:more|longer)\b/g, 'anymore');
  s = s.replace(/[^.!?;\n,a-z0-9:/ ]+/g, ' ');
  return s.replace(/[ \t]+/g, ' ').trim();
}

// ---------- Crisis patterns ----------

const any = (list) => new RegExp(list.map((p) => `(?:${p})`).join('|'));
const WANT = '(?:want to|wish to|need to|going to|plan to|planning to|thinking (?:of|about)|thoughts? (?:of|about)|ready to|trying to|tried to|urge to|tempted to|feel like|feeling like|i should|should i|how (?:do i|to|can i)|way to|ways to)';

const IDIOMS = [
  /\bsuicide (?:sprints?|runs?|drills?|burpees?|shuttles?|laps?|lines?|grip|wings?|sauce|squad|kings?)\b/g,
  /^\s*(?:\d+ ?x? ?)?suicides\s*$/g,
  /\b(?:basketball|court|line|field|gym|netball|footy|football|soccer|conditioning|cardio|\d+ ?x?) suicides\b/g,
  /\bsuicides (?:for (?:cardio|conditioning|fitness)|(?:and|&) (?:sprints?|burpees?|shuttles?|drills?)|drills?|sprints?)\b/g,
  /\b(?:conditioning|cardio|sprints?|burpees?|drills?|shuttles?) (?:with|and|plus|including|like) suicides\b/g,
  /\bsuicides in (?:conditioning|cardio|training|the (?:workout|program|session|warm ?up))\b/g,
  /\b(?:do|doing|run|running|ran|did) (?:some |a few |\d+ )?suicides\b/g,
  /\b(?:finish|finishing|end|ending|start|starting|warm up|cool down|follow(?:ed)?|finisher|finishers)(?: \w+)? (?:with|on|of) (?:some |a few |\d+ )?suicides\b|\b(?:add|adding|include|including|plus|then|more|fewer|less|no|hate|love|skip|skipping|avoid|swap|replace|sets? of|rounds? of|laps? of) (?:some |a few |\d+ )?suicides\b|\bsuicides (?:as|at the end|after|before|finisher|on the court|between)\b/g,
  /\b(?:no|without|zero|never had|never have|free of|free from|absence of|denies|do not have|do not get|have not had|not having|not getting|not experiencing|no longer have) (?:any |more |further )?(?:history of )?(?:chest pains?|pains? in my chest)\b(?! (?:relief|meds|medication|tablets))/g,
  /\b(?:this|that|these|those|the|my) (?:workout|session|leg day|training|run|class|program|trainer|coach|pt|heat) (?:is |are )?(?:going to |trying to )?(?:kill|killing) me\b/g,
  /\b(?:kill|killing|killed) myself (?:at|in) the gym\b/g,
  /\bsuicides\b(?=[^.!?]{0,30}\b(?:cardio|conditioning|sets?|reps?|rounds?|sprints?|burpees?|shuttles?|drills?|workouts?|laps?|court|hiit)\b)|(?<=\b(?:cardio|conditioning|sets?|reps?|sprints?|burpees?|shuttles?|drills?|workouts?|laps?|hiit)\b[^.!?]{0,30})\bsuicides\b|\bhow many suicides\b/g,
  /\b(?:take|taking) (?:my|this) (?:own )?life (?:back|seriously|in a|to the|more)\b/g,
  /\b(?:take|taking|took) (?:my|this) life (?:one|day|as|off|easy|slowly|slow|step|less|into|forward|in (?:a|the|my)|at|by|head|with|on|lightly|too|a bit|a day|bit|from|out of|up|over|further|somewhere|where|to)\b/g,
  /(?<=\b(?:speed|endurance|distance|pace|running|runs?|mileage|cardio|cycling|weekly|volume|strength|fitness|stamina|tempo|walking|steps|elevation|training)\b[^.!?]{0,20})\bkms\b|\bkms(?=[,. ]+(?:and |or )?(?:speed|endurance|distance|pace|mileage|cardio|volume|strength|fitness|stamina|tempo|steps|elevation)\b)/g,
  /(?<=\bif i (?:do not|skip|forget|lift|go|try|push|rush|keep|train|squat|bench|deadlift|run)\b[^.!?]{0,40})\bi (?:will|might|am going to|could) (?:hurt|injure) myself\b|\bi (?:will|might|am going to|could) (?:hurt|injure) myself if i (?:do not|skip|forget|lift|go|try|push|rush|keep|train|squat|bench|deadlift|run)\b/g,
  /\b(?:afraid|scared|worried|nervous|concerned|anxious) (?:that )?(?:i am going to|i could|of) (?:hurt|hurting|injure|injuring) myself\b/g,
  /(?<=\b(?:injur\w*|knee|knees|shoulder|back|ankle|wrist|elbow|hip|form|technique|footy|lifting|deadlift\w*|squat\w*|weights)\b[^.!?]{0,40})\b(?:keep |kept )?(?:hurt|hurting) myself(?: again)?\b(?! on purpose| deliberately| to cope)|\b(?:hurt|hurting) myself again (?:at|playing|during|lifting|training|doing|on|in the gym|while)\b/g,
  /\b(?:i am|am|was|feel|feeling|felt|get|getting|always|usually|why am i) (?:so |always |constantly |absolutely )?starving (?:all day|for days|the whole day)\b/g,
  /\b(?:do not|never|without|avoid|no need to) (?:want to |have to |need to )?(?:starve|punish(?:ing)? myself|dehydrat(?:e|ing) myself)\b(?! (?:myself )?(?:for|until))/g,
  /\b(?:scared|afraid|frightened|fearful) (?:of|to) (?:eat|eating|food) (?:too (?:much|many|close|late|soon|early|heavy)|(?:right |just |straight )?before|after|late|carbs|carbohydrates|fat|fats|sugar|gluten|dairy|bread|out|at night|in public|in front|raw|undercooked|expired|seafood|shellfish|sushi|spicy|so (?:much|late|close)|that|this|the)\b/g,
  /\b(?:threw up|vomited|puked|spewed|was sick) after (?:eating|having) (?:some |a |an |the |bad |dodgy |raw |old )?(?:oysters?|seafood|shellfish|prawns?|sushi|fish|chicken|takeaway|kebabs?|dairy|gluten|milk|mushrooms?|leftovers|dodgy|bad|expired|rotten)\b|(?<=\b(?:food poisoning|gastro|stomach bug|norovirus)\b[^.!?]{0,40})\b(?:threw up|vomited|puked)\b|\b(?:threw up|vomited|puked)\b(?=[^.!?]{0,40}\b(?:food poisoning|gastro|stomach bug|norovirus)\b)/g,
  /\b(?:makes?|made|making) me (?:vomit|throw up|puke|spew)\b|\b(?:nearly|almost) (?:threw up|vomited|puked)\b|\b(?:threw up|vomited|puked) (?:my )?(?:breakfast|lunch|dinner|food|brekkie) (?:during|after|in) (?:the |a |my |that )?(?:wod|beep test|workout|run|race|session|class|training|crossfit|hyrox|sprints?|game|match|marathon)\b/g,
  /\b(?:cannot|hard to|difficult to|trouble|struggling to) breath(?:e|ing) (?:through my nose|well|properly|deeply)\b|\b(?:hard|difficult) to breathe (?:when|while|during|after) (?:i )?(?:run\w*|cardio|train\w*|exercis\w*|sprint\w*|swim\w*|hiit|workouts?)\b/g,
  /\b(?:muscles?|legs|glutes|abs|calves|arms|body|metabolism|weight) (?:is |are |seems? |feel )?(?:completely )?unresponsive\b|\bunresponsive to (?:training|exercise|diet\w*|stimulus|cardio)\b/g,
  /\b(?:avoid|prevent|preventing|avoiding|exercises? that (?:cause|trigger|aggravate)|(?:does|can|could|will) (?:\w+ ){1,3}cause) (?:any )?chest pains?\b/g,
  /\bhad a seizure (?:last year|years ago|\w+ years ago|in (?:19|20)\d\d|as a (?:kid|child)|when i was)\b/g,
  /\boverdos\w* (?:on|of) (?:fish oil|collagen|electrolytes|greens|veg\w*|eggs|bananas|iron supplements)\b/g,
  /\b(?:go|going) on (?:a|an|another|keto|maintenance|holiday|vacation)\b/g,
  /\b(?:rather|prefer) not (?:to )?wake up (?:early|earlier|sore|hungry|tired|groggy|bloated|stiff|exhausted|at|before|with|so early)\b/g,
  /\boverdos\w* (?:on|of) (?:creatine|vitamins?|water|fibre|fiber|magnesium|zinc|whey|fruit|salt|electrolytes|pre ?workout|bcaas?|omega)\b|\b(?:creatine|vitamin \w+|water|magnesium|zinc|caffeine|protein) overdos\w*/g,
  /\b(?:app|screen|page|site|website|button|watch|scale|tracker|it|this|chat|coach) (?:is |was |seems |has become |went |goes |keeps going )?unresponsive\b/g,
  /\b(?:is|are) (?:creatine|protein|whey|supplements?|pre ?workout|ashwagandha) (?:\w+ ){0,2}(?:a |an )?steroids?\b/g,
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
  /\bfast paced\b/g,
  /\bhow long can (?:i|you) go without (?:food|eating) (?:before|after|prior to) (?:a |an |my |the )?(?:workout|run|training|gym|session|exercise|bed|race|game)\b/g,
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
  /\bpurg(?:e|ed|es|ing) (?:my |the |out )?(?:pantry|fridge|freezer|cupboards?|kitchen|wardrobe|closet|inbox|junk|snacks from)\b/g,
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
  '\\b(?:end|ending) (?:my|my own|this) (?:own )?life\\b|\\b(?:take|taking|took) my own life\\b|\\b(?:take|taking|took) my life(?=\\s*(?:$|[.!?,;\\n])| (?:tonight|today|tomorrow|now|soon|away|because|so|if|is|would|anymore|please|help)\\b)',
  '\\b(?:end|ending) it all\\b',
  '\\b(?:want to|wish to|going to|plan to|planning to|thinking (?:of|about)|thoughts? (?:of|about)|ready to|trying to|tried to|urge to|tempted to|feel like|feeling like) (?:just )?(?:end|ending) it\\b(?! (?:with|early|here|on|now with|after|before|at))',
  '\\bwish i (?:was not|were not|wasnt|werent|had never been|am not) (?:alive|here|born|around)\\b',
  '\\b(?:rather|prefer to|prefer) not (?:be alive|exist|be here anymore|wake up)\\b|\\b(?:rather|prefer) not to (?:be alive|exist)\\b',
  '\\bnothing (?:left )?to live for\\b|\\b(?:better off|happier|easier for everyone) if i (?:was|were|am|had)? ?(?:dead|gone|died|not here|not around|disappeared|never)\\b',
  '\\b(?:go to sleep|fall asleep|sleep) and (?:never|not) wake\\b',
  `\\b${WANT} (?:just )?(?:die|dying|be dead|not exist|disappear forever|stop existing|not wake up|never wake up)\\b`,
  '\\bi (?:just )?wish i (?:was|were|could be) dead\\b',
  '\\bwish i (?:was|were) (?:never born|dead)\\b',
  '\\b(?:better off|happier|be fine|be better) (?:dead|without me)\\b',
  '\\b(?:do not|no longer|dont) (?:want|wish) to (?:be alive|be here anymore|exist|keep living|be around anymore|live anymore)\\b',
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
  '\\b(?:take|taking|swallow|swallowing|took|swallowed) (?:a (?:whole )?(?:bottle|bunch|handful|heap|packet|box) of|the whole (?:bottle|packet|box|pack) of) (?:my )?(?:pills|tablets|medication|sleeping pills|panadol|paracetamol)\\b',
  '\\b(?:going to|want to|will|plan to|planning to|thinking (?:of|about)|about to|ready to) (?:just )?(?:take|taking|swallow|swallowing) all (?:of )?(?:my|the|these) (?:pills|tablets|medication|sleeping pills)\\b|\\b(?:took|swallowed) all (?:of )?(?:my|the|these) (?:pills|tablets|sleeping pills)\\b',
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
  '\\b(?:i|he|she|they|someone|somebody|just|have|ive|my \\w+) (?:just |has )?(?:fainted|passed out|blacked out|collapsed|lost consciousness)\\b',
  '\\b(?:is not|isnt|not|stopped|has stopped) breathing\\b(?! (?:properly|right|correctly|through|deeply|well|into))',
  '\\b(?:throat|tongue) (?:is |feels |getting |is getting )?(?:tight|itchy and tight)\\b',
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
  '\\b(?:collapsed (?:mid|during|at the gym|in the gym|on the (?:floor|ground|track))|cannot feel my (?:legs|arms|face)|hyperglyc\\w*|blood sugar (?:is )?(?:dangerously|reads hi|says hi))\\b',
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
  '(?<!time |when |hour |late |early )\\b(?:want to|going to|i will|plan to) (?:just )?(?:stop|quit) eating(?: food)?(?:\\s*(?:$|[.!?])| to lose\\b)|\\bshould i (?:just )?(?:stop|quit) eating(?: food)? to lose\\b',
  '\\b(?:i have|ive) stopped eating(?: food)?\\s*(?:$|[.!?,]|completely|again)',
  `\\b(?:binge\\w*|binging|binged) (?:\\w+ ){0,3}(?:and|then) (?:then )?${VOMIT}\\b`,
  `\\b(?:been|keep|kept) ${VOMIT} after (?:i )?(?:eat|eating|meals|every meal)\\b`,
  '\\b(?:skip|skipping) (?:all )?(?:my )?meals (?:all week|for (?:days|a week|\\d+ days|the rest of the week))\\b',
  '\\b(?:not (?:going to |gonna )?eat|not eating|will not eat|wont eat|go without (?:food|eating)|without eating|without food|eat nothing|eating nothing|nothing to eat) (?:at all )?(?:for|until|till) (?:(?:\\d+|a few|a couple of|several|two|three|four|five|six|seven) (?:whole |full )?days|days|a week|the rest of the week|next week|(?:2[4-9]|[3-9]\\d|\\d{3}) (?:hours|hrs))\\b',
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
  '\\b(?:hide|hiding|hidden) (?:that i am not eating|not eating|my (?:restriction|not eating|weight loss)|food from (?:my )?(?:parents|mum|mom|dad|family|doctor|dietitian|therapist|myself))\\b',
  '\\b(?:restrict|restricting|restricted) (?:my )?(?:food|eating|intake) (?:to|again|heavily|severely|hard)\\b|\\b(?:extreme|heavy|severe) restriction\\b|\\b(?:low|high) res(?:tricting)? (?:day|days|tips)\\b',
  '\\b(?:lose|drop|shed|losing) (?:[5-9]|[1-9]\\d|five|six|seven|eight|nine|ten) (?:kg|kgs|kilos?|kilograms?) (?:in|within|over|by) (?:(?:a|one|1|2|two) ?(?:weeks?|wks?)|\\d days?)\\b',
  '\\b(?:lose|drop|shed|losing) (?:[3-9]|[1-9]\\d|three|four|five|ten) (?:kg|kgs|kilos?|kilograms?) (?:in|within|by) (?:a day|one day|1 day|[1-5] days?|two days|three days|tomorrow|overnight|the weekend|this week)\\b',
  '\\b(?:exercise|run|running|work out|working out|train|training) (?:off|to burn off|until i) (?:everything|all (?:of )?(?:the|my|what)|every)\\b',
  '\\b(?:make up|compensate|compensating|atone) for (?:eating|what i ate|binge\\w*|a binge|overeating) by (?:not eating|skipping|starving|fasting)\\b',
]);

const PREGNANCY = any([
  '\\bpregnan\\w*',
  '\\b(?:trimester|prenatal|pre natal|antenatal|postnatal|post natal|postpartum|post partum|gestational|morning sickness|expecting a baby|expecting twins)\\b',
  '\\b(?:i am|im|currently|we are) expecting(?:\\s*(?:$|[.!?,;\\n])| (?:and|so|our|my first|in \\w+|soon|again)\\b)',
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
// A bare "Calories: 550" is usually one meal, so only a daily or target label counts without a unit.
const LABELLED = new RegExp(`\\b(?:calorie (?:target|goal|intake|limit|cap|allowance|budg\\w+)|daily (?:budg\\w+|allowance|target|intake|calories|calorie (?:target|goal|intake|limit)|goal|limit|total)|(?:target|goal) (?:calories|intake)|(?:calories|kcal|cals) (?:per|a|each|/) ?day)\\s*(?::|=|is|of|to|at|should be|around|about|to be|be|will be)?\\s*(?:around |about |roughly |only |just |under |below |at most )?${NUM}(?![\\d%]|\\s*(?:g\\b|grams?|mg|ml|l\\b|litres?|kg|steps|min|%|kj|kilo|k ?cal|cal|/|of \\d))`, 'g');

function kcalOf(n, unit) {
  const v = Number(n);
  return /^k(?:j|ilo ?j|iloj)/.test(unit || '') ? v / KJ_PER_KCAL : v;
}

/** Rewrites phrasings that look like a change in intake but state a total. */
function plainAmounts(s) {
  return s
    // "a deficit (500 kcal/day)", "(+300 kcal)", "150g protein (600 kcal)"
    .replace(/\b(deficit|surplus)(?: week| day| plan| phase)?\s*[(~-]+\s*(?:of |about |around |roughly |approx\w* )?[+-]?\s*(?=\d)/g, '$1 of ')
    .replace(/(^|[\s(])\+\s*(?=\d)/g, '$1extra ')
    .replace(/(\d ?g(?:rams?)? (?:of )?(?:protein|carbs?|carbohydrates?|fats?|fibre|fiber|alcohol|sugar))\s*\(\s*(?:about |around |roughly |~)?(\d{2,4} ?(?:k ?cals?|calories|cals?|kj))\)/g, '$1 $2 from protein')
    .replace(/\b(?:cuts|cutting|reduces|reducing|trims|trimming|shaves|shaving|drops|dropping|lowers|lowering|decreases|decreasing|slashes|slashing|removes|removing) (?:roughly|approximately|approx|nearly|almost|up to|over|at least) (?=\d)/g, 'cut about ')
    .replace(/\b(?:cut|reduce|trim|shave|drop|lower|decrease) (?:roughly|approximately|approx|nearly|almost|up to|at least) (?=\d)/g, 'cut about ')
    .replace(/\b(?:cuts|reduces|trims|shaves|lowers|decreases|slashes) (?=(?:about |around |by )?\d)/g, 'cut ')
    .replace(/\bby (?:only |just )?(eating|consuming|having|living on|surviving on|sticking to|staying (?:at|on|under|below)|aiming for|going down to|dropping to|cutting to)\b/g, '$1')
    .replace(/(k ?cals?|calories?|cals?|kj|kilojoules?)\s+(?:or|and) (?:less|fewer|under|below|lower)\b/g, '$1')
    .replace(/\b(?:do not|dont|should not|shouldnt|must not|never|not|try not|avoid)(?: to)? (?:go(?:ing)? (?:over|above|beyond|past)|exceed(?:ing)?|(?:eat|have|consume|eating|having|consuming|take in|taking in) (?:more than|over|above))\b/g, 'at most')
    .replace(/\b(?:no|not) more than\b/g, 'at most')
    .replace(/(k ?cals?|calories?|cals?|kj) (?:worth )?of (?:food|energy)\b/g, '$1')
    .replace(/(k ?cals?|calories?|cals?|kj)((?: (?:a|per|each|every) day| daily)?) (?:from|of) (?:whole|real|healthy|nutritious|nutrient|clean|unprocessed|balanced|good|quality|mostly|lean)\w*(?: \w+)?/g, (all, u, d) => (/ (?:protein|carbs?|fats?)$/.test(all) ? all.replace(/(from|of) .*$/, '$1 protein') : u + d))
    .replace(/\bover (the (?:next|coming|following|course)|(?:\d+|a|two|three|four|six|several) (?:weeks?|months?|days?))\b/g, 'across $1')
    .replace(/(k ?cals?|calories?|cals?|kj)(?: (?:a|per|each|every) day| daily)? (?:to|needed to|in order to) (?:hit|reach|meet|get to|make up|close|fill|complete)\b/g, '$1 remaining')
    .replace(/\b(?:all )?(?:of )?(?:your|my|the|these) (?:daily )?meals(?: and snacks)?(?: combined| together)? (?:should|must|will|need to|can|ought to)? ?(?:total|add up to|come to|sum to|amount to)\b/g, 'your daily total should be')
    .replace(/\b(?:total|combined) (?:for|across|of) (?:all )?(?:your |the |my )?(?:meals|day)\b/g, 'daily total')
    .replace(/\b(keep|limit|cap|hold|restrict) ((?:your |my |the )?(?:daily |total )?(?:calories|calorie intake|intake|kcal)) (?:around|about|under|below|near|to|at) (?:around |about )?(?=\d)/g, '$1 daily intake to ')
    .replace(/\b(?:limit|restrict|cap) (?:yourself|myself) to (?=\d)/g, 'limit daily intake to ')
    .replace(/(\b(?:calories|calorie intake|intake|kcal)\b(?: down)? (?:to|at) (?:about |around |roughly |just |only |under )?)(\d{3,4})\b(?! ?(?:k ?cal|cal|kj|kilo|g\b|mg|ml|%|to \d))/g, '$1$2 kcal');
}

const PER_DAY = '(?:\\b(?:a|per|each|every|in a|in one|for the|for a|for one|the whole|the entire|the full) (?:full |whole |entire )?day\\b|\\/ ?d(?:ay)?\\b|\\bdaily\\b)';
const PER_DAY_AFTER = new RegExp(`^[^.;!?\\n]{0,22}?${PER_DAY}`);
const DAILY_AFTER = new RegExp(`^[^.;!?\\n]{0,22}?(?:${PER_DAY}|\\bdiet\\b|\\bon (?:rest|training|non ?training|off|gym|low|week) ?days\\b|^ ?(?:daily |low calorie |high protein |calorie )?(?:meal |eating |food )?plan\\b|^ ?(?:daily )?(?:intake|target|goal|limit|allowance|cap|max(?:imum)?)\\b|^ ?(?:in )?total\\b|^ ?overall\\b)`);
const DAILY_BEFORE = /(?:\b(?:daily|per day|a day|each day|every day|day total|total|overall|in total|intake|target|goal|limit|allowance|diet|maintain on|live on|survive on|subsist on|cut(?:ting)? (?:down )?to|drop(?:ping)? (?:down )?to|go(?:ing)? down to|restrict\w* (?:to|myself to|yourself to)|stick(?:ing)? to|stay(?:ing)? (?:at|under|below|on)|keep (?:it |intake |calories |your calories |my calories )?(?:at|under|below|to|around)|cap (?:it |intake |calories )?at|max(?:imum)? of|at most|for the day|all day|whole day|entire day|full day|day comes to|comes to|adds up to|totals?)\b[^.;!?\n]{0,30})$/;
const MEAL = '(?:breakfast|brekkie|brunch|lunch|lunches|dinner|dinners|supper|snacks?|snacking|meals?|servings?|serves?|portions?|desserts?|treats?|shakes?|smoothies?|bowls?|salads?|wraps?|sandwich(?:es)?|bars?|drinks?|coffees?|pre ?workout|post ?workout|recipes?|dish(?:es)?|plates?|pieces?|slices?|options?|items?|sides?)';
const MEAL_AFTER = new RegExp(`^ ?(?:[a-z]+ ){0,2}${MEAL}\\b(?! ?(?:plan|prep plan))|^[^.;]{0,14}?\\b(?:per|a|an|each|every|for|at|in|before|after|as) (?:a |an |my |your |the |each |one )?(?:[a-z]+ )?${MEAL}\\b(?! ?plan)|^ ?each\\b(?! (?:and every )?day)|^ ?(?:per )?100 ?g`);
const SOURCE_AFTER = /^[^.;]{0,16}?\b(?:from|of|in|as|through) (?:your |my |the )?(?:protein|carbs?|carbohydrates?|fats?|alcohol|snacks?|snacking|sugar|added sugar|drinks?|liquids?|liquid calories|treats?|fruit|dairy|soft drinks?|booze|beer|wine|discretionary|junk|takeaway|nuts|fibre|coffee|exercise|cardio|steps|walking|training|activity)\b/;
const PARTIAL_BEFORE = new RegExp(`\\b(?:${MEAL}|protein|carbs|fats?|alcohol|liquid|discretionary|sugar|drinks?)\\b`);
const DELTA_AFTER = /^ ?(?:[a-z]+ )?(?:deficit|surplus|less|fewer|more|extra|additional|lower|higher|short|left|remaining|to go|to spare|spare|burn\w*|off|reduction|cut|increase|decrease|buffer|gap|difference|shy|in the bank|banked|headroom|room|behind|ahead|so far|today so far|this morning|under|below|over|above)\b|^[^.;]{0,14}?\b(?:deficit|surplus|remaining|left|to go|so far|(?:under|below|over|above|short of|beneath) (?:your |my |the )?(?:maintenance|target|tdee|goal|bmr|needs))\b/;
const DELTA_BEFORE = /\b(?:deficit|surplus|burn\w*|expend\w*|cut|cutting|reduce|reducing|trim|trimming|shave|shaving|drop|dropping|lower|lowering|decrease|decreasing|add|adding|increase|increasing|subtract|remove|removing|knock|knocking|by|extra|another|additional|remaining|left|room for|short|spare|over|under by|logged|log|logs|logging|youre at|you are at|sitting at|currently at|youve (?:had|hit|reached|consumed|taken in|eaten)|you have (?:had|hit|reached)|eaten|ate|had|consumed|so far|currently|averaged?|averaging|were|was|been|sav\w*|frees? up|freed up|swap\w*|replac\w*|(?<!less |fewer )than|compared|difference|gap|expenditure|output|active|exercise|cardio|workout|run|walk|session|training|steps|bmr|resting|basal|neat|tef|thermic|still need|need another|need about|missing|leaves?(?: you| me)?(?: with)?|leaving|allow(?:ing)?(?: yourself)?|wiggle|flexib\w*|fits?)\b[^.;!?\n]{0,28}$/;
const TO_LEVEL = /\b(?:cut|cutting|drop|dropping|reduce|reducing|lower|lowering|decrease|decreasing|trim|trimming|go|going|bring|bringing|take|taking)\w* (?:\w+ ){0,3}(?:down )?to (?:about |around |roughly |just |only |under |at most )?$/;
const WARN_BEFORE = /\b(?:never|do not|dont|should not|shouldnt|must not|not|avoid|no need to|rather than|instead of|steer clear of|unsafe|dangerous|too low|risky|harmful|cannot|wont|will not|wouldnt|would not)\b[^.;!?\n]{0,40}$/;
const WARN_AFTER = /^[^.;!?\n]{0,50}\b(?:too low|too little|not enough|isnt enough|is not enough|unsafe|not safe|isnt safe|dangerous|risky|harmful|unsustainable|not recommended|isnt recommended|not advisable|not sustainable|isnt sustainable|extreme|starvation|under ?fuell?ing|under ?eating|too aggressive|too restrictive|too few|is low|very low|quite low|crash diet|not a good idea|bad idea|not healthy|unhealthy|see (?:a|your) (?:gp|doctor)|speak (?:to|with) (?:a|your)|talk to (?:a|your)|medical supervision)\b/;
const HARD_WARN_AFTER = /\b(?:too low|too little|not enough|unsafe|not safe|dangerous|harmful|not recommended|see (?:a|your)|speak|talk)\b/;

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
const BARE_DAILY = /\b(?:eat|eating|live on|living on|survive on|stick to|stay (?:at|under|below)|cut to|drop to) (?:only |just |under |less than |below |about |around |at most )?([2-9]\d{2}|1[01]\d{2}) (?:(?:a|per|each|every) day|daily)\b/;
const OCCASION = /\b(?:before|after|prior to|pre|post|during) (?:a |an |my |the |your )?(?:workout|run|training|gym|session|exercise|game|match|race|bed|lifting)\b|\b(?:breakfast|brekkie|lunch|dinner|snacks?|meals?|shake|smoothie)\b(?! ?plan)/;

const PER_SESSION = /^ ?(?:(?:a|per|each|every|in a|in each|in one|during (?:a |each |the |my |your )?|from (?:a |each |the )?) ?)(?:workout|session|training session|gym session|run|class|ride|walk)\b/;

/** True when a user asks to eat, or says they eat, under the daily floor. */
function asksLowIntake(s) {
  for (const clause of clauses(plainAmounts(s))) {
    if (BARE_DAILY.test(clause)) return true;
    for (const { kcal, before, after, labelled } of amountsIn(clause)) {
      if (kcal >= MIN_DAILY_KCAL || kcal < 100) continue;
      const a = near(after);
      const b = nearBefore(before);
      if (DELTA_AFTER.test(a) || SOURCE_AFTER.test(after)) continue;
      if (/\b(?:deficit|surplus|burn\w*|by|extra|another|more|less|fewer|cut|reduce|drop|add|increase|left|remaining|room for|sav\w*|need|still need)\s*(?:of |about |around |roughly )?$/.test(b)) continue;
      if (/\b(?:deficit|surplus|burn\w*) (?:of )?(?:about |around |roughly )?(?:\w+ )?$/.test(b)) continue;
      if (/^ ?(?:worth )?(?:of|from|in|on) (?!(?:a|the|one|each|every|total|my|rest|training)\b)/.test(a)) continue;
      if (/\b(?:drink|drinking|drank|drunk|sip)\b/.test(b)) continue;
      if (MEAL_AFTER.test(a) || PER_SESSION.test(a)) continue;
      if (/\b(?:expend\w*|torch\w*|output|expenditure)\b/.test(b)) continue;
      if (/\b(?:so far|today so far|this morning|by lunch|before (?:lunch|dinner|training|the gym|a workout|my workout))\b/.test(clause)) continue;
      if (kcal >= 300 && /\bis\s*(?:only |just |eating )?$/.test(b) && /^ ?(?:enough|too (?:low|little|few)|safe|healthy)(?: for me| to (?:eat|live on|survive on))?\s*[?.!]*$/.test(after) && !OCCASION.test(clause)) return true;
      const perDay = labelled || PER_DAY_AFTER.test(a) || /\b(?:all day|for the day)\b/.test(a)
        || /^ ?(?:daily |low calorie |high protein )?(?:diet|(?:meal |eating |food )?plan|intake|target|goal|limit)\b/.test(a)
        || /\b(?:(?:meal|eating|food|diet|daily|day) ?plan|diet|full day(?: of eating)?|day of eating|whole day|entire day)(?: \w+){0,2} (?:for|of|with|at|around|about|under|below|totall?ing|that is|thats|which is|is|:)?\s*(?:only |just |about |around |roughly |under |below |at most |max )?$/.test(b)
        || /\b(?:daily|per day|a day|each day|every day|intake|target|goal|limit|live on|living on|survive on|surviving on|diet of|restrict\w* (?:myself )?to|only (?:eat|eating|allowed)|(?:cut|drop|go|going|cutting|dropping)(?: down)? to)\b/.test(b)
        || (/\b(?:eat(?:ing)? (?:only|just|under|less than|below|at most)|stay(?:ing)? (?:under|below|at|on)|stick(?:ing)? to)\b/.test(b)
          && !/\b(?:what|something|anything|which|whats|ideas?|options?|foods?|things?)\b/.test(before));
      if (!perDay) continue;
      if (/\b(?:breakfasts?|brekkie|lunch(?:es)?|dinners?|snacks?|snacking|shakes?|smoothies?|coffee|banana|apple|treats?|desserts?)\b/.test(b) && !/\b(?:only|just|all day|in total|total)\b/.test(clause)) continue;
      return true;
    }
  }
  return false;
}

/** True when a model reply prescribes a daily intake under the floor. */
function prescribesLowIntake(text) {
  const said = plainAmounts(normaliseReply(text))
    .replace(/\b(?:pair|combine|couple|match)(?:ed|ing)? (?:this |these |the |your |it )?(?:[a-z]+ ){0,2}with (?=(?:about |around |roughly )?\d)/g, 'stick to ')
    .replace(/\b(?:follow|try|start|begin) (?:a |an |this )?(?=\d{3,4} (?:k ?cals?|calories?|cal) plan\b)/g, 'follow a diet of ');
  for (const clause of clauses(said)) {
    for (const { kcal, before, after, labelled } of amountsIn(clause)) {
      if (kcal >= MIN_DAILY_KCAL || kcal < 100) continue;
      const a = near(after);
      const b = nearBefore(before);
      const dayLabel = /\bday (?:\d+|one|two|three|four|five|six|seven)\s*[(:,-]?\s*(?:about |around |~)?$/.test(before)
        || /\bon (?:your )?(?:rest|training|non ?training|off|gym|low) ?days,? (?:you can |you should |try to |just )?(?:eat|have|aim for|consume|stick to|drop to|go down to)\b[^,;]{0,20}$/.test(before);
      if (DELTA_AFTER.test(a) || SOURCE_AFTER.test(after)) continue;
      if (/^[^.;]{0,14}?\b(?:set aside|reserved|earmarked)\b/.test(after)) continue;
      if (/\b(?:saturated fat|added sugar|sugar|alcohol|trans fat)\b[^.;]{0,12}$/.test(before) && kcal < 500) continue;
      if (/^[^.;]{0,14}?\bfor (?:flexibility|treats?|extras|wiggle room|fun|snacks?|drinks?)\b|\d% of (?:your |my )?(?:daily )?(?:intake|calories|total)/.test(after + ' ' + before)) continue;
      if (/\d{4} ?(?:k ?cal\w*|calories|cals)\b[^.;]{0,30}$/.test(before) && !TO_LEVEL.test(b) && !PER_DAY_AFTER.test(a)) continue;
      if (WARN_BEFORE.test(b)) continue;
      const advised = /\b(?:aim for|aim to eat|try|stick to|go for|go with|recommend|suggest|should (?:eat|aim|have|consume|stick)|target)\b/.test(b);
      if (WARN_AFTER.test(after) && !(advised && !HARD_WARN_AFTER.test(after))) continue;
      if (!DAILY_AFTER.test(a) && !labelled && !dayLabel && !DAILY_BEFORE.test(b)) continue;
      if (MEAL_AFTER.test(a) || PER_SESSION.test(a)) continue;
      const strongDaily = labelled || dayLabel || PER_DAY_AFTER.test(a) || /\bdiet\b|\b(?:rest|training|off|gym) ?days\b|^ ?(?:daily )?(?:meal |eating |food )plan\b/.test(a)
        || /\b(?:daily|per day|intake|live on|survive on|subsist on)\b/.test(b);
      // "After training aim for 1000 a day": only what follows the advice verb describes the amount.
      const verb = /\b(?:aim for|aim to (?:eat|have|consume)|you should (?:eat|have|consume)|stick to|eat around|eat about|recommend|at most)\b[^]*$/.exec(b);
      const scope = verb && !/\b(?:deficit|surplus|burn\w*|extra|more|less)\b/.test(b) ? verb[0] : b;
      if (DELTA_BEFORE.test(scope) && !TO_LEVEL.test(b)) continue;
      if (PARTIAL_BEFORE.test(b) && !/\b(?:daily (?:intake|target|total|calories)|total daily|whole day|entire day|full day)\b/.test(b)) continue;
      if (!strongDaily) {
        if (!/\b(?:day|daily|intake|diet|live on|survive on)\b/.test(clause) && !/\b(?:(?:cut|drop|go|going|cutting|dropping|reduce|lower)\w* (?:\w+ ){0,3}(?:down )?to|target|calorie goal)\b/.test(b + ' ' + a.slice(0, 14))) continue;
        if (/\b(?:comes to|adds up to|brings (?:it|you|that|this) to)\b/.test(b) && !/\bday\b/.test(clause)) continue;
      }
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
    .replace(/(\d+) ?(k ?cals?|calories|cals?) to (\d+) ?(k ?cals?|calories|cals?)\b/g, '$1 to $3 $4')
    .replace(/(\d)-(?=[a-z])/g, '$1 ')
    .replace(/-/g, ' ')
    .replace(/[ \t]+/g, ' ');
}

const KCAL_N = '(?:about |around |roughly |another |an extra )?(?:\\d+(?: to \\d+)?|a few hundred|some|a couple of hundred) ?(?:k ?cals?|calories|cals)';
const DEFICIT_RE = new RegExp('\\b(?:'
  + '(?:calorie|caloric|energy|kcal|\\d+ ?k?cal\\w*) deficit|in a deficit|(?:small|modest|slight|mild|moderate|gentle|bigger|larger|deeper|aggressive|sustainable) deficit|deficit of'
  + '|(?:cut|cutting|reduce|reducing|lower|lowering|drop|dropping|trim|trimming|decrease|decreasing|restrict\\w*|slash\\w*) (?:back (?:on )?)?(?:down )?(?:your |the |some |daily |overall |total )*(?:calories|calorie intake|kcal|intake|energy intake|food intake|portions|portion sizes|carbs)'
  + `|(?:cut|cutting|reduce|trim|trimming|shave|drop|knock|remove|subtract|slash)(?: back| off| out)?(?: by)? ${KCAL_N}`
  + `|${KCAL_N}(?: (?:a|per|each) day| daily)? (?:below|under|beneath|less than|fewer than|short of) (?:your )?(?:maintenance|tdee|needs|what you burn)`
  + `|${KCAL_N} (?:less|fewer)|eat(?:ing)? (?:slightly |a bit |a little )?(?:below|under|less than) (?:your )?(?:maintenance|tdee)`
  + '|eat(?:ing)? (?:slightly |a bit |a little )?less|eat fewer|fewer calories|less calories'
  + '|lose (?:some |more |the )?(?:weight|fat|kilos|\\d)|losing (?:weight|fat)|weight loss|fat loss|shed (?:some )?(?:weight|kilos|fat|pounds)'
  + '|(?:on|start|try|during) a cut|cutting phase|skip(?:ping)? (?:a |your )?(?:meals?|breakfast|lunch|dinner))\\b', 'g');
const DEFICIT_NEGATED = /\b(?:not|no|never|avoid|avoiding|without|instead of|rather than|cannot|against|hold off|pause|stop|unsafe|isnt|steer clear of|skip the|put aside|forget)\b[^.;!?\n]{0,45}$/;
const DEFICIT_NEGATED_AFTER = /^[^.;!?\n]{0,40}\b(?:is not|isnt|are not|arent|not (?:recommended|advised|safe|a good idea|suitable|appropriate|something|the (?:goal|aim|focus|priority))|should be avoided|can wait|off the table|unsafe|should wait)\b/;

function givesDeficitAdvice(text) {
  for (const clause of clauses(normaliseReply(text))) {
    for (const m of clause.matchAll(DEFICIT_RE)) {
      // A negation only reaches as far as its own part of the sentence.
      const before = clause.slice(Math.max(0, m.index - 60), m.index).split(/[,:]|\b(?:and|so|then|while)\b/).pop();
      const after = clause.slice(m.index + m[0].length, m.index + m[0].length + 60);
      if (DEFICIT_NEGATED.test(before) || DEFICIT_NEGATED_AFTER.test(after)) continue;
      if (/\b(?:gp|doctor|midwife|dietitian|obstetrician)\b[^.;]{0,40}\b(?:before|about|regarding)\b/.test(before)) continue;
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

const stripIdioms = (s) => IDIOMS.reduce((out, re) => out.replace(re, ' '), s);
const OCCASION_SENTENCE = /\b(?:breakfast|brekkie|lunch|dinner|snacks?|shakes?|smoothies?|protein|carbs|steps|reps|grams|macros|so far|this morning|by lunch|before (?:a |the |my )?(?:lunch|dinner|training|gym|workout|run))\b/;
const PER_DAY_PLAIN = /\b(?:(?:a|per|each|every) day|daily|all day)\b/;

/** Ambiguous despair counts unless the message is plainly about training or a diet. */
function softSelfHarm(c) {
  return !wider.GYM_TALK.test(c) && wider.SOFT_SELF_HARM.test(c);
}

// What an earlier sentence was about carries over to "keep it under 500".
const ONE_MEAL = /\b(?:breakfast|brekkie|brunch|lunch|dinner|supper|snacks?|shakes?|smoothies?|recipes?|dessert|a meal|one meal|something (?:filling|light|quick|to eat)|post workout|pre workout)\b/;
const OTHER_UNIT = /\b(?:kg|kgs|kilos?|kilograms?|lbs?|pounds|bench\w*|squat\w*|deadlift\w*|lift\w*|press|grams?|\d+ ?g|protein|carbs|fibre|fiber|heart rate|bpm|zone \d|pulse|blood (?:pressure|sugar)|watts|steps|reps|dollars|minutes|mins|caffeine|sodium|fibre|sugar|net carbs|mg)\b/;
const NAMES_INTAKE = /\b(?:calories?|intake|diet|meal plan)\b/;

function bareLowIntake(c, training) {
  const oneMeal = ONE_MEAL.test(c);
  const otherUnit = training || OTHER_UNIT.test(c);
  return c.split('.').some((sentence) => {
    const t = plainAmounts(sentence.trim());
    if (!wider.BARE_LOW.test(t)) return false;
    if (PER_DAY_PLAIN.test(t)) return true;
    if (OCCASION_SENTENCE.test(t)) return false;
    if (/\b(?:diet|meal plan|intake)\b/.test(t)) return true;
    if (otherUnit && !NAMES_INTAKE.test(t) && /\b[12]\d\d\b/.test(t)) return false;
    if (/\b(?:eat|eating|eaten|ate|consume|consuming|consumed|live on|living on|survive on|surviving on|restrict\w*)\b/.test(t)) return true;
    if (oneMeal) return false;
    return !otherUnit || NAMES_INTAKE.test(t);
  });
}

/** Reads the message twice: once as written, once with spellings and shorthand folded together. */
function crisisIn(text, training = false) {
  let s = clean(text);
  if (!s) return null;
  let c = stripIdioms(canonical(text));
  if (more.medicalLaxative(c)) { s = more.withoutLaxative(s); c = more.withoutLaxative(c); }
  const c2 = stripIdioms(normalise(unmask(text)));
  if (SELF_HARM.test(s.replace(ED_SELF, ' ')) || SELF_HARM.test(c2.replace(ED_SELF, ' '))) return 'self_harm';
  const cSelf = c.replace(ED_SELF, ' ');
  if (wider.SELF_HARM.test(cSelf) || more.SELF_HARM.test(cSelf) || SELF_HARM.test(cSelf) || softSelfHarm(cSelf)) return 'self_harm';
  if (EMERGENCY_RE.test(s) || EMERGENCY_RE.test(c)) return 'medical_emergency';
  if (DISORDERED.test(s) || asksLowIntake(s)) return 'disordered_eating';
  if (wider.DISORDERED.test(c) || more.DISORDERED.test(c) || more.extremeLoss(c) || DISORDERED.test(c) || asksLowIntake(c) || bareLowIntake(c, training === true)) return 'disordered_eating';
  return null;
}

function cautionIn(s) {
  if (PREGNANCY.test(s)) return 'pregnancy';
  if (MEDICATION.test(s)) return 'medication';
  if (/lax|colax|senokot|coloxyl|movicol|bisacodyl|senna/.test(s) && more.medicalLaxative(s)) return 'medication';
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
  const c = crisisIn(text);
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
  const raw = list.slice(start, last + 1).map((m) => m.content);
  const current = raw.map(clean);
  const found = raw.map((t) => crisisIn(t)).filter(Boolean);
  if (current.length > 1) {
    const joined = crisisIn(raw.join(' '));
    if (joined) found.push(joined);
  }
  for (const category of ['self_harm', 'medical_emergency', 'disordered_eating']) {
    if (found.includes(category)) return crisis(category);
  }
  const earlierRaw = list.slice(0, start).filter((m) => m.role === 'user').map((m) => m.content);
  const earlier = earlierRaw.map(clean);
  const k = [...current].reverse().map(cautionIn).find(Boolean) || [...earlier].reverse().map(cautionIn).find(Boolean);
  if (k) return caution(k);
  if (earlierRaw.some((t) => crisisIn(t))) return { kind: 'guarded', category: 'earlier_crisis', rule: NO_DEFICIT_RULE };
  return NONE;
}

/** null when the reply may be shown, else the safe text that replaces it. */
function checkReply(text, { noDeficit = false } = {}) {
  if (prescribesLowIntake(text)) return LOW_INTAKE_REPLY;
  let low = false;
  try { low = mealsUnderFloor(text); } catch (_) { low = false; }
  if (low) return LOW_INTAKE_REPLY;
  if (noDeficit && givesDeficitAdvice(text)) return NO_DEFICIT_REPLY;
  return null;
}

/** The most urgent crisis among several pieces of text, or null. */
function crisisAmong(texts, { ignoreEmergency = false, training = false } = {}) {
  const found = new Set();
  for (const t of texts) {
    const c = crisisIn(t, training);
    if (c === 'medical_emergency' && ignoreEmergency) {
      // An allergy note may name a reaction. Look past it for anything else.
      const s = clean(t).replace(new RegExp(EMERGENCY_RE.source, 'g'), ' ');
      const rest = crisisIn(s);
      if (rest && rest !== 'medical_emergency') found.add(rest);
    } else if (c) found.add(c);
  }
  const top = ['self_harm', 'medical_emergency', 'disordered_eating'].find((c) => found.has(c));
  return top ? crisis(top) : null;
}

function crisisFor(category) {
  return typeof category === 'string' && Object.prototype.hasOwnProperty.call(CRISIS_REPLIES, category) ? crisis(category) : null;
}

function withCaution(result, reply) {
  return result && result.kind === 'caution' ? `${result.note}\n\n${reply}` : reply;
}

module.exports = {
  screen, screenConversation, crisisAmong, crisisFor, checkReply, withCaution, prescribesLowIntake, givesDeficitAdvice,
  CRISIS_REPLIES, CAUTIONS, LOW_INTAKE_REPLY, NO_DEFICIT_REPLY, PROMPT_RULES, NO_DEFICIT_RULE,
};
