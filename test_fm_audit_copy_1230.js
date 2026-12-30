'use strict';
const fs = require('fs');
const path = require('path');
const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
const visible = (h) => h.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ').replace(/<[^>]+>/g, ' ');

describe('audit 2026-12-30 M2 copy', () => {
  it('public/index.html visible text has no xAI', () => {
    expect(visible(read('public/index.html'))).not.toMatch(/xai/i);
  });
  it('index consent line says an AI provider only', () => {
    const h = read('public/index.html');
    expect(h).toMatch(/sent to an AI provider to read the items/);
    expect(h).not.toMatch(/xAI or OpenAI/);
  });
  it('ASCII only', () => {
    expect(/[^\x00-\x7f]/.test(read('test_fm_audit_copy_1230.js'))).toBe(false);
  });
});
