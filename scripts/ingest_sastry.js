import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { PDFParse } from 'pdf-parse';
import { db } from '../src/db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

// Check possible PDF paths
const possiblePdfPaths = [
  path.join(projectRoot, 'data', 'MicrobiologyAndImmunology.pdf'),
  path.join(projectRoot, 'MicrobiologyAndImmunology.pdf'),
];

let pdfPath = possiblePdfPaths.find((p) => fs.existsSync(p));

if (!pdfPath) {
  console.error('❌ Could not find MicrobiologyAndImmunology.pdf in ./data/ or project root.');
  process.exit(1);
}

console.log(`📖 Loading PDF from: ${pdfPath}...`);

async function ingestSastry() {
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

    // Clean page numbers and headers
    fullText = fullText.replace(/--\s*\d+\s+of\s+\d+\s*--/g, '');
    fullText = fullText.replace(/Review of Microbiology and Immunology\s+\d+/gi, '');
    fullText = fullText.replace(/General Microbiology/gi, '');
    fullText = fullText.replace(/Section \d+/gi, '');

    const mcqHeaderRegex = /MULTIPLE CHOICE QUESTIONS/gi;
    const mcqPositions = [...fullText.matchAll(mcqHeaderRegex)].map((m) => m.index);
    console.log(`Found ${mcqPositions.length} MCQ sections across the text.`);

    const validQuestions = [];
    const seenQuestions = new Set();

    for (let i = 0; i < mcqPositions.length; i++) {
      const startPos = mcqPositions[i];
      const nextPos = i + 1 < mcqPositions.length ? mcqPositions[i + 1] : fullText.length;
      const sectionText = fullText.slice(startPos, nextPos);

      // Find where answers begin in this section
      const ansMatches = [
        ...sectionText.matchAll(
          /(?:^|\n)\s*(\d+)\.\s*(?:Ans\.\s*)?\(([a-d])\)([\s\S]*?)(?=(?:\n\s*\d+\.\s*(?:Ans\.\s*)?\([a-d]\))|$)/gi
        ),
      ];
      if (ansMatches.length === 0) continue;

      const firstAnsIndex = ansMatches[0].index;
      const qBlock = sectionText.slice(0, firstAnsIndex);

      const answersMap = new Map();
      for (const aMatch of ansMatches) {
        const qNum = parseInt(aMatch[1], 10);
        const letter = aMatch[2].toLowerCase();
        let explanation = aMatch[3].trim().replace(/\s+/g, ' ');

        // Clean out textbook citation references
        explanation = explanation.replace(/Ref:\s*[^•\n]+/i, '').trim();
        explanation = explanation.replace(/^[•\-\–\s]+/, '').trim();

        if (explanation.length > 180) {
          explanation = explanation.slice(0, 177).trim() + '...';
        }
        answersMap.set(qNum, { letter, explanation });
      }

      // Parse questions in the question block
      const qMatches = [...qBlock.matchAll(/(?:^|\n)\s*(\d+)\.\s+([\s\S]*?)(?=(?:\n\s*\d+\.\s+)|$)/g)];
      for (const qMatch of qMatches) {
        const qNum = parseInt(qMatch[1], 10);
        const rawContent = qMatch[2].trim();
        if (!answersMap.has(qNum)) continue;

        // Extract options a., b., c., d.
        const optMatch = rawContent.match(
          /(?:^|\n|\s)a\.\s+([\s\S]*?)(?:^|\n|\s)b\.\s+([\s\S]*?)(?:^|\n|\s)c\.\s+([\s\S]*?)(?:^|\n|\s)d\.\s+([\s\S]*)$/i
        );
        if (!optMatch) continue;

        const optA = optMatch[1].trim().replace(/\s+/g, ' ');
        const optB = optMatch[2].trim().replace(/\s+/g, ' ');
        const optC = optMatch[3].trim().replace(/\s+/g, ' ');
        let optD = optMatch[4].trim();

        // Strip option 'e' if present
        const eMatch = optD.match(/(?:^|\n|\s)e\.\s+/i);
        if (eMatch) {
          optD = optD.slice(0, eMatch.index).trim();
        }
        optD = optD.replace(/\s+/g, ' ');

        let qText = rawContent.slice(0, optMatch.index).trim().replace(/\s+/g, ' ');
        // Strip trailing exam citations e.g. (AIIMS Nov 2011)
        qText = qText.replace(/\([A-Z0-9\s,\–\-–]+\)$/i, '').trim();

        const ans = answersMap.get(qNum);
        const letterIdx = { a: 0, b: 1, c: 2, d: 3 }[ans.letter];
        if (letterIdx === undefined) continue;

        // Enforce strict Telegram Poll constraints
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
            validQuestions.push({
              category: 'micro_immuno',
              question: qText,
              options: [optA, optB, optC, optD],
              correctIndex: letterIdx,
              explanation: ans.explanation || '',
            });
          }
        }
      }
    }

    console.log(`📊 Extracted ${validQuestions.length} unique, Telegram-compliant MCQs.`);

    if (validQuestions.length === 0) {
      console.warn('⚠️ No questions matched criteria.');
      return;
    }

    // 3. Batch insert into Turso
    console.log('💾 Storing MCQs in Turso database...');
    const batchSize = 100;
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

    console.log(`✅ Success! Successfully parsed and saved ${insertedCount} MCQs from Sastry to Turso.`);
  } catch (err) {
    console.error('❌ Ingestion failed with error:', err);
    process.exit(1);
  }
}

ingestSastry();

