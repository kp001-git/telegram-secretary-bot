import crypto from 'crypto';
import { Composer, InlineKeyboard } from 'grammy';
import { db } from '../db.js';

export const keynesComposer = new Composer();

/**
 * Initialize or ensure the Keynesian Beauty Contest database table exists.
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
  } else if (typeof database.exec === 'function') {
    database.exec(`
      CREATE TABLE IF NOT EXISTS keynes_leaderboard (
        user_id INTEGER PRIMARY KEY,
        username TEXT,
        full_name TEXT,
        wins INTEGER DEFAULT 0,
        games_played INTEGER DEFAULT 0
      );
    `);
  }
}

export const setupKeynesDb = initKeynesDb;

/**
 * Record game results atomically in the database.
 */
export async function recordGameResults(participants, winnerSet) {
  const statements = participants.map((p) => {
    const isWinner = winnerSet.has(p.userId) ? 1 : 0;
    return {
      sql: `
        INSERT INTO keynes_leaderboard (user_id, username, full_name, wins, games_played)
        VALUES (?, ?, ?, ?, 1)
        ON CONFLICT(user_id) DO UPDATE SET
          username = excluded.username,
          full_name = excluded.full_name,
          wins = keynes_leaderboard.wins + excluded.wins,
          games_played = keynes_leaderboard.games_played + 1
      `,
      args: [
        p.userId,
        p.username || null,
        p.fullName || p.name || 'Anonymous',
        isWinner,
      ],
    };
  });

  if (statements.length > 0) {
    await db.batch(statements, 'write');
  }
}

/**
 * In-memory state tracking:
 * games: gameId -> GameSession
 * userStateMap: userId -> { awaitingPickFor: gameId }
 */
export const games = new Map();
export const userStateMap = new Map();

/**
 * Safely escape Telegram legacy Markdown characters.
 */
function escapeMarkdown(text) {
  if (!text) return '';
  return String(text).replace(/([_*`\[])/g, '\\$1');
}

/**
 * Retrieve the bot username safely.
 */
async function getBotUsername(ctx) {
  if (ctx.me?.username) return ctx.me.username;
  try {
    const me = await ctx.api.getMe();
    return me.username;
  } catch {
    return 'bot';
  }
}

/**
 * Render the lobby message body.
 */
function renderLobbyMessage(session) {
  const count = session.picks.size;
  const participantLines =
    count > 0
      ? Array.from(session.picks.values())
          .map((p) => `• ${escapeMarkdown(p.name)} (Picked)`)
          .join('\n')
      : '(No participants yet)';

  return [
    '✦ KEYNESIAN BEAUTY CONTEST ✦',
    `Host: ${escapeMarkdown(session.hostName)}`,
    'Rules: Guess 2/3 of the group average (0–100).',
    'Status: Open (Picks are secret!)',
    '',
    `Participants (${count}):`,
    participantLines,
    '',
    '⏳ Auto-closes in 10 minutes.',
  ].join('\n');
}

/**
 * Construct the inline keyboard for a game lobby.
 */
function buildLobbyKeyboard(gameId, botUsername) {
  return new InlineKeyboard()
    .url('🔢 Pick a Number', `https://t.me/${botUsername}?start=keynes_${gameId}`)
    .row()
    .text('🏆 Reveal Results', `keynes_reveal_${gameId}`)
    .text('❌ Cancel Game', `keynes_cancel_${gameId}`);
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
        parse_mode: 'Markdown',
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
 * 1. /johnmay: Start a new Keynesian Beauty Contest
 */
keynesComposer.command('johnmay', async (ctx) => {
  const gameId = crypto.randomUUID().slice(0, 8);
  const botUsername = await getBotUsername(ctx);
  const hostUserId = ctx.from?.id;
  const hostName = ctx.from?.first_name || 'Host';

  const lobbyText = [
    '✦ KEYNESIAN BEAUTY CONTEST ✦',
    `Host: ${escapeMarkdown(hostName)}`,
    'Rules: Guess 2/3 of the group average (0–100).',
    'Status: Open (Picks are secret!)',
    '',
    'Participants (0):',
    '(No participants yet)',
    '',
    '⏳ Auto-closes in 10 minutes.',
  ].join('\n');

  const keyboard = buildLobbyKeyboard(gameId, botUsername);

  let sentMessage;
  try {
    sentMessage = await ctx.reply(lobbyText, {
      reply_markup: keyboard,
      parse_mode: 'Markdown',
    });
  } catch (err) {
    console.error('Failed to send Keynes lobby:', err.message);
    return;
  }

  const session = {
    gameId,
    chatId: sentMessage.chat.id,
    messageId: sentMessage.message_id,
    hostUserId,
    hostName,
    createdAt: Date.now(),
    status: 'open',
    picks: new Map(),
    expireTimer: null,
    debounceTimer: null,
  };

  // 10-minute auto-expire timer
  session.expireTimer = setTimeout(async () => {
    if (session.status !== 'open') return;
    session.status = 'expired';
    try {
      await ctx.api.editMessageText(
        session.chatId,
        session.messageId,
        '⏰ Game expired after 10 minutes without reveal.'
      );
    } catch (err) {
      // Suppress if message inaccessible or deleted
    }
  }, 10 * 60 * 1000);

  games.set(gameId, session);
});

/**
 * 2. Deep-Link Secret Submission Flow via /start keynes_<gameId>
 */
keynesComposer.command('start', async (ctx, next) => {
  const match = ctx.match;
  if (typeof match === 'string' && match.startsWith('keynes_')) {
    const gameId = match.slice('keynes_'.length).trim();
    const session = games.get(gameId);

    if (
      !session ||
      session.status !== 'open' ||
      Date.now() - session.createdAt > 10 * 60 * 1000
    ) {
      await ctx.reply('⚠️ This game session has ended, expired, or does not exist.');
      return;
    }

    userStateMap.set(ctx.from.id, { awaitingPickFor: gameId });
    await ctx.reply('Enter your secret pick as an integer from 0 to 100:');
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
        await ctx.reply('❌ Pick submission cancelled.');
        return;
      }

      if (!/^\d+$/.test(text)) {
        await ctx.reply('⚠️ Please enter a valid whole number between 0 and 100:');
        return;
      }

      const pick = parseInt(text, 10);
      if (pick < 0 || pick > 100) {
        await ctx.reply('⚠️ Please enter a valid whole number between 0 and 100:');
        return;
      }

      const session = games.get(state.awaitingPickFor);
      if (!session || session.status !== 'open') {
        userStateMap.delete(userId);
        await ctx.reply('⚠️ This game session has already ended or expired.');
        return;
      }

      const senderName = ctx.from.first_name || 'Anonymous';
      const fullName =
        [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' ') || senderName;

      session.picks.set(userId, {
        userId,
        name: senderName,
        fullName,
        username: ctx.from.username || null,
        pick,
      });

      userStateMap.delete(userId);

      await ctx.reply(`✅ Your pick of *${pick}* has been registered! Head back to the group.`, {
        parse_mode: 'Markdown',
      });

      const botUsername = await getBotUsername(ctx);
      scheduleLobbyUpdate(session, ctx.api, botUsername);
      return;
    }
  }

  return next();
});

/**
 * 4. Reveal & Results Flow (callback: keynes_reveal_<gameId>)
 */
keynesComposer.callbackQuery(/^keynes_reveal_(.+)$/, async (ctx) => {
  const gameId = ctx.match[1];
  const session = games.get(gameId);

  if (!session) {
    return ctx.answerCallbackQuery({ text: '⚠️ Game not found or expired.', show_alert: true });
  }

  if (session.status !== 'open') {
    return ctx.answerCallbackQuery({ text: '⚠️ This game is no longer open.', show_alert: true });
  }

  if (ctx.from.id !== session.hostUserId) {
    return ctx.answerCallbackQuery({
      text: '⚠️ Only the host can reveal results!',
      show_alert: true,
    });
  }

  if (session.picks.size < 2) {
    return ctx.answerCallbackQuery({
      text: '⚠️ Need at least 2 participants to calculate results!',
      show_alert: true,
    });
  }

  session.status = 'closed';
  if (session.expireTimer) clearTimeout(session.expireTimer);
  if (session.debounceTimer) clearTimeout(session.debounceTimer);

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

  // Update SQLite leaderboard atomically
  try {
    await recordGameResults(picksArray, winnerSet);
  } catch (dbErr) {
    console.error('Error saving Keynes game stats to SQLite:', dbErr.message);
  }

  // Assign ranking medals based on distinct delta ranks
  const uniqueDeltas = [...new Set(playersWithDelta.map((p) => p.delta))];
  const medalMap = new Map();
  if (uniqueDeltas[0] !== undefined) medalMap.set(uniqueDeltas[0], '🥇');
  if (uniqueDeltas[1] !== undefined) medalMap.set(uniqueDeltas[1], '🥈');
  if (uniqueDeltas[2] !== undefined) medalMap.set(uniqueDeltas[2], '🥉');

  const submissionLines = playersWithDelta
    .map((p) => {
      const medal = medalMap.get(p.delta) || '';
      const medalSuffix = medal ? ` ${medal}` : '';
      return `• ${escapeMarkdown(p.name)}: ${p.pick} (Δ ${p.delta.toFixed(2)})${medalSuffix}`;
    })
    .join('\n');

  const winnerNames = winners.map((w) => escapeMarkdown(w.name)).join(', ');

  const resultsCard = [
    '🏆 ✦ KEYNESIAN BEAUTY CONTEST RESULTS ✦ 🏆',
    `Host: ${escapeMarkdown(session.hostName)}`,
    `Total Players: ${count}`,
    `Group Average: ${average.toFixed(2)}`,
    `🎯 Target (2/3 of Avg): ${target.toFixed(2)}`,
    '',
    'Submissions:',
    submissionLines,
    '',
    `👑 Winner(s): ${winnerNames}!`,
    "Congratulations on reading the crowd's mind.",
  ].join('\n');

  await ctx.answerCallbackQuery({ text: 'Results revealed!' });

  try {
    await ctx.api.editMessageText(session.chatId, session.messageId, resultsCard, {
      parse_mode: 'Markdown',
    });
  } catch (err) {
    if (!err.message?.includes('message is not modified')) {
      console.error('Failed to edit Keynes results message:', err.message);
      try {
        await ctx.reply(resultsCard, { parse_mode: 'Markdown' });
      } catch {}
    }
  }
});

/**
 * 5. Cancellation Flow (callback: keynes_cancel_<gameId>)
 */
keynesComposer.callbackQuery(/^keynes_cancel_(.+)$/, async (ctx) => {
  const gameId = ctx.match[1];
  const session = games.get(gameId);

  if (!session) {
    return ctx.answerCallbackQuery({ text: '⚠️ Game not found or already closed.', show_alert: true });
  }

  if (session.status !== 'open') {
    return ctx.answerCallbackQuery({ text: '⚠️ This game is no longer open.', show_alert: true });
  }

  if (ctx.from.id !== session.hostUserId) {
    return ctx.answerCallbackQuery({
      text: '⚠️ Only the host can cancel the game!',
      show_alert: true,
    });
  }

  session.status = 'cancelled';
  if (session.expireTimer) clearTimeout(session.expireTimer);
  if (session.debounceTimer) clearTimeout(session.debounceTimer);

  await ctx.answerCallbackQuery({ text: 'Game cancelled.' });

  try {
    await ctx.api.editMessageText(session.chatId, session.messageId, '🚫 Game cancelled by host.');
  } catch (err) {
    if (!err.message?.includes('message is not modified')) {
      console.error('Failed to edit Keynes cancel message:', err.message);
    }
  }
});

/**
 * 6. Leaderboard Flow (/johnmayLeaderboard or /johnmayleaderboard)
 */
keynesComposer.command(['johnmayleaderboard', 'johnmayLeaderboard'], async (ctx) => {
  let rows = [];
  try {
    const res = await db.execute(`
      SELECT user_id, username, full_name, wins, games_played
      FROM keynes_leaderboard
      ORDER BY wins DESC, games_played ASC
      LIMIT 10
    `);
    rows = res.rows;
  } catch (err) {
    console.error('Failed to fetch Keynes leaderboard:', err.message);
  }

  if (!rows || rows.length === 0) {
    const emptyMsg = [
      '🏆 Keynesian Beauty Contest Leaderboard',
      '━━━━━━━━━━━━━━━━━━━━━',
      'No games recorded yet. Start one with /johnmay!',
      '━━━━━━━━━━━━━━━━━━━━━',
    ].join('\n');
    await ctx.reply(emptyMsg);
    return;
  }

  const medals = ['🥇', '🥈', '🥉'];
  const lines = rows.map((row, index) => {
    const prefix = medals[index] || `${index + 1}.`;
    const displayName = escapeMarkdown(
      row.full_name || (row.username ? `@${row.username}` : 'Anonymous')
    );
    const winWord = row.wins === 1 ? 'Win' : 'Wins';
    const gameWord = row.games_played === 1 ? 'game' : 'games';
    return `${prefix} ${displayName} — ${row.wins} ${winWord} (${row.games_played} ${gameWord})`;
  });

  const card = [
    '🏆 Keynesian Beauty Contest Leaderboard',
    '━━━━━━━━━━━━━━━━━━━━━',
    ...lines,
    '━━━━━━━━━━━━━━━━━━━━━',
  ].join('\n');

  await ctx.reply(card, { parse_mode: 'Markdown' });
});

