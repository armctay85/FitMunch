'use strict';

/**
 * Fields each AI feature may send. A prompt label that is not listed here
 * fails test_ai_disclosure_manifest.js and the locked Build 14 check.
 */
const FEATURES = Object.freeze({
  coach_chat: [
    'Body', 'Goal', 'Activity', 'Daily targets', 'Diet', 'Allergies',
    'Active diet and allergy filters', 'Logging streak', 'Latest plan',
    'Today so far', 'Recent logs', 'Recent training',
  ],
  daily_insight: [
    'Goal', 'Daily targets', 'Diet', 'Allergies', 'Active diet and allergy filters',
    'Logging streak', 'Today so far',
  ],
  weekly_review: [
    'Goal', 'Daily targets', 'Diet', 'Allergies', 'Active diet and allergy filters',
    'Total calories logged', 'Total protein logged', 'Workouts completed',
  ],
  meal_plan: [
    'Goal', 'Daily calorie target', 'Daily protein target', 'Dietary requirements', 'Allergies',
  ],
  workout_plan: [
    'Age', 'Height cm', 'Weight kg', 'Sex', 'Calorie target', 'Goal',
  ],
  receipt_scan: ['Receipt photo'],
});

function allFields() {
  return [...new Set(Object.values(FEATURES).flat())];
}

module.exports = { FEATURES, allFields };
