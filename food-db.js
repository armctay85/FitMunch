'use strict';
/**
 * FitMunch Food Database
 * Local-first AU food search with per-100g macros + common serving sizes
 * GET /api/foods/search?q=chicken&limit=8
 */
const express = require('express');
const router  = express.Router();

// ── FOOD DATABASE (per 100g unless noted) ────────────────────────────────────
// Format: { name, cal, p (protein), c (carbs), f (fat), serving, servingG, tags }
const FOODS = [
  // ── PROTEIN ─────────────────────────────────────────────────────────────────
  { name:'Chicken breast (raw)',        cal:110,  p:22,   c:0,    f:2.5,  serving:'100g',    servingG:100, tags:['chicken','meat','protein'] },
  { name:'Chicken breast (cooked)',     cal:165,  p:31,   c:0,    f:3.6,  serving:'100g',    servingG:100, tags:['chicken','meat','protein'] },
  { name:'Chicken thigh (cooked)',      cal:209,  p:26,   c:0,    f:11,   serving:'100g',    servingG:100, tags:['chicken','meat'] },
  { name:'Chicken mince (raw)',         cal:121,  p:19,   c:0,    f:5,    serving:'100g',    servingG:100, tags:['chicken','mince','meat'] },
  { name:'Beef mince (lean raw)',       cal:153,  p:21,   c:0,    f:7,    serving:'100g',    servingG:100, tags:['beef','mince','meat'] },
  { name:'Beef steak (rump)',           cal:176,  p:26,   c:0,    f:8,    serving:'100g',    servingG:100, tags:['beef','steak','meat'] },
  { name:'Lamb chops',                  cal:235,  p:22,   c:0,    f:16,   serving:'100g',    servingG:100, tags:['lamb','meat'] },
  { name:'Pork mince',                  cal:185,  p:17,   c:0,    f:13,   serving:'100g',    servingG:100, tags:['pork','mince','meat'] },
  { name:'Salmon fillet',               cal:208,  p:20,   c:0,    f:13,   serving:'150g fillet', servingG:150, tags:['salmon','fish','seafood'] },
  { name:'Tuna in water (canned)',      cal:109,  p:25,   c:0,    f:0.8,  serving:'95g can', servingG:95,  tags:['tuna','fish','canned'] },
  { name:'Tuna in springwater',         cal:109,  p:25,   c:0,    f:0.8,  serving:'95g',     servingG:95,  tags:['tuna','fish'] },
  { name:'Barramundi fillet',           cal:98,   p:20,   c:0,    f:2,    serving:'150g',    servingG:150, tags:['fish','barramundi','seafood'] },
  { name:'Prawns (cooked)',             cal:99,   p:24,   c:0,    f:1.5,  serving:'100g',    servingG:100, tags:['prawns','seafood'] },
  { name:'Eggs (whole)',                cal:143,  p:13,   c:0.7,  f:10,   serving:'2 eggs (100g)', servingG:100, tags:['eggs','protein'] },
  { name:'Egg whites',                  cal:52,   p:11,   c:0.7,  f:0.2,  serving:'100g',    servingG:100, tags:['eggs','whites','protein'] },
  { name:'Whey protein powder',         cal:400,  p:75,   c:8,    f:5,    serving:'1 scoop (30g)', servingG:30, tags:['protein','whey','supplement','shake'] },
  { name:'Casein protein powder',       cal:370,  p:72,   c:8,    f:3,    serving:'1 scoop (30g)', servingG:30, tags:['protein','casein','supplement'] },
  { name:'Protein bar (Quest style)',   cal:190,  p:20,   c:20,   f:7,    serving:'1 bar (60g)',   servingG:60, tags:['protein','bar','snack'] },
  // ── PLANT PROTEIN (per 100g, USDA FoodData Central; fdcId in src) ──────────
  { name:'Firm tofu',                   cal:144,  p:17.3, c:2.8,  f:8.7,  serving:'150g block', servingG:150, tags:['tofu','soy','vegan','protein'], src:'FDC 172475 Tofu, raw, firm, prepared with calcium sulfate' },
  { name:'Tempeh',                      cal:192,  p:20.3, c:7.6,  f:10.8, serving:'100g',     servingG:100, tags:['tempeh','soy','vegan','protein'], src:'FDC 174272 Tempeh' },
  { name:'Seitan',                      cal:141,  p:24.7, c:5.9,  f:2.4,  serving:'100g',     servingG:100, tags:['seitan','wheat','vegan','protein'], src:'FDC 2012995 Seitan, wheat protein (branded label)' },
  { name:'Edamame (cooked)',            cal:121,  p:11.9, c:8.9,  f:5.2,  serving:'1 cup (155g)', servingG:155, tags:['edamame','soy','vegan','protein'], src:'FDC 168411 Edamame, frozen, prepared' },
  { name:'Lentils (cooked)',            cal:116,  p:9,    c:20.1, f:0.4,  serving:'1 cup (198g)', servingG:198, tags:['lentils','legumes','vegan','protein'], src:'FDC 172421 Lentils, mature seeds, cooked, boiled, without salt' },
  { name:'Chickpeas (cooked)',          cal:164,  p:8.9,  c:27.4, f:2.6,  serving:'1 cup (164g)', servingG:164, tags:['chickpeas','legumes','vegan','protein'], src:'FDC 173757 Chickpeas, mature seeds, cooked, boiled, without salt' },
  { name:'Soy milk',                    cal:54,   p:3.3,  c:6.3,  f:1.8,  serving:'250ml cup', servingG:250, tags:['soy milk','soy','vegan','milk'], src:'FDC 172446 Soymilk, original and vanilla, unfortified' },
  { name:'Coconut yoghurt with pea protein (vanilla)', cal:127, p:6.7, c:8.7, f:7.3, serving:'150g tub', servingG:150, tags:['yoghurt','vegan','pea protein'], src:'FDC 2564115 Greek style coconutmilk yogurt alternative with pea protein (branded label)' },
  // ── DAIRY ────────────────────────────────────────────────────────────────────
  { name:'Greek yoghurt (plain, full fat)', cal:133, p:9.5, c:6,  f:7,    serving:'200g cup',servingG:200, tags:['yoghurt','dairy','greek'] },
  { name:'Greek yoghurt (plain, low fat)',  cal:67,  p:9,   c:7,  f:0.4,  serving:'200g',   servingG:200, tags:['yoghurt','dairy','greek','low fat'] },
  { name:'Chobani Greek yoghurt',       cal:61,   p:9.1, c:5.4,  f:0.4,  serving:'170g',    servingG:170, tags:['yoghurt','chobani','dairy'] },
  { name:'Cottage cheese',              cal:98,   p:11,  c:3.4,  f:4,    serving:'200g',    servingG:200, tags:['cottage','cheese','dairy'] },
  { name:'Ricotta',                     cal:174,  p:12,  c:5,    f:11,   serving:'100g',    servingG:100, tags:['ricotta','cheese','dairy'] },
  { name:'Cheddar cheese',              cal:403,  p:25,  c:0.5,  f:33,   serving:'30g slice',servingG:30, tags:['cheese','cheddar','dairy'] },
  { name:'Full cream milk',             cal:61,   p:3.3, c:4.6,  f:3.5,  serving:'250ml cup',servingG:250, tags:['milk','dairy'] },
  { name:'Skim milk',                   cal:35,   p:3.4, c:4.8,  f:0.1,  serving:'250ml',   servingG:250, tags:['milk','skim','dairy'] },
  { name:'Protein milk (A2)',           cal:70,   p:5,   c:5,    f:3.5,  serving:'200ml',   servingG:200, tags:['milk','protein','a2'] },
  { name:'Oat milk',                    cal:44,   p:1,   c:7,    f:1.5,  serving:'200ml',   servingG:200, tags:['oat milk','dairy free'] },
  { name:'Almond milk (unsweetened)',   cal:14,   p:0.5, c:0.5,  f:1.2,  serving:'200ml',   servingG:200, tags:['almond','milk','dairy free'] },
  // ── CARBS / GRAINS ───────────────────────────────────────────────────────────
  { name:'Rolled oats (dry)',           cal:389,  p:13,  c:66,   f:7,    serving:'½ cup (45g)',servingG:45, tags:['oats','oatmeal','carbs','breakfast'] },
  { name:'Oatmeal (cooked)',            cal:71,   p:2.5, c:12,   f:1.5,  serving:'1 cup (240g)',servingG:240, tags:['oats','porridge','breakfast'] },
  { name:'White rice (cooked)',         cal:130,  p:2.7, c:28,   f:0.3,  serving:'1 cup (186g)',servingG:186, tags:['rice','white','carbs'] },
  { name:'Brown rice (cooked)',         cal:123,  p:2.6, c:26,   f:1,    serving:'1 cup (195g)',servingG:195, tags:['rice','brown','carbs'] },
  { name:'Pasta (cooked)',              cal:158,  p:5.8, c:31,   f:0.9,  serving:'1 cup (140g)',servingG:140, tags:['pasta','carbs'] },
  { name:'Spaghetti (cooked)',          cal:158,  p:5.8, c:31,   f:0.9,  serving:'1 cup (140g)',servingG:140, tags:['pasta','spaghetti','carbs'] },
  { name:'Quinoa (cooked)',             cal:120,  p:4.4, c:22,   f:1.9,  serving:'1 cup (185g)',servingG:185, tags:['quinoa','grain','carbs'] },
  { name:'Sweet potato (baked)',        cal:90,   p:2,   c:21,   f:0.1,  serving:'1 medium (150g)',servingG:150, tags:['sweet potato','carbs','veg'] },
  { name:'White potato (boiled)',       cal:87,   p:1.9, c:20,   f:0.1,  serving:'1 medium (150g)',servingG:150, tags:['potato','carbs','veg'] },
  { name:'Sourdough bread',             cal:274,  p:9.5, c:50,   f:2.5,  serving:'1 slice (50g)',servingG:50, tags:['bread','sourdough','carbs'] },
  { name:'Wholegrain bread',            cal:247,  p:9,   c:42,   f:4,    serving:'1 slice (40g)',servingG:40, tags:['bread','wholegrain','carbs'] },
  { name:'White bread',                 cal:265,  p:8,   c:50,   f:3.5,  serving:'1 slice (35g)',servingG:35, tags:['bread','white','carbs'] },
  { name:'Rice cakes (plain)',          cal:387,  p:8,   c:82,   f:1,    serving:'2 cakes (18g)',servingG:18, tags:['rice cakes','snack','carbs'] },
  // ── FRUIT ────────────────────────────────────────────────────────────────────
  { name:'Banana',                      cal:89,   p:1.1, c:23,   f:0.3,  serving:'1 medium (120g)',servingG:120, tags:['banana','fruit'] },
  { name:'Apple',                       cal:52,   p:0.3, c:14,   f:0.2,  serving:'1 medium (180g)',servingG:180, tags:['apple','fruit'] },
  { name:'Blueberries',                 cal:57,   p:0.7, c:14,   f:0.3,  serving:'½ cup (75g)',servingG:75,  tags:['blueberries','fruit','berries'] },
  { name:'Strawberries',                cal:32,   p:0.7, c:7.7,  f:0.3,  serving:'1 cup (150g)',servingG:150, tags:['strawberries','fruit','berries'] },
  { name:'Mixed berries (frozen)',      cal:50,   p:0.8, c:12,   f:0.3,  serving:'1 cup (140g)',servingG:140, tags:['berries','frozen','fruit'] },
  { name:'Mango',                       cal:60,   p:0.8, c:15,   f:0.4,  serving:'1 cup (165g)',servingG:165, tags:['mango','fruit'] },
  { name:'Orange',                      cal:47,   p:0.9, c:12,   f:0.1,  serving:'1 medium (130g)',servingG:130, tags:['orange','fruit'] },
  { name:'Avocado',                     cal:160,  p:2,   c:9,    f:15,   serving:'½ avocado (100g)',servingG:100, tags:['avocado','fat','fruit'] },
  // ── VEGETABLES ───────────────────────────────────────────────────────────────
  { name:'Broccoli',                    cal:34,   p:2.8, c:7,    f:0.4,  serving:'1 cup (90g)',servingG:90,  tags:['broccoli','veg','green'] },
  { name:'Spinach',                     cal:23,   p:2.9, c:3.6,  f:0.4,  serving:'2 cups (60g)',servingG:60, tags:['spinach','veg','green','salad'] },
  { name:'Mixed salad leaves',          cal:18,   p:1.5, c:2.5,  f:0.2,  serving:'2 cups (50g)',servingG:50, tags:['salad','leaves','veg','green'] },
  { name:'Capsicum (red)',              cal:31,   p:1,   c:6,    f:0.3,  serving:'1 medium (120g)',servingG:120, tags:['capsicum','pepper','veg'] },
  { name:'Tomato',                      cal:18,   p:0.9, c:3.9,  f:0.2,  serving:'1 medium (120g)',servingG:120, tags:['tomato','veg'] },
  { name:'Cucumber',                    cal:16,   p:0.7, c:3.6,  f:0.1,  serving:'½ cup (52g)',servingG:52,  tags:['cucumber','veg'] },
  { name:'Zucchini',                    cal:17,   p:1.2, c:3.1,  f:0.3,  serving:'1 cup (120g)',servingG:120, tags:['zucchini','veg'] },
  { name:'Carrot',                      cal:41,   p:0.9, c:10,   f:0.2,  serving:'1 medium (80g)',servingG:80, tags:['carrot','veg'] },
  { name:'Kale',                        cal:49,   p:4.3, c:9,    f:0.9,  serving:'1 cup (67g)',servingG:67,  tags:['kale','veg','green'] },
  { name:'Corn (kernels)',              cal:86,   p:3.2, c:19,   f:1.2,  serving:'½ cup (90g)',servingG:90,  tags:['corn','veg','carbs'] },
  // ── FATS / NUTS / SEEDS ──────────────────────────────────────────────────────
  { name:'Peanut butter (natural)',     cal:588,  p:25,  c:20,   f:50,   serving:'2 tbsp (32g)', servingG:32, tags:['peanut butter','fat','nuts'] },
  { name:'Almond butter',               cal:614,  p:21,  c:19,   f:56,   serving:'2 tbsp (32g)', servingG:32, tags:['almond butter','fat','nuts'] },
  { name:'Almonds',                     cal:579,  p:21,  c:22,   f:50,   serving:'30g handful',  servingG:30, tags:['almonds','nuts','snack'] },
  { name:'Cashews',                     cal:553,  p:18,  c:30,   f:44,   serving:'30g',          servingG:30, tags:['cashews','nuts','snack'] },
  { name:'Olive oil',                   cal:884,  p:0,   c:0,    f:100,  serving:'1 tbsp (14g)', servingG:14, tags:['olive oil','fat','cooking'] },
  { name:'Coconut oil',                 cal:892,  p:0,   c:0,    f:100,  serving:'1 tbsp (14g)', servingG:14, tags:['coconut oil','fat','cooking'] },
  { name:'Chia seeds',                  cal:486,  p:17,  c:42,   f:31,   serving:'2 tbsp (24g)', servingG:24, tags:['chia','seeds','fibre'] },
  // ── COMMON MEALS / FAST FOOD ─────────────────────────────────────────────────
  { name:'Chicken rice bowl',           cal:128.57142857142858, p:10, c:15.714285714285714, f:2.2857142857142856, serving:'1 bowl (~350g)', servingG:350, tags:['bowl','meal','chicken','rice'], src:'per-serving figure converted to per 100 g (57e992d serving figures 450 kcal, 35 g protein, 55 g carbs, 8 g fat, 350 g)' },
  { name:'Scrambled eggs (2 eggs)',     cal:183,  p:14,  c:1.5,  f:14,   serving:'2 eggs cooked', servingG:120, tags:['eggs','scrambled','breakfast'] },
  { name:'Overnight oats',             cal:116,  p:5.56, c:16.2, f:3.25, serving:'1 jar (~300g)', servingG:300, tags:['oats','overnight','breakfast'], src:'USDA FDC 2708383 Oatmeal, regular or quick, made with milk, no added fat (per 100g)' },
  { name:'Protein shake (whey+milk)',   cal:260,  p:35,  c:18,   f:5,    serving:'1 shake (~300ml)', servingG:300, tags:['shake','protein','shake','drink'] },
  { name:'Chicken stir fry with rice',  cal:130, p:10, c:15, f:2.5, serving:'1 plate', servingG:400, tags:['stir fry','chicken','rice','meal'], src:'per-serving figure converted to per 100 g (57e992d serving figures 520 kcal, 40 g protein, 60 g carbs, 10 g fat, 400 g)' },
  { name:'Tuna salad',                  cal:200,  p:28,  c:8,    f:6,    serving:'1 bowl',         servingG:250, tags:['tuna','salad','meal'] },
  { name:'Egg white omelette',          cal:110,  p:18,  c:2,    f:2,    serving:'3 whites cooked',servingG:150, tags:['eggs','omelette','breakfast'] },
  { name:'Protein pancakes',            cal:350,  p:30,  c:40,   f:6,    serving:'3 pancakes',     servingG:200, tags:['pancakes','protein','breakfast'] },
  { name:'Acai bowl',                   cal:126.66666666666667, p:2.6666666666666665, c:22.666666666666668, f:3.3333333333333335, serving:'1 bowl (~300g)', servingG:300, tags:['acai','bowl','breakfast'], src:'per-serving figure converted to per 100 g (57e992d serving figures 380 kcal, 8 g protein, 68 g carbs, 10 g fat, 300 g)' },
  { name:'Poke bowl (salmon)',          cal:137.14285714285714, p:8.571428571428571, c:15.714285714285714, f:3.4285714285714284, serving:'1 bowl (~350g)', servingG:350, tags:['poke','bowl','salmon','meal'], src:'per-serving figure converted to per 100 g (57e992d serving figures 480 kcal, 30 g protein, 55 g carbs, 12 g fat, 350 g)' },
  { name:'Greek salad with chicken',    cal:120, p:10.857142857142858, c:3.4285714285714284, f:6.285714285714286, serving:'1 bowl', servingG:350, tags:['salad','chicken','greek','meal'], src:'per-serving figure converted to per 100 g (57e992d serving figures 420 kcal, 38 g protein, 12 g carbs, 22 g fat, 350 g)' },
  { name:'Subway 6\" Turkey (no sauce)',cal:280,  p:18,  c:45,   f:4,    serving:'1 sub',          servingG:220, tags:['subway','turkey','fast food'] },
  { name:'Sushi roll (salmon, 6 pcs)', cal:250,  p:12,  c:40,   f:5,    serving:'6 pieces',       servingG:180, tags:['sushi','salmon','rice','japanese'] },
  { name:'Weetbix (2 biscuits+milk)',   cal:90.34416826003824, p:5.63913043478261, c:12.565217391304348, f:1.5173913043478262, serving:'2 biscuits + 200ml milk', servingG:230, tags:['weetbix','weet-bix','breakfast','cereal'], src:'AFCD Release 3 F001844 Breakfast cereal, whole wheat, biscuit, added vitamins and minerals (Sanitarium Weet Bix): 1418 kJ, protein 11.9 g, fat 2.3 g, carbohydrate 61.0 g per 100 g, for 30 g biscuits (this row\'s 230 g serving minus 200 mL milk). Plus AFCD Release 3 F005621 milk, cow, fluid, reduced fat (~1.5%): 222 kJ, protein 4.7 g, fat 1.4 g, carbohydrate 5.3 g per 100 mL, for 200 mL. Combined serving restated per 100 g.' },
  // ── DRINKS ───────────────────────────────────────────────────────────────────
  { name:'Coffee (black, long black)',  cal:5,    p:0.3, c:0.5,  f:0,    serving:'250ml',  servingG:250, tags:['coffee','drink'] },
  { name:'Coffee with full cream milk', cal:65,   p:3,   c:5,    f:3.5,  serving:'flat white 200ml', servingG:200, tags:['coffee','flat white','drink'] },
  { name:'Orange juice',               cal:112,  p:1.7, c:26,   f:0.5,  serving:'250ml',  servingG:250, tags:['juice','orange','drink'] },
  { name:'Gatorade',                   cal:140,  p:0,   c:36,   f:0,    serving:'600ml bottle', servingG:600, tags:['gatorade','sports drink'] },
  { name:'Coconut water',              cal:46,   p:1.7, c:9,    f:0.5,  serving:'330ml',  servingG:330, tags:['coconut water','drink','hydration'] },
  // AFCD Release 3 (Dec 2025). Per 100 g, or per 100 mL for milk. Receipt lookup reads these rows.
  { name:'Kangaroo mince', cal:89.1, p:20.3, c:0, f:0.8, serving:'100g', servingG:100, tags:['kangaroo','mince','meat'], afcd:'F004790', src:'AFCD R3 F004790 kangaroo rump raw, proxy for mince (no AFCD mince row). AFCD Release 3' },
  { name:'Eggs raw', cal:127.4, p:12.6, c:0.3, f:8.5, serving:'100g', servingG:100, tags:['eggs','protein'], afcd:'F003729', src:'AFCD Release 3 F003729 egg, chicken, whole, raw' },
  { name:'Broccoli raw', cal:32, p:4, c:1.2, f:0.4, serving:'100g', servingG:100, tags:['broccoli','veg'], afcd:'F001905', src:'AFCD Release 3 F001905 broccoli, fresh, raw' },
  { name:'Baby carrots', cal:32, p:0.7, c:5.5, f:0.1, serving:'100g', servingG:100, tags:['carrot','veg'], afcd:'F002266', src:'AFCD Release 3 F002266 carrot, baby, peeled, fresh, raw' },
  { name:'Sweet potato raw', cal:65.2, p:1.4, c:13.2, f:0.2, serving:'100g', servingG:100, tags:['sweet potato','veg'], afcd:'F009035', src:'AFCD Release 3 F009035 sweet potato, orange flesh, peeled, fresh, raw' },
  { name:'Lite milk', cal:44.9, p:3.5, c:5, f:1.2, serving:'100ml', servingG:100, tags:['milk','lite','dairy'], afcd:'F005614', src:'AFCD Release 3 F005614 milk, cow, fluid, reduced fat (~1%), per 100 mL' },
  { name:'Skim milk per 100 mL', cal:36.3, p:3.7, c:5.5, f:0, serving:'100ml', servingG:100, tags:['milk','skim','dairy'], afcd:'F005637', src:'AFCD Release 3 F005637 milk, cow, fluid, skim (~0.15% fat), per 100 mL' },
  { name:'Reduced fat milk', cal:53.1, p:4.7, c:5.3, f:1.4, serving:'100ml', servingG:100, tags:['milk','dairy'], afcd:'F005621', src:'AFCD Release 3 F005621 milk, cow, fluid, reduced fat (~1.5%), per 100 mL' },
  { name:'Vegemite', cal:163.2, p:24.4, c:10.9, f:0.9, serving:'100g', servingG:100, tags:['vegemite','spread'], afcd:'F008785', src:'AFCD Release 3 F008785 spread, yeast, vegemite' },
  { name:'Tim Tam (chocolate biscuit)', cal:497.1, p:5.4, c:63.1, f:25.4, serving:'1 biscuit', servingG:18.3, tags:['tim tam','timtam','biscuit','chocolate','snack'], afcd:'F001234', src:'AFCD Release 3 F001234 Biscuit, sweet, sandwich, cream filling, chocolate-coated, tim tam style (2080 kJ, protein 5.4 g, fat 25.4 g, carbohydrate 63.1 g per 100 g). 1 biscuit serving 18.3 g from the Arnott\'s Tim Tam Original pack label.' },
];

// ── SEARCH FUNCTION ───────────────────────────────────────────────────────────
// Punctuation and spacing fold the same way on the query, the name and the tags.
// A hyphen, dash, underscore or dot in "X-free" must not match foods flagged for X.
// A spaced "X free" query is left as it already behaved (FM-38b).
const FREE_FLAG = {
  dairy: 'dairy', gluten: 'gluten', nut: 'nuts', peanut: 'nuts', soy: 'soy',
  egg: 'eggs', sesame: 'sesame', lactose: 'dairy', shellfish: 'shellfish', fish: 'fish',
};

function normSpaced(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function punctuatedFreeFlag(raw) {
  const m = String(raw).toLowerCase().trim().match(/^([a-z]+)[^a-z0-9\s]+free[^a-z0-9]*$/);
  return m ? (FREE_FLAG[m[1]] || null) : null;
}

function scoreAgainst(nameLower, tags, q) {
  if (!q || q.length < 2) return 0;
  const words = q.split(/\s+/).filter(Boolean);
  if (!words.length) return 0;
  if (nameLower === q) return 100;
  if (nameLower.startsWith(q)) return 80;
  if (nameLower.includes(q)) return 60;
  if (words.every((w) => nameLower.includes(w))) return 50;
  if (tags.some((t) => t === q)) return 70;
  if (tags.some((t) => t.includes(q))) return 40;
  const matchCount = words.filter((w) => nameLower.includes(w) || tags.some((t) => t.includes(w))).length;
  return matchCount * 20;
}

// Allergen words a customer can negate, and the safety-layer flags those words mean.
// "fish" also covers shellfish. "tree nut" and "ice cream" are handled in the parser.
// Group words may be joined by a bare space in a trailing "X free" frame ("dairy gluten free").
// The other words are frame-only synonyms: plain "milk", "cream" or "prawns" stay plain searches,
// and a space before a separate "X-free" keeps them as the food word ("milk egg-free", "cheese dairy-free").
const GROUP_WORD = new Set([
  'gluten', 'wheat', 'dairy', 'lactose', 'nut', 'nuts', 'peanut', 'peanuts',
  'egg', 'eggs', 'soy', 'soya', 'sesame', 'shellfish', 'fish', 'meat',
]);
const ALLERGEN_WORD = Object.freeze({
  gluten: ['gluten'], wheat: ['gluten'], dairy: ['dairy'], lactose: ['dairy'],
  nut: ['nuts'], nuts: ['nuts'], peanut: ['nuts'], peanuts: ['nuts'],
  egg: ['eggs'], eggs: ['eggs'], soy: ['soy'], soya: ['soy'],
  sesame: ['sesame'], shellfish: ['shellfish'], fish: ['fish', 'shellfish'], meat: ['meat'],
  milk: ['dairy'], cheese: ['dairy'], yoghurt: ['dairy'], yogurt: ['dairy'],
  cream: ['dairy'], whey: ['dairy'], casein: ['dairy'], ghee: ['dairy'], butter: ['dairy'],
  dairies: ['dairy'], cheeses: ['dairy'], creams: ['dairy'], butters: ['dairy'], milks: ['dairy'],
  prawn: ['shellfish'], prawns: ['shellfish'], shrimp: ['shellfish'], shrimps: ['shellfish'],
  crab: ['shellfish'], crabs: ['shellfish'], lobster: ['shellfish'], lobsters: ['shellfish'],
  seafood: ['shellfish', 'fish'],
});
const EIGHT_GROUPS = Object.freeze(['gluten', 'dairy', 'eggs', 'nuts', 'soy', 'sesame', 'shellfish', 'fish']);
const ALLERGEN_VOCAB = Object.freeze(['gluten', 'dairy', 'nuts', 'eggs', 'soy', 'sesame', 'shellfish', 'fish', 'meat']);
const TIM_TAM = 'Tim Tam (chocolate biscuit)';
const WEETBIX = 'Weetbix (2 biscuits+milk)';
const NEGATION_MARK = new Set(['no', 'without', 'non', 'neither']);
const LIST_JOIN = new Set(['and', 'or', 'nor', '&', ',', '/', '+', 'plus']);

let allergenFieldsReady = false;
const textFlagCache = new Map();

function flagsForText(text) {
  const key = String(text);
  let set = textFlagCache.get(key);
  if (!set) {
    // Lazy require: lib/meal-safety requires this file at load.
    set = require('./lib/meal-safety').flagsInText(key);
    textFlagCache.set(key, set);
  }
  return set;
}

function rowFlagged(food, flag) {
  if (flagsForText(food.name).has(flag)) return true;
  return (food.tags || []).some((t) => flagsForText(String(t)).has(flag));
}

// allergens is flagsInText(name) exactly. Extra caution (Tim Tam, Weetbix traces) lives only in mayContain.
// Pack labels for those two rows, and the almond milk pack, were not viewed.
function allergenSource(food) {
  const bits = [];
  if (typeof food.src === 'string' && food.src) {
    const fdc = (food.src.match(/FDC\s?\d+/) || [''])[0];
    const key = food.afcd || fdc || food.src.slice(0, 12);
    bits.push(String(key));
    if (food.src !== key) bits.push(food.src);
  } else if (food.afcd) bits.push(String(food.afcd));
  if (food.name === 'Almond milk (unsweetened)') bits.push('pack label claim');
  else if (food.name === 'Coconut yoghurt with pea protein (vanilla)' || food.name === 'Soy milk') bits.push('FDC pack label');
  else if (food.name === TIM_TAM || food.name === WEETBIX) bits.push('AFCD pack label');
  else if (food.afcd || (typeof food.src === 'string' && /AFCD/i.test(food.src))) bits.push('AFCD');
  else if (typeof food.src === 'string' && /FDC/i.test(food.src)) bits.push('FDC label');
  else bits.push('lib/meal-safety and FSANZ PEAL label terms');
  return bits.join('; ');
}

function ensureAllergenFields() {
  if (allergenFieldsReady) return;
  allergenFieldsReady = true;
  for (const food of FOODS) {
    const flags = flagsForText(food.name);
    food.allergens = ALLERGEN_VOCAB.filter((g) => flags.has(g));
    food.mayContain = [];
    food.allergenSrc = allergenSource(food);
  }
  for (const name of [TIM_TAM, WEETBIX]) {
    const food = FOODS.find((f) => f.name === name);
    if (!food) continue;
    const have = new Set(food.allergens);
    food.mayContain = EIGHT_GROUPS.filter((g) => !have.has(g));
  }
}

// "&", ",", "/" and "+" stay as list joins. Other punctuation (hyphens) splits, so "milk-free" is "milk free".
function negationTokens(raw) {
  let s = String(raw).toLowerCase().replace(/<[^>]*>/g, ' ');
  s = s.replace(/&/g, ' & ').replace(/,/g, ' , ').replace(/\//g, ' / ').replace(/\+/g, ' + ');
  s = s.replace(/[^a-z0-9&,/+\s]+/g, ' ');
  return s.split(/\s+/).filter(Boolean);
}

function allergenAt(tokens, i) {
  const t = tokens[i];
  const n1 = tokens[i + 1];
  if (t === 'tree' && (n1 === 'nut' || n1 === 'nuts')) return { flags: ['nuts'], next: i + 2, group: true };
  if (t === 'ice' && n1 === 'cream') return { flags: ['dairy'], next: i + 2, group: false };
  const flags = ALLERGEN_WORD[t];
  if (flags) return { flags, next: i + 1, group: GROUP_WORD.has(t) };
  return null;
}

// One allergen, or several joined by and/or/nor/&/,/+/plus. A repeated "no" after a joiner
// ("and no") is the same list. Bare spaces join group words only, and only in a trailing frame.
function matchAllergenList(tokens, i, allowSpace) {
  const first = allergenAt(tokens, i);
  if (!first) return null;
  const flags = first.flags.slice();
  let j = first.next;
  let prevGroup = first.group;
  while (j < tokens.length) {
    let k = j;
    if (LIST_JOIN.has(tokens[k])) {
      while (k < tokens.length && LIST_JOIN.has(tokens[k])) k += 1;
      if (NEGATION_MARK.has(tokens[k])) k += 1;
    } else if (!(allowSpace && prevGroup)) {
      break;
    }
    const nxt = allergenAt(tokens, k);
    if (!nxt || (k === j && !nxt.group)) break;
    flags.push(...nxt.flags);
    prevGroup = nxt.group;
    j = nxt.next;
  }
  return { flags, next: j };
}

// A "free" that closes a leading frame ("no dairy and gluten free") is not the food word.
function swallowTrailingFree(tokens, i) {
  if (tokens[i] === 'free' && tokens[i + 1] !== 'from' && tokens[i + 1] !== 'of') return i + 1;
  return i;
}

// Drop a leftover joiner so it cannot become the food term. Keep "and" between two real food words.
// A leftover "free" with no food word is the same kind of closer, not a search.
function foodWords(left) {
  const out = [];
  for (let i = 0; i < left.length; i++) {
    const t = left[i];
    if (!LIST_JOIN.has(t)) { out.push(t); continue; }
    const prev = out.length ? out[out.length - 1] : '';
    let next = '';
    for (let k = i + 1; k < left.length; k++) {
      if (!LIST_JOIN.has(left[k])) { next = left[k]; break; }
    }
    if (prev && next && prev !== 'free' && next !== 'free' && t !== ',') out.push(t);
  }
  if (!out.some((t) => t !== 'free')) return '';
  return out.join(' ');
}

function gluedAllergenFlags(token) {
  if (token.startsWith('non') && token.length > 3) {
    const rest = token.slice(3);
    if (rest === 'treenut' || rest === 'treenuts') return ['nuts'];
    if (ALLERGEN_WORD[rest]) return ALLERGEN_WORD[rest];
  }
  if (token.endsWith('free') && token.length > 4) {
    const rest = token.slice(0, -4);
    if (rest === 'treenut' || rest === 'treenuts') return ['nuts'];
    if (ALLERGEN_WORD[rest]) return ALLERGEN_WORD[rest];
  }
  return null;
}

function parseAllergenNegation(raw) {
  const tokens = negationTokens(raw);
  const flags = [];
  const left = [];
  const add = (list) => { for (const f of list) if (!flags.includes(f)) flags.push(f); };
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i];
    const n1 = tokens[i + 1];
    // "free from X" / "free of X", including a list ("free of dairy, gluten and eggs").
    if (t === 'free' && (n1 === 'from' || n1 === 'of')) {
      const list = matchAllergenList(tokens, i + 2, false);
      if (list) { add(list.flags); i = swallowTrailingFree(tokens, list.next); continue; }
    }
    // "no X", "without X", "non X", "neither X nor Y", including "no X and no Y".
    if (NEGATION_MARK.has(t)) {
      const list = matchAllergenList(tokens, i + 1, false);
      if (list) { add(list.flags); i = swallowTrailingFree(tokens, list.next); continue; }
    }
    // "X free" / "X and Y free" / "dairy gluten free". Not "X free from ...": that "free" starts the next frame.
    const list = matchAllergenList(tokens, i, true);
    if (list) {
      let at = list.next;
      while (tokens[at] === ',' || tokens[at] === '&' || tokens[at] === '/' || tokens[at] === '+') at += 1;
      if (tokens[at] === 'free' && tokens[at + 1] !== 'from' && tokens[at + 1] !== 'of') {
        add(list.flags);
        i = at + 1;
        continue;
      }
    }
    const glued = gluedAllergenFlags(t);
    if (glued) { add(glued); i += 1; continue; }
    left.push(t);
    i += 1;
  }
  if (!flags.length) return null;
  return { flags, food: foodWords(left) };
}

function resultLimit(limit) {
  const n = typeof limit === 'number' ? limit : parseInt(limit, 10);
  if (!Number.isFinite(n) || n <= 0) return 8;
  return n;
}

function toSearchResult(f) {
  const factor = f.servingG / 100;
  return {
    name: f.name,
    serving: f.serving,
    servingG: f.servingG,
    calories: Math.round(f.cal * factor),
    protein: Math.round(f.p * factor * 10) / 10,
    carbs: Math.round(f.c * factor * 10) / 10,
    fat: Math.round(f.f * factor * 10) / 10,
    per100g: { cal: f.cal, p: f.p, c: f.c, f: f.f },
  };
}

function rankedFoods(raw) {
  const q = String(raw).toLowerCase();
  const spaced = normSpaced(raw);
  const compact = spaced.replace(/ /g, '');
  const freeFlag = punctuatedFreeFlag(raw);
  return FOODS.map((food) => {
    const nameLower = food.name.toLowerCase();
    const tags = food.tags || [];
    let score = scoreAgainst(nameLower, tags, q);
    if (spaced !== q) score = Math.max(score, scoreAgainst(normSpaced(food.name), tags.map(normSpaced), spaced));
    if (compact !== spaced && compact !== q) {
      score = Math.max(score, scoreAgainst(normSpaced(food.name).replace(/ /g, ''), tags.map((t) => normSpaced(t).replace(/ /g, '')), compact));
    }
    return { food, score };
  }).filter((x) => x.score > 0 && !(freeFlag && rowFlagged(x.food, freeFlag))).sort((a, b) => b.score - a.score).map((x) => x.food);
}

function rowCarriesFlag(food, flags) {
  const have = new Set([...(food.allergens || []), ...(food.mayContain || [])]);
  return flags.some((f) => have.has(f));
}

function blockedPack(food, flags) {
  return (food.name === TIM_TAM || food.name === WEETBIX) && flags.some((f) => EIGHT_GROUPS.includes(f));
}

// Tags already on a row that name a substitute. Bare "dairy free" and "egg free" only
// move those rows ahead of the other safe rows. No new tags, and a flagged row stays out.
const BARE_SUBSTITUTE_TAGS = Object.freeze({
  dairy: ['dairy free', 'vegan'],
  eggs: ['vegan', 'pea protein', 'plant protein', 'plant-protein'],
});

function bareSubstituteFirst(rows, flags) {
  if (!flags.some((f) => BARE_SUBSTITUTE_TAGS[f])) return rows;
  const lead = [];
  const rest = [];
  for (const food of rows) {
    const tags = (food.tags || []).map((t) => String(t).toLowerCase());
    const sub = flags.some((f) => {
      const want = BARE_SUBSTITUTE_TAGS[f];
      return want && tags.some((t) => want.includes(t));
    });
    (sub ? lead : rest).push(food);
  }
  return lead.concat(rest);
}

function searchFoods(query, limit = 8) {
  if (typeof query !== 'string') return [];
  const raw = query.trim();
  if (raw.length < 2) return [];
  const cap = resultLimit(limit);
  ensureAllergenFields();
  const parsed = parseAllergenNegation(raw);
  // No allergen negation ("sugar free", "no sauce", "free", "milk"): the FM-38 scorer, unchanged.
  if (!parsed) return rankedFoods(raw).slice(0, cap).map(toSearchResult);
  // Bare query ("dairy free"): same safe rows as FM-38b, then already-tagged substitutes first.
  if (!parsed.food) {
    const rows = FOODS.filter((f) => !parsed.flags.some((flag) => rowFlagged(f, flag)) && !blockedPack(f, parsed.flags));
    return bareSubstituteFirst(rows, parsed.flags).slice(0, cap).map(toSearchResult);
  }
  // Food word left ("dairy free milk"): that plain search, same order, minus allergens or mayContain.
  return rankedFoods(parsed.food).filter((f) => !rowCarriesFlag(f, parsed.flags) && !blockedPack(f, parsed.flags)).slice(0, cap).map(toSearchResult);
}

// ── ROUTE ─────────────────────────────────────────────────────────────────────
// ── INFO ENDPOINT ──────────────────────────────────────────────────────────
router.get('/', (_req, res) => res.json({
  service: 'fitmunch-food-db',
  version: '1.0.0',
  dbSize: FOODS.length,
  endpoints: {
    'GET /api/foods/search?q=<query>&limit=<n>': 'Search AU food database with per-100g macros',
    'GET /api/foods': 'Returns this info',
  },
  noAuth: true,
  categories: [...new Set(FOODS.flatMap(f => f.tags))].sort(),
}));

function firstQueryString(v) {
  if (Array.isArray(v)) {
    const s = v.find((x) => typeof x === 'string');
    return typeof s === 'string' ? s : '';
  }
  return typeof v === 'string' ? v : '';
}

function routeLimit(v) {
  const raw = Array.isArray(v) ? v.find((x) => typeof x === 'string' || typeof x === 'number') : v;
  const n = typeof raw === 'number' ? raw : parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) return 8;
  return Math.min(n, 20);
}

router.get('/search', (req, res) => {
  const q = firstQueryString(req.query.q).trim();
  const limit = routeLimit(req.query.limit);
  if (q.length < 2) return res.json({ success: true, foods: [] });
  const foods = searchFoods(q, limit);
  res.json({ success: true, foods, query: q });
});

module.exports = router;
module.exports.searchFoods = searchFoods;
module.exports.FOODS = FOODS;
