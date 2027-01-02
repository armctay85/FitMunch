/* Free macro grocery-list tool. Calls POST /api/grocery-tool/generate. No account, no storage. */
(function () {
  'use strict';
  var form = document.getElementById('gt-form');
  if (!form) return;
  var msg = document.getElementById('gt-msg');
  var out = document.getElementById('gt-results');
  var btn = document.getElementById('gt-go');

  function split(v) {
    return String(v || '').split(/[,;\n]/).map(function (s) { return s.trim(); }).filter(Boolean);
  }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function say(text, isErr) {
    msg.textContent = text || '';
    msg.className = 'gt-msg' + (isErr ? ' gt-err' : '');
  }
  function listText(d) {
    var lines = [];
    (d.list.aisles || []).forEach(function (a) {
      lines.push(a.aisle);
      a.items.forEach(function (it) { lines.push('- ' + it.name + ' (' + it.qty + ')'); });
      lines.push('');
    });
    return lines.join('\n').trim();
  }
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text);
    return new Promise(function (resolve, reject) {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      if (ok) resolve(); else reject(new Error('copy failed'));
    });
  }
  function actions(d) {
    var bar = el('div', 'gt-actions');
    var copy = el('button', 'gt-act', 'Copy list');
    copy.type = 'button';
    copy.addEventListener('click', function () {
      copyText(listText(d)).then(
        function () { say('List copied.'); },
        function () { say('Could not copy. Select the list and copy it by hand.', true); }
      );
    });
    var print = el('button', 'gt-act', 'Print list');
    print.type = 'button';
    print.addEventListener('click', function () { window.print(); });
    bar.appendChild(copy);
    bar.appendChild(print);
    return bar;
  }
  function render(d) {
    out.textContent = '';
    var m = d.macros || { perDay: {}, week: {} };
    var tiles = el('ul', 'gt-macros');
    [['calories', 'kcal a day'], ['protein', 'g protein a day'], ['carbs', 'g carbs a day'], ['fat', 'g fat a day']].forEach(function (p) {
      var li = el('li');
      li.appendChild(el('b', null, String(m.perDay[p[0]])));
      li.appendChild(el('span', null, p[1]));
      tiles.appendChild(li);
    });
    out.appendChild(tiles);
    out.appendChild(el('p', 'gt-note', 'Week total: ' + m.week.calories + ' kcal, ' + m.week.protein + ' g protein, ' + m.week.carbs + ' g carbs, ' + m.week.fat + ' g fat.'));
    out.appendChild(actions(d));
    (d.list.aisles || []).forEach(function (a) {
      var box = el('section', 'gt-aisle');
      box.appendChild(el('h3', null, a.aisle));
      var ul = el('ul');
      a.items.forEach(function (it) {
        var li = el('li');
        li.appendChild(el('span', null, it.name));
        li.appendChild(el('em', null, it.qty));
        ul.appendChild(li);
      });
      box.appendChild(ul);
      out.appendChild(box);
    });
    if (d.removedForAllergy && d.removedForAllergy.length) out.appendChild(el('p', 'gt-note', 'Left off for your allergies: ' + d.removedForAllergy.join(', ') + '.'));
    if (d.removedOwned && d.removedOwned.length) out.appendChild(el('p', 'gt-note', 'Left off because you already have it: ' + d.removedOwned.join(', ') + '.'));
    (d.notes || []).forEach(function (n) { out.appendChild(el('p', 'gt-note', n)); });
    out.appendChild(el('p', 'gt-note', d.source));
    out.appendChild(el('p', 'gt-note', 'Always read the label for allergens. This list is food planning support, not medical advice.'));
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var f = form.elements;
    var body = {
      goal: f.goal.value,
      weightKg: f.weightKg.value,
      targetWeightKg: f.targetWeightKg.value,
      heightCm: f.heightCm && f.heightCm.value ? f.heightCm.value : undefined,
      training: f.training.value,
      allergies: split(f.allergies.value),
      excludeOwned: split(f.owned.value)
    };
    btn.disabled = true;
    say('Building your list...');
    fetch('/api/grocery-tool/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (x) {
        btn.disabled = false;
        if (x.ok && x.j.source === 'safety') {
          out.textContent = '';
          say('');
          String(x.j.notice || '').split('\n\n').forEach(function (line) { out.appendChild(el('p', 'gt-note', line)); });
          return;
        }
        if (!x.ok || !x.j.success) { out.textContent = ''; say(x.j.error || 'Check those numbers and try again.', true); return; }
        say('Your list is ready.');
        render(x.j);
      })
      .catch(function () { btn.disabled = false; say('Could not reach FitMunch. Try again.', true); });
  });
})();
