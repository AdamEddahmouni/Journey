/** Keep only finite numbers; ignore null, undefined, NaN and non-finite values. */
export function finiteSampleValues(values) {
  const finite = [];
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value)) finite.push(value);
  }
  return finite;
}

/** Sample standard deviation over finite samples; null when fewer than two. */
export function sampleStddev(values) {
  const finite = finiteSampleValues(values);
  if (finite.length < 2) return null;
  const mean = finite.reduce((sum, value) => sum + value, 0) / finite.length;
  const variance =
    finite.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (finite.length - 1);
  const spread = Math.sqrt(variance);
  return Number.isFinite(spread) ? spread : null;
}
