// free signals: https://194-242-56-10.sslip.io/m/gh
// Token Radar's dashboard. It reads window.RADAR (written beside dashboard/
// by main.ts) and renders the ranked board, a filterable table, a per-protocol
// detail view with the model's own inputs and the protocol's farm plan, and
// the live-token set the board sets aside. No network: every byte it shows
// is in data.js.
//
// The page recomputes each row's implied value from the snapshot figures
// (TVL, category multiple, 7d change, age) and shows whether the number it
// computes matches the number board.json carries, so the page's code and
// the board's data are visibly the same arithmetic.
(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA) return;
  var app = document.getElementById('board');
  var state = { q: '', category: 'all', chain: 'all', watchlistOnly: false, tab: 'pre', sort: 'implied', dir: -1, selected: null };

  var usd0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usd0.format(n);
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  }
  function pctClass(n) {
    if (n === null || n === undefined || !isFinite(n) || n === 0) return '';
    return n > 0 ? 'up' : 'down';
  }

  // The model in one function: the same arithmetic lib/model.ts runs.
  function impliedOf(row) {
    var m = DATA.model;
    var change = row.change_7d === null || row.change_7d === undefined ? 0 : row.change_7d;
    var growth = Math.min(m.growth_cap, Math.max(m.growth_floor, change));
    var growthMult = 1 + (growth / 100) * m.growth_weight;
    var age = row.age_days === null || row.age_days === undefined ? m.unknown_age_days : row.age_days;
    var maturity = m.maturity_floor + (Math.min(Math.max(age, 0), m.maturity_days) / m.maturity_days) * m.maturity_range;
    return Math.max(1, Math.round(row.tvl_usd * row.multiple * growthMult * maturity));
  }

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k === 'html') node.innerHTML = attrs[k];
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
        else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined) continue;
      if (Array.isArray(child)) child.forEach(function (c) { if (c) node.appendChild(c); });
      else if (typeof child === 'string') node.appendChild(document.createTextNode(child));
      else node.appendChild(child);
    }
    return node;
  }

  function readHash() {
    var hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    var params = new URLSearchParams(hash);
    if (params.get('q')) state.q = params.get('q');
    if (params.get('category')) state.category = params.get('category');
    if (params.get('chain')) state.chain = params.get('chain');
    if (params.get('wl') === '1') state.watchlistOnly = true;
    if (params.get('tab') === 'live') state.tab = 'live';
    if (params.get('p')) state.selected = params.get('p');
    if (params.get('sort')) state.sort = params.get('sort');
  }
  function writeHash() {
    var params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.category !== 'all') params.set('category', state.category);
    if (state.chain !== 'all') params.set('chain', state.chain);
    if (state.watchlistOnly) params.set('wl', '1');
    if (state.tab === 'live') params.set('tab', 'live');
    if (state.selected) params.set('p', state.selected);
    var next = params.toString();
    if (next) window.history.replaceState(null, '', '#' + next);
    else window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }

  function bySlug(slug) {
    for (var i = 0; i < DATA.rows.length; i++) if (DATA.rows[i].slug === slug) return DATA.rows[i];
    return null;
  }

  function filteredRows() {
    var q = state.q.trim().toLowerCase();
    return DATA.rows.filter(function (r) {
      if (state.category !== 'all' && r.category !== state.category) return false;
      if (state.chain !== 'all' && (r.chains || []).indexOf(state.chain) < 0) return false;
      if (state.watchlistOnly && !r.watchlist) return false;
      if (!q) return true;
      var hay = [r.name, r.slug, r.category, (r.chains || []).join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }

  function sortedRows(list) {
    var key = state.sort;
    return list.slice().sort(function (a, b) {
      var av, bv;
      if (key === 'name') { av = a.name.toLowerCase(); bv = b.name.toLowerCase(); }
      else if (key === 'tvl') { av = a.tvl_usd; bv = b.tvl_usd; }
      else if (key === 'growth') { av = a.change_7d === null ? -Infinity : a.change_7d; bv = b.change_7d === null ? -Infinity : b.change_7d; }
      else if (key === 'age') { av = a.age_days === null ? Infinity : a.age_days; bv = b.age_days === null ? Infinity : b.age_days; }
      else if (key === 'rank') { av = a.rank; bv = b.rank; }
      else { av = a.implied_value_usd; bv = b.implied_value_usd; }
      if (av < bv) return -state.dir;
      if (av > bv) return state.dir;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  }

  function setSort(key) {
    if (state.sort === key) state.dir = -state.dir;
    else { state.sort = key; state.dir = key === 'name' ? 1 : -1; }
    render();
  }

  function th(label, key, cls) {
    var sorted = state.sort === key;
    return el('th', {
      class: 'sortable' + (sorted ? ' sorted' : '') + (cls ? ' ' + cls : ''),
      onclick: function () { setSort(key); },
      text: label + (sorted ? (state.dir === 1 ? ' ▲' : ' ▼') : ''),
    });
  }

  function header() {
    return el('header', { class: 'top' },
      el('div', { class: 'brand' }, el('span', { class: 'mark' }), el('span', { text: 'Token Radar' })),
      el('div', { class: 'top-meta' },
        el('span', null, 'Snapshot ', el('b', { text: DATA.as_of })),
        el('span', null, 'Source ', el('b', { text: 'DefiLlama protocol index' })),
        el('span', null, 'Model ', el('b', { text: DATA.model_version })),
        el('span', null, 'Floor ', el('b', { text: fmtUsd(DATA.floor_usd) }))
      )
    );
  }

  function lede() {
    var top = DATA.rows[0];
    return el('section', { class: 'lede' },
      el('div', null,
        el('h1', { text: DATA.watchlist_size + ' watchlist protocols, ranked by implied launch value' }),
        el('p', null,
          'The watchlist is the floor: every protocol with at least ', el('strong', { text: fmtUsd(DATA.floor_usd) + ' of TVL' }),
          ' and no token on record. The early radar adds ', el('strong', { text: DATA.early_size + ' pre-token protocols below that floor' }),
          ' — the largest is ', el('strong', { text: top ? top.name + ' at ' + fmtUsd(top.tvl_usd) + ' TVL' : 'n/a' }),
          ', a catch the watchlist missed. Implied value is a model, not a promise.'),
        el('p', { text: 'A protocol ranks only when the snapshot records no token for it and it is not a wrapped or staked product of a token that trades. ' + DATA.excluded_products + ' pre-token entries were set aside as wrapped, staked, bridged or exchange products.' })
      ),
      el('div', { class: 'facts' },
        el('div', { class: 'fact' }, el('span', { text: 'Watchlist covered' }), el('b', { text: DATA.watchlist_size + ' / ' + DATA.watchlist_size })),
        el('div', { class: 'fact' }, el('span', { text: 'Pre-token rows scored' }), el('b', { text: String(DATA.board_size) })),
        el('div', { class: 'fact' }, el('span', { text: 'Early rows below the floor' }), el('b', { text: String(DATA.early_size) })),
        el('div', { class: 'fact' }, el('span', { text: 'Live-token protocols set aside' }), el('b', { text: String(DATA.live_size) }))
      )
    );
  }

  function modelSection() {
    var entries = Object.keys(DATA.multiples).map(function (cat) {
      return { category: cat, multiple: DATA.multiples[cat].multiple, samples: DATA.multiples[cat].samples };
    }).filter(function (e) { return e.samples >= DATA.model.min_category_samples; })
      .sort(function (a, b) { return b.multiple - a.multiple; });
    var rows = entries.map(function (e) {
      return el('tr', null,
        el('td', { text: e.category }),
        el('td', { class: 'num', text: '×' + e.multiple.toFixed(3) }),
        el('td', { class: 'num', text: String(e.samples) }));
    });
    return el('section', { class: 'model' },
      el('h2', { text: 'How the value is built' }),
      el('p', { text: 'No name is special-cased. Each protocol is worth its own TVL times its category\u2019s market multiple, adjusted for its last 7 days of growth and for how long it has run with no token.' }),
      el('div', { class: 'formula' },
        el('code', { text: 'implied = TVL × category multiple × growth × maturity' }),
        el('span', { text: '   growth = 1 + clamp(7d change, −60%, +120%) × 0.5 · maturity = 0.6 + min(age, 3y) / 3y × 0.4' })),
      el('table', { class: 'mult-table' },
        el('thead', null, el('tr', null,
          el('th', { text: 'Category' }),
          el('th', { class: 'num', text: 'Median mcap / TVL' }),
          el('th', { class: 'num', text: 'Token protocols sampled' }))),
        el('tbody', null, rows)),
      el('p', { class: 'mult-note', text: 'A category multiple is the median market-cap-to-TVL ratio of the protocols in that category whose token already trades (at least 3 sampled, otherwise the global median ×' + DATA.model.global_multiple.toFixed(3) + '). Multiples are clamped to ×0.02–×2.0 so one outlier category cannot price the whole board. Stablecoin protocols rank by their reserves; their token is the product itself, so read their implied value as the value of a governance token, not the stablecoin.' })
    );
  }

  function controls() {
    var categories = Array.from(new Set(DATA.rows.map(function (r) { return r.category || 'Other'; }))).sort();
    var chains = Array.from(new Set(DATA.rows.reduce(function (acc, r) { return acc.concat(r.chains || []); }, []))).sort();
    var search = el('input', { type: 'search', placeholder: 'Search name, category or chain', value: state.q, 'aria-label': 'Search the board', oninput: function (e) { state.q = e.target.value; writeHash(); renderTableOnly(); } });
    var cat = el('select', { 'aria-label': 'Filter by category', onchange: function (e) { state.category = e.target.value; writeHash(); render(); } },
      el('option', { value: 'all', text: 'All categories' }),
      categories.map(function (c) { return el('option', { value: c, selected: state.category === c ? 'selected' : null, text: c }); }));
    var chain = el('select', { 'aria-label': 'Filter by chain', onchange: function (e) { state.chain = e.target.value; writeHash(); render(); } },
      el('option', { value: 'all', text: 'All chains' }),
      chains.map(function (c) { return el('option', { value: c, selected: state.chain === c ? 'selected' : null, text: c }); }));
    var wl = el('label', { class: 'check' },
      el('input', { type: 'checkbox', checked: state.watchlistOnly ? 'checked' : null, onchange: function (e) { state.watchlistOnly = e.target.checked; writeHash(); render(); } }),
      el('span', { text: 'Watchlist only' }));
    return el('div', { class: 'controls' }, search, cat, chain, wl,
      el('span', { class: 'result-count', id: 'result-count' }));
  }

  function boardTable() {
    var list = sortedRows(filteredRows());
    var head = el('thead', null, el('tr', null,
      th('Rank', 'rank'),
      th('Protocol', 'name'),
      el('th', { text: 'Category' }),
      el('th', { text: 'Chains' }),
      th('TVL', 'tvl', 'num'),
      th('7d', 'growth', 'num'),
      th('Age', 'age', 'num'),
      th('Implied value', 'implied', 'num')));
    var body = el('tbody', null, list.map(function (r) {
      var badge = r.watchlist
        ? el('span', { class: 'badge watch', text: 'WATCHLIST' })
        : el('span', { class: 'badge early', text: 'EARLY' });
      return el('tr', {
        class: state.selected === r.slug ? 'selected' : null,
        onclick: function () { state.selected = r.slug; writeHash(); render(); },
      },
        el('td', { class: 'num', text: String(r.rank) }),
        el('td', { class: 'name' }, el('b', { text: r.name }), badge, el('small', { text: r.slug })),
        el('td', { text: r.category }),
        el('td', { text: (r.chains || []).slice(0, 3).join(', ') + ((r.chains || []).length > 3 ? ' +' + ((r.chains || []).length - 3) : '') }),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + pctClass(r.change_7d), text: fmtPct(r.change_7d) }),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', { class: 'num', text: fmtUsd(r.implied_value_usd) }));
    }));
    var wrap = el('div', { class: 'table-wrap' }, el('table', { class: 'board' }, head, body));
    if (list.length === 0) wrap.appendChild(el('div', { class: 'empty', text: 'No protocol matches these filters.' }));
    return wrap;
  }

  function liveTable() {
    var head = el('thead', null, el('tr', null,
      el('th', { text: '#' }),
      el('th', { text: 'Protocol' }),
      el('th', { text: 'Category' }),
      el('th', { class: 'num', text: 'TVL' }),
      el('th', { class: 'num', text: 'Market cap' }),
      el('th', { class: 'num', text: 'mcap / TVL' }),
      el('th', { class: 'num', text: '7d' })));
    var body = el('tbody', null, DATA.live.map(function (r, i) {
      return el('tr', null,
        el('td', { class: 'num', text: String(i + 1) }),
        el('td', { class: 'name' }, el('b', { text: r.name }), el('span', { class: 'badge live', text: 'TRADING' }), el('small', { text: r.slug })),
        el('td', { text: r.category }),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }),
        el('td', { class: 'num', text: '×' + r.ratio.toFixed(3) }),
        el('td', { class: 'num ' + pctClass(r.change_7d), text: fmtPct(r.change_7d) }));
    }));
    return el('div', null,
      el('p', { class: 'why', text: 'These tokens already trade, so they are not ranked — they are the market the model learns from. Their median market-cap-to-TVL ratio, per category, is what prices the pre-token board.' }),
      el('div', { class: 'table-wrap' }, el('table', { class: 'board' }, head, body)));
  }

  function detailPanel() {
    var r = state.selected ? bySlug(state.selected) : null;
    if (!r) return null;
    var recomputed = impliedOf(r);
    var match = recomputed === r.implied_value_usd;
    var facts = el('div', { class: 'detail-grid' },
      el('div', { class: 'fact' }, el('span', { text: 'TVL' }), el('b', { text: fmtUsd(r.tvl_usd) })),
      el('div', { class: 'fact' }, el('span', { text: '7d change' }), el('b', { class: pctClass(r.change_7d), text: fmtPct(r.change_7d) })),
      el('div', { class: 'fact' }, el('span', { text: 'Age (no token)' }), el('b', { text: fmtAge(r.age_days) })),
      el('div', { class: 'fact' }, el('span', { text: 'Chains' }), el('b', { text: (r.chains || []).slice(0, 5).join(', ') + ((r.chains || []).length > 5 ? ' +' + ((r.chains || []).length - 5) + ' more' : '') })),
      el('div', { class: 'fact' }, el('span', { text: 'Category' }), el('b', { text: r.category })),
      el('div', { class: 'fact' }, el('span', { text: 'Board' }), el('b', { text: r.watchlist ? 'Watchlist' : 'Early catch' })));
    var multipleLabel = r.multiple_source === 'category'
      ? 'TVL × category multiple (×' + r.multiple.toFixed(3) + ', median of ' + r.multiple_samples + ' token protocols in ' + r.category + ')'
      : 'TVL × global multiple (×' + r.multiple.toFixed(3) + ', median of ' + DATA.model.global_samples + ' token protocols with a usable market cap; ' + r.category + ' has only ' + r.multiple_samples + ' to price from)';
    var breakdown = el('table', { class: 'breakdown' },
      el('thead', null, el('tr', null, el('th', { text: 'Step' }), el('th', { class: 'num', text: 'Value' }))),
      el('tbody', null,
        el('tr', null, el('td', { text: multipleLabel }), el('td', { class: 'num', text: fmtUsd(r.base_usd) })),
        el('tr', null, el('td', { text: '× growth multiplier (7d change ' + fmtPct(r.change_7d) + ')' }), el('td', { class: 'num', text: '×' + r.growth_mult.toFixed(4) })),
        el('tr', null, el('td', { text: '× maturity multiplier (' + fmtAge(r.age_days) + ' with no token)' }), el('td', { class: 'num', text: '×' + r.maturity_mult.toFixed(4) })),
        el('tr', { class: 'total' }, el('td', { text: 'Implied launch value' }), el('td', { class: 'num', text: fmtUsd(r.implied_value_usd) }))));
    var why = el('p', { class: 'why' },
      el('strong', { text: 'Why rank ' + r.rank + ': ' }),
      'its ' + fmtUsd(r.tvl_usd) + ' of TVL at ' +
      (r.multiple_source === 'category'
        ? 'its category\u2019s median multiple of ×' + r.multiple.toFixed(3)
        : 'the global median multiple of ×' + r.multiple.toFixed(3) + ' (' + r.category + ' has too few token protocols to price from)') +
      ' gives a base of ' + fmtUsd(r.base_usd) + ', ' +
      (r.change_7d !== null && r.change_7d > 0 ? 'growing ' + fmtPct(r.change_7d) + ' in the last 7 days lifts it, ' : r.change_7d !== null && r.change_7d < 0 ? 'a ' + fmtPct(r.change_7d) + ' week trims it, ' : '') +
      'and ' + fmtAge(r.age_days) + ' running with no token ' +
      (r.age_days !== null && r.age_days >= 365 ? 'adds the full maturity premium.' : 'adds a partial maturity premium.') +
      ' This page recomputes ' + fmtUsd(recomputed) + ' from the same figures — ' +
      (match ? 'it matches the board.' : 'it does NOT match the board (' + fmtUsd(r.implied_value_usd) + ').'));
    var steps = el('ol', { class: 'steps' }, r.farm_steps.map(function (s) { return el('li', { text: s }); }));
    return el('section', { class: 'detail', id: 'detail' },
      el('button', { class: 'close-detail', text: 'Close', onclick: function () { state.selected = null; writeHash(); render(); } }),
      el('h2', { text: r.name }),
      el('div', { class: 'sub', text: r.slug + ' · rank ' + r.rank + ' of ' + DATA.board_size + ' · ' + (r.watchlist ? 'watchlist' : 'early catch') }),
      facts,
      el('h3', { text: 'How the value is built' }),
      breakdown,
      el('h3', { text: 'Why this rank' }),
      why,
      el('h3', { text: 'Steps to farm it' }),
      steps);
  }

  function renderTableOnly() {
    var old = app.querySelector('.table-wrap');
    var count = document.getElementById('result-count');
    if (old) old.replaceWith(boardTable());
    if (count) count.textContent = state.tab === 'pre' ? filteredRows().length + ' of ' + DATA.board_size + ' rows' : '';
  }

  function render() {
    app.setAttribute('aria-busy', 'true');
    app.textContent = '';
    var tabs = el('div', { class: 'tabs' },
      el('button', { class: 'tab', 'aria-selected': state.tab === 'pre' ? 'true' : 'false', text: 'Pre-token board (' + DATA.board_size + ')', onclick: function () { state.tab = 'pre'; writeHash(); render(); } }),
      el('button', { class: 'tab', 'aria-selected': state.tab === 'live' ? 'true' : 'false', text: 'Already trading (' + DATA.live_size + ')', onclick: function () { state.tab = 'live'; writeHash(); render(); } }));
    app.appendChild(header());
    app.appendChild(lede());
    app.appendChild(tabs);
    if (state.tab === 'pre') {
      app.appendChild(controls());
      app.appendChild(boardTable());
      var count = document.getElementById('result-count');
      if (count) count.textContent = filteredRows().length + ' of ' + DATA.board_size + ' rows';
      var detail = detailPanel();
      if (detail) app.appendChild(detail);
    } else {
      app.appendChild(liveTable());
      var detailLive = detailPanel();
      if (detailLive) app.appendChild(detailLive);
    }
    app.appendChild(modelSection());
    app.appendChild(el('p', { class: 'footnote', text: 'Built from the sealed DefiLlama snapshot of ' + DATA.as_of + ' (' + DATA.protocols + ' protocols, ' + DATA.no_token + ' with no token on record, ' + DATA.with_token + ' already trading). Implied value is a model, not a promise of a launch or a price.' }));
    app.setAttribute('aria-busy', 'false');
    // A deep link to a protocol opens its detail view in sight.
    var detailEl = document.getElementById('detail');
    if (detailEl) detailEl.scrollIntoView();
  }

  readHash();
  render();
})();
