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
  setChatMuteExpiry,
  getChatMuteExpiry,
  isKeynesEnabled,
  toggleKeynesDrop,
  recordShippingCandidate,
  clearBroadcastUnreachable,
} from './db.js';
import { generateResponse, botMetrics } from './llm.js';
import { markdownToTelegramHtml } from './utils/telegramHtml.js';
import { keynesComposer, dropHourlyGames, restoreActiveGamesOnStartup } from './games/keynes.js';
import { quizComposer } from './games/quiz.js';
import { wordSeekComposer } from './games/wordseek.js';
import { shippingComposer } from './games/shipping.js';
import { duelComposer } from './games/duel.js';
import {
  unoComposer,
  handleUnoInlineQuery,
  handleUnoChosenInlineResult,
} from './games/uno.js';
import {
  trackingMiddleware,
  adminBackupComposer,
  restoreFromBackupChannel,
  ADMIN_ID,
} from './admin/backup.js';
import { dailyPollComposer, startDailyPollScheduler } from './features/dailyPoll.js';
import {
  registerCycleTracker,
  startCycleReminderScheduler,
  handleCyclePartnerDeepLink,
} from './features/cycleTracker.js';
import { registerMoodTracker } from './features/moodTracker.js';
import { registerKmkFeature } from './games/kmk.js';
import { registerSmashOrPassFeature } from './games/smashOrPass.js';
import { registerBroadcastFeature } from './admin/broadcast.js';
import { registerWordHuntFeature } from './games/wordhunt.js';
import { registerSpellingBeeFeature } from './games/spellingBee.js';
import {
  imposterComposer,
  handleImposterJoin,
  handleImposterRoleView,
  handleImposterVoteView,
  handleImposterTurnMessage,
  handleImposterGuess,
  activeImposterGames,
  // Backward compatibility aliases
  undercoverComposer,
  handleUndercoverJoin,
  handleUndercoverTurnMessage,
  handleUndercoverImposterGuess,
} from './games/imposter.js';

if (!config.telegramToken || !config.groqApiKey) {
  console.error('Error: Missing TELEGRAM_BOT_TOKEN or GROQ_API_KEY in environment.');
  process.exit(1);
}

const bot = new Bot(config.telegramToken);

export const DEV_FOOTER = 'dev: <a href="https://t.me/souldumpp">Soul</a>';

// Track muted chats: string(chatId) -> muteExpiryTimestamp (ms)
const mutedChats = new Map();

// Cache Telegram Business connection owner IDs: connectionId -> ownerUserId
const businessOwnerCache = new Map();

/**
 * Check whether a chat currently has an active mute timer.
 * Checks in-memory cache first, falling back to database if not present.
 */
async function isChatMuted(chatId) {
  const idStr = String(chatId);
  let expiry = mutedChats.get(idStr);

  if (expiry === undefined) {
    expiry = await getChatMuteExpiry(idStr);
    mutedChats.set(idStr, expiry);
  }

  if (!expiry || expiry <= 0) return false;
  if (Date.now() > expiry) {
    mutedChats.set(idStr, 0);
    await setChatMuteExpiry(idStr, 0);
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

  // If text contains the developer footer link or URLs, default link_preview_options to disabled unless explicitly set
  if (replyOptions.link_preview_options === undefined && replyOptions.disable_web_page_preview === undefined) {
    if (typeof text === 'string' && (text.includes('souldumpp') || text.includes(DEV_FOOTER))) {
      replyOptions.link_preview_options = { is_disabled: true };
      replyOptions.disable_web_page_preview = true;
    }
  }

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
  const startPayload =
    (typeof ctx.match === 'string' && ctx.match.trim()) ||
    (parts.length > 1 ? parts[1].trim() : '');

  // Intercept Cycle Tracker partner deep-link invites
  if (startPayload.startsWith('cyclelink_')) {
    const code = startPayload.slice('cyclelink_'.length).trim();
    if (code) {
      await handleCyclePartnerDeepLink(ctx, code);
      return;
    }
  }

  // Intercept Imposter deep-link joins and views
  if (startPayload.startsWith('imp_join_')) {
    const targetChatId = startPayload.slice('imp_join_'.length).trim();
    if (targetChatId) {
      await handleImposterJoin(ctx, targetChatId);
      return;
    }
  }
  if (startPayload.startsWith('uc_join_')) {
    const targetChatId = startPayload.slice('uc_join_'.length).trim();
    if (targetChatId) {
      await handleImposterJoin(ctx, targetChatId);
      return;
    }
  }
  if (startPayload.startsWith('imp_view_')) {
    const gameId = startPayload.slice('imp_view_'.length).trim();
    if (gameId) {
      await handleImposterRoleView(ctx, gameId);
      return;
    }
  }
  if (startPayload.startsWith('imp_vote_')) {
    const gameId = startPayload.slice('imp_vote_'.length).trim();
    if (gameId) {
      await handleImposterVoteView(ctx, gameId);
      return;
    }
  }

  // Enforce @souldumpp force-join gate on /start in DMs (since /start is registered before the guard middleware)
  if (ctx.chat?.type === 'private') {
    const senderUsername = (ctx.from?.username || '').toLowerCase();
    const senderId = ctx.from?.id;
    const ownerId = Number(process.env.OWNER_ID) || null;
    const isOwner = senderUsername === 'ashenliving' || (ownerId && senderId === ownerId);

    if (!isOwner && senderId) {
      const isMember = await checkChannelMembership(ctx.api, senderId);
      if (!isMember) {
        const pendingAction = startPayload === 'daily' ? 'daily' : '';
        const { text: gateText, keyboard: gateKb } = buildForceJoinGate(pendingAction);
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

  // Intercept /start daily deep link
  if (startPayload === 'daily') {
    await executeDaily(ctx);
    return;
  }

  const startText = [
    '<b>Hey, I\'m Kael.</b>',
    'A 22-year-old observer of internet chaos and your personal AI companion.',
    'I track real-time facts, analyze dark mysteries, and chat casually without the corporate fluff.',
    '',
    DEV_FOOTER,
    '',
    'Type /help to view all available commands and features.',
  ].join('\n');

  await sendReply(ctx, startText, {
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
  });
}

async function executeAbout(ctx) {
  const aboutText = [
    '<b>About Kael</b>',
    '─────────────────────────────',
    'An internet-native companion designed for group chats.',
    '',
    'Built to run interactive social games, keep track of chat history, search the web in real time, and keep conversations engaging without getting in the way.',
    '',
    DEV_FOOTER,
  ].join('\n');

  await sendReply(ctx, aboutText, {
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
  });
}

async function executeHelp(ctx) {
  const helpText = [
    '<b>COMMAND DIRECTORY</b>',
    '─────────────────────────────',
    '<b>GAMES</b>',
    '• /uno [wager] ── Open multiplayer UNO game lobby',
    '• /unojoin ── Join open UNO lobby or match',
    '• /unostart ── Start UNO match (Admin/Host)',
    '• /unoleave ── Leave UNO lobby or match',
    '• /unolb ── Group UNO leaderboard (Wins & Win %)',
    '• /unomodes ── UNO game modes & rules',
    '• /unosettings ── Configure group UNO settings',
    '• /unonotify ── Toggle notifications for new UNO games',
    '• /unoend ── Terminate active UNO game (Admin/Host)',
    '• /unokick ── Kick AFK player from UNO (Admin/Host)',
    '• /unoskip ── Force-skip current UNO turn (Admin/Host)',
    '• /imposter ── Open a new Imposter game lobby',
    '• /imposterstart ── Start the open Imposter lobby (Admin/Host)',
    '• /imposterend ── Cancel or end active Imposter game (Admin/Host)',
    '• /new4 · /new5 · /new6 ── Word Seek arenas',
    '• /wordseekend ── End current Word Seek game (Admin/Host)',
    '• /wordseeklb ── Word Seek leaderboard',
    '• /wordhunt ── Start Easy mode Word Hunt',
    '• /wordhunthard ── Start Hard mode Word Hunt',
    '• /wordhuntthemes ── Browse Word Hunt themes',
    '• /wordhuntend ── End active Word Hunt game',
    '• /wordhuntlb ── Word Hunt leaderboard',
    '• /spellingbee (/bee) ── Start Spelling Bee word builder',
    '• /spellingbeeend (/beeend) ── End active Spelling Bee round',
    '• /spellingbeeleaderboard (/beelb) ── Spelling Bee leaderboard',
    '• /spellingbeerules (/beerules) ── Spelling Bee rules & scoring',
    '• /keynes ── Keynesian average arena',
    '• /keyneslb ── Keynesian leaderboard',
    '• /quiz ── Start a quiz (pick topic & difficulty)',
    '• /quizblitz [count] ── Multi-question Blitz round',
    '• /quizchallenge <amt> ── Start a wagered Quiz pool',
    '• /quizend ── End active quiz/Blitz round',
    '• /quizlb ── Quiz leaderboard (Group / Global)',
    '• /quizstats ── Your personal Quiz stats',
    '• /roulette ── 1v1 Russian Roulette Bits duel',
    '• /kmk ── Kiss, Marry or Kill poll',
    '• /kmklb ── Kiss, Marry or Kill leaderboard',
    '• /smashorpass (or /sop) ── Smash or Pass poll',
    '• /couple ── Reveal or roll today\'s Couple of the Day (resets at midnight)',
    '• /shipping ── Ship two random available members anytime',
    '• /last ── Last chosen couples',
    '• /mystats ── Your shipping stats',
    '',
    '<b>ECONOMY</b>',
    '• /bits ── Check wallet & standing',
    '• /give &lt;user&gt; &lt;amount&gt; ── Send currency',
    '• /rich ── Wealth leaderboard',
    '• /daily ── Claim 24-hour bonus',
    '',
    '<b>ADMIN CONTROLS</b>',
    '• /dailypoll ── Configure daily Rate Today poll (Admin)',
    '• /polltime &lt;time&gt; ── Set daily poll drop time in IST (Admin)',
    '• /polltoggle ── Toggle daily poll on/off (Admin)',
    '• /toggle [duration] ── Pause or resume auto-responses',
    '• /keynestoggle ── Toggle hourly Keynesian drops on/off',
    '• /clear ── Reset conversation context',
    '',
    DEV_FOOTER,
  ].join('\n');

  await sendReply(ctx, helpText, {
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
  });
}

// ----------------- Admin Management Commands -----------------

async function executeStatus(ctx) {
  // 1. DM Only restriction
  if (ctx.chat?.type !== 'private') {
    return; // Silently ignore in group chats to prevent info leakage
  }

  // 2. Authorization check
  const senderUsername = (ctx.from?.username || '').toLowerCase();
  const senderId = ctx.from?.id;
  const ownerId = Number(process.env.OWNER_ID) || null;

  const isAuthorized =
    senderUsername === 'ashenliving' ||
    (ownerId && senderId === ownerId);

  if (!isAuthorized) {
    return ctx.reply('Unauthorized.');
  }

  const uptimeStr = formatUptime(process.uptime());
  const heapUsedMb = (process.memoryUsage().heapUsed / 1024 / 1024).toFixed(2);

  const statusCard = [
    '<b>System Diagnostics</b>',
    '───────────────────────────────',
    `Uptime: ${uptimeStr}`,
    `Model: <code>${config.modelName || 'openai/gpt-oss-120b'}</code>`,
    `Last Groq Latency: ${botMetrics.lastGroqLatencyMs}ms`,
    `Total LLM Calls: ${botMetrics.totalLLMCalls}`,
    `Tavily Searches: ${botMetrics.tavilySearchCount}`,
    `Memory (Heap Used): ${heapUsedMb} MB`,
    '───────────────────────────────',
    DEV_FOOTER,
  ].join('\n');

  await sendReply(ctx, statusCard, {
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
  });
}

/**
 * Parse duration string (e.g. "30s", "15m", "2h", "1d", "45") into milliseconds and human-readable label.
 */
function parseMuteDuration(argStr) {
  const raw = (argStr || '').trim().toLowerCase();
  if (!raw) {
    return { durationMs: 60 * 60 * 1000, formatted: '60 minutes' };
  }

  const match = raw.match(/^(\d+)\s*(s|m|h|d)?$/i);
  if (!match) return null;

  const val = parseInt(match[1], 10);
  if (isNaN(val) || val <= 0) return null;

  const unit = (match[2] || 'm').toLowerCase();
  let durationMs = 0;
  let formatted = '';

  switch (unit) {
    case 's':
      durationMs = val * 1000;
      formatted = `${val} ${val === 1 ? 'second' : 'seconds'}`;
      break;
    case 'm':
      durationMs = val * 60 * 1000;
      formatted = `${val} ${val === 1 ? 'minute' : 'minutes'}`;
      break;
    case 'h':
      durationMs = val * 60 * 60 * 1000;
      formatted = `${val} ${val === 1 ? 'hour' : 'hours'}`;
      break;
    case 'd':
      durationMs = val * 24 * 60 * 60 * 1000;
      formatted = `${val} ${val === 1 ? 'day' : 'days'}`;
      break;
    default:
      return null;
  }

  // Cap at 30 days
  const maxMs = 30 * 24 * 60 * 60 * 1000;
  if (durationMs > maxMs) {
    durationMs = maxMs;
    formatted = '30 days';
  }

  return { durationMs, formatted };
}

async function executeToggle(ctx) {
  // 1. Group Only: Ignore in private chats
  if (ctx.chat?.type === 'private') {
    return;
  }

  // 2. Admin Only: Verify sender is group administrator or creator
  const authorized = await isAdmin(ctx);
  if (!authorized) {
    await sendReply(ctx, '⚠️ Only chat administrators can use this command.');
    return;
  }

  const chatId = String(getChatId(ctx));
  const rawText = (ctx.match || ctx.message?.text || '').trim();
  let args = '';
  if (ctx.match !== undefined) {
    args = String(ctx.match).trim();
  } else {
    const parts = rawText.split(/\s+/);
    args = parts.slice(1).join(' ').trim();
  }

  const currentlyMuted = await isChatMuted(chatId);

  // 3. Smart Toggle / Manual Unmute:
  // If currently muted AND user calls /toggle without args OR with 'off' / 'resume' / '0'
  const isOffCommand = ['off', 'resume', 'unmute', '0'].includes(args.toLowerCase());
  if (currentlyMuted && (!args || isOffCommand)) {
    mutedChats.set(chatId, 0);
    await setChatMuteExpiry(chatId, 0);
    const text = [
      '<b>Quiet Mode Deactivated</b>',
      '─────────────────────────────',
      'Auto-responses resumed.',
    ].join('\n');
    await sendReply(ctx, text, { parse_mode: 'HTML' });
    return;
  }

  // If chat is not muted but user passes 'off' or 'resume'
  if (!currentlyMuted && isOffCommand) {
    await sendReply(ctx, 'Quiet mode is not currently active in this chat.');
    return;
  }

  // 4. Flexible Duration Parser (when enabling mute)
  const parsed = parseMuteDuration(args);
  if (!parsed) {
    await sendReply(
      ctx,
      'Invalid duration. Use format: /toggle 10s, /toggle 15m, /toggle 2h, or /toggle 1d.'
    );
    return;
  }

  const expiry = Date.now() + parsed.durationMs;
  mutedChats.set(chatId, expiry);
  await setChatMuteExpiry(chatId, expiry);

  // 5. Activation Response
  const text = [
    '<b>Quiet Mode Active</b>',
    '─────────────────────────────',
    `Auto-responses paused for <b>${parsed.formatted}</b>.`,
    'Commands, games, and direct interactions remain fully active.',
    '',
    '<i>Run /toggle again to resume early.</i>',
  ].join('\n');

  await sendReply(ctx, text, { parse_mode: 'HTML' });
}

async function executeClear(ctx) {
  const chatId = String(getChatId(ctx));
  await clearChatHistory(chatId);
  await sendReply(ctx, '🧹 Conversational context cleared for this chat.');
}

async function executeToggleKeynes(ctx) {
  // 1. Group Only: Ignore in private chats
  if (ctx.chat?.type === 'private') {
    return;
  }

  // 2. Admin Check: Allowed only for group administrators / creator, or bot owner
  const senderUsername = (ctx.from?.username || '').toLowerCase();
  const senderId = ctx.from?.id;
  const ownerId = Number(process.env.OWNER_ID) || null;
  const isOwner = senderUsername === 'ashenliving' || (ownerId && senderId === ownerId);

  const authorized = isOwner || (await isAdmin(ctx));
  if (!authorized) {
    await sendReply(ctx, 'Only group administrators can configure Keynes drops.');
    return;
  }

  const chatId = String(getChatId(ctx));
  const newState = await toggleKeynesDrop(chatId);

  if (newState === true) {
    const text = [
      '<b>Keynesian Drops: Enabled</b>',
      '─────────────────────────────',
      'Hourly drops will now trigger automatically in this chat.',
      '',
      '<i>Run /keynestoggle again to disable.</i>',
    ].join('\n');
    await sendReply(ctx, text, { parse_mode: 'HTML' });
  } else {
    const text = [
      '<b>Keynesian Drops: Disabled</b>',
      '─────────────────────────────',
      'Hourly drops have been paused for this chat.',
      '',
      '<i>Run /keynestoggle to re-enable.</i>',
    ].join('\n');
    await sendReply(ctx, text, { parse_mode: 'HTML' });
  }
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
      `No recorded player wealth in this ${isGroup ? 'group' : 'board'} yet. Play /keynes or /quiz to earn!`,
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

// ----------------- Passive Non-Blocking User Tracking & Admin Commands -----------------
bot.use(trackingMiddleware(bot));
bot.use(adminBackupComposer(bot));
registerBroadcastFeature(bot);

// ----------------- Upstream Active Member & Group Chat Tracking Middleware -----------------
// Runs before all mini-games, commands, and text handlers to ensure every message,
// command, sticker, media, and reaction from a non-bot user is recorded as an active candidate.
bot.use(async (ctx, next) => {
  try {
    if (ctx.chat?.type === 'private') {
      const user = ctx.from;
      if (user && !user.is_bot) {
        clearBroadcastUnreachable(String(user.id));
      }
    } else if (ctx.chat?.type === 'group' || ctx.chat?.type === 'supergroup') {
      const chatId = String(ctx.chat.id);
      trackActiveChat(chatId, ctx.chat.title || null, ctx.chat.type);
      const user = ctx.from;
      if (user && !user.is_bot) {
        const name = [user.first_name, user.last_name].filter(Boolean).join(' ') || user.first_name || 'Member';
        recordShippingCandidate(chatId, user.id, user.username || null, name);
      }
    }
  } catch (err) {
    // Non-blocking tracking
  }
  return next();
});

// Mount modular mini-games
bot.use(keynesComposer);
bot.use(quizComposer);
bot.use(wordSeekComposer);
bot.use(imposterComposer);
bot.use(shippingComposer);
bot.use(duelComposer);
bot.use(unoComposer);
bot.use(dailyPollComposer);
registerCycleTracker(bot);
registerMoodTracker(bot);
registerKmkFeature(bot);
registerSmashOrPassFeature(bot);
registerWordHuntFeature(bot);
registerSpellingBeeFeature(bot);

// Inline Query & ChosenInlineResult Handlers for UNO
bot.on('inline_query', handleUnoInlineQuery);
bot.on('chosen_inline_result', handleUnoChosenInlineResult);

// Register Telegram command listeners
bot.command('start', executeStart);
bot.command('daily', executeDaily);
bot.command('about', executeAbout);
bot.command('help', executeHelp);
bot.command('bits', executeBits);
bot.command('give', executeGive);
bot.command('rich', executeRich);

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
function buildForceJoinGate(pendingAction = '') {
  const text = [
    '<b>Access Required</b>',
    '─────────────────────────────',
    'To use Kael in direct messages, join our official channel:',
    '',
    'Updates, builds, and announcements are posted here.',
    '',
    DEV_FOOTER,
  ].join('\n');

  const callbackData = pendingAction ? `verify:${pendingAction}` : 'check_sub';
  const keyboard = new InlineKeyboard()
    .url('Join @souldumpp', FORCE_JOIN_LINK)
    .row()
    .text('✅ Verify & Continue', callbackData);

  return { text, keyboard };
}

// ----------------- DM Subscription Guard Middleware -----------------
bot.use(async (ctx, next) => {
  // 1. DM Only restriction: groups bypass completely
  if (ctx.chat?.type !== 'private') {
    return next();
  }

  // 2. Whitelist bot owner (username or ID)
  const senderUsername = (ctx.from?.username || '').toLowerCase();
  const senderId = ctx.from?.id;
  const ownerId = Number(process.env.OWNER_ID) || null;

  if (senderUsername === 'ashenliving' || (ownerId && senderId === ownerId)) {
    return next();
  }

  // 3. Allow game join & interaction deep links to execute without friction
  const text = (ctx.message?.text || '').trim();
  if (text.startsWith('/start')) {
    const parts = text.split(/\s+/);
    const payload = parts.length > 1 ? parts[1].trim() : '';
    if (
      payload.startsWith('imp_join_') ||
      payload.startsWith('uc_join_') ||
      payload.startsWith('imp_view_') ||
      payload.startsWith('imp_vote_') ||
      payload.startsWith('cyclelink_')
    ) {
      return next();
    }
  }

  // Allow sub-check and imposter callback queries to proceed to their handlers
  if (ctx.callbackQuery) {
    const data = ctx.callbackQuery.data || '';
    if (
      data === 'check_sub' ||
      data === 'check_force_join' ||
      data.startsWith('verify:') ||
      data.startsWith('uc_') ||
      data.startsWith('imp_') ||
      data.startsWith('cycle:partner:')
    ) {
      return next();
    }
  }

  // 4. Check membership
  if (senderId) {
    const isMember = await checkChannelMembership(ctx.api, senderId);
    if (!isMember) {
      const { text: gateText, keyboard: gateKb } = buildForceJoinGate();
      if (ctx.callbackQuery) {
        await ctx.answerCallbackQuery({
          text: 'Please join @souldumpp first to continue.',
          show_alert: true,
        });
        return;
      }
      await sendReply(ctx, gateText, {
        reply_markup: gateKb,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        disable_web_page_preview: true,
      });
      return;
    }
  }

  return next();
});

// Callback query listener for force-join check button (preserves pending action like verify:daily)
async function handleForceJoinVerify(ctx, pendingAction = '') {
  const userId = ctx.from?.id;
  const isMember = await checkChannelMembership(ctx.api, userId);

  if (isMember) {
    await ctx.answerCallbackQuery({ text: 'Access granted.' });
    try {
      await ctx.deleteMessage().catch(() => { });
    } catch { }
    if (pendingAction === 'daily') {
      await executeDaily(ctx);
      return;
    }
    await executeStart(ctx);
  } else {
    await ctx.answerCallbackQuery({
      text: 'Please join @souldumpp first to continue.',
      show_alert: true,
    });
  }
}

bot.callbackQuery(['check_sub', 'check_force_join'], (ctx) => handleForceJoinVerify(ctx, ''));
bot.callbackQuery(/^verify:(.*)$/, (ctx) => handleForceJoinVerify(ctx, ctx.match[1] || ''));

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
    const { text, keyboard } = buildForceJoinGate('daily');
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
      'You can claim again tomorrow at midnight!',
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
      'You have already claimed your daily Bits today.',
      `You can claim again in <b>${result.remainingHours} hours ${result.remainingMinutes} minutes</b> (at midnight).`,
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

bot.command('keynestoggle', executeToggleKeynes);
bot.command('status', executeStatus);
bot.command('toggle', executeToggle);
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
    case 'toggle': {
      await executeToggle(ctx);
      break;
    }
    case 'keynestoggle': {
      await executeToggleKeynes(ctx);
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

  // Automatically track active group chats for automated hourly mini-game drops & shipping candidates
  if (isGroup && !isBusiness) {
    trackActiveChat(chatId, message.chat.title || null, message.chat.type);
    if (message.from && !message.from.is_bot) {
      recordShippingCandidate(
        chatId,
        message.from.id,
        message.from.username || null,
        message.from.first_name || 'Player'
      );
    }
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

  // Intercept Imposter clue turn messages in groups or Imposter secret guesses in DMs
  if (!isBusiness) {
    if (isGroup) {
      const isImposterTurn = await handleImposterTurnMessage(ctx);
      if (isImposterTurn) return;
    } else {
      const isImposterGuess = await handleImposterGuess(ctx);
      if (isImposterGuess) return;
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
  if (await isChatMuted(chatId)) return;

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

    const chunks = splitMessage(aiReply, 3500);

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      const htmlChunk = markdownToTelegramHtml(chunk);
      const isFirst = i === 0;

      const currentOptions = {
        ...replyOptions,
        parse_mode: 'HTML',
        ...(isFirst && message.message_id ? { reply_parameters: { message_id: message.message_id } } : {}),
      };

      try {
        await ctx.api.sendMessage(chatId, htmlChunk, currentOptions);
      } catch (replyError) {
        const desc = String(replyError?.description || replyError?.message || '');
        if (desc.includes("can't parse entities")) {
          console.warn('[Telegram HTML Fallback] Entity parse error, retrying plain text:', desc);
          const plainOptions = {
            ...replyOptions,
            ...(isFirst && message.message_id ? { reply_parameters: { message_id: message.message_id } } : {}),
          };
          await ctx.api.sendMessage(chatId, chunk, plainOptions).catch(async () => {
            await ctx.api.sendMessage(chatId, chunk, replyOptions);
          });
        } else {
          // Fallback without reply_parameters if original message was deleted/inaccessible
          try {
            await ctx.api.sendMessage(chatId, htmlChunk, { ...replyOptions, parse_mode: 'HTML' });
          } catch (fallbackErr) {
            console.warn('[Telegram HTML Fallback] Retrying plain text:', fallbackErr?.description || fallbackErr?.message);
            await ctx.api.sendMessage(chatId, chunk, replyOptions);
          }
        }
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
      const commands = [
        { command: 'start', description: 'Overview and welcome intro' },
        { command: 'about', description: 'About Kael and credits' },
        { command: 'help', description: 'Command directory and guide' },
        { command: 'bits', description: 'Check Bits balance and rank' },
        { command: 'give', description: 'Transfer Bits to another player' },
        { command: 'rich', description: 'Wealth ranking leaderboard' },
        { command: 'daily', description: 'Claim 24-hour bonus' },
        { command: 'uno', description: 'Open multiplayer UNO game lobby' },
        { command: 'unojoin', description: 'Join current UNO game' },
        { command: 'unostart', description: 'Start open UNO lobby (Admin/Host)' },
        { command: 'unolb', description: 'Group UNO leaderboard (Wins & Win %)' },
        { command: 'unomodes', description: 'UNO game modes & rules' },
        { command: 'unosettings', description: 'Configure group UNO settings' },
        { command: 'unoend', description: 'End current UNO game (Admin/Host)' },
        { command: 'imposter', description: 'Open a new Imposter game lobby' },
        { command: 'imposterstart', description: 'Start the open Imposter lobby (Admin/Host)' },
        { command: 'imposterend', description: 'Cancel or end active Imposter game (Admin/Host)' },
        { command: 'new4', description: '4-letter Word Seek match' },
        { command: 'new5', description: '5-letter Word Seek match' },
        { command: 'new6', description: '6-letter Word Seek match' },
        { command: 'wordseekend', description: 'End current Word Seek game (Admin/Host)' },
        { command: 'wordseeklb', description: 'Word Seek leaderboard' },
        { command: 'keynes', description: 'Start Keynesian average contest' },
        { command: 'keyneslb', description: 'Keynesian leaderboard' },
        { command: 'quiz', description: 'Start a quiz (pick topic & difficulty)' },
        { command: 'quizblitz', description: 'Start a multi-question Blitz round' },
        { command: 'quizchallenge', description: 'Start a wagered Quiz pool (/quizchallenge <amt>)' },
        { command: 'quizend', description: 'End the active quiz/Blitz round' },
        { command: 'quizlb', description: 'View Quiz leaderboard (Group / Global)' },
        { command: 'quizstats', description: 'View your personal Quiz stats' },
        { command: 'smashorpass', description: 'Play Smash or Pass (/sop)' },
        { command: 'roulette', description: '1v1 Russian Roulette Bits duel' },
        { command: 'couple', description: "Reveal or roll today's Couple of the Day" },
        { command: 'shipping', description: 'Ship two random available members anytime' },
        { command: 'last', description: 'Last chosen couples' },
        { command: 'mystats', description: 'Your shipping stats' },
        { command: 'toggle', description: 'Toggle quiet mode (e.g. /toggle 15m, /toggle 2h)' },
        { command: 'keynestoggle', description: 'Toggle hourly Keynesian drops on/off' },
        { command: 'dailypoll', description: 'Configure daily Rate Today poll (Admin)' },
        { command: 'polltime', description: 'Set daily poll drop time in IST (Admin)' },
        { command: 'polltoggle', description: 'Toggle daily poll on/off (Admin)' },
        { command: 'mood', description: 'View your personal mood report from daily polls' },
        { command: 'wordhunt', description: 'Start Easy mode Word Hunt (random or themed)' },
        { command: 'wordhunthard', description: 'Start Hard mode Word Hunt (diagonal/reversed)' },
        { command: 'wordhuntthemes', description: 'Browse themes & pick difficulty' },
        { command: 'wordhunthint', description: 'Reveal hints for unfound words' },
        { command: 'wordhuntend', description: 'End the active Word Hunt game (Host/Admin/DM)' },
        { command: 'wordhuntlb', description: 'Show Word Hunt leaderboard' },
        { command: 'spellingbee', description: 'Start Spelling Bee word builder (/bee)' },
        { command: 'spellingbeeend', description: 'End active Spelling Bee round (/beeend)' },
        { command: 'spellingbeeleaderboard', description: 'Show Spelling Bee leaderboard (/beelb)' },
        { command: 'spellingbeerules', description: 'Show Spelling Bee rules & scoring (/beerules)' },
        { command: 'clear', description: 'Wipe chat memory context (Admin)' },
      ];

      const privateCommands = [
        ...commands,
        { command: 'cycle', description: 'Private menstrual cycle tracker (DM only)' },
      ];

      const groupCommands = [
        ...commands,
        { command: 'kmk', description: 'Play Kiss, Marry or Kill on a random group member' },
        { command: 'kmklb', description: 'Group Kiss, Marry & Kill leaderboard' },
      ];

      // Clear old scopes first so Telegram does not serve stale cached commands
      await Promise.all([
        bot.api.deleteMyCommands({ scope: { type: 'default' } }).catch(() => {}),
        bot.api.deleteMyCommands({ scope: { type: 'all_private_chats' } }).catch(() => {}),
        bot.api.deleteMyCommands({ scope: { type: 'all_chat_administrators' } }).catch(() => {}),
        bot.api.deleteMyCommands({ scope: { type: 'all_group_chats' } }).catch(() => {}),
        bot.api.deleteMyCommands({ scope: { type: 'chat', chat_id: ADMIN_ID } }).catch(() => {}),
      ]);

      await bot.api.setMyCommands(commands, {
        scope: { type: 'default' },
      });
      await bot.api.setMyCommands(privateCommands, {
        scope: { type: 'all_private_chats' },
      });
      await bot.api.setMyCommands(groupCommands, {
        scope: { type: 'all_chat_administrators' },
      });
      await bot.api.setMyCommands(groupCommands, {
        scope: { type: 'all_group_chats' },
      });
      await bot.api.setMyCommands(
        [
          ...privateCommands,
          { command: 'stats', description: 'Admin analytics & recent logs (IST)' },
          { command: 'backup', description: 'Force immediate JSON backup to channel' },
          { command: 'restore', description: 'Restore JSON backup by message ID' },
        ],
        { scope: { type: 'chat', chat_id: ADMIN_ID } }
      );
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
  await restoreFromBackupChannel(bot);
  await restoreActiveGamesOnStartup(bot.api);
  startDailyPollScheduler(bot);
  startCycleReminderScheduler(bot);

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