const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_SPOTLIGHT_ITEMS = 10;

const getMillisSinceMidnightInTimeZone = (date = new Date(), timeZone = 'Asia/Kolkata') => {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const hour = Number(parts.find((p) => p.type === 'hour')?.value || 0);
  const minute = Number(parts.find((p) => p.type === 'minute')?.value || 0);
  const second = Number(parts.find((p) => p.type === 'second')?.value || 0);
  const millis = date.getMilliseconds();

  return (((hour * 60 + minute) * 60 + second) * 1000) + millis;
};

export const hasValidCoverField = (book) =>
  Boolean(book?.image || book?.coverImage || book?.imageUrl);

export const getActiveSpotlightBook = (
  spotlightPool = [],
  fallbackBooks = [],
  now = new Date(),
  timeZone = 'Asia/Kolkata'
) => {
  const adminPool = (Array.isArray(spotlightPool) ? spotlightPool : [])
    .filter((b) => Boolean(b?.spotlight))
    .slice(0, MAX_SPOTLIGHT_ITEMS);

  const validPool = adminPool.filter(hasValidCoverField);
  const pool = validPool.length > 0 ? validPool : adminPool;

  if (pool.length > 0) {
    const elapsedMs = getMillisSinceMidnightInTimeZone(now, timeZone);
    const slotDurationMs = DAY_MS / pool.length;
    const activeIndex = Math.floor(elapsedMs / slotDurationMs) % pool.length;
    return pool[activeIndex];
  }

  // Fallback when admin has not selected any spotlight books yet
  return (
    fallbackBooks.find((b) => b.featured && hasValidCoverField(b)) ||
    fallbackBooks.find(hasValidCoverField) ||
    fallbackBooks.find((b) => b.featured) ||
    fallbackBooks[0] ||
    null
  );
};