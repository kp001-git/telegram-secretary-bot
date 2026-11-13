import { Composer } from 'grammy';
import {
  getLatestShipRecord,
  getShippingCandidates,
  recordNewShip,
  getShippingHistory,
  getUserShippingStats,
  getTimeUntilMidnight,
} from '../db.js';

export const shippingComposer = new Composer();

function escapeHtml(text) {
  if (!text) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function userMentionLink(userId, name) {
  const safeName = escapeHtml(name || 'Member');
  if (!userId) return safeName;
  return `<a href="tg://user?id=${userId}">${safeName}</a>`;
}

function formatRemainingTime(hours, minutes) {
  return `${hours} hours ${minutes} minutes`;
}

function getIstDateKey(dateVal) {
  try {
    const d = new Date(dateVal);
    if (isNaN(d.getTime())) return String(dateVal).slice(0, 10);
    // Add IST offset (+5:30)
    const istTime = new Date(d.getTime() + (5 * 60 + 30) * 60 * 1000);
    return istTime.toISOString().slice(0, 10);
  } catch {
    return String(dateVal).slice(0, 10);
  }
}

function formatDate(dateVal) {
  try {
    const d = new Date(dateVal);
    if (isNaN(d.getTime())) return String(dateVal);
    // Format in IST
    const ist = new Date(d.getTime() + (5 * 60 + 30) * 60 * 1000);
    const day = String(ist.getUTCDate()).padStart(2, '0');
    const month = String(ist.getUTCMonth() + 1).padStart(2, '0');
    const year = ist.getUTCFullYear();
    return `${day}.${month}.${year}`;
  } catch {
    return String(dateVal);
  }
}

/**
 * Command 1: /shipping (Group chats only)
 */
shippingComposer.command('shipping', async (ctx) => {
  if (ctx.chat?.type === 'private') {
    return ctx.reply('Sorry, this command is only for chats.');
  }

  const chatId = String(ctx.chat.id);
  const latestShip = await getLatestShipRecord(chatId);
  const { hours, minutes, todayKey } = getTimeUntilMidnight();

  if (latestShip && latestShip.shippedAt) {
    const shippedDateKey = getIstDateKey(latestShip.shippedAt);

    // If couple already chosen on the current calendar day (resets at midnight IST)
    if (shippedDateKey === todayKey) {
      const timeLeftStr = formatRemainingTime(hours, minutes);
      const u1Display = userMentionLink(latestShip.user1Id, latestShip.user1Name);
      const u2Display = userMentionLink(latestShip.user2Id, latestShip.user2Name);

      const response = [
        'Couple of the day:',
        `${u1Display} + ${u2Display} - ❤️`,
        '',
        `New couple of the day may be chosen in ${timeLeftStr}`,
      ].join('\n');

      return ctx.reply(response, {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        disable_web_page_preview: true,
      });
    }
  }

  const rawCandidates = await getShippingCandidates(chatId);
  // Strict deduplication by String(userId)
  const uniqueMap = new Map();
  for (const c of rawCandidates || []) {
    const uid = String(c.userId || c.user_id);
    if (!uid || uid === 'undefined' || uid === 'null' || uid === '0') continue;
    if (!uniqueMap.has(uid)) {
      uniqueMap.set(uid, c);
    }
  }
  const candidates = Array.from(uniqueMap.values());

  if (candidates.length < 2) {
    return ctx.reply('Not enough active members yet to choose a pair.');
  }

  // Fisher-Yates shuffle to guarantee uniform random ordering
  for (let i = candidates.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
  }

  const c1 = candidates[0];
  const c2 = candidates[1];

  // Hard safety assertion: prevent self-pairing
  if (String(c1.userId) === String(c2.userId)) {
    console.error(`[Shipping] Self-shipping guard triggered for chat ${chatId}: user ${c1.userId}`);
    return ctx.reply('Not enough active members yet to choose a pair.');
  }

  const u1Name = c1.firstName || (c1.username ? `@${c1.username}` : 'Member');
  const u2Name = c2.firstName || (c2.username ? `@${c2.username}` : 'Member');

  await recordNewShip(chatId, { userId: c1.userId, name: u1Name }, { userId: c2.userId, name: u2Name });

  const u1Display = userMentionLink(c1.userId, u1Name);
  const u2Display = userMentionLink(c2.userId, u2Name);
  const timeLeftStr = formatRemainingTime(hours, minutes);

  const response = [
    'Couple of the day:',
    `${u1Display} + ${u2Display} - ❤️`,
    '',
    `New couple of the day may be chosen in ${timeLeftStr}`,
  ].join('\n');

  await ctx.reply(response, {
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    disable_web_page_preview: true,
  });
});

/**
 * Command 2: /last (Group chats only)
 */
shippingComposer.command('last', async (ctx) => {
  if (ctx.chat?.type === 'private') {
    return ctx.reply('Sorry, this command is only for chats.');
  }

  const chatId = String(ctx.chat.id);
  const history = await getShippingHistory(chatId, 10);

  if (!history || history.length === 0) {
    return ctx.reply('No previous couples recorded in this chat.');
  }

  const lines = history.map((item, idx) => {
    const dateStr = formatDate(item.shippedAt);
    const u1Link = userMentionLink(item.user1Id, item.user1Name);
    const u2Link = userMentionLink(item.user2Id, item.user2Name);
    return `${idx + 1}. ${u1Link} + ${u2Link} (${dateStr})`;
  });

  const response = [
    'Last chosen couples:',
    '',
    ...lines,
  ].join('\n');

  await ctx.reply(response, {
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    disable_web_page_preview: true,
  });
});

/**
 * Command 3: /mystats (DM or Group)
 */
shippingComposer.command('mystats', async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;

  const stats = await getUserShippingStats(userId);

  const response = [
    'Your stats:',
    `Total chats with bot — ${stats.totalChats}`,
    `You've been chosen ${stats.totalTimes} times in ${stats.totalChats} chats`,
  ].join('\n');

  await ctx.reply(response);
});

