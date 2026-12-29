import crypto from 'crypto';
import { Composer, InlineKeyboard, InputFile } from 'grammy';
import {
  getOrCreateCycleProfile,
  updateCycleProfile,
  startCycleLog,
  endCycleLog,
  updateActiveCycleStartDate,
  addPastCycleLog,
  deleteLatestCycleLog,
  resetUserCycleData,
  getActiveCycleLog,
  getRecentCycleLogs,
  getCycleSymptomsByDate,
  upsertCycleSymptoms,
  getRecentCycleSymptoms,
  updateActiveCycleFlow,
  getUserCycleExport,
  getUsersWithCycleRemindersEnabled,
  markCycleReminderSent,
  linkCyclePartner,
  unlinkCyclePartner,
  markPartnerReminderSent,
  getPartnerLinkedProfiles,
  getProfilesLinkedToPartner,
} from '../db.js';
import { scheduleDebouncedBackup } from '../admin/backup.js';
import { todayIST, addDaysIST, daysBetweenIST } from '../utils/istDate.js';

const cycleComposer = new Composer();

// Custom date input state: string(userId) -> { type: 'start' | 'end' | 'edit_active' | 'past', expiresAt: number }
const pendingDateInput = new Map();
const DATE_INPUT_TTL_MS = 2 * 60 * 1000;

// Consent-based partner invite codes: code -> { ownerId, expiresAt }
const pendingPartnerInvites = new Map();
const PARTNER_INVITE_TTL_MS = 15 * 60 * 1000;

function cleanupExpiredInvites() {
  const now = Date.now();
  for (const [code, inv] of pendingPartnerInvites.entries()) {
    if (now > inv.expiresAt) {
      pendingPartnerInvites.delete(code);
    }
  }
}

const SYMPTOM_OPTIONS = [
  { key: 'cramps', label: 'Cramps' },
  { key: 'fatigue', label: 'Fatigue' },
  { key: 'headache', label: 'Headache' },
  { key: 'bloating', label: 'Bloating' },
  { key: 'acne', label: 'Acne' },
  { key: 'backache', label: 'Backache' },
];

const MOOD_OPTIONS = [
  { key: 'calm', label: 'Calm' },
  { key: 'energetic', label: 'Energetic' },
  { key: 'low', label: 'Low' },
  { key: 'irritable', label: 'Irritable' },
];

const FLOW_LABELS = {
  light: 'Light',
  medium: 'Medium',
  heavy: 'Heavy',
};

// ----------------- IST Date Helpers (imported from ../utils/istDate.js) -----------------

function formatEnglishDateIST(ymdStr) {
  const [y, m, d] = String(ymdStr).split('-').map(Number);
  if (!y || !m || !d) return String(ymdStr);
  const dt = new Date(Date.UTC(y, m - 1, d, 0, 0, 0));
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  }).format(dt);
}

function isValidYmd(str) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) return false;
  const [y, m, d] = str.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

/**
 * Parse flexible date formats into YYYY-MM-DD:
 * Accepts YYYY-MM-DD, DD-MM-YYYY, or DD/MM/YYYY.
 */
function parseFlexibleDate(input) {
  const s = String(input || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return isValidYmd(s) ? s : null;
  }
  const dmy = s.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
  if (dmy) {
    const candidate = `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
    return isValidYmd(candidate) ? candidate : null;
  }
  return null;
}

/**
 * Parse a past cycle entry: single start date OR "start to end" / "start - end".
 */
function parsePastCycleInput(raw) {
  const text = String(raw || '').trim();
  const rangeParts = text.split(/\s+(?:to|-|–|—)\s+/i);
  if (rangeParts.length === 2) {
    const start = parseFlexibleDate(rangeParts[0]);
    const end = parseFlexibleDate(rangeParts[1]);
    if (!start || !end) return null;
    return { start, end };
  }
  const single = parseFlexibleDate(text);
  if (!single) return null;
  return { start: single, end: null };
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
    daysUntilNext: daysUntil,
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
    const currentFlow = FLOW_LABELS[summary.activeLog.flow_level] || 'Set';
    keyboard
      .text('✅ End Period (Today)', 'cycle:end:today')
      .text(`💧 Flow: ${currentFlow}`, 'cycle:flow:menu')
      .row();
  } else {
    keyboard
      .text('🩸 Start Period (Today)', 'cycle:start:today')
      .text('📅 Start Yesterday', 'cycle:start:yesterday')
      .row();
  }

  keyboard
    .text('📝 Mood & Symptoms', 'cycle:sym:menu')
    .text('📆 Custom Date', 'cycle:date:menu')
    .row()
    .text('📅 History', 'cycle:history')
    .text('🔄 Refresh', 'cycle:refresh')
    .row()
    .text('🔔 Reminders', 'cycle:rem:menu')
    .text('🤝 Partner Link', 'cycle:partner:menu')
    .row()
    .text('⚙️ Data & Privacy', 'cycle:privacy');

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
    const flowNote = summary.activeLog?.flow_level
      ? ` • Flow: ${FLOW_LABELS[summary.activeLog.flow_level] || summary.activeLog.flow_level}`
      : '';
    const periodStatus = summary.activeLog
      ? `Active (started ${summary.activeLog.start_date}${flowNote})`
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

function renderFlowMenu(activeLog) {
  const current = activeLog?.flow_level ? FLOW_LABELS[activeLog.flow_level] : 'Not set';
  const text = [
    '<b>Select Flow Level</b>',
    '─────────────────────────────',
    `Current flow: <b>${current}</b>`,
    '',
    '<i>Choose today’s flow intensity for your active period:</i>',
  ].join('\n');

  const keyboard = new InlineKeyboard()
    .text('💧 Light', 'cycle:flow:set:light')
    .text('💧💧 Medium', 'cycle:flow:set:medium')
    .text('💧💧💧 Heavy', 'cycle:flow:set:heavy')
    .row()
    .text('« Back', 'cycle:refresh');

  return { text, keyboard };
}

async function renderSymptomsPanel(userId) {
  const today = todayIST();
  const entry = (await getCycleSymptomsByDate(userId, today)) || { mood: null, symptoms: '' };
  const activeSet = new Set(
    String(entry.symptoms || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );

  const keyboard = new InlineKeyboard();
  SYMPTOM_OPTIONS.forEach((opt, idx) => {
    const prefix = activeSet.has(opt.key) ? '✅ ' : '';
    keyboard.text(`${prefix}${opt.label}`, `cycle:sym:tog:${opt.key}`);
    if ((idx + 1) % 3 === 0) keyboard.row();
  });

  MOOD_OPTIONS.forEach((m) => {
    const prefix = entry.mood === m.key ? '✅ ' : '';
    keyboard.text(`${prefix}${m.label}`, `cycle:sym:mood:${m.key}`);
  });
  keyboard.row().text('« Back', 'cycle:refresh');

  const activeSymLabels = SYMPTOM_OPTIONS.filter((o) => activeSet.has(o.key)).map((o) => o.label);
  const moodLabel = MOOD_OPTIONS.find((m) => m.key === entry.mood)?.label || 'Not set';

  const text = [
    `<b>Mood &amp; Symptoms (${today})</b>`,
    '─────────────────────────────',
    `<b>Mood:</b> ${moodLabel}`,
    `<b>Symptoms:</b> ${activeSymLabels.length > 0 ? activeSymLabels.join(', ') : 'None logged'}`,
    '',
    '<i>Tap buttons below to toggle — changes save automatically.</i>',
  ].join('\n');

  return { text, keyboard };
}

function renderCustomDateMenu(hasActive = false) {
  const text = [
    '<b>Custom Date Entry</b>',
    '─────────────────────────────',
    hasActive
      ? 'You can edit your active period start date, set its end date, or log an earlier past cycle.'
      : 'Log a custom start date or add a previous cycle to calibrate your averages.',
    '',
    '<i>Accepted formats:</i> <code>YYYY-MM-DD</code>, <code>DD-MM-YYYY</code>, or <code>DD/MM/YYYY</code> (IST).',
  ].join('\n');

  const keyboard = new InlineKeyboard();
  if (hasActive) {
    keyboard
      .text('✏️ Edit Active Start Date', 'cycle:date:edit_active')
      .text('✅ Custom End Date', 'cycle:date:end')
      .row();
  } else {
    keyboard.text('🩸 Custom Start Date', 'cycle:date:start').row();
  }
  keyboard
    .text('➕ Log Past Cycle', 'cycle:date:past')
    .row()
    .text('« Back', 'cycle:refresh');

  return { text, keyboard };
}

async function renderCycleHistory(userId) {
  const [logs, recentSymptoms] = await Promise.all([
    getRecentCycleLogs(userId, 6),
    getRecentCycleSymptoms(userId, 5),
  ]);

  const keyboard = new InlineKeyboard()
    .text('« Back', 'cycle:refresh')
    .text('🔄 Refresh', 'cycle:history');

  const cycleLines = (!logs || logs.length === 0)
    ? ['No cycles logged yet.']
    : logs.map((log, idx) => {
        const endLabel = log.end_date ? log.end_date : 'Active';
        const periodDays = log.end_date ? ` (${daysBetweenIST(log.start_date, log.end_date) + 1}d)` : '';
        const flowText = log.flow_level ? ` • ${FLOW_LABELS[log.flow_level] || log.flow_level}` : '';
        let gapNote = '';
        if (idx < logs.length - 1 && logs[idx + 1]?.start_date) {
          const gap = daysBetweenIST(logs[idx + 1].start_date, log.start_date);
          if (gap > 0) gapNote = ` • ${gap}d cycle`;
        }
        return `${idx + 1}. <code>${log.start_date}</code> → <code>${endLabel}</code>${periodDays}${flowText}${gapNote}`;
      });

  const symptomLines = (!recentSymptoms || recentSymptoms.length === 0)
    ? ['No mood or symptom check-ins yet.']
    : recentSymptoms.map((s) => {
        const m = MOOD_OPTIONS.find((x) => x.key === s.mood)?.label;
        const symList = String(s.symptoms || '')
          .split(',')
          .filter(Boolean)
          .map((k) => SYMPTOM_OPTIONS.find((x) => x.key === k)?.label || k);
        const parts = [];
        if (m) parts.push(`Mood: ${m}`);
        if (symList.length > 0) parts.push(symList.join(', '));
        return `• <code>${s.log_date}</code> — ${parts.join(' | ') || 'None'}`;
      });

  return {
    text: [
      '<b>Cycle History (Last 6)</b>',
      '─────────────────────────────',
      ...cycleLines,
      '',
      '<b>Recent Mood &amp; Symptoms</b>',
      ...symptomLines,
      '',
      '<i>Estimates only, not medical advice.</i>',
    ].join('\n'),
    keyboard,
  };
}

function renderPrivacyMenu() {
  const text = [
    '<b>Data &amp; Privacy</b>',
    '─────────────────────────────',
    'Your cycle logs and symptoms are strictly private to your DM.',
    '',
    'Download a plain-text summary, delete an accidental entry, or reset all cycle data to start fresh.',
  ].join('\n');

  const keyboard = new InlineKeyboard()
    .text('📄 Export My Data (.txt)', 'cycle:export')
    .row()
    .text('🗑️ Delete Active / Last Entry', 'cycle:del:confirm')
    .row()
    .text('🧹 Reset All Cycle Data', 'cycle:reset:confirm')
    .row()
    .text('« Back', 'cycle:refresh');

  return { text, keyboard };
}

function renderRemindersMenu(profile) {
  const isOn = Boolean(profile.reminder_enabled);
  const daysBefore = Number(profile.reminder_days_before ?? 2);
  const remTime = profile.reminder_time || '09:00';

  const text = [
    '<b>Reminder Settings</b>',
    '─────────────────────────────',
    `<b>Status:</b> ${isOn ? 'On' : 'Off'}`,
    `<b>Days before predicted start:</b> ${daysBefore} ${daysBefore === 1 ? 'day' : 'days'}`,
    `<b>Time (IST):</b> ${remTime}`,
    '',
    '<i>Reminders are sent privately in DM at most once per day.</i>',
  ].join('\n');

  const keyboard = new InlineKeyboard()
    .text(isOn ? '🔔 Turn Off' : '🔕 Turn On', 'cycle:rem:toggle')
    .row()
    .text(daysBefore === 1 ? '✅ 1 day' : '1 day', 'cycle:rem:days:1')
    .text(daysBefore === 2 ? '✅ 2 days' : '2 days', 'cycle:rem:days:2')
    .text(daysBefore === 3 ? '✅ 3 days' : '3 days', 'cycle:rem:days:3')
    .row()
    .text(remTime === '08:00' ? '✅ 08:00' : '08:00', 'cycle:rem:time:08:00')
    .text(remTime === '09:00' ? '✅ 09:00' : '09:00', 'cycle:rem:time:09:00')
    .text(remTime === '12:00' ? '✅ 12:00' : '12:00', 'cycle:rem:time:12:00')
    .text(remTime === '20:00' ? '✅ 20:00' : '20:00', 'cycle:rem:time:20:00')
    .row()
    .text('« Back', 'cycle:home');

  return { text, keyboard };
}

async function renderPartnerMenu(profile) {
  const isLinked = Boolean(profile.partner_id);
  const alertsOn = Boolean(profile.partner_alerts_enabled);
  const daysBefore = Number(profile.reminder_days_before ?? 2);
  const linkedAsPartner = await getProfilesLinkedToPartner(profile.user_id);

  const lines = ['<b>Partner Link</b>', '─────────────────────────────'];
  const keyboard = new InlineKeyboard();

  if (!isLinked) {
    lines.push(
      'Link a partner to send them gentle heads-up reminders before your estimated start date.',
      '',
      '<i>They will never see your history, flow, or symptom logs.</i>'
    );
    keyboard.text('🔗 Generate Invite Link', 'cycle:partner:invite').row();
  } else {
    lines.push(
      '<b>Status:</b> Linked (Yes)',
      `<b>Partner Alerts:</b> ${alertsOn ? 'On' : 'Off'}`,
      `<b>Heads-up timing:</b> ${daysBefore} ${daysBefore === 1 ? 'day' : 'days'} before (at ${profile.reminder_time || '09:00'} IST)`,
      '',
      '<i>Your partner only receives a brief heads-up message and never sees your private logs.</i>'
    );
    keyboard
      .text(alertsOn ? '🔔 Turn Partner Alerts Off' : '🔕 Turn Partner Alerts On', 'cycle:partner:toggle')
      .row()
      .text('🔗 New Invite Link', 'cycle:partner:invite')
      .text('🔌 Unlink Partner', 'cycle:partner:unlink')
      .row();
  }

  if (linkedAsPartner.length > 0) {
    lines.push('', 'You are linked as a partner to receive gentle heads-up reminders.');
    for (const owner of linkedAsPartner) {
      keyboard.text('🔌 Unlink (Partner)', `cycle:partner:partner_unlink:${owner.user_id}`).row();
    }
  }

  keyboard.text('« Back', 'cycle:home');

  return { text: lines.join('\n'), keyboard };
}

/**
 * Handle /start cyclelink_<code> deep links in private DM.
 */
export async function handleCyclePartnerDeepLink(ctx, code) {
  if (ctx.chat?.type !== 'private') {
    return ctx.reply('🔒 This feature is private. Please open this link in DM.');
  }

  cleanupExpiredInvites();
  const invite = pendingPartnerInvites.get(code);
  if (!invite || Date.now() > invite.expiresAt) {
    pendingPartnerInvites.delete(code);
    return ctx.reply('This invite link has expired or was already used.');
  }

  const userId = ctx.from?.id;
  if (!userId) return;

  if (String(userId) === String(invite.ownerId)) {
    return ctx.reply('You cannot link yourself as your own partner.');
  }

  const keyboard = new InlineKeyboard()
    .text('✅ Accept Link', `cycle:partner:accept:${code}`)
    .text('❌ Decline', `cycle:partner:decline:${code}`);

  await ctx.reply(
    'Someone wants to link you for gentle heads-up reminders in DM. You will not see any private logs or history.',
    { reply_markup: keyboard }
  );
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
  // Custom Date Text Listener (strictly DM-only, only intercepts active pendingDateInput)
  cycleComposer.on('message:text', async (ctx, next) => {
    if (ctx.chat?.type !== 'private') {
      return next();
    }

    const userId = ctx.from?.id;
    if (!userId) return next();

    const uidKey = String(userId);
    const pending = pendingDateInput.get(uidKey);
    if (!pending) return next();

    if (Date.now() > pending.expiresAt) {
      pendingDateInput.delete(uidKey);
      return next();
    }

    const raw = ctx.message.text.trim();
    if (raw.startsWith('/')) {
      pendingDateInput.delete(uidKey);
      return next();
    }

    const today = todayIST();
    const cancelKb = new InlineKeyboard().text('❌ Cancel', 'cycle:date:cancel');

    if (pending.type === 'past') {
      const parsed = parsePastCycleInput(raw);
      if (!parsed) {
        await ctx.reply(
          'Invalid format. Enter a past start date or range:\n• <code>2026-11-10</code> or <code>10-11-2026</code>\n• <code>2026-11-10 to 2026-11-14</code>',
          { parse_mode: 'HTML', reply_markup: cancelKb }
        );
        return;
      }
      if (parsed.start > today || (parsed.end && parsed.end > today)) {
        await ctx.reply(
          `Future dates are not allowed (today is <code>${today}</code> IST). Please enter valid past dates.`,
          { parse_mode: 'HTML', reply_markup: cancelKb }
        );
        return;
      }
      if (parsed.end && parsed.end < parsed.start) {
        await ctx.reply('End date cannot be earlier than start date. Please try again.', {
          reply_markup: cancelKb,
        });
        return;
      }

      pendingDateInput.delete(uidKey);
      const res = await addPastCycleLog(userId, parsed.start, parsed.end);
      scheduleDebouncedBackup(bot);
      const rangeText = parsed.end
        ? `<code>${parsed.start}</code> → <code>${parsed.end}</code>`
        : `<code>${parsed.start}</code>`;
      await ctx.reply(
        `Past cycle added: ${rangeText}.\nAverages updated: <b>${res.averages.avgCycleLength}d</b> cycle • <b>${res.averages.avgPeriodLength}d</b> period.`,
        { parse_mode: 'HTML' }
      );
      const { text, keyboard } = await renderCycleDashboard(userId);
      await ctx.reply(text, { parse_mode: 'HTML', reply_markup: keyboard });
      return;
    }

    const parsedDate = parseFlexibleDate(raw);
    if (!parsedDate) {
      await ctx.reply(
        'Invalid date format. Please enter <code>YYYY-MM-DD</code> (e.g., <code>2026-12-09</code>) or <code>DD-MM-YYYY</code> (e.g., <code>09-12-2026</code>).',
        { parse_mode: 'HTML', reply_markup: cancelKb }
      );
      return;
    }

    if (parsedDate > today) {
      await ctx.reply(
        `Future dates are not allowed (today is <code>${today}</code> IST). Please enter a valid past or today's date.`,
        { parse_mode: 'HTML', reply_markup: cancelKb }
      );
      return;
    }

    pendingDateInput.delete(uidKey);

    if (pending.type === 'edit_active') {
      const res = await updateActiveCycleStartDate(userId, parsedDate);
      scheduleDebouncedBackup(bot);
      await ctx.reply(
        res.updated
          ? `Active period start date updated to <code>${parsedDate}</code>. Predictions recalculated.`
          : 'No active period found to edit.',
        { parse_mode: 'HTML' }
      );
    } else if (pending.type === 'start') {
      const res = await startCycleLog(userId, parsedDate);
      scheduleDebouncedBackup(bot);
      await ctx.reply(
        res.created
          ? `Period start logged for <code>${parsedDate}</code>.`
          : `You already have an active period (started <code>${res.log.start_date}</code>). Use <b>Custom Date → Edit Active Start Date</b> to update it.`,
        { parse_mode: 'HTML' }
      );
    } else {
      const res = await endCycleLog(userId, parsedDate);
      scheduleDebouncedBackup(bot);
      await ctx.reply(
        res.ended
          ? `Period end logged for <code>${res.log.end_date}</code>.`
          : 'No active period found to end.',
        { parse_mode: 'HTML' }
      );
    }

    const { text, keyboard } = await renderCycleDashboard(userId);
    await ctx.reply(text, { parse_mode: 'HTML', reply_markup: keyboard });
  });

  // Callback Query Handler
  cycleComposer.callbackQuery(/^cycle:(.+)$/, async (ctx) => {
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

    // Dashboard start/end/refresh
    if (action === 'start:today') {
      const res = await startCycleLog(userId, today);
      scheduleDebouncedBackup(bot);
      await ctx.answerCallbackQuery({
        text: res.created ? `Period started (${today}).` : 'A period is already active.',
      });
      const view = await renderCycleDashboard(userId);
      return editPanel(ctx, view);
    }

    if (action === 'start:yesterday') {
      const yesterday = addDaysIST(today, -1);
      const res = await startCycleLog(userId, yesterday);
      scheduleDebouncedBackup(bot);
      await ctx.answerCallbackQuery({
        text: res.created ? `Period started (${yesterday}).` : 'A period is already active.',
      });
      const view = await renderCycleDashboard(userId);
      return editPanel(ctx, view);
    }

    if (action === 'end:today') {
      const res = await endCycleLog(userId, today);
      scheduleDebouncedBackup(bot);
      await ctx.answerCallbackQuery({
        text: res.ended ? `Period ended (${today}).` : 'No active period to end.',
      });
      const view = await renderCycleDashboard(userId);
      return editPanel(ctx, view);
    }

    if (action === 'refresh' || action === 'home') {
      await ctx.answerCallbackQuery();
      const view = await renderCycleDashboard(userId);
      return editPanel(ctx, view);
    }

    // Reminder Settings UI
    if (action === 'rem:menu') {
      await ctx.answerCallbackQuery();
      const profile = await getOrCreateCycleProfile(userId);
      return editPanel(ctx, renderRemindersMenu(profile));
    }

    if (action === 'rem:toggle') {
      const current = await getOrCreateCycleProfile(userId);
      const updated = await updateCycleProfile(userId, {
        reminder_enabled: current.reminder_enabled ? 0 : 1,
      });
      scheduleDebouncedBackup(bot);
      await ctx.answerCallbackQuery({
        text: updated.reminder_enabled ? 'Reminders turned On.' : 'Reminders turned Off.',
      });
      return editPanel(ctx, renderRemindersMenu(updated));
    }

    if (action.startsWith('rem:days:')) {
      const days = Number(action.slice('rem:days:'.length));
      if (![1, 2, 3].includes(days)) {
        return ctx.answerCallbackQuery();
      }
      const updated = await updateCycleProfile(userId, { reminder_days_before: days });
      scheduleDebouncedBackup(bot);
      await ctx.answerCallbackQuery({ text: `Reminder set to ${days} ${days === 1 ? 'day' : 'days'} before.` });
      return editPanel(ctx, renderRemindersMenu(updated));
    }

    if (action.startsWith('rem:time:')) {
      const timeStr = action.slice('rem:time:'.length);
      if (!['08:00', '09:00', '12:00', '20:00'].includes(timeStr)) {
        return ctx.answerCallbackQuery();
      }
      const updated = await updateCycleProfile(userId, { reminder_time: timeStr });
      scheduleDebouncedBackup(bot);
      await ctx.answerCallbackQuery({ text: `Reminder time set to ${timeStr} IST.` });
      return editPanel(ctx, renderRemindersMenu(updated));
    }

    if (action === 'history') {
      await ctx.answerCallbackQuery();
      const view = await renderCycleHistory(userId);
      return editPanel(ctx, view);
    }

    // Flow Level Picker
    if (action === 'flow:menu') {
      const logs = await getRecentCycleLogs(userId, 1);
      const active = logs.find((l) => !l.end_date);
      if (!active) {
        return ctx.answerCallbackQuery({ text: 'No active period to set flow for.', show_alert: true });
      }
      await ctx.answerCallbackQuery();
      return editPanel(ctx, renderFlowMenu(active));
    }

    if (action.startsWith('flow:set:')) {
      const flowLevel = action.slice('flow:set:'.length);
      const res = await updateActiveCycleFlow(userId, flowLevel);
      if (!res.updated) {
        return ctx.answerCallbackQuery({ text: 'No active period found.', show_alert: true });
      }
      scheduleDebouncedBackup(bot);
      await ctx.answerCallbackQuery({ text: `Flow set to ${FLOW_LABELS[flowLevel] || flowLevel}.` });
      const view = await renderCycleDashboard(userId);
      return editPanel(ctx, view);
    }

    // Mood & Symptoms
    if (action === 'sym:menu') {
      await ctx.answerCallbackQuery();
      const view = await renderSymptomsPanel(userId);
      return editPanel(ctx, view);
    }

    if (action.startsWith('sym:tog:')) {
      const key = action.slice('sym:tog:'.length);
      const entry = (await getCycleSymptomsByDate(userId, today)) || { mood: null, symptoms: '' };
      const set = new Set(
        String(entry.symptoms || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      );
      if (set.has(key)) set.delete(key);
      else set.add(key);

      await upsertCycleSymptoms(userId, today, { symptoms: Array.from(set) });
      scheduleDebouncedBackup(bot);
      await ctx.answerCallbackQuery();
      const view = await renderSymptomsPanel(userId);
      return editPanel(ctx, view);
    }

    if (action.startsWith('sym:mood:')) {
      const moodKey = action.slice('sym:mood:'.length);
      const entry = (await getCycleSymptomsByDate(userId, today)) || { mood: null, symptoms: '' };
      const nextMood = entry.mood === moodKey ? null : moodKey;

      await upsertCycleSymptoms(userId, today, { mood: nextMood });
      scheduleDebouncedBackup(bot);
      await ctx.answerCallbackQuery();
      const view = await renderSymptomsPanel(userId);
      return editPanel(ctx, view);
    }

    // Custom Date Entry
    if (action === 'date:menu') {
      await ctx.answerCallbackQuery();
      const active = await getActiveCycleLog(userId);
      return editPanel(ctx, renderCustomDateMenu(Boolean(active)));
    }

    if (action === 'date:start' || action === 'date:end' || action === 'date:edit_active' || action === 'date:past') {
      const type = action.slice('date:'.length);
      pendingDateInput.set(String(userId), {
        type,
        expiresAt: Date.now() + DATE_INPUT_TTL_MS,
      });
      await ctx.answerCallbackQuery();

      if (type === 'past') {
        return editPanel(ctx, {
          text: [
            '<b>Log Past Cycle</b>',
            '─────────────────────────────',
            'Reply in DM with a previous cycle start date, or start &amp; end range:',
            `• <code>2026-11-10</code> or <code>10-11-2026</code>`,
            `• <code>2026-11-10 to 2026-11-14</code>`,
            `• <code>10/11/2026 to 14/11/2026</code>`,
            '',
            '<i>Expires in 2 minutes.</i>',
          ].join('\n'),
          keyboard: new InlineKeyboard().text('❌ Cancel', 'cycle:date:cancel'),
        });
      }

      const titleMap = {
        start: 'Enter Custom Start Date',
        end: 'Enter Custom End Date',
        edit_active: 'Edit Active Start Date',
      };
      return editPanel(ctx, {
        text: [
          `<b>${titleMap[type]}</b>`,
          '─────────────────────────────',
          `Reply in DM with <code>YYYY-MM-DD</code> (e.g., <code>${today}</code>) or <code>DD-MM-YYYY</code> / <code>DD/MM/YYYY</code>.`,
          '<i>Expires in 2 minutes.</i>',
        ].join('\n'),
        keyboard: new InlineKeyboard().text('❌ Cancel', 'cycle:date:cancel'),
      });
    }

    if (action === 'date:cancel') {
      pendingDateInput.delete(String(userId));
      await ctx.answerCallbackQuery({ text: 'Cancelled.' });
      const view = await renderCycleDashboard(userId);
      return editPanel(ctx, view);
    }

    // Data & Privacy
    if (action === 'privacy') {
      await ctx.answerCallbackQuery();
      return editPanel(ctx, renderPrivacyMenu());
    }

    if (action === 'del:confirm') {
      const active = await getActiveCycleLog(userId);
      const recent = await getRecentCycleLogs(userId, 1);
      const target = active || recent[0];
      if (!target) {
        return ctx.answerCallbackQuery({ text: 'No cycle entries to delete.', show_alert: true });
      }
      await ctx.answerCallbackQuery();
      const label = target.end_date
        ? `<code>${target.start_date}</code> → <code>${target.end_date}</code>`
        : `Active period (started <code>${target.start_date}</code>)`;
      return editPanel(ctx, {
        text: [
          '<b>Confirm Delete Entry</b>',
          '─────────────────────────────',
          `Remove ${label}?`,
          '',
          '<i>This will not be saved as a completed period.</i>',
        ].join('\n'),
        keyboard: new InlineKeyboard()
          .text('✅ Confirm', 'cycle:del:yes')
          .text('❌ Cancel', 'cycle:privacy'),
      });
    }

    if (action === 'del:yes') {
      const res = await deleteLatestCycleLog(userId);
      scheduleDebouncedBackup(bot);
      await ctx.answerCallbackQuery({
        text: res.deleted ? 'Entry deleted.' : 'No entry found.',
      });
      const view = await renderCycleDashboard(userId);
      return editPanel(ctx, view);
    }

    if (action === 'reset:confirm') {
      await ctx.answerCallbackQuery();
      return editPanel(ctx, {
        text: [
          '<b>Confirm Reset All Cycle Data</b>',
          '─────────────────────────────',
          'This will permanently clear all saved cycles, period logs, and mood/symptom check-ins so you can start completely fresh.',
          '',
          '<i>Your reminder settings and partner link will be kept.</i>',
        ].join('\n'),
        keyboard: new InlineKeyboard()
          .text('✅ Confirm Reset', 'cycle:reset:yes')
          .text('❌ Cancel', 'cycle:privacy'),
      });
    }

    if (action === 'reset:yes') {
      await resetUserCycleData(userId);
      scheduleDebouncedBackup(bot);
      await ctx.answerCallbackQuery({ text: 'All cycle data reset.' });
      const view = await renderCycleDashboard(userId);
      return editPanel(ctx, view);
    }

    if (action === 'export') {
      await ctx.answerCallbackQuery({ text: 'Preparing your summary...' });
      const { profile, logs, symptoms } = await getUserCycleExport(userId);
      const avgCycle = Number(profile?.avg_cycle_length || 28);
      const avgPeriod = Number(profile?.avg_period_length || 5);

      const lines = [
        'Your Cycle Tracker Summary',
        `Exported on: ${formatEnglishDateIST(today)}`,
        '',
        'Overview',
        `Average cycle length: ${avgCycle} days`,
        `Average period length: ${avgPeriod} days`,
        '',
        'Period History',
      ];

      if (!logs || logs.length === 0) {
        lines.push('No periods logged yet.');
      } else {
        logs.forEach((log, idx) => {
          const startText = formatEnglishDateIST(log.start_date);
          const endText = log.end_date ? formatEnglishDateIST(log.end_date) : 'ongoing';
          lines.push(`${idx + 1}. ${startText} to ${endText}`);

          if (log.end_date) {
            const len = daysBetweenIST(log.start_date, log.end_date) + 1;
            lines.push(`   Length: ${len} ${len === 1 ? 'day' : 'days'}`);
          }
          if (log.flow_level) {
            const flowLabel = FLOW_LABELS[log.flow_level] || log.flow_level;
            lines.push(`   Flow: ${flowLabel}`);
          }
          if (idx < logs.length - 1 && logs[idx + 1]?.start_date) {
            const gap = daysBetweenIST(logs[idx + 1].start_date, log.start_date);
            if (gap > 0) {
              lines.push(`   Cycle gap: ${gap} days`);
            }
          }
          lines.push('');
        });
      }

      if (lines[lines.length - 1] !== '') lines.push('');
      lines.push('Mood and Symptom Check-ins');

      if (!symptoms || symptoms.length === 0) {
        lines.push('No mood or symptom check-ins logged yet.');
      } else {
        symptoms.forEach((s) => {
          const dateLabel = formatEnglishDateIST(s.log_date);
          const moodLabel = MOOD_OPTIONS.find((x) => x.key === s.mood)?.label;
          const symLabels = String(s.symptoms || '')
            .split(',')
            .filter(Boolean)
            .map((k) => SYMPTOM_OPTIONS.find((x) => x.key === k)?.label || k);

          const parts = [];
          if (moodLabel) parts.push(`Mood: ${moodLabel}.`);
          if (symLabels.length > 0) parts.push(`Symptoms: ${symLabels.join(', ')}.`);
          if (parts.length > 0) {
            lines.push(`- ${dateLabel}: ${parts.join(' ')}`);
          }
        });
      }

      lines.push('');
      lines.push('Note: Dates and averages are estimates based on what you logged and are not medical advice.');

      const buffer = Buffer.from(lines.join('\n'), 'utf8');
      const filename = `cycle_history_${today}.txt`;
      await ctx.replyWithDocument(new InputFile(buffer, filename), {
        caption: `Your private cycle summary (${formatEnglishDateIST(today)}).`,
      });
      return;
    }

    // Partner Link Menu & Actions
    if (action === 'partner:menu') {
      await ctx.answerCallbackQuery();
      const profile = await getOrCreateCycleProfile(userId);
      return editPanel(ctx, await renderPartnerMenu(profile));
    }

    if (action === 'partner:invite') {
      cleanupExpiredInvites();
      const code = crypto.randomBytes(5).toString('hex');
      pendingPartnerInvites.set(code, {
        ownerId: String(userId),
        expiresAt: Date.now() + PARTNER_INVITE_TTL_MS,
      });
      const botUsername = ctx.me?.username || 'Kaelg_Bot';
      const inviteUrl = `https://t.me/${botUsername}?start=cyclelink_${code}`;
      await ctx.answerCallbackQuery({ text: 'Invite link generated.' });
      await ctx.reply(
        [
          '<b>Partner Invite Link</b>',
          '─────────────────────────────',
          `Share this link with your partner:\n<code>${inviteUrl}</code>`,
          '',
          '<i>It expires in 15 minutes and can only be used once.</i>',
        ].join('\n'),
        { parse_mode: 'HTML', link_preview_options: { is_disabled: true }, disable_web_page_preview: true }
      );
      return;
    }

    if (action === 'partner:toggle') {
      const current = await getOrCreateCycleProfile(userId);
      if (!current.partner_id) {
        return ctx.answerCallbackQuery({ text: 'No partner is currently linked.', show_alert: true });
      }
      const updated = await updateCycleProfile(userId, {
        partner_alerts_enabled: current.partner_alerts_enabled ? 0 : 1,
      });
      scheduleDebouncedBackup(bot);
      await ctx.answerCallbackQuery({
        text: updated.partner_alerts_enabled ? 'Partner alerts turned On.' : 'Partner alerts turned Off.',
      });
      return editPanel(ctx, await renderPartnerMenu(updated));
    }

    if (action === 'partner:unlink') {
      const current = await getOrCreateCycleProfile(userId);
      const oldPartnerId = current.partner_id;
      const updated = await unlinkCyclePartner(userId);
      scheduleDebouncedBackup(bot);
      await ctx.answerCallbackQuery({ text: 'Partner unlinked.' });

      if (oldPartnerId) {
        await bot.api.sendMessage(Number(oldPartnerId), 'Your partner link for cycle heads-up reminders has been unlinked.').catch(() => {});
      }
      return editPanel(ctx, await renderPartnerMenu(updated));
    }

    if (action.startsWith('partner:accept:')) {
      cleanupExpiredInvites();
      const code = action.slice('partner:accept:'.length);
      const invite = pendingPartnerInvites.get(code);
      if (!invite || Date.now() > invite.expiresAt) {
        pendingPartnerInvites.delete(code);
        await ctx.answerCallbackQuery({ text: 'Invite expired or already used.', show_alert: true });
        return ctx.editMessageText('This invite link has expired or was already used.').catch(() => {});
      }
      if (String(userId) === String(invite.ownerId)) {
        return ctx.answerCallbackQuery({ text: 'You cannot link yourself.', show_alert: true });
      }

      // Single-use consumption
      pendingPartnerInvites.delete(code);
      await linkCyclePartner(invite.ownerId, String(userId));
      scheduleDebouncedBackup(bot);

      await ctx.answerCallbackQuery({ text: 'Partner link accepted.' });
      await ctx.editMessageText(
        'You are now linked for gentle heads-up reminders in DM. You will never see private logs or history.',
        {
          reply_markup: new InlineKeyboard().text('🔌 Unlink Anytime', `cycle:partner:partner_unlink:${invite.ownerId}`),
        }
      ).catch(() => {});

      await bot.api.sendMessage(
        Number(invite.ownerId),
        'Your partner accepted the invite link! Heads-up reminders are now enabled. You can manage or unlink anytime in /cycle.'
      ).catch(() => {});
      return;
    }

    if (action.startsWith('partner:decline:')) {
      const code = action.slice('partner:decline:'.length);
      pendingPartnerInvites.delete(code);
      await ctx.answerCallbackQuery({ text: 'Declined.' });
      return ctx.editMessageText('Link request declined.').catch(() => {});
    }

    if (action.startsWith('partner:partner_unlink:')) {
      const ownerId = action.slice('partner:partner_unlink:'.length);
      const ownerProfile = await getOrCreateCycleProfile(ownerId);
      if (!ownerProfile.partner_id || String(ownerProfile.partner_id) !== String(userId)) {
        await ctx.answerCallbackQuery({ text: 'This link is no longer active.', show_alert: true });
        return ctx.editMessageText('This partner link is no longer active.').catch(() => {});
      }

      await unlinkCyclePartner(ownerId);
      scheduleDebouncedBackup(bot);
      await ctx.answerCallbackQuery({ text: 'Unlinked.' });
      await ctx.editMessageText('You have unlinked from cycle heads-up reminders.').catch(() => {});
      await bot.api.sendMessage(
        Number(ownerId),
        'Your linked partner has unlinked from cycle heads-up reminders.'
      ).catch(() => {});
      return;
    }

    await ctx.answerCallbackQuery();
  });

  bot.use(cycleComposer);
}

async function editPanel(ctx, view) {
  await ctx.editMessageText(view.text, {
    parse_mode: 'HTML',
    reply_markup: view.keyboard,
  }).catch((err) => {
    if (!err.message?.includes('message is not modified')) {
      console.warn('[cycleTracker] Failed to edit message:', err.message);
    }
  });
}

// ----------------- IST Reminder Scheduler -----------------

let cycleReminderInterval = null;

function currentTimeHHMM_IST(date = new Date()) {
  const raw = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
  return raw.startsWith('24:') ? `00:${raw.slice(3)}` : raw;
}

export function startCycleReminderScheduler(bot) {
  if (cycleReminderInterval) {
    clearInterval(cycleReminderInterval);
  }

  const runTick = async () => {
    try {
      const now = new Date();
      const today = todayIST(now);
      const currentHHMM = currentTimeHHMM_IST(now);

      const users = await getUsersWithCycleRemindersEnabled();
      for (const user of users) {
        try {
          // 1. Skip if already sent today
          if (user.last_reminder_date === today) continue;

          // 2. Skip if not matching configured IST time
          const targetTime = user.reminder_time || '09:00';
          if (currentHHMM !== targetTime) continue;

          // 3. Load recent logs; skip if none
          const logs = await getRecentCycleLogs(user.user_id, 6);
          if (!logs || logs.length === 0) continue;

          // 4. Skip if user currently has an active period
          if (logs.some((l) => !l.end_date)) continue;

          // 5. Evaluate prediction
          const summary = computeCycleSummary(user, logs);
          if (!summary.hasData) continue;

          const daysBefore = Number(user.reminder_days_before ?? 2);
          let messageText = null;

          if (summary.daysUntilNext === daysBefore) {
            const formattedDate = formatEnglishDateIST(summary.nextPredictedStart);
            const dayWord = daysBefore === 1 ? 'day' : 'days';
            messageText = `Friendly reminder: your next period is estimated to start in about ${daysBefore} ${dayWord}, around ${formattedDate}. Use /cycle anytime to log or check details.`;
          } else if (summary.daysUntilNext === -2) {
            messageText = 'Quick check-in: your period is about 2 days past the estimated date. If it started, you can log it in /cycle.';
          }

          if (!messageText) continue;

          await bot.api.sendMessage(Number(user.user_id), messageText);
          await markCycleReminderSent(user.user_id, today);
        } catch (err) {
          console.warn(`[cycleReminder] Failed for user ${user.user_id}:`, err.message);
        }
      }

      // Partner heads-up reminders (independent of personal reminder toggle)
      const partnerProfiles = await getPartnerLinkedProfiles();
      for (const row of partnerProfiles) {
        try {
          if (!row.partner_id) continue;
          if (row.last_partner_reminder_date === today) continue;

          const targetTime = row.reminder_time || '09:00';
          if (currentHHMM !== targetTime) continue;

          const logs = await getRecentCycleLogs(row.user_id, 6);
          if (!logs || logs.length === 0) continue;
          if (logs.some((l) => !l.end_date)) continue;

          const summary = computeCycleSummary(row, logs);
          if (!summary.hasData) continue;

          const daysBefore = Number(row.reminder_days_before ?? 2);
          if (summary.daysUntilNext !== daysBefore) continue;

          const formattedDate = formatEnglishDateIST(summary.nextPredictedStart);
          const dayWord = daysBefore === 1 ? 'day' : 'days';
          const partnerMsg = `Heads up: expected in about ${daysBefore} ${dayWord} (around ${formattedDate}). Might be a good time to check in or keep some favorite snacks handy.`;

          await bot.api.sendMessage(Number(row.partner_id), partnerMsg, {
            reply_markup: new InlineKeyboard().text(
              '🔌 Stop Alerts / Unlink',
              `cycle:partner:partner_unlink:${row.user_id}`
            ),
          });
          await markPartnerReminderSent(row.user_id, today);
        } catch (err) {
          console.warn(`[cyclePartnerReminder] Failed for owner ${row.user_id}:`, err.message);
        }
      }
    } catch (err) {
      console.error('[cycleReminder] Scheduler tick error:', err.message);
    }
  };

  cycleReminderInterval = setInterval(runTick, 60 * 1000);
  console.log('[cycleReminder] IST cycle reminder scheduler started (60s interval).');
}
