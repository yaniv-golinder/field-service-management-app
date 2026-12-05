export interface ParsedSchedulingMessage {
  date: Date | null;
  time: string | null;
  address: string;
}

const DAY_NAMES: Record<string, number> = {
  'ראשון': 0, 'שני': 1, 'שלישי': 2, 'רביעי': 3, 'חמישי': 4, 'שישי': 5, 'שבת': 6,
};

// Common words that tend to surround the actual address/time in a casual
// WhatsApp message — dropped from the leftover text so the address field
// isn't pre-filled with chat filler. Matched by exact token (after
// stripping edge punctuation), never substring/regex \b — Hebrew letters
// aren't "word characters" to JS's \b, so \bמחר\b silently fails to match
// at all inside Hebrew text.
const FILLER_WORDS = new Set([
  'היי', 'שלום', 'מתאים', 'לך', 'בבוקר', 'בצהריים', 'בערב', 'בלילה',
  'בשעה', 'שעה', 'כתובת', 'תודה', 'בבקשה', 'אפשר', 'סבבה', 'אוקיי', 'אוקי',
  'ב', 'יום', 'נתראה', 'מעולה', 'יאללה', 'בסדר',
]);

function stripEdgePunctuation(token: string): string {
  return token.replace(/^[",.\-:?!]+|[",.\-:?!]+$/g, '');
}

// Checks a token against the filler list both as-is and with a single
// glued-on Hebrew prefix (ה/ב/ל/מ/ו — "the"/"at"/"to"/"from"/"and") removed,
// since those prefixes attach directly to the next word with no space
// ("הכתובת", "בכתובת") rather than being their own token.
function isFillerWord(bare: string): boolean {
  return FILLER_WORDS.has(bare) || FILLER_WORDS.has(bare.replace(/^[הבלמו]/, ''));
}

function nextOccurrenceOfWeekday(targetDay: number, from: Date): Date {
  const result = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  result.setDate(result.getDate() + ((targetDay - from.getDay() + 7) % 7));
  return result;
}

/**
 * Best-effort extraction of a date/time/address out of a free-typed message
 * — meant for a message pasted from a WhatsApp conversation with a customer
 * ("אפשר מחר ב-17:30? הכתובת הרברט סמואל 4 תל אביב"), but never claiming
 * full reliability: every result lands in an ordinary editable field the
 * plumber reviews before saving, never written straight to the database.
 */
export function parseSchedulingMessage(raw: string, now: Date = new Date()): ParsedSchedulingMessage {
  let text = raw;
  let time: string | null = null;
  let date: Date | null = null;

  // Time — HH:MM / HH.MM. A 2-digit minute is required, so a numeric date
  // like "5.6" is never misread as a time (digits are real "word"
  // characters to \b, so this part is safe even in RTL text).
  const timeMatch = text.match(/\b([01]?\d|2[0-3])[:.]([0-5]\d)\b/);
  if (timeMatch && timeMatch.index !== undefined) {
    time = `${timeMatch[1].padStart(2, '0')}:${timeMatch[2]}`;
    text = text.slice(0, timeMatch.index) + ' ' + text.slice(timeMatch.index + timeMatch[0].length);
  }

  // Date — numeric DD/MM(/YY) first, the most explicit signal.
  const numericMatch = text.match(/\b([0-3]?\d)[./]([01]?\d)(?:[./](\d{2,4}))?\b/);
  if (numericMatch && numericMatch.index !== undefined) {
    const day = parseInt(numericMatch[1], 10);
    const month = parseInt(numericMatch[2], 10);
    if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
      const yearStr = numericMatch[3];
      const year = yearStr
        ? (yearStr.length === 2 ? 2000 + parseInt(yearStr, 10) : parseInt(yearStr, 10))
        : now.getFullYear();
      date = new Date(year, month - 1, day);
      text = text.slice(0, numericMatch.index) + ' ' + text.slice(numericMatch.index + numericMatch[0].length);
    }
  }

  // Word-level scan for relative-day keywords, a weekday name, and filler —
  // token-based (not regex \b) for the same Hebrew-word-boundary reason as
  // above.
  const keptTokens: string[] = [];
  for (const token of text.split(/\s+/).filter(Boolean)) {
    const bare = stripEdgePunctuation(token);
    if (!date) {
      if (bare === 'מחרתיים') { date = new Date(now); date.setDate(now.getDate() + 2); continue; }
      if (bare === 'מחר') { date = new Date(now); date.setDate(now.getDate() + 1); continue; }
      if (bare === 'היום') { date = new Date(now); continue; }
      if (bare in DAY_NAMES) { date = nextOccurrenceOfWeekday(DAY_NAMES[bare], now); continue; }
    }
    if (isFillerWord(bare)) continue;
    keptTokens.push(token);
  }

  const address = keptTokens
    .join(' ')
    .replace(/^[\s,.\-:?!]+|[\s,.\-:?!]+$/g, '')
    .trim();

  // A couple of leftover characters (stray punctuation) isn't a real
  // address — leave the field empty rather than fill it with noise.
  return { date, time, address: address.length >= 3 ? address : '' };
}
