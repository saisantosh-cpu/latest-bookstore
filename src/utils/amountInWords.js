// Converts a rupee amount into words using the Indian numbering system
// (lakhs and crores, not thousands/millions) — the standard format for a
// GST invoice's "Amount in Words" line.
//
//   1234567.5   ->  "Rupees Twelve Lakh Thirty-Four Thousand Five Hundred
//                    Sixty-Seven and Fifty Paise Only"

const ONES = [
  '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
  'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen',
  'Seventeen', 'Eighteen', 'Nineteen',
];
const TENS = [
  '', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety',
];

// Converts an integer 0-999 into words.
function threeDigitsToWords(num) {
  if (num === 0) return '';
  let words = '';
  if (num >= 100) {
    words += `${ONES[Math.floor(num / 100)]} Hundred`;
    num %= 100;
    if (num > 0) words += ' ';
  }
  if (num >= 20) {
    words += TENS[Math.floor(num / 10)];
    const rem = num % 10;
    if (rem > 0) words += `-${ONES[rem]}`;
  } else if (num > 0) {
    words += ONES[num];
  }
  return words;
}

// Indian place-value groups, from smallest to largest: units/hundreds (3
// digits), thousand (2 digits), lakh (2 digits), crore (2 digits), ...
const PLACE_NAMES = ['', 'Thousand', 'Lakh', 'Crore'];

function integerToIndianWords(num) {
  if (num === 0) return 'Zero';

  const groups = [];
  groups.push(num % 1000);
  num = Math.floor(num / 1000);
  while (num > 0) {
    groups.push(num % 100);
    num = Math.floor(num / 100);
  }

  const parts = [];
  for (let i = groups.length - 1; i >= 0; i--) {
    if (groups[i] === 0) continue;
    const groupWords = threeDigitsToWords(groups[i]);
    if (!groupWords) continue;
    parts.push(PLACE_NAMES[i] ? `${groupWords} ${PLACE_NAMES[i]}` : groupWords);
  }
  return parts.join(' ');
}

/**
 * @param {number} amount - a rupee amount, e.g. 997.5
 * @param {{ currency?: string }} [options]
 * @returns {string} e.g. "Rupees Nine Hundred Ninety-Seven and Fifty Paise Only"
 */
export function amountInWords(amount, { currency = 'Rupees' } = {}) {
  const safeAmount = Number.isFinite(amount) ? Math.max(0, amount) : 0;
  const rupees = Math.floor(safeAmount);
  const paise = Math.round((safeAmount - rupees) * 100);

  const rupeeWords = integerToIndianWords(rupees);
  if (paise === 0) {
    return `${currency} ${rupeeWords} Only`;
  }
  const paiseWords = threeDigitsToWords(paise);
  return `${currency} ${rupeeWords} and ${paiseWords} Paise Only`;
}
