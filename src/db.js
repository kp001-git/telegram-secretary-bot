import Database from 'better-sqlite3';

const db = new Database('memory.db');

db.exec(`
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`);

const insertStmt = db.prepare('INSERT INTO messages (chat_id, role, content) VALUES (?, ?, ?)');
const getHistoryStmt = db.prepare('SELECT role, content FROM messages WHERE chat_id = ? ORDER BY id DESC LIMIT ?');
const clearHistoryStmt = db.prepare('DELETE FROM messages WHERE chat_id = ?');

export function saveMessage(chatId, role, content) {
  insertStmt.run(String(chatId), role, content);
}

export function getChatHistory(chatId, limit = 10) {
  const rows = getHistoryStmt.all(String(chatId), limit);
  return rows.reverse();
}

export function clearChatHistory(chatId) {
  clearHistoryStmt.run(String(chatId));
}