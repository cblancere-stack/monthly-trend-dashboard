const extendedSeries = {
  "provided-m-7-24": basis => /net total return|순 총수익률/i.test(basis),
  "provided-m-7-25": basis => /IAIQP/i.test(basis) && /USD/i.test(basis) && /Price Return/i.test(basis),
};

export function observationMonth(period) {
  return /^\d{4}-(?:0[1-9]|1[0-2])(?:-\d{2})?$/.test(period ?? "")
    ? period.slice(0, 7) : "";
}

function numericValue(display) {
  const text = display?.trim().replaceAll("−", "-");
  const match = text?.match(/^([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*([^0-9]*)$/);
  if (!match || /[~·/]\s*$|[~·]/.test(match[2])) return null;
  return { value: Number(match[1].replaceAll(",", "")), unit: match[2].replaceAll(/\s/g, "") };
}

function priorMonth(month) {
  const [year, number] = month.split("-").map(Number);
  if (number === 1) return `${year - 1}-12`;
  return `${year}-${String(number - 1).padStart(2, "0")}`;
}

export function recordedValues(metric, reports) {
  return reports.flatMap(report => {
    const row = report.metrics.find(item => item.id === metric.id || item.replaces === metric.id);
    return row?.valueText ? [{ reportMonth:report.month, ...row }] : [];
  }).sort((a, b) => a.reportMonth.localeCompare(b.reportMonth));
}

export function monthlySeries(metric, reports) {
  const month = observationMonth(metric.period);
  const previousLabel = metric.history?.previousLabel?.match(/^(\d{1,2})월/);
  if (!month || metric.comparisonStatus !== "same_series" || !previousLabel) return [];
  const previous = priorMonth(month);
  if (Number(previous.slice(5)) !== Number(previousLabel[1])) return [];
  const currentValue = numericValue(metric.valueText);
  const previousValue = numericValue(metric.history.previousValue);
  if (!currentValue || !previousValue || currentValue.unit !== previousValue.unit) return [];
  const series = [
    { month:previous, display:metric.history.previousValue, source:metric.history.previousSource??metric.source, ...previousValue },
    { month, display:metric.valueText, source:metric.source, ...currentValue },
  ];
  const matches = extendedSeries[metric.id];
  if (!matches || !matches(metric.basis ?? "")) return series;

  // Keep the newest report's comparison values when an older edition used another revision.
  const earlier = new Map();
  for (const row of recordedValues(metric, reports)) {
    const observed = observationMonth(row.period);
    if (observed !== row.reportMonth || !matches(row.basis ?? "")) continue;
    const parsed = numericValue(row.valueText);
    if (parsed?.unit !== currentValue.unit) continue;
    earlier.set(observed, { month:observed, display:row.valueText, source:row.source, ...parsed });
  }
  let expected = priorMonth(previous);
  while (earlier.has(expected)) {
    series.unshift(earlier.get(expected));
    expected = priorMonth(expected);
  }
  return series;
}
