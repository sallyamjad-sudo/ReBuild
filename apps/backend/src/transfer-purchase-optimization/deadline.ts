export function deadlineInstant(
  value: string,
  zone?: string | null,
): number | null {
  if (/^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    const instant = Date.parse(value);
    return Number.isFinite(instant) ? instant : null;
  }
  if (!zone || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const day = Date.parse(value);
  if (
    !Number.isFinite(day) ||
    new Date(day).toISOString().slice(0, 10) !== value
  )
    return null;
  try {
    const format = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    let low = day - 172800000;
    let high = day + 172800000;
    const localDateAt = (instant: number) => {
      const parts = format.formatToParts(instant);
      const field = (name: string) =>
        parts.find((part) => part.type === name)?.value;
      return [field('year'), field('month'), field('day')].join('-');
    };
    while (high - low > 1) {
      const mid = Math.floor((high + low) / 2);
      if (localDateAt(mid) <= value) low = mid;
      else high = mid;
    }
    return localDateAt(low) === value ? low : null;
  } catch {
    return null;
  }
}
