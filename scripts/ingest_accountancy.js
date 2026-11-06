import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { PDFParse } from 'pdf-parse';
import { db } from '../src/db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

const possiblePdfPaths = [
  path.join(projectRoot, 'data', 'Accountancy.pdf'),
  path.join(projectRoot, 'Accountancy.pdf'),
];

const pdfPath = possiblePdfPaths.find((p) => fs.existsSync(p));

if (!pdfPath) {
  console.error('❌ Could not find Accountancy.pdf in ./data/ or project root.');
  process.exit(1);
}

console.log(`📖 Loading PDF from: ${pdfPath}...`);

async function ingestAccountancy() {
  try {
    // 1. Ensure table exists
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

    // 2. Read and parse PDF
    const buffer = fs.readFileSync(pdfPath);
    const parser = new PDFParse(new Uint8Array(buffer));
    await parser.load();

    const textResult = await parser.getText();
    let fullText = textResult.text;

    // Clean page numbers and formatting noise
    fullText = fullText.replace(/--\s*\d+\s+of\s+\d+\s*--/g, '');

    // Regular expression matching chapters with "Choose the correct answer" blocks and their "[Answers: ...]"
    const sectionRegex = /Choose the correct answer\s*:?([\s\S]*?)\[Answers?\s*:?\s*([^\]]+)\]/gi;
    let match;
    const validQuestions = [];
    const seenQuestions = new Set();
    let totalParsedCount = 0;
    let skippedCount = 0;

    while ((match = sectionRegex.exec(fullText)) !== null) {
      const qBlock = match[1];
      const ansKey = match[2];

      // Parse answer keys: e.g. "1. (a), 2. (b)" or "1 (a)"
      const answers = new Map();
      const aRegex = /(\d+)\s*\.?\s*\(([a-d])\)/gi;
      let am;
      while ((am = aRegex.exec(ansKey)) !== null) {
        answers.set(parseInt(am[1], 10), am[2].toLowerCase());
      }

      // Parse individual numbered questions
      const qRegex = /(?:^|\n)\s*(\d+)\.\s+([\s\S]*?)(?=(?:\n\s*\d+\.\s+)|$)/g;
      let qm;
      while ((qm = qRegex.exec(qBlock)) !== null) {
        const qNum = parseInt(qm[1], 10);
        const content = qm[2].trim();
        if (!answers.has(qNum)) {
          skippedCount++;
          continue;
        }

        totalParsedCount++;

        // Extract options a., b., c., and optional d.
        const optRegex = /(?:^|\n|\s)a[\)\.]\s*([\s\S]*?)(?:^|\n|\s)b[\)\.]\s*([\s\S]*?)(?:^|\n|\s)c[\)\.]\s*([\s\S]*?)(?:(?:^|\n|\s)d[\)\.]\s*([\s\S]*))?$/i;
        const om = content.match(optRegex);
        if (!om) {
          skippedCount++;
          continue;
        }

        const optA = om[1].trim().replace(/\s+/g, ' ');
        const optB = om[2].trim().replace(/\s+/g, ' ');
        const optC = om[3].trim().replace(/\s+/g, ' ');
        // If 4th option is absent in text, provide standard 4th option distractor
        let optD = om[4] ? om[4].trim().replace(/\s+/g, ' ') : 'None of the above';

        // Strip any accidental trailing option 'e'
        const eMatch = optD.match(/(?:^|\n|\s)e[\)\.]\s*/i);
        if (eMatch) {
          optD = optD.slice(0, eMatch.index).trim();
        }

        let qText = content.slice(0, om.index).trim().replace(/\s+/g, ' ');
        // Clean leading/trailing quotes or dashes
        qText = qText.replace(/^[–\-—:\s]+|[–\-—:\s]+$/g, '').trim();

        const ansLetter = answers.get(qNum);
        const correctIndex = { a: 0, b: 1, c: 2, d: 3 }[ansLetter];

        if (correctIndex === undefined) {
          skippedCount++;
          continue;
        }

        // Enforce Telegram Poll constraints:
        // question <= 280, 4 options each <= 90 chars, valid index 0-3
        if (
          qText.length > 0 &&
          qText.length <= 280 &&
          optA.length > 0 &&
          optA.length <= 90 &&
          optB.length > 0 &&
          optB.length <= 90 &&
          optC.length > 0 &&
          optC.length <= 90 &&
          optD.length > 0 &&
          optD.length <= 90
        ) {
          const dedupeKey = qText.toLowerCase();
          if (!seenQuestions.has(dedupeKey)) {
            seenQuestions.add(dedupeKey);
            const explanation = `Correct answer is option (${ansLetter.toUpperCase()}): ${[optA, optB, optC, optD][correctIndex]}`;
            validQuestions.push({
              category: 'accountancy',
              question: qText,
              options: [optA, optB, optC, optD],
              correctIndex,
              explanation: explanation.slice(0, 180),
            });
          }
        } else {
          skippedCount++;
        }
      }
    }

    console.log(`📊 Total Parsed: ${totalParsedCount} questions.`);
    console.log(`✅ Valid Telegram Compliant: ${validQuestions.length} questions.`);
    console.log(`⚠️ Skipped: ${skippedCount} entries.`);

    if (validQuestions.length === 0) {
      console.warn('⚠️ No questions matched criteria.');
      return;
    }

    // 3. Batch insert into Turso
    console.log('💾 Storing Accountancy MCQs in Turso database...');
    const batchSize = 50;
    let insertedCount = 0;

    for (let i = 0; i < validQuestions.length; i += batchSize) {
      const batch = validQuestions.slice(i, i + batchSize);
      const statements = batch.map((item) => ({
        sql: `
          INSERT INTO quiz_questions (category, question, options_json, correct_index, explanation)
          VALUES (?, ?, ?, ?, ?)
        `,
        args: [
          item.category,
          item.question,
          JSON.stringify(item.options),
          item.correctIndex,
          item.explanation,
        ],
      }));

      await db.batch(statements, 'write');
      insertedCount += batch.length;
      console.log(`   Saved ${insertedCount}/${validQuestions.length} questions...`);
    }

    console.log(`🎉 Success! Successfully ingested ${insertedCount} Accountancy MCQs into Turso.`);
    // 4. Verify count in database
    const verifyRes = await db.execute({
      sql: 'SELECT COUNT(id) as total FROM quiz_questions WHERE category = ?',
      args: ['accountancy'],
    });
    const verifiedTotal = verifyRes.rows[0]?.total;
    console.log(`🔍 [Verification] Confirmed ${verifiedTotal} Accountancy questions currently active in Turso database.`);
  } catch (err) {
    console.error('❌ Ingestion failed with error:', err);
    process.exit(1);
  }
}

ingestAccountancy();

