'use strict';

/**
 * Deterministic workout plan for when every AI provider fails, and for a
 * filtered diet or allergy profile. No network and no credit.
 * Each planner goal has its own exercises, and each of those has gym, home
 * and bodyweight variants at beginner, intermediate and advanced.
 * lose_weight and fat_loss share one program. general and general_fitness share one.
 * An unknown goal still gets a full-body program for the same equipment and level.
 * Exercise names stay food-free (exact food-lexicon hits and the diet-guard food words).
 */
const NOTICE = "The AI didn't answer, so this program was built from FitMunch's training template. It didn't use an AI credit.";
const FOOD_WORD = /\b(meal|snack|breakfast|lunch|dinner|shake|whey|protein powder|peanut|almond|nut|egg|milk|chicken|beef|fish|bread|oats?|rice|calorie|kcal)\b/i;
const NOT_BODYWEIGHT = /\b(barbell|machine|cable|kettlebell|erg|rope|bike|box|weighted|smith|leg press|lat pull-?down|bench press|dumbbell|band)\b/i;
const NOT_HOME = /\b(barbell|machine|cable|kettlebell|erg|rope|bike|smith|leg press|lat pull-?down)\b/i;
const NOT_BEGINNER = /\b(competition|paused|deficit|snatch-grip|snatch grip|weighted|jump|jumping|burpee|box)\b/i;

const move = (name, sets, reps) => [name, sets, reps];

const PROGRAMS = {
  muscle_gain: {
    planName: (days) => `${days}-day hypertrophy program`,
    lead: 'A hypertrophy program from FitMunch, with compounds first and a little extra volume for growth.',
    titles: ['Hypertrophy A', 'Hypertrophy B', 'Hypertrophy C'],
    gym: {
      beginner: [
        [move('Goblet squat', 3, '8-12'), move('Machine chest press', 3, '8-12'), move('Seated cable row', 3, '8-12'), move('Leg curl', 3, '10-12'), move('Machine shoulder press', 3, '8-12')],
        [move('Hack squat', 3, '8-12'), move('Incline machine press', 3, '8-12'), move('Lat pulldown', 3, '8-12'), move('Hip thrust', 3, '10-12'), move('Cable fly', 3, '12-15')],
        [move('Walking lunge', 3, '8-12 each leg'), move('Dumbbell shoulder press', 3, '8-12'), move('Chest-supported row', 3, '8-12'), move('Glute bridge', 3, '10-12'), move('Plank', 3, '20-40 s')],
      ],
      intermediate: [
        [move('Barbell back squat', 4, '6-10'), move('Bench press', 4, '6-10'), move('Chest-supported row', 3, '8-12'), move('Romanian deadlift', 3, '8-10'), move('Lateral raise', 3, '12-15')],
        [move('Leg press', 3, '10-12'), move('Incline dumbbell press', 3, '8-12'), move('Lat pulldown', 3, '8-12'), move('Seated leg curl', 3, '10-12'), move('Cable fly', 3, '12-15')],
        [move('Walking lunge', 3, '8-10 each leg'), move('Dumbbell shoulder press', 3, '8-12'), move('Seated cable row', 3, '8-12'), move('Hip thrust', 3, '8-12'), move('Hammer curl', 3, '10-12')],
      ],
      advanced: [
        [move('Front squat', 4, '6-8'), move('Close-grip bench press', 4, '6-8'), move('Pendlay row', 4, '6-8'), move('Conventional deadlift', 3, '5-8'), move('Weighted pull-up', 4, '6-8')],
        [move('Bulgarian split squat', 3, '8-10 each leg'), move('Incline barbell press', 4, '6-8'), move('Lat pulldown', 3, '8-10'), move('Barbell hip thrust', 3, '6-10'), move('Cable fly', 3, '10-15')],
        [move('Walking lunge', 3, '6-8 each leg'), move('Dumbbell shoulder press', 3, '6-10'), move('Chest-supported row', 3, '6-10'), move('Dip', 3, '8-12'), move('Lateral raise', 3, '10-15')],
      ],
    },
    home: {
      beginner: [
        [move('Goblet squat', 3, '8-12'), move('Knee push-up', 3, '8-12'), move('Band row', 3, '8-12'), move('Dumbbell hip hinge', 3, '8-12'), move('Band pull-apart', 3, '12-15')],
        [move('Split squat', 3, '8-12 each leg'), move('Dumbbell floor press', 3, '8-12'), move('Band face pull', 3, '12-15'), move('Glute bridge', 3, '10-12'), move('Side plank', 3, '20-30 s each side')],
        [move('Reverse lunge', 3, '8-12 each leg'), move('Seated dumbbell press', 3, '8-12'), move('Superman hold', 3, '20-30 s'), move('Bird dog', 3, '8 each side'), move('Dead bug', 3, '8 each side')],
      ],
      intermediate: [
        [move('Dumbbell bench press', 3, '8-12'), move('One-arm dumbbell row', 3, '8-12'), move('Dumbbell Romanian deadlift', 3, '8-10'), move('Goblet squat', 3, '8-12'), move('Dumbbell lateral raise', 3, '12-15')],
        [move('Dumbbell split squat', 3, '8-10 each leg'), move('Dumbbell floor press', 3, '8-12'), move('Band pull-apart', 3, '12-15'), move('Dumbbell hip thrust', 3, '8-12'), move('Hammer curl', 3, '10-12')],
        [move('Reverse lunge', 3, '8-10 each leg'), move('Dumbbell shoulder press', 3, '8-12'), move('Band row', 3, '8-12'), move('Single-leg glute bridge', 3, '8-12 each side'), move('Dumbbell biceps raise', 3, '10-12')],
      ],
      advanced: [
        [move('Bulgarian split squat', 3, '8-10 each leg'), move('Dumbbell bench press', 4, '6-10'), move('One-arm dumbbell row', 4, '6-10'), move('Single-leg Romanian deadlift', 3, '6-8 each leg'), move('Dumbbell lateral raise', 3, '10-15')],
        [move('Front-foot elevated split squat', 3, '8-10 each leg'), move('Archer push-up', 3, '6-10'), move('Renegade row', 3, '6-8 each side'), move('Single-leg hip thrust', 3, '8-10 each side'), move('Diamond push-up', 3, '8-12')],
        [move('Walking lunge', 3, '8-10 each leg'), move('Pike push-up', 3, '6-10'), move('Band pull-apart', 3, '12-15'), move('Dumbbell hip thrust', 3, '6-10'), move('Hammer curl', 3, '8-12')],
      ],
    },
    bodyweight: {
      beginner: [
        [move('Bodyweight squat', 3, '8-12'), move('Knee push-up', 3, '8-12'), move('Superman hold', 3, '20-30 s'), move('Glute bridge', 3, '10-12'), move('Dead bug', 3, '6-8 each side')],
        [move('Split squat', 3, '8-12 each leg'), move('Incline push-up', 3, '8-12'), move('Bird dog', 3, '8 each side'), move('Side-lying leg lift', 3, '10 each side'), move('Side plank', 3, '15-25 s each side')],
        [move('Reverse lunge', 3, '8-12 each leg'), move('Wall push-up', 3, '8-12'), move('Standing march', 3, '20-30'), move('Hip hinge', 3, '10-12'), move('Plank', 3, '20-30 s')],
      ],
      intermediate: [
        [move('Bodyweight squat', 3, '8-12'), move('Push-up', 3, '8-12'), move('Inverted row', 3, '8-12'), move('Hip hinge', 3, '8-12'), move('Pike push-up', 3, '6-10')],
        [move('Split squat', 3, '8-10 each leg'), move('Diamond push-up', 3, '8-12'), move('Superman hold', 3, '20-30 s'), move('Glute bridge', 3, '10-12'), move('Side plank', 3, '20-30 s each side')],
        [move('Reverse lunge', 3, '8-10 each leg'), move('Hindu push-up', 3, '8-12'), move('Bird dog', 3, '8 each side'), move('Single-leg glute bridge', 3, '8-10 each side'), move('Hollow hold', 3, '20-30 s')],
      ],
      advanced: [
        [move('Pistol squat', 3, '5-8 each leg'), move('Archer push-up', 3, '6-10'), move('Inverted row', 3, '6-10'), move('Single-leg hip hinge', 3, '6-8 each leg'), move('Pike push-up', 3, '6-8')],
        [move('Bulgarian split squat', 3, '8-10 each leg'), move('Diamond push-up', 3, '8-12'), move('Superman pull', 3, '8-10'), move('Single-leg glute bridge', 3, '8-10 each side'), move('L-sit hold', 3, '10-20 s')],
        [move('Walking lunge', 3, '8-10 each leg'), move('Pseudo planche push-up', 3, '5-8'), move('Bird dog', 3, '8 each side'), move('Hip thrust', 3, '10-15'), move('Hollow rock', 3, '8-12')],
      ],
    },
  },
  lose_weight: {
    planName: (days) => `${days}-day conditioning program`,
    lead: 'A conditioning program from FitMunch, with shorter rests and bigger movements.',
    titles: ['Conditioning A', 'Conditioning B', 'Conditioning C'],
    gym: {
      beginner: [
        [move('Kettlebell deadlift', 3, '10-12'), move('Rowing machine', 3, '3-5 min'), move('Mountain climber', 3, '20-30 s'), move('Farmer carry', 3, '20-30 m'), move('High knee', 3, '20-30 s')],
        [move('Step-up', 3, '10-12 each leg'), move('Medicine ball slam', 3, '10-12'), move('Stationary bike', 3, '3-5 min'), move('Bear crawl', 3, '15-20 m'), move('Glute bridge', 3, '12-15')],
        [move('Ski erg', 3, '2-3 min'), move('Goblet squat', 3, '10-12'), move('Standing march', 3, '30-40'), move('Plank', 3, '20-30 s'), move('Band pull-apart', 3, '12-15')],
      ],
      intermediate: [
        [move('Kettlebell swing', 3, '15-20'), move('Jump squat', 3, '12-15'), move('Mountain climber', 3, '30-40 s'), move('Battle rope wave', 3, '20-30 s'), move('Rowing machine', 3, '250 m')],
        [move('Box step-up', 3, '10-12 each leg'), move('Medicine ball slam', 3, '12-15'), move('Burpee', 3, '8-12'), move('Bike sprint', 3, '20-30 s'), move('Jumping jack', 3, '40-50')],
        [move('Farmer carry', 3, '30-40 m'), move('Ski erg', 3, '200 m'), move('High knee', 3, '30-40 s'), move('Jump lunge', 3, '8-10 each leg'), move('Bear crawl', 3, '20-30 m')],
      ],
      advanced: [
        [move('Kettlebell swing', 4, '15-20'), move('Burpee', 4, '10-15'), move('Box jump', 3, '6-8'), move('Assault bike', 4, '20-30 s'), move('Jump lunge', 3, '8-10 each leg')],
        [move('Jump squat', 4, '10-15'), move('Battle rope wave', 4, '20-30 s'), move('Ski erg', 3, '250 m'), move('Medicine ball slam', 3, '12-15'), move('Tuck jump', 3, '6-8')],
        [move('Broad jump', 3, '6-8'), move('Rowing machine', 4, '300 m'), move('Mountain climber', 3, '30-40 s'), move('Farmer carry', 3, '40 m'), move('Bear crawl', 3, '20-30 m')],
      ],
    },
    home: {
      beginner: [
        [move('Dumbbell deadlift', 3, '10-12'), move('Bodyweight squat', 3, '12-15'), move('Mountain climber', 3, '20-30 s'), move('Band pull-apart', 3, '12-15'), move('High knee', 3, '20-30 s')],
        [move('Reverse lunge', 3, '8-12 each leg'), move('Dumbbell row', 3, '10-12'), move('Bear crawl', 3, '15-20 m'), move('Glute bridge', 3, '12-15'), move('Standing march', 3, '30-40')],
        [move('Step-back lunge', 3, '8-12 each leg'), move('Push-up', 3, '8-12'), move('Band row', 3, '12-15'), move('Plank', 3, '20-30 s'), move('Bird dog', 3, '8 each side')],
      ],
      intermediate: [
        [move('Dumbbell swing', 3, '12-15'), move('Dumbbell thruster', 3, '8-12'), move('Mountain climber', 3, '20-30 s'), move('Band pull-apart', 3, '12-15'), move('Farmer carry', 3, '20-30 m')],
        [move('Jumping jack', 3, '30-40'), move('Burpee', 3, '8-12'), move('Jump squat', 3, '10-12'), move('High knee', 3, '20-30 s'), move('Bear crawl', 3, '15-20 m')],
        [move('Jump lunge', 3, '6-8 each leg'), move('Dumbbell deadlift', 3, '10-12'), move('Squat to press', 3, '8-12'), move('Skater hop', 3, '20-30 s'), move('Push-up', 3, '8-12')],
      ],
      advanced: [
        [move('Dumbbell thruster', 4, '8-12'), move('Burpee', 4, '8-12'), move('Jump squat', 4, '10-12'), move('Renegade row', 3, '6-8 each side'), move('Jumping jack', 3, '40-50')],
        [move('Jump lunge', 3, '8-10 each leg'), move('Dumbbell swing', 4, '12-15'), move('Mountain climber', 3, '30-40 s'), move('Squat to press', 3, '8-10'), move('Bear crawl', 3, '20-30 m')],
        [move('Skater hop', 3, '20-30 s'), move('Tuck jump', 3, '6-8'), move('Push-up to shoulder tap', 3, '8-12'), move('Broad jump', 3, '6-8'), move('High knee', 3, '30-40 s')],
      ],
    },
    bodyweight: {
      beginner: [
        [move('Bodyweight squat', 3, '12-15'), move('Mountain climber', 3, '20-30 s'), move('High knee', 3, '20-30 s'), move('Bear crawl', 3, '15-20 m'), move('Glute bridge', 3, '12-15')],
        [move('Reverse lunge', 3, '8-12 each leg'), move('Knee push-up', 3, '8-12'), move('Standing march', 3, '30-40'), move('Bird dog', 3, '8 each side'), move('Plank', 3, '20-30 s')],
        [move('Step-back lunge', 3, '8-12 each leg'), move('Superman hold', 3, '20-30 s'), move('Dead bug', 3, '6-8 each side'), move('Side plank', 3, '15-25 s each side'), move('Hip hinge', 3, '10-12')],
      ],
      intermediate: [
        [move('Jump squat', 3, '10-15'), move('Burpee', 3, '8-12'), move('Mountain climber', 3, '20-30 s'), move('High knee', 3, '20-30 s'), move('Bear crawl', 3, '15-20 m')],
        [move('Jump lunge', 3, '6-8 each leg'), move('Jumping jack', 3, '30-40'), move('Squat thrust', 3, '8-12'), move('Skater hop', 3, '20-30 s'), move('Plank shoulder tap', 3, '8-12')],
        [move('Tuck jump', 3, '6-8'), move('Broad jump', 3, '6-8'), move('Pike push-up', 3, '6-10'), move('Hollow rock', 3, '8-12'), move('High knee', 3, '30-40 s')],
      ],
      advanced: [
        [move('Burpee', 4, '8-12'), move('Tuck jump', 3, '8-10'), move('Broad jump', 3, '6-8'), move('Mountain climber', 3, '30-40 s'), move('Jump squat', 4, '10-15')],
        [move('Jump lunge', 3, '8-10 each leg'), move('Jumping jack', 3, '40-50'), move('Squat thrust', 3, '10-15'), move('Skater hop', 3, '20-30 s'), move('Pike push-up', 3, '6-10')],
        [move('Jump squat', 4, '12-15'), move('Hollow rock', 3, '10-15'), move('Plank shoulder tap', 3, '10-12'), move('Bear crawl', 3, '20-30 m'), move('Push-up', 3, '12-15')],
      ],
    },
  },
  strength: {
    planName: (days) => `${days}-day strength program`,
    lead: 'A strength program from FitMunch, with the main lifts first and rests long enough to lift well.',
    titles: ['Strength A', 'Strength B', 'Strength C'],
    gym: {
      beginner: [
        [move('Goblet squat', 3, '8-12'), move('Dumbbell bench press', 3, '8-12'), move('Dumbbell Romanian deadlift', 3, '8-12'), move('Lat pulldown', 3, '8-12'), move('Glute bridge', 3, '8-12')],
        [move('Leg press', 3, '8-12'), move('Seated dumbbell press', 3, '8-12'), move('Chest-supported row', 3, '8-12'), move('Hip thrust', 3, '8-12'), move('Machine chest press', 3, '8-12')],
        [move('Split squat', 3, '8-12'), move('Push-up', 3, '8-12'), move('Seated cable row', 3, '8-12'), move('Back extension', 3, '8-12'), move('Dumbbell row', 3, '8-12')],
      ],
      intermediate: [
        [move('Barbell back squat', 5, '5'), move('Bench press', 5, '5'), move('Conventional deadlift', 3, '5'), move('Barbell row', 4, '5'), move('Overhead press', 4, '5')],
        [move('Front squat', 4, '5'), move('Incline bench press', 4, '6'), move('Romanian deadlift', 3, '6'), move('Pull-up', 4, '5-8'), move('Barbell hip thrust', 3, '6-8')],
        [move('Safety bar squat', 4, '5'), move('Close-grip bench press', 4, '6'), move('Pendlay row', 4, '5'), move('Dip', 3, '6-8'), move('Walking lunge', 3, '6 each leg')],
      ],
      advanced: [
        [move('Competition squat', 5, '3-5'), move('Paused bench press', 5, '3-5'), move('Conventional deadlift', 5, '3-5'), move('Weighted pull-up', 4, '3-6'), move('Front squat', 3, '3-5')],
        [move('Close-grip bench press', 4, '3-6'), move('Pendlay row', 4, '5-6'), move('Pin squat', 4, '3-5'), move('Floor press', 3, '3-6'), move('Deficit deadlift', 3, '3-5')],
        [move('Push press', 4, '3-5'), move('Snatch-grip deadlift', 3, '3-5'), move('Safety bar squat', 4, '3-5'), move('Weighted dip', 3, '5-8'), move('Barbell hip thrust', 3, '5-8')],
      ],
    },
    home: {
      beginner: [
        [move('Goblet squat', 3, '8-12'), move('Push-up', 3, '8-12'), move('Dumbbell Romanian deadlift', 3, '8-12'), move('Band row', 3, '8-12'), move('Glute bridge', 3, '8-12')],
        [move('Split squat', 3, '8-12'), move('Dumbbell floor press', 3, '8-12'), move('Band pull-apart', 3, '8-12'), move('Hip hinge', 3, '8-12'), move('Bird dog', 3, '8-12')],
        [move('Reverse lunge', 3, '8-12'), move('Dumbbell shoulder press', 3, '8-12'), move('Band face pull', 3, '8-12'), move('Hip thrust', 3, '8-12'), move('Dumbbell row', 3, '8-12')],
      ],
      intermediate: [
        [move('Dumbbell front squat', 4, '6-8'), move('Dumbbell bench press', 4, '6-8'), move('Dumbbell Romanian deadlift', 3, '6-8'), move('One-arm dumbbell row', 4, '6-8'), move('Dumbbell hip thrust', 3, '6-8')],
        [move('Bulgarian split squat', 3, '6-8 each leg'), move('Dumbbell shoulder press', 4, '6-8'), move('Band row', 3, '8-10'), move('Single-leg glute bridge', 3, '8 each side'), move('Walking lunge', 3, '6 each leg')],
        [move('Suitcase deadlift', 3, '6-8 each side'), move('Close-grip dumbbell press', 3, '6-8'), move('Renegade row', 3, '6 each side'), move('Band pull-apart', 3, '12-15'), move('Split squat', 3, '6-8 each leg')],
      ],
      advanced: [
        [move('Single-leg dumbbell deadlift', 4, '5-8 each leg'), move('Bulgarian split squat', 4, '6-8 each leg'), move('One-arm dumbbell row', 4, '5-8'), move('Pike push-up', 3, '5-8'), move('Dumbbell hip thrust', 4, '6-8')],
        [move('Front-foot elevated split squat', 3, '6-8 each leg'), move('Archer push-up', 3, '5-8'), move('Renegade row', 3, '5-8 each side'), move('Single-leg hip thrust', 3, '6-8 each side'), move('Diamond push-up', 3, '6-10')],
        [move('Suitcase deadlift', 4, '5-8 each side'), move('Dumbbell push press', 3, '5-8'), move('Band face pull', 3, '10-12'), move('Pistol squat', 3, '4-6 each leg'), move('Hollow hold', 3, '15-25 s')],
      ],
    },
    bodyweight: {
      beginner: [
        [move('Bodyweight squat', 3, '8-12'), move('Knee push-up', 3, '8-12'), move('Hip hinge', 3, '8-12'), move('Superman hold', 3, '8-12'), move('Glute bridge', 3, '8-12')],
        [move('Split squat', 3, '8-12'), move('Incline push-up', 3, '8-12'), move('Bird dog', 3, '8-12'), move('Side-lying leg lift', 3, '8-12'), move('Reverse lunge', 3, '8-12')],
        [move('Wall push-up', 3, '8-12'), move('High knee', 3, '8-12'), move('Hip thrust', 3, '8-12'), move('Plank shoulder tap', 3, '8-12'), move('Dead bug', 3, '8-12')],
      ],
      intermediate: [
        [move('Bodyweight squat', 4, '8-10'), move('Push-up', 4, '8-10'), move('Inverted row', 3, '8-10'), move('Hip hinge', 3, '8-10'), move('Pike push-up', 3, '6-8')],
        [move('Split squat', 3, '8 each leg'), move('Diamond push-up', 3, '8-10'), move('Superman hold', 3, '20-30 s'), move('Glute bridge', 3, '10-12'), move('Hollow hold', 3, '15-25 s')],
        [move('Walking lunge', 3, '8 each leg'), move('Hindu push-up', 3, '8-10'), move('Bird dog', 3, '8 each side'), move('Single-leg glute bridge', 3, '8 each side'), move('Side plank', 3, '20-30 s each side')],
      ],
      advanced: [
        [move('Pistol squat', 3, '4-6 each leg'), move('Archer push-up', 3, '5-8'), move('Inverted row', 4, '6-8'), move('Single-leg hip hinge', 3, '6 each leg'), move('Pike push-up', 3, '5-8')],
        [move('Bulgarian split squat', 3, '6-8 each leg'), move('Diamond push-up', 3, '6-10'), move('Feet-elevated pike push-up', 3, '5-8'), move('Single-leg glute bridge', 3, '6-8 each side'), move('L-sit hold', 3, '10-20 s')],
        [move('Skater squat', 3, '4-6 each leg'), move('Pseudo planche push-up', 3, '4-6'), move('Superman pull', 3, '6-8'), move('Hip thrust', 3, '8-12'), move('Hollow rock', 3, '8-12')],
      ],
    },
  },
  general_fitness: {
    planName: (days) => `${days}-day everyday program`,
    lead: 'An everyday program from FitMunch, mixing easy cardio with simple strength.',
    titles: ['Everyday A', 'Everyday B', 'Everyday C'],
    gym: {
      beginner: [
        [move('Brisk incline walk', 1, '8-12 min'), move('Bodyweight squat', 3, '10-15'), move('Wall push-up', 3, '8-12'), move('Band pull-apart', 3, '12-15'), move('Dead bug', 3, '6-8 each side')],
        [move('Stationary cycle', 1, '8-12 min'), move('Step-up', 3, '8-12 each leg'), move('Arm circle', 2, '15-20'), move('Glute bridge march', 3, '8-10 each side'), move('Bird dog hold', 3, '20-30 s each side')],
        [move('Easy jog', 1, '8-12 min'), move('Calf raise', 3, '12-15'), move('Side-lying leg lift', 3, '10-12 each side'), move('Standing march', 2, '30-40'), move('Tall kneeling chop', 3, '8-10 each side')],
      ],
      intermediate: [
        [move('Incline walk', 1, '10-15 min'), move('Goblet squat', 3, '10-12'), move('Push-up', 3, '8-12'), move('Dumbbell row', 3, '10-12'), move('Dead bug', 3, '6-8 each side')],
        [move('Stationary bike', 1, '10-15 min'), move('Step-up', 3, '8-12 each leg'), move('Band pull-apart', 3, '12-15'), move('Glute bridge', 3, '10-12'), move('Bird dog', 3, '8 each side')],
        [move('Easy jog', 1, '8-12 min'), move('Dumbbell Romanian deadlift', 3, '8-12'), move('Calf raise', 3, '12-15'), move('Side plank', 3, '20-30 s each side'), move('Standing march', 2, '30-40')],
      ],
      advanced: [
        [move('Rowing machine', 1, '8-12 min'), move('Goblet squat', 3, '8-12'), move('Push-up', 3, '8-12'), move('Dumbbell row', 3, '8-12'), move('Farmer carry', 3, '30-40 m')],
        [move('Assault bike', 1, '8-12 min'), move('Walking lunge', 3, '8-10 each leg'), move('Dumbbell shoulder press', 3, '8-12'), move('Band pull-apart', 3, '12-15'), move('Side plank', 3, '20-30 s each side')],
        [move('Ski erg', 1, '6-10 min'), move('Romanian deadlift', 3, '8-10'), move('Mountain climber', 3, '20-30 s'), move('Hollow hold', 3, '20-30 s'), move('High knee', 3, '20-30 s')],
      ],
    },
    home: {
      beginner: [
        [move('Bodyweight squat', 3, '10-15'), move('Knee push-up', 3, '8-12'), move('Band pull-apart', 3, '12-15'), move('Glute bridge', 3, '10-12'), move('Dead bug', 3, '6-8 each side')],
        [move('Standing march', 2, '30-40'), move('Step-back lunge', 3, '8-12 each leg'), move('Arm circle', 2, '15-20'), move('Bird dog', 3, '6-8 each side'), move('Side-lying leg lift', 3, '10 each side')],
        [move('High knee', 3, '20-30 s'), move('Calf raise', 3, '12-15'), move('Wall push-up', 3, '8-12'), move('Superman hold', 3, '20-30 s'), move('Hip hinge', 3, '10-12')],
      ],
      intermediate: [
        [move('Goblet squat', 3, '10-12'), move('Push-up', 3, '8-12'), move('Band row', 3, '10-12'), move('Glute bridge', 3, '10-12'), move('Dead bug', 3, '6-8 each side')],
        [move('Reverse lunge', 3, '8-12 each leg'), move('Dumbbell shoulder press', 3, '8-12'), move('Band pull-apart', 3, '12-15'), move('Bird dog', 3, '8 each side'), move('Side plank', 3, '20-30 s each side')],
        [move('Dumbbell Romanian deadlift', 3, '8-12'), move('Calf raise', 3, '12-15'), move('Mountain climber', 3, '20-30 s'), move('Hip hinge', 3, '10-12'), move('Standing march', 2, '30-40')],
      ],
      advanced: [
        [move('Bulgarian split squat', 3, '8-10 each leg'), move('Push-up', 3, '8-12'), move('Dumbbell row', 3, '8-12'), move('Single-leg glute bridge', 3, '8-10 each side'), move('Mountain climber', 3, '20-30 s')],
        [move('Walking lunge', 3, '8-10 each leg'), move('Dumbbell shoulder press', 3, '8-12'), move('Band pull-apart', 3, '12-15'), move('Hollow hold', 3, '20-30 s'), move('High knee', 3, '20-30 s')],
        [move('Dumbbell Romanian deadlift', 3, '8-10'), move('Pike push-up', 3, '6-10'), move('Bear crawl', 3, '15-20 m'), move('Side plank', 3, '20-30 s each side'), move('Farmer carry', 3, '20-30 m')],
      ],
    },
    bodyweight: {
      beginner: [
        [move('Bodyweight squat', 3, '10-15'), move('Wall push-up', 3, '8-12'), move('Glute bridge', 3, '10-12'), move('Dead bug', 3, '6-8 each side'), move('Standing march', 2, '30-40')],
        [move('Step-back lunge', 3, '8-12 each leg'), move('Knee push-up', 3, '8-12'), move('Bird dog', 3, '6-8 each side'), move('Side-lying leg lift', 3, '10 each side'), move('Arm circle', 2, '15-20')],
        [move('High knee', 3, '20-30 s'), move('Calf raise', 3, '12-15'), move('Superman hold', 3, '20-30 s'), move('Hip hinge', 3, '10-12'), move('Side plank', 3, '15-25 s each side')],
      ],
      intermediate: [
        [move('Bodyweight squat', 3, '10-12'), move('Push-up', 3, '8-12'), move('Glute bridge', 3, '10-12'), move('Dead bug', 3, '6-8 each side'), move('Standing march', 2, '30-40')],
        [move('Reverse lunge', 3, '8-12 each leg'), move('Incline push-up', 3, '8-12'), move('Bird dog', 3, '8 each side'), move('Side plank', 3, '20-30 s each side'), move('Hip hinge', 3, '10-12')],
        [move('Walking lunge', 3, '8-10 each leg'), move('Pike push-up', 3, '6-10'), move('Mountain climber', 3, '20-30 s'), move('Superman hold', 3, '20-30 s'), move('Calf raise', 3, '12-15')],
      ],
      advanced: [
        [move('Split squat', 3, '8-12 each leg'), move('Push-up', 3, '8-12'), move('Single-leg glute bridge', 3, '8-10 each side'), move('Mountain climber', 3, '20-30 s'), move('Hollow hold', 3, '20-30 s')],
        [move('Reverse lunge', 3, '8-10 each leg'), move('Diamond push-up', 3, '6-10'), move('Bird dog', 3, '8 each side'), move('High knee', 3, '20-30 s'), move('Side plank', 3, '20-30 s each side')],
        [move('Walking lunge', 3, '8-10 each leg'), move('Pike push-up', 3, '6-10'), move('Bear crawl', 3, '15-20 m'), move('Superman hold', 3, '20-30 s'), move('Plank shoulder tap', 3, '8-12')],
      ],
    },
  },
};

const FULL_BODY = {
  planName: (days) => `${days}-day full body program`,
  lead: 'A balanced full-body program from FitMunch.',
  titles: ['Full body A', 'Full body B', 'Full body C'],
  gym: {
    beginner: [
      [move('Goblet squat', 3, '8-12'), move('Machine chest press', 3, '8-12'), move('Seated cable row', 3, '10-12'), move('Glute bridge', 3, '10-12'), move('Plank', 3, '20-30 s')],
      [move('Leg press', 3, '10-12'), move('Dumbbell shoulder press', 3, '8-12'), move('Lat pulldown', 3, '10-12'), move('Hip thrust', 3, '10-12'), move('Dead bug', 3, '6-8 each side')],
      [move('Split squat', 3, '8-12 each leg'), move('Push-up', 3, '8-12'), move('Dumbbell row', 3, '10-12'), move('Back extension', 3, '10-12'), move('Side plank', 3, '20-30 s each side')],
    ],
    intermediate: [
      [move('Barbell back squat', 3, '8-10'), move('Bench press', 3, '8-10'), move('Barbell row', 3, '8-10'), move('Romanian deadlift', 3, '8-10'), move('Plank', 3, '30-45 s')],
      [move('Leg press', 3, '10-12'), move('Overhead press', 3, '8-10'), move('Lat pulldown', 3, '10-12'), move('Hip thrust', 3, '8-12'), move('Side plank', 3, '20-30 s each side')],
      [move('Walking lunge', 3, '8-10 each leg'), move('Dumbbell shoulder press', 3, '8-12'), move('Seated cable row', 3, '10-12'), move('Glute bridge', 3, '10-12'), move('Bird dog', 3, '8-10 each side')],
    ],
    advanced: [
      [move('Front squat', 4, '5-8'), move('Bench press', 4, '5-8'), move('Pendlay row', 4, '5-8'), move('Conventional deadlift', 3, '5'), move('Pull-up', 3, '6-8')],
      [move('Bulgarian split squat', 3, '6-8 each leg'), move('Incline barbell press', 3, '6-8'), move('Weighted pull-up', 3, '5-8'), move('Barbell hip thrust', 3, '6-8'), move('Plank', 3, '30-45 s')],
      [move('Romanian deadlift', 3, '6-8'), move('Close-grip bench press', 3, '6-8'), move('Chest-supported row', 3, '6-10'), move('Dip', 3, '8-12'), move('Side plank', 3, '20-30 s each side')],
    ],
  },
  home: {
    beginner: [
      [move('Goblet squat', 3, '8-12'), move('Knee push-up', 3, '8-12'), move('Band row', 3, '10-12'), move('Glute bridge', 3, '10-12'), move('Dead bug', 3, '6-8 each side')],
      [move('Split squat', 3, '8-12 each leg'), move('Dumbbell floor press', 3, '8-12'), move('Band pull-apart', 3, '12-15'), move('Bird dog', 3, '8 each side'), move('Side plank', 3, '15-25 s each side')],
      [move('Reverse lunge', 3, '8-12 each leg'), move('Dumbbell shoulder press', 3, '8-12'), move('Superman hold', 3, '20-30 s'), move('Hip hinge', 3, '10-12'), move('Plank', 3, '20-30 s')],
    ],
    intermediate: [
      [move('Goblet squat', 3, '8-12'), move('Push-up', 3, '8-12'), move('Dumbbell row', 3, '10-12'), move('Dumbbell Romanian deadlift', 3, '8-12'), move('Plank', 3, '30-45 s')],
      [move('Reverse lunge', 3, '8-10 each leg'), move('Dumbbell shoulder press', 3, '8-12'), move('Band pull-apart', 3, '12-15'), move('Glute bridge', 3, '10-12'), move('Side plank', 3, '20-30 s each side')],
      [move('Walking lunge', 3, '8-10 each leg'), move('Dumbbell bench press', 3, '8-12'), move('Band row', 3, '10-12'), move('Hip thrust', 3, '10-12'), move('Bird dog', 3, '8 each side')],
    ],
    advanced: [
      [move('Bulgarian split squat', 3, '6-8 each leg'), move('Push-up', 3, '8-12'), move('One-arm dumbbell row', 3, '6-10'), move('Single-leg Romanian deadlift', 3, '6-8 each leg'), move('Plank', 3, '30-45 s')],
      [move('Walking lunge', 3, '8-10 each leg'), move('Pike push-up', 3, '6-10'), move('Renegade row', 3, '6-8 each side'), move('Single-leg hip thrust', 3, '8-10 each side'), move('Side plank', 3, '20-30 s each side')],
      [move('Dumbbell Romanian deadlift', 3, '6-10'), move('Diamond push-up', 3, '8-12'), move('Band pull-apart', 3, '12-15'), move('Dumbbell hip thrust', 3, '8-12'), move('Hollow hold', 3, '20-30 s')],
    ],
  },
  bodyweight: {
    beginner: [
      [move('Bodyweight squat', 3, '8-12'), move('Knee push-up', 3, '8-12'), move('Glute bridge', 3, '10-12'), move('Dead bug', 3, '6-8 each side'), move('Plank', 3, '20-30 s')],
      [move('Split squat', 3, '8-12 each leg'), move('Incline push-up', 3, '8-12'), move('Bird dog', 3, '8 each side'), move('Side plank', 3, '15-25 s each side'), move('Hip hinge', 3, '10-12')],
      [move('Reverse lunge', 3, '8-12 each leg'), move('Wall push-up', 3, '8-12'), move('Standing march', 3, '20-30'), move('Superman hold', 3, '20-30 s'), move('Side-lying leg lift', 3, '10 each side')],
    ],
    intermediate: [
      [move('Bodyweight squat', 3, '8-12'), move('Push-up', 3, '8-12'), move('Inverted row', 3, '8-12'), move('Glute bridge', 3, '10-12'), move('Plank', 3, '30-45 s')],
      [move('Reverse lunge', 3, '8-10 each leg'), move('Diamond push-up', 3, '8-12'), move('Bird dog', 3, '8 each side'), move('Side plank', 3, '20-30 s each side'), move('Hip hinge', 3, '10-12')],
      [move('Walking lunge', 3, '8-10 each leg'), move('Pike push-up', 3, '6-10'), move('Superman hold', 3, '20-30 s'), move('Single-leg glute bridge', 3, '8-10 each side'), move('Hollow hold', 3, '20-30 s')],
    ],
    advanced: [
      [move('Split squat', 3, '8-10 each leg'), move('Push-up', 3, '8-12'), move('Inverted row', 3, '6-10'), move('Single-leg glute bridge', 3, '8-10 each side'), move('Hollow hold', 3, '20-30 s')],
      [move('Reverse lunge', 3, '8-10 each leg'), move('Diamond push-up', 3, '6-10'), move('Pike push-up', 3, '6-10'), move('Bird dog', 3, '8 each side'), move('Side plank', 3, '20-30 s each side')],
      [move('Walking lunge', 3, '8-10 each leg'), move('Archer push-up', 3, '6-10'), move('Superman pull', 3, '8-10'), move('Hip thrust', 3, '10-12'), move('Plank shoulder tap', 3, '8-12')],
    ],
  },
};

const GOAL_ALIAS = {
  fat_loss: 'lose_weight',
  lose_fat: 'lose_weight',
  weight_loss: 'lose_weight',
  general: 'general_fitness',
  fitness: 'general_fitness',
};

const GOAL_LABEL = {
  muscle_gain: 'muscle gain',
  lose_weight: 'lose weight',
  strength: 'strength',
  general_fitness: 'general fitness',
};

function canonGoal(goal) {
  if (goal == null) return null;
  const key = String(goal).trim().toLowerCase();
  if (!key) return null;
  const aliased = GOAL_ALIAS[key] || key;
  return PROGRAMS[aliased] ? aliased : null;
}

function canonEquipment(equipment) {
  const e = String(equipment == null ? '' : equipment).trim().toLowerCase().replace(/[_-]+/g, ' ');
  if (e.includes('bodyweight') || e.includes('body weight') || e === 'none' || e === 'no equipment') return 'bodyweight';
  if (e === 'home' || e.startsWith('home ') || e === 'dumbbells' || e === 'bands') return 'home';
  return 'gym';
}

function canonLevel(level) {
  const l = String(level == null ? '' : level).trim().toLowerCase();
  if (l === 'beginner' || l === 'intermediate' || l === 'advanced') return l;
  return 'intermediate';
}

function programFor(goalKey) {
  return goalKey ? PROGRAMS[goalKey] : FULL_BODY;
}

function buildWorkoutPlan({ goal, level, daysPerWeek, equipment, sessionMinutes } = {}) {
  const days = Math.min(Math.max(parseInt(daysPerWeek, 10) || 3, 1), 7);
  const lvl = canonLevel(level);
  const equip = canonEquipment(equipment);
  const goalKey = canonGoal(goal);
  const program = programFor(goalKey);
  const blocks = program[equip][lvl].map((moves, i) => [program.titles[i], moves]);
  const workouts = [];
  for (let d = 1; d <= days; d += 1) {
    const [name, list] = blocks[(d - 1) % blocks.length];
    list.forEach(([exercise, sets, reps], i) => {
      workouts.push({
        day: d,
        name: exercise,
        sets,
        reps,
        rest: lvl === 'advanced' ? 120 : 90,
        notes: i === 0 ? `${name}: warm up for 5 to 10 minutes first.` : '',
      });
    });
  }
  const bits = [program.lead];
  if (goalKey) bits.push(`Goal: ${GOAL_LABEL[goalKey]}.`);
  bits.push(`Equipment: ${equip}.`);
  const mins = Number(sessionMinutes);
  if (Number.isFinite(mins) && mins > 0) bits.push(`About ${Math.round(mins)} minutes a session.`);
  bits.push('Add a little weight or a rep each week while your form stays solid.');
  return {
    plan: {
      planName: program.planName(days),
      summary: bits.join(' '),
      level: lvl,
      frequency: days,
      workouts,
    },
    notice: NOTICE,
    source: 'builder',
  };
}

function assertFoodFree(text, where) {
  const food = String(text).match(FOOD_WORD);
  if (food) throw new Error(`food word ${food[0]} in ${where}`);
  const flags = [...require('./food-lexicon').scan(text, { near: false }).flags];
  if (flags.length) throw new Error(`food flag ${flags.join(',')} in ${where}: ${text}`);
}

function normName(n) {
  return String(n).toLowerCase().replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/\b(beginner|intermediate|advanced|easy|hard|level|fat|loss|lose|weight|muscle|gain|strength|general|fitness|goal|for|build)\b|[_:\-]/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

function assertCatalog() {
  const goals = ['muscle_gain', 'lose_weight', 'strength', 'general_fitness'];
  const equips = ['gym', 'home', 'bodyweight'];
  const levels = ['beginner', 'intermediate', 'advanced'];
  const listKey = (goal, equipment, level, days) => buildWorkoutPlan({ goal, equipment, level, daysPerWeek: days, sessionMinutes: 45 })
    .plan.workouts.map((w) => `${w.day}|${String(w.name).toLowerCase()}|${w.sets}|${w.reps}`).join('\n');
  for (const equipment of equips) {
    for (const level of levels) {
      for (const goal of goals) {
        const out = buildWorkoutPlan({ goal, equipment, level, daysPerWeek: 6, sessionMinutes: 45 });
        const text = [out.plan.planName, out.plan.summary, ...out.plan.workouts.map((w) => `${w.name} ${w.notes || ''}`)].join('\n');
        assertFoodFree(text, `${goal}/${equipment}/${level}`);
        for (const w of out.plan.workouts) {
          if (equipment === 'bodyweight' && NOT_BODYWEIGHT.test(w.name)) throw new Error(`bodyweight ${goal}/${level}: ${w.name}`);
          if (equipment === 'home' && NOT_HOME.test(w.name)) throw new Error(`home ${goal}/${level}: ${w.name}`);
          if (level === 'beginner' && NOT_BEGINNER.test(w.name)) throw new Error(`beginner ${goal}/${equipment}: ${w.name}`);
          if (goal === 'general_fitness' && level === 'advanced' && /wall push-?up|arm circle/i.test(w.name)) throw new Error(`advanced everyday: ${w.name}`);
          if (goal === 'strength' && level === 'beginner') {
            const nums = String(w.reps).match(/\d+/g) || [];
            if (!String(w.reps).includes('8-12') || nums.some((n) => Number(n) < 8 || Number(n) > 12)) throw new Error(`strength beginner reps ${w.reps}`);
          }
        }
      }
      const lists = goals.map((g) => listKey(g, equipment, level, 1));
      for (let i = 0; i < lists.length; i += 1) {
        for (let j = i + 1; j < lists.length; j += 1) {
          if (lists[i] === lists[j]) throw new Error(`same day-1 list ${goals[i]} vs ${goals[j]} ${equipment} ${level}`);
        }
      }
    }
  }
  for (const goal of goals) {
    const gym = new Set(buildWorkoutPlan({ goal, equipment: 'gym', level: 'intermediate', daysPerWeek: 3 }).plan.workouts.map((w) => normName(w.name)));
    const bw = new Set(buildWorkoutPlan({ goal, equipment: 'bodyweight', level: 'intermediate', daysPerWeek: 3 }).plan.workouts.map((w) => normName(w.name)));
    if ([...gym].filter((n) => !bw.has(n)).length + [...bw].filter((n) => !gym.has(n)).length === 0) throw new Error(`gym matches bodyweight for ${goal}`);
    const beginner = new Set(buildWorkoutPlan({ goal, equipment: 'gym', level: 'beginner', daysPerWeek: 3 }).plan.workouts.map((w) => normName(w.name)));
    const advanced = new Set(buildWorkoutPlan({ goal, equipment: 'gym', level: 'advanced', daysPerWeek: 3 }).plan.workouts.map((w) => normName(w.name)));
    if ([...beginner].filter((n) => !advanced.has(n)).length + [...advanced].filter((n) => !beginner.has(n)).length === 0) throw new Error(`beginner matches advanced for ${goal}`);
  }
  const unknown = buildWorkoutPlan({ goal: 'nonsense_goal', equipment: 'bodyweight', level: 'beginner', daysPerWeek: 2 });
  if (!unknown.plan.workouts.length) throw new Error('unknown goal empty');
  if (unknown.plan.workouts.some((w) => NOT_BODYWEIGHT.test(w.name) || NOT_BEGINNER.test(w.name))) throw new Error('unknown goal ignored equipment or level');
  if (listKey('fat_loss', 'gym', 'intermediate', 3) !== listKey('lose_weight', 'gym', 'intermediate', 3)) throw new Error('fat_loss alias drifted');
  if (listKey('muscle_gain', 'full gym', 'intermediate', 4) !== listKey('muscle_gain', 'gym', 'intermediate', 4)) throw new Error('full gym alias drifted');
}

assertCatalog();

module.exports = { buildWorkoutPlan, NOTICE };
