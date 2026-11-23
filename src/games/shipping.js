import { Composer } from 'grammy';
import {
  getDailyCouple,
  recordDailyCouple,
  getShippingCandidates,
  getRecentShippingPairs,
  getShippingHistory,
  getUserShippingStats,
  getTimeUntilMidnight,
} from '../db.js';

export const shippingComposer = new Composer();

// In-memory anti-spam debounce (3s per chat)
const shippingCooldowns = new Map();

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

function getShipTitle(percent) {
  if (percent >= 90) return 'Soulmates ❤️';
  if (percent >= 75) return 'Made for Each Other 💞';
  if (percent >= 50) return "There's a Spark ✨";
  if (percent >= 25) return 'Just Friends... For Now 😉';
  return 'Zero Chemistry ⚡';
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
 * Command 1: /couple (Group chats only) — Locked Couple of the Day
 */
shippingComposer.command('couple', async (ctx) => {
  if (ctx.chat?.type === 'private') {
    return ctx.reply('Sorry, this command is only for chats.');
  }

  const chatId = String(ctx.chat.id);
  const { hours, minutes, todayKey } = getTimeUntilMidnight();

  // 1. Check if today's Couple of the Day is already locked in Turso
  const lockedCouple = await getDailyCouple(chatId, todayKey);
  if (lockedCouple) {
    const timeLeftStr = formatRemainingTime(hours, minutes);
    const u1Display = userMentionLink(lockedCouple.user1Id, lockedCouple.user1Name);
    const u2Display = userMentionLink(lockedCouple.user2Id, lockedCouple.user2Name);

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

  // 2. Roll a new Couple of the Day
  const rawCandidates = await getShippingCandidates(chatId);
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

  // Anti-repeat pair guard: inspect recent shipped pairs in this chat
  const recentPairs = await getRecentShippingPairs(chatId, 5);

  const forbiddenCount =
    candidates.length >= 4
      ? Math.min(3, recentPairs.length)
      : candidates.length === 3
      ? Math.min(1, recentPairs.length)
      : 0;
  const forbiddenRecent = recentPairs.slice(0, forbiddenCount);

  const isPairForbidden = (id1, id2) => {
    const s1 = String(id1);
    const s2 = String(id2);
    return forbiddenRecent.some((r) => {
      const r1 = String(r.user1Id);
      const r2 = String(r.user2Id);
      return (s1 === r1 && s2 === r2) || (s1 === r2 && s2 === r1);
    });
  };

  // Find first eligible non-forbidden pair from the shuffled candidates
  let selectedPair = null;
  for (let i = 0; i < candidates.length; i++) {
    for (let j = i + 1; j < candidates.length; j++) {
      const p1 = candidates[i];
      const p2 = candidates[j];
      if (String(p1.userId) === String(p2.userId)) continue;
      if (!isPairForbidden(p1.userId, p2.userId)) {
        selectedPair = [p1, p2];
        break;
      }
    }
    if (selectedPair) break;
  }

  // Safe fallback if all permutations are forbidden: pick first distinct pair
  if (!selectedPair) {
    for (let i = 0; i < candidates.length; i++) {
      for (let j = i + 1; j < candidates.length; j++) {
        if (String(candidates[i].userId) !== String(candidates[j].userId)) {
          selectedPair = [candidates[i], candidates[j]];
          break;
        }
      }
      if (selectedPair) break;
    }
  }

  // Hard safety assertion: prevent self-pairing
  if (!selectedPair || String(selectedPair[0].userId) === String(selectedPair[1].userId)) {
    console.error(`[Shipping] Self-shipping or empty pair guard triggered for chat ${chatId}`);
    return ctx.reply('Not enough active members yet to choose a pair.');
  }

  // 50% coin flip to eliminate positional ordering bias (c1 vs c2)
  if (Math.random() < 0.5) {
    selectedPair = [selectedPair[1], selectedPair[0]];
  }

  const [c1, c2] = selectedPair;

  const u1Name = c1.firstName || (c1.username ? `@${c1.username}` : 'Member');
  const u2Name = c2.firstName || (c2.username ? `@${c2.username}` : 'Member');

  await recordDailyCouple(chatId, todayKey, { userId: c1.userId, name: u1Name }, { userId: c2.userId, name: u2Name });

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
 * Command 2: /shipping (Group chats only) — Unlimited Random Ship (Excludes Today's Locked Couple)
 */
shippingComposer.command('shipping', async (ctx) => {
  if (ctx.chat?.type === 'private') {
    return ctx.reply('Sorry, this command is only for chats.');
  }

  const chatId = String(ctx.chat.id);

  // Anti-spam flood protection (3 seconds per group)
  const now = Date.now();
  const lastRun = shippingCooldowns.get(chatId) || 0;
  if (now - lastRun < 3000) {
    return;
  }
  shippingCooldowns.set(chatId, now);

  const { todayKey } = getTimeUntilMidnight();
  const lockedCouple = await getDailyCouple(chatId, todayKey);

  const rawCandidates = await getShippingCandidates(chatId);
  const uniqueMap = new Map();
  for (const c of rawCandidates || []) {
    const uid = String(c.userId || c.user_id);
    if (!uid || uid === 'undefined' || uid === 'null' || uid === '0') continue;
    if (!uniqueMap.has(uid)) {
      uniqueMap.set(uid, c);
    }
  }
  let candidates = Array.from(uniqueMap.values());

  // Strictly exclude BOTH members of today's locked Couple of the Day
  if (lockedCouple) {
    const l1 = String(lockedCouple.user1Id);
    const l2 = String(lockedCouple.user2Id);
    candidates = candidates.filter((m) => {
      const mid = String(m.userId);
      return mid !== l1 && mid !== l2;
    });
  }

  if (candidates.length < 2) {
    return ctx.reply("Not enough available members to ship right now (today's Couple of the Day is off-limits!).");
  }

  // Fisher-Yates shuffle
  for (let i = candidates.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
  }

  const c1 = candidates[0];
  const c2 = candidates[1];

  if (!c1 || !c2 || String(c1.userId) === String(c2.userId)) {
    return ctx.reply("Not enough available members to ship right now (today's Couple of the Day is off-limits!).");
  }

  const percentage = Math.floor(Math.random() * 101);
  const filled = Math.round(percentage / 10);
  const bar = '█'.repeat(filled) + '░'.repeat(10 - filled);
  const title = getShipTitle(percentage);

  const u1Name = c1.firstName || (c1.username ? `@${c1.username}` : 'Member');
  const u2Name = c2.firstName || (c2.username ? `@${c2.username}` : 'Member');
  const u1Display = userMentionLink(c1.userId, u1Name);
  const u2Display = userMentionLink(c2.userId, u2Name);

  const response = [
    '❤️ <b>Shipping Result:</b>',
    `${u1Display} + ${u2Display}`,
    '',
    `Compatibility: <b>${percentage}%</b> [${bar}]`,
    `<i>${title}</i>`,
  ].join('\n');

  await ctx.reply(response, {
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    disable_web_page_preview: true,
  });
});

/**
 * Command 3: /last (Group chats only)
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

