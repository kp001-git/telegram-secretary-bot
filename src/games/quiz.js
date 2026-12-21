import crypto from 'crypto';
import { Composer, InlineKeyboard } from 'grammy';
import { recordQuizResult, getQuizLeaderboard, addBits, getRandomQuizQuestions } from '../db.js';

export const quizComposer = new Composer();

const DEV_FOOTER = 'dev: <a href="https://t.me/souldumpp">Soul</a>';

/**
 * Decode HTML entities returned by trivia APIs (e.g. OpenTDB).
 */
function decodeHtmlEntities(str) {
  if (!str || typeof str !== 'string') return '';
  return str
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&eacute;/g, 'é')
    .replace(/&aacute;/g, 'á')
    .replace(/&oacute;/g, 'ó')
    .replace(/&ntilde;/g, 'ñ')
    .replace(/&uuml;/g, 'ü')
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(dec));
}

/**
 * Safely escape characters for Telegram HTML parse mode.
 */
function escapeHtml(text) {
  if (!text) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Clickable user profile deep-link.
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
 * Shuffle array using Fisher-Yates.
 */
function shuffle(array) {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Dynamically shuffle question options and calculate the new correct_option_id.
 * Enforces strict Telegram limits:
 * - Question: <= 300 chars (header + question <= 290 chars)
 * - Options: 2 to 10 items, each <= 100 chars (truncated to <= 95 chars)
 * - Explanation: <= 200 chars (truncated to <= 190 chars)
 */
export function prepareQuestionForPoll(q, roundNumber = 1) {
  if (!q || !Array.isArray(q.options) || q.options.length < 2) {
    return null;
  }

  // Identify original correct answer text
  const originalCorrectIndex = typeof q.correctIndex === 'number' && q.correctIndex >= 0 && q.correctIndex < q.options.length
    ? q.correctIndex
    : 0;
  const rawCorrectAnswer = q.options[originalCorrectIndex];

  // Map each option with its original identity, then shuffle thoroughly
  const indexedOptions = q.options.map((opt, idx) => ({
    text: String(opt || '').trim(),
    isCorrect: idx === originalCorrectIndex,
  }));

  const shuffledIndexed = shuffle(indexedOptions);
  const newCorrectIndex = shuffledIndexed.findIndex((item) => item.isCorrect);

  const cleanOptions = shuffledIndexed.map((item) => {
    let t = item.text.replace(/\s+/g, ' ');
    return t.length > 95 ? t.slice(0, 92) + '...' : t;
  });

  // Telegram poll question (including [Round X/3] prefix) must be <= 300 characters
  const prefix = `[Round ${roundNumber}/3] `;
  const maxQTextLen = 290 - prefix.length;
  let cleanQText = String(q.question || '').trim().replace(/\s+/g, ' ');
  if (cleanQText.length > maxQTextLen) {
    cleanQText = cleanQText.slice(0, maxQTextLen - 3) + '...';
  }
  const fullPollQuestion = `${prefix}${cleanQText}`;

  // Explanation: Telegram maximum is 200 characters
  let cleanExplanation = q.explanation ? String(q.explanation).trim().replace(/\s+/g, ' ') : undefined;
  if (cleanExplanation) {
    if (cleanExplanation.length > 190) {
      cleanExplanation = cleanExplanation.slice(0, 187) + '...';
    }
  }

  return {
    question: fullPollQuestion,
    options: cleanOptions,
    correctOptionId: newCorrectIndex >= 0 ? newCorrectIndex : 0,
    explanation: cleanExplanation || undefined,
  };
}

// ----------------- Curated Fallback Accountancy Bank -----------------
const ACCOUNTANCY_FALLBACK_BANK = [
  {
    question: 'According to the Golden Rules of Accounting, what is the rule for Personal Accounts?',
    options: ['Debit the receiver, credit the giver', 'Debit what comes in, credit what goes out', 'Debit all expenses, credit all incomes', 'Debit asset, credit liability'],
    correctIndex: 0,
    explanation: 'For Personal Accounts: Debit the receiver, credit the giver.',
  },
  {
    question: 'What is the fundamental accounting balance sheet equation?',
    options: ['Assets = Liabilities + Capital', 'Assets = Liabilities - Capital', 'Capital = Assets + Liabilities', 'Liabilities = Assets + Capital'],
    correctIndex: 0,
    explanation: 'The fundamental accounting equation is: Assets = Liabilities + Capital.',
  },
  {
    question: 'Under the Straight Line Method (SLM), how is depreciation calculated each year?',
    options: ['Fixed percentage on original cost', 'Percentage on written down value', 'Based on market value changes', 'Equal to annual net profit'],
    correctIndex: 0,
    explanation: 'Under Straight Line Method (SLM), depreciation is charged at a fixed percentage on the original asset cost.',
  },
  {
    question: 'What is the Golden Rule of Accounting for Real Accounts?',
    options: ['Debit what comes in, credit what goes out', 'Debit the receiver, credit the giver', 'Debit all expenses, credit all incomes', 'Debit capital, credit drawing'],
    correctIndex: 0,
    explanation: 'For Real Accounts: Debit what comes in, credit what goes out.',
  },
  {
    question: 'What is the Golden Rule of Accounting for Nominal Accounts?',
    options: ['Debit all expenses & losses, credit all incomes & gains', 'Debit the receiver, credit the giver', 'Debit what comes in, credit what goes out', 'Debit liabilities, credit assets'],
    correctIndex: 0,
    explanation: 'For Nominal Accounts: Debit all expenses & losses, credit all incomes & gains.',
  },
  {
    question: 'Which of the following financial statements reflects financial position on a specific date?',
    options: ['Balance Sheet', 'Profit and Loss Account', 'Trading Account', 'Trial Balance'],
    correctIndex: 0,
    explanation: 'A Balance Sheet provides a snapshot of assets, liabilities, and equity on a specific date.',
  },
  {
    question: 'Goodwill of a business is classified as which type of asset?',
    options: ['Intangible Real Asset', 'Tangible Fixed Asset', 'Current Asset', 'Fictitious Asset'],
    correctIndex: 0,
    explanation: 'Goodwill has no physical substance and is an intangible real asset.',
  },
  {
    question: 'Which accounting concept assumes a business enterprise will continue operating indefinitely?',
    options: ['Going Concern Concept', 'Money Measurement Concept', 'Accounting Period Concept', 'Matching Concept'],
    correctIndex: 0,
    explanation: 'The Going Concern concept assumes that the enterprise will continue indefinitely into the foreseeable future.',
  },
  {
    question: 'What type of account is the Drawings Account of a sole proprietor?',
    options: ['Personal Account', 'Real Account', 'Nominal Account', 'Valuation Account'],
    correctIndex: 0,
    explanation: 'Drawings represents withdrawals by the owner, making it a Personal Account.',
  },
  {
    question: 'Which book of original entry is used to record credit purchases of merchandise?',
    options: ['Purchases Book', 'Journal Proper', 'Cash Book', 'Sales Book'],
    correctIndex: 0,
    explanation: 'Credit purchases of goods for resale are recorded in the Purchases Book (Purchases Journal).',
  },
  {
    question: 'Bank Reconciliation Statement (BRS) is prepared by:',
    options: ['The Account Holder (Customer)', 'The Bank Manager', 'The Auditor', 'The Central Reserve Bank'],
    correctIndex: 0,
    explanation: 'BRS is prepared by the bank account holder to reconcile passbook and cashbook balances.',
  },
  {
    question: 'A Trial Balance is prepared primarily to verify:',
    options: ['Arithmetical accuracy of ledger postings', 'Exact business profit or loss', 'Market valuation of fixed assets', 'Total tax payable'],
    correctIndex: 0,
    explanation: 'Trial Balance checks the mathematical equality of debit and credit balances in ledger accounts.',
  },
];
const MEDICAL_BANK = [
  {
    question: 'Which organ is the primary site of erythropoietin (EPO) production in adults?',
    options: ['Kidneys', 'Liver', 'Spleen', 'Bone Marrow'],
    correctIndex: 0,
    explanation: 'Erythropoietin (EPO) is predominantly secreted by interstitial fibroblasts in the renal cortex.',
  },
  {
    question: 'Which nerve provides motor innervation to the diaphragm?',
    options: ['Phrenic nerve', 'Vagus nerve', 'Sciatic nerve', 'Accessory nerve'],
    correctIndex: 0,
    explanation: 'The phrenic nerve arises from cervical nerve roots C3, C4, and C5 to innervate the diaphragm.',
  },
  {
    question: 'Which cell type in the stomach is responsible for secreting hydrochloric acid (HCl)?',
    options: ['Parietal cells', 'Chief cells', 'G cells', 'Goblet cells'],
    correctIndex: 0,
    explanation: 'Parietal (oxyntic) cells in the gastric glands secrete both hydrochloric acid and intrinsic factor.',
  },
  {
    question: 'What is the first-line medication for acute anaphylaxis?',
    options: ['Epinephrine (Adrenaline)', 'Diphenhydramine', 'Albuterol', 'Hydrocortisone'],
    correctIndex: 0,
    explanation: 'Intramuscular epinephrine into the anterolateral thigh is the definitive first-line emergency treatment for anaphylaxis.',
  },
  {
    question: 'Which heart valve separates the left atrium from the left ventricle?',
    options: ['Mitral (Bicuspid) valve', 'Tricuspid valve', 'Aortic valve', 'Pulmonary valve'],
    correctIndex: 0,
    explanation: 'The mitral (bicuspid) valve allows oxygenated blood to flow from the left atrium into the left ventricle.',
  },
  {
    question: 'Deficiency of Vitamin C leads to defective synthesis of which structural protein?',
    options: ['Collagen', 'Keratin', 'Elastin', 'Myosin'],
    correctIndex: 0,
    explanation: 'Vitamin C is a required cofactor for prolyl and lysyl hydroxylase in collagen cross-linking; its deficiency causes scurvy.',
  },
  {
    question: 'Which cranial nerve is responsible for lateral movement of the eyeball (abduction)?',
    options: ['Abducens nerve (CN VI)', 'Oculomotor nerve (CN III)', 'Trochlear nerve (CN IV)', 'Optic nerve (CN II)'],
    correctIndex: 0,
    explanation: 'The abducens nerve (cranial nerve VI) specifically innervates the lateral rectus muscle.',
  },
  {
    question: 'What is the primary mechanism of action of penicillin antibiotics?',
    options: ['Inhibition of cell wall synthesis', 'Disruption of 30S ribosomes', 'Inhibition of DNA gyrase', 'Inhibition of folic acid synthesis'],
    correctIndex: 0,
    explanation: 'Beta-lactams like penicillin inhibit transpeptidase enzymes, preventing bacterial peptidoglycan cell wall cross-linking.',
  },
  {
    question: 'Which endocrine gland secretes calcitonin to help lower blood calcium levels?',
    options: ['Thyroid gland', 'Parathyroid gland', 'Adrenal gland', 'Pituitary gland'],
    correctIndex: 0,
    explanation: 'Parafollicular (C cells) of the thyroid gland secrete calcitonin in response to hypercalcemia.',
  },
  {
    question: 'Which immunoglobulin is the most abundant in human blood serum and crosses the placenta?',
    options: ['IgG', 'IgA', 'IgM', 'IgE'],
    correctIndex: 0,
    explanation: 'IgG constitutes roughly 75–80% of total serum antibodies and is the only immunoglobulin that readily crosses the placenta.',
  },
  {
    question: 'Which brain structure acts as the principal relay center for sensory signals to the cerebral cortex?',
    options: ['Thalamus', 'Hypothalamus', 'Cerebellum', 'Hippocampus'],
    correctIndex: 0,
    explanation: 'The thalamus routes all primary sensory pathways (except olfaction) to their corresponding cortical processing regions.',
  },
  {
    question: 'What is the hallmark physiological finding of Type 1 Diabetes Mellitus?',
    options: ['Autoimmune destruction of pancreatic beta cells', 'Peripheral insulin resistance', 'Excessive glucagon secretion only', 'Impaired renal glucose reabsorption'],
    correctIndex: 0,
    explanation: 'Type 1 diabetes is characterized by T-cell mediated autoimmune destruction of insulin-producing pancreatic beta cells.',
  },
  {
    question: 'Which blood vessel carries deoxygenated blood from the heart to the lungs?',
    options: ['Pulmonary artery', 'Pulmonary vein', 'Aorta', 'Superior vena cava'],
    correctIndex: 0,
    explanation: 'The pulmonary artery is unique because it transports deoxygenated blood away from the right ventricle into the lungs.',
  },
  {
    question: 'Which vitamin is essential for the hepatic synthesis of clotting factors II, VII, IX, and X?',
    options: ['Vitamin K', 'Vitamin A', 'Vitamin D', 'Vitamin E'],
    correctIndex: 0,
    explanation: 'Vitamin K functions as a cofactor for gamma-glutamyl carboxylase, activating coagulation factors II, VII, IX, and X.',
  },
  {
    question: 'What is the functional contractile unit of a skeletal muscle fiber?',
    options: ['Sarcomere', 'Myofibril', 'Sarcolemma', 'T-tubule'],
    correctIndex: 0,
    explanation: 'A sarcomere is the segment between two adjacent Z-lines that shortens during actin-myosin cross-bridge cycling.',
  },
];

// ----------------- Country Flags Bank -----------------
const FLAG_BANK = [
  { country: 'Japan', emoji: '🇯🇵', capital: 'Tokyo', distractors: ['South Korea', 'China', 'Singapore'] },
  { country: 'Canada', emoji: '🇨🇦', capital: 'Ottawa', distractors: ['United States', 'Australia', 'New Zealand'] },
  { country: 'Brazil', emoji: '🇧🇷', capital: 'Brasília', distractors: ['Argentina', 'Colombia', 'Portugal'] },
  { country: 'Germany', emoji: '🇩🇪', capital: 'Berlin', distractors: ['Belgium', 'Austria', 'Netherlands'] },
  { country: 'India', emoji: '🇮🇳', capital: 'New Delhi', distractors: ['Pakistan', 'Bangladesh', 'Nepal'] },
  { country: 'France', emoji: '🇫🇷', capital: 'Paris', distractors: ['Italy', 'Spain', 'Switzerland'] },
  { country: 'Egypt', emoji: '🇪🇬', capital: 'Cairo', distractors: ['Morocco', 'Saudi Arabia', 'Jordan'] },
  { country: 'South Africa', emoji: '🇿🇦', capital: 'Pretoria', distractors: ['Kenya', 'Nigeria', 'Ghana'] },
  { country: 'Argentina', emoji: '🇦🇷', capital: 'Buenos Aires', distractors: ['Uruguay', 'Chile', 'Brazil'] },
  { country: 'Norway', emoji: '🇳🇴', capital: 'Oslo', distractors: ['Sweden', 'Denmark', 'Finland'] },
  { country: 'Greece', emoji: '🇬🇷', capital: 'Athens', distractors: ['Cyprus', 'Turkey', 'Italy'] },
  { country: 'South Korea', emoji: '🇰🇷', capital: 'Seoul', distractors: ['Japan', 'Taiwan', 'Thailand'] },
  { country: 'Mexico', emoji: '🇲🇽', capital: 'Mexico City', distractors: ['Spain', 'Peru', 'Guatemala'] },
  { country: 'Australia', emoji: '🇦🇺', capital: 'Canberra', distractors: ['New Zealand', 'United Kingdom', 'Fiji'] },
  { country: 'Italy', emoji: '🇮🇹', capital: 'Rome', distractors: ['Ireland', 'Hungary', 'Mexico'] },
];

/**
 * Generate a visual / geographical flag question from the internal bank.
 */
function getFlagQuestion() {
  const item = FLAG_BANK[Math.floor(Math.random() * FLAG_BANK.length)];
  const allOptions = shuffle([item.country, ...item.distractors]);
  const correctIndex = allOptions.indexOf(item.country);

  return {
    question: `Which country does this flag belong to? ${item.emoji}`,
    options: allOptions,
    correctIndex,
    explanation: `${item.emoji} belongs to ${item.country}. Its capital is ${item.capital}.`,
  };
}

/**
 * Fetch 3 questions from Open Trivia Database API (or fall back to curated pools).
 */
async function fetchQuestionsForCategory(categoryKey, chatId = null) {
  // Retrieve recent question IDs for this chat
  const recentIdSet = chatId ? chatRecentQuestionIds.get(String(chatId)) || new Set() : new Set();
  let recentIds = Array.from(recentIdSet);

  // Helper to record question IDs and cap at 60
  const rememberQuestionIds = (qs) => {
    if (!chatId || !Array.isArray(qs)) return;
    const currentSet = chatRecentQuestionIds.get(String(chatId)) || new Set();
    for (const q of qs) {
      if (q && q.id) {
        currentSet.add(Number(q.id));
      }
    }
    // Limit to 60 most recent IDs
    if (currentSet.size > 60) {
      const arr = Array.from(currentSet);
      chatRecentQuestionIds.set(String(chatId), new Set(arr.slice(arr.length - 60)));
    } else {
      chatRecentQuestionIds.set(String(chatId), currentSet);
    }
  };

  // 1. Sastry Microbiology & Immunology (Turso DB Question Bank)
  if (categoryKey === 'micro_immuno' || categoryKey === 'med') {
    try {
      let dbQuestions = await getRandomQuizQuestions('micro_immuno', 3, recentIds);
      console.log(`[Quiz] Fetched ${dbQuestions ? dbQuestions.length : 0} questions for category: micro_immuno (Excluded: ${recentIds.length})`);

      // If pool exhausted with exclusions, reset cache and query again
      if ((!dbQuestions || dbQuestions.length < 3) && recentIds.length > 0) {
        console.log('[Quiz] Resetting recent question exclusions for micro_immuno...');
        chatRecentQuestionIds.delete(String(chatId));
        dbQuestions = await getRandomQuizQuestions('micro_immuno', 3, []);
      }

      if (dbQuestions && dbQuestions.length >= 3) {
        rememberQuestionIds(dbQuestions);
        return dbQuestions;
      }
      console.warn('[Quiz Warning] Less than 3 questions found in DB for category: micro_immuno. Falling back to backup.');
    } catch (dbErr) {
      console.error('[Quiz Error] Failed to query micro_immuno questions from Turso:', dbErr.message);
    }
    // Emergency fallback to curated medical bank
    return shuffle(MEDICAL_BANK).slice(0, 3);
  }

  // 2. Accountancy & Finance (Turso DB Question Bank)
  if (categoryKey === 'accountancy') {
    try {
      let dbQuestions = await getRandomQuizQuestions('accountancy', 3, recentIds);
      console.log(`[Quiz] Fetched ${dbQuestions ? dbQuestions.length : 0} questions for category: accountancy (Excluded: ${recentIds.length})`);

      // If pool exhausted with exclusions, reset cache and query again
      if ((!dbQuestions || dbQuestions.length < 3) && recentIds.length > 0) {
        console.log('[Quiz] Resetting recent question exclusions for accountancy...');
        chatRecentQuestionIds.delete(String(chatId));
        dbQuestions = await getRandomQuizQuestions('accountancy', 3, []);
      }

      if (dbQuestions && dbQuestions.length >= 3) {
        rememberQuestionIds(dbQuestions);
        return dbQuestions;
      }
      console.warn('[Quiz Warning] Less than 3 questions found in DB for category: accountancy. Falling back to backup.');
    } catch (dbErr) {
      console.error('[Quiz Error] Failed to query accountancy questions from Turso:', dbErr.message);
    }
    // Emergency fallback to expanded curated accountancy bank with shuffle
    return shuffle(ACCOUNTANCY_FALLBACK_BANK).slice(0, 3);
  }

  // 3. Geography & Flags -> Mix of country flags and geography
  if (categoryKey === 'geo') {
    const selected = [];
    const usedIndices = new Set();
    while (selected.length < 3) {
      const idx = Math.floor(Math.random() * FLAG_BANK.length);
      if (!usedIndices.has(idx)) {
        usedIndices.add(idx);
        const item = FLAG_BANK[idx];
        const allOptions = shuffle([item.country, ...item.distractors]);
        selected.push({
          question: `Which country does this flag belong to? ${item.emoji}`,
          options: allOptions,
          correctIndex: allOptions.indexOf(item.country),
          explanation: `${item.emoji} belongs to ${item.country}. Capital: ${item.capital}.`,
        });
      }
    }
    return selected;
  }

  // Map category keys to OpenTDB IDs
  const openTdbCategoryMap = {
    sci: 17, // Science & Nature
    his: 23, // History
    pop: 11, // Film / Entertainment
    gen: 9,  // General Knowledge
  };

  const catId = openTdbCategoryMap[categoryKey];

  if (catId) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 6000);

      const url = `https://opentdb.com/api.php?amount=3&category=${catId}&type=multiple`;
      const response = await fetch(url, { signal: controller.signal });
      clearTimeout(timeoutId);

      if (response.ok) {
        const data = await response.json();
        if (data.results && data.results.length >= 3) {
          return data.results.slice(0, 3).map((item) => {
            const rawQuestion = decodeHtmlEntities(item.question);
            const correct = decodeHtmlEntities(item.correct_answer);
            const incorrect = item.incorrect_answers.map(decodeHtmlEntities);
            const options = shuffle([correct, ...incorrect]);
            const correctIndex = options.indexOf(correct);

            return {
              question: rawQuestion.length > 300 ? rawQuestion.slice(0, 297) + '...' : rawQuestion,
              options: options.map((opt) => (opt.length > 100 ? opt.slice(0, 97) + '...' : opt)),
              correctIndex,
              explanation: `The correct answer is: ${correct}`,
            };
          });
        }
      }
    } catch (err) {
      console.error(`OpenTDB fetch failed for ${categoryKey}:`, err.message);
    }
  }

  // Fallback to medical questions if external API fails
  return shuffle(MEDICAL_BANK).slice(0, 3);
}

// ----------------- State Management -----------------
// activeGames: gameId -> GameState
export const activeQuizGames = new Map();
// pollToGameMap: pollId -> { gameId, roundIndex, correctIndex, chatId }
export const pollToGameMap = new Map();
// chatRecentQuestionIds: chatId -> Set<number>
export const chatRecentQuestionIds = new Map();

const CATEGORY_NAMES = {
  micro_immuno: '🧫 Microbiology & Immunology',
  accountancy: '📊 Accounting & Finance',
  geo: '🌍 Geography & Flags',
  sci: '🔬 Science & Nature',
  his: '📚 History & Books',
  pop: '🎬 Film & Pop Culture',
  gen: '🧠 General Knowledge',
};

/**
 * Render the interactive setup wizard card.
 */
function renderSetupCard(starterName) {
  return [
    '<blockquote>',
    '<b>✦ KAEL QUIZ ARENA ✦</b>',
    `Starter: ${escapeHtml(starterName)}`,
    'Rounds: 3 Questions',
    'Timer: 25s per question',
    'Mode: Competitive Polls',
    '</blockquote>',
    'Choose a category to begin:',
  ].join('\n');
}

/**
 * Build inline keyboard for category selection.
 */
function buildSetupKeyboard(gameId) {
  return new InlineKeyboard()
    .text('🧫 Microbiology & Immunology', `quiz_cat:micro_immuno:${gameId}`)
    .text('📊 Accounting & Finance', `quiz_cat:accountancy:${gameId}`)
    .row()
    .text('🌍 Geography & Flags', `quiz_cat:geo:${gameId}`)
    .text('🔬 Science & Nature', `quiz_cat:sci:${gameId}`)
    .row()
    .text('📚 History & Books', `quiz_cat:his:${gameId}`)
    .text('🎬 Film & Pop Culture', `quiz_cat:pop:${gameId}`)
    .row()
    .text('🧠 General Knowledge', `quiz_cat:gen:${gameId}`)
    .text('❌ Cancel', `quiz_cancel:${gameId}`);
}

/**
 * Build interactive Group vs World Leaderboard keyboard.
 */
function buildLeaderboardKeyboard(chatId, activeView = 'group') {
  const isGroup = activeView === 'group';
  const targetId = chatId || 'global';
  return new InlineKeyboard()
    .text(isGroup ? '• 👥 Group •' : '👥 Group', `quiz_lb:group:${targetId}`)
    .text(!isGroup ? '• 🌍 World •' : '🌍 World', `quiz_lb:world:${targetId}`);
}

/**
 * Run a multi-round quiz match.
 */
async function runQuizMatch(game, api) {
  game.status = 'playing';

  for (let roundIndex = 0; roundIndex < game.questions.length; roundIndex++) {
    if (game.status !== 'playing') break;

    const roundNumber = roundIndex + 1;
    let rawQ = game.questions[roundIndex];
    game.currentRound = roundNumber;

    // 1. Prepare and shuffle options dynamically
    let pollPayload = prepareQuestionForPoll(rawQ, roundNumber);

    // If initial payload fails validation, try a quick emergency fallback
    if (!pollPayload) {
      console.warn(`[Quiz Warning] Round ${roundNumber} question payload was invalid. Using emergency fallback.`);
      const fallbackList = game.category === 'accountancy' ? ACCOUNTANCY_FALLBACK_BANK : MEDICAL_BANK;
      rawQ = fallbackList[Math.floor(Math.random() * fallbackList.length)];
      pollPayload = prepareQuestionForPoll(rawQ, roundNumber);
    }

    let pollMsg = null;

    try {
      pollMsg = await api.sendPoll(
        game.chatId,
        pollPayload.question,
        pollPayload.options,
        {
          type: 'quiz',
          is_anonymous: false, // CRITICAL: Allows receiving user details in poll_answer!
          correct_option_id: pollPayload.correctOptionId,
          open_period: 25,     // 25-second countdown timer
          explanation: pollPayload.explanation || undefined,
        }
      );
    } catch (err) {
      console.error(`[Quiz Error] Failed to send question ${roundNumber} (Error: ${err.message}):`, {
        question: pollPayload?.question,
        options: pollPayload?.options,
      });

      // Retry once with a bulletproof fallback question and no explanation
      try {
        const fallbackList = game.category === 'accountancy' ? ACCOUNTANCY_FALLBACK_BANK : MEDICAL_BANK;
        const backupQ = fallbackList[roundIndex % fallbackList.length];
        const backupPayload = prepareQuestionForPoll(backupQ, roundNumber);

        pollMsg = await api.sendPoll(
          game.chatId,
          backupPayload.question,
          backupPayload.options,
          {
            type: 'quiz',
            is_anonymous: false,
            correct_option_id: backupPayload.correctOptionId,
            open_period: 25,
          }
        );
        pollPayload = backupPayload;
        console.log(`[Quiz] Successfully sent backup question for round ${roundNumber}.`);
      } catch (retryErr) {
        console.error(`[Quiz Fatal] Backup question also failed for round ${roundNumber}:`, retryErr.message);
      }
    }

    const pollId = pollMsg?.poll?.id;
    if (pollId && pollPayload) {
      pollToGameMap.set(String(pollId), {
        gameId: game.gameId,
        roundIndex,
        correctIndex: pollPayload.correctOptionId, // Track the shuffled correct option ID!
        chatId: game.chatId,
      });
    }

    // Wait 25s (native timer) + 2s grace window before next round
    await new Promise((resolve) => setTimeout(resolve, 27000));
  }

  // Match ended: finalize results
  await finalizeQuizMatch(game, api);
}

/**
 * Finalize the Quiz Arena match, tally scores, and post the celebratory scorecard.
 */
async function finalizeQuizMatch(game, api) {
  if (game.status === 'completed') return;
  game.status = 'completed';

  activeQuizGames.delete(game.gameId);

  const players = Array.from(game.scores.values());
  // Sort players by correct answers descending
  players.sort((a, b) => b.correctCount - a.correctCount);

  const totalQuestions = game.questions.length || 3;
  const maxScore = players.length > 0 ? players[0].correctCount : 0;

  // Mark winner(s)
  const preparedStats = players.map((p) => ({
    userId: p.userId,
    username: p.username || '',
    fullName: p.name || 'Anonymous',
    correctCount: p.correctCount,
    isWinner: p.correctCount > 0 && p.correctCount === maxScore,
  }));

  // Update Turso DB
  try {
    await recordQuizResult(game.chatId, preparedStats);
  } catch (err) {
    console.error('Failed to save Quiz match results to Turso:', err.message);
  }

  // Award Bits (⌬):
  // 1st Place (Highest Correct Answers): +50 ⌬ (all tied players get 50 Bits if score > 0)
  // 2nd Place (Runner-up): +20 ⌬ (if at least 2 players participated and scored > 0)
  const uniqueScores = [...new Set(players.map((p) => p.correctCount).filter((s) => s > 0))];
  const bitsRewardMap = new Map();

  if (uniqueScores.length > 0 && uniqueScores[0] > 0) {
    const firstScore = uniqueScores[0];
    for (const p of players.filter((pl) => pl.correctCount === firstScore)) {
      bitsRewardMap.set(p.userId, 50);
      addBits(p.userId, p.username, p.name, 50).catch((e) =>
        console.error('Failed to credit 1st place bits in Quiz:', e.message)
      );
    }
  }

  if (players.length >= 2 && uniqueScores.length >= 2 && uniqueScores[1] > 0) {
    const secondScore = uniqueScores[1];
    for (const p of players.filter((pl) => pl.correctCount === secondScore)) {
      bitsRewardMap.set(p.userId, 20);
      addBits(p.userId, p.username, p.name, 20).catch((e) =>
        console.error('Failed to credit 2nd place bits in Quiz:', e.message)
      );
    }
  }

  // Format Results Card
  const categoryName = CATEGORY_NAMES[game.category] || 'General';
  const medals = ['🥇', '🥈', '🥉'];

  let scoreLines = '';
  if (players.length === 0) {
    scoreLines = '• <i>No answers were submitted during this match.</i>';
  } else {
    scoreLines = players
      .map((p, idx) => {
        const medal = medals[idx] || '•';
        const targetTag = p.correctCount === totalQuestions ? ' 🎯' : '';
        const bitsTag = bitsRewardMap.has(p.userId) ? ` (+${bitsRewardMap.get(p.userId)} ⌬)` : '';
        return `${medal} <b>${userLink(p.userId, p.name)}</b> — ${p.correctCount}/${totalQuestions} Correct${targetTag}${bitsTag}`;
      })
      .join('\n');
  }

  const resultsCard = [
    '<blockquote>',
    '🏆 <b>✦ QUIZ ARENA RESULTS ✦</b>',
    `Category: ${categoryName}`,
    `Questions: ${totalQuestions}`,
    '',
    scoreLines,
    '',
    'Well played everyone!',
    '</blockquote>',
    '',
    DEV_FOOTER,
  ].join('\n');

  const keyboard = new InlineKeyboard().text('🔄 Play Again', `quiz_again:${game.gameId}`);

  try {
    await api.sendMessage(game.chatId, resultsCard, {
      reply_markup: keyboard,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  } catch (err) {
    console.error('Failed to post Quiz Arena scorecard:', err.message);
  }
}

/**
 * Render the interactive Quiz Leaderboard (Group vs World).
 */
async function renderQuizLeaderboardCard(chatId, viewMode = 'group') {
  const isGroup = viewMode === 'group' && chatId && chatId !== 'global';
  const rows = await getQuizLeaderboard(10, isGroup ? chatId : null);

  const scopeLabel = isGroup ? 'GROUP' : 'WORLD';
  const keyboard = buildLeaderboardKeyboard(chatId, viewMode);

  if (!rows || rows.length === 0) {
    const emptyText = [
      `✦ <b>QUIZ ARENA LEADERBOARD — ${scopeLabel}</b>`,
      `<blockquote>No quiz stats recorded in this ${isGroup ? 'group' : 'board'} yet. Challenge your chat with /quiz!</blockquote>`,
      '',
      '<i>Switch views with the buttons below.</i>',
      '',
      DEV_FOOTER,
    ].join('\n');
    return { text: emptyText, keyboard };
  }

  const medals = ['🥇', '🥈', '🥉'];
  const lines = rows.map((row, idx) => {
    const rankPrefix = medals[idx] || `${idx + 1}.`;
    const name = row.full_name || (row.username ? `@${row.username}` : 'Player');
    const winWord = row.wins === 1 ? 'Win' : 'Wins';
    return `${rankPrefix} ${userLink(row.user_id, name)} — <b>${row.correct_answers} Correct</b> (${row.wins} ${winWord} • ${row.games_played} games)`;
  });

  const card = [
    `✦ <b>QUIZ ARENA LEADERBOARD — ${scopeLabel}</b>`,
    '<blockquote>Top 10 Trivia Masters. Knowledge is power.</blockquote>',
    '',
    `<blockquote>${lines.join('\n')}</blockquote>`,
    '',
    '<i>Switch views with the buttons below.</i>',
    '',
    DEV_FOOTER,
  ].join('\n');

  return { text: card, keyboard };
}

// ----------------- Command & Callback Handlers -----------------

/**
 * 1. /quiz: Start category selection wizard
 */
quizComposer.command('quiz', async (ctx) => {
  const chatId = ctx.chat.id;

  // Prevent multiple open setups in the same chat
  for (const g of activeQuizGames.values()) {
    if (String(g.chatId) === String(chatId) && (g.status === 'setup' || g.status === 'playing')) {
      await ctx.reply('⚠️ A Quiz Arena session is already running in this chat!', {
        reply_parameters: { message_id: ctx.message.message_id },
      });
      return;
    }
  }

  const gameId = crypto.randomUUID().slice(0, 8);
  const starterId = ctx.from?.id;
  const starterName = ctx.from?.first_name || ctx.from?.username || 'Player';

  const setupText = renderSetupCard(starterName);
  const keyboard = buildSetupKeyboard(gameId);

  let sentMessage;
  try {
    sentMessage = await ctx.reply(setupText, {
      reply_markup: keyboard,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  } catch (err) {
    console.error('Failed to send Quiz setup wizard:', err.message);
    return;
  }

  const game = {
    gameId,
    chatId: String(chatId),
    messageId: sentMessage.message_id,
    starterId,
    starterName,
    category: null,
    status: 'setup',
    questions: [],
    currentRound: 0,
    scores: new Map(), // userId -> { userId, name, username, correctCount }
  };

  activeQuizGames.set(gameId, game);
});

/**
 * 2. Category Selection Callback (quiz_cat:<category>:<gameId>)
 */
quizComposer.callbackQuery(/^quiz_cat:([a-z_]+):(.+)$/, async (ctx) => {
  const categoryKey = ctx.match[1];
  const gameId = ctx.match[2];

  const game = activeQuizGames.get(gameId);
  if (!game || game.status !== 'setup') {
    return ctx.answerCallbackQuery({ text: '⚠️ This quiz setup has expired.', show_alert: true });
  }

  // Authorization check: Only starter or group admins can pick category
  const isStarter = ctx.from.id === game.starterId;
  const isAdmin = await isGroupAdmin(ctx.api, game.chatId, ctx.from.id);

  if (!isStarter && !isAdmin) {
    return ctx.answerCallbackQuery({
      text: '⚠️ Only the quiz starter or chat admins can pick a category!',
      show_alert: true,
    });
  }

  game.category = categoryKey;
  game.status = 'loading';

  await ctx.answerCallbackQuery({ text: 'Starting match...' });

  const categoryName = CATEGORY_NAMES[categoryKey] || 'General';

  try {
    await ctx.api.editMessageText(
      game.chatId,
      game.messageId,
      `<blockquote><b>✦ QUIZ ARENA ✦</b>\nCategory: <b>${categoryName}</b>\nPreparing 3 questions... Get ready!</blockquote>`,
      {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        disable_web_page_preview: true,
      }
    );
  } catch (err) { }

  // Fetch 3 questions (passing chatId for recent question memory)
  game.questions = await fetchQuestionsForCategory(categoryKey, game.chatId);

  // Short pause before Round 1
  setTimeout(() => {
    runQuizMatch(game, ctx.api).catch((err) => {
      console.error('Error running quiz match:', err.message);
    });
  }, 2000);
});

/**
 * 3. Cancel Quiz Setup (quiz_cancel:<gameId>)
 */
quizComposer.callbackQuery(/^quiz_cancel:(.+)$/, async (ctx) => {
  const gameId = ctx.match[1];
  const game = activeQuizGames.get(gameId);

  if (!game) {
    return ctx.answerCallbackQuery({ text: '⚠️ Quiz setup not found.', show_alert: true });
  }

  const isStarter = ctx.from.id === game.starterId;
  const isAdmin = await isGroupAdmin(ctx.api, game.chatId, ctx.from.id);

  if (!isStarter && !isAdmin) {
    return ctx.answerCallbackQuery({
      text: '⚠️ Only the quiz starter or chat admins can cancel!',
      show_alert: true,
    });
  }

  activeQuizGames.delete(gameId);
  await ctx.answerCallbackQuery({ text: 'Quiz setup cancelled.' });

  try {
    await ctx.api.editMessageText(
      game.chatId,
      game.messageId,
      '<blockquote><b>✦ QUIZ ARENA ✦</b>\n🚫 Quiz cancelled by host.</blockquote>',
      {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        disable_web_page_preview: true,
      }
    );
  } catch (err) { }
});

/**
 * 4. Play Again Callback (quiz_again:<gameId>)
 */
quizComposer.callbackQuery(/^quiz_again:(.+)$/, async (ctx) => {
  await ctx.answerCallbackQuery();

  const starterName = ctx.from.first_name || ctx.from.username || 'Player';
  const newGameId = crypto.randomUUID().slice(0, 8);

  const setupText = renderSetupCard(starterName);
  const keyboard = buildSetupKeyboard(newGameId);

  let sentMessage;
  try {
    sentMessage = await ctx.reply(setupText, {
      reply_markup: keyboard,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  } catch (err) {
    return;
  }

  const game = {
    gameId: newGameId,
    chatId: String(ctx.chat.id),
    messageId: sentMessage.message_id,
    starterId: ctx.from.id,
    starterName,
    category: null,
    status: 'setup',
    questions: [],
    currentRound: 0,
    scores: new Map(),
  };

  activeQuizGames.set(newGameId, game);
});

/**
 * 5. Handle Native Poll Answers (bot.on('poll_answer'))
 */
quizComposer.on('poll_answer', async (ctx, next) => {
  const pollAnswer = ctx.pollAnswer;
  if (!pollAnswer || !pollAnswer.poll_id) return next();

  const mapping = pollToGameMap.get(String(pollAnswer.poll_id));
  if (!mapping) return next();

  const game = activeQuizGames.get(mapping.gameId);
  if (!game || game.status !== 'playing') return;

  const user = pollAnswer.user;
  if (!user || !user.id) return;

  const chosenOption = pollAnswer.option_ids?.[0];
  const isCorrect = chosenOption === mapping.correctIndex;

  const userId = user.id;
  const displayName = user.first_name || user.username || 'Player';
  const username = user.username || '';

  if (!game.scores.has(userId)) {
    game.scores.set(userId, {
      userId,
      name: displayName,
      username,
      correctCount: 0,
    });
  }

  if (isCorrect) {
    const record = game.scores.get(userId);
    record.correctCount += 1;
  }
});

/**
 * 6. Leaderboard View Toggle (quiz_lb:<group|world>:<chatId>)
 */
quizComposer.callbackQuery(/^quiz_lb:(group|world):(.+)$/, async (ctx) => {
  const viewMode = ctx.match[1];
  const targetChatId = ctx.match[2];

  await ctx.answerCallbackQuery();

  const { text, keyboard } = await renderQuizLeaderboardCard(targetChatId, viewMode);

  try {
    await ctx.editMessageText(text, {
      reply_markup: keyboard,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  } catch (err) { }
});

/**
 * 7. /quizleaderboard: View Quiz Arena Rankings
 */
quizComposer.command(['quizleaderboard', 'quizLeaderboard'], async (ctx) => {
  const chatId = ctx.chat?.id ? String(ctx.chat.id) : null;
  const isPrivate = ctx.chat?.type === 'private';
  const defaultView = isPrivate ? 'world' : 'group';

  const { text, keyboard } = await renderQuizLeaderboardCard(chatId, defaultView);

  await ctx.reply(text, {
    reply_markup: keyboard,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    disable_web_page_preview: true,
  });
});

