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
