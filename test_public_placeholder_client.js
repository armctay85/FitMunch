/** Public HTML must not name a placeholder client. "Client Activity" is a real label and stays. */
const fs = require('fs');
const path = require('path');

const NAME = /\bclient a\b/gi;
const PLACEHOLDER = /\bplaceholder client\b/i;

function namesPlaceholder(text) {
  if (PLACEHOLDER.test(text)) return true;
  NAME.lastIndex = 0;
  let match;
  while ((match = NAME.exec(text))) {
    const raw = match[0];
    const before = text.slice(0, match.index);
    const after = text.slice(match.index + raw.length);
    const article = raw === 'client a' && /the\s+$/i.test(before) && /^\s+\S/.test(after);
    if (!article) {
      NAME.lastIndex = 0;
      return true;
    }
  }
  NAME.lastIndex = 0;
  return false;
}

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return walk(p);
    return /\.html?$/i.test(e.name) ? [p] : [];
  });
}

describe('public pages do not name a placeholder client', () => {
  it('no public HTML contains Client A or placeholder client', () => {
    const hits = [];
    for (const file of walk(path.join(__dirname, 'public'))) {
      if (namesPlaceholder(fs.readFileSync(file, 'utf8'))) hits.push(path.relative(__dirname, file));
    }
    expect(hits).toEqual([]);
  });

  it('flags the placeholder name and leaves ordinary sentences alone', () => {
    for (const s of [
      'Client A',
      'client a',
      'CLIENT A',
      'Client a',
      'Client A today',
      'client a today',
      'the label is client a on the plan',
      'Plan for client a with macros',
      'Hand the client a week. The sample is client a today.',
      'placeholder client',
      'Placeholder Client',
    ]) {
      expect(namesPlaceholder(s)).toBe(true);
    }
    for (const s of [
      'Client Activity',
      'client activity',
      'give the client a PDF',
      'Hand the client a week, not a blank sheet.',
      'placeholder',
    ]) {
      expect(namesPlaceholder(s)).toBe(false);
    }
  });
});
