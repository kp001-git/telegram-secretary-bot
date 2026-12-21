import { Composer, InlineKeyboard } from 'grammy';
import {
  getDailyPollSettings,
  upsertDailyPollSettings,
  markDailyPollSent,
  getAllEnabledDailyPolls,
  saveDailyPollInstance,
  getDailyPollInstance,
  upsertUserMoodLog,
} from '../db.js';
import { ADMIN_ID, scheduleDebouncedBackup } from '../admin/backup.js';

export const dailyPollComposer = new Composer();

const POLL_QUESTION = 'Rate today';
const POLL_OPTIONS = [
  '+2 · amazing news',
  '+1 · great day',
  '0 · usual day',
  '-1 · bad day',
  '-2 · horrible news',
];
const OPTION_SCORES = [2, 1, 0, -1, -2];

let schedulerInterval = null;
let schedulerBotRef = null;
const sendingLocks = new Set();

/**
 * Compute current IST date (YYYY-MM-DD) and time (HH:MM) using Asia/Kolkata.
 */
export function getCurrentISTDateAndTime(date = new Date()) {
  const dateFmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const timeFmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  const istDate = dateFmt.format(date); // YYYY-MM-DD
  const rawTime = timeFmt.format(date); // HH:MM (24-hour)
  const istTime = rawTime.startsWith('24:') ? `00:${rawTime.slice(3)}` : rawTime;
  return { istDate, istTime };
}

/**
 * Format 24h HH:MM into readable 12-hour label (e.g. 21:00 -> 9:00 PM).
 */
function format12HourLabel(hhmm) {
  const [hStr, mStr] = String(hhmm || '21:00').split(':');
  let h = Number(hStr);
  const m = String(mStr || '00').padStart(2, '0');
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12;
  if (h === 0) h = 12;
  return `${h}:${m} ${ampm}`;
}

/**
 * Parse 24-hour ('21:00', '09:30') or 12-hour ('9pm', '9:30pm', '8:15 am') into 'HH:MM'.
 */
export function parseTimeTo24Hour(input) {
  if (!input) return null;
  const cleaned = String(input).trim().toLowerCase().replace(/\s+/g, '');

  const match12 = cleaned.match(/^(\d{1,2})(?::(\d{2}))?(am|pm)$/);
  if (match12) {
    let hour = Number(match12[1]);
    const min = match12[2] !== undefined ? Number(match12[2]) : 0;
    const period = match12[3];

    if (hour < 1 || hour > 12 || min < 0 || min > 59) return null;
    if (period === 'am') {
      if (hour === 12) hour = 0;
    } else {
      if (hour !== 12) hour += 12;
    }
    return `${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
  }

  const match24 = cleaned.match(/^(\d{1,2}):(\d{2})$/);
  if (match24) {
    const hour = Number(match24[1]);
    const min = Number(match24[2]);
    if (hour < 0 || hour > 23 || min < 0 || min > 59) return null;
    return `${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
  }

  return null;
}

/**
 * Verify whether the sender is a group admin/creator or global ADMIN_ID.
 */
async function isGroupAdmin(ctx) {
  const chatType = ctx.chat?.type;
  if (chatType !== 'group' && chatType !== 'supergroup') {
    return false;
  }

  const userId = ctx.from?.id;
  if (!userId) return false;
  if (Number(userId) === Number(ADMIN_ID)) return true;

  if (ctx.senderChat && ctx.senderChat.id === ctx.chat.id) {
    return true;
  }

  try {
    const member = await ctx.getChatMember(userId);
    return member.status === 'creator' || member.status === 'administrator';
  } catch (err) {
    console.warn(`[dailyPoll] getChatMember failed in ${ctx.chat.id}:`, err.message);
    return false;
  }
}

/**
 * Render the Daily Poll Settings HTML card and inline keyboard.
 */
function renderSettingsCard(settings) {
  const isEnabled = Boolean(settings.enabled);
  const statusText = isEnabled ? 'ON' : 'OFF';
  const dropTime = settings.drop_time || '21:00';
  const readable12 = format12HourLabel(dropTime);

  const text = [
    '<b>Daily Poll Settings</b>',
    `Status: <b>${statusText}</b>`,
    `Drop Time: <b>${dropTime} IST</b> (${readable12})`,
  ].join('\n');

  const keyboard = new InlineKeyboard()
    .text(isEnabled ? 'Turn OFF' : 'Turn ON', `dp_toggle:${settings.chat_id}`)
    .row()
    .text('09:00', `dp_time:${settings.chat_id}:09:00`)
    .text('18:00', `dp_time:${settings.chat_id}:18:00`)
    .text('21:00', `dp_time:${settings.chat_id}:21:00`)
    .text('22:00', `dp_time:${settings.chat_id}:22:00`)
    .text('23:00', `dp_time:${settings.chat_id}:23:00`)
    .row()
    .text('Send Now', `dp_now:${settings.chat_id}`);

  return { text, keyboard };
}

/**
 * Send the daily "Rate today" poll, pin silently, and mark today's IST date as sent.
 */
export async function sendDailyPoll(api, chatId) {
  const idStr = String(chatId);
  if (sendingLocks.has(idStr)) return null;
  sendingLocks.add(idStr);

  try {
    const { istDate } = getCurrentISTDateAndTime();
    const sent = await api.sendPoll(idStr, POLL_QUESTION, POLL_OPTIONS, {
      is_anonymous: false,
      allows_multiple_answers: false,
    });

    await api.pinChatMessage(idStr, sent.message_id, { disable_notification: true }).catch((err) => {
      console.warn(`[dailyPoll] Could not pin poll in ${idStr}:`, err.message);
    });

    await markDailyPollSent(idStr, istDate, sent.message_id);
    if (sent?.poll?.id) {
      await saveDailyPollInstance(sent.poll.id, idStr, istDate);
    }
    return sent;
  } finally {
    sendingLocks.delete(idStr);
  }
}

// ----------------- Commands -----------------

dailyPollComposer.command(['dailypoll', 'pollsettings'], async (ctx) => {
  if (ctx.chat?.type !== 'group' && ctx.chat?.type !== 'supergroup') {
    return ctx.reply('Daily poll settings are only available in group chats.');
  }

  const allowed = await isGroupAdmin(ctx);
  if (!allowed) {
    return ctx.reply('Only group admins can change daily poll settings.');
  }

  const settings = await getDailyPollSettings(ctx.chat.id);
  const { text, keyboard } = renderSettingsCard(settings);

  await ctx.reply(text, {
    parse_mode: 'HTML',
    reply_markup: keyboard,
  });
});

dailyPollComposer.command('polltoggle', async (ctx) => {
  if (ctx.chat?.type !== 'group' && ctx.chat?.type !== 'supergroup') {
    return ctx.reply('Daily poll settings are only available in group chats.');
  }

  const allowed = await isGroupAdmin(ctx);
  if (!allowed) {
    return ctx.reply('Only group admins can change daily poll settings.');
  }

  const current = await getDailyPollSettings(ctx.chat.id);
  const nextEnabled = current.enabled ? 0 : 1;
  const updated = await upsertDailyPollSettings(ctx.chat.id, { enabled: nextEnabled });

  await ctx.reply(
    `Daily poll is now <b>${updated.enabled ? 'ON' : 'OFF'}</b> (Drop time: <b>${updated.drop_time} IST</b>).`,
    { parse_mode: 'HTML' }
  );
});

dailyPollComposer.command('polltime', async (ctx) => {
  if (ctx.chat?.type !== 'group' && ctx.chat?.type !== 'supergroup') {
    return ctx.reply('Daily poll settings are only available in group chats.');
  }

  const allowed = await isGroupAdmin(ctx);
  if (!allowed) {
    return ctx.reply('Only group admins can change daily poll settings.');
  }

  const rawArg = (ctx.match || '').trim();
  const normalized = parseTimeTo24Hour(rawArg);
  if (!normalized) {
    return ctx.reply('Usage: /polltime <time> (e.g. /polltime 21:00 or /polltime 9:30pm)');
  }

  await upsertDailyPollSettings(ctx.chat.id, { drop_time: normalized });
  await ctx.reply(`Daily poll set to ${normalized} IST.`);
});

// ----------------- Inline Callbacks -----------------

dailyPollComposer.callbackQuery(/^dp_toggle:(.+)$/, async (ctx) => {
  const targetChatId = ctx.match[1];
  const allowed = await isGroupAdmin(ctx);
  if (!allowed) {
    return ctx.answerCallbackQuery({
      text: 'Only group admins can change daily poll settings.',
      show_alert: true,
    });
  }

  const current = await getDailyPollSettings(targetChatId);
  const updated = await upsertDailyPollSettings(targetChatId, { enabled: current.enabled ? 0 : 1 });
  const { text, keyboard } = renderSettingsCard(updated);

  await ctx.answerCallbackQuery({ text: `Daily poll turned ${updated.enabled ? 'ON' : 'OFF'}.` });
  await ctx.editMessageText(text, {
    parse_mode: 'HTML',
    reply_markup: keyboard,
  }).catch(() => {});
});

dailyPollComposer.callbackQuery(/^dp_time:(.+):(\d{2}:\d{2})$/, async (ctx) => {
  const targetChatId = ctx.match[1];
  const newTime = ctx.match[2];

  const allowed = await isGroupAdmin(ctx);
  if (!allowed) {
    return ctx.answerCallbackQuery({
      text: 'Only group admins can change daily poll settings.',
      show_alert: true,
    });
  }

  const updated = await upsertDailyPollSettings(targetChatId, { drop_time: newTime });
  const { text, keyboard } = renderSettingsCard(updated);

  await ctx.answerCallbackQuery({ text: `Daily poll set to ${newTime} IST.` });
  await ctx.editMessageText(text, {
    parse_mode: 'HTML',
    reply_markup: keyboard,
  }).catch(() => {});
});

dailyPollComposer.callbackQuery(/^dp_now:(.+)$/, async (ctx) => {
  const targetChatId = ctx.match[1];
  const allowed = await isGroupAdmin(ctx);
  if (!allowed) {
    return ctx.answerCallbackQuery({
      text: 'Only group admins can change daily poll settings.',
      show_alert: true,
    });
  }

  await ctx.answerCallbackQuery({ text: 'Sending daily poll...' });
  try {
    await sendDailyPoll(ctx.api, targetChatId);
  } catch (err) {
    console.error(`[dailyPoll] Manual send failed in ${targetChatId}:`, err.message);
    await ctx.reply(`Failed to send poll: ${err.message}`).catch(() => {});
  }
});

// ----------------- Poll Vote Capture (poll_answer) -----------------

dailyPollComposer.on('poll_answer', async (ctx, next) => {
  const pollAnswer = ctx.pollAnswer;
  if (!pollAnswer || !pollAnswer.poll_id || !pollAnswer.user?.id) {
    return next();
  }

  const instance = await getDailyPollInstance(pollAnswer.poll_id);
  if (!instance) {
    return next();
  }

  // Retracted vote (empty option_ids) -> ignore
  if (!Array.isArray(pollAnswer.option_ids) || pollAnswer.option_ids.length === 0) {
    return;
  }

  const optionIndex = Number(pollAnswer.option_ids[0]);
  const score = OPTION_SCORES[optionIndex];
  if (score === undefined) return;

  await upsertUserMoodLog(
    String(pollAnswer.user.id),
    instance.poll_date,
    instance.chat_id,
    score
  );

  if (schedulerBotRef) {
    scheduleDebouncedBackup(schedulerBotRef);
  }
});

// ----------------- IST Scheduler -----------------

export function startDailyPollScheduler(bot) {
  schedulerBotRef = bot;
  if (schedulerInterval) {
    clearInterval(schedulerInterval);
  }

  const runTick = async () => {
    try {
      const { istDate, istTime } = getCurrentISTDateAndTime();
      const rows = await getAllEnabledDailyPolls();

      for (const row of rows) {
        if (row.drop_time === istTime && row.last_sent_date !== istDate) {
          try {
            await sendDailyPoll(bot.api, row.chat_id);
            console.log(`[dailyPoll] Sent scheduled poll to ${row.chat_id} at ${istTime} IST (${istDate})`);
          } catch (err) {
            console.warn(`[dailyPoll] Failed scheduled poll for ${row.chat_id}:`, err.message);
          }
        }
      }
    } catch (err) {
      console.error('[dailyPoll] Scheduler tick error:', err.message);
    }
  };

  schedulerInterval = setInterval(runTick, 30_000);
  console.log('[dailyPoll] IST daily poll scheduler started (30s interval).');
}
