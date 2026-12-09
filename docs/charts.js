export const finite = Number.isFinite;

const shortDate = new Intl.DateTimeFormat(undefined, {month: 'short', day: 'numeric', timeZone: 'UTC'});
const fullDate = new Intl.DateTimeFormat(undefined, {year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC'});
const whole = new Intl.NumberFormat(undefined, {maximumFractionDigits: 0});

export function formatDay(day, full = false) {
  return day ? (full ? fullDate : shortDate).format(new Date(`${day}T12:00:00Z`)) : '—';
}

export function makeElement(tag, className = '', text = '') {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
}

export function formatValue(value, unit) {
  if (!finite(value)) return '—';
  if (unit === 'h') {
    const minutes = Math.round(value * 60);
    return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  }
  if (unit === '°C') return `${value > 0 ? '+' : ''}${value.toFixed(2)} °C`;
  if (unit === '%') return `${Number(value.toFixed(1))}%`;
  if (unit === 'score') return Number(value.toFixed(1)).toString();
  if (unit === 'mL/kg/min') return `${Number(value.toFixed(1))} ${unit}`;
  return unit ? `${whole.format(value)} ${unit}` : whole.format(value);
}

function color(canvas, name) {
  return getComputedStyle(canvas).getPropertyValue(`--${name}`).trim();
}

function prepare(canvas) {
  const {width, height} = canvas.getBoundingClientRect();
  if (width < 20 || height < 20) return null;
  const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * pixelRatio);
  canvas.height = Math.round(height * pixelRatio);
  const context = canvas.getContext('2d');
  context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  return {context, width, height};
}

function drawLine(context, values, x, y, stroke, lineWidth, showPoints, dash = []) {
  context.beginPath();
  let drawing = false;
  values.forEach((value, index) => {
    if (!finite(value)) {
      drawing = false;
      return;
    }
    if (drawing) context.lineTo(x(index), y(value));
    else context.moveTo(x(index), y(value));
    drawing = true;
  });
  context.lineWidth = lineWidth;
  context.lineJoin = 'round';
  context.strokeStyle = stroke;
  context.setLineDash(dash);
  context.stroke();
  context.setLineDash([]);
  context.fillStyle = stroke;
  values.forEach((value, index) => {
    if (!finite(value)) return;
    if (!showPoints && (finite(values[index - 1]) || finite(values[index + 1]))) return;
    context.beginPath();
    context.arc(x(index), y(value), showPoints ? 2.1 : 1.7, 0, Math.PI * 2);
    context.fill();
  });
}

export function chartTimeline(series, compact) {
  const dates = [];
  const gaps = [];
  const gapByDay = [];
  const centers = [];
  const size = series[0].values.length;
  const hasValue = (index) => series.some((line) => finite(line.values[index]));
  let index = 0;
  let span = 0;
  while (index < size) {
    if (hasValue(index)) {
      dates.push(index);
      centers.push(span + 0.5);
      index++;
      span++;
      continue;
    }
    const start = index;
    while (index < size && !hasValue(index)) index++;
    const length = index - start;
    const gap = length >= 4 ? {first: start, last: index - 1, length, left: span} : null;
    const step = compact && gap ? 3 / length : 1;
    for (let day = start; day < index; day++) {
      centers.push(span + step / 2);
      if (gap) gapByDay[day] = gap;
      span += step;
    }
    if (gap) gaps.push({...gap, right: span});
  }
  return {centers, span, dates, gaps, gapByDay};
}

export function mountSpark(canvas, values, seriesColor, compact) {
  const min = values.reduce((lowest, value) => finite(value) ? Math.min(lowest, value) : lowest, 40);
  const timeline = chartTimeline([{values}], compact);
  const draw = () => {
    const frame = prepare(canvas);
    if (!frame) return;
    const {context, width, height} = frame;
    const x = (index) => 3 + (width - 6) * timeline.centers[index] / timeline.span;
    const y = (value) => (height - 6) * (100 - value) / (100 - min) + 3;
    drawLine(context, values, x, y, color(canvas, seriesColor), 1.7, false);
  };
  const observer = new ResizeObserver(draw);
  observer.observe(canvas);
  draw();
  return () => observer.disconnect();
}

function smoothValues(values) {
  return values.map((value, index) => {
    if (!finite(value)) return null;
    const recent = values.slice(Math.max(0, index - 6), index + 1).filter(finite);
    return recent.reduce((total, observation) => total + observation, 0) / recent.length;
  });
}

function bounds(series, spec) {
  let low = Infinity;
  let high = -Infinity;
  for (const line of series) {
    for (const value of line.values) {
      if (finite(value)) {
        low = Math.min(low, value);
        high = Math.max(high, value);
      }
    }
  }
  if (spec.type === 'stack') {
    high = Math.max(...series[0].values.map((_, index) =>
      series.reduce((total, line) => total + (line.values[index] ?? 0), 0)));
  }
  if (spec.unit === 'score') return [Math.max(0, Math.min(60, Math.floor((low - 5) / 10) * 10)), 100];
  if (spec.floor === 0) low = Math.min(0, low);
  if (spec.center === 0) {
    const size = Math.max(Math.abs(low), Math.abs(high), 0.1);
    low = -size;
    high = size;
  }
  if (low === high) high += Math.abs(high) * 0.1 || 1;
  const rough = (high - low) / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = magnitude * [1, 2, 2.5, 5, 10].find((factor) => factor >= rough / magnitude - 0.00001);
  return [Math.floor(low / step) * step, Math.ceil(high / step) * step];
}

function axisNumber(value, unit) {
  if (unit === '°C') return Number(value.toFixed(2)).toString();
  if (Math.abs(value) >= 1000) return `${Number((value / 1000).toFixed(1))}k`;
  return Number(value.toFixed(1)).toString();
}

function drawBars(context, series, count, x, y, dayWidth) {
  const width = Math.min(35, Math.max(1, dayWidth * 0.74));
  for (let index = 0; index < count; index++) {
    let bottom = 0;
    for (const line of series) {
      const value = line.values[index];
      if (!finite(value)) continue;
      const top = bottom + value;
      context.fillStyle = line.stroke;
      context.fillRect(x(index) - width / 2, y(top), width, Math.max(0, y(bottom) - y(top)));
      bottom = top;
    }
  }
}

function nearest(indices, centers, position) {
  let left = 0;
  let right = indices.length - 1;
  while (left < right) {
    const mid = Math.floor((left + right) / 2);
    const boundary = (centers[indices[mid]] + centers[indices[mid + 1]]) / 2;
    if (position > boundary) left = mid + 1;
    else right = mid;
  }
  return indices[left];
}

export function mountChart(host, days, spec, {rolling = false, hidden = new Set(), compact = true} = {}) {
  const allSeries = spec.series.map((line) => {
    const values = days.map((day) => day[line.key]);
    return {...line, values: rolling ? smoothValues(values) : values};
  });
  const series = allSeries.filter((line) => !hidden.has(line.key));
  if (!series.some((line) => line.values.some(finite))) {
    host.replaceChildren(makeElement('p', 'empty-plot', 'No observations in this date range.'));
    return () => {};
  }
  const [min, max] = bounds(series, spec);
  const timeline = chartTimeline(allSeries, compact);
  const indices = days.map((_, index) => index);
  const canvas = makeElement('canvas');
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', `${spec.title} chart. Use the left and right arrow keys to explore dates.`);
  const tip = makeElement('div', 'chart-tip');
  tip.hidden = true;
  tip.setAttribute('aria-hidden', 'true');
  const announce = makeElement('span', 'sr-only');
  announce.setAttribute('aria-live', 'polite');
  host.replaceChildren(canvas, tip, announce);
  for (const line of series) line.stroke = color(canvas, line.color);
  let selected = null;
  let geometry;

  function render() {
    const frame = prepare(canvas);
    if (!frame) return;
    const {context, width, height} = frame;
    const left = width < 390 ? 34 : 42;
    const right = width - 11;
    const top = 10;
    const bottom = height - 29;
    const bars = spec.type === 'bar' || spec.type === 'stack';
    const dayWidth = (right - left) / timeline.span;
    const fromUnit = (unit) => left + dayWidth * unit;
    const x = (index) => fromUnit(timeline.centers[index]);
    const y = (v) => bottom - (v - min) * (bottom - top) / (max - min);
    geometry = {left, dayWidth};
    context.font = '11px -apple-system, BlinkMacSystemFont, sans-serif';
    context.textBaseline = 'middle';
    for (const gap of timeline.gaps) {
      const start = fromUnit(gap.left);
      const width = fromUnit(gap.right) - start;
      const middle = start + width / 2;
      context.fillStyle = color(canvas, 'gap');
      context.fillRect(start, top, width, bottom - top);
      if (width >= 27) {
        context.fillStyle = color(canvas, 'muted');
        context.textAlign = 'center';
        context.fillText(`${gap.length}d`, middle, top + 13);
      }
    }
    context.fillStyle = color(canvas, 'muted');
    context.strokeStyle = color(canvas, 'grid');
    context.lineWidth = 1;
    context.textAlign = 'right';
    for (let tick = 0; tick <= 4; tick++) {
      const v = min + tick * (max - min) / 4;
      const yy = Math.round(y(v)) + 0.5;
      context.beginPath();
      context.moveTo(left, yy);
      context.lineTo(right, yy);
      context.stroke();
      context.fillText(axisNumber(v, spec.unit), left - 7, yy);
    }
    const dates = timeline.dates;
    const ticks = Math.min(dates.length, width < 340 ? 3 : width < 540 ? 4 : 6);
    const firstTick = timeline.centers[dates[0]];
    const lastTick = timeline.centers[dates[dates.length - 1]];
    const labels = new Set();
    for (let tick = 0; tick < ticks; tick++) {
      const unit = firstTick + (lastTick - firstTick) * tick / Math.max(1, ticks - 1);
      labels.add(nearest(dates, timeline.centers, unit));
    }
    let previousLabel = -Infinity;
    for (const index of labels) {
      const center = Math.max(left + 20, Math.min(right - 20, x(index)));
      if (center - previousLabel < 45) continue;
      context.textAlign = 'center';
      context.fillText(formatDay(days[index].day), center, height - 9);
      previousLabel = center;
    }
    for (const gap of compact ? timeline.gaps : []) {
      const center = fromUnit((gap.left + gap.right) / 2);
      context.strokeStyle = color(canvas, 'muted');
      context.beginPath();
      for (const offset of [-3, 2]) {
        context.moveTo(center + offset - 2, bottom + 3);
        context.lineTo(center + offset + 2, bottom - 3);
      }
      context.stroke();
    }
    if (bars) drawBars(context, series, days.length, x, y, dayWidth);
    else for (const line of series) drawLine(context, line.values, x, y, line.stroke, spec.primary ? 2.2 : 1.9,
      days.length < 32, line.dash);

    if (selected !== null) {
      const xx = x(selected);
      context.strokeStyle = color(canvas, 'muted');
      context.setLineDash([3, 4]);
      context.beginPath();
      context.moveTo(xx, top);
      context.lineTo(xx, bottom);
      context.stroke();
      context.setLineDash([]);
      if (!bars) for (const line of series) {
        const value = line.values[selected];
        if (!finite(value)) continue;
        context.beginPath();
        context.arc(xx, y(value), 3.5, 0, Math.PI * 2);
        context.fillStyle = line.stroke;
        context.fill();
      }
      const offset = xx + 14 + tip.offsetWidth < width ? xx + 14 : xx - tip.offsetWidth - 14;
      tip.style.left = `${Math.max(0, offset)}px`;
      tip.style.top = `${top + 5}px`;
    }
  }

  function select(index, speak = false) {
    selected = index;
    tip.hidden = index === null;
    if (index !== null) {
      const gap = timeline.gapByDay[index];
      if (gap) {
        const when = `${formatDay(days[gap.first].day)} – ${formatDay(days[gap.last].day, true)}`;
        const missing = `${gap.length} days without observations`;
        tip.replaceChildren(makeElement('time', '', when), makeElement('p', '', missing));
        if (speak) announce.textContent = `${when}. ${missing}.`;
      } else {
        const when = formatDay(days[index].day, true);
        const values = series.map((line) => [line, formatValue(line.values[index], spec.unit)]);
        tip.replaceChildren(makeElement('time', '', when), ...values.map(([line, value]) => {
          const row = makeElement('div', `tip-value series-${line.color}`);
          row.append(makeElement('span', 'swatch'), makeElement('span', '', line.label), makeElement('b', '', value));
          return row;
        }));
        if (speak) announce.textContent = `${when}. ${values.map(([line, value]) => `${line.label} ${value}`).join(', ')}.`;
      }
    }
    render();
  }

  function point(event) {
    if (!geometry) return;
    const coordinate = event.clientX - canvas.getBoundingClientRect().left;
    const index = nearest(indices, timeline.centers, (coordinate - geometry.left) / geometry.dayWidth);
    if (index !== selected) select(index);
  }

  canvas.addEventListener('pointermove', point);
  canvas.addEventListener('pointerdown', point);
  canvas.addEventListener('pointerleave', (event) => { if (event.pointerType === 'mouse') select(null); });
  canvas.addEventListener('blur', () => select(null));
  canvas.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Escape'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Escape') return select(null);
    if (event.key === 'Home') return select(0, true);
    if (event.key === 'End' || selected === null) return select(days.length - 1, true);
    const delta = event.key === 'ArrowLeft' ? -1 : 1;
    select(Math.min(days.length - 1, Math.max(0, selected + delta)), true);
  });
  const observer = new ResizeObserver(render);
  observer.observe(canvas);
  render();
  return () => observer.disconnect();
}
