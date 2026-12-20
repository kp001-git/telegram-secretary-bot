import { Composer, InlineKeyboard } from 'grammy';
import {
  getOrCreateCycleProfile,
  getActiveCycleLog,
  startCycleLog,
  endCycleLog,
  getRecentCycleLogs,
} from '../db.js';
import { scheduleDebouncedBackup } from '../admin/backup.js';

const cycleComposer = new Composer();

// ----------------- IST Date Helpers (Asia/Kolkata) -----------------

export function todayIST(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function addDaysIST(ymdStr, days) {
  const [y, m, d] = String(ymdStr).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + Number(days)));
  return dt.toISOString().slice(0, 10);
}

export function daysBetweenIST(fromYmd, toYmd) {
  const [fy, fm, fd] = String(fromYmd).split('-').map(Number);
  const [ty, tm, td] = String(toYmd).split('-').map(Number);
  const fromMs = Date.UTC(fy, fm - 1, fd);
  const toMs = Date.UTC(ty, tm - 1, td);
  return Math.round((toMs - fromMs) / 86400000);
}

// ----------------- Prediction Engine -----------------

export function computeCycleSummary(profile, logs = []) {
  const today = todayIST();
  const avgCycle = Number(profile?.avg_cycle_length || 28);
  const avgPeriod = Number(profile?.avg_period_length || 5);

  if (!logs || logs.length === 0) {
    return {
      hasData: false,
      today,
      avgCycle,
      avgPeriod,
      activeLog: null,
      cycleDay: null,
      nextPredictedStart: null,
      countdownText: 'Log your first period to start predictions.',
      phase: 'Not yet tracked',
    };
  }

  const latest = logs[0];
  const activeLog = logs.find((l) => !l.end_date) || null;
  const rawDay = daysBetweenIST(latest.start_date, today) + 1;
  const cycleDay = Math.max(1, rawDay);

  const nextPredictedStart = addDaysIST(latest.start_date, avgCycle);
  const daysUntil = daysBetweenIST(today, nextPredictedStart);

  let countdownText;
  if (daysUntil > 0) {
    countdownText = `Expected in ~${daysUntil} day${daysUntil === 1 ? '' : 's'}`;
  } else if (daysUntil === 0) {
    countdownText = 'Expected today';
  } else {
    const late = Math.abs(daysUntil);
    countdownText = `${late} day${late === 1 ? '' : 's'} late`;
  }

  const ovulationDay = Math.max(8, avgCycle - 14);
  let phase;
  if (activeLog || cycleDay <= avgPeriod) {
    phase = 'Menstrual';
  } else if (cycleDay >= ovulationDay - 4 && cycleDay <= ovulationDay + 1) {
    phase = 'Fertile Window / Ovulation (est.)';
  } else if (cycleDay < ovulationDay - 4) {
    phase = 'Follicular';
  } else {
    phase = 'Luteal';
  }

  return {
    hasData: true,
    today,
    avgCycle,
    avgPeriod,
    activeLog,
    lastStart: latest.start_date,
    cycleDay,
    nextPredictedStart,
    countdownText,
    phase,
  };
}

// ----------------- UI Renderers -----------------

async function renderCycleDashboard(userId) {
  const [profile, logs] = await Promise.all([
    getOrCreateCycleProfile(userId),
    getRecentCycleLogs(userId, 6),
  ]);

  const summary = computeCycleSummary(profile, logs);
  const keyboard = new InlineKeyboard();

  if (summary.activeLog) {
    keyboard.text('✅ End Period (Today)', 'cycle:end:today').row();
  } else {
    keyboard
      .text('🩸 Start Period (Today)', 'cycle:start:today')
      .text('📅 Start Yesterday', 'cycle:start:yesterday')
      .row();
  }

  keyboard.text('🔄 Refresh', 'cycle:refresh').text('📅 History', 'cycle:history');

  let lines;
  if (!summary.hasData) {
    lines = [
      '<b>Cycle Tracker</b>',
      '─────────────────────────────',
      'No cycles logged yet.',
      '',
      `<b>Average Cycle:</b> ${summary.avgCycle} days`,
      `<b>Average Period:</b> ${summary.avgPeriod} days`,
      '',
      'Tap <b>Start Period (Today)</b> below to begin tracking.',
      '',
      '<i>Estimates only, not medical advice.</i>',
    ];
  } else {
    const periodStatus = summary.activeLog
      ? `Active (started ${summary.activeLog.start_date})`
      : 'Not active';

    lines = [
      '<b>Cycle Tracker</b>',
      '─────────────────────────────',
      `<b>Cycle Day:</b> Day ${summary.cycleDay}`,
      `<b>Estimated Phase:</b> ${summary.phase}`,
      `<b>Period Status:</b> ${periodStatus}`,
      `<b>Next Predicted Period:</b> ${summary.nextPredictedStart} (${summary.countdownText})`,
      `<b>Averages:</b> ${summary.avgCycle}d cycle • ${summary.avgPeriod}d period`,
      '',
      '<i>Estimates only, not medical advice.</i>',
    ];
  }

  return { text: lines.join('\n'), keyboard };
}

async function renderCycleHistory(userId) {
  const logs = await getRecentCycleLogs(userId, 6);
  const keyboard = new InlineKeyboard()
    .text('⬅️ Back to Dashboard', 'cycle:refresh')
    .text('🔄 Refresh', 'cycle:history');

  if (!logs || logs.length === 0) {
    return {
      text: [
        '<b>Cycle History</b>',
        '─────────────────────────────',
        'No cycles logged yet.',
        '',
        '<i>Estimates only, not medical advice.</i>',
      ].join('\n'),
      keyboard,
    };
  }

  const lines = logs.map((log, idx) => {
    const endLabel = log.end_date ? log.end_date : 'Active';
    const periodDays = log.end_date ? ` (${daysBetweenIST(log.start_date, log.end_date) + 1}d)` : '';
    let gapNote = '';
    if (idx < logs.length - 1 && logs[idx + 1]?.start_date) {
      const gap = daysBetweenIST(logs[idx + 1].start_date, log.start_date);
      if (gap > 0) gapNote = ` • ${gap}d cycle`;
    }
    return `${idx + 1}. <code>${log.start_date}</code> → <code>${endLabel}</code>${periodDays}${gapNote}`;
  });

  return {
    text: [
      '<b>Cycle History (Last 6)</b>',
      '─────────────────────────────',
      ...lines,
      '',
      '<i>Estimates only, not medical advice.</i>',
    ].join('\n'),
    keyboard,
  };
}

// ----------------- Strict DM-Only Command & Callback Handlers -----------------

cycleComposer.command('cycle', async (ctx) => {
  if (ctx.chat?.type !== 'private') {
    return ctx.reply('🔒 This feature is private. Please message me in DM to use /cycle.');
  }

  const userId = ctx.from?.id;
  if (!userId) return;

  const { text, keyboard } = await renderCycleDashboard(userId);
  await ctx.reply(text, {
    parse_mode: 'HTML',
    reply_markup: keyboard,
  });
});

export function registerCycleTracker(bot) {
  cycleComposer.callbackQuery(/^cycle:(start:today|start:yesterday|end:today|refresh|history)$/, async (ctx) => {
    if (ctx.chat?.type !== 'private') {
      return ctx.answerCallbackQuery({
        text: '🔒 This feature is private. Please message me in DM to use /cycle.',
        show_alert: true,
      });
    }

    const userId = ctx.from?.id;
    if (!userId) return;

    const action = ctx.match[1];
    const today = todayIST();

    if (action === 'start:today') {
      const res = await startCycleLog(userId, today);
      scheduleDebouncedBackup(bot);
      await ctx.answerCallbackQuery({
        text: res.created ? `Period started (${today}).` : 'A period is already active.',
      });
    } else if (action === 'start:yesterday') {
      const yesterday = addDaysIST(today, -1);
      const res = await startCycleLog(userId, yesterday);
      scheduleDebouncedBackup(bot);
      await ctx.answerCallbackQuery({
        text: res.created ? `Period started (${yesterday}).` : 'A period is already active.',
      });
    } else if (action === 'end:today') {
      const res = await endCycleLog(userId, today);
      scheduleDebouncedBackup(bot);
      await ctx.answerCallbackQuery({
        text: res.ended ? `Period ended (${today}).` : 'No active period to end.',
      });
    } else {
      await ctx.answerCallbackQuery();
    }

    const view = action === 'history'
      ? await renderCycleHistory(userId)
      : await renderCycleDashboard(userId);

    await ctx.editMessageText(view.text, {
      parse_mode: 'HTML',
      reply_markup: view.keyboard,
    }).catch((err) => {
      if (!err.message?.includes('message is not modified')) {
        console.warn('[cycleTracker] Failed to edit message:', err.message);
      }
    });
  });

  bot.use(cycleComposer);
}
