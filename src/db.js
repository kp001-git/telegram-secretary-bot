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

