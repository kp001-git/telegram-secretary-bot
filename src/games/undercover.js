import crypto from 'crypto';
import { Composer, InlineKeyboard } from 'grammy';
import { getRandomUndercoverWord, recordUndercoverResult, deductBits, addBits, getUserEconomy } from '../db.js';
import { config } from '../config.js';

export const undercoverComposer = new Composer();

// Active game sessions: chatId -> UndercoverGameSession
export const activeUndercoverGames = new Map();

// Pending Imposter guesses: userId -> { gameId, chatId }
export const pendingGuesses = new Map();

const DEV_FOOTER = 'dev: <a href="https://t.me/souldumpp">Soul</a>';
const ENTRY_FEE = 50; // 50 Bits per player
const LOBBY_TIMEOUT_MS = 3 * 60 * 1000; // 3 minutes auto-abort

/**
 * Levenshtein distance calculation to allow typo tolerance (<= 1 edit distance).
 */
export function levenshteinDistance(a, b) {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));

  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (a[i - 1] === b[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1];
      } else {
        dp[i][j] = Math.min(
          dp[i - 1][j] + 1,     // deletion
          dp[i][j - 1] + 1,     // insertion
          dp[i - 1][j - 1] + 1  // substitution
        );
      }
    }
  }
  return dp[m][n];
}

/**
 * Normalize word guess: trim, lowercase, strip leading articles ("a", "an", "the").
 */
export function normalizeGuessWord(text) {
  let s = String(text || '').trim().toLowerCase();
  s = s.replace(/^(the|a|an)\s+/i, '').trim();
  s = s.replace(/[^a-z0-9]/g, '');
  return s;
}

/**
 * Compare guess against target word with normalization and Levenshtein <= 1.
 */
export function isWordMatch(guess, target) {
  const normGuess = normalizeGuessWord(guess);
  const normTarget = normalizeGuessWord(target);
  if (!normGuess || !normTarget) return false;
  if (normGuess === normTarget) return true;
  return levenshteinDistance(normGuess, normTarget) <= 1;
}

/**
 * Safely escape HTML characters.
 */
function escapeHtml(text) {
  if (!text) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Clickable Telegram user link.
 */
function userLink(userId, name) {
  const safeName = escapeHtml(name || 'Player');
  if (!userId) return safeName;
  return `<a href="tg://user?id=${userId}">${safeName}</a>`;
}

/**
 * Check whether a user is an administrator or creator in a specific chat.
 */
async function isGroupAdmin(api, chatId, userId) {
  if (!chatId || !userId) return false;
  try {
    const member = await api.getChatMember(chatId, userId);
    return member.status === 'creator' || member.status === 'administrator';
  } catch (err) {
    return false;
  }
}

/**
 * Get dynamic bot username.
 */
async function getBotUsername(apiOrCtx) {
  if (apiOrCtx?.me?.username) return apiOrCtx.me.username;
  try {
    const api = apiOrCtx?.api || (typeof apiOrCtx?.getMe === 'function' ? apiOrCtx : null);
    if (api) {
      const me = await api.getMe();
      if (me?.username) return me.username;
    }
  } catch {}
  return config.botUsername || 'Kaelg_Bot';
}

/**
 * Clean up all timers, refund bets if requested, and delete session.
 */
export async function cleanUpGameSession(chatId, refundBets = false) {
  const session = activeUndercoverGames.get(String(chatId));
  if (!session) return;

  if (session.lobbyTimer) clearTimeout(session.lobbyTimer);
  if (session.turnTimer) clearTimeout(session.turnTimer);
  if (session.turnTicker) clearInterval(session.turnTicker);
  if (session.votingTimer) clearTimeout(session.votingTimer);
  if (session.renderThrottleTimer) clearTimeout(session.renderThrottleTimer);

  // Remove pending guesses for this game
  for (const [uid, info] of pendingGuesses.entries()) {
    if (info.chatId === String(chatId)) {
      pendingGuesses.delete(uid);
    }
  }

  // Refund bets if aborted/cancelled and fee was deducted
  if (refundBets && session.pot > 0 && session.players?.length > 0) {
    for (const p of session.players) {
      if (p.feePaid) {
        await addBits(p.userId, p.username, p.fullName, ENTRY_FEE).catch((e) =>
          console.error(`[Undercover] Failed to refund ${p.userId}:`, e.message)
        );
      }
    }
  }

  activeUndercoverGames.delete(String(chatId));
}

/**
 * Determine number of imposters based on total player count:
 * 3-5 players: 1 Imposter
 * 6-8 players: 2 Imposters
 * 9+ players: 3 Imposters
 */
export function getImposterCount(playerCount) {
  if (playerCount >= 9) return 3;
  if (playerCount >= 6) return 2;
  return 1;
}

/**
 * Render the lobby invitation card.
 */
function renderLobbyCard(session) {
  const count = session.players.length;
  const playerList = count > 0
    ? session.players.map((p, i) => `${i + 1}. ${userLink(p.userId, p.fullName)} <i>(-50 ⌬)</i>`).join('\n')
    : '<i>No players joined yet. Tap the button below to join!</i>';

  const hostDisplay = userLink(session.hostUserId, session.hostName);

  return [
    '✦ <b>IMPOSTER</b> • <i>Secret Word Mystery</i>',
    '<blockquote>',
    `<b>Host:</b> ${hostDisplay}`,
    `⚔️ <b>Entry Stake:</b> <b>${ENTRY_FEE} ⌬ Bits</b>`,
    `💰 <b>Total Pot:</b> <b>${session.pot} ⌬ Bits</b> <i>(Winner takes all!)</i>`,
    '<b>Rules:</b> 1–3 Imposters are among you who do NOT know the secret word. Everyone gives clues, then votes to eliminate them!',
    '',
    `<b>Joined Players (${count}/10):</b>`,
    playerList,
    '',
    'Need at least 3 players (recommended 4+) to start.',
    '⏳ Auto-aborts in 3 minutes if unstarted.',
    '</blockquote>',
    '',
    DEV_FOOTER,
  ].join('\n');
}

/**
 * Build the lobby inline keyboard.
 */
function buildLobbyKeyboard(chatId, botUsername, canStart = false) {
  const cleanUsername = String(botUsername || 'Kaelg_Bot').replace(/^@/, '');
  const joinUrl = `https://t.me/${cleanUsername}?start=uc_join_${chatId}`;

  const kb = new InlineKeyboard()
    .url('🎭 Join Game (50 ⌬)', joinUrl)
    .row();

  if (canStart) {
    kb.text('🚀 Start Game', `uc_start_${chatId}`);
  }
  kb.text('❌ Cancel Game', `uc_cancel_${chatId}`);

  return kb;
}

/**
 * Render the single persistent Live Turn Dashboard card.
 */
function renderLiveDashboardText(session, secondsLeft = 60) {
  const lines = session.turnOrder.map((userId, idx) => {
    const player = session.players.find((p) => p.userId === userId);
    const pName = player ? player.fullName : 'Player';
    const clueEntry = session.clues.get(userId);

    if (clueEntry) {
      return `${idx + 1}. <b>${escapeHtml(pName)}</b>: <i>"${escapeHtml(clueEntry)}"</i> ✅`;
    }
    if (idx === session.currentTurnIndex) {
      return `${idx + 1}. <b>${escapeHtml(pName)}</b>: 🤔 Thinking (<b>${secondsLeft}s</b> remaining)...`;
    }
    if (idx < session.currentTurnIndex) {
      return `${idx + 1}. <b>${escapeHtml(pName)}</b>: <i>(Skipped)</i> ⚠️`;
    }
    return `${idx + 1}. <b>${escapeHtml(pName)}</b>: ⏳ Waiting`;
  });

  return [
    `🎮 <b>IMPOSTER — Round ${session.roundNumber} (Clue Phase)</b>`,
    '━━━━━━━━━━━━━━━━━━━━━',
    lines.join('\n'),
    '━━━━━━━━━━━━━━━━━━━━━',
    `💰 <b>Pot:</b> <b>${session.pot} ⌬ Bits</b> | 🎭 <b>Alive:</b> ${session.players.filter((p) => p.isAlive).length} players`,
    '',
    DEV_FOOTER,
  ].join('\n');
}

/**
 * Throttled live dashboard updater (at most once every 2 seconds).
 */
function scheduleDashboardUpdate(session, api, secondsLeft) {
  if (session.status !== 'clues' || !session.dashboardMessageId) return;

  session.latestSecondsLeft = secondsLeft;
  const now = Date.now();

  const doUpdate = async () => {
    session.lastDashboardEditTimestamp = Date.now();
    try {
      const text = renderLiveDashboardText(session, session.latestSecondsLeft);
      await api.editMessageText(session.chatId, session.dashboardMessageId, text, {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        disable_web_page_preview: true,
      });
    } catch (err) {
      if (!err.message?.includes('message is not modified')) {
        // Suppress benign edit errors
      }
    }
  };

  if (now - session.lastDashboardEditTimestamp >= 2000) {
    doUpdate();
  } else if (!session.renderThrottleTimer) {
    session.renderThrottleTimer = setTimeout(() => {
      session.renderThrottleTimer = null;
      doUpdate();
    }, 2000 - (now - session.lastDashboardEditTimestamp));
  }
}

/**
 * Create or open a new Undercover lobby in a group chat with entry fee deduction.
 */
export async function startUndercoverLobby(ctx) {
  const chatId = String(ctx.chat.id);
  const isGroup = ctx.chat.type === 'group' || ctx.chat.type === 'supergroup';

  if (!isGroup) {
    await ctx.reply('⚠️ Imposter can only be played in group chats. Add Kael to your group and type /imposter to start!', {
      reply_parameters: { message_id: ctx.message?.message_id },
    });
    return;
  }

  if (activeUndercoverGames.has(chatId)) {
    await ctx.reply('⚠️ There is already an active Imposter game in this chat! Complete or cancel it first.', {
      reply_parameters: { message_id: ctx.message?.message_id },
    });
    return;
  }

  const hostUserId = ctx.from?.id;
  const hostName = [ctx.from?.first_name, ctx.from?.last_name].filter(Boolean).join(' ') || ctx.from?.first_name || 'Host';
  const username = ctx.from?.username || '';

  // Host entry fee check & deduction
  const eco = await getUserEconomy(hostUserId);
  if (eco.bits < ENTRY_FEE) {
    await ctx.reply(
      `⚠️ <b>Insufficient Bits!</b> You need at least <b>${ENTRY_FEE} ⌬ Bits</b> to host an Imposter match. Your current balance is <b>${eco.bits} ⌬</b>. Play /quiz or claim /daily!`,
      {
        reply_parameters: { message_id: ctx.message?.message_id },
        parse_mode: 'HTML',
      }
    );
    return;
  }

  const deducted = await deductBits(hostUserId, ENTRY_FEE);
  if (!deducted) {
    await ctx.reply('⚠️ Failed to deduct entry fee. Please try again.');
    return;
  }

  const botUsername = await getBotUsername(ctx);
  const gameId = crypto.randomUUID().slice(0, 8);

  const session = {
    gameId,
    chatId,
    hostUserId: String(hostUserId),
    hostName,
    messageId: null,
    dashboardMessageId: null,
    status: 'lobby', // 'lobby' | 'clues' | 'voting' | 'ended'
    pot: ENTRY_FEE,
    players: [],     // Array of { userId, fullName, username, isAlive: true, consecutiveTimeouts: 0, feePaid: true }
    imposterIds: [], // Array of imposter userIds
    secretWord: null,
    category: null,
    imposterGuessesLeft: new Map(), // userId -> remaining guesses (3)
    turnOrder: [],   // Array of alive player userIds for the round
    currentTurnIndex: 0,
    roundNumber: 1,
    clues: new Map(), // userId -> clue string for the current round
    lobbyTimer: null,
    turnTimer: null,
    turnTicker: null,
    votingTimer: null,
    votes: new Map(), // voterUserId -> targetUserId | 'skip'
    votingMessageId: null,
    renderThrottleTimer: null,
    lastDashboardEditTimestamp: 0,
    latestSecondsLeft: 60,
  };

  // Host is player 1
  session.players.push({
    userId: hostUserId,
    fullName: hostName,
    username,
    isAlive: true,
    consecutiveTimeouts: 0,
    feePaid: true,
  });

  activeUndercoverGames.set(chatId, session);

  // Lobby 3-minute inactivity auto-abort timer
  session.lobbyTimer = setTimeout(async () => {
    const s = activeUndercoverGames.get(chatId);
    if (s && s.status === 'lobby') {
      try {
        if (s.messageId) {
          await ctx.api.deleteMessage(chatId, s.messageId).catch(() => {});
        }
      } catch {}
      await cleanUpGameSession(chatId, true);
    }
  }, LOBBY_TIMEOUT_MS);

  const lobbyText = renderLobbyCard(session);
  const keyboard = buildLobbyKeyboard(chatId, botUsername, false);

  const sent = await ctx.reply(lobbyText, {
    parse_mode: 'HTML',
    reply_markup: keyboard,
    link_preview_options: { is_disabled: true },
    disable_web_page_preview: true,
  });

  session.messageId = sent.message_id;
}

/**
 * Handle user deep-link join (/start uc_join_<chatId>) with entry fee deduction.
 */
export async function handleUndercoverJoin(ctx, chatId) {
  const session = activeUndercoverGames.get(String(chatId));

  if (!session || session.status !== 'lobby') {
    await ctx.reply('✦ <b>IMPOSTER</b>\n<blockquote>⚠️ This game lobby has already started, ended, or does not exist.</blockquote>', {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
    return;
  }

  const userId = ctx.from.id;
  const fullName = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' ') || ctx.from.first_name || 'Player';
  const username = ctx.from.username || '';

  const alreadyJoined = session.players.some((p) => p.userId === userId);

  if (alreadyJoined) {
    await ctx.reply(
      `✅ <b>You are already in the game!</b>\n<blockquote>Head back to the group chat and wait for the host to start.</blockquote>\n\n${DEV_FOOTER}`,
      { parse_mode: 'HTML' }
    );
    return;
  }

  if (session.players.length >= 10) {
    await ctx.reply('✦ <b>IMPOSTER</b>\n<blockquote>⚠️ Sorry, this lobby has reached the maximum of 10 players!</blockquote>', {
      parse_mode: 'HTML',
    });
    return;
  }

  // Deduct 50 Bits stake
  const eco = await getUserEconomy(userId);
  if (eco.bits < ENTRY_FEE) {
    await ctx.reply(
      `⚠️ <b>You need at least ${ENTRY_FEE} ⌬ Bits to join this Imposter match!</b>\nYour current balance: <b>${eco.bits} ⌬</b>.\nCheck your wallet with /bits or claim daily /daily!`,
      { parse_mode: 'HTML' }
    );
    return;
  }

  const deducted = await deductBits(userId, ENTRY_FEE);
  if (!deducted) {
    await ctx.reply('⚠️ Failed to deduct entry fee. Please try again.');
    return;
  }

  session.pot += ENTRY_FEE;
  session.players.push({
    userId,
    fullName,
    username,
    isAlive: true,
    consecutiveTimeouts: 0,
    feePaid: true,
  });

  // Update group lobby message
  const botUsername = await getBotUsername(ctx);
  const canStart = session.players.length >= 3;
  const lobbyText = renderLobbyCard(session);
  const keyboard = buildLobbyKeyboard(chatId, botUsername, canStart);

  try {
    await ctx.api.editMessageText(session.chatId, session.messageId, lobbyText, {
      parse_mode: 'HTML',
      reply_markup: keyboard,
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  } catch {}

  // Confirm in DM
  await ctx.reply(
    `✅ <b>You joined the Imposter game!</b> (-${ENTRY_FEE} ⌬)\n<blockquote>When the host starts the match, your secret role and instructions will be sent right here. Head back to the group chat!</blockquote>\n\n${DEV_FOOTER}`,
    {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    }
  );
}

/**
 * Start the Undercover match with First-Speaker Shield & Dynamic Imposter Scaling.
 */
export async function startUndercoverMatch(session, api) {
  if (session.status !== 'lobby') return;
  if (session.players.length < 3) return;

  if (session.lobbyTimer) {
    clearTimeout(session.lobbyTimer);
    session.lobbyTimer = null;
  }

  session.status = 'clues';

  // 1. Dynamic Imposter Scaling
  const playerCount = session.players.length;
  const numImposters = getImposterCount(playerCount);

  // Shuffle player indices to select imposters
  const indices = session.players.map((_, i) => i);
  for (let i = indices.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [indices[i], indices[j]] = [indices[j], indices[i]];
  }

  const imposterIndices = new Set(indices.slice(0, numImposters));
  session.imposterIds = session.players
    .filter((_, i) => imposterIndices.has(i))
    .map((p) => p.userId);

  // Initialize imposter guess counts (3 each)
  session.imposterGuessesLeft.clear();
  for (const impId of session.imposterIds) {
    session.imposterGuessesLeft.set(impId, 3);
  }

  // 2. Query random word
  const wordObj = await getRandomUndercoverWord();
  session.secretWord = wordObj.word;
  session.category = wordObj.category;

  const imposterSet = new Set(session.imposterIds);

  // 3. Send Secret Roles in Private DM
  for (const player of session.players) {
    const isImposter = imposterSet.has(player.userId);
    if (isImposter) {
      const imposterCard = [
        '✦ <b>IMPOSTER — SECRET ROLE</b>',
        '<blockquote>',
        '😈 <b>YOU ARE AN IMPOSTER!</b>',
        `Category: <b>${escapeHtml(session.category)}</b>`,
        `Total Imposters: <b>${numImposters}</b>`,
        '',
        'You do NOT know the secret word. Blend in, listen carefully to everyone\'s clues, and deduce the word! You have 3 secret guesses.',
        '</blockquote>',
        '',
        DEV_FOOTER,
      ].join('\n');

      const guessKb = new InlineKeyboard().text('🎯 Make Secret Guess (3 Left)', `uc_guess_${session.gameId}`);

      try {
        await api.sendMessage(player.userId, imposterCard, {
          parse_mode: 'HTML',
          reply_markup: guessKb,
          link_preview_options: { is_disabled: true },
          disable_web_page_preview: true,
        });
      } catch (dmErr) {
        console.warn(`[Undercover] Failed to send DM to imposter ${player.userId}: ${dmErr.message}`);
      }
    } else {
      const civilianCard = [
        '✦ <b>IMPOSTER — SECRET ROLE</b>',
        '<blockquote>',
        `🤫 <b>SECRET WORD:</b> <code>${escapeHtml(session.secretWord)}</code>`,
        `Category: <b>${escapeHtml(session.category)}</b>`,
        `Imposters Among You: <b>${numImposters}</b>`,
        '',
        'You are a <b>Civilian</b>! Give clever, subtle clues without giving the exact word away so the Imposter doesn\'t crack it.',
        '</blockquote>',
        '',
        DEV_FOOTER,
      ].join('\n');

      try {
        await api.sendMessage(player.userId, civilianCard, {
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
          disable_web_page_preview: true,
        });
      } catch (dmErr) {
        console.warn(`[Undercover] Failed to send DM to civilian ${player.userId}: ${dmErr.message}`);
      }
    }
  }

  // 4. Turn Order with First-Speaker Shield (Civilian ALWAYS speaks first in Round 1)
  const aliveOrder = session.players.filter((p) => p.isAlive).map((p) => p.userId);
  for (let i = aliveOrder.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [aliveOrder[i], aliveOrder[j]] = [aliveOrder[j], aliveOrder[i]];
  }

  // Shield: If slot 0 is an Imposter, swap with a random Civilian
  if (imposterSet.has(aliveOrder[0])) {
    const civilianIndices = [];
    for (let i = 1; i < aliveOrder.length; i++) {
      if (!imposterSet.has(aliveOrder[i])) {
        civilianIndices.push(i);
      }
    }
    if (civilianIndices.length > 0) {
      const swapIdx = civilianIndices[Math.floor(Math.random() * civilianIndices.length)];
      [aliveOrder[0], aliveOrder[swapIdx]] = [aliveOrder[swapIdx], aliveOrder[0]];
    }
  }

  session.turnOrder = aliveOrder;
  session.currentTurnIndex = 0;
  session.clues.clear();

  // 5. Send Persistent Live Dashboard Card
  const dashboardText = renderLiveDashboardText(session, 60);
  try {
    const sent = await api.sendMessage(session.chatId, dashboardText, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
    session.dashboardMessageId = sent.message_id;
  } catch (err) {
    console.error('[Undercover] Failed to post dashboard card:', err.message);
  }

  await promptNextClueTurn(session, api);
}

/**
 * Prompt next clue turn and run live countdown on the single dashboard card.
 */
async function promptNextClueTurn(session, api) {
  if (session.status !== 'clues') return;

  if (session.turnTimer) {
    clearTimeout(session.turnTimer);
    session.turnTimer = null;
  }
  if (session.turnTicker) {
    clearInterval(session.turnTicker);
    session.turnTicker = null;
  }

  // If all players have given a clue this round, initiate voting phase!
  if (session.currentTurnIndex >= session.turnOrder.length) {
    await initiateVotingPhase(session, api);
    return;
  }

  const currentUserId = session.turnOrder[session.currentTurnIndex];
  const player = session.players.find((p) => p.userId === currentUserId && p.isAlive);

  if (!player) {
    session.currentTurnIndex++;
    await promptNextClueTurn(session, api);
    return;
  }

  let secondsLeft = 60;
  scheduleDashboardUpdate(session, api, secondsLeft);

  // Countdown ticker: updates dashboard every 3 seconds to avoid rate limits
  session.turnTicker = setInterval(() => {
    secondsLeft -= 3;
    if (secondsLeft <= 0) {
      clearInterval(session.turnTicker);
      session.turnTicker = null;
      return;
    }
    scheduleDashboardUpdate(session, api, secondsLeft);
  }, 3000);

  // 60-second turn timeout
  session.turnTimer = setTimeout(async () => {
    try {
      if (session.turnTicker) {
        clearInterval(session.turnTicker);
        session.turnTicker = null;
      }

      player.consecutiveTimeouts = (player.consecutiveTimeouts || 0) + 1;

      if (player.consecutiveTimeouts >= 2) {
        player.isAlive = false;

        // Check if all imposters or civilians eliminated
        const aliveImposters = session.players.filter((p) => p.isAlive && session.imposterIds.includes(p.userId));
        const aliveCivilians = session.players.filter((p) => p.isAlive && !session.imposterIds.includes(p.userId));

        if (aliveImposters.length === 0) {
          await finalizeUndercoverGame(session, api, 'civilians', 'The Imposter was eliminated for AFK!');
          return;
        }
        if (aliveImposters.length >= aliveCivilians.length) {
          await finalizeUndercoverGame(session, api, 'imposters', 'Too few Civilians remain! The Imposters take over.');
          return;
        }
      }

      session.currentTurnIndex++;
      await promptNextClueTurn(session, api);
    } catch (timeoutErr) {
      console.error('[Undercover] Error handling clue timeout:', timeoutErr.message);
    }
  }, 60 * 1000);
}

/**
 * Handle incoming chat message in group during clue phase.
 * Updates dashboard inline with clue quote and ✅ checkmark.
 */
export async function handleUndercoverTurnMessage(ctx) {
  const chatId = String(ctx.chat.id);
  const session = activeUndercoverGames.get(chatId);
  if (!session || session.status !== 'clues') return false;

  const senderId = ctx.from?.id;
  if (!senderId) return false;

  const currentUserId = session.turnOrder[session.currentTurnIndex];
  if (senderId !== currentUserId) {
    // Non-active players or spectators can chat freely without interfering
    return false;
  }

  const text = ctx.message?.text?.trim();
  if (!text || text.startsWith('/')) return false;

  // Clear turn timers
  if (session.turnTimer) {
    clearTimeout(session.turnTimer);
    session.turnTimer = null;
  }
  if (session.turnTicker) {
    clearInterval(session.turnTicker);
    session.turnTicker = null;
  }

  const player = session.players.find((p) => p.userId === currentUserId);
  if (player) {
    player.consecutiveTimeouts = 0;
  }

  // Record clue quote (trimmed to 80 chars max for clean dashboard display)
  const displayClue = text.length > 80 ? text.slice(0, 77) + '...' : text;
  session.clues.set(currentUserId, displayClue);

  // Advance turn and prompt next player
  session.currentTurnIndex++;
  await promptNextClueTurn(session, ctx.api);
  return true;
}

/**
 * Handle Imposter tapping "Make Secret Guess" button in DM.
 */
undercoverComposer.callbackQuery(/^uc_guess_(.+)$/, async (ctx) => {
  const gameId = ctx.match[1];
  let session = null;
  for (const s of activeUndercoverGames.values()) {
    if (s.gameId === gameId) {
      session = s;
      break;
    }
  }

  if (!session || session.status === 'ended') {
    return ctx.answerCallbackQuery({ text: '⚠️ This game has already ended.', show_alert: true });
  }

  if (!session.imposterIds.includes(ctx.from.id)) {
    return ctx.answerCallbackQuery({ text: '⚠️ Only an Imposter can make secret guesses!', show_alert: true });
  }

  const remaining = session.imposterGuessesLeft.get(ctx.from.id) || 0;
  if (remaining <= 0) {
    return ctx.answerCallbackQuery({ text: '❌ No guesses left!', show_alert: true });
  }

  pendingGuesses.set(ctx.from.id, { gameId: session.gameId, chatId: session.chatId });
  await ctx.answerCallbackQuery({ text: 'Type your guess in this chat now!' });

  await ctx.reply(
    `🎯 <b>ENTER YOUR SECRET GUESS:</b>\n<blockquote>Send the secret word in your next message. You have <b>${remaining} attempts left</b>.\nCategory: <b>${escapeHtml(session.category)}</b></blockquote>`,
    { parse_mode: 'HTML' }
  );
});

/**
 * Intercept incoming DM message from Imposter making a secret guess.
 */
export async function handleUndercoverImposterGuess(ctx) {
  const userId = ctx.from.id;
  const guessInfo = pendingGuesses.get(userId);
  if (!guessInfo) return false;

  const session = activeUndercoverGames.get(guessInfo.chatId);
  if (!session || session.status === 'ended' || !session.imposterIds.includes(userId)) {
    pendingGuesses.delete(userId);
    return false;
  }

  const text = ctx.message?.text?.trim();
  if (!text || text.startsWith('/')) return false;

  pendingGuesses.delete(userId);

  const isCorrect = isWordMatch(text, session.secretWord);

  if (isCorrect) {
    await ctx.reply(`🎉 <b>BULLSEYE!</b> You guessed the secret word: <b>${escapeHtml(session.secretWord)}</b>!`, {
      parse_mode: 'HTML',
    });

    await finalizeUndercoverGame(
      session,
      ctx.api,
      'imposters',
      `🎯 <b>AN IMPOSTER CRACKED THE SECRET WORD!</b>\n\nImposter <b>${escapeHtml(ctx.from.first_name)}</b> correctly guessed the word: <b>${escapeHtml(session.secretWord)}</b>!`,
      true
    );
    return true;
  }

  // Decrement remaining guesses
  const curLeft = (session.imposterGuessesLeft.get(userId) || 3) - 1;
  session.imposterGuessesLeft.set(userId, Math.max(0, curLeft));

  if (curLeft > 0) {
    const guessKb = new InlineKeyboard().text(`🎯 Make Secret Guess (${curLeft} Left)`, `uc_guess_${session.gameId}`);
    await ctx.reply(
      `❌ <b>Wrong guess!</b> You have <b>${curLeft} attempt(s) remaining</b>. Listen closer to upcoming clues!`,
      { parse_mode: 'HTML', reply_markup: guessKb }
    );
  } else {
    await ctx.reply(
      '❌ <b>Wrong guess!</b> You have <b>0 attempts left</b>. You must now rely on blending in and surviving the votes!',
      { parse_mode: 'HTML' }
    );
  }

  return true;
}

/**
 * Initiate Secret Voting Phase with Ephemeral Live Progress in Group.
 */
async function initiateVotingPhase(session, api) {
  session.status = 'voting';
  session.votes.clear();

  const alivePlayers = session.players.filter((p) => p.isAlive);

  const groupAnnounce = [
    `✦ <b>IMPOSTER — VOTING PHASE (ROUND ${session.roundNumber})</b>`,
    '<blockquote>',
    '🗳 <b>Voting has begun!</b> Check your private DM with Kael to cast your secret vote for the Imposter.',
    '',
    `🗳 <b>Voting in progress...</b> (<b>0/${alivePlayers.length}</b> votes submitted)`,
    '⏳ Voting closes in <b>60 seconds</b>.',
    '</blockquote>',
    '',
    DEV_FOOTER,
  ].join('\n');

  try {
    const sent = await api.sendMessage(session.chatId, groupAnnounce, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
    session.votingMessageId = sent.message_id;
  } catch {}

  // Dispatch DM vote options to each alive player
  for (const voter of alivePlayers) {
    const voteKb = new InlineKeyboard();

    for (const target of alivePlayers) {
      if (target.userId !== voter.userId) {
        voteKb.text(`Vote: ${target.fullName}`, `uc_vote_${session.gameId}_${target.userId}`).row();
      }
    }
    voteKb.text('⚪ Skip / Abstain', `uc_vote_${session.gameId}_skip`);

    const dmPrompt = [
      `✦ <b>SECRET VOTE — ROUND ${session.roundNumber}</b>`,
      '<blockquote>',
      'Who do you believe is the <b>Imposter</b>? Cast your vote below:',
      '</blockquote>',
    ].join('\n');

    try {
      await api.sendMessage(voter.userId, dmPrompt, {
        parse_mode: 'HTML',
        reply_markup: voteKb,
        link_preview_options: { is_disabled: true },
        disable_web_page_preview: true,
      });
    } catch (dmErr) {
      console.warn(`[Undercover] Failed to send voting DM to ${voter.userId}: ${dmErr.message}`);
    }
  }

  // 60s voting timer
  session.votingTimer = setTimeout(async () => {
    try {
      await resolveVotingPhase(session, api);
    } catch (err) {
      console.error('[Undercover] Error in voting timer resolution:', err.message);
    }
  }, 60 * 1000);
}

/**
 * Handle secret vote callback in private DM with live anonymous progress updates.
 */
undercoverComposer.callbackQuery(/^uc_vote_([^_]+)_(.+)$/, async (ctx) => {
  const gameId = ctx.match[1];
  const target = ctx.match[2];

  let session = null;
  for (const s of activeUndercoverGames.values()) {
    if (s.gameId === gameId) {
      session = s;
      break;
    }
  }

  if (!session || session.status !== 'voting') {
    return ctx.answerCallbackQuery({ text: '⚠️ Voting is not active.', show_alert: true });
  }

  const voterId = ctx.from.id;
  const isAlive = session.players.some((p) => p.userId === voterId && p.isAlive);
  if (!isAlive) {
    return ctx.answerCallbackQuery({ text: '⚠️ You are not alive in this game.', show_alert: true });
  }

  if (session.votes.has(voterId)) {
    return ctx.answerCallbackQuery({ text: '⚠️ You have already cast your vote!', show_alert: true });
  }

  session.votes.set(voterId, target);
  await ctx.answerCallbackQuery({ text: 'Vote recorded!' });

  try {
    await ctx.editMessageText('✅ <b>Your vote has been cast!</b> Check the group chat for results.', {
      parse_mode: 'HTML',
    });
  } catch {}

  // Update group vote progress anonymously
  const aliveCount = session.players.filter((p) => p.isAlive).length;
  const votesCount = session.votes.size;

  try {
    const groupText = [
      `✦ <b>IMPOSTER — VOTING PHASE (ROUND ${session.roundNumber})</b>`,
      '<blockquote>',
      '🗳 <b>Voting has begun!</b> Check your private DM with Kael to cast your secret vote for the Imposter.',
      '',
      `🗳 <b>Voting in progress...</b> (<b>${votesCount}/${aliveCount}</b> votes submitted)`,
      '⏳ Voting closes in <b>60 seconds</b>.',
      '</blockquote>',
      '',
      DEV_FOOTER,
    ].join('\n');

    await ctx.api.editMessageText(session.chatId, session.votingMessageId, groupText, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  } catch {}

  // If all alive players have voted, resolve immediately!
  if (votesCount >= aliveCount) {
    if (session.votingTimer) {
      clearTimeout(session.votingTimer);
      session.votingTimer = null;
    }
    await resolveVotingPhase(session, ctx.api);
  }
});

/**
 * Tally votes and publish full transparent vote breakdown upon conclusion.
 */
async function resolveVotingPhase(session, api) {
  if (session.status !== 'voting') return;

  if (session.votingTimer) {
    clearTimeout(session.votingTimer);
    session.votingTimer = null;
  }

  const alivePlayers = session.players.filter((p) => p.isAlive);
  const voteTally = new Map(); // target -> count
  const breakdownLines = [];

  for (const voter of alivePlayers) {
    const votedTarget = session.votes.get(voter.userId);
    let targetDisplay = '<i>[No Vote]</i>';

    if (votedTarget === 'skip') {
      targetDisplay = '<b>[Abstain]</b>';
      voteTally.set('skip', (voteTally.get('skip') || 0) + 1);
    } else if (votedTarget) {
      const targetPlayer = session.players.find((p) => p.userId === Number(votedTarget));
      targetDisplay = `<b>${escapeHtml(targetPlayer?.fullName || 'Player')}</b>`;
      voteTally.set(votedTarget, (voteTally.get(votedTarget) || 0) + 1);
    }

    breakdownLines.push(`• ${escapeHtml(voter.fullName)} voted for ${targetDisplay}`);
  }

  // Find target with maximum votes
  let maxVotes = 0;
  let topTarget = null;
  let isTie = false;

  for (const [target, count] of voteTally.entries()) {
    if (count > maxVotes) {
      maxVotes = count;
      topTarget = target;
      isTie = false;
    } else if (count === maxVotes) {
      isTie = true;
    }
  }

  // Check if tie, skip won, or no majority
  if (isTie || !topTarget || topTarget === 'skip') {
    const outcomeNote = isTie ? '⚖️ <b>Vote was tied!</b> No player was eliminated.' : '⚪ <b>The majority voted to Skip!</b> No player was eliminated.';
    const tieMessage = [
      `🗳 <b>VOTING RESULTS (ROUND ${session.roundNumber}):</b>`,
      '━━━━━━━━━━━━━━━━━━━━━',
      breakdownLines.join('\n'),
      '━━━━━━━━━━━━━━━━━━━━━',
      `<blockquote>${outcomeNote}\nProceeding to the next round of clues!</blockquote>`,
      '',
      DEV_FOOTER,
    ].join('\n');

    try {
      await api.sendMessage(session.chatId, tieMessage, {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        disable_web_page_preview: true,
      });
    } catch {}

    // Advance to next clue round
    session.roundNumber++;
    session.status = 'clues';
    session.turnOrder = session.players.filter((p) => p.isAlive).map((p) => p.userId);
    session.currentTurnIndex = 0;
    session.clues.clear();

    const dashboardText = renderLiveDashboardText(session, 60);
    try {
      const sent = await api.sendMessage(session.chatId, dashboardText, {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        disable_web_page_preview: true,
      });
      session.dashboardMessageId = sent.message_id;
    } catch {}

    await promptNextClueTurn(session, api);
    return;
  }

  // Elimination
  const eliminatedUserId = Number(topTarget);
  const eliminatedPlayer = session.players.find((p) => p.userId === eliminatedUserId);

  if (!eliminatedPlayer) {
    session.roundNumber++;
    session.status = 'clues';
    session.currentTurnIndex = 0;
    session.clues.clear();
    await promptNextClueTurn(session, api);
    return;
  }

  eliminatedPlayer.isAlive = false;
  const isEliminatedImposter = session.imposterIds.includes(eliminatedUserId);

  const elimLine = isEliminatedImposter
    ? `🚨 <b>${escapeHtml(eliminatedPlayer.fullName)}</b> was voted out! (Role: <b>Imposter</b> 😈)`
    : `🚨 <b>${escapeHtml(eliminatedPlayer.fullName)}</b> was voted out! (Role: <b>Civilian</b> 💔)`;

  const elimMessage = [
    `🗳 <b>VOTING RESULTS (ROUND ${session.roundNumber}):</b>`,
    '━━━━━━━━━━━━━━━━━━━━━',
    breakdownLines.join('\n'),
    '━━━━━━━━━━━━━━━━━━━━━',
    `<blockquote>${elimLine}</blockquote>`,
    '',
    DEV_FOOTER,
  ].join('\n');

  try {
    await api.sendMessage(session.chatId, elimMessage, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  } catch {}

  // Check Win / Loss Conditions
  const aliveImposters = session.players.filter((p) => p.isAlive && session.imposterIds.includes(p.userId));
  const aliveCivilians = session.players.filter((p) => p.isAlive && !session.imposterIds.includes(p.userId));

  // Condition 1: All Imposters Eliminated -> Civilians Win!
  if (aliveImposters.length === 0) {
    await finalizeUndercoverGame(
      session,
      api,
      'civilians',
      '🎉 <b>ALL IMPOSTERS HAVE BEEN UNCOVERED!</b>\nThe Civilians successfully identified and eliminated all imposters!'
    );
    return;
  }

  // Condition 2: Imposters equal or outnumber Civilians -> Imposters Win!
  if (aliveImposters.length >= aliveCivilians.length) {
    const imposterNames = session.players
      .filter((p) => session.imposterIds.includes(p.userId))
      .map((p) => userLink(p.userId, p.fullName))
      .join(', ');

    await finalizeUndercoverGame(
      session,
      api,
      'imposters',
      `😈 <b>IMPOSTER VICTORY!</b>\nThe Imposters equal or outnumber the Civilians and seize control!\nImposters: ${imposterNames}`
    );
    return;
  }

  // Round continues
  session.roundNumber++;
  session.status = 'clues';
  session.turnOrder = session.players.filter((p) => p.isAlive).map((p) => p.userId);
  session.currentTurnIndex = 0;
  session.clues.clear();

  const dashboardText = renderLiveDashboardText(session, 60);
  try {
    const sent = await api.sendMessage(session.chatId, dashboardText, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
    session.dashboardMessageId = sent.message_id;
  } catch {}

  await promptNextClueTurn(session, api);
}

/**
 * Finalize the game session, award pot payouts, update stats, and clean up.
 */
async function finalizeUndercoverGame(session, api, winnerType, outcomeText, guessedWord = false) {
  session.status = 'ended';

  const imposterPlayers = session.players.filter((p) => session.imposterIds.includes(p.userId));
  const civilianPlayers = session.players.filter((p) => !session.imposterIds.includes(p.userId));

  let winners = [];
  let losers = [];

  if (winnerType === 'civilians') {
    winners = civilianPlayers.filter((p) => p.isAlive);
    losers = [...imposterPlayers, ...civilianPlayers.filter((p) => !p.isAlive)];
  } else {
    // Imposter victory
    winners = imposterPlayers.filter((p) => p.isAlive);
    if (winners.length === 0) winners = imposterPlayers; // fallback if all died
    losers = civilianPlayers;
  }

  // Wagering pot calculation: divide pot equally among alive winners
  const pot = Math.max(0, Number(session.pot || 0));
  const payoutPerWinner = winners.length > 0 ? Math.floor(pot / winners.length) : 0;

  // Record stats and distribute pot
  await recordUndercoverResult({
    winners,
    losers,
    imposterIds: session.imposterIds,
    guessedWord,
    chatId: session.chatId,
    payoutPerWinner,
  });

  const winnerNames = winners.map((w) => userLink(w.userId, w.fullName)).join(', ') || 'None';
  const imposterList = imposterPlayers.map((p) => userLink(p.userId, p.fullName)).join(', ');

  const finalCard = [
    '✦ <b>IMPOSTER — MATCH CONCLUDED</b> ✦',
    '<blockquote>',
    outcomeText,
    '',
    `Secret Word: <b>${escapeHtml(session.secretWord)}</b> (${escapeHtml(session.category)})`,
    `🎭 <b>Imposters:</b> ${imposterList}`,
    `💰 <b>Total Pot Won:</b> <b>${pot} ⌬ Bits</b>`,
    `👑 <b>Winners:</b> ${winnerNames} (<b>+${payoutPerWinner} ⌬ each</b>)`,
    '</blockquote>',
    '',
    DEV_FOOTER,
  ].join('\n');

  try {
    await api.sendMessage(session.chatId, finalCard, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  } catch {}

  await cleanUpGameSession(session.chatId, false);
}

// ----------------- Command & Lobby Callback Listeners -----------------

undercoverComposer.command(['imposter', 'undercover', 'uc', 'spyfall'], async (ctx) => {
  await startUndercoverLobby(ctx);
});

// Lobby: Start Game Button
undercoverComposer.callbackQuery(/^uc_start_(.+)$/, async (ctx) => {
  const chatId = ctx.match[1];
  const session = activeUndercoverGames.get(chatId);

  if (!session || session.status !== 'lobby') {
    return ctx.answerCallbackQuery({ text: '⚠️ Lobby is no longer active.', show_alert: true });
  }

  const userId = ctx.from.id;
  const isHost = String(userId) === String(session.hostUserId);
  const isAdmin = await isGroupAdmin(ctx.api, chatId, userId);

  if (!isHost && !isAdmin) {
    return ctx.answerCallbackQuery({
      text: '⚠️ Only the game host or group admins can start the game!',
      show_alert: true,
    });
  }

  if (session.players.length < 3) {
    return ctx.answerCallbackQuery({
      text: `⚠️ Need at least 3 players to start! Current: ${session.players.length}`,
      show_alert: true,
    });
  }

  await ctx.answerCallbackQuery({ text: 'Starting Imposter game!' });
  await startUndercoverMatch(session, ctx.api);
});

// Lobby: Cancel Game Button
undercoverComposer.callbackQuery(/^uc_cancel_(.+)$/, async (ctx) => {
  const chatId = ctx.match[1];
  const session = activeUndercoverGames.get(chatId);

  if (!session || session.status !== 'lobby') {
    return ctx.answerCallbackQuery({ text: '⚠️ Lobby is no longer active.', show_alert: true });
  }

  const userId = ctx.from.id;
  const isHost = String(userId) === String(session.hostUserId);
  const isAdmin = await isGroupAdmin(ctx.api, chatId, userId);

  if (!isHost && !isAdmin) {
    return ctx.answerCallbackQuery({
      text: '⚠️ Only the game host or group admins can cancel the game!',
      show_alert: true,
    });
  }

  await cleanUpGameSession(chatId, true);
  await ctx.answerCallbackQuery({ text: 'Game cancelled. All bets refunded.' });

  try {
    await ctx.editMessageText('✦ <b>IMPOSTER</b>\n<blockquote>🚫 Game was cancelled. All stakes have been refunded.</blockquote>', {
      parse_mode: 'HTML',
    });
  } catch {}
});
