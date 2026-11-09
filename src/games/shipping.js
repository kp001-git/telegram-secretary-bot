import { Composer } from 'grammy';
import {
  getLatestShipRecord,
  getShippingCandidates,
  recordNewShip,
  getShippingHistory,
  getUserShippingStats,
} from '../db.js';

export const shippingComposer = new Composer();

const COOLDOWN_MS = 24 * 60 * 60 * 1000;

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

function formatRemainingTime(ms) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${hours} hours ${minutes} minutes`;
  }
  return `${minutes} minutes ${seconds} seconds`;
}

function formatDate(dateVal) {
  try {
    const d = new Date(dateVal);
    if (isNaN(d.getTime())) return String(dateVal);
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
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

  if (latestShip && latestShip.shippedAt) {
    const shippedTime = new Date(latestShip.shippedAt).getTime();
    const elapsed = Date.now() - shippedTime;

    if (elapsed < COOLDOWN_MS) {
      const remainingMs = COOLDOWN_MS - elapsed;
      const timeLeftStr = formatRemainingTime(remainingMs);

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

  const candidates = await getShippingCandidates(chatId);
  if (!candidates || candidates.length < 2) {
    return ctx.reply('Not enough active members yet to choose a pair.');
  }

  // Shuffle and pick 2 distinct candidates
  const shuffled = [...candidates].sort(() => 0.5 - Math.random());
  const c1 = shuffled[0];
  const c2 = shuffled[1];

  const u1Name = c1.firstName || (c1.username ? `@${c1.username}` : 'Member');
  const u2Name = c2.firstName || (c2.username ? `@${c2.username}` : 'Member');

  await recordNewShip(chatId, { userId: c1.userId, name: u1Name }, { userId: c2.userId, name: u2Name });

  const u1Display = userMentionLink(c1.userId, u1Name);
  const u2Display = userMentionLink(c2.userId, u2Name);

  const response = [
    'Couple of the day:',
    `${u1Display} + ${u2Display} - ❤️`,
    '',
    'New couple of the day may be chosen in 24 hours 0 minutes',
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

