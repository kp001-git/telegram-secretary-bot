import { Composer } from 'grammy';
import {
  getLatestShipRecord,
  getShippingCandidates,
  getRecentShippingPairs,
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

  // Anti-repeat pair guard: inspect recent shipped pairs in this chat
  const recentPairs = await getRecentShippingPairs(chatId, 5);

  // Determine how many recent pairs to strictly exclude:
  // - If >= 4 candidates: exclude pairs shipped in the last 3 rolls
  // - If 3 candidates: exclude pair shipped in the immediate last roll
  // - If 2 candidates: only 1 possible pair exists, so no exclusion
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

