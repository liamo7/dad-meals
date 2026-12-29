/* Planner maths. No DOM in here so tests/check.mjs can run it in Node. */
(function (root) {
  const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const NUTS = ['kcal', 'p', 'c', 'sug', 'f', 'fib'];
  const zero = () => ({ kcal: 0, p: 0, c: 0, sug: 0, f: 0, fib: 0 });
  const add = (a, b) => { for (const n of NUTS) a[n] += b[n]; return a; };

  /** db: {ings:{key:ing}, meals:{id:meal}} — ing nutrition is per 100g, meal.ing is [key, grams for whole recipe] */
  function make(db) {
    const ing = k => db.ings[k];
    const meal = id => db.meals[id];

    /** Ingredient grams for a planner entry {m, x servings, o:{key: grams per serving}} */
    function grams(e) {
      const m = meal(e.m), out = {};
      if (!m) return out;
      for (const [k, g] of m.ing) out[k] = (out[k] || 0) + g / m.serves;
      for (const k in e.o || {}) out[k] = e.o[k];
      for (const k in out) { out[k] *= e.x ?? 1; if (!(out[k] > 0) || !ing(k)) delete out[k]; }
      return out;
    }
    const nutOf = (k, g) => { const i = ing(k), r = zero(); for (const n of NUTS) r[n] = (i[n] || 0) * g / 100; return r; };
    const costOf = (k, g) => ing(k).price * g / ing(k).pack;
    function entry(e) {
      const t = zero(), gs = grams(e); let cost = 0;
      for (const k in gs) { add(t, nutOf(k, gs[k])); cost += costOf(k, gs[k]); }
      return Object.assign(t, { cost });
    }
    const slots = d => [d.b, d.l, d.d, ...(d.s || [])].filter(e => e && meal(e.m));
    function day(d) {
      const t = Object.assign(zero(), { cost: 0 });
      for (const e of slots(d)) { const n = entry(e); add(t, n); t.cost += n.cost; }
      return t;
    }
    /** Average over days that have food planned, so an unfinished week isn't dragged down */
    function week(days) {
      const full = days.filter(d => slots(d).length), t = Object.assign(zero(), { cost: 0 });
      for (const d of full) { const n = day(d); add(t, n); t.cost += n.cost; }
      const avg = zero(); for (const n of NUTS) avg[n] = full.length ? t[n] / full.length : 0;
      return { avg, total: t, days: full.length };
    }
    const sizes = i => i.packs?.length ? i.packs : [{ g: i.pack, price: i.price, product: i.product, url: i.url }];
    /** Cheapest mix of pack sizes, counting part of the value of leftovers so a small pack beats a big one you won't finish.
        Up to 3% short counts as enough, so 401g needed doesn't buy two 400g packs. */
    function buy(k, need, short) {
      const i = ing(k), o = sizes(i), target = short - .03 * need, w = i.keeps === 'cupboard' ? .25 : .5, unit = Math.min(...o.map(x => x.price / x.g));
      let best = null;
      const go = (n, got, cost, pick) => {
        if (got >= target - 1e-9 || n === o.length) {
          if (got < target - 1e-9) return;
          const score = cost + w * Math.max(0, got - short) * unit;
          if (!best || score < best.score - 1e-9) best = { score, cost, got, pick };
          return;
        }
        const max = Math.min(60, Math.ceil((target - got) / o[n].g - 1e-9));
        for (let c = 0; c <= max; c++) go(n + 1, got + c * o[n].g, cost + c * o[n].price, c ? [...pick, { ...o[n], n: c }] : pick);
      };
      if (target > 0) go(0, 0, 0, []);
      return best || { cost: 0, got: 0, pick: [] };
    }
    function shopping(days, have = {}) {
      const need = {}, used = {};
      for (const d of days) for (const e of slots(d)) {
        const g = grams(e);
        for (const k in g) { need[k] = (need[k] || 0) + g[k]; (used[k] ||= new Set()).add(e.m); }
      }
      const items = Object.keys(need).map(k => {
        const h = Math.max(0, have[k] || 0), b = buy(k, need[k], Math.max(0, need[k] - h));
        return { k, need: need[k], have: h, buy: b.pick, packs: b.pick.reduce((s, x) => s + x.n, 0), bought: b.got,
          left: Math.max(0, h + b.got - need[k]), cost: b.cost, meals: [...used[k]] };
      });
      return { items, cost: items.reduce((s, i) => s + i.cost, 0), used: items.reduce((s, i) => s + costOf(i.k, i.need), 0) };
    }
    /** Move everything except teas (and their sauces) so the food for skipped-breakfast days lands on the days breakfast is skipped.
        from/to are lists of day numbers with no breakfast. starter is a week with both kinds of day
        ({days, skip}), used when this week has none of the kind that is needed. Picks the order that keeps each day closest to lo-hi and to the protein goal. */
    function arrange(days, from, to, lo, hi, protein = 0, starter = null) {
      if (from.length === to.length && from.every(i => to.includes(i))) return days;
      const sauce = e => meal(e.m)?.type === 'sauce';
      const N = days.length, rest = [...days, ...(starter?.days || [])].map((d, i) => ({ i, b: d.b, l: d.l, s: JSON.parse(JSON.stringify((d.s || []).filter(e => !sauce(e)))) })), keep = days.map(d => ({ d: d.d, s: (d.s || []).filter(sauce) }));
      const rk = rest.map(day), kk = keep.map(day), out = Array(days.length), all = days.map((_, i) => i);
      const place = (slots, pool, spare, strip) => {
        const src = pool.length ? pool : spare, have = slots.map((_, n) => src[n % src.length]); let best = null;
        const go = (n, left, score, order) => {
          if (best && score >= best.score) return;
          if (n === slots.length) { best = { score, order }; return; }
          left.forEach((r, j) => { const k = rk[r].kcal + kk[slots[n]].kcal, p = rk[r].p + kk[slots[n]].p; go(n + 1, left.filter((_, x) => x !== j), score + Math.max(0, lo - k, k - hi) + Math.max(0, protein - p) / 10 + (r === slots[n] ? 0 : 1e-6), [...order, r]); });
        };
        go(0, have, 0, []);
        slots.forEach((i, n) => { const r = JSON.parse(JSON.stringify(rest[best.order[n]])); out[i] = { b: strip && !pool.length ? null : r.b, l: r.l, d: keep[i].d, s: [...r.s, ...keep[i].s] }; });
      };
      const spare = yes => starter ? all.filter(i => starter.skip.includes(i) === yes).map(i => i + N) : all.filter(i => from.includes(i) !== yes);
      const skip = all.filter(i => from.includes(i)), eat = all.filter(i => !from.includes(i));
      place(all.filter(i => to.includes(i)), skip, spare(true), !starter); place(all.filter(i => !to.includes(i)), eat, spare(false), false);
      return out;
    }
    return { arrange, ing, meal, grams, nutOf, costOf, entry, slots, day, week, shopping };
  }

  /** Estimate daily burn from weigh-ins: average intake minus the energy in the weight trend (3,500 kcal per lb).
      log: [{date:'YYYY-MM-DD', lb, kcal?}] */
  function burn(log) {
    const rows = log.filter(r => r.lb > 0).map(r => ({ ...r, t: Date.parse(r.date + 'T00:00:00Z') / 864e5 })).sort((a, b) => a.t - b.t);
    const eaten = log.filter(r => r.kcal > 0);
    const span = rows.length ? rows.at(-1).t - rows[0].t : 0;
    if (rows.length < 6 || span < 14 || eaten.length < 10) return { ready: false, weighs: rows.length, span, eaten: eaten.length };
    const mt = rows.reduce((s, r) => s + r.t, 0) / rows.length, ml = rows.reduce((s, r) => s + r.lb, 0) / rows.length;
    const slope = rows.reduce((s, r) => s + (r.t - mt) * (r.lb - ml), 0) / rows.reduce((s, r) => s + (r.t - mt) ** 2, 0);
    const intake = eaten.reduce((s, r) => s + r.kcal, 0) / eaten.length;
    return { ready: true, perWeek: slope * 7, intake, burn: intake - slope * 3500, span, weighs: rows.length, eaten: eaten.length };
  }
  const api = { DAYS, NUTS, zero, add, make, burn };
  if (typeof module !== 'undefined') module.exports = api; else root.Core = api;
})(globalThis);
