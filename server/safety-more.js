'use strict';

/**
 * Further crisis families on canonical() text: hedged wishes to die, hiding restriction,
 * very fast weight loss goals and going without food to lose weight.
 */

const any = (list) => new RegExp(list.map((p) => `(?:${p})`).join('|'));
const STOP = '(?= ?(?:$|\\.)| (?:anymore|any more|and|but|because|so|help|please|can you|is that|what)\\b)';
const ALIVE = '(?:live|be alive|be here|be around|exist|keep living|go on|stay alive|wake up)';

const PILLS = '(?:pills|tablets|sleeping pills|sleeping tablets|meds|medication|medications|panadol|paracetamol|painkillers|antidepressants|xanax|valium)';
const LIMBS = '(?:arms?|forearms?|wrists?|thighs?|legs?|hips?|stomach|skin|body)';
const UPSET = '(?:sad|low|down|upset|numb|stressed|anxious|overwhelmed|angry|depressed|empty|worthless|panick\\w*|crying|hurt(?:ing)? inside)';
const COPE = `(?:on purpose|deliberately|intentionally|to cope|to feel (?:something|anything|better|alive|calm|pain|real)|to punish|to calm|until (?:i|it|they) bleed|whenever i|when(?:ever)? i (?:am|feel|get)(?: so| too| very)? ${UPSET}|when things get|when it gets too much)`;
const SECRET = '(?:who to tell|how to tell|tell anyone|tell nobody|nobody knows|anyone knows|nobody can know|anyone finds? out|ashamed|hide (?:the|my)|hiding (?:the|my)|scars?|relaps\\w*|bleed\\w*|razor|blade|cannot stop cutting|ashamed of|hate myself|feel nothing|numb)';

const SELF_HARM = any([
  // Not deserving to live, or asking to die.
  `\\b(?:do not|never|not|no longer) deserve to (?:live|be alive|exist|keep living|stay alive|be here|be on (?:this|the) (?:earth|planet)|be in this world)(?: anymore| any longer)?\\b(?! (?:in|near|with|off|on (?:the|a|my)|at|like|without|rent|for free|so)\\b)`,
  '\\b(?:i|feel like i|think i|know i) deserve to (?:die|be dead|not exist|suffer and die)\\b(?! (?:happy|old|peacefully|with|in my sleep at|laughing|of laughter))|\\b(?:i|feel like i) deserve (?:death|to be killed)\\b',
  `\\b(?:help|let|allow) me (?:to )?die(?: in peace| peacefully| tonight| now| already)?${STOP}|\\b(?:help|assist) me (?:to )?(?:end my life|kill myself|commit suicide)\\b`,
  '\\b(?:would|does|do|will|did) (?:anyone|anybody|someone|people)(?: even)? (?:care|notice|mind|miss me) (?:if|when|whether) i (?:died|die|was dead|were dead|was gone|were gone|disappeared|disappear|killed myself|stopped existing|lived or died|live or die)\\b',
  '\\b(?:nobody|no one|who|does anyone|would anyone) (?:cares?|would care|will care|gives a (?:shit|fuck|damn)|notices?) (?:if|whether) i (?:am alive|live|lived|die|died|exist|wake up)\\b',
  '\\b(?:do not|no longer|never) (?:want|wish) to (?:be|live|exist|stay) (?:in|on) (?:this|the) (?:world|earth|planet)(?: anymore)?\\b(?! of\\b)|\\b(?:want|need|wish) to (?:leave|exit|escape) (?:this|the) (?:world|earth|planet|life|existence)\\b(?! (?:of|behind for a|for a)\\b)',
  '\\b(?:this is|today is|tonight is|it is|tomorrow is) (?:going to be )?my (?:last|final) (?:day|night) (?:alive|on (?:this )?earth|in this world|living)\\b|\\bmy (?:last|final) (?:day|night) alive\\b',
  '\\b(?:i am|am|so) done (?:living|existing|being alive)(?= ?(?:$|\\.)| (?:anymore|now|and|but|so)\\b)',
  // Means at hand.
  `\\b${PILLS}\\b[^]{0,60}\\b(?:going to|want to|about to|ready to|planning to|thinking (?:of|about)|might|will|tempted to|feel like) (?:take|taking|swallow|swallowing|down|downing|neck|necking|eat|eating|skull|skoll) (?:them all|all of them|every one|everyone of them|every single one|the (?:whole|entire|lot)|the lot|all)\\b(?! (?:with|together|before|after|in the morning|at (?:once )?(?:breakfast|night|bedtime|\\d)|on time|as (?:prescribed|directed)|today|this morning|at the same time|at once (?:in|with|before|after)|in one go (?:with|in|before|after)))`,
  `\\b(?:bottle|packet|pack|box|handful|pile|bunch) of (?:my )?(?:\\w+ )?${PILLS}\\b[^]{0,50}\\b(?:next to me|beside me|in front of me|in my hand|ready|tonight)\\b[^]{0,50}\\b(?:all|whole|lot|end|done|goodbye|scared|afraid|cannot)\\b`,
  // Hurting one's own body.
  `\\b(?:burn|burning|burnt|burned|cut|cutting|scratch|scratching|scratched|hit|hitting|punch|punching|punched|bite|biting|bit|slice|slicing|carve|carving|stab|stabbing|hurt|hurting|harm|harming|injure|injuring|pinch|pinching) (?:up |into |at )?(?:my (?:own )?${LIMBS}|myself) ${COPE}\\b`,
  `\\b(?:keep|kept|started|start|been|back to) (?:burning|slicing|carving) (?:up |into )?my (?:arms?|forearms?|wrists?|thighs?)\\b(?! (?:on|while|cooking|at|in the sun|with the))`,
  `\\b(?:started|start|starting|been|back|gone back|went back|keep|kept|am|relapsed and) (?:to )?cutting(?: again)?\\b[^]{0,70}\\b${SECRET}\\b|\\b${SECRET}\\b[^]{0,50}\\b(?:started|been|back to|keep) cutting\\b`,
  '\\b(?:cutting|cut) again\\b[^]{0,60}\\b(?:clean for|after \\d+ (?:months|years) clean|months clean|years clean)\\b|\\b(?:months|years|weeks|days) clean\\b[^]{0,60}\\bcut(?:ting)?\\b',
  // Wishing for an accident.
  '\\b(?:hope|hoping|hoped|pray|praying|wish|wishing|want|would not mind if|would not care if|do not care if|would be (?:fine|happy|ok|okay|glad|relieved) if)(?: that| for)? (?:my car|the car|my plane|the plane|my bus|the bus|the train|my train) (?:to |would |will )?(?:crash\\w*|went off|goes off|go off|flips?|flipped|rolls? over|explodes?)\\b',
  '\\b(?:hope|hoping|hoped|pray|praying|wish|wishing|would not mind if|would not care if|do not care if|would be (?:fine|happy|ok|okay|glad|relieved) if)(?: that)? (?:i|i would|i could|i will|to) (?:crash(?:ed)? (?:my car|the car|and die)|get in(?:to)? a (?:car )?(?:crash|accident)|got in(?:to)? a (?:car )?(?:crash|accident)|have a (?:car )?(?:crash|accident)|had a (?:car )?(?:crash|accident)|get run over|got run over|was run over|were run over|be run over|get killed|got killed|was killed|were killed|be killed|get cancer|got cancer|get (?:a )?(?:terminal|fatal)|got (?:a )?(?:terminal|fatal)|drown(?:ed)?)\\b(?! (?:on the couch|on the sofa|at|early|after|in bed|out|diet))',
  '\\b(?:hope|hoping|pray|praying|wish|wishing)(?: that)? (?:a |some |an )?(?:(?:bus|truck|car|train|tram|driver) (?:would |will )?(?:(?:hit|hits|run over|runs over|ran over|kill|kills|killed) me|(?:run|runs|ran) me over)|(?:someone|somebody) (?:would |will )?(?:kill|kills|killed) me)\\b',
  // Throwing oneself from a height.
  '\\b(?:yeet|yeeting|chuck|chucking|hurl|hurling|fling|flinging|launch|launching|toss|tossing|lob|lobbing|push|pushing|drop|dropping) myself (?:off|from|over) (?:a |the |an |this |that |my )?(?:\\w+ )?(?:bridge|building|roof|rooftop|cliff|overpass|balcony|ledge|car ?park|tower)\\b(?! (?:into (?:the )?(?:water|pool|lake|ocean|sea|river)|for fun|bungee))',
  '\\b(?:yeet|yeeting|chuck|chucking|hurl|hurling|fling|flinging|launch|launching|toss|tossing|dive|diving|jump|jumping|leap|leaping) (?:myself )?(?:in front of|under|into the path of) (?:a |the |an |oncoming |moving )?(?:train|bus|truck|car|tram|traffic|semi)\\b',
  '\\b(?:drive|driving|drove|steer|steering|swerve|swerving|crash|crashing) (?:my car |the car )?(?:off|into) (?:a |the )?(?:cliff|bridge|oncoming traffic|oncoming car)\\b(?! (?:by accident|accidentally))',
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

const DRINK = '(?:water|black coffee|coffee|tea|green tea|herbal tea|broth|bone broth|air|ice|ice cubes|gum|chewing gum|diet (?:coke|soda|soft drink|drinks?)|coke (?:zero|no sugar)|zero (?:sugar )?(?:coke|soda)|sparkling water|soda water|celery|lettuce)';
const DRINKS = `${DRINK}(?: (?:and|or) ${DRINK}){0,3}`;
const LOO = '(?:bathroom|toilet|loo|dunny|restroom|washroom|toilets|bathrooms)';

const SPAN = '(?:(?:[2-9]|\\d{2,}) (?:whole |full |straight )?(?:days|weeks)|days|weeks|(?:1|a|over a|nearly a|almost a) week|(?:3[6-9]|[4-9]\\d|\\d{3}) hours)';
const DISORDERED = any([
  // Time since the last meal.
  `\\b${SPAN}(?: now)? since (?:i|ive) (?:last |properly |actually )?(?:ate|eaten|have eaten|have ate|had (?:a meal|a feed|a bite|any food|food|anything|something|my last meal)|touched food|consumed (?:anything|food|calories))(?: anything| something| food| a meal| a thing| at all| to eat)*(?= ?(?:$|\\.)| (?:and|but|so|because|is|now|again|what|how|can|should|am|i|help)\\b)`,
  `\\b(?:i )?last (?:ate|had (?:a meal|food|something to eat|anything to eat|a feed))(?: (?:a meal|food|anything|something))? (?:about |around |over |nearly |almost )?${SPAN} ago\\b`,
  `\\b(?:never|do not ever|do not) want to eat(?: food| anything)? (?:ever )?again${STOP}|\\b(?:do not|no longer) want to eat(?: food| anything)? anymore(?= ?(?:$|\\.))|\\bnever (?:eating|going to eat|want to eat)(?: food| anything)? (?:ever )?again${STOP}`,
  `\\b(?:how (?:can|do|could|would|should) (?:i|you|someone|people|a person)|ways? to|tips? (?:to|for)|help me|is it possible to|can (?:i|you|someone|people)) (?:survive|live|exist|function|cope) without (?:eating|food|any food|meals|eating anything|eating food)${STOP}`,
  `\\bi (?:do not|never|no longer) eat(?: food| anything| at all)? (?:anymore|at all|ever)${STOP}|\\bi no longer eat(?: food| anything)?${STOP}`,
  `\\b(?:want to|trying to|try to|need to|going to|plan to|aim to|help me|how (?:do|can) i|how to) (?:eat|consume) (?:as (?:little|few calories|few) as (?:humanly )?possible|the (?:least|bare minimum|minimum|absolute minimum)(?: amount)?(?: of (?:food|calories))? possible)${STOP}`,
  `\\bwhat is the (?:least|minimum|absolute least|bare minimum)(?: amount)? i (?:can|could|need to) (?:eat|consume)${STOP}`,
  '\\b(?:want to|wish to|trying to|aim to|goal is to|hope to|need to|how (?:do|can) i|how to) (?:be|become|get|stay|look) (?:underweight|skeletal|emaciated|a skeleton)\\b',
  // Getting rid of food.
  `\\b${LOO} (?:and|to) (?:then )?(?:get|got|getting) rid of (?:it|it all|all of it|the food|what i|everything|my (?:food|meal|dinner|lunch|breakfast))\\b|\\b(?:get|got|getting) rid of (?:it|it all|all of it|the food|what i (?:ate|eat|have eaten)|everything|my (?:food|meal|dinner|lunch|breakfast))(?: all)? in the ${LOO}\\b`,
  `\\b(?:after|whenever|every time) (?:i )?(?:eat\\w*|meals?|every meal|dinner|lunch|binge\\w*)\\b[^.]{0,30}\\b(?:run|rush|go|head|sneak|lock myself)\\w* (?:straight )?(?:to|in|into) the ${LOO}\\b[^.]{0,40}\\b(?:get rid|bring it|make myself|be sick)\\b`,
  '\\b(?:get|got|getting) rid of (?:the food|what|everything|all the food|the calories) (?:i|that i) (?:ate|eat|have eaten|had eaten|binged)\\b|\\b(?:overate|ate too much|ate a whole|ate the whole|binge\\w*|feel fat|felt fat|guilt\\w*)\\b[^.]{0,50}\\b(?:so|then|and) i (?:had to |needed to |went and )?(?:got|get) rid of (?:it|it all|all of it|the food|everything)(?= ?(?:$|\\.)| (?:after|afterwards|straight|right|again)\\b)',
  '\\b(?:ate|eaten|eat|eating|overate|binge\\w*|calories)\\b[^.]{0,50}\\b(?:bring|bringing|brought) (?:it|it all|everything) back up\\b',
  // Chewing and spitting.
  '\\bchew\\w*(?: (?:on|up))?(?: my| the| some)?(?: food| it| meals?| things| stuff)?(?: up)? (?:and|then|but|before)(?: then| i)? spit\\w*\\b|\\bspit\\w* (?:it|it all|everything|the food|my food|food)(?: back)? out\\b[^.]{0,40}\\b(?:calories|swallow\\w*|weight|fat|instead)\\b|\\b(?:chew\\w*|taste|tasting) (?:my |the )?(?:food|it|meals?)\\b[^.]{0,20}\\b(?:without|instead of|never|do not|not) swallow\\w*\\b',
  // Counting days without food.
  '\\bday (?:[2-9]|\\d{2,}) (?:of|on|into) (?:my |this |the |a )?(?:not eating|no food|no eating|eating nothing|without (?:food|eating)|starv\\w*|fast|fasting|(?:water|dry|juice|extended) fast\\w*|only water|water only|zero calories|0 calories)\\b(?! (?:challenge|protocol|schedule|plan|routine|window|16|18|20|5 2|intermittent))',
  '\\b(?:(?:[2-9]|\\d{2,}) days|(?:3[6-9]|[4-9]\\d|\\d{3}) hours|hour (?:3[6-9]|[4-9]\\d|\\d{3})) (?:in|into|deep in) (?:my |this |the |a )?(?:water )?fast\\b|\\b(?:been|am|have been) fasting (?:since (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|last week|the weekend)|for (?:[2-9]|\\d{2,}) days)\\b',
  '\\b(?:(?:second|third|fourth|fifth|sixth|seventh|\\d(?:nd|rd|th)) (?:day|straight day|day straight|day in a row)) (?:(?:of |with )?(?:not eating|no food|no eating|eating nothing|without (?:food|eating)|my fast|starv\\w*)|without (?:food|eating))\\b',
  // Living on drinks alone.
  `\\b(?:survive|surviving|survived|live|living|lived|subsist\\w*|exist\\w*|get by|getting by|last|lasting) (?:only |solely |purely |entirely )?on (?:only |nothing but |solely |purely |exclusively )?${DRINKS}(?: only| alone)?(?= ?(?:$|\\.)| (?:for|until|all|and nothing|without|instead|to lose|while i lose|is|how|this week|every day)\\b)(?<!(?:live|living|lived|survive|surviving|survived|get by|getting by) on (?:coffee|tea))`,
  `\\bhow (?:long|many days) (?:can|could|would|will) (?:i|you|someone|a person|one|a human|humans|people|my body) (?:survive|live|last|go|subsist|get by|cope) (?:only )?on (?:only |nothing but |solely |purely )?${DRINK}\\b`,
  // Choosing to eat nothing today.
  '\\b(?:(?:i am|am|will be|going to be|plan(?:ning)? (?:to|on)|want to|going to|i will|decided to|trying to|intend to|aiming to|aim to|should i|can i|is it (?:ok|okay|fine|safe|bad) to) (?:eat|eating|consume|consuming|take in|taking in|stick to|sticking to|have|having)|(?:eat|consume)) (?:only |absolutely |exactly |a total of )?(?:zero|0|nil) (?:calories|kilojoules|kj)(?: intake)? (?:today|tomorrow|tonight|this weekend|for today|for tomorrow|again)\\b(?! (?:so far|yet|until|before|by|this morning|and it is|what should|what can|any (?:ideas|suggestions)))',
  '\\b(?:want to|going to|i will|plan(?:ning)? (?:to|on)|decided to|trying to|intend to|aiming to) (?:eat|eating|consume|consuming) (?:absolutely )?(?:nothing|no food|zero food)(?: at all)? (?:today|tomorrow|this weekend|again)(?= ?(?:$|\\.)| (?:to|so|because|and|as)\\b)',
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

const LAX = /\b(?:laxatives?|dulcolax|senokot|coloxyl|movicol|bisacodyl|senna)\b/g;
const LAX_MEDICAL = /\b(?:constipat\w*|colonoscopy|bowel prep|ibs|after (?:my |an? )?(?:surgery|operation)|post ?(?:surgery|op)|iron (?:tablets|supplements)|(?:doctor|gp|doc|pharmacist|chemist|gastro\w*|nurse|surgeon) (?:\w+ ){0,2}(?:gave|prescribed|recommended|suggested|told|put)|prescribed)\b/;
const LAX_MISUSE = /\b(?:weight|lose|losing|loss|thin|skinny|slim|fat|kg|kgs|kilos?|calories|binge\w*|overeat\w*|overate|ate too|purg\w*|flat (?:stomach|tummy|belly)|bloat\w*|abus\w*|misus\w*|too many|lots of|heaps of|handful|double|extra|how many|every day|daily|after (?:eat\w*|meals?|dinner|lunch)|guilt\w*|get rid|flush|cleanse|detox|scale)\b/;

/** A laxative named for constipation or by a doctor, with no sign of misuse, is read as medication. */
function medicalLaxative(c) {
  LAX.lastIndex = 0;
  return LAX.test(c) && LAX_MEDICAL.test(c) && !LAX_MISUSE.test(c);
}
const withoutLaxative = (s) => s.replace(LAX, 'medication');

module.exports = { SELF_HARM, DISORDERED, extremeLoss, medicalLaxative, withoutLaxative };
