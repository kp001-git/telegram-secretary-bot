import 'dotenv/config';
import { createClient } from '@libsql/client';

if (!process.env.TURSO_DATABASE_URL || !process.env.TURSO_AUTH_TOKEN) {
  console.error('❌ Missing TURSO_DATABASE_URL or TURSO_AUTH_TOKEN in environment (.env).');
  process.exit(1);
}

console.log('🔗 Connecting to Local SQLite (memory.db) and Cloud Turso DB...');
console.log(`📡 Cloud URL: ${process.env.TURSO_DATABASE_URL.slice(0, 20)}...`);

const localDb = createClient({ url: 'file:memory.db' });
const cloudDb = createClient({
  url: process.env.TURSO_DATABASE_URL,
  authToken: process.env.TURSO_AUTH_TOKEN,
});

async function syncToTurso() {
  try {
    // 1. Ensure schema on cloud Turso
    console.log('🛠️ Ensuring table quiz_questions exists on Cloud Turso...');
    await cloudDb.execute(`
      CREATE TABLE IF NOT EXISTS quiz_questions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        category TEXT NOT NULL,
        question TEXT NOT NULL,
        options_json TEXT NOT NULL,
        correct_index INTEGER NOT NULL,
        explanation TEXT
      );
    `);

    // 2. Fetch rows from local memory.db
    console.log('📥 Reading questions from local memory.db...');
    const localRes = await localDb.execute(`
      SELECT category, question, options_json, correct_index, explanation 
      FROM quiz_questions
    `);

    const rows = localRes.rows;
    console.log(`📦 Found ${rows.length} total questions in local memory.db.`);

    if (rows.length === 0) {
      console.warn('⚠️ No questions found in local database.');
      return;
    }

    // Optional: Check what's already in Cloud Turso to avoid duplicates
    const cloudExisting = await cloudDb.execute('SELECT question FROM quiz_questions');
    const existingSet = new Set(cloudExisting.rows.map((r) => String(r.question).trim().toLowerCase()));
    console.log(`☁️ Cloud Turso currently has ${existingSet.size} questions.`);

    const questionsToInsert = rows.filter((r) => !existingSet.has(String(r.question).trim().toLowerCase()));
    console.log(`🚀 Questions to upload: ${questionsToInsert.length} (skipping ${rows.length - questionsToInsert.length} duplicates).`);

    if (questionsToInsert.length > 0) {
      const batchSize = 50;
      let inserted = 0;

      for (let i = 0; i < questionsToInsert.length; i += batchSize) {
        const chunk = questionsToInsert.slice(i, i + batchSize);
        const statements = chunk.map((r) => ({
          sql: `
            INSERT INTO quiz_questions (category, question, options_json, correct_index, explanation)
            VALUES (?, ?, ?, ?, ?)
          `,
          args: [
            String(r.category),
            String(r.question).trim(),
            typeof r.options_json === 'string' ? r.options_json : JSON.stringify(r.options_json),
            Number(r.correct_index),
            r.explanation ? String(r.explanation).trim() : '',
          ],
        }));

        await cloudDb.batch(statements, 'write');
        inserted += chunk.length;
        console.log(`   Uploaded ${inserted}/${questionsToInsert.length} questions...`);
      }
    }

    // 3. Final verification against Cloud Turso
    console.log('\n🔍 Verifying final counts on Cloud Turso:');
    const verifyRes = await cloudDb.execute(`
      SELECT category, COUNT(*) as count 
      FROM quiz_questions 
      GROUP BY category
    `);

    for (const r of verifyRes.rows) {
      console.log(`   • Category '${r.category}': ${r.count} questions live in Cloud Turso.`);
    }

    console.log('\n✅ Sync to Cloud Turso completed successfully!');
  } catch (err) {
    console.error('❌ Sync failed with error:', err);
    process.exit(1);
  }
}

syncToTurso();

