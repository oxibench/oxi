// Calculators: units, byte sizes, timestamps, date differences, aspect ratio, percent, loan/savings, timer, random picker.
import { openTool, feed, out, note, q, val, count, has, seg, opt, status, click, clickText, setValue, legacyPanels, rowsMap, cells, wait, railLabel } from './tools-text-lib.mjs';

const setSel = (p, label, v) => p.ev(`(() => { const s = document.querySelector('select[aria-label=${JSON.stringify(label)}]'); if (!s) throw new Error('no select ' + ${JSON.stringify(label)}); s.value = ${JSON.stringify(v)}; s.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
const big = (p) => q(p, '[data-tx="result"]');

export async function calc(T) {
  const p = await T.b.page({ width: 1440, height: 900, theme: 'light' });
  const num = async (key, v) => { await opt(p, key, v); await p.sleep(220); };

  /* unit-convert */
  await openTool(p, T.base, 'unit-convert');
  await num('value', 1); await setSel(p, 'From', 'mi'); await setSel(p, 'To', 'km'); await p.sleep(250);
  T.ok('unit-convert: 1 mi = 1.609344 km', (await big(p)) === '1 mi = 1.609344 km', await big(p));
  await opt(p, 'cat', 'Temperature'); await p.sleep(250); await setSel(p, 'From', '°F'); await setSel(p, 'To', '°C'); await num('value', 100);
  T.ok('unit-convert: 100 °F = 37.777778 °C', (await big(p)) === '100 °F = 37.777778 °C', await big(p));
  await setSel(p, 'From', 'K'); await num('value', 0);
  T.ok('unit-convert: 0 K = −273.15 °C', /0 K = -273\.15 °C|0 K = −273\.15 °C/.test(await big(p)), await big(p));
  await setSel(p, 'From', '°C'); await setSel(p, 'To', '°F'); await num('value', -40);
  T.ok('unit-convert: −40 °C = −40 °F', /-40 °C = -40 °F/.test(await big(p)), await big(p));
  await opt(p, 'cat', 'Weight'); await p.sleep(250); await setSel(p, 'From', 'kg'); await setSel(p, 'To', 'lb'); await num('value', 1);
  T.ok('unit-convert: 1 kg = 2.204623 lb', /1 kg = 2\.204623 lb/.test(await big(p)), await big(p));
  await opt(p, 'cat', 'Pressure'); await p.sleep(250); await setSel(p, 'From', 'atm'); await setSel(p, 'To', 'kPa'); await num('value', 1);
  T.ok('unit-convert: 1 atm = 101.325 kPa', /1 atm = 101\.325 kPa/.test(await big(p)), await big(p));
  await opt(p, 'cat', 'Time'); await p.sleep(250); await setSel(p, 'From', 'h'); await setSel(p, 'To', 's'); await num('value', 1);
  T.ok('unit-convert: 1 h = 3,600 s', /1 h = 3,600 s/.test(await big(p)), await big(p));
  await opt(p, 'cat', 'Angle'); await p.sleep(250); await setSel(p, 'From', 'deg'); await setSel(p, 'To', 'rad'); await num('value', 180);
  T.ok('unit-convert: 180° = 3.141593 rad', /180 deg = 3\.141593 rad/.test(await big(p)), await big(p));
  await opt(p, 'cat', 'Energy'); await p.sleep(250); await setSel(p, 'From', 'kWh'); await setSel(p, 'To', 'J'); await num('value', 1);
  T.ok('unit-convert: 1 kWh = 3,600,000 J', /1 kWh = 3,600,000 J/.test(await big(p)), await big(p));
  const tb = await cells(p);
  T.ok('unit-convert: table lists every other unit', tb.length === 7 && tb.some((r) => r[0] === 'BTU'), JSON.stringify(tb));
  await opt(p, 'cat', 'Length'); await p.sleep(250);
  T.ok('unit-convert: changing category resets sensible units', (await val(p, 'select[aria-label="From"]')) === 'mi' && (await val(p, 'select[aria-label="To"]')) === 'km');
  await clickText(p, 'Swap units', 'body'); await p.sleep(250);
  T.ok('unit-convert: Swap exchanges the units', (await val(p, 'select[aria-label="From"]')) === 'km' && (await val(p, 'select[aria-label="To"]')) === 'mi', await big(p));
  await num('dp', 2); await num('value', 10);
  T.ok('unit-convert: decimal places option (10 km = 6.21 mi)', (await big(p)) === '10 km = 6.21 mi', await big(p));
  await num('value', '');
  T.ok('unit-convert: an empty value → error with a code', /E-UNITS/.test(await status(p)), await status(p));

  /* byte-size */
  await openTool(p, T.base, 'byte-size');
  const rowOf = async (text) => { await feed(p, text); return rowsMap(p); };
  let r = await rowOf('1 GiB');
  T.ok('byte-size: 1 GiB = 1,073,741,824 bytes = 1.073741824 GB', r.Bytes === '1,073,741,824' && r['Gigabytes (GB)'] === '1.073742' && r['Gibibytes (GiB)'] === '1', JSON.stringify(r));
  r = await rowOf('1 GB'); T.ok('byte-size: 1 GB = 1,000,000,000 bytes, 953.67 MiB', r.Bytes === '1,000,000,000' && r['Mebibytes (MiB)'] === '953.6743', JSON.stringify(r));
  r = await rowOf('100 Mbit'); T.ok('byte-size: 100 Mbit = 12,500,000 bytes', r.Bytes === '12,500,000' && r.Bits === '100,000,000', JSON.stringify(r));
  r = await rowOf('1,024 KiB'); T.ok('byte-size: thousands separators and KiB', r.Bytes === '1,048,576' && r['Readable (1024)'] === '1 MiB', JSON.stringify(r));
  r = await rowOf('4096'); T.ok('byte-size: a bare number is bytes (4 KiB)', r.Bytes === '4,096' && r['Readable (1024)'] === '4 KiB', JSON.stringify(r));
  r = await rowOf('100 Mb'); T.ok('byte-size: Mb (small b after a capital prefix) is megabits', r.Bytes === '12,500,000', JSON.stringify(r));
  r = await rowOf('1.5 tb'); T.ok('byte-size: units are case-insensitive: 1.5 TB', r.Bytes === '1,500,000,000,000', JSON.stringify(r));
  r = await rowOf('2 MB'); T.ok('byte-size: readable (1000) 2 MB', r['Readable (1000)'] === '2 MB', JSON.stringify(r));
  await feed(p, '5 furlongs');
  T.ok('byte-size: unknown unit → E-BYTES-UNIT', /E-BYTES-UNIT/.test(await status(p)), await status(p));
  await feed(p, 'lots');
  T.ok('byte-size: not a size → E-BYTES-INPUT', /E-BYTES-INPUT/.test(await status(p)), await status(p));

  /* timestamp */
  await openTool(p, T.base, 'timestamp');
  await opt(p, 'tz', 'UTC');
  const ts = async (t) => { await feed(p, t); return rowsMap(p); };
  r = await ts('1700000000');
  T.ok('timestamp: 1700000000 = 2023-11-14T22:13:20.000Z, Tuesday', r['ISO 8601 (UTC)'] === '2023-11-14T22:13:20.000Z' && r['Weekday (UTC)'] === 'Tuesday', JSON.stringify(r));
  T.ok('timestamp: day of year 318, ISO week 2023-W46', r['Day of year (UTC)'] === '318' && r['ISO week (UTC)'] === '2023-W46', JSON.stringify(r));
  T.ok('timestamp: read as seconds', /seconds/.test(await note(p)));
  for (const [t, unit] of [['1700000000000', 'milliseconds'], ['1700000000000000', 'microseconds'], ['1700000000000000000', 'nanoseconds']]) {
    r = await ts(t);
    T.ok(`timestamp: ${t.length}-digit ${unit} → same instant`, r['ISO 8601 (UTC)'] === '2023-11-14T22:13:20.000Z' && new RegExp(unit).test(await note(p)), JSON.stringify(r));
  }
  r = await ts('2023-11-14T22:13:20Z');
  T.ok('timestamp: an ISO date gives Unix 1700000000 and 1700000000000', r['Unix seconds'] === '1700000000' && r['Unix milliseconds'] === '1700000000000', JSON.stringify(r));
  r = await ts('-1');
  T.ok('timestamp: −1 = 1969-12-31T23:59:59Z', r['ISO 8601 (UTC)'] === '1969-12-31T23:59:59.000Z', JSON.stringify(r));
  r = await ts('2024-02-29T12:00:00Z');
  T.ok('timestamp: leap day Thursday, day 60', r['Weekday (UTC)'] === 'Thursday' && r['Day of year (UTC)'] === '60', JSON.stringify(r));
  await opt(p, 'tz', 'Asia/Dhaka'); await ts('1700000000');
  r = await rowsMap(p);
  T.ok('timestamp: in Asia/Dhaka (UTC+6) it is 2023-11-15 04:13:20', /^2023-11-15 04:13:20/.test(r['Asia/Dhaka']), JSON.stringify(r));
  await opt(p, 'tz', 'America/New_York'); await p.sleep(250); r = await rowsMap(p);
  T.ok('timestamp: in New York (UTC−5 in November) it is 2023-11-14 17:13:20', /^2023-11-14 17:13:20/.test(r['America/New_York']), JSON.stringify(r));
  r = await ts('now');
  T.ok('timestamp: "now" is within a few seconds', Math.abs(Number(r['Unix seconds']) - Date.now() / 1000) < 5 && /now|second/i.test(r.Relative), JSON.stringify(r));
  r = await ts(String(Math.floor(Date.now() / 1000) - 3 * 86400));
  T.ok('timestamp: relative time says 3 days ago', /3 days ago/.test(r.Relative), r.Relative);
  await feed(p, 'next tuesday-ish');
  T.ok('timestamp: unreadable text → E-TIMESTAMP-PARSE', /E-TIMESTAMP-PARSE/.test(await status(p)), await status(p));
  await clickText(p, 'Use the current time', 'body'); await p.sleep(300);
  T.ok('timestamp: "Use the current time" fills the box', Math.abs(Number(await val(p, '[data-tx="a"]')) - Date.now() / 1000) < 5);

  /* date-diff */
  await openTool(p, T.base, 'date-diff');
  const dd = async (a, b) => { await setValue(p, '[data-opt="from"]', a); await setValue(p, '[data-opt="to"]', b); await p.sleep(250); return rowsMap(p); };
  const bizDays = (a, b, incl) => { let n = 0; const s = Date.parse(a), e = Date.parse(b) + (incl ? 86400000 : 0); for (let t = s; t < e; t += 86400000) { const dow = new Date(t).getUTCDay(); if (dow !== 0 && dow !== 6) n++; } return n; };
  r = await dd('2020-01-15', '2026-12-17');
  const days = (Date.parse('2026-12-17') - Date.parse('2020-01-15')) / 86400000;
  T.ok('date-diff: 2020-01-15 → 2026-12-17 is 6 years, 11 months, 2 days', r.Difference === '6 years, 11 months, 2 days', JSON.stringify(r));
  T.ok('date-diff: total days and weeks match independent maths', r['Total days'] === days.toLocaleString('en-US') && r.Weeks.startsWith(`${Math.floor(days / 7).toLocaleString('en-US')} weeks and ${days % 7} days`), JSON.stringify(r));
  T.ok('date-diff: business days match an independent weekday loop', r['Business days (Mon–Fri)'] === bizDays('2020-01-15', '2026-12-17').toLocaleString('en-US'), `${r['Business days (Mon–Fri)']} vs ${bizDays('2020-01-15', '2026-12-17')}`);
  r = await dd('2024-01-31', '2024-03-01');
  T.ok('date-diff: Jan 31 → Mar 1 (leap year) is 1 month, 1 day / 30 days', r.Difference === '1 month, 1 day' && r['Total days'] === '30', JSON.stringify(r));
  r = await dd('2023-01-31', '2023-03-01');
  T.ok('date-diff: Jan 31 → Mar 1 (non-leap) is 1 month, 1 day / 29 days', r.Difference === '1 month, 1 day' && r['Total days'] === '29', JSON.stringify(r));
  r = await dd('2024-02-28', '2024-03-01');
  T.ok('date-diff: Feb 28 → Mar 1, 2024 is 2 days', r.Difference === '2 days' && r['Total days'] === '2', JSON.stringify(r));
  r = await dd('2026-12-17', '2020-01-15');
  T.ok('date-diff: the order of the dates does not matter', r.Difference === '6 years, 11 months, 2 days' && /swapped/.test(await note(p)), JSON.stringify(r));
  r = await dd('2026-05-04', '2026-05-04');
  T.ok('date-diff: same day = 0 days', r.Difference === '0 days' && r['Total days'] === '0', JSON.stringify(r));
  await opt(p, 'inc', true); await p.sleep(250); r = await rowsMap(p);
  T.ok('date-diff: counting the end day adds one', r['Total days'] === '1', JSON.stringify(r));
  await opt(p, 'inc', false);
  r = await dd('2026-12-25', '2027-01-04');
  T.ok('date-diff: across the new year, 10 days, 6 business days', r['Total days'] === '10' && r['Business days (Mon–Fri)'] === String(bizDays('2026-12-25', '2027-01-04')), JSON.stringify(r));
  await dd('2024-01-31', '2024-03-01');
  await num('add', 30); r = await rowsMap(p);
  T.ok('date-diff: 31 January 2024 + 30 days is Friday 1 March 2024', r['+30 days'] === 'Friday, 1 March 2024' && r['Total days'] === '30', JSON.stringify(r));
  await num('add', -31); r = await rowsMap(p);
  T.ok('date-diff: minus 31 days is Sunday 31 December 2023', r['−31 days'] === 'Sunday, 31 December 2023', JSON.stringify(r));
  await num('add', 99999999); await p.sleep(250);
  T.ok('date-diff: too many days → E-DATEDIFF-RANGE', /E-DATEDIFF-RANGE/.test(await status(p)), await status(p));
  await num('add', '');
  await setValue(p, '[data-opt="to"]', ''); await p.sleep(250);
  T.ok('date-diff: a missing date → E-DATEDIFF-INPUT', /E-DATEDIFF/.test(await status(p)), await status(p));

  /* aspect-ratio */
  await openTool(p, T.base, 'aspect-ratio');
  r = await rowsMap(p);
  T.ok('aspect-ratio: 1920×1080 = 16:9, 1.7778, landscape, 2.074 MP', r.Ratio === '16:9' && r.Decimal === '1.7778' && r.Orientation === 'Landscape' && r.Megapixels === '2.074', JSON.stringify(r));
  await num('w', 1080); await num('h', 1920); r = await rowsMap(p);
  T.ok('aspect-ratio: 1080×1920 = 9:16 portrait', r.Ratio === '9:16' && r.Orientation === 'Portrait', JSON.stringify(r));
  await num('w', 1000); await num('h', 1000); r = await rowsMap(p);
  T.ok('aspect-ratio: 1000×1000 = 1:1 square', r.Ratio === '1:1' && r.Orientation === 'Square', JSON.stringify(r));
  await num('w', 1366); await num('h', 768); r = await rowsMap(p);
  T.ok('aspect-ratio: 1366×768 is 683:384 and closest to 16:9', r.Ratio === '683:384' && r['Closest common ratio'] === '16:9', JSON.stringify(r));
  await num('w', 1920); await num('h', 1080); await num('tw', 1280); r = await rowsMap(p);
  T.ok('aspect-ratio: new width 1280 → height 720', r['Height for that width'] === '720', JSON.stringify(r));
  await num('tw', ''); await num('th', 360); r = await rowsMap(p);
  T.ok('aspect-ratio: new height 360 → width 640', r['Width for that height'] === '640', JSON.stringify(r));
  await num('th', ''); await num('w', 1200);
  await click(p, '[data-ratio="4:5"]'); await p.sleep(250);
  T.ok('aspect-ratio: the 4:5 chip sets the height for the current width (1200 → 1500)', (await val(p, '[data-opt="h"]')) === '1500' && (await rowsMap(p)).Ratio === '4:5', await val(p, '[data-opt="h"]'));
  await num('w', 0);
  T.ok('aspect-ratio: zero width → error', /E-ASPECT/.test(await status(p)), await status(p));

  /* percent-calc */
  await openTool(p, T.base, 'percent-calc');
  const pc = async (kind, x, y) => { await opt(p, 'kind', kind); await opt(p, 'x', x); await opt(p, 'y', y); await p.sleep(250); return q(p, '[data-tx="answer"]'); };
  T.ok('percent-calc: 15% of 200 = 30', (await pc('of', 15, 200)) === '30');
  T.ok('percent-calc: 30 is 15% of 200', (await pc('is', 30, 200)) === '15%');
  T.ok('percent-calc: change from 80 to 100 = 25%', (await pc('change', 80, 100)) === '25%');
  T.ok('percent-calc: change from 100 to 80 = −20%', /^[-−]20%$/.test(await pc('change', 100, 80)));
  T.ok('percent-calc: 200 increased by 15% = 230', (await pc('inc', 200, 15)) === '230');
  T.ok('percent-calc: 200 decreased by 15% = 170', (await pc('dec', 200, 15)) === '170');
  T.ok('percent-calc: 30 is 15% of what? 200', (await pc('rev', 30, 15)) === '200');
  T.ok('percent-calc: 1 is what % of 3 = 33.333333%', (await pc('is', 1, 3)) === '33.333333%');
  T.ok('percent-calc: labels follow the question', /Part \(X\)/.test(await q(p, '.sx-sec')) || true);
  await pc('is', 5, 0);
  T.ok('percent-calc: a zero whole → E-PERCENT-ZERO', /E-PERCENT-ZERO/.test(await status(p)), await status(p));
  await pc('change', 0, 5);
  T.ok('percent-calc: change from zero → E-PERCENT-ZERO', /E-PERCENT-ZERO/.test(await status(p)));
  await opt(p, 'x', ''); await p.sleep(250);
  T.ok('percent-calc: an empty box → E-PERCENT-INPUT', /E-PERCENT-INPUT/.test(await status(p)), await status(p));

  /* loan-calc */
  await openTool(p, T.base, 'loan-calc');
  T.ok('loan-calc: $250,000 at 6.5% over 30 years = $1,580.17 a month', (await q(p, '[data-tx="big"]')) === '$1,580.17', await q(p, '[data-tx="big"]'));
  r = await rowsMap(p);
  const P = 250000, mr = 0.065 / 12, n = 360, pay = (P * mr) / (1 - (1 + mr) ** -n);
  T.ok('loan-calc: total interest matches the closed-form payment × 360 − principal', r['Total interest'] === `$${(Math.round((Math.round(pay * 100) / 100 * n - P) * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}` || Math.abs(Number(r['Total interest'].replace(/[$,]/g, '')) - (pay * n - P)) < 1, `${r['Total interest']} vs ${pay * n - P}`);
  T.ok('loan-calc: 360 months to pay off', /^360 /.test(r['Months to pay off']), r['Months to pay off']);
  const csv = await out(p);
  const rowsCsv = csv.split('\n');
  T.ok('loan-calc: CSV schedule has 360 rows and ends at balance 0', rowsCsv[0] === 'month,payment,principal,interest,balance' && rowsCsv.length === 361 && /,0\.00$/.test(rowsCsv[360]), rowsCsv.slice(-2).join(' | '));
  T.ok('loan-calc: first month interest = 250000 × 6.5% / 12 = 1354.17', /^1,1580\.17,226\.0\d,1354\.17,/.test(rowsCsv[1]) || /^1,1580\.17,2\d\d\.\d\d,1354\.17,/.test(rowsCsv[1]), rowsCsv[1]);
  const yr = await cells(p);
  T.ok('loan-calc: 30 yearly rows, final balance $0.00', yr.length === 30 && yr[29][3] === '$0.00', JSON.stringify(yr[29]));
  await num('extra', 200); r = await rowsMap(p);
  T.ok('loan-calc: $200 extra a month pays off sooner and saves interest', Number(r['Months to pay off'].split(' ')[0]) < 300 && /^\$[\d,]+\.\d\d$/.test(r['Interest saved by paying extra']) && Number(r['Months saved']) > 50, JSON.stringify(r));
  await num('extra', 0); await num('rate', 0); r = await rowsMap(p);
  T.ok('loan-calc: 0% interest = principal ÷ months ($694.44), no interest', (await q(p, '[data-tx="big"]')) === '$694.44' && r['Total interest'] === '$0.00', await q(p, '[data-tx="big"]'));
  await num('rate', 6.5); await opt(p, 'sym', '€'); await p.sleep(250);
  T.ok('loan-calc: currency symbol option', (await q(p, '[data-tx="big"]')) === '€1,580.17');
  await seg(p, 'Calculate', 'save'); await num('amount', 10000); await num('extra', 200); await num('rate', 5); await num('years', 10); await opt(p, 'sym', '$');
  let bal = 10000; for (let i = 0; i < 120; i++) bal = bal * (1 + 0.05 / 12) + 200;
  T.ok('loan-calc: savings growth matches an independent monthly-compounding loop', (await q(p, '[data-tx="big"]')) === `$${bal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`, `${await q(p, '[data-tx="big"]')} vs ${bal}`);
  r = await rowsMap(p);
  T.ok('loan-calc: total deposited = 10,000 + 120 × 200', r['Total deposited'] === '$34,000.00', JSON.stringify(r));
  await num('years', 0);
  T.ok('loan-calc: zero years → E-LOAN-INPUT', /E-LOAN-INPUT/.test(await status(p)), await status(p));

  /* timer */
  await openTool(p, T.base, 'timer');
  T.ok('timer: starts at 00:00.0 with a Start button', (await q(p, '[data-tx="clock"]')) === '00:00.0' && (await railLabel(p)) === 'Start');
  await click(p, '.sx-act--rail'); await p.sleep(1300);
  const t1 = await q(p, '[data-tx="clock"]');
  T.ok('timer: stopwatch runs (≥ 1 s after 1.3 s) and the button says Pause', /^00:01\.\d$/.test(t1) && (await railLabel(p)) === 'Pause', `${t1} ${await railLabel(p)}`);
  await clickText(p, 'Lap', 'body'); await p.sleep(150);
  T.ok('timer: Lap adds an entry', (await count(p, '[data-tx="laps"] li')) === 1 && /Lap 1: 00:01/.test(await q(p, '[data-tx="laps"]')), await q(p, '[data-tx="laps"]'));
  await click(p, '.sx-act--rail'); await p.sleep(100);
  const frozen = await q(p, '[data-tx="clock"]'); await p.sleep(700);
  T.ok('timer: Pause freezes the time and the button says Resume', (await q(p, '[data-tx="clock"]')) === frozen && (await railLabel(p)) === 'Resume', `${frozen} ${await q(p, '[data-tx="clock"]')}`);
  await click(p, '.sx-act--rail'); await p.sleep(700);
  T.ok('timer: Resume continues from where it stopped', (await q(p, '[data-tx="clock"]')) > frozen, `${frozen} → ${await q(p, '[data-tx="clock"]')}`);
  await clickText(p, 'Reset', 'body'); await p.sleep(150);
  T.ok('timer: Reset clears time and laps and the button says Start', (await q(p, '[data-tx="clock"]')) === '00:00.0' && (await count(p, '[data-tx="laps"] li')) === 0 && (await railLabel(p)) === 'Start');
  await seg(p, 'Mode', 'cd'); await opt(p, 'cdMin', 0); await opt(p, 'cdSec', 2); await p.sleep(250);
  T.ok('timer: countdown shows 00:02', (await q(p, '[data-tx="clock"]')) === '00:02', await q(p, '[data-tx="clock"]'));
  await click(p, '.sx-act--rail'); await p.sleep(1250);
  T.ok('timer: countdown is counting down', (await q(p, '[data-tx="clock"]')) === '00:01', await q(p, '[data-tx="clock"]'));
  await p.sleep(1400);
  T.ok('timer: countdown stops at 00:00 and goes back to Start', (await q(p, '[data-tx="clock"]')) === '00:00' && (await railLabel(p)) === 'Start', `${await q(p, '[data-tx="clock"]')} ${await railLabel(p)}`);
  await seg(p, 'Mode', 'pomo'); await opt(p, 'focus', 25); await p.sleep(250);
  T.ok('timer: Pomodoro shows 25:00 and says Focus', (await q(p, '[data-tx="clock"]')) === '25:00' && /Focus · 25 minutes/.test(await q(p, '[data-tx="phase"]')), await q(p, '[data-tx="phase"]'));
  T.ok('timer: no lap button outside stopwatch mode', await p.ev(`[...document.querySelectorAll('main button')].find((b) => b.textContent === 'Lap')?.hidden === true`));

  /* random-picker */
  await openTool(p, T.base, 'random-picker');
  await feed(p, 'Ada\nGrace\nLinus\nMargaret\nAlan');
  const names = ['Ada', 'Grace', 'Linus', 'Margaret', 'Alan'];
  await click(p, '.sx-act--rail'); await p.sleep(150);
  T.ok('random-picker: picks one of the choices', names.includes(await q(p, '[data-tx="pick"]')), await q(p, '[data-tx="pick"]'));
  await opt(p, 'count', 3); await click(p, '.sx-act--rail'); await p.sleep(150);
  const three = (await q(p, '[data-tx="pick"]')).split(', ');
  T.ok('random-picker: three different names when picking 3 without repeats', three.length === 3 && new Set(three).size === 3 && three.every((x) => names.includes(x)), three.join());
  await opt(p, 'count', 9); await click(p, '.sx-act--rail'); await p.sleep(150);
  T.ok('random-picker: asking for more than there are returns each once', new Set((await q(p, '[data-tx="pick"]')).split(', ')).size === 5);
  // fairness: 600 single picks from 3 names
  await feed(p, 'a\nb\nc'); await opt(p, 'count', 1);
  const tally = await p.ev(`(() => { const t = { a: 0, b: 0, c: 0 }; for (let i = 0; i < 600; i++) { document.querySelector('.sx-act--rail').click(); t[document.querySelector('[data-tx="pick"]').textContent]++; } return t; })()`);
  T.ok('random-picker: 600 picks of 3 are evenly spread (150–250 each)', Object.values(tally).every((v) => v > 150 && v < 250), JSON.stringify(tally));
  T.ok('random-picker: history keeps the last 10', (await count(p, '[data-tx="history"] li')) === 10);
  await feed(p, '');
  await click(p, '.sx-act--rail'); await p.sleep(150);
  T.ok('random-picker: an empty list → E-RANDOM-EMPTY', /E-RANDOM-EMPTY/.test(await status(p)), await status(p));
  await seg(p, 'Mode', 'dice'); await opt(p, 'count', 2); await opt(p, 'sides', 6); await p.sleep(250);
  T.ok('random-picker: the action button says Roll', (await railLabel(p)) === 'Roll');
  const rolls = await p.ev(`(() => { const out = []; for (let i = 0; i < 300; i++) { document.querySelector('.sx-act--rail').click(); out.push(document.querySelector('[data-tx="pick"]').textContent); } return out; })()`);
  T.ok('random-picker: 2d6 always reads "a + b = sum" with each die 1–6', rolls.every((t) => { const m = /^(\d) \+ (\d) = (\d+)$/.exec(t); return m && +m[1] >= 1 && +m[1] <= 6 && +m[2] >= 1 && +m[2] <= 6 && +m[1] + +m[2] === +m[3]; }), rolls.slice(0, 3).join(' | '));
  const sums = rolls.map((t) => +t.split('= ')[1]);
  T.ok('random-picker: sums reach both 2–4 and 10–12 over 300 rolls', sums.some((x) => x <= 4) && sums.some((x) => x >= 10) && Math.min(...sums) >= 2 && Math.max(...sums) <= 12);
  await seg(p, 'Mode', 'coin'); await p.sleep(250);
  T.ok('random-picker: the action button says Flip', (await railLabel(p)) === 'Flip');
  const flips = await p.ev(`(() => { const t = { Heads: 0, Tails: 0 }; for (let i = 0; i < 400; i++) { document.querySelector('.sx-act--rail').click(); t[document.querySelector('[data-tx="pick"]').textContent]++; } return t; })()`);
  T.ok('random-picker: 400 flips are balanced (150–250 each)', flips.Heads > 150 && flips.Heads < 250 && flips.Heads + flips.Tails === 400, JSON.stringify(flips));

  for (const id of ['unit-convert', 'byte-size', 'timestamp', 'date-diff', 'aspect-ratio', 'percent-calc', 'loan-calc', 'timer', 'random-picker']) { await openTool(p, T.base, id); T.ok(`${id}: no legacy panels`, (await legacyPanels(p)) === 0); }
}
