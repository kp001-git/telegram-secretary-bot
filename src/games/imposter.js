import crypto from 'crypto';
import { Composer, InlineKeyboard } from 'grammy';
import {
  getRandomImposterWord,
  recordImposterResult,
  deductBits,
  addBits,
  getUserEconomy,
  // Backward compatibility aliases if needed
  getRandomUndercoverWord,
  recordUndercoverResult,
} from '../db.js';
import { config } from '../config.js';

export const imposterComposer = new Composer();
export const undercoverComposer = imposterComposer; // Backward compatibility alias

// Active game sessions: chatId -> ImposterGameSession
export const activeImposterGames = new Map();
export const activeUndercoverGames = activeImposterGames; // Backward compatibility alias

// Pending Imposter guesses: userId -> { gameId, chatId }
export const pendingGuesses = new Map();

const DEV_FOOTER = 'dev: <a href="https://t.me/souldumpp">Soul</a>';
const ENTRY_FEE = 50; // 50 Bits per player
const LOBBY_IDLE_TIMEOUT_MS = 20 * 60 * 1000; // 20 minutes idle cleanup safeguard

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
export function escapeHtml(text) {
  if (!text) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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
  const session = activeImposterGames.get(String(chatId));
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
          console.error(`[Imposter] Failed to refund ${p.userId}:`, e.message)
        );
      }
    }
  }

  activeImposterGames.delete(String(chatId));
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
    ? session.players.map((p, i) => `${i + 1}. ${userLink(p.userId, p.fullName)} (-50 ⌬)`).join('\n')
    : 'No players joined yet.';

  const hostDisplay = userLink(session.hostUserId, session.hostName);

  return [
    '<b>IMPOSTER LOBBY</b>',
    '─────────────────────────────',
    `<b>Host:</b> ${hostDisplay}`,
    `<b>Players (${count}/10):</b>`,
    playerList,
    '',
    '<i>Tap Join below. Host or an admin can start once enough players join.</i>',
    '─────────────────────────────',
    DEV_FOOTER,
  ].join('\n');
}

/**
 * Build the lobby inline keyboard with clean 2-row layout.
 * Row 1: Join Game
 * Row 2: Start Game | Cancel
 */
function buildLobbyKeyboard(chatId, botUsername) {
  const cleanUsername = String(botUsername || 'Kaelg_Bot').replace(/^@/, '');
  const joinUrl = `https://t.me/${cleanUsername}?start=imp_join_${chatId}`;

  return new InlineKeyboard()
    .url('Join Game (50 ⌬)', joinUrl)
    .row()
    .text('Start Game', `imp_start_${chatId}`)
    .text('Cancel', `imp_cancel_${chatId}`);
}

/**
 * Render the single persistent Live Turn Dashboard card.
 */
function renderLiveDashboardText(session, secondsLeft = 90) {
  const lines = session.turnOrder.map((userId, idx) => {
    const player = session.players.find((p) => p.userId === userId);
    const pName = player ? player.fullName : 'Player';
    const clueEntry = session.clues.get(userId);

    if (clueEntry) {
      return `${idx + 1}. ${escapeHtml(pName)}: <i>"${escapeHtml(clueEntry)}"</i> ✓`;
    }
    if (idx === session.currentTurnIndex) {
      return `${idx + 1}. ${escapeHtml(pName)}: <i>Waiting...</i> (${secondsLeft}s)\n   ↳ <i>Reply to this card with your clue</i>`;
    }
    if (idx < session.currentTurnIndex) {
      return `${idx + 1}. ${escapeHtml(pName)}: <i>(Skipped)</i>`;
    }
    return `${idx + 1}. ${escapeHtml(pName)}: <i>Pending</i>`;
  });

  return [
    `<b>IMPOSTER</b> — Round ${session.roundNumber}`,
    '───────────────────────────────',
    `Category: <b>${escapeHtml(session.category || 'General')}</b> · Pot: <b>${session.pot} ⌬ Bits</b>`,
    '',
    '<b>Clues:</b>',
    lines.join('\n'),
    '───────────────────────────────',
    '<i>Spectators and dead players may chat freely.</i>',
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
      const msg = err.message || '';
      if (
        msg.includes('message is not modified') ||
        msg.includes('message to edit not found') ||
        msg.includes('specified new message content and reply markup are exactly the same')
      ) {
        // Suppress benign edit errors caused by identical payload or concurrent updates
        return;
      }
      console.warn(`[Imposter] Dashboard update warning: ${msg}`);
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
 * Create or open a new Imposter lobby in a group chat with entry fee deduction.
 */
export async function startImposterLobby(ctx) {
  const chatId = String(ctx.chat.id);
  const isGroup = ctx.chat.type === 'group' || ctx.chat.type === 'supergroup';

  if (!isGroup) {
    await ctx.reply('Imposter can only be played in group chats. Add Kael to your group and type /imposter to start.', {
      reply_parameters: { message_id: ctx.message?.message_id },
    });
    return;
  }

  if (activeImposterGames.has(chatId)) {
    await ctx.reply('An Imposter game is already in progress in this chat.', {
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
      `Insufficient balance. You need at least ${ENTRY_FEE} ⌬ Bits to host an Imposter match. Your balance: ${eco.bits} ⌬ Bits.`,
      {
        reply_parameters: { message_id: ctx.message?.message_id },
        parse_mode: 'HTML',
      }
    );
    return;
  }

  const deducted = await deductBits(hostUserId, ENTRY_FEE);
  if (!deducted) {
    await ctx.reply('Failed to deduct entry fee. Please try again.');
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

  activeImposterGames.set(chatId, session);

  // Idle safeguard: auto-cancel lobby silently after 20 minutes of inactivity
  session.lobbyTimer = setTimeout(async () => {
    const s = activeImposterGames.get(chatId);
    if (s && s.status === 'lobby') {
      try {
        if (s.messageId) {
          await ctx.api.deleteMessage(chatId, s.messageId).catch(() => {});
        }
      } catch {}
      await cleanUpGameSession(chatId, true);
    }
  }, LOBBY_IDLE_TIMEOUT_MS);

  const lobbyText = renderLobbyCard(session);
  const keyboard = buildLobbyKeyboard(chatId, botUsername);

  const sent = await ctx.reply(lobbyText, {
    parse_mode: 'HTML',
    reply_markup: keyboard,
    link_preview_options: { is_disabled: true },
    disable_web_page_preview: true,
  });

  session.messageId = sent.message_id;
}

// Backward compatibility alias
export const startUndercoverLobby = startImposterLobby;

/**
 * Handle user deep-link join (/start imp_join_<chatId> or uc_join_<chatId>) with entry fee deduction.
 */
export async function handleImposterJoin(ctx, chatId) {
  const session = activeImposterGames.get(String(chatId));

  if (!session || session.status !== 'lobby') {
    await ctx.reply('This game lobby has already started, ended, or does not exist.', {
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
    return;
  }

  const userId = ctx.from.id;
  const fullName = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' ') || ctx.from.first_name || 'Player';
  const username = ctx.from.username || '';

  if (!session.joiningLocks) {
    session.joiningLocks = new Set();
  }

  const alreadyJoined = session.players.some((p) => p.userId === userId);
  if (alreadyJoined || session.joiningLocks.has(userId)) {
    await ctx.reply(
      'You are already registered in this match. Return to the group chat.',
      { parse_mode: 'HTML' }
    );
    return;
  }

  session.joiningLocks.add(userId);

  try {
    if (session.players.length >= 10) {
      session.joiningLocks.delete(userId);
      await ctx.reply('This lobby is full (10 players maximum).');
      return;
    }

    // Deduct 50 Bits stake
    const eco = await getUserEconomy(userId);
    if (eco.bits < ENTRY_FEE) {
      session.joiningLocks.delete(userId);
      await ctx.reply(
        `Insufficient balance. You need at least ${ENTRY_FEE} ⌬ Bits to join this match. Your balance: ${eco.bits} ⌬ Bits.`,
        { parse_mode: 'HTML' }
      );
      return;
    }

    const deducted = await deductBits(userId, ENTRY_FEE);
    if (!deducted) {
      session.joiningLocks.delete(userId);
      await ctx.reply('Failed to deduct entry fee. Please try again.');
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
  } finally {
    session.joiningLocks.delete(userId);
  }

  // Update group lobby message
  const botUsername = await getBotUsername(ctx);
  const lobbyText = renderLobbyCard(session);
  const keyboard = buildLobbyKeyboard(chatId, botUsername);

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
    `Joined the Imposter match (-${ENTRY_FEE} ⌬ Bits).\nYour secret role will be sent here when the game starts. Return to the group chat.`
  );
}

// Backward compatibility alias
export const handleUndercoverJoin = handleImposterJoin;

/**
 * Handle user deep-link view role in DM (/start imp_view_<gameId>)
 */
export async function handleImposterRoleView(ctx, gameId) {
  let session = null;
  for (const s of activeImposterGames.values()) {
    if (s.gameId === gameId) {
      session = s;
      break;
    }
  }

  if (!session || session.status === 'ended') {
    await ctx.reply('This game has already ended or does not exist.');
    return;
  }

  const userId = ctx.from?.id;
  const player = session.players.find((p) => p.userId === userId);
  if (!player) {
    await ctx.reply('You are not registered in this match.');
    return;
  }

  const isImposter = session.imposterIds.includes(userId);
  if (isImposter) {
    const remaining = session.imposterGuessesLeft.get(userId) || 0;
    const imposterCard = [
      '<b>Role: Imposter</b>',
      `Category: <code>${escapeHtml(session.category)}</code>`,
      '───────────────────────────────',
      'Listen to group clues. You have 3 attempts to guess the secret word.',
    ].join('\n');

    const guessKb = new InlineKeyboard().text(`Make Guess (${remaining} left)`, `imp_guess_${session.gameId}`);
    await ctx.reply(imposterCard, {
      parse_mode: 'HTML',
      reply_markup: guessKb,
      link_preview_options: { is_disabled: true },
    });
  } else {
    const civilianCard = [
      `<b>Word:</b> <code>${escapeHtml(session.secretWord)}</code>`,
      `Category: ${escapeHtml(session.category)}`,
      '───────────────────────────────',
      'Reply to the turn card in the group with your clue when called.',
    ].join('\n');

    await ctx.reply(civilianCard, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
    });
  }
}

/**
 * Handle user deep-link vote in DM (/start imp_vote_<gameId>)
 */
export async function handleImposterVoteView(ctx, gameId) {
  let session = null;
  for (const s of activeImposterGames.values()) {
    if (s.gameId === gameId) {
      session = s;
      break;
    }
  }

  if (!session || session.status !== 'voting') {
    await ctx.reply('Voting is currently not active for this game.');
    return;
  }

  const userId = ctx.from?.id;
  const isAlive = session.players.some((p) => p.userId === userId && p.isAlive);
  if (!isAlive) {
    await ctx.reply('You are eliminated or not in this game.');
    return;
  }

  if (session.votes.has(userId)) {
    await ctx.reply('You have already submitted your vote for this round.');
    return;
  }

  const alivePlayers = session.players.filter((p) => p.isAlive);
  const voteKb = new InlineKeyboard();

  for (const target of alivePlayers) {
    if (target.userId !== userId) {
      voteKb.text(`Vote: ${target.fullName}`, `imp_vote_${session.gameId}_${target.userId}`).row();
    }
  }
  voteKb.text('Skip Vote', `imp_vote_${session.gameId}_skip`);

  const dmPrompt = [
    `<b>Cast Your Vote — Round ${session.roundNumber}</b>`,
    '───────────────────────────────',
    'Select the player you suspect is the Imposter:',
  ].join('\n');

  await ctx.reply(dmPrompt, {
    parse_mode: 'HTML',
    reply_markup: voteKb,
    link_preview_options: { is_disabled: true },
  });
}

/**
 * Start the Imposter match with First-Speaker Shield & Dynamic Imposter Scaling.
 */
export async function startImposterMatch(session, api) {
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
  const wordObj = await getRandomImposterWord();
  session.secretWord = wordObj.word;
  session.category = wordObj.category;

  const imposterSet = new Set(session.imposterIds);

  // 3. Send Secret Roles in Private DM
  for (const player of session.players) {
    const isImposter = imposterSet.has(player.userId);
    if (isImposter) {
      const imposterCard = [
        '<b>Role: Imposter</b>',
        `Category: <code>${escapeHtml(session.category)}</code>`,
        '───────────────────────────────',
        'Listen to group clues. You have 3 attempts to guess the secret word.',
      ].join('\n');

      const guessKb = new InlineKeyboard().text('Make Guess (3 left)', `imp_guess_${session.gameId}`);

      try {
        await api.sendMessage(player.userId, imposterCard, {
          parse_mode: 'HTML',
          reply_markup: guessKb,
          link_preview_options: { is_disabled: true },
          disable_web_page_preview: true,
        });
      } catch (dmErr) {
        console.warn(`[Imposter] Failed to send DM to imposter ${player.userId}: ${dmErr.message}`);
      }
    } else {
      const civilianCard = [
        `<b>Word:</b> <code>${escapeHtml(session.secretWord)}</code>`,
        `Category: ${escapeHtml(session.category)}`,
        '───────────────────────────────',
        'Reply to the turn card in the group with your clue when called.',
      ].join('\n');

      try {
        await api.sendMessage(player.userId, civilianCard, {
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
          disable_web_page_preview: true,
        });
      } catch (dmErr) {
        console.warn(`[Imposter] Failed to send DM to civilian ${player.userId}: ${dmErr.message}`);
      }
    }
  }

  // 4. Match Launch Notification in Group (Ping + DM Redirect Button)
  const botUsername = await getBotUsername(api);
  const cleanUsername = String(botUsername || 'Kaelg_Bot').replace(/^@/, '');
  const playerTags = session.players
    .map((p) => userLink(p.userId, p.fullName))
    .join(', ');

  const matchStartNotice = [
    '<b>Match Started</b>',
    '───────────────────────────────',
    'Check your direct chat with Kael for your secret assignment.',
    '',
    `Players: ${playerTags}`,
  ].join('\n');

  const matchStartKb = new InlineKeyboard()
    .url('View Role in DM', `https://t.me/${cleanUsername}?start=imp_view_${session.gameId}`);

  try {
    await api.sendMessage(session.chatId, matchStartNotice, {
      parse_mode: 'HTML',
      reply_markup: matchStartKb,
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  } catch (noticeErr) {
    console.warn(`[Imposter] Failed to send match start announcement: ${noticeErr.message}`);
  }

  // 5. Turn Order with First-Speaker Shield (Civilian ALWAYS speaks first in Round 1)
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

  // 6. Send Persistent Live Dashboard Card
  const dashboardText = renderLiveDashboardText(session, 90);
  try {
    const sent = await api.sendMessage(session.chatId, dashboardText, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
    session.dashboardMessageId = sent.message_id;
  } catch (err) {
    console.error('[Imposter] Failed to post dashboard card:', err.message);
  }

  await promptNextClueTurn(session, api);
}

// Backward compatibility alias
export const startUndercoverMatch = startImposterMatch;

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

  let secondsLeft = 90;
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

  // 90-second turn timeout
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
          await finalizeImposterGame(session, api, 'civilians', 'The Imposter was eliminated for AFK!');
          return;
        }
        if (aliveImposters.length >= aliveCivilians.length) {
          await finalizeImposterGame(session, api, 'imposters', 'Too few Civilians remain! The Imposters take over.');
          return;
        }
      }

      session.currentTurnIndex++;
      await promptNextClueTurn(session, api);
    } catch (timeoutErr) {
      console.error('[Imposter] Error handling clue timeout:', timeoutErr.message);
    }
  }, 90 * 1000);
}

/**
 * Handle incoming chat message in group during clue phase.
 * Updates dashboard inline with clue quote and ✓ checkmark.
 * Requires direct reply to the active dashboard message to prevent accidental clues.
 */
export async function handleImposterTurnMessage(ctx) {
  const chatId = String(ctx.chat.id);
  const session = activeImposterGames.get(chatId);
  if (!session || session.status !== 'clues') return false;

  const senderId = ctx.from?.id;
  if (!senderId) return false;

  const currentUserId = session.turnOrder[session.currentTurnIndex];
  if (senderId !== currentUserId) {
    // Non-active players or spectators can chat freely without interfering
    return false;
  }

  // Strict Reply-To Validation: message must reply to the active dashboard card
  const replyToMsgId = ctx.message?.reply_to_message?.message_id;
  if (session.dashboardMessageId && replyToMsgId !== session.dashboardMessageId) {
    // Banter or normal message without replying to the dashboard is ignored as a clue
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

// Backward compatibility alias
export const handleUndercoverTurnMessage = handleImposterTurnMessage;

/**
 * Handle Imposter tapping "Make Secret Guess" button in DM.
 */
imposterComposer.callbackQuery(/^(?:imp|uc)_guess_(.+)$/, async (ctx) => {
  const gameId = ctx.match[1];
  let session = null;
  for (const s of activeImposterGames.values()) {
    if (s.gameId === gameId) {
      session = s;
      break;
    }
  }

  if (!session || session.status === 'ended') {
    return ctx.answerCallbackQuery({ text: 'This game has already ended.', show_alert: true });
  }

  if (!session.imposterIds.includes(ctx.from.id)) {
    return ctx.answerCallbackQuery({ text: 'Only an Imposter can make secret guesses.', show_alert: true });
  }

  const remaining = session.imposterGuessesLeft.get(ctx.from.id) || 0;
  if (remaining <= 0) {
    return ctx.answerCallbackQuery({ text: 'No guesses left.', show_alert: true });
  }

  pendingGuesses.set(ctx.from.id, { gameId: session.gameId, chatId: session.chatId });
  await ctx.answerCallbackQuery({ text: 'Type your guess in this chat now.' });

  await ctx.reply(
    `<b>Enter Secret Guess</b>\nSend the secret word in your next message. You have ${remaining} attempts remaining.\nCategory: ${escapeHtml(session.category)}`,
    { parse_mode: 'HTML' }
  );
});

/**
 * Intercept incoming DM message from Imposter making a secret guess.
 */
export async function handleImposterGuess(ctx) {
  const userId = ctx.from.id;
  const guessInfo = pendingGuesses.get(userId);
  if (!guessInfo) return false;

  const session = activeImposterGames.get(guessInfo.chatId);
  if (!session || session.status === 'ended' || !session.imposterIds.includes(userId)) {
    pendingGuesses.delete(userId);
    return false;
  }

  const text = ctx.message?.text?.trim();
  if (!text || text.startsWith('/')) return false;

  pendingGuesses.delete(userId);

  const isCorrect = isWordMatch(text, session.secretWord);

  if (isCorrect) {
    await ctx.reply(`Correct. The secret word was: <b>${escapeHtml(session.secretWord)}</b>.`, {
      parse_mode: 'HTML',
    });

    await finalizeImposterGame(
      session,
      ctx.api,
      'imposters',
      `<b>Imposter Guess Correct</b>\nImposter <b>${escapeHtml(ctx.from.first_name)}</b> guessed the word: <b>${escapeHtml(session.secretWord)}</b>.`,
      true
    );
    return true;
  }

  // Decrement remaining guesses
  const curLeft = (session.imposterGuessesLeft.get(userId) || 3) - 1;
  session.imposterGuessesLeft.set(userId, Math.max(0, curLeft));

  if (curLeft > 0) {
    const guessKb = new InlineKeyboard().text(`Make Guess (${curLeft} left)`, `imp_guess_${session.gameId}`);
    await ctx.reply(
      `Incorrect guess. ${curLeft} attempt(s) remaining.`,
      { parse_mode: 'HTML', reply_markup: guessKb }
    );
  } else {
    await ctx.reply(
      'Incorrect guess. 0 attempts remaining. You must rely on voting rounds to survive.',
      { parse_mode: 'HTML' }
    );
  }

  return true;
}

// Backward compatibility alias
export const handleUndercoverImposterGuess = handleImposterGuess;

/**
 * Initiate Secret Voting Phase with Ephemeral Live Progress in Group.
 */
async function initiateVotingPhase(session, api) {
  session.status = 'voting';
  session.votes.clear();

  const alivePlayers = session.players.filter((p) => p.isAlive);
  const botUsername = await getBotUsername(api);
  const cleanUsername = String(botUsername || 'Kaelg_Bot').replace(/^@/, '');

  const groupAnnounce = [
    `<b>IMPOSTER</b> — Round ${session.roundNumber} Voting`,
    '───────────────────────────────',
    `Submitted: <b>0/${alivePlayers.length}</b> votes (60s remaining)`,
    '',
    DEV_FOOTER,
  ].join('\n');

  const voteKbGroup = new InlineKeyboard()
    .url('Cast Vote in DM', `https://t.me/${cleanUsername}?start=imp_vote_${session.gameId}`);

  try {
    const sent = await api.sendMessage(session.chatId, groupAnnounce, {
      parse_mode: 'HTML',
      reply_markup: voteKbGroup,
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
        voteKb.text(`Vote: ${target.fullName}`, `imp_vote_${session.gameId}_${target.userId}`).row();
      }
    }
    voteKb.text('Skip Vote', `imp_vote_${session.gameId}_skip`);

    const dmPrompt = [
      `<b>Cast Your Vote — Round ${session.roundNumber}</b>`,
      '───────────────────────────────',
      'Select the player you suspect is the Imposter:',
    ].join('\n');

    try {
      await api.sendMessage(voter.userId, dmPrompt, {
        parse_mode: 'HTML',
        reply_markup: voteKb,
        link_preview_options: { is_disabled: true },
        disable_web_page_preview: true,
      });
    } catch (dmErr) {
      console.warn(`[Imposter] Failed to send voting DM to ${voter.userId}: ${dmErr.message}`);
    }
  }

  // 60s voting timer
  session.votingTimer = setTimeout(async () => {
    try {
      await resolveVotingPhase(session, api);
    } catch (err) {
      console.error('[Imposter] Error in voting timer resolution:', err.message);
    }
  }, 60 * 1000);
}

/**
 * Handle secret vote callback in private DM with live anonymous progress updates.
 */
imposterComposer.callbackQuery(/^(?:imp|uc)_vote_([^_]+)_(.+)$/, async (ctx) => {
  const gameId = ctx.match[1];
  const target = ctx.match[2];

  let session = null;
  for (const s of activeImposterGames.values()) {
    if (s.gameId === gameId) {
      session = s;
      break;
    }
  }

  if (!session || session.status !== 'voting') {
    return ctx.answerCallbackQuery({ text: 'Voting is not active.', show_alert: true });
  }

  const voterId = ctx.from.id;
  const isAlive = session.players.some((p) => p.userId === voterId && p.isAlive);
  if (!isAlive) {
    return ctx.answerCallbackQuery({ text: 'You are not alive in this game.', show_alert: true });
  }

  if (session.votes.has(voterId)) {
    return ctx.answerCallbackQuery({ text: 'You have already voted.', show_alert: true });
  }

  session.votes.set(voterId, target);
  await ctx.answerCallbackQuery({ text: 'Vote recorded.' });

  try {
    await ctx.editMessageText('Vote recorded. Results will appear in the group chat.');
  } catch {}

  // Update group vote progress anonymously
  const aliveCount = session.players.filter((p) => p.isAlive).length;
  const votesCount = session.votes.size;
  const botUsername = await getBotUsername(ctx);
  const cleanUsername = String(botUsername || 'Kaelg_Bot').replace(/^@/, '');

  try {
    const groupText = [
      `<b>IMPOSTER</b> — Round ${session.roundNumber} Voting`,
      '───────────────────────────────',
      `Submitted: <b>${votesCount}/${aliveCount}</b> votes (60s remaining)`,
      '',
      DEV_FOOTER,
    ].join('\n');

    const voteKbGroup = new InlineKeyboard()
      .url('Cast Vote in DM', `https://t.me/${cleanUsername}?start=imp_vote_${session.gameId}`);

    await ctx.api.editMessageText(session.chatId, session.votingMessageId, groupText, {
      parse_mode: 'HTML',
      reply_markup: voteKbGroup,
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  } catch (err) {
    if (!err.message?.includes('message is not modified')) {
      // Suppress benign concurrent update collision
    }
  }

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
export async function resolveVotingPhase(session, api) {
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
      targetDisplay = 'skipped';
      voteTally.set('skip', (voteTally.get('skip') || 0) + 1);
    } else if (votedTarget) {
      const targetPlayer = session.players.find((p) => p.userId === Number(votedTarget));
      targetDisplay = `<b>${escapeHtml(targetPlayer?.fullName || 'Player')}</b>`;
      voteTally.set(votedTarget, (voteTally.get(votedTarget) || 0) + 1);
    }

    if (votedTarget === 'skip') {
      breakdownLines.push(`• ${escapeHtml(voter.fullName)} skipped`);
    } else {
      breakdownLines.push(`• ${escapeHtml(voter.fullName)} voted for ${targetDisplay}`);
    }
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
    const outcomeNote = isTie ? 'Vote tied. No player was eliminated.' : 'Majority skipped. No player was eliminated.';
    const tieMessage = [
      `<b>Voting Results (Round ${session.roundNumber})</b>`,
      '━━━━━━━━━━━━━━━━━━━━',
      breakdownLines.join('\n'),
      '━━━━━━━━━━━━━━━━━━━━',
      `${outcomeNote} Moving to next round.`,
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

    const dashboardText = renderLiveDashboardText(session, 90);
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
    ? `${escapeHtml(eliminatedPlayer.fullName)} was eliminated. (Role: Imposter)`
    : `${escapeHtml(eliminatedPlayer.fullName)} was eliminated. (Role: Civilian)`;

  const elimMessage = [
    `<b>Voting Results (Round ${session.roundNumber})</b>`,
    '━━━━━━━━━━━━━━━━━━━━',
    breakdownLines.join('\n'),
    '━━━━━━━━━━━━━━━━━━━━',
    elimLine,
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
    await finalizeImposterGame(
      session,
      api,
      'civilians',
      'All Imposters have been eliminated. Civilians win.'
    );
    return;
  }

  // Condition 2: Imposters equal or outnumber Civilians -> Imposters Win!
  if (aliveImposters.length >= aliveCivilians.length) {
    const imposterNames = session.players
      .filter((p) => session.imposterIds.includes(p.userId))
      .map((p) => userLink(p.userId, p.fullName))
      .join(', ');

    await finalizeImposterGame(
      session,
      api,
      'imposters',
      `Imposters equal or outnumber Civilians. Imposters win.\nImposters: ${imposterNames}`
    );
    return;
  }

  // Round continues
  session.roundNumber++;
  session.status = 'clues';
  session.turnOrder = session.players.filter((p) => p.isAlive).map((p) => p.userId);
  session.currentTurnIndex = 0;
  session.clues.clear();

  const dashboardText = renderLiveDashboardText(session, 90);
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
export async function finalizeImposterGame(session, api, winnerType, outcomeText, guessedWord = false) {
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
  await recordImposterResult({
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
    '<b>Imposter — Match Concluded</b>',
    '━━━━━━━━━━━━━━━━━━━━',
    outcomeText,
    '',
    `Secret Word: ${escapeHtml(session.secretWord)} (${escapeHtml(session.category)})`,
    `Imposters: ${imposterList}`,
    `Pot Won: ${pot} ⌬ Bits`,
    `Winners: ${winnerNames} (+${payoutPerWinner} ⌬ Bits each)`,
    '━━━━━━━━━━━━━━━━━━━━',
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

// Backward compatibility alias
export const finalizeUndercoverGame = finalizeImposterGame;

/**
 * Check if a user has authority to control (start/cancel) the Imposter game:
 * 1. Bot owner (ashenliving or process.env.OWNER_ID)
 * 2. Lobby host (session.hostUserId or session.hostId)
 * 3. Group administrator or creator
 */
export async function canControlLobby(ctx, session) {
  const userId = ctx.from?.id;
  if (!userId) return false;

  const username = (ctx.from?.username || '').toLowerCase();
  const ownerId = Number(process.env.OWNER_ID) || null;

  // Bot owner
  if (username === 'ashenliving' || (ownerId && userId === ownerId)) {
    return true;
  }

  // Lobby host
  if (
    (session.hostUserId && String(userId) === String(session.hostUserId)) ||
    (session.hostId && String(userId) === String(session.hostId))
  ) {
    return true;
  }

  // Group admin
  return await isGroupAdmin(ctx.api, session.chatId, userId);
}

/**
 * Shared Start Game Handler (for /startimposter command and imp_start callback).
 */
export async function handleStartImposter(ctx) {
  const chatId = String(ctx.chat?.id || ctx.match?.[1]);
  const session = activeImposterGames.get(chatId);

  const isCallback = Boolean(ctx.callbackQuery);

  if (!session) {
    const text = 'No active Imposter game in this chat.';
    if (isCallback) {
      return ctx.answerCallbackQuery({ text, show_alert: true });
    }
    return ctx.reply(text, { reply_parameters: { message_id: ctx.message?.message_id } });
  }

  if (session.status !== 'lobby') {
    const text = 'Game is already in progress.';
    if (isCallback) {
      return ctx.answerCallbackQuery({ text, show_alert: true });
    }
    return ctx.reply(text, { reply_parameters: { message_id: ctx.message?.message_id } });
  }

  const authorized = await canControlLobby(ctx, session);
  if (!authorized) {
    const text = 'Only the lobby host or group admins can start the game.';
    if (isCallback) {
      return ctx.answerCallbackQuery({ text, show_alert: true });
    }
    return ctx.reply(text, { reply_parameters: { message_id: ctx.message?.message_id } });
  }

  if (session.players.length < 3) {
    const text = `Need at least 3 players to start. Current: ${session.players.length}`;
    if (isCallback) {
      return ctx.answerCallbackQuery({ text, show_alert: true });
    }
    return ctx.reply(text, { reply_parameters: { message_id: ctx.message?.message_id } });
  }

  if (isCallback) {
    await ctx.answerCallbackQuery({ text: 'Starting Imposter match.' });
  }

  await startImposterMatch(session, ctx.api);
}

/**
 * Shared Cancel Game Handler (for /endimposter command and imp_cancel callback).
 */
export async function handleCancelImposter(ctx) {
  const chatId = String(ctx.chat?.id || ctx.match?.[1]);
  const session = activeImposterGames.get(chatId);

  const isCallback = Boolean(ctx.callbackQuery);

  if (!session) {
    const text = 'No active Imposter game in this chat.';
    if (isCallback) {
      return ctx.answerCallbackQuery({ text, show_alert: true });
    }
    return ctx.reply(text, { reply_parameters: { message_id: ctx.message?.message_id } });
  }

  const authorized = await canControlLobby(ctx, session);
  if (!authorized) {
    const text = 'Only the lobby host or group admins can cancel the game.';
    if (isCallback) {
      return ctx.answerCallbackQuery({ text, show_alert: true });
    }
    return ctx.reply(text, { reply_parameters: { message_id: ctx.message?.message_id } });
  }

  const callerName = ctx.from?.first_name || ctx.from?.username || 'Host/Admin';
  const callerMention = userLink(ctx.from?.id, callerName);

  await cleanUpGameSession(chatId, true);

  if (isCallback) {
    await ctx.answerCallbackQuery({ text: 'Game cancelled. All stakes refunded.' });
  }

  const endCard = [
    '<b>Imposter Game Cancelled</b>',
    '─────────────────────────────',
    `The lobby was closed by ${callerMention}.`,
  ].join('\n');

  if (isCallback && session.messageId) {
    try {
      await ctx.editMessageText(endCard, {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        disable_web_page_preview: true,
      });
      return;
    } catch {}
  }

  await ctx.reply(endCard, {
    parse_mode: 'HTML',
    reply_parameters: ctx.message?.message_id ? { message_id: ctx.message.message_id } : undefined,
    link_preview_options: { is_disabled: true },
    disable_web_page_preview: true,
  });
}

// ----------------- Command & Lobby Callback Listeners -----------------

imposterComposer.command(['imposter', 'imp', 'undercover', 'uc', 'spyfall'], async (ctx) => {
  await startImposterLobby(ctx);
});

imposterComposer.command(['startimposter', 'impstart'], async (ctx) => {
  if (ctx.chat?.type === 'private') return;
  await handleStartImposter(ctx);
});

imposterComposer.command(['endimposter', 'stopimposter', 'cancelgame', 'uccancel', 'impcancel'], async (ctx) => {
  if (ctx.chat?.type === 'private') return;
  await handleCancelImposter(ctx);
});

// Lobby: Start Game Button (imp_start_<chatId> or uc_start_<chatId>)
imposterComposer.callbackQuery(/^(?:imp|uc)_start_(.+)$/, async (ctx) => {
  await handleStartImposter(ctx);
});

// Lobby: Cancel Game Button (imp_cancel_<chatId> or uc_cancel_<chatId>)
imposterComposer.callbackQuery(/^(?:imp|uc)_cancel_(.+)$/, async (ctx) => {
  await handleCancelImposter(ctx);
});
