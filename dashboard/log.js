// Shared by the dashboard's Bot log card and the full log page: how one log entry reads.
window.LM_LOG = (function () {
  var word = { scan_started: 'SCAN', entry_refused: 'REFUSED', entry_skipped: 'SKIPPED', entry_unfilled: 'UNFILLED', trade_opened: 'OPENED', trade_closed: 'CLOSED', news_alert: 'NEWS',
    daily_call: 'CALL', call_skipped: 'NO CALL', call_failed: 'CALL ERROR', calendar_refreshed: 'CALENDAR', calendar_failed: 'CAL ERROR',
    look_started: 'LOOK', look_skipped: 'NO LOOK', look_dropped: 'LOOK DROPPED', driver_failed: 'FEED ERROR', finnhub_news_failed: 'FEED ERROR', finnhub_filings_failed: 'FEED ERROR', prices_partial: 'PRICES',
    settings_changed: 'SETTINGS', close_requested: 'CLOSE', bet_waiting: 'APPROVE?', telegram_control_failed: 'TG ERROR',
    tick_failed: 'ERROR', news_failed: 'NEWS ERROR', order_failed: 'ORDER', stale_price: 'STALE', paused: 'PAUSED', resumed: 'RESUMED', keys_missing: 'NO KEYS', kill_switch_tripped: 'KILL SWITCH', kill_switch_reset: 'RESET' };
  var tone = { info: { bg: 'var(--surface-raised)', fg: 'var(--text)' }, warn: { bg: 'var(--color-warn)', fg: 'var(--text-on-accent)' }, error: { bg: 'var(--color-loss)', fg: 'var(--text-on-accent)' } };
  function explain(e) {
    var dt = {};
    try { dt = JSON.parse(e.detail) || {}; } catch (err) { return e.detail || ''; }
    if (dt.text) return dt.text;
    if (e.kind === 'scan_started') return dt.problem ? dt.problem : 'Market ' + (dt.marketUp ? 'is above its 200-day average: looking for dips.' : 'is below its 200-day average: no new buys today.');
    if (dt.reasons) return (dt.symbol || '') + ': ' + dt.reasons.join(', ');
    if (dt.symbol) return dt.symbol + (dt.reason ? ': ' + dt.reason : '');
    return e.detail || '';
  }
  function when(e) { return new Date(Date.parse(String(e.created_at).replace(' ', 'T') + 'Z')).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); }
  // One entry, ready to show. `filter` is "all", a group name, or "problems".
  function row(e) { var l = tone[e.level] || tone.info; return { verdict: word[e.kind] || String(e.kind).replace(/_/g, ' ').toUpperCase(), etf: when(e), reason: explain(e), bg: l.bg, fg: l.fg }; }
  function matches(e, filter) { return !filter || filter === 'all' ? true : filter === 'problems' ? e.level === 'warn' || e.level === 'error' : e.group === filter; }
  return { row: row, matches: matches };
})();
