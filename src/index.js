import http from 'http';
import { Bot, InlineKeyboard } from 'grammy';
import { config } from './config.js';
import {
  saveMessage,
  getChatHistory,
  clearChatHistory,
  trackActiveChat,
  getUserEconomy,
  getEconomyLeaderboard,
  deductBits,
  addBits,
  findUserEconomy,
  transferBitsAtomic,
  claimDailyReward,
} from './db.js';
import { generateResponse, botMetrics } from './llm.js';
import { keynesComposer, dropHourlyGames, restoreActiveGamesOnStartup } from './games/keynes.js';
import { quizComposer } from './games/quiz.js';
import { wordSeekComposer, handleWordSeekGuess } from './games/wordseek.js';
import {
  undercoverComposer,
  handleUndercoverJoin,
  handleUndercoverTurnMessage,
  handleUndercoverImposterGuess,
} from './games/undercover.js';

if (!config.telegramToken || !config.groqApiKey) {
  console.error('Error: Missing TELEGRAM_BOT_TOKEN or GROQ_API_KEY in environment.');
  process.exit(1);
}

const bot = new Bot(config.telegramToken);

// Track muted chats: string(chatId) -> muteExpiryTimestamp (ms)
const mutedChats = new Map();

// Cache Telegram Business connection owner IDs: connectionId -> ownerUserId
const businessOwnerCache = new Map();

/**
 * Check whether a chat currently has an active mute timer.
 */
function isChatMuted(chatId) {
  const idStr = String(chatId);
  const expiry = mutedChats.get(idStr);
  if (!expiry) return false;
  if (Date.now() > expiry) {
    mutedChats.delete(idStr);
    return false;
  }
  return true;
}

/**
 * Extract chatId across regular messages, business messages, and context shortcuts.
 */
function getChatId(ctx) {
  return ctx.chat?.id || ctx.message?.chat?.id || ctx.businessMessage?.chat?.id;
}

/**
 * Format uptime seconds into human-readable hours, minutes, and seconds.
 */
function formatUptime(uptimeSeconds) {
  const total = Math.floor(uptimeSeconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return `${hours}h ${minutes}m ${seconds}s`;
}

/**
 * Split text into safe chunks under Telegram's 4096-char ceiling.
 * Naturally breaks along line breaks or word spaces.
 */
export function splitMessage(text, maxLength = 4000) {
  if (!text) return [];
  if (text.length <= maxLength) return [text];

  const chunks = [];
  let remaining = text;

  while (remaining.length > 0) {
    if (remaining.length <= maxLength) {
      chunks.push(remaining);
      break;
    }

    // Attempt to break at the nearest natural line break within maxLength
    let sliceIndex = remaining.lastIndexOf('\n', maxLength);

    // Fall back to nearest word space if no line break or if line break is too early (< 70%)
    if (sliceIndex === -1 || sliceIndex < maxLength * 0.7) {
      sliceIndex = remaining.lastIndexOf(' ', maxLength);
    }

    // Hard split at maxLength if no convenient boundary exists
    if (sliceIndex === -1 || sliceIndex < maxLength * 0.3) {
      sliceIndex = maxLength;
    }

    const chunk = remaining.slice(0, sliceIndex).trim();
    if (chunk) {
      chunks.push(chunk);
    }

    const nextIndex =
      sliceIndex < remaining.length && (remaining[sliceIndex] === '\n' || remaining[sliceIndex] === ' ')
        ? sliceIndex + 1
        : sliceIndex;

    remaining = remaining.slice(nextIndex).trim();
  }

  return chunks;
}

/**
 * Unified reply sender supporting standard messages and Telegram Business messages.
 */
async function sendReply(ctx, text, options = {}) {
  const message = ctx.message || ctx.businessMessage;
  const chatId = getChatId(ctx);
  if (!chatId) return;

  const replyOptions = { ...options };

  if (ctx.businessMessage?.business_connection_id) {
    replyOptions.business_connection_id = ctx.businessMessage.business_connection_id;
  }

  if (message?.message_id && !replyOptions.reply_parameters) {
    replyOptions.reply_parameters = { message_id: message.message_id };
  }

  try {
    return await ctx.api.sendMessage(chatId, text, replyOptions);
  } catch (err) {
    // If parse_mode or reply_parameters failed, fallback to plain text message
    const fallbackOptions = {};
    if (replyOptions.business_connection_id) {
      fallbackOptions.business_connection_id = replyOptions.business_connection_id;
    }
    return await ctx.api.sendMessage(chatId, text, fallbackOptions);
  }
}

/**
 * Robust administrator verification helper.
 * - Private chats: allows the message sender.
 * - Group/supergroup chats: verifies the sender is an administrator or creator.
 */
async function isAdmin(ctx) {
  const chat = ctx.chat;
  if (!chat) return false;

  if (chat.type === 'private') {
    return true;
  }

  if (chat.type === 'group' || chat.type === 'supergroup') {
    // Check if message was posted anonymously as the group/channel itself
    if (ctx.senderChat && ctx.senderChat.id === chat.id) {
      return true;
    }

    const userId = ctx.from?.id;
    if (!userId) return false;

    try {
      const member = await ctx.getChatMember(userId);
      return member.status === 'creator' || member.status === 'administrator';
    } catch (err) {
      console.error(`Admin check failed in chat ${chat.id} for user ${userId}:`, err.message);
      return false;
    }
  }

  return false;
}

/**
 * Higher-order wrapper to enforce admin authorization on commands in groups.
 */
function createAdminCommandHandler(handler) {
  return async (ctx) => {
    const authorized = await isAdmin(ctx);
    if (!authorized) {
      await sendReply(ctx, '⚠️ Only chat administrators can use this command.');
      return;
    }
    await handler(ctx);
  };
}

// ----------------- Public Informational Commands -----------------

async function executeStart(ctx) {
  const text = (ctx.message?.text || '').trim();
  const parts = text.split(/\s+/);
  const startPayload = parts.length > 1 ? parts[1].trim() : '';

  // Intercept Undercover deep-link joins: /start uc_join_<chatId>
  if (startPayload.startsWith('uc_join_')) {
    const targetChatId = startPayload.slice('uc_join_'.length).trim();
    if (targetChatId) {
      await handleUndercoverJoin(ctx, targetChatId);
      return;
    }
  }

  const startText = [
    '👋 *Hey, I\'m Kael.*',
    'A 22-year-old observer of internet chaos and your personal AI companion.',
    'I track real-time facts, analyze dark mysteries, and chat casually without the corporate fluff.',
    '',
    '👨‍💻 *Developer:* @souldumpp',
    '💬 *For queries, custom bots, or collaborations:* DM @souldumpp',
    '',
    'Type /help to view all available commands and features.',
  ].join('\n');

  await sendReply(ctx, startText, { parse_mode: 'Markdown' });
}

async function executeAbout(ctx) {
  const aboutText = [
    '🤖 *About Kael*',
    '━━━━━━━━━━━━━━━━━━━━',
    'Kael is an internet-native AI companion and secretary powered by Groq high-speed inference (`openai/gpt-oss-120b`), Tavily real-time web search, and SQLite persistent conversation memory.',
    '',
    '🧠 *Personality:* Witty, nonchalant, analytical, and deeply inquisitive.',
    '🌐 *Capabilities:* Real-time facts, crime/history deep dives, group chat assistance, and Telegram Business integration.',
    '',
    '━━━━━━━━━━━━━━━━━━━━',
    '👨‍💻 *Developer & Creator:* @souldumpp',
    '📩 *Inquiries, Custom AI Bots & Support:* Contact @souldumpp',
  ].join('\n');

  await sendReply(ctx, aboutText, { parse_mode: 'Markdown' });
}

async function executeHelp(ctx) {
  const helpText = [
    '📖 *Kael Help & Command Menu*',
    '━━━━━━━━━━━━━━━━━━━━',
    '*General Commands:*',
    '• /start — Overview and welcome intro',
    '• /about — Learn more about Kael & tech stack',
    '• /help — Display this command manual',
    '• /status — Live system health (Groq latency, memory, uptime)',
    '',
    '*Chat Controls (Admin in Groups):*',
    '• /mute — Temporarily pause auto-responses for 30m',
    '• /unmute — Resume auto-responses immediately',
    '• /toggle — Toggle 1-hour auto-response mute on/off',
    '• /clear — Wipe conversational memory for this chat',
    '',
    '*Mini-Games:*',
    '• /johnmay — Keynesian Beauty Contest (0–100)',
    '• /johnmayleaderboard — Beauty contest leaderboard',
    '• /quiz — Competitive 3-round trivia quiz arena',
    '• /quizleaderboard — Quiz arena rankings',
    '',
    '*Bits Economy (⌬):*',
    '• /bits or /balance — View your Bits wallet & rank',
    '• /rich or /topbits — Wealth ranking of top players',
    '',
    '━━━━━━━━━━━━━━━━━━━━',
    '👨‍💻 *Developer:* @souldumpp',
    '💬 *Need a custom Telegram bot or have questions?* DM @souldumpp',
  ].join('\n');

  await sendReply(ctx, helpText, { parse_mode: 'Markdown' });
}

// ----------------- Admin Management Commands -----------------

async function executeStatus(ctx) {
  const uptimeStr = formatUptime(process.uptime());
  const heapUsedMb = (process.memoryUsage().heapUsed / 1024 / 1024).toFixed(2);

  const statusCard = [
    '📊 *Kael System Diagnostics*',
    '━━━━━━━━━━━━━━━━━━━━',
    `⏱️ *Uptime:* ${uptimeStr}`,
    `🤖 *Groq Model:* \`${config.modelName || 'openai/gpt-oss-120b'}\``,
    `📡 *Last Groq Latency:* ${botMetrics.lastGroqLatencyMs}ms`,
    `🧠 *Total LLM Calls:* ${botMetrics.totalLLMCalls}`,
    `🔍 *Tavily Searches:* ${botMetrics.tavilySearchCount}`,
    `💾 *Memory (Heap Used):* ${heapUsedMb} MB`,
    '━━━━━━━━━━━━━━━━━━━━',
    '👨‍💻 *Developer:* @souldumpp (Contact for bot inquiries)',
  ].join('\n');

  await sendReply(ctx, statusCard, { parse_mode: 'Markdown' });
}

async function executeMute(ctx) {
  const chatId = String(getChatId(ctx));
  mutedChats.set(chatId, Date.now() + 30 * 60 * 1000);
  await sendReply(ctx, '🔇 Kael auto-responses paused for 30 minutes in this chat.');
}

async function executeUnmute(ctx) {
  const chatId = String(getChatId(ctx));
  mutedChats.delete(chatId);
  await sendReply(ctx, '🔊 Kael auto-responses resumed.');
}

async function executeToggle(ctx) {
  const chatId = String(getChatId(ctx));
  if (isChatMuted(chatId)) {
    mutedChats.delete(chatId);
    await sendReply(ctx, '🔊 Kael auto-responses resumed.');
  } else {
    mutedChats.set(chatId, Date.now() + 60 * 60 * 1000);
    await sendReply(ctx, '🔇 Kael auto-responses paused for 60 minutes in this chat.');
  }
}

async function executeClear(ctx) {
  const chatId = String(getChatId(ctx));
  await clearChatHistory(chatId);
  await sendReply(ctx, '🧹 Conversational context cleared for this chat.');
}

// ----------------- Economy Commands (Bits ⌬) -----------------

async function executeBits(ctx) {
  const text = (ctx.message?.text || '').trim();
  const parts = text.split(/\s+/);

  let targetUserId = ctx.from?.id;
  let targetFullName = [ctx.from?.first_name, ctx.from?.last_name].filter(Boolean).join(' ') || ctx.from?.first_name || 'Player';
  let isCheckingOther = false;

  // Case 1: Check bits of replied-to user
  if (ctx.message?.reply_to_message?.from) {
    const repliedUser = ctx.message.reply_to_message.from;
    targetUserId = repliedUser.id;
    targetFullName = [repliedUser.first_name, repliedUser.last_name].filter(Boolean).join(' ') || repliedUser.first_name || 'Player';
    isCheckingOther = targetUserId !== ctx.from?.id;
  }
  // Case 2: Check bits of mentioned user (e.g. /balance @username or /bits @username)
  else if (parts.length > 1) {
    const candidate = parts[1].trim();
    const found = await findUserEconomy(candidate);
    if (found) {
      targetUserId = found.userId;
      targetFullName = found.fullName || (found.username ? `@${found.username}` : 'Player');
      isCheckingOther = targetUserId !== ctx.from?.id;
    } else {
      await sendReply(
        ctx,
        `⚠️ <b>User not found:</b> Could not find recorded Bits for <code>${candidate}</code>. They might have never played a game yet.`,
        { parse_mode: 'HTML' }
      );
      return;
    }
  }

  if (!targetUserId) return;

  const eco = await getUserEconomy(targetUserId);

  const walletCard = [
    '<blockquote>',
    `🪙 <b>KAEL WALLET${isCheckingOther ? ' • INSPECT' : ''}</b>`,
    `Player: <b>${targetFullName}</b>`,
    `Balance: <b>${eco.bits} ⌬ Bits</b>`,
    `All-time Earned: ${eco.totalEarned} ⌬`,
    eco.rank ? `Global Rank: #${eco.rank}` : '',
    '</blockquote>',
    '',
    'dev: <a href="https://t.me/souldumpp">Soul</a>',
  ].filter(Boolean).join('\n');

  await sendReply(ctx, walletCard, {
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    disable_web_page_preview: true,
  });
}

/**
 * Transfer Bits between users: /give <amount> (in reply to target user, or /give @username <amount>)
 */
async function executeGive(ctx) {
  const senderId = ctx.from?.id;
  if (!senderId) return;

  const text = (ctx.message?.text || '').trim();
  const parts = text.split(/\s+/);

  let targetUserId = null;
  let targetName = null;
  let targetUsername = null;
  let amount = 0;

  // Pattern A: Replying to someone's message -> /give 50
  if (ctx.message?.reply_to_message?.from) {
    const target = ctx.message.reply_to_message.from;
    targetUserId = target.id;
    targetName = [target.first_name, target.last_name].filter(Boolean).join(' ') || target.first_name || 'Player';
    targetUsername = target.username || '';

    if (parts.length > 1) {
      amount = parseInt(parts[1], 10);
    }
  }
  // Pattern B: Specifying username and amount -> /give @username 50 or /give 50 @username
  else if (parts.length >= 3) {
    let candidateUser = null;
    let candidateAmt = null;

    if (parts[1].startsWith('@') || isNaN(parseInt(parts[1], 10))) {
      candidateUser = parts[1];
      candidateAmt = parseInt(parts[2], 10);
    } else {
      candidateAmt = parseInt(parts[1], 10);
      candidateUser = parts[2];
    }

    amount = candidateAmt;
    const found = await findUserEconomy(candidateUser);
    if (found) {
      targetUserId = found.userId;
      targetName = found.fullName || (found.username ? `@${found.username}` : 'Player');
      targetUsername = found.username || '';
    } else {
      await sendReply(
        ctx,
        `⚠️ <b>User not found:</b> Could not find a registered player with handle <code>${candidateUser}</code>.`,
        { parse_mode: 'HTML' }
      );
      return;
    }
  } else {
    await sendReply(
      ctx,
      '✦ <b>TRANSFER BITS (⌬)</b>\n<blockquote>💡 <b>Usage:</b>\n• Reply to a user\'s message: <code>/give 50</code>\n• Or mention their handle: <code>/give @username 50</code></blockquote>',
      { parse_mode: 'HTML' }
    );
    return;
  }

  // Validate amount strictly
  if (isNaN(amount) || !Number.isInteger(amount) || amount <= 0) {
    await sendReply(ctx, '⚠️ Please provide a valid positive integer amount of Bits to give. (e.g. <code>/give 50</code>)', { parse_mode: 'HTML' });
    return;
  }

  // Prevent self-transfer
  if (String(senderId) === String(targetUserId)) {
    await sendReply(ctx, '⚠️ You cannot give Bits to yourself!', { parse_mode: 'HTML' });
    return;
  }

  // Execute atomic transfer (deduct with inline balance guard + credit)
  const result = await transferBitsAtomic({
    fromUserId: senderId,
    toUserId: targetUserId,
    toUsername: targetUsername,
    toFullName: targetName,
    amount,
  });

  if (!result.success) {
    if (result.reason === 'INSUFFICIENT_FUNDS') {
      const senderEco = await getUserEconomy(senderId);
      await sendReply(
        ctx,
        `⚠️ <b>Insufficient Bits!</b>\nYou have <b>${senderEco.bits} ⌬</b>, but tried to send <b>${amount} ⌬</b>.`,
        { parse_mode: 'HTML' }
      );
    } else {
      await sendReply(ctx, '⚠️ Transfer failed: Could not complete transaction. Please try again.', { parse_mode: 'HTML' });
    }
    return;
  }

  const senderName = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' ') || ctx.from.first_name || 'Player';

  const transferCard = [
    '<blockquote>',
    '💸 <b>BITS TRANSFER SUCCESSFUL</b>',
    `From: <b>${senderName}</b>`,
    `To: <b>${targetName}</b>`,
    `Amount: <b>+${amount} ⌬ Bits</b>`,
    '</blockquote>',
    '',
    'dev: <a href="https://t.me/souldumpp">Soul</a>',
  ].join('\n');

  await sendReply(ctx, transferCard, {
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    disable_web_page_preview: true,
  });
}

function buildEconomyLeaderboardKeyboard(chatId, activeView = 'group') {
  const isGroup = activeView === 'group';
  const targetId = chatId || 'global';
  return new InlineKeyboard()
    .text(isGroup ? '• 👥 Group •' : '👥 Group', `bits_lb:group:${targetId}`)
    .text(!isGroup ? '• 🌍 World •' : '🌍 World', `bits_lb:world:${targetId}`);
}

async function renderEconomyLeaderboardCard(chatId, viewMode = 'group') {
  const isGroup = viewMode === 'group' && chatId && chatId !== 'global';
  const rows = await getEconomyLeaderboard(10, isGroup ? chatId : null);

  const scopeLabel = isGroup ? 'GROUP' : 'WORLD';
  const keyboard = buildEconomyLeaderboardKeyboard(chatId, viewMode);

  if (!rows || rows.length === 0) {
    const emptyCard = [
      '<blockquote>',
      `🏆 <b>KAEL WEALTH RANKING — ${scopeLabel}</b>`,
      '━━━━━━━━━━━━━━━━━━━━━',
      `No recorded player wealth in this ${isGroup ? 'group' : 'board'} yet. Play /johnmay or /quiz to earn!`,
      '━━━━━━━━━━━━━━━━━━━━━',
      '</blockquote>',
      '',
      '<i>Switch views with the buttons below.</i>',
      '',
      'dev: <a href="https://t.me/souldumpp">Soul</a>',
    ].join('\n');

    return { text: emptyCard, keyboard };
  }

  const medals = ['🥇', '🥈', '🥉'];
  const lines = rows.map((r, idx) => {
    const medal = medals[idx] || `${idx + 1}.`;
    const name = r.full_name || (r.username ? `@${r.username}` : 'Player');
    return `${medal} <b>${name}</b> — <b>${r.bits} ⌬</b>`;
  });

  const card = [
    '<blockquote>',
    `🏆 <b>KAEL WEALTH RANKING — ${scopeLabel}</b>`,
    '━━━━━━━━━━━━━━━━━━━━━',
    ...lines,
    '━━━━━━━━━━━━━━━━━━━━━',
    '</blockquote>',
    '',
    '<i>Switch views with the buttons below.</i>',
    '',
    'dev: <a href="https://t.me/souldumpp">Soul</a>',
  ].join('\n');

  return { text: card, keyboard };
}

async function executeRich(ctx) {
  const chatId = ctx.chat?.id ? String(ctx.chat.id) : null;
  const isPrivate = ctx.chat?.type === 'private';
  const defaultView = isPrivate ? 'world' : 'group';

  const { text, keyboard } = await renderEconomyLeaderboardCard(chatId, defaultView);

  await sendReply(ctx, text, {
    reply_markup: keyboard,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    disable_web_page_preview: true,
  });
}

// Mount modular mini-games
bot.use(keynesComposer);
bot.use(quizComposer);
bot.use(wordSeekComposer);
bot.use(undercoverComposer);

// Register Telegram command listeners
bot.command('start', executeStart);
bot.command('daily', executeDaily);
bot.command('about', executeAbout);
bot.command('help', executeHelp);
bot.command(['bits', 'balance'], executeBits);
bot.command('give', executeGive);
bot.command(['rich', 'topbits'], executeRich);

// Callback query listener for force-join check button
bot.callbackQuery('check_force_join', async (ctx) => {
  const userId = ctx.from?.id;
  const isMember = await checkChannelMembership(ctx.api, userId);

  if (isMember) {
    await ctx.answerCallbackQuery({ text: '✅ Verified! You can now use Kael in DMs.', show_alert: true });
    try {
      await ctx.editMessageText(
        '<blockquote>✅ <b>MEMBERSHIP VERIFIED</b>\nWelcome to Kael! You now have full access to personal assistant features and daily rewards in DMs.</blockquote>',
        {
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
          disable_web_page_preview: true,
        }
      );
    } catch {}
  } else {
    await ctx.answerCallbackQuery({
      text: '⚠️ You have not joined @souldumpp yet! Please join the channel first.',
      show_alert: true,
    });
  }
});

// Callback query listener for Economy Leaderboard view toggle
bot.callbackQuery(/^bits_lb:(group|world):(.+)$/, async (ctx) => {
  const viewMode = ctx.match[1];
  const targetChatId = ctx.match[2];

  await ctx.answerCallbackQuery();

  const { text, keyboard } = await renderEconomyLeaderboardCard(targetChatId, viewMode);

  try {
    await ctx.editMessageText(text, {
      reply_markup: keyboard,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  } catch (err) {
    if (!err.message?.includes('message is not modified')) {
      console.error('Failed to update economy leaderboard view:', err.message);
    }
  }
});

// ----------------- Force-Join Channel Verification Gatekeeper -----------------
const FORCE_JOIN_CHANNEL = '@souldumpp';
const FORCE_JOIN_LINK = 'https://t.me/souldumpp';

/**
 * Verify whether a user is an active member or admin of the required channel.
 * Fails open (allows execution) if the bot lacks admin rights to inspect members.
 */
async function checkChannelMembership(api, userId) {
  if (!userId) return true;
  try {
    const member = await api.getChatMember(FORCE_JOIN_CHANNEL, userId);
    const validStatuses = ['creator', 'administrator', 'member', 'restricted'];
    if (validStatuses.includes(member.status)) {
      if (member.status === 'restricted' && member.is_member === false) {
        return false;
      }
      return true;
    }
    return false;
  } catch (err) {
    // If bot is not admin in the channel or chat is not found, log warning and fail open
    console.warn(`[ForceJoin] Warning: Could not verify membership in ${FORCE_JOIN_CHANNEL} (${err.message}). Allowing pass.`);
    return true;
  }
}

/**
 * Build the access required card and inline keyboard for unjoined DM users.
 */
function buildForceJoinGate() {
  const text = [
    '<blockquote>',
    '🔒 <b>ACCESS REQUIRED</b>',
    'You need to join our updates channel before accessing Kael\'s personal assistant and bonus rewards in DMs.',
    '</blockquote>',
  ].join('\n');

  const keyboard = new InlineKeyboard()
    .url('📢 Join @souldumpp', FORCE_JOIN_LINK)
    .row()
    .text('🔄 Check Membership', 'check_force_join');

  return { text, keyboard };
}

// ----------------- Daily Bonus Command (/daily) -----------------

async function executeDaily(ctx) {
  const isPrivate = ctx.chat?.type === 'private';
  const userId = ctx.from?.id;

  if (!userId) return;

  // 1. DM Enforcement
  if (!isPrivate) {
    const botUser = ctx.me?.username || 'Kaelg_Bot';
    const deepLink = `https://t.me/${botUser}?start=daily`;
    const dmKeyboard = new InlineKeyboard().url('🪙 Claim Daily Bonus', deepLink);

    await sendReply(
      ctx,
      '✦ <b>DAILY BONUS</b>\n<blockquote>Daily bonus can only be claimed in Kael\'s DMs. Tap below to claim!</blockquote>',
      {
        reply_markup: dmKeyboard,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        disable_web_page_preview: true,
      }
    );
    return;
  }

  // 2. Force-Join Channel Verification
  const isMember = await checkChannelMembership(ctx.api, userId);
  if (!isMember) {
    const { text, keyboard } = buildForceJoinGate();
    await sendReply(ctx, text, {
      reply_markup: keyboard,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
    return;
  }

  // 3. Process Daily Reward via DB
  const username = ctx.from?.username || '';
  const fullName = [ctx.from?.first_name, ctx.from?.last_name].filter(Boolean).join(' ') || ctx.from?.first_name || 'Player';

  const result = await claimDailyReward(userId, username, fullName);

  if (result.success) {
    const successCard = [
      '<blockquote>',
      '🪙 <b>DAILY BONUS CLAIMED</b>',
      'Awarded: <b>+500 ⌬ Bits</b>',
      `New Balance: <b>${result.newBalance} ⌬ Bits</b>`,
      '',
      'Come back in 24 hours to claim your next bonus!',
      '</blockquote>',
      '',
      'dev: <a href="https://t.me/souldumpp">Soul</a>',
    ].join('\n');

    await sendReply(ctx, successCard, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  } else {
    const cooldownCard = [
      '<blockquote>',
      '⏳ <b>BONUS ALREADY CLAIMED</b>',
      'You have already claimed today\'s daily reward.',
      `Next claim available in: <b>${result.remainingHours}h ${result.remainingMinutes}m</b>`,
      '</blockquote>',
      '',
      'dev: <a href="https://t.me/souldumpp">Soul</a>',
    ].join('\n');

    await sendReply(ctx, cooldownCard, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  }
}

bot.command('status', createAdminCommandHandler(executeStatus));
bot.command('mute', createAdminCommandHandler(executeMute));
bot.command('unmute', createAdminCommandHandler(executeUnmute));
bot.command('toggle', createAdminCommandHandler(executeToggle));
bot.command('clear', createAdminCommandHandler(executeClear));

/**
 * Handle commands when received inside Telegram Business messages.
 */
async function handleBusinessCommand(ctx, text) {
  const parts = text.split(/\s+/);
  const commandRaw = parts[0].slice(1).toLowerCase();
  const command = commandRaw.split('@')[0];

  switch (command) {
    case 'start':
      await executeStart(ctx);
      break;
    case 'about':
      await executeAbout(ctx);
      break;
    case 'help':
      await executeHelp(ctx);
      break;
    case 'status': {
      const authorized = await isAdmin(ctx);
      if (!authorized) {
        await sendReply(ctx, '⚠️ Only chat administrators can use this command.');
        return;
      }
      await executeStatus(ctx);
      break;
    }
    case 'mute': {
      const authorized = await isAdmin(ctx);
      if (!authorized) {
        await sendReply(ctx, '⚠️ Only chat administrators can use this command.');
        return;
      }
      await executeMute(ctx);
      break;
    }
    case 'unmute': {
      const authorized = await isAdmin(ctx);
      if (!authorized) {
        await sendReply(ctx, '⚠️ Only chat administrators can use this command.');
        return;
      }
      await executeUnmute(ctx);
      break;
    }
    case 'toggle': {
      const authorized = await isAdmin(ctx);
      if (!authorized) {
        await sendReply(ctx, '⚠️ Only chat administrators can use this command.');
        return;
      }
      await executeToggle(ctx);
      break;
    }
    case 'clear': {
      const authorized = await isAdmin(ctx);
      if (!authorized) {
        await sendReply(ctx, '⚠️ Only chat administrators can use this command.');
        return;
      }
      await executeClear(ctx);
      break;
    }
    default:
      break;
  }
}

/**
 * Retrieve and cache the Telegram Business connection owner's user ID.
 */
async function getBusinessOwnerId(ctx, connectionId) {
  if (!connectionId) return null;
  if (businessOwnerCache.has(connectionId)) {
    return businessOwnerCache.get(connectionId);
  }
  try {
    const connection = await ctx.api.getBusinessConnection(connectionId);
    if (connection?.user?.id) {
      businessOwnerCache.set(connectionId, connection.user.id);
      return connection.user.id;
    }
  } catch (err) {
    // Connection lookup is non-blocking
  }
  return null;
}

/**
 * Unified message dispatcher for standard and Telegram Business text messages.
 */
async function handleIncomingMessage(ctx, isBusiness = false) {
  const message = isBusiness ? ctx.businessMessage : ctx.message;
  if (!message || !message.text) return;

  const chatId = String(message.chat.id);
  const isGroup = message.chat.type === 'group' || message.chat.type === 'supergroup';
  const text = message.text.trim();
  const senderName = message.from?.first_name || 'User';

  // Automatically track active group chats for automated hourly mini-game drops
  if (isGroup && !isBusiness) {
    trackActiveChat(chatId, message.chat.title || null, message.chat.type);
  }

  // Suppress replies to the bot owner's own business messages or bot's own messages
  if (isBusiness) {
    if (message.from?.id === ctx.me?.id) return;
    if (process.env.OWNER_ID && String(message.from?.id) === String(process.env.OWNER_ID)) return;
    if (message.business_connection_id) {
      const ownerId = await getBusinessOwnerId(ctx, message.business_connection_id);
      if (ownerId && message.from?.id === ownerId) return;
    }
  }

  // Do NOT let the LLM process command messages (e.g. /mute, /status, or unknown /commands)
  if (text.startsWith('/')) {
    if (isBusiness) {
      await handleBusinessCommand(ctx, text);
    }
    return;
  }

  // Intercept Word Seek guesses before LLM processing
  if (!isBusiness) {
    const isWordSeekGuess = await handleWordSeekGuess(ctx);
    if (isWordSeekGuess) return;
  }

  // Intercept Undercover clue turn messages in groups or Imposter secret guesses in DMs
  if (!isBusiness) {
    if (isGroup) {
      const isUndercoverTurn = await handleUndercoverTurnMessage(ctx);
      if (isUndercoverTurn) return;
    } else {
      const isUndercoverGuess = await handleUndercoverImposterGuess(ctx);
      if (isUndercoverGuess) return;
    }
  }

  // In direct messages (DMs), enforce channel force-join check for incoming AI conversation
  if (!isGroup && !isBusiness) {
    const userId = message.from?.id;
    if (userId) {
      const isMember = await checkChannelMembership(ctx.api, userId);
      if (!isMember) {
        const { text: gateText, keyboard: gateKb } = buildForceJoinGate();
        await sendReply(ctx, gateText, {
          reply_markup: gateKb,
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
          disable_web_page_preview: true,
        });
        return;
      }
    }
  }

  // Check if chat is currently muted
  if (isChatMuted(chatId)) return;

  const formattedUserMessage = isGroup ? `${senderName}: ${text}` : text;
  await saveMessage(chatId, 'user', formattedUserMessage);

  // In groups, require explicit mention, reply to bot, or bot name reference
  if (isGroup && !isBusiness) {
    const isMentioned = ctx.me?.username ? text.includes(`@${ctx.me.username}`) : false;
    const isReplyToBot = message.reply_to_message?.from?.id === ctx.me?.id;
    const nameMentioned = /\bkael\b/i.test(text);

    if (!isMentioned && !isReplyToBot && !nameMentioned) return;
  }

  // Send typing action
  try {
    if (isBusiness && message.business_connection_id) {
      await ctx.api.sendChatAction(chatId, 'typing', {
        business_connection_id: message.business_connection_id,
      });
    } else {
      await ctx.replyWithChatAction('typing');
    }
  } catch (err) {
    // Non-fatal if chat action cannot be sent
  }

  const history = await getChatHistory(chatId, config.maxContextMessages || 12);

  try {
    const aiReply = await generateResponse(history);
    await saveMessage(chatId, 'assistant', aiReply);

    const replyOptions = {};
    if (isBusiness && message.business_connection_id) {
      replyOptions.business_connection_id = message.business_connection_id;
    }

    const chunks = splitMessage(aiReply, 4000);

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      const isFirst = i === 0;

      const currentOptions = {
        ...replyOptions,
        ...(isFirst && message.message_id ? { reply_parameters: { message_id: message.message_id } } : {}),
      };

      try {
        await ctx.api.sendMessage(chatId, chunk, currentOptions);
      } catch (replyError) {
        // Fallback without reply_parameters if the original message was deleted or inaccessible
        await ctx.api.sendMessage(chatId, chunk, replyOptions);
      }
    }
  } catch (error) {
    console.error('LLM Generation/Delivery Error:', error.message);
  }
}

bot.on('message:text', (ctx) => handleIncomingMessage(ctx, false));
bot.on('business_message', (ctx) => handleIncomingMessage(ctx, true));

/**
 * Register native bot command menus with scoped visibility:
 * 1. Default: Global fallback command list.
 * 2. BotCommandScopeAllPrivateChats: Show full menu in 1-on-1 private chats.
 * 3. BotCommandScopeAllChatAdministrators: Show management & help commands to admins in groups.
 * 4. BotCommandScopeAllGroupChats: Show contest & help commands in groups.
 */
async function registerCommandsWithRetry(retries = 3) {
  for (let i = 0; i < retries; i++) {
    try {
      const defaultCommands = [
        { command: 'start', description: 'Overview and welcome intro' },
        { command: 'daily', description: 'Claim 500 Bits daily reward (24h cooldown)' },
        { command: 'help', description: 'Display command manual & support' },
        { command: 'bits', description: 'Check your Bits balance or inspect others' },
        { command: 'give', description: 'Transfer Bits to another player (/give 50)' },
        { command: 'rich', description: 'Wealth ranking leaderboard (Group & World)' },
        { command: 'imposter', description: 'Start Imposter / Secret word mystery game' },
        { command: 'new4', description: 'Start 4-letter Word Seek game' },
        { command: 'new5', description: 'Start 5-letter Word Seek game' },
        { command: 'new6', description: 'Start 6-letter Word Seek game' },
        { command: 'seeklb', description: 'Word Seek points & wins leaderboard' },
        { command: 'johnmay', description: 'Start Contest or /duel <bet>' },
        { command: 'duel', description: 'Start a Keynes bet arena (/duel <bits>)' },
        { command: 'johnmayleaderboard', description: 'Contest leaderboard' },
        { command: 'quiz', description: 'Start a multi-round trivia quiz' },
        { command: 'quizleaderboard', description: 'View the quiz arena leaderboard' },
        { command: 'about', description: 'About Kael and developer credits' },
        { command: 'status', description: 'System diagnostics & health' },
        { command: 'mute', description: 'Pause auto-responses for 30m' },
        { command: 'unmute', description: 'Resume auto-responses immediately' },
        { command: 'toggle', description: 'Toggle 1-hour auto-response mute' },
        { command: 'clear', description: 'Wipe chat memory' },
      ];

      const privateCommands = [
        { command: 'start', description: 'Overview and welcome intro' },
        { command: 'daily', description: 'Claim 500 Bits daily bonus (+500 ⌬)' },
        { command: 'help', description: 'Display command manual & support' },
        { command: 'bits', description: 'Check your Bits balance or inspect others' },
        { command: 'give', description: 'Transfer Bits to another player (/give 50)' },
        { command: 'rich', description: 'Wealth ranking leaderboard (Group & World)' },
        { command: 'new4', description: 'Start 4-letter Word Seek game' },
        { command: 'new5', description: 'Start 5-letter Word Seek game' },
        { command: 'new6', description: 'Start 6-letter Word Seek game' },
        { command: 'seeklb', description: 'Word Seek points & wins leaderboard' },
        { command: 'quiz', description: 'Start a multi-round trivia quiz' },
        { command: 'quizleaderboard', description: 'View the quiz arena leaderboard' },
        { command: 'johnmayleaderboard', description: 'Contest leaderboard' },
        { command: 'about', description: 'About Kael and developer credits' },
        { command: 'status', description: 'System diagnostics & health' },
        { command: 'clear', description: 'Wipe chat memory' },
      ];

      const adminCommands = [
        { command: 'help', description: 'Display command manual & support' },
        { command: 'bits', description: 'Check your Bits balance or inspect others' },
        { command: 'give', description: 'Transfer Bits to another player (/give 50)' },
        { command: 'rich', description: 'Wealth ranking leaderboard (Group & World)' },
        { command: 'imposter', description: 'Start Imposter / Secret word mystery game' },
        { command: 'new4', description: 'Start 4-letter Word Seek game' },
        { command: 'new5', description: 'Start 5-letter Word Seek game' },
        { command: 'new6', description: 'Start 6-letter Word Seek game' },
        { command: 'seeklb', description: 'Word Seek points & wins leaderboard' },
        { command: 'johnmay', description: 'Start Contest or /duel <bet>' },
        { command: 'duel', description: 'Start a Keynes bet arena (/duel <bits>)' },
        { command: 'johnmayleaderboard', description: 'Contest leaderboard' },
        { command: 'quiz', description: 'Start a multi-round trivia quiz' },
        { command: 'quizleaderboard', description: 'View the quiz arena leaderboard' },
        { command: 'status', description: 'System diagnostics & health' },
        { command: 'mute', description: 'Pause auto-responses for 30m' },
        { command: 'unmute', description: 'Resume auto-responses immediately' },
        { command: 'toggle', description: 'Toggle 1-hour auto-response mute' },
        { command: 'clear', description: 'Wipe chat memory' },
        { command: 'about', description: 'About Kael and developer credits' },
      ];

      const groupCommands = [
        { command: 'help', description: 'Display command manual & support' },
        { command: 'bits', description: 'Check your Bits balance or inspect others' },
        { command: 'give', description: 'Transfer Bits to another player (/give 50)' },
        { command: 'rich', description: 'Wealth ranking leaderboard (Group & World)' },
        { command: 'imposter', description: 'Start Imposter / Secret word mystery game' },
        { command: 'new4', description: 'Start 4-letter Word Seek game' },
        { command: 'new5', description: 'Start 5-letter Word Seek game' },
        { command: 'new6', description: 'Start 6-letter Word Seek game' },
        { command: 'seeklb', description: 'Word Seek points & wins leaderboard' },
        { command: 'johnmay', description: 'Start Contest or /duel <bet>' },
        { command: 'duel', description: 'Start a Keynes bet arena (/duel <bits>)' },
        { command: 'johnmayleaderboard', description: 'Contest leaderboard' },
        { command: 'quiz', description: 'Start a multi-round trivia quiz' },
        { command: 'quizleaderboard', description: 'View the quiz arena leaderboard' },
      ];

      await bot.api.setMyCommands(defaultCommands, {
        scope: { type: 'default' },
      });
      await bot.api.setMyCommands(privateCommands, {
        scope: { type: 'all_private_chats' },
      });
      await bot.api.setMyCommands(adminCommands, {
        scope: { type: 'all_chat_administrators' },
      });
      await bot.api.setMyCommands(groupCommands, {
        scope: { type: 'all_group_chats' },
      });
      console.log('Telegram native command menus registered successfully.');
      return;
    } catch (err) {
      console.warn(`[Warning] setMyCommands attempt ${i + 1} failed: ${err.message}`);
      if (i < retries - 1) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
  }
}

// Background HTTP server for UptimeRobot keep-alive pings on Render
const port = process.env.PORT || 10000;
http
  .createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('Kael Secretary Engine Active');
  })
  .listen(port, '0.0.0.0', () => {
    console.log(`Keep-alive HTTP server listening on 0.0.0.0:${port}`);
  });

// Dynamic startup routine with resilient 409 conflict and polling auto-recovery
async function startBot() {
  await registerCommandsWithRetry();
  await restoreActiveGamesOnStartup(bot.api);

  // Hourly Automated Game Drop Runner (runs every 60 minutes)
  setInterval(() => {
    dropHourlyGames(bot.api).catch((err) => {
      console.error('Error in scheduled dropHourlyGames:', err.message);
    });
  }, 60 * 60 * 1000);

  // Global error boundary to prevent unhandled rejections from crashing Kael
  bot.catch((err) => {
    const ctx = err.ctx;
    console.error(`[Bot Catch] Error handling update ${ctx?.update?.update_id}:`, err.error || err);
  });

  while (true) {
    try {
      console.log('Starting Kael polling loop...');
      await bot.start({
        onStart: (botInfo) => {
          console.log(`Kael (@${botInfo.username}) is up and running on Telegram...`);
        },
        drop_pending_updates: true, // Drops stale conflicting updates on boot/reboot
      });
      break; // Clean exit if stopped intentionally
    } catch (err) {
      const isConflict =
        err?.error_code === 409 ||
        err?.description?.includes('Conflict') ||
        err?.message?.includes('409') ||
        err?.message?.includes('Conflict');

      if (isConflict) {
        console.warn('[409 Conflict] Another instance is shutting down. Waiting 4 seconds before reconnecting...');
        await new Promise((resolve) => setTimeout(resolve, 4000));
      } else {
        console.error('[Bot Fatal Error] Unexpected error in polling loop:', err);
        await new Promise((resolve) => setTimeout(resolve, 5000));
      }
    }
  }
}

startBot().catch((err) => {
  console.error('Fatal error starting Kael:', err);
  process.exit(1);
});