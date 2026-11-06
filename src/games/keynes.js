import crypto from 'crypto';
import { Composer, InlineKeyboard } from 'grammy';
import OpenAI from 'openai';
import {
  db,
  getActiveGroupChatIds,
  saveActiveKeynesGame,
  updateActiveKeynesGameMessageId,
  updateActiveKeynesGameStatus,
  getActiveKeynesGame,
  saveKeynesPick,
  getKeynesPicks,
  getOpenKeynesGameForChat,
  getAllOpenKeynesGames,
  addBits,
  deductBits,
  getUserEconomy,
} from '../db.js';
import { config } from '../config.js';

export const keynesComposer = new Composer();

// Optional Groq LLM instance for witty Kael game roasts
const groq = config.groqApiKey
  ? new OpenAI({
    apiKey: config.groqApiKey,
    baseURL: 'https://api.groq.com/openai/v1',
  })
  : null;

/**
 * Initialize or ensure all Keynesian Beauty Contest database tables exist.
 */
export async function initKeynesDb(database = db) {
  if (typeof database.execute === 'function') {
    await database.execute(`
      CREATE TABLE IF NOT EXISTS keynes_leaderboard (
        user_id INTEGER PRIMARY KEY,
        username TEXT,
        full_name TEXT,
        wins INTEGER DEFAULT 0,
        games_played INTEGER DEFAULT 0
      );
    `);
    await database.execute(`
      CREATE TABLE IF NOT EXISTS keynes_group_stats (
        chat_id TEXT NOT NULL,
        user_id INTEGER NOT NULL,
        username TEXT,
        full_name TEXT,
        wins INTEGER DEFAULT 0,
        games_played INTEGER DEFAULT 0,
        PRIMARY KEY (chat_id, user_id)
      );
    `);
    await database.execute(`
      CREATE TABLE IF NOT EXISTS keynes_active_chats (
        chat_id TEXT PRIMARY KEY,
        title TEXT,
        type TEXT,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
    `);
    await database.execute(`
      CREATE TABLE IF NOT EXISTS active_keynes_games (
        game_id TEXT PRIMARY KEY,
        chat_id TEXT NOT NULL,
        message_id INTEGER,
        host_user_id TEXT NOT NULL,
        host_name TEXT,
        status TEXT DEFAULT 'open',
        is_automated INTEGER DEFAULT 0,
        bet_amount INTEGER DEFAULT 0,
        created_at INTEGER NOT NULL
      );
    `);
    await database.execute(`
      CREATE TABLE IF NOT EXISTS keynes_picks (
        game_id TEXT NOT NULL,
        user_id INTEGER NOT NULL,
        display_name TEXT NOT NULL,
        username TEXT,
        pick INTEGER NOT NULL,
        PRIMARY KEY (game_id, user_id)
      );
    `);
  }
}

export const setupKeynesDb = initKeynesDb;

// Initialize on module load
initKeynesDb().catch((err) => console.error('Failed to init Keynes DB:', err.message));

/**
 * Record game results atomically for both World and Group leaderboards.
 */
export async function recordGameResults(chatId, participants, winnerSet) {
  const statements = [];

  for (const p of participants) {
    const isWinner = winnerSet.has(p.userId) ? 1 : 0;
    const username = p.username ? String(p.username).trim() : null;
    const fullName = p.fullName || p.name || 'Anonymous';

    // 1. Global / World Leaderboard
    statements.push({
      sql: `
        INSERT INTO keynes_leaderboard (user_id, username, full_name, wins, games_played)
        VALUES (?, ?, ?, ?, 1)
        ON CONFLICT(user_id) DO UPDATE SET
          username = COALESCE(excluded.username, keynes_leaderboard.username),
          full_name = excluded.full_name,
          wins = keynes_leaderboard.wins + excluded.wins,
          games_played = keynes_leaderboard.games_played + 1
      `,
      args: [p.userId, username, fullName, isWinner],
    });

    // 2. Group Leaderboard (if chat exists)
    if (chatId) {
      statements.push({
        sql: `
          INSERT INTO keynes_group_stats (chat_id, user_id, username, full_name, wins, games_played)
          VALUES (?, ?, ?, ?, ?, 1)
          ON CONFLICT(chat_id, user_id) DO UPDATE SET
            username = COALESCE(excluded.username, keynes_group_stats.username),
            full_name = excluded.full_name,
            wins = keynes_group_stats.wins + excluded.wins,
            games_played = keynes_group_stats.games_played + 1
        `,
        args: [String(chatId), p.userId, username, fullName, isWinner],
      });
    }
  }

  if (statements.length > 0) {
    await db.batch(statements, 'write');
  }
}

/**
 * In-memory active session cache and user input tracking.
 * Always backed by Turso SQLite persistence.
 */
export const games = new Map();
export const userStateMap = new Map();

// Global cached bot username to guarantee reliable deep-link URLs
let cachedBotUsername = config.botUsername || '';

const DEV_FOOTER = 'dev: <a href="https://t.me/souldumpp">Soul</a>';

/**
 * Check whether a user is an administrator or creator in a specific chat.
 */
async function isGroupAdmin(api, chatId, userId) {
  if (!chatId || !userId) return false;
  try {
    const member = await api.getChatMember(chatId, userId);
    return member.status === 'creator' || member.status === 'administrator';
  } catch (err) {
    console.error(`Admin check failed in chat ${chatId} for user ${userId}:`, err.message);
    return false;
  }
}

/**
 * Safely escape HTML characters for Telegram parse_mode: 'HTML'.
 */
function escapeHtml(text) {
  if (!text) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Create a clickable Telegram profile link that opens the user's profile on tap.
 */
function userLink(userId, name) {
  const safeName = escapeHtml(name || 'Anonymous');
  if (!userId) return safeName;
  return `<a href="tg://user?id=${userId}">${safeName}</a>`;
}

/**
 * Compute player badge and title based on their wins and games played.
 */
export function getPlayerBadge(wins = 0, gamesPlayed = 0) {
  if (wins >= 20) return { icon: '👑', title: 'Grandmaster' };
  if (wins >= 10) return { icon: '🧠', title: 'Mind Reader' };
  if (wins >= 5) return { icon: '♟️', title: 'Strategist' };
  if (wins >= 3) return { icon: '🎯', title: 'Sharp' };
  if (wins >= 1) return { icon: '🎲', title: 'Contender' };
  if (gamesPlayed >= 3 && wins === 0) return { icon: '🤡', title: 'Unlucky' };
  return { icon: '🐣', title: 'Novice' };
}

/**
 * Compute an award badge for the winner based on target accuracy.
 */
export function getMatchBadge(delta) {
  if (delta === 0) return '🎯 Bullseye (Exact Match)';
  if (delta <= 0.5) return '🎯 Dead Center';
  if (delta <= 1.5) return '🧠 Telepathic';
  if (delta <= 3.0) return '♟️ Calculated';
  return '🏆 Crowd Whisperer';
}

/**
 * Generate a witty, analytical Kael roast / commentary on the match results.
 */
async function generateKaelCommentary({ average, target, winners, outlier, count }) {
  const fallbacks = [
    outlier && outlier.pick >= 75
      ? `${escapeHtml(outlier.name)} picked ${outlier.pick} in a ⅔ contest... wild optimism for completely ignoring game theory.`
      : null,
    outlier && outlier.pick <= 5 && target > 20
      ? `${escapeHtml(outlier.name)} went straight to zero-level Nash equilibrium. Unfortunately for you, humans have egos.`
      : null,
    target >= 40
      ? "An average this elevated proves everyone drastically overestimated each other's IQ."
      : null,
    target <= 15
      ? 'Everyone tried to out-meta each other so aggressively you almost collapsed into single digits.'
      : null,
    winners.length > 1
      ? 'A tied victory between mindreaders. You two shared a single brain cell this round.'
      : `${escapeHtml(winners[0]?.name || 'Winner')} effortlessly anticipated the herd. Clean psychological work.`,
    'A textbook study in mass coordination and mild chaos. Curious little specimens.',
  ].filter(Boolean);

  const defaultFallback = fallbacks[Math.floor(Math.random() * fallbacks.length)];

  if (!groq) return defaultFallback;

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3500);

    const winnerStr = winners.map((w) => `${w.name} (picked ${w.pick})`).join(', ');
    const outlierStr = outlier ? `${outlier.name} (picked ${outlier.pick})` : 'none';

    const prompt = `You are Kael, a 22-year-old witty, nonchalant, lowkey cynical observer of internet chaos.
A Keynesian Beauty Contest mini-game just concluded in a group chat (rule: players guess 0-100, target is 2/3 of average).
Game stats:
- Total Players: ${count}
- Group Average: ${average.toFixed(2)}
- 2/3 Target: ${target.toFixed(2)}
- Winner(s): ${winnerStr}
- Farthest Outlier: ${outlierStr}

Write a sharp, punchy 1-2 sentence witty commentary or roast about how the players tried to read each other's minds. Keep it strictly under 25 words. Don't use quotation marks or intro phrases. Stay in character as Kael.`;

    const res = await groq.chat.completions.create(
      {
        model: config.modelName || 'openai/gpt-oss-120b',
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.8,
        max_tokens: 60,
      },
      { signal: controller.signal }
    );

    clearTimeout(timeoutId);
    const reply = res.choices?.[0]?.message?.content?.trim();
    if (reply) {
      return escapeHtml(reply.replace(/^["']|["']$/g, ''));
    }
  } catch (err) {
    // Fall back cleanly if Groq API times out or errors
  }

  return defaultFallback;
}

/**
 * Dynamically and reliably resolve the bot's username without brackets or 'undefined'.
 */
export async function getBotUsername(apiOrCtx) {
  if (apiOrCtx?.me?.username) {
    cachedBotUsername = apiOrCtx.me.username;
    return cachedBotUsername;
  }
  if (cachedBotUsername) {
    return cachedBotUsername;
  }
  try {
    const api = apiOrCtx?.api || (typeof apiOrCtx?.getMe === 'function' ? apiOrCtx : null);
    if (api) {
      const me = await api.getMe();
      if (me?.username) {
        cachedBotUsername = me.username;
        return cachedBotUsername;
      }
    }
  } catch (err) {
    console.error('Error fetching bot info in getBotUsername:', err.message);
  }
  return config.botUsername || 'Kaelg_Bot';
}

/**
 * Render the lobby message body with quote UI and clickable profile links.
 */
function renderLobbyMessage(session) {
  const count = session.picks ? session.picks.size : 0;
  const participantLines =
    count > 0
      ? Array.from(session.picks.values())
        .map((p) => `• ${userLink(p.userId, p.name)} <i>(Picked)</i>`)
        .join('\n')
      : '• <i>No picks yet. Tap below to pick!</i>';

  const hostDisplay = session.hostUserId && session.hostUserId !== 'SYSTEM'
    ? userLink(session.hostUserId, session.hostName)
    : `<b>${escapeHtml(session.hostName || 'Kael (Hourly Drop)')}</b>`;

  const durationNote = session.isAutomated
    ? '⏳ Auto-closes in 60 minutes (or when revealed).'
    : '⏳ Auto-closes in 10 minutes.';

  const betLines = session.betAmount > 0
    ? [
        `⚔️ <b>Bet Entry:</b> <b>${session.betAmount} ⌬</b> per player`,
        `💰 <b>Current Pot:</b> <b>${session.betAmount * count} ⌬</b> <i>(Winner takes all!)</i>`,
        '',
      ]
    : [];

  return [
    '✦ <b>KEYNES</b>' + (session.betAmount > 0 ? ' • <b>DUEL ARENA</b>' : ''),
    '<blockquote><b>Host:</b> ' + hostDisplay,
    '<b>Rule:</b> Guess ⅔ of the group average (0–100).',
    '<b>Status:</b> Open <i>(Picks are secret!)</i>',
    ...betLines,
    `<b>Participants (${count}):</b>`,
    participantLines,
    '',
    durationNote + '</blockquote>',
    '',
    DEV_FOOTER,
  ].join('\n');
}

/**
 * Construct the inline keyboard for a game lobby with verified valid bot username.
 */
function buildLobbyKeyboard(gameId, botUsername) {
  const cleanUsername = (botUsername || config.botUsername || 'Kaelg_Bot').replace(/^@/, '').trim();
  const deepLink = `https://t.me/${cleanUsername}?start=keynes_${gameId}`;

  return new InlineKeyboard()
    .url('🔢 Pick a Number', deepLink)
    .row()
    .text('🏆 Reveal Results', `keynes_reveal_${gameId}`)
    .text('❌ Cancel Game', `keynes_cancel_${gameId}`);
}

/**
 * Construct the inline keyboard for the Group vs World Leaderboard.
 */
function buildLeaderboardKeyboard(chatId, activeView = 'group') {
  const isGroup = activeView === 'group';
  const targetId = chatId || 'global';
  return new InlineKeyboard()
    .text(isGroup ? '• 👥 Group •' : '👥 Group', `keynes_lb:group:${targetId}`)
    .text(!isGroup ? '• 🌍 World •' : '🌍 World', `keynes_lb:world:${targetId}`);
}

/**
 * Load or populate a game session from in-memory cache or Turso persistence.
 */
export async function getOrLoadGameSession(gameId) {
  let session = games.get(gameId);
  if (session) {
    if (!session.picks || session.picks.size === 0) {
      session.picks = await getKeynesPicks(gameId);
    }
    return session;
  }

  // Fallback to querying Turso SQLite
  const dbGame = await getActiveKeynesGame(gameId);
  if (!dbGame) return null;

  const picks = await getKeynesPicks(gameId);

  session = {
    gameId: dbGame.gameId,
    chatId: dbGame.chatId,
    messageId: dbGame.messageId,
    hostUserId: dbGame.hostUserId,
    hostName: dbGame.hostName,
    isAutomated: dbGame.isAutomated,
    isHourly: Boolean(dbGame.isAutomated),
    betAmount: Number(dbGame.betAmount || 0),
    createdAt: dbGame.createdAt,
    status: dbGame.status,
    picks,
    expireTimer: null,
    debounceTimer: null,
  };

  games.set(gameId, session);
  return session;
}

/**
 * Core result calculation & final message publisher.
 * Reusable for both manual reveal (button) and auto-reveal timer.
 */
export async function finalizeGameSession(session, api) {
  if (session.status !== 'open') return;

  session.status = 'closed';
  await updateActiveKeynesGameStatus(session.gameId, 'closed');

  if (session.expireTimer) {
    clearTimeout(session.expireTimer);
    session.expireTimer = null;
  }
  if (session.debounceTimer) {
    clearTimeout(session.debounceTimer);
    session.debounceTimer = null;
  }

  // Remove from active in-memory games map
  games.delete(session.gameId);

  // Reload picks from Turso to guarantee 100% accuracy across restarts
  const picksFromDb = await getKeynesPicks(session.gameId);
  if (picksFromDb && picksFromDb.size > 0) {
    session.picks = picksFromDb;
  }

  const isHourly = Boolean(session.isAutomated || session.isHourly);
  const minRequired = isHourly ? 1 : 2;
  const currentCount = session.picks ? session.picks.size : 0;

  if (currentCount < minRequired) {
    // If it was a duel/bet game, refund any players who deposited their bet
    if (session.betAmount > 0 && session.picks && session.picks.size > 0) {
      for (const p of session.picks.values()) {
        addBits(p.userId, p.username, p.fullName || p.name, session.betAmount).catch((e) =>
          console.error('Failed to refund expired duel bet in Keynes:', e.message)
        );
      }
    }

    // If nobody participated (0 picks) and it's an hourly / automated drop, silently delete message to prevent clutter
    if (currentCount === 0 && isHourly && session.messageId) {
      try {
        await api.deleteMessage(session.chatId, session.messageId);
      } catch (delErr) {
        console.error('Failed to delete empty automated Keynes game message:', delErr.message);
      }
      return;
    }

    // Manual game with < 2 players (or non-deleted hourly)
    const expiredCard = [
      '✦ <b>KEYNES</b>',
      '<blockquote>⏳ <b>Game cancelled:</b> Not enough players joined.</blockquote>',
      '',
      DEV_FOOTER,
    ].join('\n');

    try {
      await api.editMessageText(session.chatId, session.messageId, expiredCard, {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        disable_web_page_preview: true,
      });
    } catch (err) {
      if (!err.message?.includes('message is not modified')) {
        console.error('Failed to update expired Keynes message:', err.message);
      }
    }
    return;
  }

  // Handle single-player Hourly Drop scoring
  if (isHourly && currentCount === 1) {
    const picksArray = Array.from(session.picks.values());
    const soloWinner = picksArray[0];
    const targetValue = Math.round(soloWinner.pick * (2 / 3)); // Target is 2/3 of their guess

    const winnerSet = new Set([soloWinner.userId]);
    try {
      await recordGameResults(session.chatId, picksArray, winnerSet);
    } catch (dbErr) {
      console.error('Error saving solo Keynes game stats to SQLite:', dbErr.message);
    }

    // Award Bits (+50 ⌬ or duel pot if any)
    const rewardBits = session.betAmount > 0 ? session.betAmount : 50;
    await addBits(soloWinner.userId, soloWinner.username, soloWinner.fullName || soloWinner.name, rewardBits).catch((e) =>
      console.error('Failed to credit solo winner bits in Keynes:', e.message)
    );

    const soloWinnerName = userLink(soloWinner.userId, soloWinner.fullName || soloWinner.name);
    const soloCard = [
      '✦ <b>KEYNESIAN DROP RESULTS</b> ✦',
      '<blockquote>' +
        `Target (⅔ of avg): <b>${targetValue}</b>\n\n` +
        `🥇 <b>${soloWinnerName}</b> picked <b>${soloWinner.pick}</b> and takes the solo drop! (+${rewardBits} ⌬)` +
        '</blockquote>',
      '',
      DEV_FOOTER,
    ].join('\n');

    try {
      await api.editMessageText(session.chatId, session.messageId, soloCard, {
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [] },
        link_preview_options: { is_disabled: true },
        disable_web_page_preview: true,
      });
    } catch (err) {
      if (!err.message?.includes('message is not modified')) {
        console.error('Failed to edit solo Keynes drop message:', err.message);
        try {
          await api.sendMessage(session.chatId, soloCard, {
            parse_mode: 'HTML',
            link_preview_options: { is_disabled: true },
            disable_web_page_preview: true,
          });
        } catch {}
      }
    }
    return;
  }

  // Calculate results (handles single-player or multi-player)
  const picksArray = Array.from(session.picks.values());
  const count = picksArray.length;
  const sum = picksArray.reduce((acc, p) => acc + p.pick, 0);
  const average = sum / count;
  const target = Number(((2 / 3) * average).toFixed(2));

  // Compute absolute delta for each player
  const playersWithDelta = picksArray.map((p) => {
    const delta = Number(Math.abs(p.pick - target).toFixed(2));
    return { ...p, delta };
  });

  // Sort by delta ascending (closest to target first)
  playersWithDelta.sort((a, b) => a.delta - b.delta);

  const minDelta = playersWithDelta[0].delta;
  const winners = playersWithDelta.filter((p) => p.delta === minDelta);
  const winnerSet = new Set(winners.map((w) => w.userId));
  const outlier = playersWithDelta[playersWithDelta.length - 1];

  // Update SQLite / Turso leaderboard atomically (both World & Group)
  try {
    await recordGameResults(session.chatId, picksArray, winnerSet);
  } catch (dbErr) {
    console.error('Error saving Keynes game stats to SQLite:', dbErr.message);
  }

  // Assign ranking medals based on distinct delta ranks
  const uniqueDeltas = [...new Set(playersWithDelta.map((p) => p.delta))];
  const medalMap = new Map();
  if (uniqueDeltas[0] !== undefined) medalMap.set(uniqueDeltas[0], ' 🥇');
  if (uniqueDeltas[1] !== undefined) medalMap.set(uniqueDeltas[1], ' 🥈');
  if (uniqueDeltas[2] !== undefined) medalMap.set(uniqueDeltas[2], ' 🥉');

  // Award Bits (⌬):
  // If it's a Duel / Bet game (betAmount > 0):
  // Total pot = betAmount * count. Winner(s) split the entire pot!
  // If standard casual round (betAmount === 0): Winner +50 ⌬ (all tied), Runner-up +20 ⌬ (if >= 3 unique deltas exist)
  const bitsRewardMap = new Map();
  const isBetGame = Number(session.betAmount) > 0;
  const totalPot = isBetGame ? session.betAmount * count : 0;

  if (isBetGame) {
    const potPerWinner = Math.floor(totalPot / winners.length);
    for (const w of winners) {
      bitsRewardMap.set(w.userId, potPerWinner);
      addBits(w.userId, w.username, w.fullName || w.name, potPerWinner).catch((e) =>
        console.error('Failed to credit bet pot in Keynes duel:', e.message)
      );
    }
  } else {
    if (uniqueDeltas[0] !== undefined) {
      for (const p of playersWithDelta.filter((pl) => pl.delta === uniqueDeltas[0])) {
        bitsRewardMap.set(p.userId, 50);
        addBits(p.userId, p.username, p.fullName || p.name, 50).catch((e) =>
          console.error('Failed to credit winner bits in Keynes:', e.message)
        );
      }
    }

    if (uniqueDeltas.length >= 3 && uniqueDeltas[1] !== undefined) {
      for (const p of playersWithDelta.filter((pl) => pl.delta === uniqueDeltas[1])) {
        bitsRewardMap.set(p.userId, 20);
        addBits(p.userId, p.username, p.fullName || p.name, 20).catch((e) =>
          console.error('Failed to credit runner-up bits in Keynes:', e.message)
        );
      }
    }
  }

  const submissionLines = playersWithDelta
    .map((p) => {
      const medal = medalMap.get(p.delta) || '';
      const bitsReward = bitsRewardMap.has(p.userId) ? ` — <b>+${bitsRewardMap.get(p.userId)} ⌬</b>` : '';
      return `${userLink(p.userId, p.name)}: <b>${p.pick}</b> (Δ ${p.delta.toFixed(2)})${medal}${bitsReward}`;
    })
    .join('\n');

  let winnerSummary = '';
  if (winners.length === 1) {
    winnerSummary = `${userLink(winners[0].userId, winners[0].name)} picked <b>${winners[0].pick}</b>\nClosest by <b>${minDelta.toFixed(2)}</b>`;
  } else {
    winnerSummary = `${winners.map((w) => `${userLink(w.userId, w.name)} picked <b>${w.pick}</b>`).join(', ')}\nClosest by <b>${minDelta.toFixed(2)}</b>`;
  }

  const winnerNames = winners.map((w) => userLink(w.userId, w.name)).join(', ');
  const matchAward = count === 1 ? '🎯 Lone Wolf' : getMatchBadge(minDelta);

  // Generate Kael AI commentary or roast
  const commentary = count === 1
    ? `Solo player guessing against the void. Respect the hustle, but invite some friends next time.`
    : await generateKaelCommentary({ average, target, winners, outlier, count });

  const resultsCard = [
    '✦ <b>KEYNES</b>' + (isBetGame ? ' • <b>DUEL ARENA RESULTS</b>' : ''),
    '<blockquote><b>Picks</b>',
    submissionLines,
    '',
    `<b>${count} player${count > 1 ? 's' : ''}</b>`,
    isBetGame ? `💰 <b>Total Pot Won:</b> <b>${totalPot} ⌬</b>` : '',
    `Average <b>${average.toFixed(2)}</b>`,
    `⅔ target <b>${target.toFixed(2)}</b>`,
    '',
    winnerSummary,
    `👑 <b>Winner${winners.length > 1 ? 's' : ''}:</b> ${winnerNames}`,
    `🎖️ <b>Award:</b> <i>${matchAward}</i>`,
    '',
    `💬 <b>Kael:</b> <i>"${commentary}"</i></blockquote>`,
    '',
    DEV_FOOTER,
  ].filter(Boolean).join('\n');

  try {
    await api.editMessageText(session.chatId, session.messageId, resultsCard, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  } catch (err) {
    if (!err.message?.includes('message is not modified')) {
      console.error('Failed to edit Keynes results message:', err.message);
      try {
        await api.sendMessage(session.chatId, resultsCard, {
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
          disable_web_page_preview: true,
        });
      } catch { }
    }
  }
}

/**
 * Programmatically or manually start a Keynesian Beauty Contest game session.
 * Persists the game to Turso and starts the 10-minute timer.
 */
export async function createGameSession(api, { chatId, hostUserId = null, hostName = 'Kael (Automated Drop)', isAutomated = false, isHourly = false, betAmount = 0 }) {
  const isHourlyGame = Boolean(isHourly || isAutomated || hostUserId === 'SYSTEM' || !hostUserId);

  // If this is an hourly drop, clean up any previous active hourly drop in this chat first
  if (isHourlyGame) {
    let oldSession = null;
    for (const s of games.values()) {
      if (String(s.chatId) === String(chatId) && s.status === 'open') {
        oldSession = s;
        break;
      }
    }

    if (!oldSession) {
      const dbGame = await getOpenKeynesGameForChat(chatId);
      if (dbGame) {
        oldSession = await getOrLoadGameSession(dbGame.gameId);
      }
    }

    if (oldSession && oldSession.status === 'open') {
      const picks = await getKeynesPicks(oldSession.gameId);
      const pickCount = picks ? picks.size : 0;

      if (pickCount === 0) {
        if (oldSession.messageId) {
          try {
            await api.deleteMessage(oldSession.chatId, oldSession.messageId);
          } catch (delErr) {
            console.error('Failed to pre-delete open empty Keynes drop message:', delErr.message);
          }
        }
        oldSession.status = 'closed';
        await updateActiveKeynesGameStatus(oldSession.gameId, 'closed');
        if (oldSession.expireTimer) clearTimeout(oldSession.expireTimer);
        games.delete(oldSession.gameId);
      } else {
        // Has participants: resolve the old drop before creating the new one
        await finalizeGameSession(oldSession, api);
      }
    }
  } else {
    // For manual games: check in-memory active games
    for (const s of games.values()) {
      if (String(s.chatId) === String(chatId) && s.status === 'open') {
        return null;
      }
    }

    // Check Turso DB for open game in this chat
    const existingDbGame = await getOpenKeynesGameForChat(chatId);
    if (existingDbGame) {
      return null;
    }
  }

  const gameId = crypto.randomUUID().slice(0, 8);
  const botUsername = await getBotUsername(api);

  const session = {
    gameId,
    chatId: String(chatId),
    messageId: null,
    hostUserId: isHourlyGame ? 'SYSTEM' : (hostUserId ? String(hostUserId) : 'SYSTEM'),
    hostName,
    isAutomated: isHourlyGame,
    isHourly: isHourlyGame,
    betAmount: Number(betAmount || 0),
    createdAt: Date.now(),
    status: 'open',
    picks: new Map(),
    expireTimer: null,
    debounceTimer: null,
  };

  const lobbyText = renderLobbyMessage(session);
  const keyboard = buildLobbyKeyboard(gameId, botUsername);

  let sentMessage;
  try {
    sentMessage = await api.sendMessage(chatId, lobbyText, {
      reply_markup: keyboard,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  } catch (err) {
    console.error(`Failed to send Keynes lobby to chat ${chatId}:`, err.message);
    return null;
  }

  session.messageId = sentMessage.message_id;

  // Persist session to Turso
  await saveActiveKeynesGame(session);
  games.set(gameId, session);

  // Duration: 60 minutes for automated drops, 10 minutes for manual games
  const timerDuration = session.isAutomated ? 60 * 60 * 1000 : 10 * 60 * 1000;
  session.expireTimer = setTimeout(async () => {
    try {
      await finalizeGameSession(session, api);
    } catch (err) {
      console.error(`Error in auto-reveal for game ${gameId}:`, err.message);
    }
  }, timerDuration);

  return session;
}

/**
 * Reschedule timers for all open games on server boot.
 */
export async function restoreActiveGamesOnStartup(api) {
  try {
    await getBotUsername(api);
    const openGames = await getAllOpenKeynesGames();
    if (!openGames || openGames.length === 0) return;

    console.log(`Restoring ${openGames.length} active Keynes game(s) from Turso...`);

    for (const g of openGames) {
      const picks = await getKeynesPicks(g.gameId);
      const session = {
        ...g,
        isHourly: Boolean(g.isAutomated),
        picks,
        expireTimer: null,
        debounceTimer: null,
      };

      const gameDuration = g.isAutomated ? 60 * 60 * 1000 : 10 * 60 * 1000;
      const elapsed = Date.now() - g.createdAt;
      const remainingTime = Math.max(1000, gameDuration - elapsed);

      session.expireTimer = setTimeout(async () => {
        try {
          await finalizeGameSession(session, api);
        } catch (err) {
          console.error(`Error in restored auto-reveal for game ${g.gameId}:`, err.message);
        }
      }, remainingTime);

      games.set(g.gameId, session);
    }
  } catch (err) {
    console.error('Failed to restore active Keynes games on startup:', err.message);
  }
}

/**
 * Automated Hourly Game Drops Runner.
 * Scans active group chats and drops a new Keynes game if none is open.
 */
export async function dropHourlyGames(api) {
  try {
    await getBotUsername(api);
    const chatIds = await getActiveGroupChatIds();
    if (!chatIds || chatIds.length === 0) return;

    for (const chatId of chatIds) {
      try {
        // Drop the new hourly game (createGameSession handles pre-drop cleanup of old unplayed drops)
        await createGameSession(api, {
          chatId,
          hostUserId: 'SYSTEM',
          hostName: 'Kael (Hourly Drop)',
          isAutomated: true,
          isHourly: true,
        });
      } catch (chatErr) {
        console.error(`Failed automated drop in chat ${chatId}:`, chatErr.message);
      }
    }
  } catch (err) {
    console.error('Error running hourly Keynes drops:', err.message);
  }
}

/**
 * Render the Leaderboard with Win Rate, Badges, and Group vs World support.
 */
async function renderLeaderboard(chatId, viewMode = 'group') {
  let rows = [];
  const isGroup = viewMode === 'group' && chatId && chatId !== 'global';

  try {
    if (isGroup) {
      const res = await db.execute({
        sql: `
          SELECT user_id, username, full_name, wins, games_played
          FROM keynes_group_stats
          WHERE chat_id = ?
          ORDER BY wins DESC, games_played ASC
          LIMIT 10
        `,
        args: [String(chatId)],
      });
      rows = res.rows;
    } else {
      const res = await db.execute(`
        SELECT user_id, username, full_name, wins, games_played
        FROM keynes_leaderboard
        ORDER BY wins DESC, games_played ASC
        LIMIT 10
      `);
      rows = res.rows;
    }
  } catch (err) {
    console.error('Failed to fetch Keynes leaderboard:', err.message);
  }

  const scopeLabel = isGroup ? 'GROUP' : 'WORLD';
  const keyboard = buildLeaderboardKeyboard(chatId, viewMode);

  if (!rows || rows.length === 0) {
    const emptyText = [
      `✦ <b>KEYNES LEADERBOARD — ${scopeLabel}</b>`,
      `<blockquote>No games recorded in this ${isGroup ? 'group' : 'board'} yet. Start one with /johnmay!</blockquote>`,
      '',
      '<i>Switch views with the buttons below.</i>',
      '',
      DEV_FOOTER,
    ].join('\n');
    return { text: emptyText, keyboard };
  }

  const top3 = rows.slice(0, 3);
  const remaining = rows.slice(3);

  const top3Lines = top3
    .map((row) => {
      const name = row.full_name || (row.username ? `@${row.username}` : 'Anonymous');
      const badge = getPlayerBadge(row.wins, row.games_played);
      const wr = row.games_played > 0 ? Math.round((row.wins / row.games_played) * 100) : 0;
      const winWord = row.wins === 1 ? 'Win' : 'Wins';
      const gameWord = row.games_played === 1 ? 'game' : 'games';
      return `★ ${userLink(row.user_id, name)} <i>(${badge.icon} ${badge.title})</i> — <b>+${row.wins} ${winWord}</b> (${row.games_played} ${gameWord} • ${wr}% WR)`;
    })
    .join('\n');

  const cardParts = [
    `✦ <b>KEYNES LEADERBOARD — ${scopeLabel}</b>`,
    '<blockquote>Top 10 Keynes thinkers. Reading the crowd\'s mind.</blockquote>',
    '',
    `<blockquote>${top3Lines}</blockquote>`,
  ];

  if (remaining.length > 0) {
    const restLines = remaining
      .map((row, index) => {
        const rank = index + 4;
        const name = row.full_name || (row.username ? `@${row.username}` : 'Anonymous');
        const badge = getPlayerBadge(row.wins, row.games_played);
        const wr = row.games_played > 0 ? Math.round((row.wins / row.games_played) * 100) : 0;
        const winWord = row.wins === 1 ? 'Win' : 'Wins';
        const gameWord = row.games_played === 1 ? 'game' : 'games';
        return `${rank}) ${userLink(row.user_id, name)} <i>(${badge.icon} ${badge.title})</i> — <b>+${row.wins} ${winWord}</b> (${row.games_played} ${gameWord} • ${wr}% WR)`;
      })
      .join('\n');

    cardParts.push('', `<blockquote>${restLines}</blockquote>`);
  }

  cardParts.push('', '<i>Switch views with the buttons below.</i>', '', DEV_FOOTER);

  return { text: cardParts.join('\n'), keyboard };
}

/**
 * Debounced update for the group lobby message.
 */
function scheduleLobbyUpdate(session, api, botUsername) {
  if (session.status !== 'open') return;

  if (session.debounceTimer) {
    clearTimeout(session.debounceTimer);
  }

  session.debounceTimer = setTimeout(async () => {
    session.debounceTimer = null;
    if (session.status !== 'open') return;

    const text = renderLobbyMessage(session);
    const keyboard = buildLobbyKeyboard(session.gameId, botUsername);

    try {
      await api.editMessageText(session.chatId, session.messageId, text, {
        reply_markup: keyboard,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        disable_web_page_preview: true,
      });
    } catch (err) {
      if (!err.message?.includes('message is not modified')) {
        console.error('Failed to update Keynes lobby:', err.message);
      }
    }
  }, 400);
}

// ----------------- Command & Event Listeners -----------------

/**
 * 1. /johnmay or /duel /bet: Start a new Keynesian Beauty Contest (Casual or Duel Bet)
 */
keynesComposer.command(['johnmay', 'duel', 'bet'], async (ctx) => {
  const chatId = ctx.chat.id;

  // Check if an open game already exists in this chat
  for (const s of games.values()) {
    if (String(s.chatId) === String(chatId) && s.status === 'open') {
      await ctx.reply('⚠️ There is already an active Keynes game in this chat! Complete or cancel it first.', {
        reply_parameters: { message_id: ctx.message.message_id },
      });
      return;
    }
  }

  const existingDbGame = await getOpenKeynesGameForChat(chatId);
  if (existingDbGame) {
    await ctx.reply('⚠️ There is already an active Keynes game in this chat! Complete or cancel it first.', {
      reply_parameters: { message_id: ctx.message.message_id },
    });
    return;
  }

  const hostUserId = ctx.from?.id;
  const hostName = ctx.from?.first_name || ctx.from?.username || 'Host';

  // Parse bet amount if initiated via /duel, /bet, or "/johnmay bet <amount>"
  const text = (ctx.message?.text || '').trim();
  const parts = text.split(/\s+/);
  let betAmount = 0;

  // Formats:
  // /duel <amount>
  // /bet <amount>
  // /johnmay <amount>
  // /johnmay bet <amount>
  if (parts.length > 1) {
    let candidate = parts[1];
    if (candidate.toLowerCase() === 'bet' && parts.length > 2) {
      candidate = parts[2];
    }
    const parsed = Number(candidate);
    if (Number.isInteger(parsed) && parsed > 0) {
      betAmount = parsed;
    }
  }

  // If a bet amount is specified, verify host has enough Bits
  if (betAmount > 0) {
    if (hostUserId) {
      const eco = await getUserEconomy(hostUserId);
      if (eco.bits < betAmount) {
        await ctx.reply(
          `⚠️ <b>Insufficient Bits!</b>\nYou need at least <b>${betAmount} ⌬</b> to host this duel. Your current balance is <b>${eco.bits} ⌬</b>.`,
          {
            reply_parameters: { message_id: ctx.message.message_id },
            parse_mode: 'HTML',
          }
        );
        return;
      }
    }
  } else if (text.startsWith('/duel') || text.startsWith('/bet')) {
    // If user typed /duel or /bet without a valid positive amount
    await ctx.reply(
      '✦ <b>KEYNES DUEL ARENA</b>\n<blockquote>⚔️ Please specify a valid integer bet amount!\nExample: <code>/duel 50</code> or <code>/bet 100</code></blockquote>',
      {
        reply_parameters: { message_id: ctx.message.message_id },
        parse_mode: 'HTML',
      }
    );
    return;
  }

  await createGameSession(ctx.api, {
    chatId,
    hostUserId,
    hostName,
    isAutomated: false,
    betAmount,
  });
});

/**
 * 2. Deep-Link Secret Submission Flow via /start keynes_<gameId>
 */
keynesComposer.command('start', async (ctx, next) => {
  let match = typeof ctx.match === 'string' ? ctx.match.trim() : '';

  // Fallback: extract payload from message text if ctx.match is empty
  if (!match && ctx.message?.text) {
    const parts = ctx.message.text.trim().split(/\s+/);
    if (parts.length > 1 && parts[1].startsWith('keynes_')) {
      match = parts[1];
    }
  }

  if (match.startsWith('keynes_')) {
    const gameId = match.slice('keynes_'.length).trim();
    const session = await getOrLoadGameSession(gameId);

    if (!session) {
      await ctx.reply(
        '✦ <b>KEYNES</b>\n<blockquote>⚠️ <b>This game session has expired or is no longer active.</b>\nLook out for the next hourly drop or start a new game with /johnmay!</blockquote>',
        {
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
          disable_web_page_preview: true,
        }
      );
      return;
    }

    const isHourly = Boolean(session.isAutomated || session.isHourly);
    const maxAge = isHourly ? 60 * 60 * 1000 : 10 * 60 * 1000;
    if (
      session.status !== 'open' ||
      Date.now() - session.createdAt > maxAge
    ) {
      await ctx.reply(
        '✦ <b>KEYNES</b>\n<blockquote>⚠️ This game session has ended, expired, or does not exist.</blockquote>',
        {
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
          disable_web_page_preview: true,
        }
      );
      return;
    }

    userStateMap.set(ctx.from.id, { gameId, chatId: session.chatId });
    const betNote = session.betAmount > 0
      ? `\n\n⚔️ <b>Bet Entry:</b> <b>${session.betAmount} ⌬</b> will be placed into the pot when you submit your pick.`
      : '';

    await ctx.reply(
      `✦ <b>KEYNES</b>${session.betAmount > 0 ? ' • <b>DUEL</b>' : ''}\n<blockquote>🔢 Enter your secret pick (an integer from <b>0 to 100</b>) for the Keynesian contest:${betNote}</blockquote>`,
      {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        disable_web_page_preview: true,
      }
    );
    return;
  }

  return next();
});

/**
 * 3. Intercept secret pick text input in private DM
 */
keynesComposer.on('message:text', async (ctx, next) => {
  if (ctx.chat.type === 'private') {
    const userId = ctx.from?.id;
    if (userId && userStateMap.has(userId)) {
      const state = userStateMap.get(userId);
      const text = ctx.message.text.trim();

      if (text === '/cancel') {
        userStateMap.delete(userId);
        await ctx.reply('✦ <b>KEYNES</b>\n<blockquote>❌ Pick submission cancelled.</blockquote>', {
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
          disable_web_page_preview: true,
        });
        return;
      }

      // Check for valid whole number
      if (!/^\d+$/.test(text)) {
        await ctx.reply('⚠️ Please send a valid whole number between 0 and 100.');
        return;
      }

      const num = parseInt(text, 10);
      if (isNaN(num) || num < 0 || num > 100) {
        await ctx.reply('⚠️ Please send a valid whole number between 0 and 100.');
        return;
      }

      const session = await getOrLoadGameSession(state.gameId || state.awaitingPickFor);
      if (!session || session.status !== 'open') {
        userStateMap.delete(userId);
        await ctx.reply(
          '✦ <b>KEYNES</b>\n<blockquote>⚠️ This game session has already ended or expired.</blockquote>',
          {
            parse_mode: 'HTML',
            link_preview_options: { is_disabled: true },
            disable_web_page_preview: true,
          }
        );
        return;
      }

      // If it is a Bet game, verify and deduct the bet from user's balance
      if (session.betAmount > 0) {
        // If user hasn't already picked (or if updating, only deduct if new)
        const alreadyPicked = session.picks.has(ctx.from.id);
        if (!alreadyPicked) {
          const eco = await getUserEconomy(ctx.from.id);
          if (eco.bits < session.betAmount) {
            await ctx.reply(
              `⚠️ <b>Insufficient Bits!</b>\nThis duel requires a bet of <b>${session.betAmount} ⌬</b>.\nYour current balance is only <b>${eco.bits} ⌬</b>.\nGet more Bits by winning casual games or trivia!`,
              { parse_mode: 'HTML' }
            );
            return;
          }

          const deducted = await deductBits(ctx.from.id, session.betAmount);
          if (!deducted) {
            await ctx.reply(
              `⚠️ <b>Transaction failed:</b> Could not deduct <b>${session.betAmount} ⌬</b> from your balance. Please try again.`,
              { parse_mode: 'HTML' }
            );
            return;
          }
        }
      }

      const displayName = ctx.from.first_name || ctx.from.username || 'Player';
      const username = ctx.from.username || '';
      const fullName = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' ') || displayName;

      const pickData = {
        userId: ctx.from.id,
        name: displayName,
        fullName,
        username,
        pick: num,
      };

      // In-memory update
      session.picks.set(ctx.from.id, pickData);

      // Turso SQLite persistence
      await saveKeynesPick(session.gameId, pickData);

      userStateMap.delete(userId);

      const betConfirm = session.betAmount > 0
        ? ` (<b>${session.betAmount} ⌬</b> placed in pot)`
        : '';

      await ctx.reply(
        `✅ Your pick of <b>${num}</b> has been recorded!${betConfirm} Head back to the group.`,
        { parse_mode: 'HTML' }
      );

      const botUsername = await getBotUsername(ctx);
      scheduleLobbyUpdate(session, ctx.api, botUsername);
      return;
    }
  }

  return next();
});

/**
 * 4. Manual Reveal Flow (callback: keynes_reveal_<gameId>)
 */
keynesComposer.callbackQuery(/^keynes_reveal_(.+)$/, async (ctx) => {
  const gameId = ctx.match[1];
  const session = await getOrLoadGameSession(gameId);

  if (!session) {
    return ctx.answerCallbackQuery({ text: '⚠️ Game not found or already closed.', show_alert: true });
  }

  if (session.status !== 'open') {
    return ctx.answerCallbackQuery({ text: '⚠️ This game is no longer open.', show_alert: true });
  }

  const isAutomated = session.isAutomated || session.hostUserId === 'SYSTEM' || !session.hostUserId;
  const isHost = session.hostUserId && String(ctx.from.id) === String(session.hostUserId);
  const isAdmin = await isGroupAdmin(ctx.api, session.chatId, ctx.from.id);

  if (isAutomated) {
    if (!isAdmin) {
      return ctx.answerCallbackQuery({
        text: '⚠️ Only admins can reveal or cancel automated games early!',
        show_alert: true,
      });
    }
  } else {
    if (!isHost && !isAdmin) {
      return ctx.answerCallbackQuery({
        text: '⚠️ Only the host or chat admins can reveal results!',
        show_alert: true,
      });
    }
  }

  const minPicksNeeded = session.isAutomated ? 1 : 2;
  if (!session.picks || session.picks.size < minPicksNeeded) {
    const minText = session.isAutomated ? 'at least 1 participant' : 'at least 2 participants';
    return ctx.answerCallbackQuery({
      text: `⚠️ Need ${minText} to calculate results!`,
      show_alert: true,
    });
  }

  await ctx.answerCallbackQuery({ text: 'Results revealed!' });
  await finalizeGameSession(session, ctx.api);
});

/**
 * 5. Cancellation Flow (callback: keynes_cancel_<gameId>)
 */
keynesComposer.callbackQuery(/^keynes_cancel_(.+)$/, async (ctx) => {
  const gameId = ctx.match[1];
  const session = await getOrLoadGameSession(gameId);

  if (!session) {
    return ctx.answerCallbackQuery({ text: '⚠️ Game not found or already closed.', show_alert: true });
  }

  if (session.status !== 'open') {
    return ctx.answerCallbackQuery({ text: '⚠️ This game is no longer open.', show_alert: true });
  }

  const isAutomated = session.isAutomated || session.hostUserId === 'SYSTEM' || !session.hostUserId;
  const isHost = session.hostUserId && String(ctx.from.id) === String(session.hostUserId);
  const isAdmin = await isGroupAdmin(ctx.api, session.chatId, ctx.from.id);

  if (isAutomated) {
    if (!isAdmin) {
      return ctx.answerCallbackQuery({
        text: '⚠️ Only admins can reveal or cancel automated games early!',
        show_alert: true,
      });
    }
  } else {
    if (!isHost && !isAdmin) {
      return ctx.answerCallbackQuery({
        text: '⚠️ Only the host or chat admins can cancel the game!',
        show_alert: true,
      });
    }
  }

  session.status = 'cancelled';
  await updateActiveKeynesGameStatus(gameId, 'cancelled');

  if (session.expireTimer) {
    clearTimeout(session.expireTimer);
    session.expireTimer = null;
  }
  if (session.debounceTimer) {
    clearTimeout(session.debounceTimer);
    session.debounceTimer = null;
  }

  // Refund bets if it was a duel/bet game and players had already submitted picks
  if (session.betAmount > 0 && session.picks && session.picks.size > 0) {
    for (const p of session.picks.values()) {
      addBits(p.userId, p.username, p.fullName || p.name, session.betAmount).catch((e) =>
        console.error('Failed to refund bet in Keynes cancel:', e.message)
      );
    }
  }

  games.delete(gameId);

  await ctx.answerCallbackQuery({ text: 'Game cancelled.' });

  try {
    await ctx.api.editMessageText(
      session.chatId,
      session.messageId,
      '✦ <b>KEYNES</b>\n<blockquote>🚫 Game cancelled.</blockquote>',
      {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        disable_web_page_preview: true,
      }
    );
  } catch (err) {
    if (!err.message?.includes('message is not modified')) {
      console.error('Failed to edit Keynes cancel message:', err.message);
    }
  }
});

/**
 * 6. Interactive Group vs World Leaderboard Toggle (callback: keynes_lb:<group|world>:<chatId>)
 */
keynesComposer.callbackQuery(/^keynes_lb:(group|world):(.+)$/, async (ctx) => {
  const viewMode = ctx.match[1];
  const targetChatId = ctx.match[2];

  await ctx.answerCallbackQuery();

  const { text, keyboard } = await renderLeaderboard(targetChatId, viewMode);

  try {
    await ctx.editMessageText(text, {
      reply_markup: keyboard,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  } catch (err) {
    if (!err.message?.includes('message is not modified')) {
      console.error('Failed to update leaderboard view:', err.message);
    }
  }
});

/**
 * 7. Leaderboard Flow (/johnmayLeaderboard or /johnmayleaderboard)
 */
keynesComposer.command(['johnmayleaderboard', 'johnmayLeaderboard'], async (ctx) => {
  const chatId = ctx.chat?.id ? String(ctx.chat.id) : null;
  const isPrivate = ctx.chat?.type === 'private';
  const defaultView = isPrivate ? 'world' : 'group';

  const { text, keyboard } = await renderLeaderboard(chatId, defaultView);

  await ctx.reply(text, {
    reply_markup: keyboard,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    disable_web_page_preview: true,
  });
});
