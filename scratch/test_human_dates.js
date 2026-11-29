// Test relative human date formatting
function formatHumanRelativeDate(etaInput, referenceDate = new Date()) {
  if (!etaInput || etaInput === '-' || etaInput.toLowerCase().includes('pending')) {
    return 'in the coming weeks once vessel berthing is completed';
  }

  const etaDate = new Date(etaInput);
  if (isNaN(etaDate.getTime())) {
    return etaInput;
  }

  const today = new Date(referenceDate);
  const todayMidnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const etaMidnight = new Date(etaDate.getFullYear(), etaDate.getMonth(), etaDate.getDate());

  const diffDays = Math.round((etaMidnight.getTime() - todayMidnight.getTime()) / (1000 * 60 * 60 * 24));
  const dayName = etaDate.toLocaleDateString('en-US', { weekday: 'long' });
  const dateFormatted = etaDate.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

  if (diffDays === 0) return `today (${dayName}, ${dateFormatted})`;
  if (diffDays === 1) return `tomorrow (${dayName}, ${dateFormatted})`;
  if (diffDays === 2) return `this ${dayName} (${dateFormatted})`;

  // Current day of week (0 = Sunday, 1 = Monday ... 6 = Saturday)
  const currentDow = today.getDay();
  const daysUntilSunday = (7 - currentDow) % 7;

  // Within current week
  if (diffDays > 0 && diffDays <= daysUntilSunday) {
    if (dayName === 'Friday' || dayName === 'Saturday' || dayName === 'Sunday') {
      return `by the end of this week (${dayName}, ${dateFormatted})`;
    }
    return `by this ${dayName} (${dateFormatted})`;
  }

  // Next week (Sunday to next Sunday)
  if (diffDays > daysUntilSunday && diffDays <= daysUntilSunday + 7) {
    if (dayName === 'Monday') {
      return `by next Monday (${dateFormatted})`;
    }
    if (dayName === 'Tuesday' || dayName === 'Wednesday') {
      return `early next week (${dayName}, ${dateFormatted})`;
    }
    if (dayName === 'Thursday') {
      return `mid next week (${dayName}, ${dateFormatted})`;
    }
    return `by the end of next week (${dayName}, ${dateFormatted})`;
  }

  // Week after next
  if (diffDays > daysUntilSunday + 7 && diffDays <= daysUntilSunday + 14) {
    return `in about two weeks (around ${dayName}, ${dateFormatted})`;
  }

  if (diffDays > 14) {
    return `next month (around ${dateFormatted})`;
  }

  // If in the past (overdue)
  if (diffDays < 0) {
    return `by this week under expedited customs priority (originally expected ${dateFormatted})`;
  }

  return `next week (${dateFormatted})`;
}

// Test cases with today = 2026-11-28 (Saturday)
const today = new Date('2026-11-28T12:00:00Z');
console.log('Today is Saturday, 28 Nov 2026\n');

const testDates = [
  '2026-11-30', // Monday (in 2 days) -> next Monday
  '2026-12-01', // Tuesday (in 3 days) -> early next week
  '2026-12-03', // Thursday (in 5 days) -> mid next week
  '2026-12-05', // Saturday (in 7 days) -> end of next week
  '2026-12-07', // Monday (in 9 days) -> in about two weeks
  '2026-12-15', // in 17 days -> next month
];

testDates.forEach(d => {
  console.log(`ETA: ${d} -> Delivery phrasing: "${formatHumanRelativeDate(d, today)}"`);
});
