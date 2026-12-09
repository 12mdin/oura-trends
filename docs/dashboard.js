import {finite, formatDay, formatValue, makeElement, mountChart, mountSpark} from './charts.js';

const scores = [
  {key: 'sleep_score', label: 'Sleep', color: 'sleep'},
  {key: 'activity_score', label: 'Activity', color: 'activity', dash: [6, 4]},
  {key: 'readiness_score', label: 'Readiness', color: 'readiness', dash: [2, 4]},
];
const line = (key, label, color, dash) => ({key, label, color, dash});
const specs = {
  scores: {title: 'Daily scores', subtitle: 'Oura scores on a 0–100 scale', unit: 'score', series: scores, primary: true},
  sleep: {title: 'Time asleep', subtitle: 'Main sleep session · hours', unit: 'h', floor: 0, type: 'bar',
    series: [line('sleep_hours', 'Time asleep', 'sleep')]},
  steps: {title: 'Steps', subtitle: 'Daily step count', floor: 0, type: 'bar',
    series: [line('steps', 'Steps', 'activity')]},
  stages: {title: 'Sleep stages', subtitle: 'Main sleep session · hours', unit: 'h', floor: 0, type: 'stack',
    series: [line('deep_hours', 'Deep', 'deep'), line('light_hours', 'Light', 'light'), line('rem_hours', 'REM', 'rem')]},
  efficiency: {title: 'Sleep efficiency', subtitle: 'Share of time in bed spent asleep · %', unit: '%',
    series: [line('sleep_efficiency', 'Efficiency', 'sleep')]},
  latency: {title: 'Time to fall asleep', subtitle: 'Main sleep session · minutes', unit: 'min', floor: 0,
    series: [line('sleep_latency', 'Sleep latency', 'blue')]},
  calories: {title: 'Active calories', subtitle: 'Energy from activity · kcal', unit: 'kcal', floor: 0, type: 'bar',
    series: [line('active_calories', 'Active calories', 'activity')]},
  movement: {title: 'Time by activity intensity', subtitle: 'Daily movement · minutes', unit: 'min', floor: 0, type: 'stack',
    series: [line('low_activity', 'Low', 'blue'), line('medium_activity', 'Moderate', 'activity'), line('high_activity', 'High', 'readiness')]},
  workouts: {title: 'Logged workouts', subtitle: 'Sessions per day', floor: 0, type: 'bar',
    series: [line('workouts', 'Workouts', 'activity')]},
  hrv: {title: 'Nighttime HRV', subtitle: 'Average during main sleep · milliseconds', unit: 'ms',
    series: [line('sleep_hrv', 'HRV', 'readiness')]},
  lowest: {title: 'Lowest sleeping heart rate', subtitle: 'Main sleep session · beats per minute', unit: 'bpm',
    series: [line('lowest_sleep_hr', 'Lowest heart rate', 'blue')]},
  temperature: {title: 'Temperature deviation', subtitle: 'Difference from your Oura baseline · °C', unit: '°C', center: 0,
    series: [line('temperature_deviation', 'Deviation', 'sleep')]},
  stress: {title: 'Daytime stress and recovery', subtitle: 'Time in Oura’s highest stress and recovery zones · minutes', unit: 'min', floor: 0,
    series: [line('stress', 'High stress', 'activity'), line('recovery', 'High recovery', 'readiness', [5, 3])]},
  spo2: {title: 'Overnight oxygen saturation', subtitle: 'Average SpO₂ · %', unit: '%',
    series: [line('spo2', 'SpO₂', 'blue')]},
  age: {title: 'Cardiovascular age', subtitle: 'Oura estimate · years', unit: 'years',
    series: [line('vascular_age', 'Cardiovascular age', 'readiness')]},
  vo2: {title: 'VO₂ max', subtitle: 'Oura estimate · mL/kg/min', unit: 'mL/kg/min',
    series: [line('vo2_max', 'VO₂ max', 'blue')]},
  heartRate: {title: 'Heart rate samples', subtitle: 'Daily mean of recorded samples · beats per minute', unit: 'bpm',
    series: [line('heart_rate', 'Mean heart rate', 'blue')]},
  battery: {title: 'Ring battery', subtitle: 'Daily low and high recorded charge · %', unit: '%', floor: 0,
    series: [line('battery_low', 'Daily low', 'sleep'), line('battery_high', 'Daily high', 'readiness', [4, 3])]},
};

const titles = {overview: 'Your Oura trends', sleep: 'Sleep trends', activity: 'Activity trends', recovery: 'Recovery trends', data: 'Explore your data'};
const collections = {
  daily_sleep: 'Sleep scores', daily_activity: 'Daily activity', daily_readiness: 'Readiness scores',
  sleep: 'Sleep sessions', heartrate: 'Heart rate samples', workout: 'Workouts', tag: 'Tags',
  enhanced_tag: 'Enhanced tags', session: 'Guided and unguided sessions', daily_spo2: 'Overnight SpO₂',
  sleep_time: 'Bedtime recommendations', rest_mode_period: 'Rest Mode', ring_configuration: 'Ring configuration',
  daily_stress: 'Daytime stress', daily_resilience: 'Resilience', daily_cardiovascular_age: 'Cardiovascular age',
  vO2_max: 'VO₂ max', ring_battery_level: 'Ring battery samples', personal_info: 'Profile',
};
const niceCollection = (key) => collections[key] || key.replaceAll('_', ' ');
const dashboard = document.querySelector('#dashboard');
const viewTitle = document.querySelector('#view-title');
const dateRange = document.querySelector('#date-range');
const refresh = document.querySelector('#refresh');
const syncLabel = document.querySelector('#sync-label');
const error = document.querySelector('#error');
const compactGaps = document.querySelector('#compact-gaps');
const demo = document.body.dataset.mode === 'demo';
let sampleRequest;
let period = '90';
let view = 'overview';
let data;
let lastResponse;
let trendRequest;
let recordRequest;
let recordCollection;
let recordPage = 1;
let rolling = false;
const hiddenScores = new Set();
const dispose = [];
const formatCount = new Intl.NumberFormat();

function section(title, subtitle = '', className = '') {
  const card = makeElement('section', `card${className ? ` ${className}` : ''}`);
  const header = makeElement('header', 'panel-header');
  const heading = makeElement('div');
  heading.append(makeElement('h2', '', title));
  if (subtitle) heading.append(makeElement('p', 'panel-subtitle', subtitle));
  header.append(heading);
  card.append(header);
  return card;
}

function legendItem(metric, button = false) {
  const element = makeElement(button ? 'button' : 'span', `legend-${button ? 'button' : 'item'} series-${metric.color}`);
  element.append(makeElement('span', 'swatch'), makeElement('span', '', metric.label));
  if (button) element.type = 'button';
  return element;
}

function metricCards() {
  const group = makeElement('section', 'metrics');
  group.setAttribute('aria-label', 'Average Oura scores in the selected range');
  for (const metric of scores) {
    const source = data.days.map((day) => day[metric.key]);
    const observations = source.filter(finite);
    const card = makeElement('article', `card metric series-${metric.color}`);
    const text = makeElement('div');
    const label = makeElement('h2', 'key');
    label.append(makeElement('span', 'swatch'), makeElement('span', '', `${metric.label} score`));
    const average = observations.length ? observations.reduce((a, b) => a + b) / observations.length : null;
    const number = makeElement('p', 'metric-value', finite(average) ? Math.round(average).toString() : '—');
    if (finite(average)) number.append(makeElement('small', '', ' / 100'));
    const context = finite(average) ? `Average · ${observations.length} ${observations.length === 1 ? 'day' : 'days'}` : 'No scores in range';
    text.append(label, number, makeElement('p', 'metric-context', context));
    const spark = makeElement('canvas', 'spark');
    spark.setAttribute('aria-hidden', 'true');
    card.append(text, spark);
    group.append(card);
    dispose.push(mountSpark(spark, source, metric.color, compactGaps.checked));
  }
  return group;
}

function chart(spec) {
  const card = section(spec.title, spec.subtitle, spec.primary ? 'primary-chart' : '');
  const plot = makeElement('div', 'plot');
  let detachPlot;
  const draw = () => {
    if (detachPlot) detachPlot();
    detachPlot = mountChart(plot, data.days, spec, {
      compact: compactGaps.checked, rolling: spec.primary && rolling,
      hidden: spec.primary ? hiddenScores : undefined,
    });
  };
  if (spec.series.length > 1) {
    const tools = makeElement('div', 'chart-tools');
    const legend = makeElement('div', 'legend');
    for (const metric of spec.series) {
      const item = legendItem(metric, !!spec.primary);
      if (spec.primary) {
        item.setAttribute('aria-pressed', String(!hiddenScores.has(metric.key)));
        item.addEventListener('click', () => {
          if (hiddenScores.has(metric.key)) hiddenScores.delete(metric.key);
          else if (hiddenScores.size < scores.length - 1) hiddenScores.add(metric.key);
          item.setAttribute('aria-pressed', String(!hiddenScores.has(metric.key)));
          draw();
        });
      }
      legend.append(item);
    }
    tools.append(legend);
    if (spec.primary) {
      const toggle = makeElement('input');
      toggle.type = 'checkbox';
      toggle.title = 'Average of available scores over up to seven calendar days in this range';
      toggle.checked = rolling;
      toggle.addEventListener('change', () => { rolling = toggle.checked; draw(); });
      const smoothing = makeElement('label', 'smoothing');
      smoothing.append(toggle, makeElement('span', '', '7-day average'));
      tools.append(smoothing);
    }
    card.append(tools);
  }
  card.append(plot);
  if (spec.primary) {
    const recorded = data.days.filter((day) => scores.some((metric) => finite(day[metric.key]))).length;
    const gapNote = compactGaps.checked ? 'Breaks of 4+ days are shortened.' : 'Dates are spaced by calendar day.';
    card.append(makeElement('p', 'plot-note', `${recorded} of ${data.days.length} days with scores · ${gapNote}`));
  }
  requestAnimationFrame(() => { if (plot.isConnected) draw(); });
  dispose.push(() => { if (detachPlot) detachPlot(); });
  return card;
}

function row(...metrics) {
  const element = makeElement('div', 'chart-row');
  element.append(...metrics.map(chart));
  return element;
}

function coverageTable() {
  const card = section('Data coverage', 'Record counts for the selected range and your full history');
  const scroller = makeElement('div', 'table-scroll');
  const table = makeElement('table');
  const header = makeElement('tr');
  for (const [index, text] of ['Collection', 'First date', 'Latest date', 'In range', 'Total'].entries()) {
    const cell = makeElement('th', index > 2 ? 'numeric' : '', text);
    cell.scope = 'col';
    header.append(cell);
  }
  table.append(makeElement('thead'));
  table.tHead.append(header);
  const body = makeElement('tbody');
  for (const source of data.coverage) {
    const tr = makeElement('tr');
    tr.append(makeElement('td', '', niceCollection(source.collection)), makeElement('td', '', formatDay(source.first_day, true)),
      makeElement('td', '', formatDay(source.last_day, true)), makeElement('td', 'numeric', formatCount.format(source.in_range)),
      makeElement('td', 'numeric', formatCount.format(source.total)));
    body.append(tr);
  }
  table.append(body);
  scroller.append(table);
  card.append(scroller);
  return card;
}

async function fetchJSON(path, signal) {
  const response = await fetch(path, {signal});
  const body = await response.text();
  const result = JSON.parse(body);
  if (!response.ok) throw new Error(result.error || 'Could not read your Oura data.');
  return {body, result};
}

async function fetchData(path, signal) {
  if (!demo) return fetchJSON(path, signal);
  if (!sampleRequest) {
    sampleRequest = fetchJSON('./demo-data.json').then(({result}) => result).catch((problem) => {
      sampleRequest = undefined;
      throw problem;
    });
  }
  const sample = await sampleRequest;
  const query = new URL(path, window.location.origin);
  const range = query.searchParams.get('period');
  const days = range === 'all' ? sample.trends.days : sample.trends.days.slice(-Number(range));
  const start = days[0].day;
  const inRange = (entry) => !entry.day || entry.day >= start;
  let result;
  if (query.pathname === '/api/records') {
    const collection = query.searchParams.get('collection');
    const records = (sample.records[collection] || []).filter(inRange);
    const pages = Math.max(1, Math.ceil(records.length / sample.page_size));
    const page = Math.min(Number(query.searchParams.get('page')), pages);
    result = {total: records.length, page, pages, records: records.slice((page - 1) * sample.page_size, page * sample.page_size)};
  } else {
    const coverage = sample.trends.coverage.map((source) => ({...source,
      in_range: sample.records[source.collection].filter(inRange).length}));
    result = {...sample.trends, start, days, coverage};
  }
  return {result, body: JSON.stringify(result)};
}

function recordsPanel() {
  const card = section('API records');
  if (!data.coverage.length) {
    card.append(makeElement('p', 'empty', 'No records have been synced yet.'));
    return card;
  }
  const tools = makeElement('div', 'data-tools');
  const label = makeElement('label', '', 'Collection');
  const select = makeElement('select');
  for (const source of data.coverage) {
    const option = makeElement('option', '', niceCollection(source.collection));
    option.value = source.collection;
    select.append(option);
  }
  select.value = recordCollection || (data.coverage.some((source) => source.collection === 'daily_sleep')
    ? 'daily_sleep' : data.coverage[0].collection);
  if (!select.value) select.selectedIndex = 0;
  recordCollection = select.value;
  label.append(select);
  const summary = makeElement('p', 'panel-subtitle');
  summary.setAttribute('role', 'status');
  tools.append(label, summary);
  const list = makeElement('div');
  const pager = makeElement('div', 'pager');
  card.append(tools, list, pager);

  async function renderRecords(page) {
    if (recordRequest) recordRequest.abort();
    const controller = new AbortController();
    recordRequest = controller;
    const query = new URLSearchParams({period, collection: recordCollection, page});
    summary.textContent = 'Reading records…';
    try {
      const {result} = await fetchData(`/api/records?${query}`, controller.signal);
      if (controller.signal.aborted || !card.isConnected) return;
      recordPage = result.page;
      summary.textContent = `${formatCount.format(result.total)} records in range`;
      const records = result.records.map(({day, payload}) => {
        const details = makeElement('details', 'record');
        const dateLabel = formatDay(day, true);
        const time = typeof payload.timestamp === 'string' ? payload.timestamp.slice(11, 19) : '';
        const note = payload.score ?? payload.bpm ?? payload.level ?? payload.activity;
        const display = [dateLabel === '—' ? niceCollection(recordCollection) : dateLabel, time, note].filter(
          (value) => value != null && value !== '').join(' · ');
        details.append(makeElement('summary', '', display), makeElement('pre', '', JSON.stringify(payload, null, 2)));
        return details;
      });
      list.replaceChildren(...(records.length ? records : [makeElement('p', 'empty', 'No records in this date range.')]));
      pager.replaceChildren();
      if (result.pages > 1) {
        const previous = makeElement('button', '', 'Previous');
        const next = makeElement('button', '', 'Next');
        previous.type = next.type = 'button';
        previous.disabled = result.page === 1;
        next.disabled = result.page === result.pages;
        previous.addEventListener('click', () => renderRecords(result.page - 1));
        next.addEventListener('click', () => renderRecords(result.page + 1));
        pager.append(previous, makeElement('span', '', `Page ${formatCount.format(result.page)} of ${formatCount.format(result.pages)}`), next);
      }
    } catch (problem) {
      if (problem.name === 'AbortError') return;
      list.replaceChildren(makeElement('p', 'error', problem.message));
      pager.replaceChildren();
      summary.textContent = '';
    }
  }

  select.addEventListener('change', () => { recordCollection = select.value; renderRecords(1); });
  renderRecords(recordPage);
  return card;
}

function render() {
  for (const stop of dispose.splice(0)) stop();
  if (recordRequest) recordRequest.abort();
  dashboard.replaceChildren();
  viewTitle.textContent = titles[view];
  if (!data) return;
  if (data.start) {
    dateRange.textContent = data.start === data.end ? formatDay(data.end, true)
      : `${formatDay(data.start, data.start.slice(0, 4) !== data.end.slice(0, 4))} – ${formatDay(data.end, true)}`;
  } else dateRange.textContent = '';
  if (!data.days.length && view !== 'data') {
    dashboard.append(makeElement('p', 'card empty', 'Your trends will appear after your first Oura sync.'));
    return;
  }
  if (view === 'overview') dashboard.append(metricCards(), chart(specs.scores), row(specs.sleep, specs.steps));
  if (view === 'sleep') dashboard.append(chart(specs.stages), row(specs.sleep, specs.efficiency), row(specs.latency, specs.spo2));
  if (view === 'activity') dashboard.append(row(specs.steps, specs.calories), row(specs.movement, specs.workouts));
  if (view === 'recovery') {
    dashboard.append(row(specs.hrv, specs.lowest), row(specs.temperature, specs.stress), row(specs.spo2, specs.age));
    if (data.days.some(({vo2_max}) => finite(vo2_max))) dashboard.append(chart(specs.vo2));
  }
  if (view === 'data') dashboard.append(row(specs.heartRate, specs.battery), coverageTable(), recordsPanel());
}

async function load(manual = false) {
  if (trendRequest) trendRequest.abort();
  const controller = new AbortController();
  trendRequest = controller;
  if (manual || !data) {
    dashboard.setAttribute('aria-busy', 'true');
    refresh.disabled = true;
  }
  try {
    const query = new URLSearchParams({period});
    const {body, result} = await fetchData(`/api/trends?${query}`, controller.signal);
    if (controller.signal.aborted) return;
    if (manual || body !== lastResponse) {
      data = result;
      lastResponse = body;
      render();
    }
    const status = demo ? 'Synthetic demo data' : data.end ? `Data through ${formatDay(data.end)}` : 'No synced data';
    if (syncLabel.textContent !== status) syncLabel.textContent = status;
    syncLabel.classList.toggle('ready', !!data.end);
    error.hidden = true;
  } catch (problem) {
    if (problem.name === 'AbortError') return;
    error.textContent = problem.message;
    error.hidden = false;
    syncLabel.textContent = 'Refresh needed';
    syncLabel.classList.remove('ready');
  } finally {
    if (trendRequest === controller) {
      dashboard.setAttribute('aria-busy', 'false');
      refresh.disabled = false;
    }
  }
}

document.querySelector('#views').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-view]');
  if (!button || button.dataset.view === view) return;
  document.querySelector('#views [aria-current]').removeAttribute('aria-current');
  button.setAttribute('aria-current', 'page');
  view = button.dataset.view;
  render();
});
document.querySelector('#period').addEventListener('change', (event) => {
  period = event.target.value;
  recordPage = 1;
  load(true);
});
refresh.addEventListener('click', () => load(true));
compactGaps.addEventListener('change', render);
if (!demo) {
  document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
  setInterval(() => { if (!document.hidden) load(); }, 60_000);
} else {
  document.title = 'Oura Trends Demo';
  syncLabel.textContent = 'Synthetic demo data';
}
load();
