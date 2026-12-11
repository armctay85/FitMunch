/**
 * Progress history returns bodyFatPercentage (shared/schema.js).
 * Older rows and some client payloads use body_fat_percentage.
 * The progress list and the body-fat chart read both.
 */
(function (root) {
  function bodyFatValue(row) {
    if (!row || typeof row !== 'object') return null;
    const raw = row.bodyFatPercentage != null && row.bodyFatPercentage !== ''
      ? row.bodyFatPercentage
      : row.body_fat_percentage;
    const n = typeof raw === 'number' ? raw : parseFloat(raw);
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  function bodyFatTag(row) {
    const n = bodyFatValue(row);
    return n == null ? '' : (n + '% BF');
  }

  function bodyFatChartSeries(rows) {
    const list = Array.isArray(rows) ? rows : [];
    const points = [];
    for (let i = 0; i < list.length; i++) {
      const n = bodyFatValue(list[i]);
      if (n != null) points.push(n);
    }
    return points;
  }

  const api = { bodyFatValue: bodyFatValue, bodyFatTag: bodyFatTag, bodyFatChartSeries: bodyFatChartSeries };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.fmBodyFat = api;
}(typeof globalThis !== 'undefined' ? globalThis : this));
