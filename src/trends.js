import { periodDays, periodOptions, setDisabledStates } from './insights.js';
import { readPreference, savePreference } from './play-settings.js';
import { getStats, openingMoves, PLACEMENT_GAMES, playerMoveCount, replayGame, REVIEW_KINDS, STARTING_RATING } from './model.js';

const DAY = 86_400_000;
const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const numbers = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const monthDay = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const dateWithYear = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const monthWithYear = new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric', timeZone: 'UTC' });

const groups = {
  'Rating': {
    rating: ['Practice rating', 'Your rating after the last game, carried forward until you play again.', 'rating'],
    peak: ['Peak rating', 'The highest rating you have held up to each date, counting the ' + STARTING_RATING + ' you start with.', 'rating'],
    change: ['Rating change', 'Rating points gained or lost in the selected games.', 'change'],
    placement: ['Placement games left', 'Games remaining until you finish your first ten placement games.', 'games'],
  },
  'Results': {
    games: ['Games played', 'Completed games by local finish date.', 'games'],
    wins: ['Wins', 'Games you won.', 'wins'],
    draws: ['Draws', 'Games you drew.', 'draws'],
    losses: ['Losses', 'Games you lost.', 'losses'],
    winRate: ['Win rate', 'Wins divided by completed games.', '%'],
    scoreRate: ['Score', 'Wins plus half a point per draw, divided by completed games.', '%'],
    streak: ['Current win streak', 'Consecutive wins after the last game on each date.', 'wins'],
    bestStreak: ['Best win streak', 'Your longest run of consecutive wins up to each date.', 'wins'],
  },
  'Activity': {
    activeDays: ['Active days', 'Local dates when you finished at least one game.', 'days'],
    moves: ['Your moves', 'The number of moves you played in completed games.', 'moves'],
    movesPerGame: ['Moves per game', 'Your moves divided by completed games.', 'moves/game'],
  },
  'Move quality': {
    best: ['Best moves', 'Your top-rated moves, including ties.', 'moves'],
    great: ['Great moves', 'Your moves rated Great.', 'moves'],
    ok: ['OK moves', 'Your moves rated OK.', 'moves'],
    good: ['Good moves (older)', 'Moves rated Good before Great and OK were introduced.', 'moves'],
    miss: ['Misses', 'Your moves rated Miss.', 'moves'],
    forced: ['Forced moves', 'Moves with only one legal choice.', 'moves'],
    bestRate: ['Best move rate', 'Best moves divided by analyzed moves with a choice.', '%'],
    greatRate: ['Great move rate', 'Great moves divided by analyzed choices from reviews that use Great and OK.', '%'],
    okRate: ['OK move rate', 'OK moves divided by analyzed choices from reviews that use Great and OK.', '%'],
    goodRate: ['Good move rate (older)', 'Good moves divided by analyzed choices from reviews that used Good.', '%'],
    missRate: ['Miss rate', 'Misses divided by analyzed moves with a choice.', '%'],
    coverage: ['Analysis coverage', 'Analyzed player moves divided by all your moves.', '%'],
  },
};
const metrics = Object.assign({}, ...Object.values(groups));
/** The key of every statistic Trends can plot. */
export const trendMetrics = Object.keys(metrics);
const trendStatistic = { key: 'trend-statistic', options: Object.entries(metrics), defaultValue: 'rating' };
const trendPeriod = { key: 'trend-period', options: periodOptions, defaultValue: '30' };
const snapshotMetrics = new Set(['rating', 'peak', 'streak', 'bestStreak', 'placement']);
const qualityKeys = [...REVIEW_KINDS, 'good'];
const qualityMetrics = new Set(Object.keys(groups['Move quality']));
const splitMetrics = new Set(['great', 'ok', 'greatRate', 'okRate']);
const historicalMetrics = new Set(['good', 'goodRate']);

function usedGood(game) {
  return game.review && Object.hasOwn(game.review, 'good');
}

// Day numbers represent local calendar dates. Advancing a day works across DST.
function dayNumber(time) {
  return Math.floor((time - new Date(time).getTimezoneOffset() * 60_000) / DAY);
}

function openingKey(game) {
  return openingMoves(game)?.join(' ') ?? '';
}

function chronologicalArchive(games) {
  // Stable sort retains archive order when two games share their finish timestamp.
  const ordered = [...games].sort((a, b) => a.endedAt - b.endedAt);
  const ratings = new Map(getStats({ games }).ratingHistory.map(item => [item.gameId, item]));
  // The starting rating counts toward the peak, so the peak never sits below it.
  let peak = STARTING_RATING, streak = 0, bestStreak = 0;
  return ordered.map((game, index) => {
    const { rating, change } = ratings.get(game.id);
    peak = Math.max(peak, rating);
    streak = game.result === 'win' ? streak + 1 : 0;
    bestStreak = Math.max(bestStreak, streak);
    return {
      game, gameNumber: index + 1, day: dayNumber(game.endedAt), weekday: String(new Date(game.endedAt).getDay()),
      opening: openingKey(game), moves: playerMoveCount(game),
      rating, change, peak, streak, bestStreak, placement: Math.max(0, PLACEMENT_GAMES - index - 1),
    };
  });
}

function emptyBucket(start, end) {
  return {
    start, end, games: 0, wins: 0, draws: 0, losses: 0, change: 0, moves: 0, activeDays: 0,
    best: 0, great: 0, ok: 0, good: 0, miss: 0, forced: 0, analyzed: 0, decisions: 0,
    earlierAnalyzed: 0, earlierDecisions: 0,
  };
}

function dateBuckets(entries, period, now) {
  const last = period === null ? entries.at(-1)?.day ?? dayNumber(now) : dayNumber(now);
  const first = period === null ? entries[0]?.day ?? last : last - period + 1;
  const days = last - first + 1;
  const step = days <= 60 ? 'day' : days <= 365 ? 'week' : days <= 1826 ? 'month' : 'year';
  const yearsPerBucket = Math.max(1, Math.ceil(days / (365.25 * 40)));
  const buckets = [];
  for (let start = first; start <= last;) {
    const date = new Date(start * DAY);
    let next = start + 1;
    if (step === 'week') next = start + 7 - (date.getUTCDay() + 6) % 7;
    if (step === 'month') next = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) / DAY;
    if (step === 'year') {
      const nextYear = (Math.floor(date.getUTCFullYear() / yearsPerBucket) + 1) * yearsPerBucket;
      next = Date.UTC(nextYear, 0, 1) / DAY;
    }
    // The latest importable JS date has no representable following month/year.
    const end = Number.isFinite(next) ? Math.min(last, next - 1) : last;
    buckets.push(emptyBucket(start, end));
    start = end + 1;
  }
  return { first, last, buckets, step, yearsPerBucket };
}

function gameBuckets(total, limit) {
  const count = Number.isInteger(limit) && limit > 0 ? Math.min(total, limit) : total;
  const first = total - count + 1;
  const gamesPerBucket = Math.max(1, Math.ceil(count / 60));
  const buckets = [];
  for (let start = first; start <= total; start += gamesPerBucket) {
    buckets.push(emptyBucket(start, Math.min(start + gamesPerBucket - 1, total)));
  }
  return { first: count ? first : null, last: total || null, buckets, step: 'game', gamesPerBucket };
}

function matches(entry, filters) {
  const game = entry.game;
  return (!filters.color || game.playerColor === filters.color)
    && (!filters.opponent || game.level.id === filters.opponent)
    && (!filters.opening || entry.opening === filters.opening)
    && (!filters.weekday || entry.weekday === filters.weekday);
}

function measure(bucket, metric, lastGame) {
  if (snapshotMetrics.has(metric)) return lastGame?.[metric] ?? null;
  if (metric === 'scoreRate') return bucket.games ? 100 * (bucket.wins + bucket.draws * .5) / bucket.games : null;
  if (metric === 'winRate') return bucket.games ? 100 * bucket.wins / bucket.games : null;
  if (metric === 'movesPerGame') return bucket.games ? bucket.moves / bucket.games : null;
  if (metric === 'coverage') return bucket.moves ? 100 * bucket.analyzed / bucket.moves : null;
  if (qualityMetrics.has(metric)) {
    let { analyzed, decisions } = bucket;
    if (historicalMetrics.has(metric)) {
      analyzed = bucket.earlierAnalyzed;
      decisions = bucket.earlierDecisions;
    } else if (splitMetrics.has(metric)) {
      decisions -= bucket.earlierDecisions;
      // If there were no earlier Good moves, even an older review gives an exact zero count.
      if (bucket.good) analyzed -= bucket.earlierAnalyzed;
    }
    if (metric.endsWith('Rate')) return decisions ? 100 * bucket[metric.slice(0, -4)] / decisions : null;
    return analyzed ? bucket[metric] : null;
  }
  return bucket[metric];
}

function aggregate(entries, {
  metric = 'rating', axis = 'date', days = 30, gameLimit = null, now = Date.now(), filters = {}, qualityStore,
  showOpponentColors = true,
} = {}) {
  const byGame = axis === 'game';
  const series = byGame ? gameBuckets(entries.length, gameLimit) : dateBuckets(entries, days, now);
  const coordinate = byGame ? 'gameNumber' : 'day';
  const snapshot = snapshotMetrics.has(metric);
  let pos = byGame ? (series.first ?? 1) - 1 : 0;
  let lastGame = null, games = 0, moves = 0, analyzed = 0, warning = '';
  while (pos < entries.length && entries[pos][coordinate] < series.first) lastGame = entries[pos++];

  for (const bucket of series.buckets) {
    let lastActive = null;
    // Snapshot statistics always use the full record. Filterable statistics show
    // opponent colors only when the player is looking at All opponents.
    const opponents = showOpponentColors && (snapshot || !filters.opponent) ? new Map() : null;
    while (pos < entries.length && entries[pos][coordinate] <= bucket.end) {
      const entry = entries[pos++];
      lastGame = entry;
      if (!snapshot && !matches(entry, filters)) continue;
      bucket.games++;
      if (opponents) {
        const { id, name } = entry.game.level;
        const seen = opponents.get(id);
        if (seen) {
          seen.games++;
          seen.name = name;
        } else opponents.set(id, { id, name, games: 1 });
      }
      bucket[{ win: 'wins', draw: 'draws', loss: 'losses' }[entry.game.result]]++;
      bucket.moves += entry.moves;
      bucket.change += entry.change;
      if (entry.day !== lastActive) bucket.activeDays++;
      lastActive = entry.day;
      if (qualityMetrics.has(metric)) {
        const summary = qualityStore?.summary(entry.game);
        if (summary) {
          for (const key of qualityKeys) bucket[key] += summary[key];
          bucket.analyzed += summary.analyzed;
          bucket.decisions += summary.decisions;
          if (usedGood(entry.game)) {
            bucket.earlierAnalyzed += summary.analyzed;
            bucket.earlierDecisions += summary.decisions;
          }
          warning ||= summary.warning || '';
        }
      }
    }
    bucket.opponents = opponents ? [...opponents.values()] : [];
    // A numbered game excluded by the filters has no observation for this series.
    bucket.value = byGame && !bucket.games ? null : measure(bucket, metric, lastGame);
    games += bucket.games;
    moves += bucket.moves;
    analyzed += bucket.analyzed;
  }
  return { metric, axis, ...series, games, moves, analyzed, warning };
}

const orderedArchives = new WeakMap();

function archiveEntries(games) {
  let entries = orderedArchives.get(games);
  if (!entries) {
    entries = chronologicalArchive(games);
    // Like the rating, the ordered record is kept only for a list that can no longer change.
    if (Object.isFrozen(games)) orderedArchives.set(games, entries);
  }
  return entries;
}

export function buildTrend(games, options) {
  return aggregate(archiveEntries(games), options);
}

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content != null) node.textContent = content;
  return node;
}

function button(className, label, click) {
  const result = element('button', className, label);
  result.type = 'button';
  result.addEventListener('click', click);
  return result;
}

const trendAxis = {
  key: 'trend-axis', options: [['date', 'Date'], ['game', 'Game number']], defaultValue: 'date',
};
const trendGameRange = {
  key: 'trend-game-range', options: [['10', 'Last 10'], ['30', 'Last 30'], ['all', 'All games']], defaultValue: 'all',
};
const trendColors = {
  key: 'trend-opponent-colors', options: [['on'], ['off']], defaultValue: 'on',
};
const trendFiltersOpen = {
  key: 'trend-filters-open', options: [['open'], ['closed']], defaultValue: 'closed',
};

function choiceButtons(label, setting, selected, choose) {
  const group = element('div', 'pc-period-picker');
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', label);
  for (const [value, text] of setting.options) {
    const control = button('pc-period-control', text, () => {
      for (const item of group.children) item.setAttribute('aria-pressed', String(item === control));
      savePreference(setting, value);
      choose(value);
    });
    control.setAttribute('aria-pressed', String(value === selected));
    group.append(control);
  }
  return group;
}

function option(key, name) {
  const item = element('option', '', name);
  item.value = key;
  return item;
}

// The selected label may wrap, even for an imported opponent with a long name.
// The underlying native select handles pointer, keyboard, and Android list access.
function selectField(name, onChange) {
  const field = element('label', 'pc-trend-field');
  const box = element('span', 'pc-trend-selectbox');
  const control = element('select');
  control.setAttribute('aria-label', name);
  const current = element('span', 'pc-trend-selected');
  current.setAttribute('aria-hidden', 'true');
  const syncLabel = () => { current.textContent = control.selectedOptions[0]?.textContent ?? ''; };
  control.addEventListener('change', () => { syncLabel(); onChange(control.value); });
  box.append(control, current);
  field.append(element('span', 'pc-trend-field-label', name), box);
  return { field, control, syncLabel };
}

function scopeOptions(entries) {
  const names = new Map();
  const openings = new Map();
  for (const { game, opening } of entries) {
    names.set(game.level.id, game.level.name);
    if (opening && !openings.has(opening)) {
      const moves = opening.split(' ');
      const line = replayGame({ moves }).history().join(' ');
      openings.set(opening, '1. ' + line + (game.playerColor === 'w' ? ' · White' : ' · Black'));
    }
  }
  const byLabel = (a, b) => a[1].localeCompare(b[1]);
  return {
    color: [['w', 'White'], ['b', 'Black']],
    opponent: [...names].sort(byLabel),
    opening: [...openings].sort(byLabel),
    weekday: [1, 2, 3, 4, 5, 6, 0].map(index => [String(index), weekdays[index]]),
  };
}

const filterNames = {
  color: ['Your color', 'Both colors'], opponent: ['Opponent', 'All opponents'],
  opening: ['Opening', 'All openings'], weekday: ['Weekday', 'All weekdays'],
};
const archiveFilterSettings = new WeakMap();
function settingsForFilters(entries) {
  let settings = archiveFilterSettings.get(entries);
  if (!settings) {
    settings = {};
    for (const [key, values] of Object.entries(scopeOptions(entries))) {
      settings[key] = { key: 'trend-filter-' + key, options: [['', filterNames[key][1]], ...values], defaultValue: '' };
    }
    archiveFilterSettings.set(entries, settings);
  }
  return settings;
}

function dateLabel(bucket) {
  const start = new Date(bucket.start * DAY);
  const end = new Date(bucket.end * DAY);
  if (bucket.start === bucket.end) return dateWithYear.format(start);
  return dateWithYear.formatRange(start, end);
}

function bucketLabel(bucket, byGame) {
  if (!byGame) return dateLabel(bucket);
  if (bucket.start === bucket.end) return 'Game ' + numbers.format(bucket.start);
  return 'Games ' + numbers.format(bucket.start) + '–' + numbers.format(bucket.end);
}

function endpointLabel(trend, coordinate) {
  if (trend.axis === 'game') return 'Game ' + numbers.format(coordinate);
  const date = new Date(coordinate * DAY);
  if (trend.step === 'year') return String(date.getUTCFullYear());
  if (trend.step === 'month') return monthWithYear.format(date);
  const sameYear = new Date(trend.first * DAY).getUTCFullYear() === new Date(trend.last * DAY).getUTCFullYear();
  return (sameYear ? monthDay : dateWithYear).format(date);
}

function count(value, singular, plural = singular + 's') {
  return numbers.format(value) + ' ' + (Math.abs(value) === 1 ? singular : plural);
}

function formatValue(value, metric) {
  if (value === null) return '—';
  const unit = metrics[metric][2];
  if (unit === '%') return numbers.format(value) + '%';
  if (unit === 'change') return (value > 0 ? '+' : '') + count(value, 'pt');
  if (unit === 'rating') return numbers.format(value);
  if (unit === 'moves/game') return numbers.format(value) + ' moves/game';
  const singular = { moves: 'move', games: 'game', wins: 'win', draws: 'draw', losses: 'loss', days: 'day' }[unit];
  return count(value, singular, unit);
}

function unknownReason(metric, bucket) {
  if (!bucket.games) return 'No completed games';
  if (!bucket.moves) return 'No player moves';
  if (splitMetrics.has(metric) && bucket.earlierAnalyzed) {
    return metric.endsWith('Rate') ? 'No analyzed choices from reviews that use Great and OK'
      : 'Earlier Good moves have no Great or OK rating';
  }
  if (historicalMetrics.has(metric)) {
    if (!bucket.earlierAnalyzed) return 'No moves rated with the earlier method';
    if (!bucket.earlierDecisions) return 'Only forced moves in the earlier reviews';
  }
  if (metric.endsWith('Rate') && bucket.analyzed && !bucket.decisions) return 'Only forced moves analyzed';
  return 'No moves analyzed';
}

function axisRange(trend) {
  const unit = metrics[trend.metric][2];
  if (unit === '%') return [0, 100];
  const values = trend.buckets.map(bucket => bucket.value).filter(value => value !== null);
  const max = Math.max(0, ...values), min = Math.min(0, ...values);
  if (unit === 'rating') {
    const lo = Math.min(...values), hi = Math.max(...values);
    const pad = Math.max(5, (hi - lo) / 10);
    return [Math.floor((lo - pad) / 5) * 5, Math.ceil((hi + pad) / 5) * 5];
  }
  if (unit === 'change') {
    const top = Math.ceil(Math.max(Math.abs(min), max, 1));
    return [-top, top];
  }
  return [0, Math.max(1, Math.ceil(max))];
}

function svgNode(tag, attrs) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}

const opponentHues = new Map([['beginner', 161], ['casual', 33], ['club', 218], ['expert', 292]]);

function opponentColor(id) {
  // Archived opponents outside the current presets keep a stable color across filters and axes.
  let hue = opponentHues.get(id);
  if (hue === undefined) {
    hue = 0;
    for (const char of id) hue = (31 * hue + char.charCodeAt(0)) % 360;
  }
  return 'hsl(' + hue + ' 60% var(--trend-color-lightness))';
}

function opponentKey(opponents) {
  const key = element('ul', 'pc-trend-key');
  key.setAttribute('aria-label', 'Opponent colors');
  for (const [id, name] of opponents) {
    const item = element('li');
    const swatch = element('span', 'pc-trend-swatch');
    swatch.style.backgroundColor = opponentColor(id);
    item.append(swatch, element('span', '', name));
    key.append(item);
  }
  return key;
}

// Mixed buckets give each opponent one stripe. The readout gives their game counts.
function drawStroke(svg, colors, x1, y1, x2, y2) {
  const dx = (x2 - x1) / colors.length, dy = (y2 - y1) / colors.length;
  for (const [index, color] of colors.entries()) {
    const mark = svgNode('line', {
      x1: x1 + dx * index, y1: y1 + dy * index,
      x2: x1 + dx * (index + 1), y2: y1 + dy * (index + 1),
      'vector-effect': 'non-scaling-stroke',
    });
    mark.style.color = color;
    svg.append(mark);
  }
}

function drawFrame(trend, colorByOpponent, line) {
  const { buckets, metric } = trend;
  const byGame = trend.axis === 'game';
  const gameSpan = trend.last - trend.first + 1;
  const [min, max] = axisRange(trend);
  const unit = metrics[metric][2];
  const x = index => {
    if (!byGame) return 100 * (index + .5) / buckets.length;
    const { start, end } = buckets[index];
    return 100 * ((start + end) / 2 - trend.first + .5) / gameSpan;
  };
  const y = value => 100 - 100 * (value - min) / (max - min);

  const frame = element('div', 'pc-trend-frame');
  const axis = element('div', 'pc-trend-y-axis');
  const axisValue = v => numbers.format(v) + (unit === '%' ? '%' : '');
  axis.append(element('span', '', axisValue(max)), element('span', '', axisValue(min)));
  if (min < 0 && max > 0) axis.insertBefore(element('span', '', '0'), axis.lastChild);
  const plot = element('div', 'pc-trend-plot');
  plot.setAttribute('aria-label', metrics[metric][0] + (byGame ? ' by game number' : ' by date'));
  const svg = svgNode('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  const opponents = new Map();
  let previous = null;
  for (const [index, bucket] of buckets.entries()) {
    if (bucket.value === null) {
      previous = null;
      continue;
    }
    const cx = x(index), cy = y(bucket.value);
    const colors = bucket.opponents.map(({ id, name }) => {
      opponents.set(id, name);
      return opponentColor(id);
    });
    if (!colors.length) colors.push(colorByOpponent ? 'var(--muted)' : 'var(--trend-blue)');
    const bucketWidth = byGame ? 100 * (bucket.end - bucket.start + 1) / gameSpan : 100 / buckets.length;
    if (line) {
      if (previous) drawStroke(svg, colors, previous.x, previous.y, cx, cy);
      const point = element('i', 'pc-trend-dot');
      point.style.left = cx + '%';
      point.style.top = cy + '%';
      point.style.maxWidth = bucketWidth + '%';
      if (colors.length > 1) point.classList.add('pc-trend-mixed');
      for (const color of colors) {
        const stripe = element('span');
        stripe.style.backgroundColor = color;
        point.append(stripe);
      }
      plot.append(point);
      previous = { x: cx, y: cy };
    } else {
      const width = Math.min(.6 * bucketWidth, 7);
      const left = cx - width / 2;
      if (!bucket.value) {
        drawStroke(svg, colors, left, cy, left + width, cy);
        continue;
      }
      const w = width / colors.length;
      for (const [part, color] of colors.entries()) {
        const bar = svgNode('rect', { x: left + part * w, y: Math.min(cy, y(0)), width: w, height: Math.abs(y(0) - cy) });
        bar.style.color = color;
        svg.append(bar);
      }
    }
  }
  plot.prepend(svg);
  const dates = element('div', 'pc-trend-dates');
  dates.append(element('span', '', endpointLabel(trend, trend.first)));
  if (buckets.length > 1) dates.append(element('span', '', endpointLabel(trend, trend.last)));
  frame.append(axis, plot, dates);
  return { frame, plot, opponents, x };
}

function drawGraph(chart, trend, initialIndex, filtered, colorByOpponent, onSelect) {
  const { buckets, metric } = trend;
  const byGame = trend.axis === 'game';
  const gameSpan = trend.last - trend.first + 1;
  const line = snapshotMetrics.has(metric) || metrics[metric][2] === '%' || metric === 'movesPerGame';
  const { frame, plot, opponents, x } = drawFrame(trend, colorByOpponent, line);
  plot.tabIndex = 0;
  plot.setAttribute('role', 'slider');
  plot.setAttribute('aria-valuemin', String(byGame ? buckets[0].end : 1));
  plot.setAttribute('aria-valuemax', String(byGame ? trend.last : buckets.length));
  const cursor = element('span', 'pc-trend-cursor');
  plot.append(cursor);
  const readout = element('div', 'pc-trend-readout');
  const information = element('div', 'pc-trend-reading');
  information.setAttribute('role', 'status');
  information.setAttribute('aria-live', 'polite');
  const date = element('span', 'pc-trend-date');
  const value = element('strong', 'pc-trend-value');
  const note = element('span', 'pc-trend-reading-note');
  const opponentNote = element('span', 'pc-trend-opponents');
  information.append(date, value, note, opponentNote);
  const stepBack = button('pc-trend-step', '‹', () => inspect(active - 1));
  const stepNext = button('pc-trend-step', '›', () => inspect(active + 1));
  const stepName = byGame ? (trend.gamesPerBucket > 1 ? 'game group' : 'game') : 'date';
  stepBack.setAttribute('aria-label', 'Previous ' + stepName);
  stepNext.setAttribute('aria-label', 'Next ' + stepName);
  readout.append(information, stepBack, stepNext);
  chart.replaceChildren(frame);
  if (opponents.size) chart.append(opponentKey(opponents));
  chart.append(readout);

  let active = initialIndex;
  function inspect(index) {
    active = Math.min(buckets.length - 1, Math.max(0, index));
    const bucket = buckets[active];
    date.textContent = bucketLabel(bucket, byGame);
    value.textContent = formatValue(bucket.value, metric);
    note.textContent = qualityMetrics.has(metric) && bucket.moves
      ? count(bucket.analyzed, 'move') + ' analyzed of ' + numbers.format(bucket.moves)
      : count(bucket.games, filtered ? 'matching game' : 'completed game');
    if (historicalMetrics.has(metric)) note.textContent = count(bucket.earlierDecisions, 'choice') + ' in earlier reviews';
    if (splitMetrics.has(metric) && bucket.earlierAnalyzed && bucket.analyzed > bucket.earlierAnalyzed) {
      note.textContent = count(bucket.decisions - bucket.earlierDecisions, 'choice') + ' rated with Great and OK';
    }
    if (bucket.value === null) note.textContent = unknownReason(metric, bucket);
    if (filtered && !bucket.games) note.textContent = 'No matching games';
    opponentNote.hidden = !bucket.opponents.length;
    opponentNote.textContent = bucket.opponents.length === 1 ? 'vs ' + bucket.opponents[0].name
      : bucket.opponents.map(({ name, games }) => name + ' (' + count(games, 'game') + ')').join(' · ');
    plot.setAttribute('aria-valuenow', String(byGame ? bucket.end : active + 1));
    plot.setAttribute('aria-valuetext', [date.textContent, value.textContent, note.textContent, opponentNote.textContent].filter(Boolean).join(', '));
    cursor.style.left = x(active) + '%';
    setDisabledStates([stepBack, stepNext], [active === 0, active === buckets.length - 1], plot);
    onSelect(bucket.start);
  }

  plot.addEventListener('click', event => {
    const rect = plot.getBoundingClientRect();
    const fraction = (event.clientX - rect.left) / rect.width;
    if (byGame) {
      const gameNumber = Math.min(trend.last, trend.first + Math.floor(fraction * gameSpan));
      inspect(buckets.findIndex(bucket => bucket.end >= gameNumber));
    } else inspect(Math.floor(fraction * buckets.length));
  });
  plot.addEventListener('keydown', event => {
    const destination = { ArrowLeft: active - 1, ArrowDown: active - 1, ArrowRight: active + 1, ArrowUp: active + 1, Home: 0, End: buckets.length - 1 };
    if (!Object.hasOwn(destination, event.key)) return;
    event.preventDefault();
    inspect(destination[event.key]);
  });
  inspect(active);
}

function emptyTrend(trend, archiveSize, filtered) {
  if (!archiveSize) return ['No completed games yet', 'Finish a game to start your history.'];
  if (!trend.games && !snapshotMetrics.has(trend.metric)) {
    const range = trend.axis === 'game' ? 'game range' : 'date range';
    return ['No games in this selection', 'Try a different ' + range + (filtered ? ' or game filter.' : '.')];
  }
  if (trend.buckets.some(bucket => bucket.value !== null)) return null;
  if (!trend.games) return ['No games in this selection', 'Try a different date range.'];
  if (!trend.moves) return ['No player moves', 'These games ended before your first move.'];
  const earlier = trend.buckets.some(bucket => bucket.earlierAnalyzed);
  if (earlier && splitMetrics.has(trend.metric)) {
    return ['Great and OK unavailable', trend.metric.endsWith('Rate')
      ? 'This selection has no analyzed choices from reviews that use Great and OK.' : 'Earlier reviews saved Good as a single count.'];
  }
  if (historicalMetrics.has(trend.metric)) {
    return ['No earlier Good ratings', earlier ? 'The earlier reviews contain only forced moves.'
      : 'This selection has no moves rated with the earlier method.'];
  }
  return trend.analyzed ? ['No analyzed choices', 'The analyzed moves were forced.']
    : ['No moves analyzed yet', trend.warning ? '' : 'This graph fills in as your archived moves are analyzed.'];
}

function sameTrendValues(previous, trend) {
  return previous?.first === trend.first && previous.last === trend.last && previous.warning === trend.warning
    && trend.buckets.every((point, i) => point.analyzed === previous.buckets[i].analyzed && point.value === previous.buckets[i].value);
}

// Stats reads the same device preferences and plots the same buckets as the full Trends view.
export function renderTrendPreview(container, heading, games, qualityStore) {
  const entries = archiveEntries(games);
  let options, caption, previous;
  function draw(analysisOnly) {
    const trend = aggregate(entries, options);
    if (analysisOnly && sameTrendValues(previous, trend)) return;
    previous = trend;
    const empty = emptyTrend(trend, games.length, Object.values(options.filters).some(Boolean));
    if (!games.length) {
      container.replaceChildren(element('p', 'stat-note', empty[1]));
      return;
    }
    const scope = element('p', 'pc-preview-scope', caption);
    container.replaceChildren(scope);
    if (empty) {
      container.append(element('p', 'stat-note', empty[0]));
      return;
    }
    const { frame, plot, opponents } = drawFrame(trend, options.showOpponentColors, true);
    const latest = trend.buckets.findLast(bucket => bucket.games) ?? trend.buckets.at(-1);
    const label = bucketLabel(latest, options.axis === 'game');
    const reading = formatValue(latest.value, options.metric);
    const value = element('p', 'pc-preview-value');
    value.append(element('strong', '', reading), ' · ' + label);
    if (latest.value === null) value.append(' · ' + unknownReason(options.metric, latest));
    plot.setAttribute('role', 'img');
    plot.setAttribute('aria-label', plot.getAttribute('aria-label') + ', ' + label + ', ' + reading);
    container.append(value, frame);
    if (opponents.size) container.append(opponentKey(opponents));
  }

  function refreshSettings() {
    const metric = readPreference(trendStatistic);
    const axis = readPreference(trendAxis);
    const rangeSetting = axis === 'game' ? trendGameRange : trendPeriod;
    const range = readPreference(rangeSetting);
    const labels = [axis === 'game' ? 'Game number' : 'Date', rangeSetting.options.find(([key]) => key === range)[1]];
    const filters = {};
    if (!snapshotMetrics.has(metric)) {
      for (const [key, setting] of Object.entries(settingsForFilters(entries))) {
        filters[key] = readPreference(setting);
        if (filters[key]) labels.push(setting.options.find(([value]) => value === filters[key])[1]);
      }
    }
    caption = labels.join(' · ');
    heading.textContent = metric === 'rating' ? 'Rating history' : metrics[metric][0];
    options = {
      metric, axis, filters, qualityStore, showOpponentColors: readPreference(trendColors) === 'on' && !filters.opponent,
      gameLimit: axis === 'game' && range !== 'all' ? Number(range) : null,
      days: axis === 'date' ? periodDays(range) : null,
    };
    draw(false);
  }
  refreshSettings();
  return { refreshSettings, refreshAnalysis() { if (qualityMetrics.has(options.metric)) draw(true); } };
}

export function renderTrends(container, state, qualityStore) {
  const root = element('div', 'pc-insights pc-trends');
  const settings = element('div', 'pc-trend-settings');
  let entries = archiveEntries(state.games);
  let metric = readPreference(trendStatistic), period = readPreference(trendPeriod);
  let axis = readPreference(trendAxis), gameRange = readPreference(trendGameRange);
  let selectedPosition = null, availableOptions;
  const filters = {};
  const metricField = selectField('Statistic', key => {
    metric = key;
    savePreference(trendStatistic, key);
    refreshMetrics();
    render();
  });
  let hasEarlierReviews = state.games.some(usedGood), showsHistorical;
  function refreshMetrics() {
    const includeHistorical = hasEarlierReviews || historicalMetrics.has(metric);
    if (showsHistorical === includeHistorical) return;
    showsHistorical = includeHistorical;
    metricField.control.replaceChildren();
    for (const [label, items] of Object.entries(groups)) {
      const group = element('optgroup');
      group.label = label;
      for (const [key, [name]] of Object.entries(items)) {
        if (includeHistorical || !historicalMetrics.has(key)) group.append(option(key, name));
      }
      metricField.control.append(group);
    }
    metricField.control.value = metric;
    metricField.syncLabel();
  }
  refreshMetrics();
  function resetPosition() {
    selectedPosition = null;
    render();
  }
  const axisField = element('div', 'pc-trend-field');
  axisField.append(element('span', 'pc-trend-field-label', 'X-axis'),
    choiceButtons('X-axis', trendAxis, axis, value => {
      axis = value;
      resetPosition();
    }));
  const datePicker = choiceButtons('Trend period', trendPeriod, period, value => {
    period = value;
    resetPosition();
  });
  const gamePicker = choiceButtons('Game range', trendGameRange, gameRange, value => {
    gameRange = value;
    resetPosition();
  });
  settings.append(metricField.field, axisField, datePicker, gamePicker);

  const filterBox = element('details', 'pc-trend-filters');
  const filterToggle = element('summary', 'pc-trend-toggle', 'Game filters');
  const filterGrid = element('div', 'pc-trend-filter-grid');
  const controls = {};
  for (const [key, [label, all]] of Object.entries(filterNames)) {
    controls[key] = selectField(label, value => {
      filters[key] = value;
      savePreference(availableOptions[key], value);
      resetPosition();
    });
    controls[key].control.append(option('', all));
    controls[key].syncLabel();
    filterGrid.append(controls[key].field);
  }
  function refreshOptions() {
    if (availableOptions) return;
    availableOptions = settingsForFilters(entries);
    for (const [key, { control, syncLabel }] of Object.entries(controls)) {
      const setting = availableOptions[key];
      control.replaceChildren(...setting.options.map(([value, name]) => option(value, name)));
      control.value = filters[key] = readPreference(setting);
      syncLabel();
    }
  }
  filterBox.open = readPreference(trendFiltersOpen) === 'open';
  filterToggle.addEventListener('click', event => {
    // The native toggle event runs later and can be lost on an immediate reload.
    event.preventDefault();
    filterBox.open = !filterBox.open;
    savePreference(trendFiltersOpen, filterBox.open ? 'open' : 'closed');
    if (filterBox.open) refreshOptions();
  });
  filterBox.append(filterToggle, filterGrid);

  const scope = element('p', 'pc-trend-scope');
  const scopeRow = element('div', 'pc-trend-scope-row');
  const colorLabel = element('label', 'pc-trend-color-setting');
  const colorToggle = element('input');
  colorToggle.type = 'checkbox';
  colorToggle.checked = readPreference(trendColors) === 'on';
  colorToggle.addEventListener('change', () => {
    savePreference(trendColors, colorToggle.checked ? 'on' : 'off');
    render();
  });
  colorLabel.append(colorToggle, 'Show opponent colors');
  scopeRow.append(scope, colorLabel);
  const chart = element('div', 'pc-trend-chart');
  const definition = element('p', 'pc-insights-note pc-trend-definition');
  const failure = element('div', 'pc-trend-warning');
  const warning = element('p', 'pc-insights-note');
  warning.setAttribute('role', 'status');
  failure.append(warning, button('button small', 'Retry analysis', () => qualityStore.retry()));
  root.append(settings, scopeRow, chart, definition, failure, filterBox);
  container.replaceChildren(root);

  let visibleTrend;
  function render(qualityRefresh = false) {
    const allRecord = snapshotMetrics.has(metric);
    if (!allRecord) refreshOptions();
    const byGame = axis === 'game';
    datePicker.hidden = byGame;
    gamePicker.hidden = !byGame;
    const gameLimit = gameRange === 'all' ? null : Number(gameRange);
    const allOpponents = allRecord || !filters.opponent;
    colorLabel.hidden = !allOpponents || !entries.length;
    definition.hidden = !entries.length;
    const colorByOpponent = allOpponents && colorToggle.checked;
    const trend = aggregate(entries, {
      metric, axis, gameLimit, days: periodDays(period), filters, qualityStore, showOpponentColors: colorByOpponent,
    });
    if (qualityRefresh && sameTrendValues(visibleTrend, trend)) return;
    visibleTrend = trend;
    failure.hidden = !trend.warning;
    warning.textContent = trend.warning;
    const activeFilters = Object.values(filters).filter(Boolean).length;
    filterBox.hidden = allRecord;
    filterToggle.textContent = activeFilters ? 'Game filters (' + activeFilters + ')' : 'Game filters';
    const cadence = {
      day: 'Daily', week: 'Weekly', month: 'Monthly',
      year: trend.yearsPerBucket > 1 ? trend.yearsPerBucket + '-year intervals' : 'Yearly',
      game: trend.gamesPerBucket > 1 ? 'Groups of ' + numbers.format(trend.gamesPerBucket) + ' games' : 'Per game',
    }[trend.step];
    scope.textContent = cadence + ' · ' + count(trend.games, 'game');
    if (qualityMetrics.has(metric)) scope.textContent += ' · ' + numbers.format(trend.analyzed) + '/' + count(trend.moves, 'move') + ' analyzed';
    const gameDefinition = {
      rating: 'Your practice rating after each game.',
      peak: 'Your highest practice rating up to each game, including the ' + STARTING_RATING + ' you start with.',
      games: 'Completed games in the selection.',
      streak: 'Consecutive wins up to each game.',
      bestStreak: 'Your longest run of consecutive wins up to each game.',
    };
    definition.textContent = (byGame && gameDefinition[metric]) || metrics[metric][1];
    if (allRecord && activeFilters) definition.textContent += ' Game filters do not apply.';
    const empty = emptyTrend(trend, entries.length, activeFilters);
    if (empty) {
      chart.replaceChildren(element('div', 'pc-trend-empty'));
      chart.firstChild.append(element('h3', 'pc-insights-heading', empty[0]), element('p', 'pc-insights-note', empty[1]));
      return;
    }
    let index = selectedPosition === null ? -1 : trend.buckets.findIndex(b => b.start <= selectedPosition && b.end >= selectedPosition);
    if (index < 0) index = trend.buckets.findLastIndex(b => b.games);
    if (index < 0) index = trend.buckets.length - 1;
    const focusLabel = chart.contains(document.activeElement) ? document.activeElement.getAttribute('aria-label') : null;
    drawGraph(chart, trend, index, !allRecord && activeFilters > 0, colorByOpponent,
      position => { selectedPosition = position; });
    if (focusLabel) {
      // A redraw can leave the stepper that had focus disabled. Keep focus in the chart.
      const target = [...chart.querySelectorAll('[aria-label]')].find(node => node.getAttribute('aria-label') === focusLabel);
      const usable = target && !target.disabled ? target
        : chart.querySelector('.pc-trend-step:not(:disabled)') ?? chart.querySelector('.pc-trend-plot');
      usable?.focus({ preventScroll: true });
    }
  }
  render();
  return nextState => {
    const archiveChanged = nextState.games !== state.games;
    if (!archiveChanged && !qualityMetrics.has(metric)) return;
    if (archiveChanged) {
      entries = archiveEntries(nextState.games);
      hasEarlierReviews = nextState.games.some(usedGood);
      refreshMetrics();
      availableOptions = null;
      if (filterBox.open || Object.values(filters).some(Boolean)) refreshOptions();
    }
    state = nextState;
    render(!archiveChanged);
  };
}
