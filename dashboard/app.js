// Signal & Noise dashboard. Reads window.RADAR (data.js, written by main.ts
// from the same board as board.json) and renders it with no network:
// spotlight, model panel with out-of-sample validation, a filterable and
// sortable board, a detail view with the value waterfall and farm plan for
// every protocol, and the live-token comparables the model was fitted on.
(function () {
  var R = window.RADAR;
  var rows = R.rows;
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  function money(v) {
    if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
    if (v >= 1e6) return '$' + (v / 1e6).toFixed(v >= 1e8 ? 0 : 1) + 'M';
    if (v >= 1e3) return '$' + (v / 1e3).toFixed(0) + 'K';
    return '$' + v;
  }
  function pct(v) { return v == null ? '—' : (v > 0 ? '+' : '') + v.toFixed(1) + '%'; }
  function ageLabel(days) {
    if (days == null) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + ' yr';
    return Math.round(days / 30.4) + ' mo';
  }

  var farmCount = rows.filter(function (r) { return r.verdict === 'FARM'; }).length;
  $('stats').innerHTML = [
    [rows.length, 'launch candidates'],
    [R.watchlist_size + '/' + R.watchlist_size, 'watchlist covered'],
    [R.fit.comps, 'live comps fitted'],
    [farmCount, 'FARM verdicts'],
    [R.as_of, 'snapshot date'],
  ].map(function (s) {
    return '<div class="stat"><b>' + esc(s[0]) + '</b><span>' + esc(s[1]) + '</span></div>';
  }).join('');

  $('spotlight').innerHTML = rows.slice(0, 3).map(function (r) {
    return '<article class="spot" data-slug="' + esc(r.slug) + '">' +
      '<div class="rank">SIGNAL #' + r.rank + (r.watchlist ? ' · WATCHLIST' : ' · BELOW THE FLOOR') + '</div>' +
      '<h2>' + esc(r.name) + '</h2>' +
      '<div class="meta">' + esc(r.category || 'Uncategorised') + ' · ' + esc(r.chains.join(', ')) +
      ' · TVL ' + money(r.tvl_usd) + ' (' + pct(r.change_7d) + ' 7d) · ' + ageLabel(r.age_days) + ' with no token recorded</div>' +
      '<div class="value">' + money(r.implied_value_usd) + '</div>' +
      '<div class="sub">odds-weighted implied value · fitted launch value ' + money(r.fitted_value_usd) +
      ' · launch odds ' + Math.round(r.launch_odds * 100) + '% · <span class="pill ' + r.verdict + '">' + r.verdict + '</span></div></article>';
  }).join('');

  // Model panel: formula, validation against the naive baseline, odds table,
  // and a TVL-vs-implied scatter so the curve's shape is visible.
  var f = R.fit;
  var scatter = (function () {
    var W = 520, H = 230, pad = 34;
    var xs = rows.map(function (r) { return Math.log10(r.tvl_usd); });
    var ys = rows.map(function (r) { return Math.log10(r.implied_value_usd); });
    var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs);
    var y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
    var px = function (x) { return pad + (x - x0) / (x1 - x0) * (W - pad - 8); };
    var py = function (y) { return H - pad - (y - y0) / (y1 - y0) * (H - pad - 10); };
    var dots = rows.map(function (r, i) {
      var c = r.verdict === 'FARM' ? '#3ee08a' : r.verdict === 'WAIT' ? '#f5b84c' : '#5f7266';
      return '<circle cx="' + px(xs[i]).toFixed(1) + '" cy="' + py(ys[i]).toFixed(1) +
        '" r="' + (r.rank <= 3 ? 4.5 : 2.4) + '" fill="' + c + '" opacity="0.85"><title>' +
        esc(r.name) + '</title></circle>';
    }).join('');
    return '<svg class="scatter" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="TVL against implied value">' +
      '<line x1="' + pad + '" y1="' + (H - pad) + '" x2="' + (W - 8) + '" y2="' + (H - pad) + '" stroke="#223128"/>' +
      '<line x1="' + pad + '" y1="10" x2="' + pad + '" y2="' + (H - pad) + '" stroke="#223128"/>' + dots +
      '<text x="' + (W - 130) + '" y="' + (H - 12) + '">TVL (log) →</text>' +
      '<text x="4" y="18">implied ↑</text></svg>';
  })();

  $('modelPanel').innerHTML =
    '<h2>The model — fitted on the market that already trades, validated out of sample</h2>' +
    '<div class="modelGrid"><div>' +
    '<div class="formula">log(mcap) = ' + f.intercept + ' + ' + f.slope + ' × log(TVL)   [' + f.comps + ' live comps, R² ' + f.r2 + ']\n' +
    'fitted = curve × category adj. × growth × chain breadth\n' +
    'implied = fitted × (0.35 + 0.65 × launch odds)</div>' +
    '<p>Value grows slower than TVL (slope ' + f.slope + '), because bigger protocols trade at lower multiples. ' +
    'Category adjustments are median residuals of each category\'s own comps, shrunk by sample size. ' +
    'Launch odds are empirical: the share of same-age, same-category protocols that already record a token. ' +
    'No protocol name is special-cased; the same function scores every row. ' +
    'Protocols whose token already trades are never ranked — they are the evidence, shown below the board.</p></div>' +
    '<div><h3>Out-of-sample check (leave-one-out)</h3>' +
    '<div class="kv"><span>This curve: median error</span><b>×' + Math.exp(f.loo_median_log_error).toFixed(1) + '</b></div>' +
    '<div class="bar"><i style="width:' + Math.round(f.loo_within_2x * 100) + '%"></i></div>' +
    '<div class="kv"><span>Predicted within 2×</span><b>' + Math.round(f.loo_within_2x * 100) + '%</b></div>' +
    '<div class="kv"><span>Flat ' + f.global_median_multiple + '× TVL baseline: median error</span><b>×' + Math.exp(f.baseline_median_log_error).toFixed(1) + '</b></div>' +
    '<div class="bar amber"><i style="width:' + Math.round(f.baseline_within_2x * 100) + '%"></i></div>' +
    '<div class="kv"><span>Baseline within 2×</span><b>' + Math.round(f.baseline_within_2x * 100) + '%</b></div>' +
    '<p>Honest error bars: a rank is a claim with a ×' + Math.exp(f.loo_median_log_error).toFixed(1) +
    ' median miss, which is why the board shows odds and verdicts beside every value.</p></div>' +
    '<div><h3>Launch odds by age with no token</h3>' +
    R.odds_buckets.map(function (b) {
      return '<div class="kv"><span>' + esc(b.label) + ' (' + b.n + ' protocols)</span><b>' +
        Math.round(b.rate * 100) + '% launched</b></div>' +
        '<div class="bar"><i style="width:' + Math.round(b.rate * 100) + '%"></i></div>';
    }).join('') +
    '<p>Older with no token usually means closer to one — or never. The odds weight, never decide, the rank.</p></div></div>' +
    '<h3>Every candidate: TVL against implied value (green FARM, amber WAIT, grey SKIP)</h3>' + scatter;

  // Filters.
  function fillSelect(id, values, label) {
    $(id).innerHTML = '<option value="">' + label + '</option>' + values.map(function (v) {
      return '<option>' + esc(v) + '</option>';
    }).join('');
  }
  var categories = [...new Set(rows.map(function (r) { return r.category || 'Uncategorised'; }))].sort();
  var chains = [...new Set(rows.flatMap(function (r) { return r.chains; }))].sort();
  fillSelect('cat', categories, 'All categories');
  fillSelect('chain', chains, 'All chains');

  var selected = rows[0].slug;
  function visible() {
    var q = $('q').value.trim().toLowerCase();
    var cat = $('cat').value, chain = $('chain').value, verdict = $('verdict').value;
    var out = rows.filter(function (r) {
      if (cat && (r.category || 'Uncategorised') !== cat) return false;
      if (chain && r.chains.indexOf(chain) < 0) return false;
      if (verdict && r.verdict !== verdict) return false;
      if ($('watchOnly').checked && !r.watchlist) return false;
      if ($('growingOnly').checked && !(r.change_7d > 0)) return false;
      if (q && (r.name + ' ' + (r.category || '') + ' ' + r.chains.join(' ')).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    var sort = $('sort').value;
    var key = {
      rank: function (r) { return r.rank; },
      tvl: function (r) { return -r.tvl_usd; },
      odds: function (r) { return -r.launch_odds; },
      growth: function (r) { return -(r.change_7d == null ? -999 : r.change_7d); },
      age: function (r) { return -(r.age_days == null ? -1 : r.age_days); },
    }[sort];
    return out.sort(function (a, b) { return key(a) - key(b); });
  }

  function renderBoard() {
    var list = visible();
    $('count').textContent = list.length + ' of ' + rows.length + ' shown';
    $('rows').innerHTML = list.map(function (r) {
      return '<tr data-slug="' + esc(r.slug) + '"' + (r.slug === selected ? ' class="sel"' : '') + '>' +
        '<td class="rankCell">' + r.rank + '</td>' +
        '<td class="nameCell"><b>' + esc(r.name) + '</b><small>' + esc(r.chains.join(' · ')) +
        (r.watchlist ? ' · <span class="watch">WATCHLIST</span>' : '') + '</small></td>' +
        '<td>' + esc(r.category || '—') + '</td>' +
        '<td class="num">' + money(r.tvl_usd) + '</td>' +
        '<td class="num ' + (r.change_7d > 0 ? 'pos' : r.change_7d < 0 ? 'neg' : '') + '">' + pct(r.change_7d) + '</td>' +
        '<td class="num">' + ageLabel(r.age_days) + '</td>' +
        '<td class="num oddsCell">' + Math.round(r.launch_odds * 100) + '%' +
        '<div class="oddsBar"><i style="width:' + Math.round(r.launch_odds * 100) + '%"></i></div></td>' +
        '<td class="num valueCell">' + money(r.implied_value_usd) + '</td>' +
        '<td><span class="pill ' + r.verdict + '">' + r.verdict + '</span></td></tr>';
    }).join('');
    $('foot').textContent = 'Board: ' + rows.length + ' pre-token candidates from ' + R.universe +
      ' protocols in the sealed snapshot (' + R.as_of + '), watchlist ' + R.watchlist_size + '/' + R.watchlist_size +
      ' covered. Wrapped, staked, bridged, versioned and exchange products are excluded by the watchlist rule, ' +
      'applied below the $50M floor too. Implied value is this entry\'s claim, not a promise: see the model panel for its error bars.';
  }

  function renderDetail(slug) {
    var r = rows.find(function (x) { return x.slug === slug; }) || rows[0];
    selected = r.slug;
    var m = r.model;
    $('detail').innerHTML =
      '<div class="rank">RANK #' + r.rank + ' OF ' + rows.length + (r.watchlist ? ' · WATCHLIST' : ' · BELOW THE $50M FLOOR') + '</div>' +
      '<h2>' + esc(r.name) + '</h2>' +
      '<div class="meta">' + esc(r.category || 'Uncategorised') + ' · ' + esc(r.chains.join(', ')) +
      '<br>TVL ' + money(r.tvl_usd) + ' (' + pct(r.change_7d) + ' in 7d) · listed ' + esc(r.listed_at || 'unknown') +
      ' · ' + ageLabel(r.age_days) + ' with no token recorded</div>' +
      '<div class="bigValue">' + money(r.implied_value_usd) + '</div>' +
      '<div class="sub">odds-weighted implied value · <span class="pill ' + r.verdict + '">' + r.verdict + '</span></div>' +
      '<h3>How the number is built</h3><div class="waterfall">' +
      '<div class="wf"><span>Comps curve at this TVL, category adj. ' + (m.category_adjustment >= 0 ? '+' : '') +
      m.category_adjustment + ' (' + m.category_comps + ' comps)</span><b>' + money(Math.round(r.fitted_value_usd / (m.growth_multiplier * m.breadth_multiplier))) + '</b></div>' +
      '<div class="wf"><span>× growth ' + m.growth_multiplier + ' (7d ' + pct(r.change_7d) + ', damped)</span><b>' +
      money(Math.round(r.fitted_value_usd / m.breadth_multiplier)) + '</b></div>' +
      '<div class="wf"><span>× chain breadth ' + m.breadth_multiplier + ' (' + r.chains.length + ' chain' + (r.chains.length > 1 ? 's' : '') + ')</span><b>' + money(r.fitted_value_usd) + '</b></div>' +
      '<div class="wf"><span>× odds weight ' + m.odds_weight + ' (launch odds ' + Math.round(r.launch_odds * 100) + '%)</span><b>' + money(r.implied_value_usd) + '</b></div>' +
      '</div>' +
      '<h3>Farm plan — concrete steps, cost and time</h3>' +
      '<ol class="farm">' + r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>' +
      '<p class="sub">Records no token in the snapshot is not proof it has none. Farm with money you can leave parked, ' +
      'one wallet, and a 90-day review; an airdrop is never owed.</p>';
    renderBoardSelection();
  }
  function renderBoardSelection() {
    document.querySelectorAll('#rows tr').forEach(function (tr) {
      tr.classList.toggle('sel', tr.getAttribute('data-slug') === selected);
    });
  }

  $('livePanel').innerHTML = '<h2>The market that already trades — the comps, kept apart from the board</h2>' +
    '<p style="color:var(--muted);font-size:13.5px;margin:0 0 12px">These ' + R.live_token_protocols +
    ' protocols record a token, so they are never ranked. Their market caps are the evidence the curve is fitted on; ' +
    'the median one trades at ' + f.global_median_multiple + '× TVL.</p>' +
    '<div class="liveGrid">' + R.live.slice(0, 12).map(function (p) {
      return '<div class="liveCard"><b>' + esc(p.name) + (p.symbol ? ' (' + esc(p.symbol) + ')' : '') + '</b>' +
        '<span>' + esc(p.category || '—') + ' · mcap ' + money(p.mcap_usd) + ' · TVL ' + money(p.tvl_usd) +
        ' · ' + p.multiple + '×</span></div>';
    }).join('') + '</div>';

  ['q', 'cat', 'chain', 'verdict', 'watchOnly', 'growingOnly', 'sort'].forEach(function (id) {
    $(id).addEventListener('input', renderBoard);
    $(id).addEventListener('change', renderBoard);
  });
  document.addEventListener('click', function (e) {
    var tr = e.target.closest('[data-slug]');
    if (tr) renderDetail(tr.getAttribute('data-slug'));
  });

  // Screenshot / deep-link states: ?detail=<slug>, ?cat=, ?verdict=, ?q=
  var params = new URLSearchParams(location.search);
  if (params.get('cat')) $('cat').value = params.get('cat');
  if (params.get('chain')) $('chain').value = params.get('chain');
  if (params.get('verdict')) $('verdict').value = params.get('verdict');
  if (params.get('q')) $('q').value = params.get('q');
  if (params.get('watch') === '1') $('watchOnly').checked = true;
  renderBoard();
  renderDetail(params.get('detail') || rows[0].slug);
  if (params.get('scroll') === 'detail') window.scrollTo(0, $('detail').offsetTop - 12);
  if (params.get('scroll') === 'board') window.scrollTo(0, document.querySelector('.controls').offsetTop - 12);
})();
