import crypto from 'crypto';
import { Composer, InlineKeyboard } from 'grammy';
import { getRandomUndercoverWord, recordUndercoverResult } from '../db.js';
import { config } from '../config.js';

export const undercoverComposer = new Composer();

// Active game sessions: chatId -> UndercoverGameSession
export const activeUndercoverGames = new Map();

// Pending Imposter guesses: userId -> { gameId, chatId }
export const pendingGuesses = new Map();

const DEV_FOOTER = 'dev: <a href="https://t.me/souldumpp">Soul</a>';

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
 * Clean up all timers and references for a game session.
 */
export function cleanUpGameSession(chatId) {
  const session = activeUndercoverGames.get(String(chatId));
  if (session) {
    if (session.turnTimer) clearTimeout(session.turnTimer);
    if (session.votingTimer) clearTimeout(session.votingTimer);
    if (session.voteEditThrottleTimer) clearTimeout(session.voteEditThrottleTimer);

    // Remove pending guesses for this game
    for (const [uid, info] of pendingGuesses.entries()) {
      if (info.chatId === String(chatId)) {
        pendingGuesses.delete(uid);
      }
    }
    activeUndercoverGames.delete(String(chatId));
  }
}

/**
 * Render the lobby invitation card.
 */
function renderLobbyCard(session) {
  const count = session.players.length;
  const playerList = count > 0
    ? session.players.map((p, i) => `${i + 1}. ${userLink(p.userId, p.fullName)}`).join('\n')
    : '<i>No players joined yet. Tap the button below to join!</i>';

  const hostDisplay = userLink(session.hostUserId, session.hostName);

  return [
    '✦ <b>IMPOSTER</b> • <i>Secret Word Mystery</i>',
    '<blockquote>',
    `<b>Host:</b> ${hostDisplay}`,
    '<b>Rules:</b> 1 Imposter is among you who does NOT know the secret word. Everyone gives clues, then votes to eliminate the imposter!',
    '',
    `<b>Joined Players (${count}/10):</b>`,
    playerList,
    '',
    'Need at least 3 players (recommended 4+) to start.',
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
    .url('🎭 Join Game', joinUrl)
    .row();

  if (canStart) {
    kb.text('🚀 Start Game', `uc_start_${chatId}`);
  }
  kb.text('❌ Cancel Game', `uc_cancel_${chatId}`);

  return kb;
}

/**
 * Create or open a new Undercover lobby in a group chat.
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
  const botUsername = await getBotUsername(ctx);

  const gameId = crypto.randomUUID().slice(0, 8);

  const session = {
    gameId,
    chatId,
    hostUserId: String(hostUserId),
    hostName,
    messageId: null,
    status: 'lobby', // 'lobby' | 'clues' | 'voting' | 'ended'
    players: [],     // Array of { userId, fullName, username, isAlive: true, consecutiveTimeouts: 0 }
    imposterId: null,
    secretWord: null,
    category: null,
    imposterGuessesLeft: 3,
    turnOrder: [],   // Array of alive player userIds
    currentTurnIndex: 0,
    roundNumber: 1,
    turnTimer: null,
    votingTimer: null,
    votes: new Map(), // voterUserId -> targetUserId | 'skip'
    votingMessageId: null,
    voteEditThrottleTimer: null,
    lastVoteEditTimestamp: 0,
    eliminatedPlayers: new Set(), // Set of eliminated userIds (ghosts)
  };

  // Host joins automatically
  session.players.push({
    userId: hostUserId,
    fullName: hostName,
    username: ctx.from?.username || '',
    isAlive: true,
    consecutiveTimeouts: 0,
  });

  activeUndercoverGames.set(chatId, session);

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
 * Handle user deep-link join (/start uc_join_<chatId>).
 */
export async function handleUndercoverJoin(ctx, chatId) {
  const session = activeUndercoverGames.get(String(chatId));

  if (!session || session.status !== 'lobby') {
    await ctx.reply('✦ <b>UNDERCOVER</b>\n<blockquote>⚠️ This game lobby has already started, ended, or does not exist.</blockquote>', {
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

  if (!alreadyJoined) {
    if (session.players.length >= 10) {
      await ctx.reply('✦ <b>UNDERCOVER</b>\n<blockquote>⚠️ Sorry, this lobby has reached the maximum of 10 players!</blockquote>', {
        parse_mode: 'HTML',
      });
      return;
    }

    session.players.push({
      userId,
      fullName,
      username,
      isAlive: true,
      consecutiveTimeouts: 0,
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
  }

  // Confirm in DM
  await ctx.reply(
    `✅ <b>You joined the Imposter game!</b>\n<blockquote>When the host starts the match, your secret role and instructions will be sent right here. Head back to the group chat!</blockquote>\n\n${DEV_FOOTER}`,
    {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    }
  );
}

/**
 * Start the Undercover match (Transition from Lobby -> Clues).
 */
export async function startUndercoverMatch(session, api) {
  if (session.status !== 'lobby') return;
  if (session.players.length < 3) return;

  session.status = 'clues';

  // 1. Pick Imposter
  const imposterIndex = Math.floor(Math.random() * session.players.length);
  const imposter = session.players[imposterIndex];
  session.imposterId = imposter.userId;

  // 2. Query random word
  const wordObj = await getRandomUndercoverWord();
  session.secretWord = wordObj.word;
  session.category = wordObj.category;

  // 3. Send Secret Roles in Private DM
  for (const player of session.players) {
    const isImposter = player.userId === session.imposterId;
    if (isImposter) {
      const imposterCard = [
        '✦ <b>UNDERCOVER — SECRET ROLE</b>',
        '<blockquote>',
        '😈 <b>YOU ARE THE IMPOSTER!</b>',
        `Category: <b>${escapeHtml(session.category)}</b>`,
        '',
        'You do NOT know the secret word. Blend in, listen carefully to everyone\'s clues, and deduce the word! You have 3 secret guesses.',
        '</blockquote>',
        '',
        DEV_FOOTER,
      ].join('\n');

      const guessKb = new InlineKeyboard().text(
        `🎯 Make Secret Guess (${session.imposterGuessesLeft} Left)`,
        `uc_guess_${session.gameId}`
      );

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
        '✦ <b>UNDERCOVER — SECRET ROLE</b>',
        '<blockquote>',
        `🤫 <b>SECRET WORD:</b> <code>${escapeHtml(session.secretWord)}</code>`,
        `Category: <b>${escapeHtml(session.category)}</b>`,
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

  // 4. Notify group that roles have been distributed
  const startAnnounce = [
    '✦ <b>UNDERCOVER — GAME STARTED!</b>',
    '<blockquote>',
    '🎭 Roles & secret words have been dispatched to your private DMs with Kael!',
    `<b>Alive Players:</b> ${session.players.length}`,
    `<b>Imposters:</b> 1`,
    '',
    'Each player will now give <b>1 clue</b> in order. Keep clues subtle!',
    '</blockquote>',
    '',
    DEV_FOOTER,
  ].join('\n');

  try {
    await api.sendMessage(session.chatId, startAnnounce, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  } catch {}

  // 5. Initialize turn order (shuffled alive players)
  session.turnOrder = session.players.filter((p) => p.isAlive).map((p) => p.userId);
  // Fisher-Yates shuffle
  for (let i = session.turnOrder.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [session.turnOrder[i], session.turnOrder[j]] = [session.turnOrder[j], session.turnOrder[i]];
  }

  session.currentTurnIndex = 0;
  await promptNextClueTurn(session, api);
}

/**
 * Prompt the next player in the turn order to send their clue.
 */
async function promptNextClueTurn(session, api) {
  if (session.status !== 'clues') return;

  if (session.turnTimer) {
    clearTimeout(session.turnTimer);
    session.turnTimer = null;
  }

  // If all alive players have given a clue this round, initiate voting phase!
  if (session.currentTurnIndex >= session.turnOrder.length) {
    await initiateVotingPhase(session, api);
    return;
  }

  const currentUserId = session.turnOrder[session.currentTurnIndex];
  const player = session.players.find((p) => p.userId === currentUserId && p.isAlive);

  if (!player) {
    // Player not alive or found, skip to next
    session.currentTurnIndex++;
    await promptNextClueTurn(session, api);
    return;
  }

  const turnPrompt = [
    `✦ <b>CLUE ROUND ${session.roundNumber}</b>`,
    '<blockquote>',
    `👉 ${userLink(player.userId, player.fullName)}, it's your turn! Send your clue in the chat.`,
    '⏳ You have <b>60 seconds</b>.',
    '</blockquote>',
  ].join('\n');

  try {
    await api.sendMessage(session.chatId, turnPrompt, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  } catch {}

  // 60-second turn timeout
  session.turnTimer = setTimeout(async () => {
    try {
      player.consecutiveTimeouts = (player.consecutiveTimeouts || 0) + 1;

      if (player.consecutiveTimeouts >= 2) {
        // Eliminated for AFK
        player.isAlive = false;
        if (!session.eliminatedPlayers) session.eliminatedPlayers = new Set();
        session.eliminatedPlayers.add(player.userId);

        await api.sendMessage(
          session.chatId,
          `⏱ <b>${escapeHtml(player.fullName)}</b> timed out twice consecutively and has been eliminated for AFK!`,
          { parse_mode: 'HTML' }
        );

        // Check if eliminated player was imposter or civilian win/loss check
        if (player.userId === session.imposterId) {
          await finalizeUndercoverGame(session, api, 'civilians', 'The Imposter was eliminated for AFK!');
          return;
        }

        const aliveCivilians = session.players.filter((p) => p.isAlive && p.userId !== session.imposterId);
        if (aliveCivilians.length <= 1) {
          await finalizeUndercoverGame(session, api, 'imposter', 'Too few Civilians remain! The Imposter takes over.');
          return;
        }
      } else {
        await api.sendMessage(
          session.chatId,
          `⏱ Time expired for <b>${escapeHtml(player.fullName)}</b>! Skipping turn.`,
          { parse_mode: 'HTML' }
        );
      }

      session.currentTurnIndex++;
      await promptNextClueTurn(session, api);
    } catch (timeoutErr) {
      console.error('[Undercover] Error handling clue timeout:', timeoutErr.message);
    }
  }, 60 * 1000);
}

/**
 * Handle incoming chat message in group during Undercover match.
 * Clean, non-intrusive turn listener:
 * - Only intercepts messages as official clues if the sender is the active player during the clue phase.
 * - Everyone else (dead players, other alive players, non-participants, spectators) can speak freely without deletion or warnings.
 * - During the voting phase, group chat is completely untouched since voting occurs privately in DM.
 */
export async function handleUndercoverTurnMessage(ctx) {
  const chatId = String(ctx.chat.id);
  const session = activeUndercoverGames.get(chatId);
  if (!session || session.status !== 'clues') return false;

  const senderId = ctx.from?.id;
  if (!senderId) return false;

  const currentUserId = session.turnOrder[session.currentTurnIndex];
  if (senderId !== currentUserId) {
    // Not the active player: let message pass freely to general chat and bot pipeline
    return false;
  }

  const text = ctx.message?.text?.trim();
  if (!text || text.startsWith('/')) return false;

  // Clear turn timer
  if (session.turnTimer) {
    clearTimeout(session.turnTimer);
    session.turnTimer = null;
  }

  const player = session.players.find((p) => p.userId === currentUserId);
  if (player) {
    player.consecutiveTimeouts = 0;
  }

  // Advance turn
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

  if (ctx.from.id !== session.imposterId) {
    return ctx.answerCallbackQuery({ text: '⚠️ Only the Imposter can make secret guesses!', show_alert: true });
  }

  if (session.imposterGuessesLeft <= 0) {
    return ctx.answerCallbackQuery({ text: '❌ No guesses left!', show_alert: true });
  }

  pendingGuesses.set(ctx.from.id, { gameId: session.gameId, chatId: session.chatId });
  await ctx.answerCallbackQuery({ text: 'Type your guess in this chat now!' });

  await ctx.reply(
    `🎯 <b>ENTER YOUR SECRET GUESS:</b>\n<blockquote>Send the secret word in your next message. You have <b>${session.imposterGuessesLeft} attempts left</b>.\nCategory: <b>${escapeHtml(session.category)}</b></blockquote>`,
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
  if (!session || session.status === 'ended' || session.imposterId !== userId) {
    pendingGuesses.delete(userId);
    return false;
  }

  const text = ctx.message?.text?.trim();
  if (!text || text.startsWith('/')) return false;

  pendingGuesses.delete(userId);

  const isCorrect = isWordMatch(text, session.secretWord);

  if (isCorrect) {
    // Imposter cracks the secret word! Instant Imposter Victory!
    await ctx.reply(`🎉 <b>BULLSEYE!</b> You guessed the secret word: <b>${escapeHtml(session.secretWord)}</b>!`, {
      parse_mode: 'HTML',
    });

    await finalizeUndercoverGame(
      session,
      ctx.api,
      'imposter',
      `🎯 <b>THE IMPOSTER CRACKED THE SECRET WORD!</b>\n\nImposter <b>${escapeHtml(ctx.from.first_name)}</b> correctly guessed the word: <b>${escapeHtml(session.secretWord)}</b>!`,
      true
    );
    return true;
  }

  // Incorrect guess
  session.imposterGuessesLeft--;

  if (session.imposterGuessesLeft > 0) {
    const guessKb = new InlineKeyboard().text(
      `🎯 Make Secret Guess (${session.imposterGuessesLeft} Left)`,
      `uc_guess_${session.gameId}`
    );

    await ctx.reply(
      `❌ <b>Wrong guess!</b> You have <b>${session.imposterGuessesLeft} attempt(s) remaining</b>. Listen closer to upcoming clues!`,
      {
        parse_mode: 'HTML',
        reply_markup: guessKb,
      }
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
 * Initiate the Secret Voting Phase.
 */
async function initiateVotingPhase(session, api) {
  session.status = 'voting';
  session.votes.clear();

  const alivePlayers = session.players.filter((p) => p.isAlive);

  const groupAnnounce = [
    `✦ <b>UNDERCOVER — VOTING PHASE (ROUND ${session.roundNumber})</b>`,
    '<blockquote>',
    '🗳 <b>Voting has begun!</b> Check your private DM with Kael to cast your secret vote for the Imposter.',
    '',
    `Votes submitted: <b>0/${alivePlayers.length}</b>`,
    '⏳ Voting closes in <b>60 seconds</b>.',
    '</blockquote>',
    '',
    DEV_FOOTER,
  ].join('\n');

  let sent;
  try {
    sent = await api.sendMessage(session.chatId, groupAnnounce, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
    session.votingMessageId = sent.message_id;
  } catch {}

  // Dispatch DM vote options to each alive player
  for (const voter of alivePlayers) {
    const voteKb = new InlineKeyboard();

    // Add buttons for every other alive player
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
 * Handle secret vote callback in private DM (uc_vote_<gameId>_<targetUserId|skip>).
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

  // Update group vote progress with throttling (max once every 2 seconds)
  const aliveCount = session.players.filter((p) => p.isAlive).length;
  const votesCount = session.votes.size;
  const now = Date.now();

  const updateProgress = async () => {
    session.lastVoteEditTimestamp = Date.now();
    try {
      const groupText = [
        `✦ <b>UNDERCOVER — VOTING PHASE (ROUND ${session.roundNumber})</b>`,
        '<blockquote>',
        '🗳 <b>Voting has begun!</b> Check your private DM with Kael to cast your secret vote for the Imposter.',
        '',
        `Votes submitted: <b>${session.votes.size}/${aliveCount}</b>`,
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
  };

  if (now - session.lastVoteEditTimestamp >= 2000) {
    await updateProgress();
  } else if (!session.voteEditThrottleTimer) {
    session.voteEditThrottleTimer = setTimeout(async () => {
      session.voteEditThrottleTimer = null;
      await updateProgress();
    }, 2000 - (now - session.lastVoteEditTimestamp));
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
 * Tally votes and resolve the elimination or progress to next clue round.
 */
async function resolveVotingPhase(session, api) {
  if (session.status !== 'voting') return;

  if (session.votingTimer) {
    clearTimeout(session.votingTimer);
    session.votingTimer = null;
  }
  if (session.voteEditThrottleTimer) {
    clearTimeout(session.voteEditThrottleTimer);
    session.voteEditThrottleTimer = null;
  }

  const alivePlayers = session.players.filter((p) => p.isAlive);
  const voteTally = new Map(); // target -> count

  for (const [, target] of session.votes.entries()) {
    voteTally.set(target, (voteTally.get(target) || 0) + 1);
  }

  // Find max votes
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
    const tieMessage = [
      `✦ <b>VOTING RESULTS — ROUND ${session.roundNumber}</b>`,
      '<blockquote>',
      isTie
        ? '⚖️ <b>Vote was tied!</b> No player was eliminated.'
        : '⚪ <b>The majority voted to Skip!</b> No player was eliminated.',
      '',
      'Proceeding to the next round of clues!',
      '</blockquote>',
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
    await promptNextClueTurn(session, api);
    return;
  }

  // A player was selected for elimination
  const eliminatedUserId = Number(topTarget);
  const eliminatedPlayer = session.players.find((p) => p.userId === eliminatedUserId);

  if (!eliminatedPlayer) {
    // Fallback if player not found
    session.roundNumber++;
    session.status = 'clues';
    session.currentTurnIndex = 0;
    await promptNextClueTurn(session, api);
    return;
  }

  eliminatedPlayer.isAlive = false;
  if (!session.eliminatedPlayers) session.eliminatedPlayers = new Set();
  session.eliminatedPlayers.add(eliminatedUserId);

  // Check if eliminated player is the Imposter
  if (eliminatedUserId === session.imposterId) {
    const winMsg = [
      `✦ <b>VOTING RESULTS — ROUND ${session.roundNumber}</b>`,
      '<blockquote>',
      `🗳 <b>${escapeHtml(eliminatedPlayer.fullName)}</b> received the most votes (${maxVotes} votes) and was eliminated!`,
      '',
      '🎉 <b>THEY WERE THE IMPOSTER!</b>',
      'The Civilians successfully uncovered the imposter!',
      '</blockquote>',
    ].join('\n');

    await finalizeUndercoverGame(session, api, 'civilians', winMsg);
    return;
  }

  // A Civilian was eliminated
  const aliveCivilians = session.players.filter((p) => p.isAlive && p.userId !== session.imposterId);

  const elimMsg = [
    `✦ <b>VOTING RESULTS — ROUND ${session.roundNumber}</b>`,
    '<blockquote>',
    `🗳 <b>${escapeHtml(eliminatedPlayer.fullName)}</b> received the most votes (${maxVotes} votes) and was eliminated!`,
    '',
    '💔 <b>THEY WERE AN INNOCENT CIVILIAN!</b>',
    `Remaining Civilians: <b>${aliveCivilians.length}</b>`,
    '</blockquote>',
    '',
    DEV_FOOTER,
  ].join('\n');

  try {
    await api.sendMessage(session.chatId, elimMsg, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  } catch {}

  // Win condition check: If alive civilians <= 1, Imposter wins!
  if (aliveCivilians.length <= 1) {
    const imposterPlayer = session.players.find((p) => p.userId === session.imposterId);
    const imposterWinMsg = [
      '✦ <b>GAME OVER — IMPOSTER VICTORY!</b>',
      '<blockquote>',
      '😈 The Civilians failed to uncover the Imposter in time!',
      `The Imposter was: <b>${escapeHtml(imposterPlayer?.fullName || 'Imposter')}</b>!`,
      `The secret word was: <b>${escapeHtml(session.secretWord)}</b> (${escapeHtml(session.category)})`,
      '</blockquote>',
    ].join('\n');

    await finalizeUndercoverGame(session, api, 'imposter', imposterWinMsg);
    return;
  }

  // Continue to next clue round
  session.roundNumber++;
  session.status = 'clues';
  session.turnOrder = session.players.filter((p) => p.isAlive).map((p) => p.userId);
  session.currentTurnIndex = 0;
  await promptNextClueTurn(session, api);
}

/**
 * Finalize the game session, award Bits, update stats, and clean up.
 */
async function finalizeUndercoverGame(session, api, winnerType, outcomeText, guessedWord = false) {
  session.status = 'ended';

  const imposterPlayer = session.players.find((p) => p.userId === session.imposterId);
  const civilianPlayers = session.players.filter((p) => p.userId !== session.imposterId);

  let winners = [];
  let losers = [];

  if (winnerType === 'civilians') {
    winners = civilianPlayers.filter((p) => p.isAlive);
    losers = [imposterPlayer, ...civilianPlayers.filter((p) => !p.isAlive)].filter(Boolean);
  } else {
    winners = imposterPlayer ? [imposterPlayer] : [];
    losers = civilianPlayers;
  }

  // Atomically record stats and payout Bits via db
  await recordUndercoverResult({
    winners,
    losers,
    imposterId: session.imposterId,
    guessedWord,
    chatId: session.chatId,
  });

  const winnerNames = winners.map((w) => userLink(w.userId, w.fullName)).join(', ') || 'None';
  const rewardNote = winnerType === 'imposter' ? '+150 ⌬ Bits' : '+60 ⌬ Bits each';

  const finalCard = [
    '✦ <b>UNDERCOVER — MATCH CONCLUDED</b> ✦',
    '<blockquote>',
    outcomeText,
    '',
    `Secret Word: <b>${escapeHtml(session.secretWord)}</b> (${escapeHtml(session.category)})`,
    `👑 <b>Winners:</b> ${winnerNames} (<b>${rewardNote}</b>)`,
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

  cleanUpGameSession(session.chatId);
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

  await ctx.answerCallbackQuery({ text: 'Starting Undercover game!' });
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

  cleanUpGameSession(chatId);
  await ctx.answerCallbackQuery({ text: 'Game cancelled.' });

  try {
    await ctx.editMessageText('✦ <b>UNDERCOVER</b>\n<blockquote>🚫 Game was cancelled.</blockquote>', {
      parse_mode: 'HTML',
    });
  } catch {}
});

