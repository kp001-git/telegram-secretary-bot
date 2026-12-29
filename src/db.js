import 'dotenv/config';
import { createClient } from '@libsql/client';

export const db = createClient({
  url: process.env.TURSO_DATABASE_URL || 'file:memory.db',
  authToken: process.env.TURSO_AUTH_TOKEN,
});

// Initialize tables once on startup
await db.execute(`
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

await db.execute(`
  CREATE TABLE IF NOT EXISTS keynes_leaderboard (
    user_id INTEGER PRIMARY KEY,
    username TEXT,
    full_name TEXT,
    wins INTEGER DEFAULT 0,
    games_played INTEGER DEFAULT 0
  );
`);

await db.execute(`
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

await db.execute(`
  CREATE TABLE IF NOT EXISTS keynes_active_chats (
    chat_id TEXT PRIMARY KEY,
    title TEXT,
    type TEXT,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

await db.execute(`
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

await db.execute(`
  CREATE TABLE IF NOT EXISTS keynes_picks (
    game_id TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    display_name TEXT NOT NULL,
    username TEXT,
    pick INTEGER NOT NULL,
    PRIMARY KEY (game_id, user_id)
  );
`);

await db.execute(`
  CREATE TABLE IF NOT EXISTS quiz_leaderboard (
    user_id INTEGER PRIMARY KEY,
    username TEXT,
    full_name TEXT,
    wins INTEGER DEFAULT 0,
    correct_answers INTEGER DEFAULT 0,
    games_played INTEGER DEFAULT 0,
    points INTEGER NOT NULL DEFAULT 0
  );
`);

await db.execute(`
  CREATE TABLE IF NOT EXISTS quiz_group_stats (
    chat_id TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    username TEXT,
    full_name TEXT,
    wins INTEGER DEFAULT 0,
    correct_answers INTEGER DEFAULT 0,
    games_played INTEGER DEFAULT 0,
    points INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (chat_id, user_id)
  );
`);

// Idempotent migration: add points column to existing quiz tables & backfill historical rows once
try {
  await db.execute('ALTER TABLE quiz_leaderboard ADD COLUMN points INTEGER NOT NULL DEFAULT 0;');
} catch {
  // Column already exists
}
try {
  await db.execute('ALTER TABLE quiz_group_stats ADD COLUMN points INTEGER NOT NULL DEFAULT 0;');
} catch {
  // Column already exists
}
try {
  const lbMig = await db.execute(`
    UPDATE quiz_leaderboard
    SET points = (COALESCE(correct_answers, 0) * 15) + (COALESCE(wins, 0) * 25)
    WHERE COALESCE(points, 0) = 0 AND (COALESCE(correct_answers, 0) > 0 OR COALESCE(wins, 0) > 0);
  `);
  const grpMig = await db.execute(`
    UPDATE quiz_group_stats
    SET points = (COALESCE(correct_answers, 0) * 15) + (COALESCE(wins, 0) * 25)
    WHERE COALESCE(points, 0) = 0 AND (COALESCE(correct_answers, 0) > 0 OR COALESCE(wins, 0) > 0);
  `);
  if ((lbMig.rowsAffected || 0) > 0 || (grpMig.rowsAffected || 0) > 0) {
    console.log(
      `[Quiz DB Migration] Backfilled points for ${lbMig.rowsAffected || 0} global rows and ${grpMig.rowsAffected || 0} group rows.`
    );
  }
} catch (err) {
  console.error('[Quiz DB Migration] Failed to backfill points:', err.message);
}

await db.execute(`
  CREATE TABLE IF NOT EXISTS quiz_stats (
    user_id INTEGER PRIMARY KEY,
    username TEXT,
    full_name TEXT,
    total_answered INTEGER DEFAULT 0,
    correct_answers INTEGER DEFAULT 0,
    best_streak INTEGER DEFAULT 0,
    games_won INTEGER DEFAULT 0,
    category_stats_json TEXT DEFAULT '{}',
    updated_at TEXT
  );
`);

await db.execute(`
  CREATE TABLE IF NOT EXISTS quiz_questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    category TEXT NOT NULL,
    question TEXT NOT NULL,
    options_json TEXT NOT NULL,
    correct_index INTEGER NOT NULL,
    explanation TEXT
  );
`);

await db.execute(`
  CREATE TABLE IF NOT EXISTS quiz_seen_questions (
    chat_id TEXT NOT NULL,
    scope_key TEXT NOT NULL,
    question_fp TEXT NOT NULL,
    seen_at INTEGER NOT NULL,
    PRIMARY KEY (chat_id, scope_key, question_fp)
  );
`);

await db.execute(`
  CREATE TABLE IF NOT EXISTS user_economy (
    user_id INTEGER PRIMARY KEY,
    username TEXT,
    full_name TEXT,
    bits INTEGER DEFAULT 0,
    total_earned INTEGER DEFAULT 0,
    last_daily_claim DATETIME DEFAULT NULL,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

await db.execute(`
  CREATE TABLE IF NOT EXISTS uno_stats (
    user_id INTEGER NOT NULL,
    chat_id TEXT NOT NULL,
    username TEXT,
    full_name TEXT,
    games_played INTEGER DEFAULT 0,
    wins INTEGER DEFAULT 0,
    PRIMARY KEY (user_id, chat_id)
  );
`);

await db.execute(`
  CREATE TABLE IF NOT EXISTS uno_notify_subs (
    chat_id TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    username TEXT,
    full_name TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (chat_id, user_id)
  );
`);

await db.execute(`
  CREATE TABLE IF NOT EXISTS uno_group_settings (
    chat_id TEXT PRIMARY KEY,
    mode TEXT DEFAULT 'classic',
    join_open INTEGER DEFAULT 1,
    turn_timeout INTEGER DEFAULT 60,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

await db.execute(`
  CREATE TABLE IF NOT EXISTS bot_user_tracking (
    user_id INTEGER PRIMARY KEY,
    first_name TEXT,
    username TEXT,
    joined_at TEXT,
    last_active TEXT,
    last_active_ms INTEGER DEFAULT 0,
    total_actions INTEGER DEFAULT 0
  );
`);

await db.execute(`
  CREATE TABLE IF NOT EXISTS bot_activity_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    username TEXT,
    first_name TEXT,
    chat_id TEXT,
    chat_type TEXT,
    action_type TEXT,
    detail TEXT,
    created_at_ms INTEGER DEFAULT 0
  );
`);

await db.execute(`
  CREATE TABLE IF NOT EXISTS daily_poll_settings (
    chat_id TEXT PRIMARY KEY,
    enabled INTEGER DEFAULT 1,
    drop_time TEXT DEFAULT '21:00',
    last_sent_date TEXT,
    last_poll_message_id INTEGER,
    updated_at TEXT
  );
`);

await db.execute(`
  CREATE TABLE IF NOT EXISTS daily_poll_instances (
    poll_id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL,
    poll_date TEXT NOT NULL,
    created_at TEXT
  );
`);

await db.execute(`
  CREATE TABLE IF NOT EXISTS user_mood_logs (
    user_id TEXT NOT NULL,
    poll_date TEXT NOT NULL,
    chat_id TEXT,
    score INTEGER NOT NULL,
    updated_at TEXT,
    PRIMARY KEY (user_id, poll_date)
  );
`);

try {
  await db.execute('CREATE INDEX IF NOT EXISTS idx_user_mood_logs_user_date ON user_mood_logs(user_id, poll_date DESC);');
} catch {
  // Index creation non-blocking
}

await db.execute(`
  CREATE TABLE IF NOT EXISTS kmk_polls (
    poll_id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL,
    target_user_id TEXT NOT NULL,
    target_name TEXT,
    target_username TEXT,
    created_by TEXT,
    created_at TEXT
  );
`);

await db.execute(`
  CREATE TABLE IF NOT EXISTS kmk_votes (
    poll_id TEXT NOT NULL,
    voter_id TEXT NOT NULL,
    chat_id TEXT NOT NULL,
    target_user_id TEXT NOT NULL,
    choice TEXT NOT NULL,
    updated_at TEXT,
    PRIMARY KEY (poll_id, voter_id)
  );
`);

try {
  await db.execute('CREATE INDEX IF NOT EXISTS idx_kmk_votes_chat_target_choice ON kmk_votes(chat_id, target_user_id, choice);');
} catch {
  // Index creation non-blocking
}

await db.execute(`
  CREATE TABLE IF NOT EXISTS broadcast_blacklist (
    target_id TEXT PRIMARY KEY,
    target_type TEXT NOT NULL,
    reason TEXT,
    updated_at TEXT
  );
`);

await db.execute(`
  CREATE TABLE IF NOT EXISTS wordhunt_scores (
    chat_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    display_name TEXT,
    points INTEGER DEFAULT 0,
    words_found INTEGER DEFAULT 0,
    games_won INTEGER DEFAULT 0,
    updated_at TEXT,
    PRIMARY KEY (chat_id, user_id)
  );
`);

await db.execute(`
  CREATE TABLE IF NOT EXISTS spellingbee_stats (
    chat_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    username TEXT,
    first_name TEXT,
    points INTEGER DEFAULT 0,
    words_found INTEGER DEFAULT 0,
    games_won INTEGER DEFAULT 0,
    best_word TEXT,
    best_word_len INTEGER DEFAULT 0,
    updated_at TEXT,
    PRIMARY KEY (chat_id, user_id)
  );
`);

await db.execute(`
  CREATE TABLE IF NOT EXISTS cycle_profiles (
    user_id TEXT PRIMARY KEY,
    avg_cycle_length INTEGER DEFAULT 28,
    avg_period_length INTEGER DEFAULT 5,
    reminder_enabled INTEGER DEFAULT 1,
    reminder_days_before INTEGER DEFAULT 2,
    reminder_time TEXT DEFAULT '09:00',
    last_reminder_date TEXT,
    partner_id TEXT,
    partner_alerts_enabled INTEGER DEFAULT 0,
    last_partner_reminder_date TEXT,
    updated_at TEXT
  );
`);

try {
  await db.execute('ALTER TABLE cycle_profiles ADD COLUMN last_reminder_date TEXT;');
} catch {
  // Column already exists
}
try {
  await db.execute('ALTER TABLE cycle_profiles ADD COLUMN partner_id TEXT;');
} catch {
  // Column already exists
}
try {
  await db.execute('ALTER TABLE cycle_profiles ADD COLUMN partner_alerts_enabled INTEGER DEFAULT 0;');
} catch {
  // Column already exists
}
try {
  await db.execute('ALTER TABLE cycle_profiles ADD COLUMN last_partner_reminder_date TEXT;');
} catch {
  // Column already exists
}

await db.execute(`
  CREATE TABLE IF NOT EXISTS cycle_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    start_date TEXT NOT NULL,
    end_date TEXT,
    flow_level TEXT,
    notes TEXT,
    created_at TEXT
  );
`);

await db.execute(`
  CREATE TABLE IF NOT EXISTS cycle_symptoms (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    log_date TEXT NOT NULL,
    mood TEXT,
    symptoms TEXT,
    UNIQUE(user_id, log_date)
  );
`);

// ----------------- Word Seek Schema & Table Migration -----------------

/**
 * Idempotent Zero-Data-Loss schema rebuild to ensure word_seek_stats
 * uses a 3-column composite primary key: PRIMARY KEY (user_id, chat_id, mode).
 */
export async function migrateWordSeekStatsSchema() {
  try {
    const tableRes = await db.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='word_seek_stats'");
    const currentSql = tableRes.rows?.[0]?.sql || '';

    // Check if 3-column primary key already exists
    const normalizedSql = currentSql.replace(/\s+/g, ' ').toLowerCase();
    const hasThreeColPk =
      normalizedSql.includes('primary key (user_id, chat_id, mode)') ||
      normalizedSql.includes('primary key(user_id, chat_id, mode)') ||
      normalizedSql.includes('primary key (user_id,chat_id,mode)');

    if (hasThreeColPk) {
      return; // Already migrated and healthy
    }

    console.log('[WordSeek DB Migration] Upgrading word_seek_stats to 3-column composite primary key (user_id, chat_id, mode)...');

    const statements = [
      {
        sql: `
          CREATE TABLE IF NOT EXISTS word_seek_stats_v2 (
            user_id INTEGER NOT NULL,
            chat_id TEXT NOT NULL,
            username TEXT,
            full_name TEXT,
            points INTEGER DEFAULT 0,
            wins INTEGER DEFAULT 0,
            mode INTEGER NOT NULL DEFAULT 4,
            PRIMARY KEY (user_id, chat_id, mode)
          );
        `,
      },
      {
        sql: `
          INSERT INTO word_seek_stats_v2 (user_id, chat_id, username, full_name, points, wins, mode)
          SELECT
            user_id,
            CAST(chat_id AS TEXT),
            MAX(username),
            MAX(full_name),
            SUM(COALESCE(points, 0)),
            SUM(COALESCE(wins, 0)),
            COALESCE(NULLIF(mode, 0), 4)
          FROM word_seek_stats
          GROUP BY user_id, CAST(chat_id AS TEXT), COALESCE(NULLIF(mode, 0), 4);
        `,
      },
      { sql: 'DROP TABLE word_seek_stats;' },
      { sql: 'ALTER TABLE word_seek_stats_v2 RENAME TO word_seek_stats;' },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_ws_chat_mode_pts ON word_seek_stats(chat_id, mode, points DESC, wins DESC);' },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_ws_mode_pts ON word_seek_stats(mode, points DESC, wins DESC);' },
    ];

    await db.batch(statements, 'write');
    console.log('[WordSeek DB Migration] Successfully migrated word_seek_stats to 3-column composite PK with zero data loss.');
  } catch (err) {
    console.error('[WordSeek DB Migration] Migration error:', err.message);
  }
}

await migrateWordSeekStatsSchema();

await db.execute(`
  CREATE TABLE IF NOT EXISTS imposter_words (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    category TEXT NOT NULL,
    word TEXT NOT NULL UNIQUE
  );
`);

await db.execute(`
  CREATE TABLE IF NOT EXISTS imposter_stats (
    user_id INTEGER NOT NULL,
    chat_id INTEGER NOT NULL,
    username TEXT,
    full_name TEXT,
    games_played INTEGER DEFAULT 0,
    civilian_wins INTEGER DEFAULT 0,
    imposter_wins INTEGER DEFAULT 0,
    imposter_guesses INTEGER DEFAULT 0,
    PRIMARY KEY (user_id, chat_id)
  );
`);

// Pre-seed imposter words if empty (migrating from undercover_words if present)
async function seedImposterWords() {
  try {
    try {
      await db.execute(`
        INSERT OR IGNORE INTO imposter_words (category, word)
        SELECT category, word FROM undercover_words
      `);
    } catch { }

    const countRes = await db.execute('SELECT COUNT(*) as cnt FROM imposter_words');
    const cnt = Number(countRes.rows?.[0]?.cnt || 0);
    if (cnt === 0) {
      const initialWords = [
        // Places
        { category: 'Places', word: 'Airport' },
        { category: 'Places', word: 'Hospital' },
        { category: 'Places', word: 'Library' },
        { category: 'Places', word: 'School' },
        { category: 'Places', word: 'Subway' },
        { category: 'Places', word: 'Cinema' },
        { category: 'Places', word: 'Museum' },
        { category: 'Places', word: 'Restaurant' },
        { category: 'Places', word: 'Supermarket' },
        { category: 'Places', word: 'Hotel' },
        // Objects
        { category: 'Objects', word: 'Guitar' },
        { category: 'Objects', word: 'Telescope' },
        { category: 'Objects', word: 'Headphones' },
        { category: 'Objects', word: 'Umbrella' },
        { category: 'Objects', word: 'Backpack' },
        { category: 'Objects', word: 'Watch' },
        { category: 'Objects', word: 'Mirror' },
        { category: 'Objects', word: 'Camera' },
        { category: 'Objects', word: 'Bicycle' },
        { category: 'Objects', word: 'Flashlight' },
        // Jobs
        { category: 'Jobs', word: 'Doctor' },
        { category: 'Jobs', word: 'Pilot' },
        { category: 'Jobs', word: 'Firefighter' },
        { category: 'Jobs', word: 'Chef' },
        { category: 'Jobs', word: 'Detective' },
        { category: 'Jobs', word: 'Astronaut' },
        { category: 'Jobs', word: 'Teacher' },
        { category: 'Jobs', word: 'Photographer' },
        { category: 'Jobs', word: 'Scientist' },
        { category: 'Jobs', word: 'Judge' },
        // Animals
        { category: 'Animals', word: 'Penguin' },
        { category: 'Animals', word: 'Dolphin' },
        { category: 'Animals', word: 'Elephant' },
        { category: 'Animals', word: 'Kangaroo' },
        { category: 'Animals', word: 'Chameleon' },
        { category: 'Animals', word: 'Gorilla' },
        { category: 'Animals', word: 'Flamingo' },
        { category: 'Animals', word: 'Cheetah' },
        { category: 'Animals', word: 'Octopus' },
        { category: 'Animals', word: 'Eagle' },
        // Food
        { category: 'Food', word: 'Pizza' },
        { category: 'Food', word: 'Sushi' },
        { category: 'Food', word: 'Chocolate' },
        { category: 'Food', word: 'Pancake' },
        { category: 'Food', word: 'Hamburger' },
        { category: 'Food', word: 'Ice Cream' },
        { category: 'Food', word: 'Sandwich' },
        { category: 'Food', word: 'Popcorn' },
        { category: 'Food', word: 'Spaghetti' },
        { category: 'Food', word: 'Cheesecake' },
      ];

      const batch = initialWords.map((item) => ({
        sql: 'INSERT OR IGNORE INTO imposter_words (category, word) VALUES (?, ?)',
        args: [item.category, item.word],
      }));
      await db.batch(batch, 'write');
      console.log(`[Imposter DB] Seeded ${initialWords.length} imposter words.`);
    }
  } catch (err) {
    console.error('[Imposter DB] Failed to seed words:', err.message);
  }
}

seedImposterWords();

// Safe column migration for existing active_keynes_games tables
try {
  await db.execute('ALTER TABLE active_keynes_games ADD COLUMN bet_amount INTEGER DEFAULT 0;');
  console.log('[Migration] Added bet_amount column to active_keynes_games.');
} catch (err) {
  // Ignore error if column already exists
  if (!err.message?.includes('duplicate column name')) {
    console.warn('[Migration] Note on active_keynes_games migration:', err.message);
  }
}

// Safe column migration for existing user_economy tables
try {
  await db.execute('ALTER TABLE user_economy ADD COLUMN last_daily_claim DATETIME DEFAULT NULL;');
} catch (err) {
  // Ignored if column already exists
}

export async function saveMessage(chatId, role, content) {
  try {
    await db.execute({
      sql: 'INSERT INTO messages (chat_id, role, content) VALUES (?, ?, ?)',
      args: [String(chatId), role, content],
    });
  } catch (err) {
    console.error('Failed to save message:', err.message);
  }
}

export async function getChatHistory(chatId, limit = 10) {
  try {
    const result = await db.execute({
      sql: 'SELECT role, content FROM messages WHERE chat_id = ? ORDER BY id DESC LIMIT ?',
      args: [String(chatId), limit],
    });
    return Array.from(result.rows).reverse();
  } catch (err) {
    console.error('Failed to get chat history:', err.message);
    return [];
  }
}

export async function clearChatHistory(chatId) {
  try {
    await db.execute({
      sql: 'DELETE FROM messages WHERE chat_id = ?',
      args: [String(chatId)],
    });
  } catch (err) {
    console.error('Failed to clear chat history:', err.message);
  }
}

export async function trackActiveChat(chatId, title = null, type = 'group') {
  try {
    await db.execute({
      sql: `
        INSERT INTO keynes_active_chats (chat_id, title, type, updated_at)
        VALUES (?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(chat_id) DO UPDATE SET
          title = COALESCE(excluded.title, keynes_active_chats.title),
          type = excluded.type,
          updated_at = CURRENT_TIMESTAMP
      `,
      args: [String(chatId), title || null, String(type)],
    });
  } catch (err) {
    console.error('Failed to track active chat:', err.message);
  }
}

export async function getActiveGroupChatIds() {
  try {
    const result = await db.execute(`
      SELECT chat_id FROM keynes_active_chats
      WHERE type IN ('group', 'supergroup')
    `);
    return result.rows.map((r) => String(r.chat_id));
  } catch (err) {
    console.error('Failed to get active group chats:', err.message);
    return [];
  }
}

// ----------------- Active Game & Pick Persistence -----------------

export async function saveActiveKeynesGame(game) {
  try {
    await db.execute({
      sql: `
        INSERT INTO active_keynes_games (game_id, chat_id, message_id, host_user_id, host_name, status, is_automated, bet_amount, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(game_id) DO UPDATE SET
          message_id = COALESCE(excluded.message_id, active_keynes_games.message_id),
          status = excluded.status,
          bet_amount = COALESCE(excluded.bet_amount, active_keynes_games.bet_amount)
      `,
      args: [
        String(game.gameId),
        String(game.chatId),
        game.messageId || null,
        String(game.hostUserId || 'SYSTEM'),
        game.hostName || 'Host',
        game.status || 'open',
        game.isAutomated ? 1 : 0,
        Number(game.betAmount || 0),
        game.createdAt || Date.now(),
      ],
    });
  } catch (err) {
    console.error(`Failed to save active Keynes game ${game.gameId}:`, err.message);
  }
}

export async function updateActiveKeynesGameMessageId(gameId, messageId) {
  try {
    await db.execute({
      sql: 'UPDATE active_keynes_games SET message_id = ? WHERE game_id = ?',
      args: [messageId, String(gameId)],
    });
  } catch (err) {
    console.error(`Failed to update message_id for Keynes game ${gameId}:`, err.message);
  }
}

export async function updateActiveKeynesGameStatus(gameId, status) {
  try {
    await db.execute({
      sql: 'UPDATE active_keynes_games SET status = ? WHERE game_id = ?',
      args: [status, String(gameId)],
    });
  } catch (err) {
    console.error(`Failed to update status for Keynes game ${gameId}:`, err.message);
  }
}

export async function getActiveKeynesGame(gameId) {
  try {
    const res = await db.execute({
      sql: 'SELECT * FROM active_keynes_games WHERE game_id = ?',
      args: [String(gameId)],
    });
    if (res.rows.length === 0) return null;
    const r = res.rows[0];
    return {
      gameId: String(r.game_id),
      chatId: String(r.chat_id),
      messageId: r.message_id,
      hostUserId: String(r.host_user_id),
      hostName: r.host_name,
      status: r.status,
      isAutomated: Boolean(r.is_automated),
      betAmount: Number(r.bet_amount || 0),
      createdAt: Number(r.created_at),
    };
  } catch (err) {
    console.error(`Failed to fetch active Keynes game ${gameId}:`, err.message);
    return null;
  }
}

export async function saveKeynesPick(gameId, pickObj) {
  try {
    await db.execute({
      sql: `
        INSERT INTO keynes_picks (game_id, user_id, display_name, username, pick)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(game_id, user_id) DO UPDATE SET
          display_name = excluded.display_name,
          username = excluded.username,
          pick = excluded.pick
      `,
      args: [
        String(gameId),
        Number(pickObj.userId),
        pickObj.name || pickObj.displayName || 'Player',
        pickObj.username || null,
        Number(pickObj.pick),
      ],
    });
  } catch (err) {
    console.error(`Failed to save pick for user ${pickObj.userId} in game ${gameId}:`, err.message);
  }
}

export async function getKeynesPicks(gameId) {
  try {
    const res = await db.execute({
      sql: 'SELECT user_id, display_name, username, pick FROM keynes_picks WHERE game_id = ?',
      args: [String(gameId)],
    });
    const picks = new Map();
    for (const r of res.rows) {
      picks.set(Number(r.user_id), {
        userId: Number(r.user_id),
        name: r.display_name,
        fullName: r.display_name,
        username: r.username || '',
        pick: Number(r.pick),
      });
    }
    return picks;
  } catch (err) {
    console.error(`Failed to get picks for Keynes game ${gameId}:`, err.message);
    return new Map();
  }
}

export async function getOpenKeynesGameForChat(chatId) {
  try {
    const res = await db.execute({
      sql: "SELECT * FROM active_keynes_games WHERE chat_id = ? AND status = 'open' LIMIT 1",
      args: [String(chatId)],
    });
    if (res.rows.length === 0) return null;
    const r = res.rows[0];
    return {
      gameId: String(r.game_id),
      chatId: String(r.chat_id),
      messageId: r.message_id,
      hostUserId: String(r.host_user_id),
      hostName: r.host_name,
      status: r.status,
      isAutomated: Boolean(r.is_automated),
      betAmount: Number(r.bet_amount || 0),
      createdAt: Number(r.created_at),
    };
  } catch (err) {
    console.error(`Failed to check open Keynes game in chat ${chatId}:`, err.message);
    return null;
  }
}

export async function getAllOpenKeynesGames() {
  try {
    const res = await db.execute("SELECT * FROM active_keynes_games WHERE status = 'open'");
    return res.rows.map((r) => ({
      gameId: String(r.game_id),
      chatId: String(r.chat_id),
      messageId: r.message_id,
      hostUserId: String(r.host_user_id),
      hostName: r.host_name,
      status: r.status,
      isAutomated: Boolean(r.is_automated),
      betAmount: Number(r.bet_amount || 0),
      createdAt: Number(r.created_at),
    }));
  } catch (err) {
    console.error('Failed to get all open Keynes games:', err.message);
    return [];
  }
}

// ----------------- Quiz Arena DB Helpers -----------------

export async function recordQuizResult(chatId, playerStats) {
  if (!playerStats || playerStats.length === 0) return;
  const statements = [];

  for (const p of playerStats) {
    const userId = Number(p.userId);
    const username = p.username ? String(p.username).trim() : null;
    const fullName = p.fullName || p.name || 'Anonymous';
    const isWinner = p.isWinner ? 1 : 0;
    const correctCount = Number(p.correctCount || 0);
    const points = Number(p.points || 0);

    // 1. World Leaderboard
    statements.push({
      sql: `
        INSERT INTO quiz_leaderboard (user_id, username, full_name, wins, correct_answers, games_played, points)
        VALUES (?, ?, ?, ?, ?, 1, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          username = COALESCE(excluded.username, quiz_leaderboard.username),
          full_name = excluded.full_name,
          wins = quiz_leaderboard.wins + excluded.wins,
          correct_answers = quiz_leaderboard.correct_answers + excluded.correct_answers,
          games_played = quiz_leaderboard.games_played + 1,
          points = quiz_leaderboard.points + excluded.points
      `,
      args: [userId, username, fullName, isWinner, correctCount, points],
    });

    // 2. Group Leaderboard (if in a group chat)
    if (chatId) {
      statements.push({
        sql: `
          INSERT INTO quiz_group_stats (chat_id, user_id, username, full_name, wins, correct_answers, games_played, points)
          VALUES (?, ?, ?, ?, ?, ?, 1, ?)
          ON CONFLICT(chat_id, user_id) DO UPDATE SET
            username = COALESCE(excluded.username, quiz_group_stats.username),
            full_name = excluded.full_name,
            wins = quiz_group_stats.wins + excluded.wins,
            correct_answers = quiz_group_stats.correct_answers + excluded.correct_answers,
            games_played = quiz_group_stats.games_played + 1,
            points = quiz_group_stats.points + excluded.points
        `,
        args: [String(chatId), userId, username, fullName, isWinner, correctCount, points],
      });
    }
  }

  try {
    await db.batch(statements, 'write');
  } catch (err) {
    console.error('Failed to record Quiz result in Turso:', err.message);
  }
}

export async function getQuizLeaderboard(limit = 10, chatId = null) {
  try {
    if (chatId) {
      const res = await db.execute({
        sql: `
          SELECT user_id, username, full_name, wins, correct_answers, games_played, points
          FROM quiz_group_stats
          WHERE chat_id = ?
          ORDER BY points DESC, wins DESC
          LIMIT ?
        `,
        args: [String(chatId), limit],
      });
      return res.rows;
    }

    const res = await db.execute({
      sql: `
        SELECT user_id, username, full_name, wins, correct_answers, games_played, points
        FROM quiz_leaderboard
        ORDER BY points DESC, wins DESC
        LIMIT ?
      `,
      args: [limit],
    });
    return res.rows;
  } catch (err) {
    console.error('Failed to get quiz leaderboard:', err.message);
    return [];
  }
}

export async function getQuizUserStats(userId) {
  try {
    const res = await db.execute({
      sql: 'SELECT * FROM quiz_stats WHERE user_id = ? LIMIT 1',
      args: [Number(userId)],
    });
    if (res.rows && res.rows.length > 0) {
      const r = res.rows[0];
      let categoryStats = {};
      try {
        categoryStats = r.category_stats_json ? JSON.parse(r.category_stats_json) : {};
      } catch {
        categoryStats = {};
      }
      return {
        user_id: Number(r.user_id),
        username: r.username || null,
        full_name: r.full_name || 'Player',
        total_answered: Number(r.total_answered || 0),
        correct_answers: Number(r.correct_answers || 0),
        best_streak: Number(r.best_streak || 0),
        games_won: Number(r.games_won || 0),
        categoryStats,
        updated_at: r.updated_at || null,
      };
    }
    return null;
  } catch (err) {
    console.error('Failed to get quiz user stats:', err.message);
    return null;
  }
}

export async function updateQuizUserStats(playerStats = [], categoryKey = 'mixed') {
  if (!Array.isArray(playerStats) || playerStats.length === 0) return;
  const nowIso = new Date().toISOString();
  const cat = String(categoryKey || 'mixed').toLowerCase();

  for (const p of playerStats) {
    try {
      const uid = Number(p.userId);
      if (!uid) continue;
      const existing = await getQuizUserStats(uid);
      const catStats = existing?.categoryStats ? { ...existing.categoryStats } : {};
      const prevCat = catStats[cat] || { answered: 0, correct: 0, wins: 0 };

      const answeredAdd = Number(p.answeredCount || 0);
      const correctAdd = Number(p.correctCount || 0);
      const wonAdd = p.isWinner ? 1 : 0;

      catStats[cat] = {
        answered: Number(prevCat.answered || 0) + answeredAdd,
        correct: Number(prevCat.correct || 0) + correctAdd,
        wins: Number(prevCat.wins || 0) + wonAdd,
      };

      const nextTotalAnswered = Number(existing?.total_answered || 0) + answeredAdd;
      const nextCorrect = Number(existing?.correct_answers || 0) + correctAdd;
      const nextBestStreak = Math.max(Number(existing?.best_streak || 0), Number(p.bestStreak || 0));
      const nextWins = Number(existing?.games_won || 0) + wonAdd;

      await db.execute({
        sql: `
          INSERT INTO quiz_stats (user_id, username, full_name, total_answered, correct_answers, best_streak, games_won, category_stats_json, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET
            username = COALESCE(excluded.username, quiz_stats.username),
            full_name = excluded.full_name,
            total_answered = excluded.total_answered,
            correct_answers = excluded.correct_answers,
            best_streak = excluded.best_streak,
            games_won = excluded.games_won,
            category_stats_json = excluded.category_stats_json,
            updated_at = excluded.updated_at
        `,
        args: [
          uid,
          p.username || null,
          p.fullName || 'Player',
          nextTotalAnswered,
          nextCorrect,
          nextBestStreak,
          nextWins,
          JSON.stringify(catStats),
          nowIso,
        ],
      });
    } catch (err) {
      console.error(`Failed to update quiz_stats for ${p.userId}:`, err.message);
    }
  }
}

/**
 * Fetch random quiz questions from Turso by category with direct limit interpolation
 * and optional exclusion of recently played question IDs.
 */
export async function getRandomQuizQuestions(category, limit = 3, excludeIds = []) {
  try {
    const cleanCategory = String(category).trim().toLowerCase();
    const safeLimit = Math.max(1, Math.min(100, parseInt(limit, 10) || 3));

    let sql = `SELECT id, category, question, options_json, correct_index, explanation 
               FROM quiz_questions 
               WHERE LOWER(TRIM(category)) = ?`;
    const args = [cleanCategory];

    if (Array.isArray(excludeIds) && excludeIds.length > 0) {
      const validIds = excludeIds.map((id) => Number(id)).filter((id) => !isNaN(id));
      if (validIds.length > 0) {
        const placeholders = validIds.map(() => '?').join(',');
        sql += ` AND id NOT IN (${placeholders})`;
        args.push(...validIds);
      }
    }

    // Direct interpolation of the sanitized integer limit:
    sql += ` ORDER BY RANDOM() LIMIT ${safeLimit};`;

    const res = await db.execute({ sql, args });

    if (!res.rows || res.rows.length === 0) {
      console.warn(`[DB Quiz] 0 rows for category '${cleanCategory}' with excluded IDs count: ${excludeIds.length}`);
      return [];
    }

    return res.rows.map((row) => ({
      id: Number(row.id),
      category: String(row.category),
      question: String(row.question).trim(),
      options: typeof row.options_json === 'string' ? JSON.parse(row.options_json) : row.options_json,
      correctIndex: Number(row.correct_index),
      explanation: row.explanation ? String(row.explanation).trim() : '',
    }));
  } catch (err) {
    console.error(`[DB Quiz Error] Error querying category '${category}':`, err.message);
    return [];
  }
}

/**
 * Persistent Quiz anti-repeat helpers backed by quiz_seen_questions.
 */
export async function getSeenQuizFingerprints(chatId, scopeKey) {
  try {
    const res = await db.execute({
      sql: 'SELECT question_fp FROM quiz_seen_questions WHERE chat_id = ? AND scope_key = ?',
      args: [String(chatId), String(scopeKey)],
    });
    return new Set((res.rows || []).map((r) => String(r.question_fp)));
  } catch (err) {
    console.error(`[DB Quiz] Failed to load seen fingerprints (${scopeKey}):`, err.message);
    return new Set();
  }
}

export async function markQuizFingerprintsSeen(chatId, scopeKey, fingerprints = []) {
  const valid = [...new Set(fingerprints.map((fp) => String(fp || '').trim()).filter(Boolean))];
  if (valid.length === 0) return;

  const now = Date.now();
  const statements = valid.map((fp) => ({
    sql: `
      INSERT OR IGNORE INTO quiz_seen_questions (chat_id, scope_key, question_fp, seen_at)
      VALUES (?, ?, ?, ?)
    `,
    args: [String(chatId), String(scopeKey), fp, now],
  }));

  try {
    await db.batch(statements, 'write');
  } catch (err) {
    console.error(`[DB Quiz] Failed to mark seen fingerprints (${scopeKey}):`, err.message);
  }
}

export async function clearSeenQuizFingerprints(chatId, scopeKey) {
  try {
    await db.execute({
      sql: 'DELETE FROM quiz_seen_questions WHERE chat_id = ? AND scope_key = ?',
      args: [String(chatId), String(scopeKey)],
    });
  } catch (err) {
    console.error(`[DB Quiz] Failed to clear seen fingerprints (${scopeKey}):`, err.message);
  }
}

// ----------------- Unified Economy (Bits ⌬) Architecture -----------------

/**
 * One-time retroactive migration to credit historical Keynes wins as Bits.
 */
export async function migrateKeynesWinsToBits() {
  try {
    const res = await db.execute('SELECT user_id, username, full_name, wins FROM keynes_leaderboard WHERE wins > 0');
    if (!res.rows || res.rows.length === 0) return;

    let creditedCount = 0;
    const statements = [];

    for (const r of res.rows) {
      const wins = Number(r.wins || 0);
      if (wins > 0) {
        const historicalBits = wins * 50;
        statements.push({
          sql: `
            INSERT INTO user_economy (user_id, username, full_name, bits, total_earned, updated_at)
            VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(user_id) DO UPDATE SET
              username = COALESCE(excluded.username, user_economy.username),
              full_name = COALESCE(excluded.full_name, user_economy.full_name),
              bits = MAX(user_economy.bits, excluded.bits),
              total_earned = MAX(user_economy.total_earned, excluded.total_earned),
              updated_at = CURRENT_TIMESTAMP
          `,
          args: [Number(r.user_id), r.username || null, r.full_name || 'Player', historicalBits, historicalBits],
        });
        creditedCount++;
      }
    }

    if (statements.length > 0) {
      await db.batch(statements, 'write');
      console.log(`[Economy] Retroactively credited Bits to ${creditedCount} existing players.`);
    }
  } catch (err) {
    console.error('[Economy] Error in migrateKeynesWinsToBits:', err.message);
  }
}

// Run migration on startup
migrateKeynesWinsToBits().catch((err) => console.error('[Economy] Migration error:', err.message));

/**
 * Increment Bits (⌬) and total_earned atomically.
 */
export async function addBits(userId, username, fullName, amount) {
  const numericAmount = Number(amount) || 0;
  if (numericAmount <= 0) return;

  try {
    await db.execute({
      sql: `
        INSERT INTO user_economy (user_id, username, full_name, bits, total_earned, updated_at)
        VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(user_id) DO UPDATE SET
          username = COALESCE(excluded.username, user_economy.username),
          full_name = COALESCE(excluded.full_name, user_economy.full_name),
          bits = user_economy.bits + excluded.bits,
          total_earned = user_economy.total_earned + excluded.total_earned,
          updated_at = CURRENT_TIMESTAMP
      `,
      args: [
        Number(userId),
        username ? String(username).trim() : null,
        fullName || 'Player',
        numericAmount,
        numericAmount,
      ],
    });
  } catch (err) {
    console.error(`[Economy] Failed to add Bits for user ${userId}:`, err.message);
  }
}

/**
 * Calculate time remaining until the next midnight reset in Indian Standard Time (IST, UTC+5:30)
 * and return today's YYYY-MM-DD date key in IST.
 */
export function getTimeUntilMidnight() {
  const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
  const now = new Date();
  
  // Current time in IST
  const nowIstMs = now.getTime() + IST_OFFSET_MS;
  const nowIst = new Date(nowIstMs);

  // Next midnight in IST: Year/Month/Day of IST + 1 day at 00:00:00.000
  const y = nowIst.getUTCFullYear();
  const m = nowIst.getUTCMonth();
  const d = nowIst.getUTCDate();

  const nextMidnightIstMs = Date.UTC(y, m, d + 1, 0, 0, 0, 0);
  const diffMs = Math.max(0, nextMidnightIstMs - nowIstMs);

  const hours = Math.floor(diffMs / (1000 * 60 * 60));
  const minutes = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));

  // Today's calendar date in IST (YYYY-MM-DD)
  const todayKey = nowIst.toISOString().slice(0, 10);

  return { hours, minutes, todayKey };
}

/**
 * Claim calendar-day daily reward of 500 Bits (⌬) atomically.
 * Resets each day at midnight UTC.
 * Returns:
 *   { success: true, newBalance: number, bitsAwarded: 500 }
 *   or { success: false, remainingHours: number, remainingMinutes: number }
 */
export async function claimDailyReward(userId, username = null, fullName = 'Player') {
  const numericUserId = Number(userId);
  const safeUsername = username ? String(username).trim() : null;
  const safeFullName = fullName || 'Player';
  const { hours, minutes, todayKey } = getTimeUntilMidnight();

  try {
    // 1. Fetch current claim status
    const res = await db.execute({
      sql: 'SELECT bits, total_earned, last_daily_claim FROM user_economy WHERE user_id = ?',
      args: [numericUserId],
    });

    if (res.rows.length > 0) {
      const row = res.rows[0];
      const lastClaimStr = row.last_daily_claim ? String(row.last_daily_claim).slice(0, 10) : null;

      // If user already claimed today (calendar-day match)
      if (lastClaimStr === todayKey) {
        return {
          success: false,
          remainingHours: hours,
          remainingMinutes: minutes,
        };
      }
    }

    // 2. User is eligible (not claimed today) - update balance and last_daily_claim to todayKey
    const updateRes = await db.execute({
      sql: `
        INSERT INTO user_economy (user_id, username, full_name, bits, total_earned, last_daily_claim, updated_at)
        VALUES (?, ?, ?, 500, 500, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(user_id) DO UPDATE SET
          bits = user_economy.bits + 500,
          total_earned = user_economy.total_earned + 500,
          last_daily_claim = excluded.last_daily_claim,
          username = COALESCE(excluded.username, user_economy.username),
          full_name = COALESCE(excluded.full_name, user_economy.full_name),
          updated_at = CURRENT_TIMESTAMP
        RETURNING bits;
      `,
      args: [numericUserId, safeUsername, safeFullName, todayKey],
    });

    const newBalance = updateRes.rows?.[0]?.bits !== undefined
      ? Number(updateRes.rows[0].bits)
      : (await getUserEconomy(numericUserId)).bits;

    return {
      success: true,
      newBalance,
      bitsAwarded: 500,
    };
  } catch (err) {
    console.error(`[Economy] Failed to claim daily reward for user ${userId}:`, err.message);
    return {
      success: false,
      remainingHours: hours,
      remainingMinutes: minutes,
    };
  }
}

/**
 * Atomically transfer Bits (⌬) between two users in a single transaction.
 * Guarantees atomic check-and-deduct so double-spending is impossible.
 * Returns { success: boolean, reason?: string }
 */
export async function transferBitsAtomic({
  fromUserId,
  toUserId,
  toUsername = null,
  toFullName = 'Player',
  amount,
}) {
  const numericAmount = Math.floor(Number(amount));
  if (!Number.isInteger(numericAmount) || numericAmount <= 0) {
    return { success: false, reason: 'INVALID_AMOUNT' };
  }

  if (String(fromUserId) === String(toUserId)) {
    return { success: false, reason: 'SELF_TRANSFER' };
  }

  try {
    if (typeof db.transaction === 'function') {
      const tx = await db.transaction('write');
      try {
        const deductRes = await tx.execute({
          sql: `
            UPDATE user_economy
            SET bits = bits - ?, updated_at = CURRENT_TIMESTAMP
            WHERE user_id = ? AND bits >= ?
          `,
          args: [numericAmount, Number(fromUserId), numericAmount],
        });

        if (deductRes.rowsAffected === 0) {
          await tx.rollback();
          return { success: false, reason: 'INSUFFICIENT_FUNDS' };
        }

        await tx.execute({
          sql: `
            INSERT INTO user_economy (user_id, username, full_name, bits, total_earned, updated_at)
            VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(user_id) DO UPDATE SET
              username = COALESCE(excluded.username, user_economy.username),
              full_name = COALESCE(excluded.full_name, user_economy.full_name),
              bits = user_economy.bits + excluded.bits,
              total_earned = user_economy.total_earned + excluded.total_earned,
              updated_at = CURRENT_TIMESTAMP
          `,
          args: [
            Number(toUserId),
            toUsername ? String(toUsername).trim() : null,
            toFullName || 'Player',
            numericAmount,
            numericAmount,
          ],
        });

        await tx.commit();
        return { success: true };
      } catch (txErr) {
        await tx.rollback();
        throw txErr;
      }
    }
  } catch (err) {
    // Fall through to atomic conditional update check
  }

  // Fallback: Atomic inline check on deduct, then credit
  try {
    const deductRes = await db.execute({
      sql: `
        UPDATE user_economy
        SET bits = bits - ?, updated_at = CURRENT_TIMESTAMP
        WHERE user_id = ? AND bits >= ?
      `,
      args: [numericAmount, Number(fromUserId), numericAmount],
    });

    if (deductRes.rowsAffected === 0) {
      return { success: false, reason: 'INSUFFICIENT_FUNDS' };
    }

    await addBits(toUserId, toUsername, toFullName, numericAmount);
    return { success: true };
  } catch (fallbackErr) {
    console.error('[Economy] Transfer fallback error:', fallbackErr.message);
    return { success: false, reason: 'ERROR' };
  }
}

/**
 * Deduct Bits (⌬) atomically if user has sufficient balance.
 * Returns true if deduction succeeded, false if insufficient balance.
 */
export async function deductBits(userId, amount) {
  const numericAmount = Math.floor(Number(amount)) || 0;
  if (numericAmount <= 0) return true;

  try {
    const res = await db.execute({
      sql: `
        UPDATE user_economy
        SET bits = bits - ?, updated_at = CURRENT_TIMESTAMP
        WHERE user_id = ? AND bits >= ?
      `,
      args: [numericAmount, Number(userId), numericAmount],
    });
    return res.rowsAffected > 0;
  } catch (err) {
    console.error(`[Economy] Failed to deduct Bits for user ${userId}:`, err.message);
    return false;
  }
}

/**
 * Atomically lock/escrow wager amount from both dueling players in a single write batch.
 * If either player has insufficient balance, rolls back cleanly and returns false.
 */
export async function lockDuelEscrow(user1Id, user2Id, amount) {
  const wager = Math.floor(Number(amount));
  if (wager <= 0) return false;

  const statements = [
    {
      sql: `
        UPDATE user_economy
        SET bits = bits - ?, updated_at = CURRENT_TIMESTAMP
        WHERE user_id = ? AND bits >= ?
      `,
      args: [wager, Number(user1Id), wager],
    },
    {
      sql: `
        UPDATE user_economy
        SET bits = bits - ?, updated_at = CURRENT_TIMESTAMP
        WHERE user_id = ? AND bits >= ?
      `,
      args: [wager, Number(user2Id), wager],
    },
  ];

  try {
    const batchRes = await db.batch(statements, 'write');
    // Ensure both statements updated exactly 1 row
    const r1 = batchRes[0]?.rowsAffected ?? 0;
    const r2 = batchRes[1]?.rowsAffected ?? 0;

    if (r1 === 1 && r2 === 1) {
      return true;
    }

    // Partial deduction safeguard: refund if one succeeded and other failed
    if (r1 === 1 && r2 !== 1) {
      await addBits(user1Id, null, 'Player', wager);
    } else if (r2 === 1 && r1 !== 1) {
      await addBits(user2Id, null, 'Player', wager);
    }

    return false;
  } catch (err) {
    console.error('[Duel DB] Escrow lock error:', err.message);
    return false;
  }
}

/**
 * Award Russian Roulette duel pot to the survivor and credit total_earned.
 */
export async function awardDuelPot(winnerId, winnerUsername, winnerFullName, potAmount) {
  const pot = Math.floor(Number(potAmount));
  if (pot <= 0) return;

  try {
    await db.execute({
      sql: `
        INSERT INTO user_economy (user_id, username, full_name, bits, total_earned, updated_at)
        VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(user_id) DO UPDATE SET
          bits = user_economy.bits + excluded.bits,
          total_earned = user_economy.total_earned + excluded.bits,
          username = COALESCE(excluded.username, user_economy.username),
          full_name = COALESCE(excluded.full_name, user_economy.full_name),
          updated_at = CURRENT_TIMESTAMP
      `,
      args: [
        Number(winnerId),
        winnerUsername ? String(winnerUsername).trim() : null,
        winnerFullName || 'Player',
        pot,
        pot,
      ],
    });
  } catch (err) {
    console.error(`[Duel DB] Failed to award pot to ${winnerId}:`, err.message);
  }
}

/**
 * Fetch current user economy stats (bits, total_earned, rank).
 */
export async function getUserEconomy(userId) {
  try {
    const res = await db.execute({
      sql: 'SELECT user_id, username, full_name, bits, total_earned FROM user_economy WHERE user_id = ?',
      args: [Number(userId)],
    });

    if (res.rows.length === 0) {
      return {
        userId: Number(userId),
        bits: 0,
        totalEarned: 0,
        rank: null,
      };
    }

    const row = res.rows[0];
    const userBits = Number(row.bits || 0);

    // Compute rank
    const rankRes = await db.execute({
      sql: 'SELECT COUNT(*) as higherCount FROM user_economy WHERE bits > ?',
      args: [userBits],
    });
    const rank = Number(rankRes.rows[0]?.higherCount || 0) + 1;

    return {
      userId: Number(row.user_id),
      username: row.username,
      fullName: row.full_name,
      bits: userBits,
      totalEarned: Number(row.total_earned || 0),
      rank,
    };
  } catch (err) {
    console.error(`[Economy] Error fetching economy for user ${userId}:`, err.message);
    return {
      userId: Number(userId),
      bits: 0,
      totalEarned: 0,
      rank: null,
    };
  }
}

/**
 * Find user by username or userId from economy / leaderboard records.
 */
export async function findUserEconomy(identifier) {
  if (!identifier) return null;
  const cleanId = String(identifier).trim().replace(/^@/, '');

  try {
    // If numeric, try by user_id first
    if (/^\d+$/.test(cleanId)) {
      const byId = await getUserEconomy(cleanId);
      if (byId && byId.fullName && byId.fullName !== 'Player') {
        return byId;
      }
    }

    // Try by case-insensitive username match in user_economy
    const res = await db.execute({
      sql: 'SELECT user_id, username, full_name, bits, total_earned FROM user_economy WHERE LOWER(username) = LOWER(?) LIMIT 1',
      args: [cleanId],
    });

    if (res.rows.length > 0) {
      return await getUserEconomy(res.rows[0].user_id);
    }

    // Fallback: search keynes_leaderboard or quiz_leaderboard to discover user_id
    const lbRes = await db.execute({
      sql: `
        SELECT user_id FROM keynes_leaderboard WHERE LOWER(username) = LOWER(?)
        UNION
        SELECT user_id FROM quiz_leaderboard WHERE LOWER(username) = LOWER(?)
        LIMIT 1
      `,
      args: [cleanId, cleanId],
    });

    if (lbRes.rows.length > 0) {
      return await getUserEconomy(lbRes.rows[0].user_id);
    }

    return null;
  } catch (err) {
    console.error(`[Economy] Error finding user economy for ${identifier}:`, err.message);
    return null;
  }
}

/**
 * Get top economy players sorted by bits DESC.
 * Supports group-scoped leaderboard if chatId is provided, or global.
 */
export async function getEconomyLeaderboard(limit = 10, chatId = null) {
  try {
    if (chatId) {
      // Group leaderboard: filter users who have played games (Keynes or Quiz) in this group
      const res = await db.execute({
        sql: `
          SELECT u.user_id, u.username, u.full_name, u.bits, u.total_earned
          FROM user_economy u
          WHERE u.user_id IN (
            SELECT user_id FROM keynes_group_stats WHERE chat_id = ?
            UNION
            SELECT user_id FROM quiz_group_stats WHERE chat_id = ?
          )
          ORDER BY u.bits DESC, u.total_earned DESC
          LIMIT ?
        `,
        args: [String(chatId), String(chatId), limit],
      });
      return res.rows;
    }

    const res = await db.execute({
      sql: `
        SELECT user_id, username, full_name, bits, total_earned
        FROM user_economy
        ORDER BY bits DESC, total_earned DESC
        LIMIT ?
      `,
      args: [limit],
    });
    return res.rows;
  } catch (err) {
    console.error('[Economy] Failed to get economy leaderboard:', err.message);
    return [];
  }
}

// ----------------- Imposter Database Helpers -----------------

/**
 * Fetch a random imposter word with category.
 */
export async function getRandomImposterWord() {
  try {
    const res = await db.execute('SELECT category, word FROM imposter_words ORDER BY RANDOM() LIMIT 1');
    if (res.rows && res.rows.length > 0) {
      return {
        category: String(res.rows[0].category),
        word: String(res.rows[0].word),
      };
    }
  } catch (err) {
    console.error('[Imposter DB] Failed to fetch random word:', err.message);
  }
  // Safe in-memory fallback
  return { category: 'Places', word: 'Airport' };
}

// Backward compatibility alias
export const getRandomUndercoverWord = getRandomImposterWord;

/**
 * Atomically record Imposter match results, stats, and Bits payouts.
 * Supports pot distribution among winners.
 */
export async function recordImposterResult({ winners = [], losers = [], imposterIds = [], guessedWord = false, chatId, payoutPerWinner = 0 }) {
  const statements = [];
  const imposterSet = new Set((Array.isArray(imposterIds) ? imposterIds : [imposterIds]).map(Number));

  // 1. Process Winners
  for (const w of winners) {
    const userId = Number(w.userId);
    const isImposter = imposterSet.has(userId);
    const username = w.username ? String(w.username).trim() : null;
    const fullName = w.fullName || w.name || 'Player';
    const rewardBits = payoutPerWinner > 0 ? payoutPerWinner : (isImposter ? 150 : 60);

    statements.push({
      sql: `
        INSERT INTO imposter_stats (user_id, chat_id, username, full_name, games_played, civilian_wins, imposter_wins, imposter_guesses)
        VALUES (?, ?, ?, ?, 1, ?, ?, ?)
        ON CONFLICT(user_id, chat_id) DO UPDATE SET
          username = COALESCE(excluded.username, imposter_stats.username),
          full_name = excluded.full_name,
          games_played = imposter_stats.games_played + 1,
          civilian_wins = imposter_stats.civilian_wins + excluded.civilian_wins,
          imposter_wins = imposter_stats.imposter_wins + excluded.imposter_wins,
          imposter_guesses = imposter_stats.imposter_guesses + excluded.imposter_guesses
      `,
      args: [
        userId,
        String(chatId),
        username,
        fullName,
        isImposter ? 0 : 1,
        isImposter ? 1 : 0,
        isImposter && guessedWord ? 1 : 0,
      ],
    });

    // Credit Bits to winner
    addBits(userId, username, fullName, rewardBits).catch((e) =>
      console.error(`[Imposter DB] Failed to credit bits to winner ${userId}:`, e.message)
    );
  }

  // 2. Process Losers
  for (const l of losers) {
    const userId = Number(l.userId);
    const isImposter = imposterSet.has(userId);
    const username = l.username ? String(l.username).trim() : null;
    const fullName = l.fullName || l.name || 'Player';

    statements.push({
      sql: `
        INSERT INTO imposter_stats (user_id, chat_id, username, full_name, games_played, civilian_wins, imposter_wins, imposter_guesses)
        VALUES (?, ?, ?, ?, 1, 0, 0, 0)
        ON CONFLICT(user_id, chat_id) DO UPDATE SET
          username = COALESCE(excluded.username, imposter_stats.username),
          full_name = excluded.full_name,
          games_played = imposter_stats.games_played + 1
      `,
      args: [userId, String(chatId), username, fullName],
    });
  }

  try {
    if (statements.length > 0) {
      await db.batch(statements, 'write');
    }
  } catch (err) {
    console.error('[Imposter DB] Failed to record stats batch:', err.message);
  }
}

// Backward compatibility alias
export const recordUndercoverResult = recordImposterResult;


/**
 * Atomically record points and wins for a user in Word Seek alongside Bits reward in a single atomic transaction.
 * Strictly requires mode in [4, 5, 6] and targets (user_id, chat_id, mode).
 */
export async function recordWordSeekWinAtomic({ userId, chatId, username, fullName, points, bits, mode }) {
  const cleanUsername = username ? String(username).trim() : null;
  const cleanFullName = fullName || 'Player';
  const earnedPoints = Math.max(0, parseInt(points, 10) || 0);
  const earnedBits = Math.max(0, parseInt(bits, 10) || 0);

  const cleanMode = Number(mode);
  if (![4, 5, 6].includes(cleanMode)) {
    throw new Error(`Invalid Word Seek mode: ${mode}`);
  }

  const statements = [
    {
      sql: `
        INSERT INTO word_seek_stats (user_id, chat_id, username, full_name, points, wins, mode)
        VALUES (?, ?, ?, ?, ?, 1, ?)
        ON CONFLICT(user_id, chat_id, mode) DO UPDATE SET
          username = COALESCE(excluded.username, word_seek_stats.username),
          full_name = excluded.full_name,
          points = word_seek_stats.points + excluded.points,
          wins = word_seek_stats.wins + 1
      `,
      args: [Number(userId), String(chatId), cleanUsername, cleanFullName, earnedPoints, cleanMode],
    },
    {
      sql: `
        INSERT INTO user_economy (user_id, username, full_name, bits, total_earned, updated_at)
        VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(user_id) DO UPDATE SET
          bits = user_economy.bits + excluded.bits,
          total_earned = user_economy.total_earned + excluded.bits,
          username = COALESCE(excluded.username, user_economy.username),
          full_name = excluded.full_name,
          updated_at = CURRENT_TIMESTAMP
      `,
      args: [Number(userId), cleanUsername, cleanFullName, earnedBits, earnedBits],
    },
  ];

  await db.batch(statements, 'write');
}

/**
 * Atomically record points and wins for a user in Word Seek (with mode: 4, 5, 6).
 */
export async function recordWordSeekWin(userId, chatId, username, fullName, points, mode = 5) {
  const cleanUsername = username ? String(username).trim() : null;
  const cleanFullName = fullName || 'Player';
  const earnedPoints = Math.max(0, parseInt(points, 10) || 0);

  const cleanMode = Number(mode);
  if (![4, 5, 6].includes(cleanMode)) {
    throw new Error(`Invalid Word Seek mode: ${mode}`);
  }

  await db.execute({
    sql: `
      INSERT INTO word_seek_stats (user_id, chat_id, username, full_name, points, wins, mode)
      VALUES (?, ?, ?, ?, ?, 1, ?)
      ON CONFLICT(user_id, chat_id, mode) DO UPDATE SET
        username = COALESCE(excluded.username, word_seek_stats.username),
        full_name = excluded.full_name,
        points = word_seek_stats.points + excluded.points,
        wins = word_seek_stats.wins + 1
    `,
    args: [Number(userId), String(chatId), cleanUsername, cleanFullName, earnedPoints, cleanMode],
  });
}

/**
 * Fetch top Word Seek leaderboard with mode & scope filtering.
 * mode: 'all' | 4 | 5 | 6
 * chatId: string | null (null for global)
 */
export async function getWordSeekLeaderboard({ mode = 'all', chatId = null, limit = 10 } = {}) {
  try {
    const isModeFiltered = mode !== 'all' && ['4', '5', '6', 4, 5, 6].includes(mode);
    const numericMode = isModeFiltered ? parseInt(mode, 10) : null;
    const isChatScope = Boolean(chatId && chatId !== 'global');

    let sql = '';
    const args = [];

    if (isChatScope) {
      if (isModeFiltered) {
        sql = `
          SELECT user_id, username, full_name, points, wins
          FROM word_seek_stats
          WHERE chat_id = ? AND mode = ?
          ORDER BY points DESC, wins DESC
          LIMIT ?
        `;
        args.push(String(chatId), numericMode, limit);
      } else {
        sql = `
          SELECT user_id,
                 MAX(username) as username,
                 MAX(full_name) as full_name,
                 SUM(points) as points,
                 SUM(wins) as wins
          FROM word_seek_stats
          WHERE chat_id = ?
          GROUP BY user_id
          ORDER BY points DESC, wins DESC
          LIMIT ?
        `;
        args.push(String(chatId), limit);
      }
    } else {
      // Global scope
      if (isModeFiltered) {
        sql = `
          SELECT user_id,
                 MAX(username) as username,
                 MAX(full_name) as full_name,
                 SUM(points) as points,
                 SUM(wins) as wins
          FROM word_seek_stats
          WHERE mode = ?
          GROUP BY user_id
          ORDER BY points DESC, wins DESC
          LIMIT ?
        `;
        args.push(numericMode, limit);
      } else {
        sql = `
          SELECT user_id,
                 MAX(username) as username,
                 MAX(full_name) as full_name,
                 SUM(points) as points,
                 SUM(wins) as wins
          FROM word_seek_stats
          GROUP BY user_id
          ORDER BY points DESC, wins DESC
          LIMIT ?
        `;
        args.push(limit);
      }
    }

    const res = await db.execute({ sql, args });
    return res.rows || [];
  } catch (err) {
    console.error('[WordSeek DB] Failed to fetch Word Seek leaderboard:', err.message);
    return [];
  }
}

await db.execute(`
  CREATE TABLE IF NOT EXISTS chat_mute_settings (
    chat_id TEXT PRIMARY KEY,
    mute_until INTEGER DEFAULT 0,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

await db.execute(`
  CREATE TABLE IF NOT EXISTS chat_settings (
    chat_id TEXT PRIMARY KEY,
    keynes_enabled INTEGER DEFAULT 0,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  );
`);

try {
  await db.execute('ALTER TABLE chat_settings ADD COLUMN keynes_enabled INTEGER DEFAULT 0;');
} catch (e) {
  // Column already exists or freshly created
}

/**
 * Set chat mute expiry in database (milliseconds timestamp).
 */
export async function setChatMuteExpiry(chatId, expiryTimestamp) {
  try {
    await db.execute({
      sql: `
        INSERT INTO chat_mute_settings (chat_id, mute_until, updated_at)
        VALUES (?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(chat_id) DO UPDATE SET
          mute_until = excluded.mute_until,
          updated_at = CURRENT_TIMESTAMP
      `,
      args: [String(chatId), Number(expiryTimestamp) || 0],
    });
  } catch (err) {
    console.error(`[Mute DB] Failed to set mute expiry for ${chatId}:`, err.message);
  }
}

/**
 * Get chat mute expiry timestamp in milliseconds.
 */
export async function getChatMuteExpiry(chatId) {
  try {
    const res = await db.execute({
      sql: 'SELECT mute_until FROM chat_mute_settings WHERE chat_id = ?',
      args: [String(chatId)],
    });
    if (res.rows && res.rows.length > 0) {
      return Number(res.rows[0].mute_until) || 0;
    }
    return 0;
  } catch (err) {
    console.error(`[Mute DB] Failed to get mute expiry for ${chatId}:`, err.message);
    return 0;
  }
}

/**
 * Check whether Keynesian hourly drops are enabled for a given chat.
 * Default is disabled (false) unless explicitly enabled (1).
 */
export async function isKeynesEnabled(chatId) {
  try {
    const res = await db.execute({
      sql: 'SELECT keynes_enabled FROM chat_settings WHERE chat_id = ?',
      args: [String(chatId)],
    });
    if (res.rows && res.rows.length > 0) {
      return Number(res.rows[0].keynes_enabled) === 1;
    }
    return false;
  } catch (err) {
    console.error(`[Keynes DB] Failed to check isKeynesEnabled for ${chatId}:`, err.message);
    return false;
  }
}

/**
 * Toggle Keynesian hourly drops for a chat.
 * Flips 0 -> 1 or 1 -> 0 and returns the new boolean state.
 */
export async function toggleKeynesDrop(chatId) {
  try {
    const currentlyEnabled = await isKeynesEnabled(chatId);
    const nextState = currentlyEnabled ? 0 : 1;

    await db.execute({
      sql: `
        INSERT INTO chat_settings (chat_id, keynes_enabled, updated_at)
        VALUES (?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(chat_id) DO UPDATE SET
          keynes_enabled = excluded.keynes_enabled,
          updated_at = CURRENT_TIMESTAMP
      `,
      args: [String(chatId), nextState],
    });

    return nextState === 1;
  } catch (err) {
    console.error(`[Keynes DB] Failed to toggleKeynesDrop for ${chatId}:`, err.message);
    throw err;
  }
}

// ----------------- Shipping (Couple of the Day) Schema & Helpers -----------------
await db.execute(`
  CREATE TABLE IF NOT EXISTS shipping_candidates (
    chat_id TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    username TEXT,
    first_name TEXT,
    last_seen TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (chat_id, user_id)
  );
`);

await db.execute(`
  CREATE TABLE IF NOT EXISTS shipping_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id TEXT NOT NULL,
    user1_id INTEGER NOT NULL,
    user1_name TEXT NOT NULL,
    user2_id INTEGER NOT NULL,
    user2_name TEXT NOT NULL,
    shipped_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  );
`);

await db.execute(`
  CREATE TABLE IF NOT EXISTS shipping_daily (
    chat_id TEXT NOT NULL,
    ship_date TEXT NOT NULL,
    user1_id INTEGER NOT NULL,
    user1_name TEXT NOT NULL,
    user2_id INTEGER NOT NULL,
    user2_name TEXT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (chat_id, ship_date)
  );
`);

await db.execute(`
  CREATE TABLE IF NOT EXISTS shipping_user_stats (
    user_id INTEGER NOT NULL,
    chat_id TEXT NOT NULL,
    times_chosen INTEGER DEFAULT 0,
    PRIMARY KEY (user_id, chat_id)
  );
`);

try {
  await db.execute('CREATE INDEX IF NOT EXISTS idx_ship_hist_chat ON shipping_history(chat_id, shipped_at DESC);');
} catch (e) {
  // Index creation non-blocking
}

/**
 * Upsert active chat member into shipping_candidates.
 */
export async function recordShippingCandidate(chatId, userId, username, firstName) {
  try {
    await db.execute({
      sql: `
        INSERT INTO shipping_candidates (chat_id, user_id, username, first_name, last_seen)
        VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(chat_id, user_id) DO UPDATE SET
          username = excluded.username,
          first_name = excluded.first_name,
          last_seen = CURRENT_TIMESTAMP
      `,
      args: [String(chatId), Number(userId), username || null, firstName || 'Player'],
    });
  } catch (err) {
    console.error(`[Shipping DB] Failed to record candidate ${userId} in ${chatId}:`, err.message);
  }
}

/**
 * Get the latest couple chosen in this chat.
 */
export async function getLatestShipRecord(chatId) {
  try {
    const res = await db.execute({
      sql: `
        SELECT id, chat_id, user1_id, user1_name, user2_id, user2_name, shipped_at
        FROM shipping_history
        WHERE chat_id = ?
        ORDER BY id DESC
        LIMIT 1
      `,
      args: [String(chatId)],
    });
    if (res.rows && res.rows.length > 0) {
      const r = res.rows[0];
      return {
        id: r.id,
        chatId: r.chat_id,
        user1Id: Number(r.user1_id),
        user1Name: r.user1_name,
        user2Id: Number(r.user2_id),
        user2Name: r.user2_name,
        shippedAt: r.shipped_at,
      };
    }
    return null;
  } catch (err) {
    console.error(`[Shipping DB] Failed to get latest ship for ${chatId}:`, err.message);
    return null;
  }
}

/**
 * Fetch all eligible candidates for a chat.
 * Pulls from shipping_candidates first, and automatically backfills from
 * existing game activity tables (Keynes, Word Seek, Quiz, Imposter) for this chat.
 * Strictly deduplicates by user_id.
 */
export async function getShippingCandidates(chatId) {
  try {
    const res = await db.execute({
      sql: `
        SELECT user_id, username, first_name
        FROM (
          SELECT user_id, username, first_name FROM shipping_candidates WHERE chat_id = ?
          UNION
          SELECT user_id, username, full_name as first_name FROM keynes_group_stats WHERE chat_id = ?
          UNION
          SELECT user_id, username, full_name as first_name FROM word_seek_stats WHERE chat_id = ?
          UNION
          SELECT user_id, username, full_name as first_name FROM quiz_group_stats WHERE chat_id = ?
          UNION
          SELECT user_id, username, full_name as first_name FROM imposter_stats WHERE CAST(chat_id AS TEXT) = ?
        )
        WHERE user_id IS NOT NULL AND user_id > 0
      `,
      args: [String(chatId), String(chatId), String(chatId), String(chatId), String(chatId)],
    });

    const uniqueMap = new Map();
    for (const row of res.rows || []) {
      const uid = String(row.user_id);
      if (!uid || uid === 'undefined' || uid === 'null' || uid === '0') continue;
      if (!uniqueMap.has(uid)) {
        uniqueMap.set(uid, {
          userId: Number(row.user_id),
          username: row.username || null,
          firstName: row.first_name || 'Member',
        });
      }
    }

    return Array.from(uniqueMap.values());
  } catch (err) {
    console.error(`[Shipping DB] Failed to fetch candidates for ${chatId}:`, err.message);
    return [];
  }
}

/**
 * Get the locked Couple of the Day for a chat on a given IST date (YYYY-MM-DD).
 */
export async function getDailyCouple(chatId, shipDate) {
  try {
    const res = await db.execute({
      sql: `
        SELECT chat_id, ship_date, user1_id, user1_name, user2_id, user2_name, created_at
        FROM shipping_daily
        WHERE chat_id = ? AND ship_date = ?
        LIMIT 1
      `,
      args: [String(chatId), String(shipDate)],
    });
    if (res.rows && res.rows.length > 0) {
      const r = res.rows[0];
      return {
        chatId: r.chat_id,
        shipDate: r.ship_date,
        user1Id: Number(r.user1_id),
        user1Name: r.user1_name,
        user2Id: Number(r.user2_id),
        user2Name: r.user2_name,
        createdAt: r.created_at,
      };
    }

    // Fallback: check shipping_history for today in case of pre-existing record
    const histRes = await db.execute({
      sql: `
        SELECT id, chat_id, user1_id, user1_name, user2_id, user2_name, shipped_at
        FROM shipping_history
        WHERE chat_id = ? AND (DATE(shipped_at, '+330 minutes') = ? OR DATE(shipped_at) = ?)
        ORDER BY id DESC
        LIMIT 1
      `,
      args: [String(chatId), String(shipDate), String(shipDate)],
    });
    if (histRes.rows && histRes.rows.length > 0) {
      const hr = histRes.rows[0];
      // Backfill into shipping_daily
      await db.execute({
        sql: `
          INSERT OR IGNORE INTO shipping_daily (chat_id, ship_date, user1_id, user1_name, user2_id, user2_name, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `,
        args: [
          String(chatId),
          String(shipDate),
          Number(hr.user1_id),
          String(hr.user1_name),
          Number(hr.user2_id),
          String(hr.user2_name),
          hr.shipped_at || new Date().toISOString(),
        ],
      }).catch(() => {});

      return {
        chatId: hr.chat_id,
        shipDate,
        user1Id: Number(hr.user1_id),
        user1Name: hr.user1_name,
        user2Id: Number(hr.user2_id),
        user2Name: hr.user2_name,
        createdAt: hr.shipped_at,
      };
    }

    return null;
  } catch (err) {
    console.error(`[Shipping DB] Failed to get daily couple for ${chatId}:`, err.message);
    return null;
  }
}

/**
 * Atomically record the locked Couple of the Day in shipping_daily,
 * history, and increment user times_chosen counters.
 */
export async function recordDailyCouple(chatId, shipDate, user1, user2) {
  const statements = [
    {
      sql: `
        INSERT INTO shipping_daily (chat_id, ship_date, user1_id, user1_name, user2_id, user2_name, created_at)
        VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(chat_id, ship_date) DO NOTHING
      `,
      args: [String(chatId), String(shipDate), Number(user1.userId), String(user1.name), Number(user2.userId), String(user2.name)],
    },
    {
      sql: `
        INSERT INTO shipping_history (chat_id, user1_id, user1_name, user2_id, user2_name, shipped_at)
        VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      `,
      args: [String(chatId), Number(user1.userId), String(user1.name), Number(user2.userId), String(user2.name)],
    },
    {
      sql: `
        INSERT INTO shipping_user_stats (user_id, chat_id, times_chosen)
        VALUES (?, ?, 1)
        ON CONFLICT(user_id, chat_id) DO UPDATE SET
          times_chosen = shipping_user_stats.times_chosen + 1
      `,
      args: [Number(user1.userId), String(chatId)],
    },
    {
      sql: `
        INSERT INTO shipping_user_stats (user_id, chat_id, times_chosen)
        VALUES (?, ?, 1)
        ON CONFLICT(user_id, chat_id) DO UPDATE SET
          times_chosen = shipping_user_stats.times_chosen + 1
      `,
      args: [Number(user2.userId), String(chatId)],
    },
  ];

  try {
    await db.batch(statements, 'write');
  } catch (err) {
    console.error(`[Shipping DB] Failed to record daily couple in ${chatId}:`, err.message);
    throw err;
  }
}

/**
 * Record a new couple in history and increment user times_chosen counters atomically.
 */
export async function recordNewShip(chatId, user1, user2) {
  const statements = [
    {
      sql: `
        INSERT INTO shipping_history (chat_id, user1_id, user1_name, user2_id, user2_name, shipped_at)
        VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      `,
      args: [String(chatId), Number(user1.userId), String(user1.name), Number(user2.userId), String(user2.name)],
    },
    {
      sql: `
        INSERT INTO shipping_user_stats (user_id, chat_id, times_chosen)
        VALUES (?, ?, 1)
        ON CONFLICT(user_id, chat_id) DO UPDATE SET
          times_chosen = shipping_user_stats.times_chosen + 1
      `,
      args: [Number(user1.userId), String(chatId)],
    },
    {
      sql: `
        INSERT INTO shipping_user_stats (user_id, chat_id, times_chosen)
        VALUES (?, ?, 1)
        ON CONFLICT(user_id, chat_id) DO UPDATE SET
          times_chosen = shipping_user_stats.times_chosen + 1
      `,
      args: [Number(user2.userId), String(chatId)],
    },
  ];

  try {
    await db.batch(statements, 'write');
  } catch (err) {
    console.error(`[Shipping DB] Failed to record new ship in ${chatId}:`, err.message);
    throw err;
  }
}

/**
 * Get recent shipping pairs for a chat to avoid repeat selections.
 */
export async function getRecentShippingPairs(chatId, limit = 5) {
  try {
    const res = await db.execute({
      sql: `
        SELECT user1_id, user2_id
        FROM shipping_history
        WHERE chat_id = ?
        ORDER BY id DESC
        LIMIT ?
      `,
      args: [String(chatId), Number(limit)],
    });
    if (!res.rows) return [];
    return res.rows.map((r) => ({
      user1Id: Number(r.user1_id),
      user2Id: Number(r.user2_id),
    }));
  } catch (err) {
    console.error(`[Shipping DB] Failed to get recent shipping pairs for ${chatId}:`, err.message);
    return [];
  }
}

/**
 * Clear today's shipping records across all groups in IST timezone.
 * Returns count of deleted rows.
 */
export async function clearTodayShippingRecords() {
  try {
    const { todayKey } = getTimeUntilMidnight();
    // Clear both shipping_daily and shipping_history for today
    const res = await db.batch([
      {
        sql: `DELETE FROM shipping_daily WHERE ship_date = ?`,
        args: [todayKey],
      },
      {
        sql: `
          DELETE FROM shipping_history
          WHERE DATE(shipped_at, '+330 minutes') = ?
             OR DATE(shipped_at) = ?
        `,
        args: [todayKey, todayKey],
      },
    ], 'write');
    return (res[0]?.rowsAffected || 0) + (res[1]?.rowsAffected || 0);
  } catch (err) {
    console.error('[Shipping DB] Failed to clear today shipping records:', err.message);
    throw err;
  }
}

/**
 * Get recent shipping history for a chat.
 */
export async function getShippingHistory(chatId, limit = 10) {
  try {
    const res = await db.execute({
      sql: `
        SELECT user1_id, user1_name, user2_id, user2_name, shipped_at
        FROM shipping_history
        WHERE chat_id = ?
        ORDER BY id DESC
        LIMIT ?
      `,
      args: [String(chatId), Number(limit)],
    });
    return (res.rows || []).map((r) => ({
      user1Id: Number(r.user1_id),
      user1Name: r.user1_name,
      user2Id: Number(r.user2_id),
      user2Name: r.user2_name,
      shippedAt: r.shipped_at,
    }));
  } catch (err) {
    console.error(`[Shipping DB] Failed to fetch shipping history for ${chatId}:`, err.message);
    return [];
  }
}

/**
 * Get personal shipping statistics for a user across all chats.
 */
export async function getUserShippingStats(userId) {
  try {
    const res = await db.execute({
      sql: `
        SELECT COUNT(DISTINCT chat_id) as total_chats,
               COALESCE(SUM(times_chosen), 0) as total_times
        FROM shipping_user_stats
        WHERE user_id = ?
      `,
      args: [Number(userId)],
    });
    if (res.rows && res.rows.length > 0) {
      return {
        totalChats: Number(res.rows[0].total_chats) || 0,
        totalTimes: Number(res.rows[0].total_times) || 0,
      };
    }
    return { totalChats: 0, totalTimes: 0 };
  } catch (err) {
    console.error(`[Shipping DB] Failed to fetch user shipping stats for ${userId}:`, err.message);
    return { totalChats: 0, totalTimes: 0 };
  }
}

/**
 * Record UNO match results atomically and update user stats.
 */
export async function recordUnoResult(chatId, winner, allPlayers = []) {
  try {
    const statements = [];

    for (const player of allPlayers) {
      const isWinner = String(player.id) === String(winner.id);
      statements.push({
        sql: `
          INSERT INTO uno_stats (user_id, chat_id, username, full_name, games_played, wins)
          VALUES (?, ?, ?, ?, 1, ?)
          ON CONFLICT(user_id, chat_id) DO UPDATE SET
            username = excluded.username,
            full_name = excluded.full_name,
            games_played = uno_stats.games_played + 1,
            wins = uno_stats.wins + excluded.wins
        `,
        args: [
          Number(player.id),
          String(chatId),
          player.username || null,
          player.name || 'Player',
          isWinner ? 1 : 0,
        ],
      });
    }

    if (statements.length > 0) {
      await db.batch(statements, 'write');
    }
  } catch (err) {
    console.error(`[Uno DB] Failed to record UNO result in ${chatId}:`, err.message);
  }
}

/**
 * Escrow buy-ins for an entire list of players in UNO match atomically.
 */
export async function lockUnoPotEscrow(players, wager) {
  if (!wager || wager <= 0) return true;
  try {
    const statements = [];
    for (const p of players) {
      statements.push({
        sql: `
          UPDATE user_economy
          SET bits = bits - ?, updated_at = CURRENT_TIMESTAMP
          WHERE user_id = ? AND bits >= ?
        `,
        args: [Number(wager), Number(p.id), Number(wager)],
      });
    }

    const results = await db.batch(statements, 'write');
    const allDeducted = results.every((r) => r.rowsAffected === 1);
    if (!allDeducted) {
      // Refund those that were deducted
      for (let i = 0; i < results.length; i++) {
        if (results[i].rowsAffected === 1) {
          await addBits(players[i].id, wager);
        }
      }
      return false;
    }
    return true;
  } catch (err) {
    console.error('[Uno DB] Failed to lock UNO pot escrow:', err.message);
    return false;
  }
}

/**
 * Refund escrowed UNO wagers to players if game was cancelled/ended early.
 */
export async function refundUnoWagers(players, wager) {
  if (!wager || wager <= 0 || !players || players.length === 0) return;
  try {
    const statements = players.map((p) => ({
      sql: `
        UPDATE user_economy
        SET bits = bits + ?, updated_at = CURRENT_TIMESTAMP
        WHERE user_id = ?
      `,
      args: [Number(wager), Number(p.id)],
    }));
    await db.batch(statements, 'write');
  } catch (err) {
    console.error('[Uno DB] Failed to refund UNO wagers:', err.message);
  }
}

/**
 * Get group-scoped UNO leaderboard strictly filtered by chat_id.
 */
export async function getGroupUnoLeaderboard(chatId, limit = 10) {
  try {
    const res = await db.execute({
      sql: `
        SELECT user_id, username, full_name, games_played, wins,
               CASE WHEN games_played > 0 THEN (CAST(wins AS REAL) / games_played) * 100.0 ELSE 0.0 END as win_pct
        FROM uno_stats
        WHERE chat_id = ? AND games_played > 0
        ORDER BY wins DESC, win_pct DESC, games_played DESC
        LIMIT ?
      `,
      args: [String(chatId), Number(limit)],
    });

    return (res.rows || []).map((r) => ({
      userId: Number(r.user_id),
      username: r.username,
      fullName: r.full_name,
      gamesPlayed: Number(r.games_played) || 0,
      wins: Number(r.wins) || 0,
      winPct: (Number(r.win_pct) || 0).toFixed(1),
    }));
  } catch (err) {
    console.error(`[Uno DB] Failed to fetch group leaderboard for ${chatId}:`, err.message);
    return [];
  }
}

/**
 * Toggle user opt-in notification for new UNO games in a group.
 */
export async function toggleUnoNotification(chatId, userId, username, fullName) {
  try {
    const check = await db.execute({
      sql: 'SELECT 1 FROM uno_notify_subs WHERE chat_id = ? AND user_id = ?',
      args: [String(chatId), Number(userId)],
    });

    if (check.rows && check.rows.length > 0) {
      await db.execute({
        sql: 'DELETE FROM uno_notify_subs WHERE chat_id = ? AND user_id = ?',
        args: [String(chatId), Number(userId)],
      });
      return { subscribed: false };
    } else {
      await db.execute({
        sql: `
          INSERT INTO uno_notify_subs (chat_id, user_id, username, full_name)
          VALUES (?, ?, ?, ?)
        `,
        args: [String(chatId), Number(userId), username || null, fullName || 'Player'],
      });
      return { subscribed: true };
    }
  } catch (err) {
    console.error(`[Uno DB] Failed to toggle notification for ${userId} in ${chatId}:`, err.message);
    return { error: err.message };
  }
}

/**
 * Get all opted-in notification subscribers for a chat.
 */
export async function getUnoSubscribers(chatId) {
  try {
    const res = await db.execute({
      sql: 'SELECT user_id, username, full_name FROM uno_notify_subs WHERE chat_id = ?',
      args: [String(chatId)],
    });
    return (res.rows || []).map((r) => ({
      userId: Number(r.user_id),
      username: r.username,
      fullName: r.full_name,
    }));
  } catch (err) {
    console.error(`[Uno DB] Failed to get subscribers for ${chatId}:`, err.message);
    return [];
  }
}

/**
 * Get group settings for UNO
 */
export async function getUnoGroupSettings(chatId) {
  try {
    const res = await db.execute({
      sql: 'SELECT mode, join_open, turn_timeout FROM uno_group_settings WHERE chat_id = ?',
      args: [String(chatId)],
    });
    if (res.rows && res.rows.length > 0) {
      const r = res.rows[0];
      return {
        mode: r.mode || 'classic',
        joinOpen: r.join_open !== 0,
        turnTimeout: Number(r.turn_timeout) || 60,
      };
    }
    return { mode: 'classic', joinOpen: true, turnTimeout: 60 };
  } catch (err) {
    console.error(`[Uno DB] Failed to get settings for ${chatId}:`, err.message);
    return { mode: 'classic', joinOpen: true, turnTimeout: 60 };
  }
}

/**
 * Update group settings for UNO
 */
export async function setUnoGroupSettings(chatId, { mode, joinOpen, turnTimeout }) {
  try {
    const current = await getUnoGroupSettings(chatId);
    const newMode = mode !== undefined ? mode : current.mode;
    const newJoin = joinOpen !== undefined ? (joinOpen ? 1 : 0) : (current.joinOpen ? 1 : 0);
    const newTimeout = turnTimeout !== undefined ? turnTimeout : current.turnTimeout;

    await db.execute({
      sql: `
        INSERT INTO uno_group_settings (chat_id, mode, join_open, turn_timeout, updated_at)
        VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(chat_id) DO UPDATE SET
          mode = excluded.mode,
          join_open = excluded.join_open,
          turn_timeout = excluded.turn_timeout,
          updated_at = CURRENT_TIMESTAMP
      `,
      args: [String(chatId), newMode, newJoin, newTimeout],
    });
    return { mode: newMode, joinOpen: Boolean(newJoin), turnTimeout: newTimeout };
  } catch (err) {
    console.error(`[Uno DB] Failed to save settings for ${chatId}:`, err.message);
    return null;
  }
}

// ----------------- Admin Analytics & Backup/Restore Helpers -----------------

export async function upsertTrackedUser(user) {
  try {
    await db.execute({
      sql: `
        INSERT INTO bot_user_tracking (user_id, first_name, username, joined_at, last_active, last_active_ms, total_actions)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          first_name = excluded.first_name,
          username = excluded.username,
          last_active = excluded.last_active,
          last_active_ms = excluded.last_active_ms,
          total_actions = excluded.total_actions
      `,
      args: [
        Number(user.user_id),
        user.first_name || 'User',
        user.username || null,
        user.joined_at,
        user.last_active,
        Number(user.last_active_ms || Date.now()),
        Number(user.total_actions || 1),
      ],
    });
  } catch (err) {
    console.error('[Tracking DB] Failed to upsert tracked user:', err.message);
  }
}

export async function insertActivityLog(entry) {
  try {
    await db.execute({
      sql: `
        INSERT INTO bot_activity_logs (timestamp, user_id, username, first_name, chat_id, chat_type, action_type, detail, created_at_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      args: [
        entry.timestamp,
        Number(entry.user_id),
        entry.username || null,
        entry.first_name || 'User',
        entry.chat_id ? String(entry.chat_id) : null,
        entry.chat_type || null,
        entry.action_type || 'text',
        entry.detail || '',
        Number(entry.created_at_ms || Date.now()),
      ],
    });

    // Keep latest 1000 logs in Turso
    await db.execute(`
      DELETE FROM bot_activity_logs
      WHERE id NOT IN (
        SELECT id FROM bot_activity_logs ORDER BY id DESC LIMIT 1000
      )
    `);
  } catch (err) {
    console.error('[Tracking DB] Failed to insert activity log:', err.message);
  }
}

export async function loadAllTrackedUsers() {
  try {
    const res = await db.execute('SELECT user_id, first_name, username, joined_at, last_active, last_active_ms, total_actions FROM bot_user_tracking');
    return (res.rows || []).map((r) => ({
      user_id: Number(r.user_id),
      first_name: r.first_name || 'User',
      username: r.username || null,
      joined_at: r.joined_at || '',
      last_active: r.last_active || '',
      last_active_ms: Number(r.last_active_ms || 0),
      total_actions: Number(r.total_actions || 0),
    }));
  } catch (err) {
    console.error('[Tracking DB] Failed to load tracked users:', err.message);
    return [];
  }
}

export async function loadRecentActivityLogs(limit = 1000) {
  try {
    const res = await db.execute({
      sql: `
        SELECT timestamp, user_id, username, first_name, chat_id, chat_type, action_type, detail, created_at_ms
        FROM bot_activity_logs
        ORDER BY id DESC
        LIMIT ?
      `,
      args: [Number(limit)],
    });
    return (res.rows || []).reverse().map((r) => ({
      timestamp: r.timestamp || '',
      user_id: Number(r.user_id),
      username: r.username || null,
      first_name: r.first_name || 'User',
      chat_id: r.chat_id || null,
      chat_type: r.chat_type || null,
      action_type: r.action_type || 'text',
      detail: r.detail || '',
      created_at_ms: Number(r.created_at_ms || 0),
    }));
  } catch (err) {
    console.error('[Tracking DB] Failed to load activity logs:', err.message);
    return [];
  }
}

export async function getKaelAnalyticsSummary() {
  const safeScalar = async (sql) => {
    try {
      const res = await db.execute(sql);
      return Number(res.rows?.[0]?.val || 0);
    } catch {
      return 0;
    }
  };

  const [
    totalBits,
    economyUsers,
    unoGames,
    wordSeekWins,
    keynesWins,
    quizWins,
    shippingRolls,
    dailyCouples,
  ] = await Promise.all([
    safeScalar('SELECT COALESCE(SUM(bits), 0) as val FROM user_economy'),
    safeScalar('SELECT COUNT(*) as val FROM user_economy'),
    safeScalar('SELECT COALESCE(SUM(wins), 0) as val FROM uno_stats'),
    safeScalar('SELECT COALESCE(SUM(wins), 0) as val FROM word_seek_stats'),
    safeScalar('SELECT COALESCE(SUM(wins), 0) as val FROM keynes_leaderboard'),
    safeScalar('SELECT COALESCE(SUM(wins), 0) as val FROM quiz_leaderboard'),
    safeScalar('SELECT COUNT(*) as val FROM shipping_history'),
    safeScalar('SELECT COUNT(*) as val FROM shipping_daily'),
  ]);

  return {
    totalBits,
    economyUsers,
    unoGames,
    wordSeekWins,
    keynesWins,
    quizWins,
    shippingRolls,
    dailyCouples,
  };
}

const BACKUP_TABLES = [
  'user_economy',
  'uno_stats',
  'uno_notify_subs',
  'uno_group_settings',
  'word_seek_stats',
  'keynes_leaderboard',
  'keynes_group_stats',
  'keynes_active_chats',
  'quiz_leaderboard',
  'quiz_group_stats',
  'quiz_stats',
  'imposter_stats',
  'shipping_candidates',
  'shipping_history',
  'shipping_daily',
  'shipping_user_stats',
  'chat_mute_settings',
  'chat_settings',
  'daily_poll_settings',
  'daily_poll_instances',
  'user_mood_logs',
  'kmk_polls',
  'kmk_votes',
  'broadcast_blacklist',
  'wordhunt_scores',
  'spellingbee_stats',
  'cycle_profiles',
  'cycle_logs',
  'cycle_symptoms',
];

export async function exportTursoTablesForBackup() {
  const dump = {};
  for (const table of BACKUP_TABLES) {
    try {
      const res = await db.execute(`SELECT * FROM ${table}`);
      dump[table] = res.rows || [];
    } catch (err) {
      dump[table] = [];
    }
  }
  return dump;
}

export async function restoreTursoTablesFromBackup(tursoTables, overwrite = false) {
  if (!tursoTables || typeof tursoTables !== 'object') return 0;
  let restoredRows = 0;

  for (const table of BACKUP_TABLES) {
    const rows = tursoTables[table];
    if (!Array.isArray(rows) || rows.length === 0) continue;

    const cols = Object.keys(rows[0]);
    if (cols.length === 0) continue;

    const placeholders = cols.map(() => '?').join(', ');
    const verb = overwrite ? 'INSERT OR REPLACE' : 'INSERT OR IGNORE';
    const sql = `${verb} INTO ${table} (${cols.join(', ')}) VALUES (${placeholders})`;

    // Batch in chunks of 50
    for (let i = 0; i < rows.length; i += 50) {
      const chunk = rows.slice(i, i + 50);
      const statements = chunk.map((row) => ({
        sql,
        args: cols.map((c) => (row[c] === undefined ? null : row[c])),
      }));
      try {
        await db.batch(statements, 'write');
        restoredRows += chunk.length;
      } catch (err) {
        console.warn(`[Restore DB] Partial error restoring table ${table}:`, err.message);
      }
    }
  }

  return restoredRows;
}

// ----------------- Daily Poll Settings Helpers -----------------

export async function getDailyPollSettings(chatId) {
  const idStr = String(chatId);
  try {
    const res = await db.execute({
      sql: 'SELECT chat_id, enabled, drop_time, last_sent_date, last_poll_message_id, updated_at FROM daily_poll_settings WHERE chat_id = ?',
      args: [idStr],
    });
    if (res.rows && res.rows.length > 0) {
      const r = res.rows[0];
      return {
        chat_id: String(r.chat_id),
        enabled: Number(r.enabled ?? 1),
        drop_time: r.drop_time || '21:00',
        last_sent_date: r.last_sent_date || null,
        last_poll_message_id: r.last_poll_message_id ? Number(r.last_poll_message_id) : null,
        updated_at: r.updated_at || null,
      };
    }
    return {
      chat_id: idStr,
      enabled: 1,
      drop_time: '21:00',
      last_sent_date: null,
      last_poll_message_id: null,
      updated_at: null,
    };
  } catch (err) {
    console.error(`[DailyPoll DB] Failed to get settings for ${idStr}:`, err.message);
    return {
      chat_id: idStr,
      enabled: 1,
      drop_time: '21:00',
      last_sent_date: null,
      last_poll_message_id: null,
      updated_at: null,
    };
  }
}

export async function upsertDailyPollSettings(chatId, { enabled, drop_time } = {}) {
  const idStr = String(chatId);
  const current = await getDailyPollSettings(idStr);
  const nextEnabled = enabled !== undefined ? (enabled ? 1 : 0) : current.enabled;
  const nextDropTime = drop_time !== undefined ? String(drop_time) : current.drop_time;
  const nowIso = new Date().toISOString();

  try {
    await db.execute({
      sql: `
        INSERT INTO daily_poll_settings (chat_id, enabled, drop_time, last_sent_date, last_poll_message_id, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(chat_id) DO UPDATE SET
          enabled = excluded.enabled,
          drop_time = excluded.drop_time,
          updated_at = excluded.updated_at
      `,
      args: [
        idStr,
        nextEnabled,
        nextDropTime,
        current.last_sent_date,
        current.last_poll_message_id,
        nowIso,
      ],
    });
    return {
      chat_id: idStr,
      enabled: nextEnabled,
      drop_time: nextDropTime,
      last_sent_date: current.last_sent_date,
      last_poll_message_id: current.last_poll_message_id,
      updated_at: nowIso,
    };
  } catch (err) {
    console.error(`[DailyPoll DB] Failed to upsert settings for ${idStr}:`, err.message);
    throw err;
  }
}

export async function markDailyPollSent(chatId, istDate, messageId) {
  const idStr = String(chatId);
  const nowIso = new Date().toISOString();
  try {
    await db.execute({
      sql: `
        INSERT INTO daily_poll_settings (chat_id, enabled, drop_time, last_sent_date, last_poll_message_id, updated_at)
        VALUES (?, 1, '21:00', ?, ?, ?)
        ON CONFLICT(chat_id) DO UPDATE SET
          last_sent_date = excluded.last_sent_date,
          last_poll_message_id = excluded.last_poll_message_id,
          updated_at = excluded.updated_at
      `,
      args: [idStr, String(istDate), messageId ? Number(messageId) : null, nowIso],
    });
  } catch (err) {
    console.error(`[DailyPoll DB] Failed to mark poll sent for ${idStr}:`, err.message);
  }
}

export async function getAllEnabledDailyPolls() {
  try {
    const res = await db.execute(
      'SELECT chat_id, enabled, drop_time, last_sent_date, last_poll_message_id, updated_at FROM daily_poll_settings WHERE enabled = 1'
    );
    return (res.rows || []).map((r) => ({
      chat_id: String(r.chat_id),
      enabled: Number(r.enabled ?? 1),
      drop_time: r.drop_time || '21:00',
      last_sent_date: r.last_sent_date || null,
      last_poll_message_id: r.last_poll_message_id ? Number(r.last_poll_message_id) : null,
      updated_at: r.updated_at || null,
    }));
  } catch (err) {
    console.error('[DailyPoll DB] Failed to fetch enabled daily polls:', err.message);
    return [];
  }
}

// ----------------- Cycle Tracker Helpers -----------------

function cycleDaysBetween(startYmd, endYmd) {
  const [sy, sm, sd] = String(startYmd).split('-').map(Number);
  const [ey, em, ed] = String(endYmd).split('-').map(Number);
  const sMs = Date.UTC(sy, sm - 1, sd);
  const eMs = Date.UTC(ey, em - 1, ed);
  return Math.round((eMs - sMs) / 86400000);
}

export async function getOrCreateCycleProfile(userId) {
  const uid = String(userId);
  try {
    const res = await db.execute({
      sql: 'SELECT * FROM cycle_profiles WHERE user_id = ?',
      args: [uid],
    });
    if (res.rows && res.rows.length > 0) {
      const r = res.rows[0];
      return {
        user_id: String(r.user_id),
        avg_cycle_length: Number(r.avg_cycle_length || 28),
        avg_period_length: Number(r.avg_period_length || 5),
        reminder_enabled: Number(r.reminder_enabled ?? 1),
        reminder_days_before: Number(r.reminder_days_before ?? 2),
        reminder_time: r.reminder_time || '09:00',
        last_reminder_date: r.last_reminder_date || null,
        partner_id: r.partner_id ? String(r.partner_id) : null,
        partner_alerts_enabled: Number(r.partner_alerts_enabled ?? 0),
        last_partner_reminder_date: r.last_partner_reminder_date || null,
        updated_at: r.updated_at || null,
      };
    }

    const nowIso = new Date().toISOString();
    await db.execute({
      sql: `
        INSERT INTO cycle_profiles (user_id, avg_cycle_length, avg_period_length, reminder_enabled, reminder_days_before, reminder_time, partner_alerts_enabled, updated_at)
        VALUES (?, 28, 5, 1, 2, '09:00', 0, ?)
        ON CONFLICT(user_id) DO NOTHING
      `,
      args: [uid, nowIso],
    });
    return {
      user_id: uid,
      avg_cycle_length: 28,
      avg_period_length: 5,
      reminder_enabled: 1,
      reminder_days_before: 2,
      reminder_time: '09:00',
      last_reminder_date: null,
      partner_id: null,
      partner_alerts_enabled: 0,
      last_partner_reminder_date: null,
      updated_at: nowIso,
    };
  } catch (err) {
    console.error(`[Cycle DB] getOrCreateCycleProfile error for ${uid}:`, err.message);
    return {
      user_id: uid,
      avg_cycle_length: 28,
      avg_period_length: 5,
      reminder_enabled: 1,
      reminder_days_before: 2,
      reminder_time: '09:00',
      last_reminder_date: null,
      partner_id: null,
      partner_alerts_enabled: 0,
      last_partner_reminder_date: null,
      updated_at: null,
    };
  }
}

export async function updateCycleProfile(userId, fields = {}) {
  const uid = String(userId);
  const current = await getOrCreateCycleProfile(uid);
  const next = {
    avg_cycle_length: fields.avg_cycle_length !== undefined ? Number(fields.avg_cycle_length) : current.avg_cycle_length,
    avg_period_length: fields.avg_period_length !== undefined ? Number(fields.avg_period_length) : current.avg_period_length,
    reminder_enabled: fields.reminder_enabled !== undefined ? (fields.reminder_enabled ? 1 : 0) : current.reminder_enabled,
    reminder_days_before: fields.reminder_days_before !== undefined ? Number(fields.reminder_days_before) : current.reminder_days_before,
    reminder_time: fields.reminder_time !== undefined ? String(fields.reminder_time) : current.reminder_time,
    partner_alerts_enabled: fields.partner_alerts_enabled !== undefined ? (fields.partner_alerts_enabled ? 1 : 0) : current.partner_alerts_enabled,
    updated_at: new Date().toISOString(),
  };

  await db.execute({
    sql: `
      INSERT INTO cycle_profiles (user_id, avg_cycle_length, avg_period_length, reminder_enabled, reminder_days_before, reminder_time, partner_alerts_enabled, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        avg_cycle_length = excluded.avg_cycle_length,
        avg_period_length = excluded.avg_period_length,
        reminder_enabled = excluded.reminder_enabled,
        reminder_days_before = excluded.reminder_days_before,
        reminder_time = excluded.reminder_time,
        partner_alerts_enabled = excluded.partner_alerts_enabled,
        updated_at = excluded.updated_at
    `,
    args: [
      uid,
      next.avg_cycle_length,
      next.avg_period_length,
      next.reminder_enabled,
      next.reminder_days_before,
      next.reminder_time,
      next.partner_alerts_enabled,
      next.updated_at,
    ],
  });

  return {
    ...current,
    ...next,
    user_id: uid,
  };
}

export async function getActiveCycleLog(userId) {
  const uid = String(userId);
  try {
    const res = await db.execute({
      sql: 'SELECT * FROM cycle_logs WHERE user_id = ? AND end_date IS NULL ORDER BY start_date DESC, id DESC LIMIT 1',
      args: [uid],
    });
    if (res.rows && res.rows.length > 0) {
      return res.rows[0];
    }
    return null;
  } catch (err) {
    console.error(`[Cycle DB] getActiveCycleLog error for ${uid}:`, err.message);
    return null;
  }
}

export async function getRecentCycleLogs(userId, limit = 6) {
  const uid = String(userId);
  try {
    const res = await db.execute({
      sql: 'SELECT * FROM cycle_logs WHERE user_id = ? ORDER BY start_date DESC, id DESC LIMIT ?',
      args: [uid, Number(limit)],
    });
    return res.rows || [];
  } catch (err) {
    console.error(`[Cycle DB] getRecentCycleLogs error for ${uid}:`, err.message);
    return [];
  }
}

export async function recalculateCycleAverages(userId) {
  const uid = String(userId);
  const logs = await getRecentCycleLogs(uid, 7);

  // Compute cycle lengths from consecutive start_date values (ignore outliers outside 21-45 days)
  const validCycleGaps = [];
  for (let i = 0; i < logs.length - 1 && validCycleGaps.length < 6; i++) {
    const newerStart = logs[i].start_date;
    const olderStart = logs[i + 1].start_date;
    if (!newerStart || !olderStart) continue;
    const gap = cycleDaysBetween(olderStart, newerStart);
    if (gap >= 21 && gap <= 45) {
      validCycleGaps.push(gap);
    }
  }

  const avgCycleLength =
    validCycleGaps.length > 0
      ? Math.round(validCycleGaps.reduce((sum, v) => sum + v, 0) / validCycleGaps.length)
      : 28;

  // Compute period lengths from completed logs (ignore outliers outside 1-14 days)
  const validPeriodLengths = [];
  for (const log of logs) {
    if (log.start_date && log.end_date) {
      const len = cycleDaysBetween(log.start_date, log.end_date) + 1;
      if (len >= 1 && len <= 14) {
        validPeriodLengths.push(len);
      }
    }
  }

  const avgPeriodLength =
    validPeriodLengths.length > 0
      ? Math.round(validPeriodLengths.reduce((sum, v) => sum + v, 0) / validPeriodLengths.length)
      : 5;

  await updateCycleProfile(uid, {
    avg_cycle_length: avgCycleLength,
    avg_period_length: avgPeriodLength,
  });

  return { avgCycleLength, avgPeriodLength };
}

export async function startCycleLog(userId, startDateIST) {
  const uid = String(userId);
  await getOrCreateCycleProfile(uid);

  const existingActive = await getActiveCycleLog(uid);
  if (existingActive) {
    return { created: false, log: existingActive };
  }

  const nowIso = new Date().toISOString();
  const res = await db.execute({
    sql: `
      INSERT INTO cycle_logs (user_id, start_date, end_date, flow_level, notes, created_at)
      VALUES (?, ?, NULL, NULL, NULL, ?)
    `,
    args: [uid, String(startDateIST), nowIso],
  });

  await recalculateCycleAverages(uid);
  const newId = res.lastInsertRowid ? Number(res.lastInsertRowid) : null;
  return {
    created: true,
    log: {
      id: newId,
      user_id: uid,
      start_date: String(startDateIST),
      end_date: null,
      created_at: nowIso,
    },
  };
}

export async function endCycleLog(userId, endDateIST) {
  const uid = String(userId);
  const active = await getActiveCycleLog(uid);
  if (!active) {
    return { ended: false, log: null };
  }

  const safeEnd = String(endDateIST) < String(active.start_date) ? String(active.start_date) : String(endDateIST);
  await db.execute({
    sql: 'UPDATE cycle_logs SET end_date = ? WHERE id = ? AND user_id = ?',
    args: [safeEnd, Number(active.id), uid],
  });

  await recalculateCycleAverages(uid);
  return {
    ended: true,
    log: { ...active, end_date: safeEnd },
  };
}

export async function updateActiveCycleStartDate(userId, startDateIST) {
  const uid = String(userId);
  const active = await getActiveCycleLog(uid);
  if (!active) {
    return { updated: false, log: null };
  }

  await db.execute({
    sql: 'UPDATE cycle_logs SET start_date = ? WHERE id = ? AND user_id = ?',
    args: [String(startDateIST), Number(active.id), uid],
  });

  const averages = await recalculateCycleAverages(uid);
  return {
    updated: true,
    log: { ...active, start_date: String(startDateIST) },
    averages,
  };
}

export async function addPastCycleLog(userId, startDateIST, endDateIST = null) {
  const uid = String(userId);
  await getOrCreateCycleProfile(uid);

  const nowIso = new Date().toISOString();
  const safeEnd = endDateIST && String(endDateIST) >= String(startDateIST) ? String(endDateIST) : null;
  const res = await db.execute({
    sql: `
      INSERT INTO cycle_logs (user_id, start_date, end_date, flow_level, notes, created_at)
      VALUES (?, ?, ?, NULL, NULL, ?)
    `,
    args: [uid, String(startDateIST), safeEnd, nowIso],
  });

  const averages = await recalculateCycleAverages(uid);
  const newId = res.lastInsertRowid ? Number(res.lastInsertRowid) : null;
  return {
    created: true,
    log: {
      id: newId,
      user_id: uid,
      start_date: String(startDateIST),
      end_date: safeEnd,
      created_at: nowIso,
    },
    averages,
  };
}

export async function deleteLatestCycleLog(userId) {
  const uid = String(userId);
  const active = await getActiveCycleLog(uid);
  let target = active;

  if (!target) {
    const recent = await getRecentCycleLogs(uid, 1);
    target = recent[0] || null;
  }

  if (!target) {
    return { deleted: false, log: null };
  }

  await db.execute({
    sql: 'DELETE FROM cycle_logs WHERE id = ? AND user_id = ?',
    args: [Number(target.id), uid],
  });

  await recalculateCycleAverages(uid);
  return { deleted: true, log: target };
}

export async function resetUserCycleData(userId) {
  const uid = String(userId);
  await db.batch(
    [
      { sql: 'DELETE FROM cycle_logs WHERE user_id = ?', args: [uid] },
      { sql: 'DELETE FROM cycle_symptoms WHERE user_id = ?', args: [uid] },
      {
        sql: `
          UPDATE cycle_profiles
          SET avg_cycle_length = 28,
              avg_period_length = 5,
              last_reminder_date = NULL,
              last_partner_reminder_date = NULL,
              updated_at = ?
          WHERE user_id = ?
        `,
        args: [new Date().toISOString(), uid],
      },
    ],
    'write'
  );
  return { reset: true };
}

export async function exportAllCycleData() {
  const [profiles, logs, symptoms] = await Promise.all([
    db.execute('SELECT * FROM cycle_profiles').then((r) => r.rows || []).catch(() => []),
    db.execute('SELECT * FROM cycle_logs').then((r) => r.rows || []).catch(() => []),
    db.execute('SELECT * FROM cycle_symptoms').then((r) => r.rows || []).catch(() => []),
  ]);
  return { cycle_profiles: profiles, cycle_logs: logs, cycle_symptoms: symptoms };
}

export async function importAllCycleData(data) {
  return restoreTursoTablesFromBackup(data, true);
}

export async function getCycleSymptomsByDate(userId, logDateIST) {
  const uid = String(userId);
  try {
    const res = await db.execute({
      sql: 'SELECT mood, symptoms FROM cycle_symptoms WHERE user_id = ? AND log_date = ? LIMIT 1',
      args: [uid, String(logDateIST)],
    });
    if (res.rows && res.rows.length > 0) {
      return {
        mood: res.rows[0].mood || null,
        symptoms: res.rows[0].symptoms || '',
      };
    }
    return null;
  } catch (err) {
    console.error(`[Cycle DB] getCycleSymptomsByDate error for ${uid}:`, err.message);
    return null;
  }
}

export async function upsertCycleSymptoms(userId, logDateIST, { mood, symptoms } = {}) {
  const uid = String(userId);
  const dateStr = String(logDateIST);
  const current = (await getCycleSymptomsByDate(uid, dateStr)) || { mood: null, symptoms: '' };

  const nextMood = mood !== undefined ? (mood ? String(mood) : null) : current.mood;
  let nextSymptoms = current.symptoms || '';
  if (symptoms !== undefined) {
    const arr = Array.isArray(symptoms)
      ? symptoms
      : String(symptoms)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
    nextSymptoms = Array.from(new Set(arr)).sort().join(',');
  }

  await db.execute({
    sql: `
      INSERT INTO cycle_symptoms (user_id, log_date, mood, symptoms)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id, log_date) DO UPDATE SET
        mood = excluded.mood,
        symptoms = excluded.symptoms
    `,
    args: [uid, dateStr, nextMood, nextSymptoms],
  });

  return { mood: nextMood, symptoms: nextSymptoms };
}

export async function getRecentCycleSymptoms(userId, limit = 7) {
  const uid = String(userId);
  try {
    const res = await db.execute({
      sql: 'SELECT log_date, mood, symptoms FROM cycle_symptoms WHERE user_id = ? ORDER BY log_date DESC LIMIT ?',
      args: [uid, Number(limit)],
    });
    return res.rows || [];
  } catch (err) {
    console.error(`[Cycle DB] getRecentCycleSymptoms error for ${uid}:`, err.message);
    return [];
  }
}

export async function updateActiveCycleFlow(userId, flowLevel) {
  const uid = String(userId);
  const active = await getActiveCycleLog(uid);
  if (!active) return { updated: false, log: null };

  const cleanFlow = ['light', 'medium', 'heavy'].includes(flowLevel) ? flowLevel : null;
  await db.execute({
    sql: 'UPDATE cycle_logs SET flow_level = ? WHERE id = ? AND user_id = ?',
    args: [cleanFlow, Number(active.id), uid],
  });

  return { updated: true, log: { ...active, flow_level: cleanFlow } };
}

export async function getUserCycleExport(userId) {
  const uid = String(userId);
  const [profileRes, logsRes, symptomsRes] = await Promise.all([
    db.execute({ sql: 'SELECT * FROM cycle_profiles WHERE user_id = ?', args: [uid] }).catch(() => ({ rows: [] })),
    db.execute({ sql: 'SELECT * FROM cycle_logs WHERE user_id = ? ORDER BY start_date DESC, id DESC', args: [uid] }).catch(() => ({ rows: [] })),
    db.execute({ sql: 'SELECT * FROM cycle_symptoms WHERE user_id = ? ORDER BY log_date DESC', args: [uid] }).catch(() => ({ rows: [] })),
  ]);

  return {
    profile: profileRes.rows?.[0] || null,
    logs: logsRes.rows || [],
    symptoms: symptomsRes.rows || [],
  };
}

export async function getUsersWithCycleRemindersEnabled() {
  try {
    const res = await db.execute(
      'SELECT * FROM cycle_profiles WHERE reminder_enabled = 1'
    );
    return (res.rows || []).map((r) => ({
      user_id: String(r.user_id),
      avg_cycle_length: Number(r.avg_cycle_length || 28),
      avg_period_length: Number(r.avg_period_length || 5),
      reminder_enabled: Number(r.reminder_enabled ?? 1),
      reminder_days_before: Number(r.reminder_days_before ?? 2),
      reminder_time: r.reminder_time || '09:00',
      last_reminder_date: r.last_reminder_date || null,
      updated_at: r.updated_at || null,
    }));
  } catch (err) {
    console.error('[Cycle DB] getUsersWithCycleRemindersEnabled error:', err.message);
    return [];
  }
}

export async function markCycleReminderSent(userId, dateIST) {
  const uid = String(userId);
  try {
    await db.execute({
      sql: 'UPDATE cycle_profiles SET last_reminder_date = ? WHERE user_id = ?',
      args: [String(dateIST), uid],
    });
  } catch (err) {
    console.error(`[Cycle DB] markCycleReminderSent error for ${uid}:`, err.message);
  }
}

export async function linkCyclePartner(userId, partnerId) {
  const uid = String(userId);
  const pid = String(partnerId);
  const nowIso = new Date().toISOString();
  await getOrCreateCycleProfile(uid);

  await db.execute({
    sql: `
      UPDATE cycle_profiles
      SET partner_id = ?, partner_alerts_enabled = 1, last_partner_reminder_date = NULL, updated_at = ?
      WHERE user_id = ?
    `,
    args: [pid, nowIso, uid],
  });
  return getOrCreateCycleProfile(uid);
}

export async function unlinkCyclePartner(userId) {
  const uid = String(userId);
  const nowIso = new Date().toISOString();
  await db.execute({
    sql: `
      UPDATE cycle_profiles
      SET partner_id = NULL, partner_alerts_enabled = 0, last_partner_reminder_date = NULL, updated_at = ?
      WHERE user_id = ?
    `,
    args: [nowIso, uid],
  });
  return getOrCreateCycleProfile(uid);
}

export async function markPartnerReminderSent(userId, dateIST) {
  const uid = String(userId);
  try {
    await db.execute({
      sql: 'UPDATE cycle_profiles SET last_partner_reminder_date = ? WHERE user_id = ?',
      args: [String(dateIST), uid],
    });
  } catch (err) {
    console.error(`[Cycle DB] markPartnerReminderSent error for ${uid}:`, err.message);
  }
}

export async function getPartnerLinkedProfiles() {
  try {
    const res = await db.execute(
      'SELECT * FROM cycle_profiles WHERE partner_id IS NOT NULL AND partner_alerts_enabled = 1'
    );
    return (res.rows || []).map((r) => ({
      user_id: String(r.user_id),
      avg_cycle_length: Number(r.avg_cycle_length || 28),
      avg_period_length: Number(r.avg_period_length || 5),
      reminder_enabled: Number(r.reminder_enabled ?? 1),
      reminder_days_before: Number(r.reminder_days_before ?? 2),
      reminder_time: r.reminder_time || '09:00',
      last_reminder_date: r.last_reminder_date || null,
      partner_id: r.partner_id ? String(r.partner_id) : null,
      partner_alerts_enabled: Number(r.partner_alerts_enabled ?? 0),
      last_partner_reminder_date: r.last_partner_reminder_date || null,
      updated_at: r.updated_at || null,
    }));
  } catch (err) {
    console.error('[Cycle DB] getPartnerLinkedProfiles error:', err.message);
    return [];
  }
}

export async function getProfilesLinkedToPartner(partnerId) {
  const pid = String(partnerId);
  try {
    const res = await db.execute({
      sql: 'SELECT user_id FROM cycle_profiles WHERE partner_id = ?',
      args: [pid],
    });
    return (res.rows || []).map((r) => ({
      user_id: String(r.user_id),
    }));
  } catch (err) {
    console.error(`[Cycle DB] getProfilesLinkedToPartner error for ${pid}:`, err.message);
    return [];
  }
}

// ----------------- Daily Poll Mood Tracker Helpers -----------------

export async function saveDailyPollInstance(pollId, chatId, pollDateIST) {
  try {
    await db.execute({
      sql: `
        INSERT INTO daily_poll_instances (poll_id, chat_id, poll_date, created_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(poll_id) DO NOTHING
      `,
      args: [String(pollId), String(chatId), String(pollDateIST), new Date().toISOString()],
    });
  } catch (err) {
    console.error(`[Mood DB] saveDailyPollInstance error for ${pollId}:`, err.message);
  }
}

export async function getDailyPollInstance(pollId) {
  try {
    const res = await db.execute({
      sql: 'SELECT poll_id, chat_id, poll_date, created_at FROM daily_poll_instances WHERE poll_id = ? LIMIT 1',
      args: [String(pollId)],
    });
    if (res.rows && res.rows.length > 0) {
      const r = res.rows[0];
      return {
        poll_id: String(r.poll_id),
        chat_id: String(r.chat_id),
        poll_date: String(r.poll_date),
        created_at: r.created_at || null,
      };
    }
    return null;
  } catch (err) {
    console.error(`[Mood DB] getDailyPollInstance error for ${pollId}:`, err.message);
    return null;
  }
}

export async function upsertUserMoodLog(userId, pollDateIST, chatId, score) {
  try {
    await db.execute({
      sql: `
        INSERT INTO user_mood_logs (user_id, poll_date, chat_id, score, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(user_id, poll_date) DO UPDATE SET
          score = excluded.score,
          chat_id = excluded.chat_id,
          updated_at = excluded.updated_at
      `,
      args: [
        String(userId),
        String(pollDateIST),
        chatId ? String(chatId) : null,
        Number(score),
        new Date().toISOString(),
      ],
    });
  } catch (err) {
    console.error(`[Mood DB] upsertUserMoodLog error for ${userId}:`, err.message);
  }
}

export async function getUserMoodLogsInRange(userId, startDateIST, endDateIST) {
  try {
    const res = await db.execute({
      sql: `
        SELECT user_id, poll_date, chat_id, score, updated_at
        FROM user_mood_logs
        WHERE user_id = ? AND poll_date >= ? AND poll_date <= ?
        ORDER BY poll_date ASC
      `,
      args: [String(userId), String(startDateIST), String(endDateIST)],
    });
    return (res.rows || []).map((r) => ({
      user_id: String(r.user_id),
      poll_date: String(r.poll_date),
      chat_id: r.chat_id ? String(r.chat_id) : null,
      score: Number(r.score),
      updated_at: r.updated_at || null,
    }));
  } catch (err) {
    console.error(`[Mood DB] getUserMoodLogsInRange error for ${userId}:`, err.message);
    return [];
  }
}

// ----------------- Kiss, Marry or Kill (/kmk) Helpers -----------------

export async function getRecentKmkTargetIds(chatId, limit = 5) {
  try {
    const res = await db.execute({
      sql: `
        SELECT target_user_id
        FROM kmk_polls
        WHERE chat_id = ?
        ORDER BY created_at DESC
        LIMIT ?
      `,
      args: [String(chatId), Number(limit)],
    });

    const seen = new Set();
    const ordered = [];
    for (const r of res.rows || []) {
      const tid = String(r.target_user_id || '');
      if (tid && !seen.has(tid)) {
        seen.add(tid);
        ordered.push(tid);
      }
    }
    return ordered;
  } catch (err) {
    console.error(`[KMK DB] getRecentKmkTargetIds error for ${chatId}:`, err.message);
    return [];
  }
}

export async function getRandomGroupMember(chatId, excludeUserId, cooldownIds = []) {
  const idStr = String(chatId);
  const exclStr = excludeUserId ? String(excludeUserId) : null;

  try {
    const candidates = await getShippingCandidates(idStr);
    const unique = new Map();
    for (const c of candidates || []) {
      const uid = String(c.userId || c.user_id || '');
      if (!uid || uid === '0') continue;
      unique.set(uid, {
        user_id: uid,
        first_name: c.firstName || c.first_name || 'Member',
        username: c.username || null,
      });
    }

    // Fallback to bot_activity_logs if shipping_candidates is sparse
    if (unique.size < 2) {
      const extraRes = await db.execute({
        sql: `
          SELECT DISTINCT CAST(user_id AS TEXT) as user_id, first_name, username
          FROM bot_activity_logs
          WHERE chat_id = ? AND user_id IS NOT NULL AND user_id > 0
          LIMIT 50
        `,
        args: [idStr],
      }).catch(() => ({ rows: [] }));

      for (const r of extraRes.rows || []) {
        const uid = String(r.user_id);
        if (!unique.has(uid)) {
          unique.set(uid, {
            user_id: uid,
            first_name: r.first_name || 'Member',
            username: r.username || null,
          });
        }
      }
    }

    const basePool = Array.from(unique.values()).filter(
      (m) => !exclStr || m.user_id !== exclStr
    );
    if (basePool.length === 0) return null;

    const cooldownSet = new Set((cooldownIds || []).map(String));

    // Tier 1: Exclude requester AND all recent cooldownIds
    let pool = basePool.filter((m) => !cooldownSet.has(m.user_id));

    // Tier 2: If empty, exclude requester AND only the most recent target (cooldownIds[0])
    if (pool.length === 0 && cooldownIds && cooldownIds.length > 0) {
      const lastTarget = String(cooldownIds[0]);
      pool = basePool.filter((m) => m.user_id !== lastTarget);
    }

    // Tier 3: If still empty (e.g., 2-person group), fall back to excluding just requester
    if (pool.length === 0) {
      pool = basePool;
    }

    return pool[Math.floor(Math.random() * pool.length)];
  } catch (err) {
    console.error(`[KMK DB] getRandomGroupMember error for ${idStr}:`, err.message);
    return null;
  }
}

export async function saveKmkPoll({ pollId, chatId, targetUserId, targetName, targetUsername, createdBy }) {
  try {
    await db.execute({
      sql: `
        INSERT INTO kmk_polls (poll_id, chat_id, target_user_id, target_name, target_username, created_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(poll_id) DO NOTHING
      `,
      args: [
        String(pollId),
        String(chatId),
        String(targetUserId),
        targetName || 'Member',
        targetUsername || null,
        createdBy ? String(createdBy) : null,
        new Date().toISOString(),
      ],
    });
  } catch (err) {
    console.error(`[KMK DB] saveKmkPoll error for ${pollId}:`, err.message);
  }
}

export async function getKmkPoll(pollId) {
  try {
    const res = await db.execute({
      sql: 'SELECT poll_id, chat_id, target_user_id, target_name, target_username, created_by, created_at FROM kmk_polls WHERE poll_id = ? LIMIT 1',
      args: [String(pollId)],
    });
    if (res.rows && res.rows.length > 0) {
      const r = res.rows[0];
      return {
        poll_id: String(r.poll_id),
        chat_id: String(r.chat_id),
        target_user_id: String(r.target_user_id),
        target_name: r.target_name || 'Member',
        target_username: r.target_username || null,
        created_by: r.created_by ? String(r.created_by) : null,
        created_at: r.created_at || null,
      };
    }
    return null;
  } catch (err) {
    console.error(`[KMK DB] getKmkPoll error for ${pollId}:`, err.message);
    return null;
  }
}

export async function upsertKmkVote({ pollId, voterId, chatId, targetUserId, choice }) {
  try {
    await db.execute({
      sql: `
        INSERT INTO kmk_votes (poll_id, voter_id, chat_id, target_user_id, choice, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(poll_id, voter_id) DO NOTHING
      `,
      args: [
        String(pollId),
        String(voterId),
        String(chatId),
        String(targetUserId),
        String(choice),
        new Date().toISOString(),
      ],
    });
  } catch (err) {
    console.error(`[KMK DB] upsertKmkVote error for ${pollId}:`, err.message);
  }
}

export async function deleteKmkVote(pollId, voterId) {
  try {
    await db.execute({
      sql: 'DELETE FROM kmk_votes WHERE poll_id = ? AND voter_id = ?',
      args: [String(pollId), String(voterId)],
    });
  } catch (err) {
    console.error(`[KMK DB] deleteKmkVote error for ${pollId}:`, err.message);
  }
}

export async function getKmkLeaderboard(chatId, choice, limit = 10) {
  try {
    const res = await db.execute({
      sql: `
        SELECT
          v.target_user_id,
          COUNT(*) as votes,
          COALESCE(
            (SELECT p.target_name FROM kmk_polls p
             WHERE p.chat_id = v.chat_id AND p.target_user_id = v.target_user_id
             ORDER BY p.created_at DESC LIMIT 1),
            'Member'
          ) as target_name,
          (SELECT p.target_username FROM kmk_polls p
           WHERE p.chat_id = v.chat_id AND p.target_user_id = v.target_user_id
           ORDER BY p.created_at DESC LIMIT 1) as target_username
        FROM kmk_votes v
        WHERE v.chat_id = ? AND v.choice = ?
        GROUP BY v.target_user_id
        ORDER BY votes DESC
        LIMIT ?
      `,
      args: [String(chatId), String(choice), Number(limit)],
    });

    return (res.rows || []).map((r) => ({
      target_user_id: String(r.target_user_id),
      votes: Number(r.votes || 0),
      target_name: r.target_name || 'Member',
      target_username: r.target_username || null,
    }));
  } catch (err) {
    console.error(`[KMK DB] getKmkLeaderboard error for ${chatId}:`, err.message);
    return [];
  }
}

// ----------------- Admin Broadcast Target Aggregation & Reachability -----------------

export async function markBroadcastUnreachable(targetId, targetType, reason) {
  try {
    await db.execute({
      sql: `
        INSERT INTO broadcast_blacklist (target_id, target_type, reason, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(target_id) DO UPDATE SET
          target_type = excluded.target_type,
          reason = excluded.reason,
          updated_at = excluded.updated_at
      `,
      args: [String(targetId), String(targetType), String(reason || 'unknown'), new Date().toISOString()],
    });
  } catch (err) {
    console.error(`[Broadcast DB] markBroadcastUnreachable error for ${targetId}:`, err.message);
  }
}

export async function clearBroadcastUnreachable(targetId) {
  try {
    await db.execute({
      sql: 'DELETE FROM broadcast_blacklist WHERE target_id = ?',
      args: [String(targetId)],
    });
  } catch {
    // Non-blocking
  }
}

export async function updateMigratedGroupId(oldChatId, newChatId) {
  const oldId = String(oldChatId);
  const newId = String(newChatId);
  try {
    // Update daily_poll_settings & keynes_active_chats safely
    await db.execute({
      sql: 'UPDATE OR IGNORE daily_poll_settings SET chat_id = ? WHERE chat_id = ?',
      args: [newId, oldId],
    }).catch(() => {});
    await db.execute({
      sql: 'UPDATE OR IGNORE keynes_active_chats SET chat_id = ? WHERE chat_id = ?',
      args: [newId, oldId],
    }).catch(() => {});

    // Mark oldChatId unreachable and ensure newChatId is reachable
    await markBroadcastUnreachable(oldId, 'group', 'migrated');
    await clearBroadcastUnreachable(newId);
  } catch (err) {
    console.error(`[Broadcast DB] updateMigratedGroupId error (${oldId} -> ${newId}):`, err.message);
  }
}

export async function getBroadcastTargets() {
  const backupChannelId = String(process.env.BACKUP_CHANNEL_ID || '-1004221944434');
  const userSet = new Set();
  const groupSet = new Set();

  // Strictly target users who have interacted in a private DM
  const userQueries = [
    "SELECT DISTINCT CAST(user_id AS TEXT) as id FROM bot_activity_logs WHERE chat_type = 'private' AND user_id > 0",
    'SELECT DISTINCT CAST(user_id AS TEXT) as id FROM cycle_profiles WHERE CAST(user_id AS INTEGER) > 0',
  ];

  const groupQueries = [
    'SELECT DISTINCT CAST(chat_id AS TEXT) as id FROM keynes_active_chats',
    'SELECT DISTINCT CAST(chat_id AS TEXT) as id FROM daily_poll_settings',
    'SELECT DISTINCT CAST(chat_id AS TEXT) as id FROM daily_poll_instances',
    'SELECT DISTINCT CAST(chat_id AS TEXT) as id FROM kmk_polls',
    "SELECT DISTINCT CAST(chat_id AS TEXT) as id FROM bot_activity_logs WHERE chat_id IS NOT NULL AND chat_type IN ('group', 'supergroup')",
    'SELECT DISTINCT CAST(chat_id AS TEXT) as id FROM shipping_candidates',
  ];

  const [userResults, groupResults, blacklistRes] = await Promise.all([
    Promise.all(userQueries.map((sql) => db.execute(sql).catch(() => ({ rows: [] })))),
    Promise.all(groupQueries.map((sql) => db.execute(sql).catch(() => ({ rows: [] })))),
    db.execute('SELECT target_id FROM broadcast_blacklist').catch(() => ({ rows: [] })),
  ]);

  const blacklisted = new Set((blacklistRes.rows || []).map((r) => String(r.target_id)));

  for (const res of userResults) {
    for (const r of res.rows || []) {
      const id = String(r.id || '').trim();
      if (/^\d+$/.test(id) && id !== '0' && id !== backupChannelId && !blacklisted.has(id)) {
        userSet.add(id);
      }
    }
  }

  for (const res of groupResults) {
    for (const r of res.rows || []) {
      const id = String(r.id || '').trim();
      if (/^-\d+$/.test(id) && id !== backupChannelId && !blacklisted.has(id)) {
        groupSet.add(id);
      }
    }
  }

  return {
    userIds: Array.from(userSet),
    groupIds: Array.from(groupSet),
  };
}

// ----------------- Word Hunt Helpers -----------------

export async function recordWordHuntResults(chatId, playerResults = [], winnerUserId = null) {
  const cid = String(chatId);
  const nowIso = new Date().toISOString();
  const statements = [];

  for (const p of playerResults) {
    const uid = String(p.userId);
    const won = winnerUserId && uid === String(winnerUserId) ? 1 : 0;
    statements.push({
      sql: `
        INSERT INTO wordhunt_scores (chat_id, user_id, display_name, points, words_found, games_won, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(chat_id, user_id) DO UPDATE SET
          display_name = excluded.display_name,
          points = wordhunt_scores.points + excluded.points,
          words_found = wordhunt_scores.words_found + excluded.words_found,
          games_won = wordhunt_scores.games_won + excluded.games_won,
          updated_at = excluded.updated_at
      `,
      args: [
        cid,
        uid,
        p.displayName || 'Player',
        Number(p.points || 0),
        Number(p.wordsFound || 0),
        won,
        nowIso,
      ],
    });
  }

  if (statements.length > 0) {
    await db.batch(statements, 'write');
  }
}

export async function getWordHuntGroupLeaderboard(chatId, limit = 10) {
  try {
    const res = await db.execute({
      sql: `
        SELECT user_id, display_name, points, words_found, games_won
        FROM wordhunt_scores
        WHERE chat_id = ?
        ORDER BY points DESC, words_found DESC, games_won DESC
        LIMIT ?
      `,
      args: [String(chatId), Number(limit)],
    });
    return res.rows || [];
  } catch (err) {
    console.error(`[WordHunt DB] getWordHuntGroupLeaderboard error:`, err.message);
    return [];
  }
}

export async function getWordHuntGlobalLeaderboard(limit = 10) {
  try {
    const res = await db.execute({
      sql: `
        SELECT user_id, MAX(display_name) as display_name,
               SUM(points) as points,
               SUM(words_found) as words_found,
               SUM(games_won) as games_won
        FROM wordhunt_scores
        GROUP BY user_id
        ORDER BY points DESC, words_found DESC, games_won DESC
        LIMIT ?
      `,
      args: [Number(limit)],
    });
    return res.rows || [];
  } catch (err) {
    console.error(`[WordHunt DB] getWordHuntGlobalLeaderboard error:`, err.message);
    return [];
  }
}

export async function getWordHuntPlayerStats(chatId, userId) {
  try {
    const [groupRes, globalRes] = await Promise.all([
      db.execute({
        sql: 'SELECT points, words_found, games_won FROM wordhunt_scores WHERE chat_id = ? AND user_id = ?',
        args: [String(chatId), String(userId)],
      }),
      db.execute({
        sql: `
          SELECT COALESCE(SUM(points), 0) as points,
                 COALESCE(SUM(words_found), 0) as words_found,
                 COALESCE(SUM(games_won), 0) as games_won
          FROM wordhunt_scores
          WHERE user_id = ?
        `,
        args: [String(userId)],
      }),
    ]);

    return {
      group: groupRes.rows?.[0] || { points: 0, words_found: 0, games_won: 0 },
      global: globalRes.rows?.[0] || { points: 0, words_found: 0, games_won: 0 },
    };
  } catch (err) {
    console.error(`[WordHunt DB] getWordHuntPlayerStats error:`, err.message);
    return {
      group: { points: 0, words_found: 0, games_won: 0 },
      global: { points: 0, words_found: 0, games_won: 0 },
    };
  }
}

export async function resetWordHuntGroupScores(chatId) {
  try {
    await db.execute({
      sql: 'DELETE FROM wordhunt_scores WHERE chat_id = ?',
      args: [String(chatId)],
    });
    return true;
  } catch (err) {
    console.error(`[WordHunt DB] resetWordHuntGroupScores error:`, err.message);
    return false;
  }
}

// ----------------- Spelling Bee DB Helpers -----------------

export async function recordSpellingBeeWord({ chatId, userId, username = '', firstName = 'Player', points = 1, word = '' }) {
  try {
    const cleanWord = String(word || '').trim().toLowerCase();
    const wordLen = cleanWord.length;
    const now = new Date().toISOString();

    await db.execute({
      sql: `
        INSERT INTO spellingbee_stats (chat_id, user_id, username, first_name, points, words_found, games_won, best_word, best_word_len, updated_at)
        VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?, ?)
        ON CONFLICT(chat_id, user_id) DO UPDATE SET
          username = COALESCE(NULLIF(excluded.username, ''), spellingbee_stats.username),
          first_name = COALESCE(NULLIF(excluded.first_name, ''), spellingbee_stats.first_name),
          points = spellingbee_stats.points + excluded.points,
          words_found = spellingbee_stats.words_found + 1,
          best_word = CASE WHEN excluded.best_word_len > COALESCE(spellingbee_stats.best_word_len, 0) THEN excluded.best_word ELSE spellingbee_stats.best_word END,
          best_word_len = CASE WHEN excluded.best_word_len > COALESCE(spellingbee_stats.best_word_len, 0) THEN excluded.best_word_len ELSE spellingbee_stats.best_word_len END,
          updated_at = excluded.updated_at
      `,
      args: [
        String(chatId),
        String(userId),
        username || null,
        firstName || 'Player',
        Number(points) || 0,
        cleanWord || null,
        wordLen,
        now,
      ],
    });
  } catch (err) {
    console.error('[SpellingBee DB] recordSpellingBeeWord error:', err.message);
  }
}

export async function recordSpellingBeeWin({ chatId, userId, username = '', firstName = 'Player' }) {
  try {
    const now = new Date().toISOString();
    await db.execute({
      sql: `
        INSERT INTO spellingbee_stats (chat_id, user_id, username, first_name, points, words_found, games_won, best_word, best_word_len, updated_at)
        VALUES (?, ?, ?, ?, 0, 0, 1, NULL, 0, ?)
        ON CONFLICT(chat_id, user_id) DO UPDATE SET
          username = COALESCE(NULLIF(excluded.username, ''), spellingbee_stats.username),
          first_name = COALESCE(NULLIF(excluded.first_name, ''), spellingbee_stats.first_name),
          games_won = spellingbee_stats.games_won + 1,
          updated_at = excluded.updated_at
      `,
      args: [String(chatId), String(userId), username || null, firstName || 'Player', now],
    });
  } catch (err) {
    console.error('[SpellingBee DB] recordSpellingBeeWin error:', err.message);
  }
}

export async function getSpellingBeeLeaderboard(chatId = null, limit = 10) {
  try {
    if (chatId) {
      const res = await db.execute({
        sql: `
          SELECT user_id, username, first_name, points, words_found, games_won, best_word, best_word_len
          FROM spellingbee_stats
          WHERE chat_id = ?
          ORDER BY points DESC, words_found DESC
          LIMIT ?
        `,
        args: [String(chatId), Number(limit) || 10],
      });
      return res.rows || [];
    }

    const res = await db.execute({
      sql: `
        SELECT
          user_id,
          MAX(username) AS username,
          MAX(first_name) AS first_name,
          SUM(points) AS points,
          SUM(words_found) AS words_found,
          SUM(games_won) AS games_won,
          MAX(best_word_len) AS best_word_len,
          (
            SELECT s2.best_word FROM spellingbee_stats s2
            WHERE s2.user_id = spellingbee_stats.user_id
            ORDER BY s2.best_word_len DESC
            LIMIT 1
          ) AS best_word
        FROM spellingbee_stats
        GROUP BY user_id
        ORDER BY points DESC, words_found DESC
        LIMIT ?
      `,
      args: [Number(limit) || 10],
    });
    return res.rows || [];
  } catch (err) {
    console.error('[SpellingBee DB] getSpellingBeeLeaderboard error:', err.message);
    return [];
  }
}







