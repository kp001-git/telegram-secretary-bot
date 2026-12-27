import { Composer, InlineKeyboard } from 'grammy';
import { getUserMoodLogsInRange } from '../db.js';
import { todayIST, addDaysIST } from '../utils/istDate.js';

const moodComposer = new Composer();

const RANGE_CONFIG = {
  week: { days: 7, label: 'Last 7 Days' },
  month: { days: 30, label: 'Last 30 Days' },
  year: { days: 365, label: 'Last 365 Days' },
};

const SCORE_META = [
  { score: 2, tag: '+2', emoji: '🤩', word: 'Amazing' },
  { score: 1, tag: '+1', emoji: '🙂', word: 'Great' },
  { score: 0, tag: ' 0', emoji: '😐', word: 'Usual' },
  { score: -1, tag: '-1', emoji: '😔', word: 'Bad' },
  { score: -2, tag: '-2', emoji: '💀', word: 'Horrible' },
];

const SCORE_LOOKUP = new Map(SCORE_META.map((m) => [m.score, m]));

function formatWeekdayDayIST(ymdStr) {
  const [y, m, d] = String(ymdStr).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 0, 0, 0));
  const weekday = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
  }).format(dt);
  return `${weekday} ${String(d).padStart(2, '0')}`;
}

function getVibeTag(avg) {
  if (avg >= 0.75) return '✨ Good stretch';
  if (avg >= 0.25) return '🙂 Positive';
  if (avg > -0.25) return '😐 Balanced';
  return '🌧️ Tough stretch';
}

function buildRangeKeyboard(ownerId, activeRange) {
  const label = (key, icon, text) =>
    activeRange === key ? `✅ ${text}` : `${icon} ${text}`;

  return new InlineKeyboard()
    .text(label('week', '📅', 'Weekly'), `mood:set:${ownerId}:week`)
    .text(label('month', '📆', 'Monthly'), `mood:set:${ownerId}:month`)
    .text(label('year', '🗓️', 'Yearly'), `mood:set:${ownerId}:year`);
}

async function renderMoodCard(ownerId, range = 'week') {
  const cfg = RANGE_CONFIG[range] || RANGE_CONFIG.week;
  const activeKey = RANGE_CONFIG[range] ? range : 'week';

  const endDate = todayIST();
  const startDate = addDaysIST(endDate, -(cfg.days - 1));
  const logs = await getUserMoodLogsInRange(ownerId, startDate, endDate);
  const keyboard = buildRangeKeyboard(ownerId, activeKey);

  if (!logs || logs.length === 0) {
    const text = [
      `<b>📊 Your Mood Report</b> — ${cfg.label}`,
      `<code>${startDate}</code> to <code>${endDate}</code>`,
      '─────────────────────────────',
      'No mood votes recorded in this range yet.',
      '',
      'Vote in your group’s daily <b>Rate today</b> poll (+2 to -2) to start building your mood report.',
    ].join('\n');

    return { text, keyboard };
  }

  const totalVotes = logs.length;
  const sum = logs.reduce((acc, r) => acc + Number(r.score || 0), 0);
  const avg = sum / totalVotes;
  const avgFormatted = `${avg >= 0 ? '+' : ''}${avg.toFixed(2)}`;
  const vibe = getVibeTag(avg);

  const byDate = new Map(logs.map((r) => [r.poll_date, r.score]));
  const counts = new Map([
    [2, 0],
    [1, 0],
    [0, 0],
    [-1, 0],
    [-2, 0],
  ]);
  for (const r of logs) {
    if (counts.has(r.score)) {
      counts.set(r.score, counts.get(r.score) + 1);
    }
  }

  const sections = [
    `<b>📊 Your Mood Report</b> — ${cfg.label}`,
    `<code>${startDate}</code> to <code>${endDate}</code>`,
    '─────────────────────────────',
    `<b>Average:</b> ${avgFormatted} • <b>Logged:</b> ${totalVotes}/${cfg.days} days • ${vibe}`,
  ];

  // Weekly view includes day-by-day trend lines
  if (activeKey === 'week') {
    const dayLines = [];
    for (let i = 0; i < 7; i++) {
      const d = addDaysIST(startDate, i);
      const dayLabel = formatWeekdayDayIST(d);
      if (byDate.has(d)) {
        const s = byDate.get(d);
        const meta = SCORE_LOOKUP.get(s);
        dayLines.push(`${dayLabel}  █ ${meta ? meta.tag : s}  ${meta ? meta.word : ''}`);
      } else {
        dayLines.push(`${dayLabel}  ·  —  (not logged)`);
      }
    }
    sections.push('', `<pre>${dayLines.join('\n')}</pre>`);
  }

  // Distribution breakdown across +2 to -2
  const distLines = SCORE_META.map((m) => {
    const count = counts.get(m.score) || 0;
    const pct = Math.round((count / totalVotes) * 100);
    const filled = Math.round((count / totalVotes) * 8);
    const bar = '█'.repeat(filled) + '░'.repeat(8 - filled);
    const pctStr = `${pct}%`.padStart(4, ' ');
    return `${m.tag} ${m.emoji} ${bar} ${pctStr} (${count})`;
  });

  sections.push('', `<pre>${distLines.join('\n')}</pre>`);

  return { text: sections.join('\n'), keyboard };
}

export function registerMoodTracker(bot) {
  moodComposer.command('mood', async (ctx) => {
    const userId = ctx.from?.id;
    if (!userId) return;

    // Strictly self-only: always query ctx.from.id, ignoring args or replies
    const ownerId = String(userId);
    const { text, keyboard } = await renderMoodCard(ownerId, 'week');

    await ctx.reply(text, {
      parse_mode: 'HTML',
      reply_markup: keyboard,
      reply_parameters: ctx.message?.message_id
        ? { message_id: ctx.message.message_id }
        : undefined,
    });
  });

  moodComposer.callbackQuery(/^mood:set:([^:]+):(week|month|year)$/, async (ctx) => {
    const ownerId = ctx.match[1];
    const range = ctx.match[2];

    if (String(ctx.from?.id) !== ownerId) {
      return ctx.answerCallbackQuery({
        text: '🔒 This mood card is private to the person who requested it.',
        show_alert: true,
      });
    }

    await ctx.answerCallbackQuery();
    const { text, keyboard } = await renderMoodCard(ownerId, range);

    await ctx.editMessageText(text, {
      parse_mode: 'HTML',
      reply_markup: keyboard,
    }).catch((err) => {
      if (!err.message?.includes('message is not modified')) {
        console.warn('[moodTracker] Failed to edit mood card:', err.message);
      }
    });
  });

  bot.use(moodComposer);
}
