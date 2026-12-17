/**
 * @jest-environment jsdom
 */
'use strict';

const fs = require('fs');
const path = require('path');

function jsonResponse(body, ok = true) {
  return { ok, status: ok ? 200 : 422, json: async () => body };
}

async function settle() {
  for (let i = 0; i < 20; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

describe('FM-24 coach plan UI', () => {
  beforeEach(() => {
    document.body.innerHTML = [
      '<p class="error" id="coach-error" hidden></p>',
      '<section id="coach-pitch"></section>',
      '<div id="coach-workspace"></div>',
    ].join('');
    localStorage.setItem('fm_token', 'coach-test-token');
    const clients = [
      {
        id: 'peanut-client',
        label: 'Peanut Client',
        allergies: ['peanut'],
        dietaryPreferences: [],
        profileFlags: ['nut-free'],
        appliedFromProfile: 'peanut allergy',
        allergyBlock: null,
      },
      {
        id: 'plain-client',
        label: 'Plain Client',
        allergies: [],
        dietaryPreferences: [],
        profileFlags: [],
        appliedFromProfile: null,
        allergyBlock: null,
      },
    ];
    global.fetch = jest.fn(async (url, options) => {
      const pathName = String(url);
      if (pathName === '/api/pricing/config') return jsonResponse({});
      if (pathName === '/api/coach/clients') return jsonResponse({ success: true, clients });
      if (pathName === '/api/coach/branding') {
        return jsonResponse({ success: true, branding: { practiceName: '', accent: '#1f9d4a', logoDataUrl: null } });
      }
      if (pathName === '/api/coach/gate') return jsonResponse({ success: true, gate: { installed: false } });
      if (pathName === '/api/coach/plans' && options && options.method === 'POST') {
        const sent = JSON.parse(options.body);
        expect(sent.flags).toContain('nut-free');
        return jsonResponse({
          success: true,
          gate: { installed: false },
          plan: {
            id: 'plan-1',
            status: 'draft',
            adherence: null,
            sharePath: null,
            plan: {
              appliedFromProfile: 'peanut allergy',
              days: [{ day: 'Mon', kcal: 2000, meals: [{ slot: 'Breakfast', name: 'Berry oats', kcal: 400, protein: 20, carbs: 40, fat: 10 }] }],
              shopping: { lines: [{ name: 'Oats', aisle: 'Pantry', packs: 1, amount: 500, unit: 'g' }] },
            },
          },
        });
      }
      return jsonResponse({}, false);
    });
    jest.isolateModules(() => {
      require(path.join(__dirname, 'public/js/fm-coach.js'));
    });
  });

  it('T6 shows Applied from client profile for the peanut client and locks the nut-free flag', async () => {
    await settle();
    const line = document.getElementById('coach-applied');
    expect(line.hidden).toBe(false);
    expect(line.textContent).toBe('Applied from client profile: peanut allergy');
    const nut = document.querySelector('#coach-flags input[value="nut-free"]');
    expect(nut.checked).toBe(true);
    expect(nut.disabled).toBe(true);

    document.getElementById('coach-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    const result = document.getElementById('coach-applied-result');
    expect(result.hidden).toBe(false);
    expect(result.textContent).toBe('Applied from client profile: peanut allergy');
    expect(document.body.textContent).not.toMatch(/peanut butter/i);

    document.getElementById('coach-client').value = 'plain-client';
    document.getElementById('coach-client').dispatchEvent(new Event('change'));
    expect(document.getElementById('coach-applied').hidden).toBe(true);
    expect(document.getElementById('coach-applied').textContent).toBe('');
    expect(nut.disabled).toBe(false);
    expect(nut.checked).toBe(false);
    expect(fs.readFileSync(path.join(__dirname, 'public/js/fm-coach.js'), 'utf8')).toContain('Applied from client profile: ');
  });
});
