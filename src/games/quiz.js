import crypto from 'crypto';
import { Composer, InlineKeyboard } from 'grammy';
import {
  recordQuizResult,
  getQuizLeaderboard,
  addBits,
  deductBits,
  getUserEconomy,
  getRandomQuizQuestions,
  getSeenQuizFingerprints,
  markQuizFingerprintsSeen,
  clearSeenQuizFingerprints,
  updateQuizUserStats,
  getQuizUserStats,
} from '../db.js';
import {
  FLAG_BANK,
  GEOGRAPHY_BANK,
  SCIENCE_BANK,
  NATURE_BANK,
  MICROBIOLOGY_BANK,
  IMMUNOLOGY_BANK,
  ACCOUNTING_BANK,
  PSYCHOLOGY_BANK,
  WRITING_BANK,
  SPORTS_BANK,
  TECH_BANK,
  MATH_BANK,
  HUMAN_VALUES_BANK,
} from './data/quizBanks.js';

export const quizComposer = new Composer();

const DEV_FOOTER = 'dev: <a href="https://t.me/souldumpp">Soul</a>';

// ----------------- Standalone Category Definitions -----------------
// 18 standalone categories (clean 2x9 grid) under 🎲 Mixed
export const QUIZ_CATEGORIES = {
  geography:    { label: 'Geography', emoji: '🌍', opentdbId: 22 },
  flags:        { label: 'Flags', emoji: '🚩' },
  science:      { label: 'Science', emoji: '🔬', opentdbId: 17 },
  nature:       { label: 'Nature', emoji: '🌿' },
  history:      { label: 'History', emoji: '🏛️', opentdbId: 23 },
  books:        { label: 'Books', emoji: '📚', opentdbId: 10 },
  movies_tv:    { label: 'Movies & TV', emoji: '🎬' },
  music:        { label: 'Music', emoji: '🎵', opentdbId: 12 },
  general:      { label: 'General Knowledge', emoji: '💡', opentdbId: 9 },
  accounting:   { label: 'Accounting', emoji: '📊' },
  microbiology: { label: 'Microbiology', emoji: '🦠' },
  immunology:   { label: 'Immunology', emoji: '🛡️' },
  psychology:   { label: 'Psychology & Emotion', emoji: '🧠' },
  writing:      { label: 'Writing', emoji: '🪶' },
  sports:       { label: 'Sports', emoji: '⚽' },
  tech:         { label: 'Tech', emoji: '💻' },
  math:         { label: 'Math', emoji: '📐' },
  human_values: { label: 'Human Values', emoji: '🤝' },
  mixed:        { label: 'Mixed', emoji: '🎲' },
};

const CATEGORY_KEYS = Object.keys(QUIZ_CATEGORIES);

const DIFFICULTY_CONFIG = {
  easy:   { label: 'Easy', emoji: '🟢', basePoints: 10, winBits: 15, perQuestionBits: 3 },
  medium: { label: 'Medium', emoji: '🟡', basePoints: 15, winBits: 25, perQuestionBits: 5 },
  hard:   { label: 'Hard', emoji: '🔴', basePoints: 25, winBits: 40, perQuestionBits: 8 },
};

const SPEED_BONUS_PTS = 5;
const MATCH_WIN_BONUS_PTS = 25;
const CHALLENGE_LOBBY_TIMEOUT_MS = 2 * 60 * 1000; // 2 minutes

// ----------------- State Management -----------------
// activeQuizGames: gameId -> GameState
export const activeQuizGames = new Map();
// pollToGameMap: pollId -> { gameId, roundIndex, correctIndex, chatId, questionSentAt, fastestCorrectUserId }
export const pollToGameMap = new Map();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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

function escapeHtml(text) {
  if (!text) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function userLink(userId, name) {
  const safeName = escapeHtml(name || 'Player');
  if (!userId) return safeName;
  return `<a href="tg://user?id=${userId}">${safeName}</a>`;
}

function shuffle(array) {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

async function isGroupAdmin(api, chatId, userId) {
  if (!chatId || !userId) return false;
  try {
    const member = await api.getChatMember(chatId, userId);
    return member.status === 'creator' || member.status === 'administrator';
  } catch {
    return false;
  }
}

function resolveCategoryKey(input) {
  if (!input) return null;
  const norm = String(input).trim().toLowerCase();
  if (norm === 'movies' || norm === 'movie' || norm === 'film' || norm === 'tv' || norm === 'tvshows' || norm === 'shows') {
    return 'movies_tv';
  }
  if (norm === 'values' || norm === 'uhv' || norm === 'humanvalues') {
    return 'human_values';
  }
  if (QUIZ_CATEGORIES[norm]) return norm;
  for (const k of CATEGORY_KEYS) {
    if (k.includes(norm) || QUIZ_CATEGORIES[k].label.toLowerCase().includes(norm)) {
      return k;
    }
  }
  return null;
}

function questionFingerprint(q) {
  if (!q) return '';
  if (q.id) return `id:${q.id}`;
  return String(q.question || '').trim().toLowerCase().slice(0, 80);
}

async function filterAndRememberQuestions(chatId, categoryKey, difficulty, candidates, count) {
  const scopeKey = `${categoryKey}:${difficulty || 'medium'}`;

  // Deduplicate candidates within this pool so a single round never contains duplicates
  const seenInPool = new Set();
  const uniquePool = [];
  for (const q of candidates || []) {
    const fp = questionFingerprint(q);
    if (!fp || seenInPool.has(fp)) continue;
    seenInPool.add(fp);
    uniquePool.push(q);
  }

  if (uniquePool.length <= count) {
    const picked = shuffle(uniquePool);
    await markQuizFingerprintsSeen(chatId, scopeKey, picked.map(questionFingerprint));
    return picked;
  }

  let seenSet;
  try {
    seenSet = await getSeenQuizFingerprints(chatId, scopeKey);
  } catch {
    return shuffle(uniquePool).slice(0, count);
  }

  const unseen = uniquePool.filter((q) => !seenSet.has(questionFingerprint(q)));
  let picked = [];

  if (unseen.length >= count) {
    picked = shuffle(unseen).slice(0, count);
  } else {
    // Pool exhausted: take all remaining unseen first, reset scope, then fill remainder without duplicates
    picked = shuffle(unseen);
    const pickedFps = new Set(picked.map(questionFingerprint));
    await clearSeenQuizFingerprints(chatId, scopeKey);

    const refillPool = uniquePool.filter((q) => !pickedFps.has(questionFingerprint(q)));
    const needed = count - picked.length;
    picked = [...picked, ...shuffle(refillPool).slice(0, needed)];
  }

  await markQuizFingerprintsSeen(chatId, scopeKey, picked.map(questionFingerprint));
  return picked;
}

export function prepareQuestionForPoll(q, roundNumber = 1, totalRounds = 3) {
  if (!q || !Array.isArray(q.options) || q.options.length < 2) {
    return null;
  }

  const originalCorrectIndex =
    typeof q.correctIndex === 'number' && q.correctIndex >= 0 && q.correctIndex < q.options.length
      ? q.correctIndex
      : 0;

  const indexedOptions = q.options.map((opt, idx) => ({
    text: String(opt || '').trim(),
    isCorrect: idx === originalCorrectIndex,
  }));

  const shuffledIndexed = shuffle(indexedOptions);
  const newCorrectIndex = shuffledIndexed.findIndex((item) => item.isCorrect);

  const cleanOptions = shuffledIndexed.map((item) => {
    const t = item.text.replace(/\s+/g, ' ');
    return t.length > 95 ? t.slice(0, 92) + '...' : t;
  });

  const prefix = totalRounds > 1 ? `[Q${roundNumber}/${totalRounds}] ` : '';
  const maxQTextLen = 290 - prefix.length;
  let cleanQText = String(q.question || '').trim().replace(/\s+/g, ' ');
  if (cleanQText.length > maxQTextLen) {
    cleanQText = cleanQText.slice(0, maxQTextLen - 3) + '...';
  }
  const fullPollQuestion = `${prefix}${cleanQText}`;

  let cleanExplanation = q.explanation ? String(q.explanation).trim().replace(/\s+/g, ' ') : undefined;
  if (cleanExplanation && /^the correct answer is[:\s]/i.test(cleanExplanation)) {
    cleanExplanation = undefined;
  }
  if (cleanExplanation && cleanExplanation.length > 190) {
    cleanExplanation = cleanExplanation.slice(0, 187) + '...';
  }

  return {
    question: fullPollQuestion,
    options: cleanOptions,
    correctOptionId: newCorrectIndex >= 0 ? newCorrectIndex : 0,
    correctAnswerText: shuffledIndexed[newCorrectIndex >= 0 ? newCorrectIndex : 0]?.text || '',
    explanation: cleanExplanation || undefined,
  };
}

// ----------------- Question Fetcher -----------------

function buildFlagQuestions() {
  return FLAG_BANK.map((item) => {
    const options = shuffle([item.country, ...item.distractors]);
    return {
      difficulty: item.difficulty || 'medium',
      question: `Which country does this flag belong to? ${item.emoji}`,
      options,
      correctIndex: options.indexOf(item.country),
      explanation: `${item.emoji} belongs to ${item.country}. Capital: ${item.capital}.`,
    };
  });
}

async function fetchOpenTdbQuestions(categoryId, amount = 10, difficulty = null) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 6000);
  try {
    let url = `https://opentdb.com/api.php?amount=${amount}&category=${categoryId}&type=multiple`;
    if (difficulty && ['easy', 'medium', 'hard'].includes(difficulty)) {
      url += `&difficulty=${difficulty}`;
    }
    const response = await fetch(url, { signal: controller.signal });
    clearTimeout(timeoutId);
    if (!response.ok) return [];
    const data = await response.json();
    if (!Array.isArray(data.results) || data.results.length === 0) return [];

    return data.results.map((item) => {
      const rawQuestion = decodeHtmlEntities(item.question);
      const correct = decodeHtmlEntities(item.correct_answer);
      const incorrect = item.incorrect_answers.map(decodeHtmlEntities);
      const options = shuffle([correct, ...incorrect]);
      return {
        question: rawQuestion.length > 300 ? rawQuestion.slice(0, 297) + '...' : rawQuestion,
        options: options.map((opt) => (opt.length > 100 ? opt.slice(0, 97) + '...' : opt)),
        correctIndex: options.indexOf(correct),
        explanation: `The correct answer is ${correct}.`,
      };
    });
  } catch (err) {
    clearTimeout(timeoutId);
    console.warn(`[Quiz] OpenTDB fetch failed (cat ${categoryId}):`, err.message);
    return [];
  }
}

async function fetchQuestionsForCategory(categoryKey, chatId, count = 3, difficulty = 'medium') {
  const catMeta = QUIZ_CATEGORIES[categoryKey] || QUIZ_CATEGORIES.general;

  if (categoryKey === 'flags') {
    const allFlags = buildFlagQuestions();
    const byDiff = allFlags.filter((q) => q.difficulty === difficulty);
    const pool = byDiff.length >= count ? byDiff : allFlags;
    return filterAndRememberQuestions(chatId, 'flags', difficulty, pool, count);
  }

  if (categoryKey === 'nature') {
    const byDiff = NATURE_BANK.filter((q) => q.difficulty === difficulty);
    const pool = byDiff.length >= count ? byDiff : NATURE_BANK;
    return filterAndRememberQuestions(chatId, 'nature', difficulty, pool, count);
  }

  if (categoryKey === 'psychology') {
    const byDiff = PSYCHOLOGY_BANK.filter((q) => q.difficulty === difficulty);
    const pool = byDiff.length >= count ? byDiff : PSYCHOLOGY_BANK;
    return filterAndRememberQuestions(chatId, 'psychology', difficulty, pool, count);
  }

  if (categoryKey === 'writing') {
    const byDiff = WRITING_BANK.filter((q) => q.difficulty === difficulty);
    const pool = byDiff.length >= count ? byDiff : WRITING_BANK;
    return filterAndRememberQuestions(chatId, 'writing', difficulty, pool, count);
  }

  if (categoryKey === 'sports') {
    const byDiff = SPORTS_BANK.filter((q) => q.difficulty === difficulty);
    const pool = byDiff.length >= count ? byDiff : SPORTS_BANK;
    return filterAndRememberQuestions(chatId, 'sports', difficulty, pool, count);
  }

  if (categoryKey === 'tech') {
    const byDiff = TECH_BANK.filter((q) => q.difficulty === difficulty);
    const pool = byDiff.length >= count ? byDiff : TECH_BANK;
    return filterAndRememberQuestions(chatId, 'tech', difficulty, pool, count);
  }

  if (categoryKey === 'math') {
    const byDiff = MATH_BANK.filter((q) => q.difficulty === difficulty);
    const pool = byDiff.length >= count ? byDiff : MATH_BANK;
    return filterAndRememberQuestions(chatId, 'math', difficulty, pool, count);
  }

  if (categoryKey === 'human_values') {
    const byDiff = HUMAN_VALUES_BANK.filter((q) => q.difficulty === difficulty);
    const pool = byDiff.length >= count ? byDiff : HUMAN_VALUES_BANK;
    return filterAndRememberQuestions(chatId, 'human_values', difficulty, pool, count);
  }

  if (categoryKey === 'movies_tv') {
    const perSource = Math.max(Math.ceil(count / 2) + 2, 4);
    const [movieQs, tvQs] = await Promise.all([
      fetchOpenTdbQuestions(11, perSource, difficulty),
      fetchOpenTdbQuestions(14, perSource, difficulty),
    ]);
    let combined = [...movieQs, ...tvQs];
    if (combined.length < count) {
      const [movieAny, tvAny] = await Promise.all([
        fetchOpenTdbQuestions(11, perSource, null),
        fetchOpenTdbQuestions(14, perSource, null),
      ]);
      combined = [...combined, ...movieAny, ...tvAny];
    }
    if (combined.length >= count) {
      return filterAndRememberQuestions(chatId, 'movies_tv', difficulty, combined, count);
    }
  }

  if (categoryKey === 'accounting') {
    try {
      const dbQs = await getRandomQuizQuestions('accountancy', Math.max(count, 6), []);
      if (dbQs && dbQs.length >= count) {
        return filterAndRememberQuestions(chatId, 'accounting', difficulty, dbQs, count);
      }
    } catch {}
    const byDiff = ACCOUNTING_BANK.filter((q) => q.difficulty === difficulty);
    const pool = byDiff.length >= count ? byDiff : ACCOUNTING_BANK;
    return filterAndRememberQuestions(chatId, 'accounting', difficulty, pool, count);
  }

  if (categoryKey === 'microbiology') {
    try {
      const dbQs = await getRandomQuizQuestions('micro_immuno', 60, []);
      const filtered = (dbQs || []).filter((q) =>
        !/immunoglob|IgG|IgA|IgM|IgE|MHC|T cell|B cell|complement|hypersens|cytokine|antibody|lymphocyte|neutrophil|macrophage/i.test(q.question)
      );
      if (filtered.length >= count) {
        return filterAndRememberQuestions(chatId, 'microbiology', difficulty, filtered, count);
      }
    } catch {}
    const byDiff = MICROBIOLOGY_BANK.filter((q) => q.difficulty === difficulty);
    const pool = byDiff.length >= count ? byDiff : MICROBIOLOGY_BANK;
    return filterAndRememberQuestions(chatId, 'microbiology', difficulty, pool, count);
  }

  if (categoryKey === 'immunology') {
    try {
      const dbQs = await getRandomQuizQuestions('micro_immuno', 60, []);
      const filtered = (dbQs || []).filter((q) =>
        /immunoglob|IgG|IgA|IgM|IgE|MHC|T cell|B cell|complement|hypersens|cytokine|antibody|lymphocyte|neutrophil|macrophage/i.test(q.question)
      );
      if (filtered.length >= count) {
        return filterAndRememberQuestions(chatId, 'immunology', difficulty, filtered, count);
      }
    } catch {}
    const byDiff = IMMUNOLOGY_BANK.filter((q) => q.difficulty === difficulty);
    const pool = byDiff.length >= count ? byDiff : IMMUNOLOGY_BANK;
    return filterAndRememberQuestions(chatId, 'immunology', difficulty, pool, count);
  }

  if (categoryKey === 'mixed') {
    const pool = [
      ...buildFlagQuestions().slice(0, 6),
      ...GEOGRAPHY_BANK.slice(0, 6),
      ...SCIENCE_BANK.slice(0, 6),
      ...NATURE_BANK.slice(0, 6),
      ...MICROBIOLOGY_BANK.slice(0, 4),
      ...IMMUNOLOGY_BANK.slice(0, 4),
      ...ACCOUNTING_BANK.slice(0, 4),
      ...PSYCHOLOGY_BANK.slice(0, 5),
      ...WRITING_BANK.slice(0, 5),
      ...SPORTS_BANK.slice(0, 5),
      ...TECH_BANK.slice(0, 5),
      ...MATH_BANK.slice(0, 5),
      ...HUMAN_VALUES_BANK.slice(0, 5),
    ];
    const apiQs = await fetchOpenTdbQuestions(9, Math.min(count, 6), difficulty);
    return filterAndRememberQuestions(chatId, 'mixed', difficulty, [...apiQs, ...pool], count);
  }

  if (catMeta.opentdbId) {
    let apiQs = await fetchOpenTdbQuestions(catMeta.opentdbId, Math.max(count + 2, 6), difficulty);
    if (apiQs.length < count) {
      // Retry without difficulty filter if OpenTDB pool is small
      apiQs = await fetchOpenTdbQuestions(catMeta.opentdbId, Math.max(count + 2, 6), null);
    }
    if (apiQs.length >= count) {
      return filterAndRememberQuestions(chatId, categoryKey, difficulty, apiQs, count);
    }
  }

  // Reliable local fallbacks per standalone category; return null if live API is unavailable
  if (categoryKey === 'geography') {
    const byDiff = GEOGRAPHY_BANK.filter((q) => q.difficulty === difficulty);
    const pool = byDiff.length >= count ? byDiff : GEOGRAPHY_BANK;
    return filterAndRememberQuestions(chatId, 'geography', difficulty, pool, count);
  }
  if (categoryKey === 'science') {
    const byDiff = SCIENCE_BANK.filter((q) => q.difficulty === difficulty);
    const pool = byDiff.length >= count ? byDiff : SCIENCE_BANK;
    return filterAndRememberQuestions(chatId, 'science', difficulty, pool, count);
  }
  return null;
}

function cleanupGamePolls(game) {
  if (!game || !game.pollIds) return;
  for (const pid of game.pollIds) {
    pollToGameMap.delete(String(pid));
  }
  game.pollIds.clear();
}

async function handleUnavailableQuestions(game, api) {
  const catMeta = QUIZ_CATEGORIES[game.category] || { label: game.category };
  game.status = 'cancelled';
  activeQuizGames.delete(game.gameId);
  cleanupGamePolls(game);

  if (game.isChallenge) {
    await refundChallengePool(game);
    const msg = `⚠️ The live trivia API is temporarily unavailable for <b>${catMeta.label}</b>.\nYour Challenge has been cancelled and all joined players were refunded <b>${game.entryFee} ⌬</b>.\nTry a local category instead: <b>Tech</b>, <b>Sports</b>, <b>Writing</b>, <b>Psychology</b>, or <b>Mixed</b>.`;
    await api.sendMessage(game.chatId, msg, { parse_mode: 'HTML' }).catch(() => {});
    return;
  }

  const msg = `⚠️ The live trivia API is temporarily unavailable for <b>${catMeta.label}</b>.\nPlease try a local category instead: <b>Tech</b>, <b>Sports</b>, <b>Writing</b>, <b>Psychology</b>, or <b>Mixed</b>.`;
  await api.sendMessage(game.chatId, msg, { parse_mode: 'HTML' }).catch(() => {});
}

// ----------------- UI Renderers -----------------

function renderSetupCard(starterName) {
  return [
    '<blockquote>',
    '<b>✦ KAEL QUIZ ARENA ✦</b>',
    `Starter: ${escapeHtml(starterName)}`,
    'Pick a category (5 questions):',
    '</blockquote>',
  ].join('\n');
}

function buildCategoryKeyboard(gameId, actionPrefix = 'quiz_cat', cancelPrefix = 'quiz_cancel') {
  const kb = new InlineKeyboard();
  const mixedMeta = QUIZ_CATEGORIES.mixed;
  kb.text(`${mixedMeta.emoji} ${mixedMeta.label}`, `${actionPrefix}:mixed:${gameId}`).row();

  const standaloneKeys = CATEGORY_KEYS.filter((k) => k !== 'mixed');
  standaloneKeys.forEach((key, idx) => {
    const meta = QUIZ_CATEGORIES[key];
    kb.text(`${meta.emoji} ${meta.label}`, `${actionPrefix}:${key}:${gameId}`);
    if ((idx + 1) % 2 === 0) kb.row();
  });
  if (standaloneKeys.length % 2 !== 0) kb.row();
  kb.text('❌ Cancel', `${cancelPrefix}:${gameId}`);
  return kb;
}

function buildChallengeModeKeyboard(categoryKey, gameId) {
  return new InlineKeyboard()
    .text('🟢 Easy', `qc_mode:${categoryKey}:easy:${gameId}`)
    .text('🟡 Medium', `qc_mode:${categoryKey}:medium:${gameId}`)
    .text('🔴 Hard', `qc_mode:${categoryKey}:hard:${gameId}`)
    .row()
    .text('⚡ Blitz (5 Qs)', `qc_mode:${categoryKey}:blitz:${gameId}`)
    .row()
    .text('⬅️ Back to Topics', `qc_topics:${gameId}`)
    .text('❌ Cancel', `qc_cancel:${gameId}`);
}

function buildChallengeLobbyKeyboard(game) {
  return new InlineKeyboard()
    .text(`🎟 Join (${game.entryFee} ⌬)`, `qc_join:${game.gameId}`)
    .row()
    .text('▶️ Start Now', `qc_start:${game.gameId}`)
    .text('❌ Cancel', `qc_cancel:${game.gameId}`);
}

function renderChallengeLobbyCard(game) {
  const catMeta = QUIZ_CATEGORIES[game.category] || QUIZ_CATEGORIES.mixed;
  const modeLabel = game.isBlitz
    ? '⚡ Blitz (5 Qs)'
    : `${(DIFFICULTY_CONFIG[game.difficulty] || DIFFICULTY_CONFIG.medium).emoji} ${(DIFFICULTY_CONFIG[game.difficulty] || DIFFICULTY_CONFIG.medium).label} (5 Qs)`;
  const playerLines = game.participants
    .map((p, idx) => `${idx + 1}. ${userLink(p.userId, p.name)}`)
    .join('\n');

  return [
    '<blockquote>',
    '<b>✦ QUIZ CHALLENGE LOBBY ✦</b>',
    `Topic: <b>${catMeta.emoji} ${catMeta.label}</b>`,
    `Mode: <b>${modeLabel}</b>`,
    `Entry Fee: <b>${game.entryFee} ⌬</b>`,
    `Prize Pot: <b>${game.pot} ⌬</b>`,
    '',
    `<b>Players (${game.participants.length}):</b>`,
    playerLines,
    '',
    '<i>Auto-starts in 2 minutes if 2+ players join (otherwise auto-refunded).</i>',
    '</blockquote>',
  ].join('\n');
}

async function refundChallengePool(game) {
  if (!game || !Array.isArray(game.participants) || game.refunded) return;
  game.refunded = true;
  if (game.lobbyTimer) {
    clearTimeout(game.lobbyTimer);
    game.lobbyTimer = null;
  }
  const tasks = game.participants.map((p) =>
    addBits(p.userId, p.username, p.name, game.entryFee).catch((err) => {
      console.error(`[QuizChallenge] Refund failed for ${p.userId}:`, err.message);
    })
  );
  await Promise.all(tasks);
}

async function startChallengeMatch(game, api) {
  if (!game || game.status !== 'lobby') return;
  if (game.lobbyTimer) {
    clearTimeout(game.lobbyTimer);
    game.lobbyTimer = null;
  }

  game.status = 'loading';
  game.currentRound = 0;
  game.currentRoundAnswered = new Set();
  game.currentRoundCorrect = new Set();

  // Pre-seed scoreboard with joined participants so even 0-pt players appear cleanly
  for (const p of game.participants) {
    if (!game.scores.has(p.userId)) {
      game.scores.set(p.userId, {
        userId: p.userId,
        name: p.name,
        username: p.username || '',
        answeredCount: 0,
        correctCount: 0,
        points: 0,
        bitsEarned: 0,
        currentStreak: 0,
        bestStreak: 0,
      });
    }
  }

  const catMeta = QUIZ_CATEGORIES[game.category] || QUIZ_CATEGORIES.mixed;
  const modeLabel = game.isBlitz
    ? '⚡ Blitz (5 Qs)'
    : `${(DIFFICULTY_CONFIG[game.difficulty] || DIFFICULTY_CONFIG.medium).emoji} ${(DIFFICULTY_CONFIG[game.difficulty] || DIFFICULTY_CONFIG.medium).label} (5 Qs)`;

  if (game.messageId) {
    await api
      .editMessageText(
        game.chatId,
        game.messageId,
        `<blockquote><b>✦ QUIZ CHALLENGE STARTING! ✦</b>\nTopic: <b>${catMeta.emoji} ${catMeta.label}</b> • ${modeLabel}\nPrize Pot: <b>${game.pot} ⌬</b>\nPlayers: <b>${game.participants.length}</b>\nPreparing 5 questions...</blockquote>`,
        { parse_mode: 'HTML' }
      )
      .catch(() => {});
  }

  game.questions = await fetchQuestionsForCategory(game.category, game.chatId, 5, game.difficulty);
  if (!game.questions || game.questions.length === 0) {
    await handleUnavailableQuestions(game, api);
    return;
  }
  if (game.status !== 'loading') {
    await refundChallengePool(game);
    cleanupGamePolls(game);
    return;
  }
  runQuizMatch(game, api).catch(async (err) => {
    console.error('Error running challenge quiz match:', err.message);
    cleanupGamePolls(game);
    activeQuizGames.delete(game.gameId);
  });
}

function buildDifficultyKeyboard(categoryKey, gameId) {
  return new InlineKeyboard()
    .text('🟢 Easy', `quiz_diff:${categoryKey}:easy:${gameId}`)
    .text('🟡 Medium', `quiz_diff:${categoryKey}:medium:${gameId}`)
    .text('🔴 Hard', `quiz_diff:${categoryKey}:hard:${gameId}`)
    .row()
    .text('⬅️ Back to Topics', `quiz_topics:${gameId}`);
}

function buildLeaderboardKeyboard(chatId, activeView = 'group') {
  const isGroup = activeView === 'group';
  const targetId = chatId || 'global';
  return new InlineKeyboard()
    .text(isGroup ? '• 👥 Group •' : '👥 Group', `quiz_lb:group:${targetId}`)
    .text(!isGroup ? '• 🌍 World •' : '🌍 World', `quiz_lb:world:${targetId}`);
}

function findActiveChatGame(chatId) {
  const idStr = String(chatId);
  for (const g of activeQuizGames.values()) {
    if (
      String(g.chatId) === idStr &&
      (g.status === 'setup' || g.status === 'lobby' || g.status === 'playing' || g.status === 'loading')
    ) {
      return g;
    }
  }
  return null;
}

// ----------------- Core Match Runner -----------------

async function runQuizMatch(game, api) {
  game.status = 'playing';
  const totalQuestions = game.questions.length;
  const openPeriod = 15;

  for (let roundIndex = 0; roundIndex < totalQuestions; roundIndex++) {
    if (game.status !== 'playing') break;

    const roundNumber = roundIndex + 1;
    let rawQ = game.questions[roundIndex];
    game.currentRound = roundNumber;
    game.currentRoundAnswered = new Set();

    let pollPayload = prepareQuestionForPoll(rawQ, roundNumber, totalQuestions);
    if (!pollPayload) {
      rawQ = SCIENCE_BANK[roundIndex % SCIENCE_BANK.length];
      pollPayload = prepareQuestionForPoll(rawQ, roundNumber, totalQuestions);
    }

    let pollMsg = null;
    try {
      pollMsg = await api.sendPoll(game.chatId, pollPayload.question, pollPayload.options, {
        type: 'quiz',
        is_anonymous: false,
        correct_option_id: pollPayload.correctOptionId,
        open_period: openPeriod,
        explanation: pollPayload.explanation || undefined,
      });
    } catch (err) {
      console.error(`[Quiz] Failed to send Q${roundNumber}:`, err.message);
      const backupPayload = prepareQuestionForPoll(SCIENCE_BANK[roundIndex % SCIENCE_BANK.length], roundNumber, totalQuestions);
      try {
        pollMsg = await api.sendPoll(game.chatId, backupPayload.question, backupPayload.options, {
          type: 'quiz',
          is_anonymous: false,
          correct_option_id: backupPayload.correctOptionId,
          open_period: openPeriod,
        });
        pollPayload = backupPayload;
      } catch (retryErr) {
        console.error(`[Quiz Fatal] Backup Q${roundNumber} failed:`, retryErr.message);
      }
    }

    const pollId = pollMsg?.poll?.id;
    if (pollId && pollPayload) {
      if (!game.pollIds) game.pollIds = new Set();
      game.pollIds.add(String(pollId));
      pollToGameMap.set(String(pollId), {
        gameId: game.gameId,
        roundIndex,
        correctIndex: pollPayload.correctOptionId,
        chatId: game.chatId,
        questionSentAt: Date.now(),
        fastestCorrectUserId: null,
      });
    }

    // Wait for poll timer + 2s grace window
    await sleep((openPeriod + 2) * 1000);
    if (game.status !== 'playing') break;

    // Reset streaks for any player who didn't answer this round correctly
    for (const [uid, rec] of game.scores.entries()) {
      if (!game.currentRoundCorrect?.has(uid)) {
        rec.currentStreak = 0;
      }
    }
    game.currentRoundCorrect = new Set();

    if (roundIndex < totalQuestions - 1) {
      if (game.isBlitz && game.scores.size > 0) {
        const sorted = Array.from(game.scores.values()).sort((a, b) => b.points - a.points || b.correctCount - a.correctCount);
        const topLines = sorted.slice(0, 5).map((p, i) => `${i + 1}. ${escapeHtml(p.name)} — <b>${p.points} pts</b>`);
        await api
          .sendMessage(game.chatId, ['<b>Live Blitz Scoreboard:</b>', ...topLines].join('\n'), { parse_mode: 'HTML' })
          .catch(() => {});
      }
      await sleep(1500);
    }
  }

  if (game.status === 'playing') {
    await finalizeQuizMatch(game, api);
  }
}

async function finalizeQuizMatch(game, api) {
  if (game.status === 'completed' || game.status === 'cancelled') return;
  game.status = 'completed';
  activeQuizGames.delete(game.gameId);
  cleanupGamePolls(game);

  const players = Array.from(game.scores.values()).sort(
    (a, b) => b.points - a.points || b.correctCount - a.correctCount
  );

  const totalQuestions = game.questions.length || 1;
  const maxPoints = players.length > 0 ? players[0].points : 0;
  const diffMeta = DIFFICULTY_CONFIG[game.difficulty] || DIFFICULTY_CONFIG.medium;

  const preparedStats = players.map((p) => {
    const isWinner = p.points > 0 && p.points === maxPoints;
    const finalPoints = p.points + (isWinner ? MATCH_WIN_BONUS_PTS : 0);
    if (isWinner) p.points = finalPoints;
    return {
      userId: p.userId,
      username: p.username || '',
      fullName: p.name || 'Anonymous',
      answeredCount: p.answeredCount || 0,
      correctCount: p.correctCount || 0,
      bestStreak: p.bestStreak || 0,
      points: finalPoints,
      isWinner,
    };
  });

  try {
    await Promise.all([
      recordQuizResult(game.chatId, preparedStats),
      updateQuizUserStats(preparedStats, game.category),
    ]);
  } catch (err) {
    console.error('Failed to save Quiz results to Turso:', err.message);
  }

  // Balanced Bits (⌬) rewards: podium bonus (or challenge pot) added on top of per-question Bits
  const uniqueScores = [...new Set(players.map((p) => p.points).filter((s) => s > 0))];
  const podiumBonusMap = new Map();

  if (game.isChallenge && game.pot > 0) {
    // Award full challenge pot to winner(s) (split evenly on a tie; remainder to first tied winner)
    const winners =
      uniqueScores.length > 0
        ? players.filter((pl) => pl.points === uniqueScores[0])
        : players;
    if (winners.length > 0) {
      const share = Math.floor(game.pot / winners.length);
      const remainder = game.pot - share * winners.length;
      winners.forEach((p, idx) => {
        const payout = share + (idx === 0 ? remainder : 0);
        if (payout > 0) {
          podiumBonusMap.set(p.userId, payout);
          addBits(p.userId, p.username, p.name, payout).catch(() => {});
        }
      });
    }
  } else {
    const firstReward = game.isBlitz ? 50 : diffMeta.winBits;
    if (uniqueScores.length > 0) {
      for (const p of players.filter((pl) => pl.points === uniqueScores[0])) {
        podiumBonusMap.set(p.userId, firstReward);
        addBits(p.userId, p.username, p.name, firstReward).catch(() => {});
      }
    }
    if (game.isBlitz && players.length >= 2 && uniqueScores.length >= 2) {
      for (const p of players.filter((pl) => pl.points === uniqueScores[1])) {
        podiumBonusMap.set(p.userId, 20);
        addBits(p.userId, p.username, p.name, 20).catch(() => {});
      }
    }
  }

  const catMeta = QUIZ_CATEGORIES[game.category] || QUIZ_CATEGORIES.general;
  const medals = ['🥇', '🥈', '🥉'];

  const scoreLines =
    players.length === 0
      ? '• <i>No answers were submitted during this match.</i>'
      : players
          .map((p, idx) => {
            const medal = medals[idx] || '•';
            const streakTag = p.bestStreak >= 2 ? ` 🔥${p.bestStreak}x` : '';
            const qBits = Number(p.bitsEarned || 0);
            const bonusBits = Number(podiumBonusMap.get(p.userId) || 0);
            const totalBits = qBits + bonusBits;
            let bitsTag = '';
            if (totalBits > 0) {
              if (qBits > 0 && bonusBits > 0) {
                const label = game.isChallenge ? 'pot' : 'win';
                bitsTag = ` (+${totalBits} ⌬: ${qBits} Q + ${bonusBits} ${label})`;
              } else {
                bitsTag = ` (+${totalBits} ⌬)`;
              }
            }
            return `${medal} <b>${userLink(p.userId, p.name)}</b> — <b>${p.points} pts</b> (${p.correctCount}/${totalQuestions}${streakTag})${bitsTag}`;
          })
          .join('\n');

  const title = game.isChallenge
    ? '💰 <b>✦ QUIZ CHALLENGE RESULTS ✦</b>'
    : game.isBlitz
      ? '⚡ <b>✦ QUIZ BLITZ PODIUM ✦</b>'
      : '🏆 <b>✦ QUIZ ARENA RESULTS ✦</b>';
  const resultsCard = [
    '<blockquote>',
    title,
    `Category: ${catMeta.emoji} ${catMeta.label} • ${diffMeta.emoji} ${diffMeta.label}`,
    game.isChallenge ? `Questions: ${totalQuestions} • Prize Pot: <b>${game.pot} ⌬</b>` : `Questions: ${totalQuestions}`,
    '',
    scoreLines,
    '</blockquote>',
    '',
    DEV_FOOTER,
  ].join('\n');

  const keyboard = new InlineKeyboard()
    .text(
      game.isBlitz ? '⚡ Play Blitz Again' : '🔁 Play Again (5 Qs)',
      game.isBlitz ? `quiz_blitz_again:${game.category}:${totalQuestions}` : `quiz_next:${game.category}:${game.difficulty}`
    )
    .text('🏆 Leaderboard', `quiz_lb_open:${game.chatId}`);

  await api
    .sendMessage(game.chatId, resultsCard, {
      reply_markup: keyboard,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    })
    .catch((err) => console.error('Failed to post Quiz results:', err.message));
}

async function renderQuizLeaderboardCard(chatId, viewMode = 'group') {
  const isGroup = viewMode === 'group' && chatId && chatId !== 'global' && String(chatId).startsWith('-');
  const rows = await getQuizLeaderboard(10, isGroup ? chatId : null);

  const scopeLabel = isGroup ? 'GROUP' : 'GLOBAL';
  const keyboard = buildLeaderboardKeyboard(chatId, isGroup ? 'group' : 'world');

  if (!rows || rows.length === 0) {
    const emptyText = [
      `✦ <b>QUIZ LEADERBOARD — ${scopeLabel}</b>`,
      `<blockquote>No quiz stats recorded in this ${isGroup ? 'group' : 'board'} yet. Start a match with /quiz!</blockquote>`,
      '',
      DEV_FOOTER,
    ].join('\n');
    return { text: emptyText, keyboard };
  }

  const medals = ['🥇', '🥈', '🥉'];
  const lines = rows.map((row, idx) => {
    const rankPrefix = medals[idx] || `${idx + 1}.`;
    const name = row.full_name || (row.username ? `@${row.username}` : 'Player');
    const pts = Number(row.points || 0).toLocaleString('en-US');
    const winWord = row.wins === 1 ? 'Win' : 'Wins';
    return `${rankPrefix} ${userLink(row.user_id, name)} — <b>${pts} pts</b> (${row.wins} ${winWord})`;
  });

  const card = [
    `✦ <b>QUIZ LEADERBOARD — ${scopeLabel}</b>`,
    '<blockquote>Top 10 Trivia Masters.</blockquote>',
    '',
    `<blockquote>${lines.join('\n')}</blockquote>`,
    '',
    DEV_FOOTER,
  ].join('\n');

  return { text: card, keyboard };
}

async function launchMatch(api, chatId, starterId, starterName, categoryKey, difficulty, count = 3, isBlitz = false) {
  const gameId = crypto.randomUUID().slice(0, 8);
  const game = {
    gameId,
    chatId: String(chatId),
    starterId,
    starterName,
    category: categoryKey,
    difficulty: DIFFICULTY_CONFIG[difficulty] ? difficulty : 'medium',
    isBlitz,
    status: 'loading',
    questions: [],
    currentRound: 0,
    currentRoundAnswered: new Set(),
    currentRoundCorrect: new Set(),
    scores: new Map(),
  };

  activeQuizGames.set(gameId, game);
  game.questions = await fetchQuestionsForCategory(categoryKey, String(chatId), count, game.difficulty);

  if (!game.questions || game.questions.length === 0) {
    await handleUnavailableQuestions(game, api);
    return;
  }
  if (game.status !== 'loading') {
    cleanupGamePolls(game);
    return;
  }
  runQuizMatch(game, api).catch((err) => {
    console.error('Error running quiz match:', err.message);
    cleanupGamePolls(game);
    activeQuizGames.delete(gameId);
  });
}

// ----------------- Command Handlers -----------------

// 1. /quiz [topic] [difficulty]
quizComposer.command('quiz', async (ctx) => {
  const chatId = ctx.chat.id;
  if (findActiveChatGame(chatId)) {
    return ctx.reply('⚠️ A Quiz session is already running here! Use /quizend to stop it.');
  }

  const rawArgs = (ctx.match || '').trim();
  const starterId = ctx.from?.id;
  const starterName = ctx.from?.first_name || ctx.from?.username || 'Player';

  if (rawArgs) {
    const parts = rawArgs.split(/\s+/);
    const catKey = resolveCategoryKey(parts[0]);
    const diffKey = parts[1] && DIFFICULTY_CONFIG[parts[1].toLowerCase()] ? parts[1].toLowerCase() : null;

    if (catKey && diffKey) {
      const catMeta = QUIZ_CATEGORIES[catKey];
      const diffMeta = DIFFICULTY_CONFIG[diffKey];
      await ctx.reply(`Starting <b>${catMeta.emoji} ${catMeta.label}</b> (${diffMeta.emoji} ${diffMeta.label})...`, {
        parse_mode: 'HTML',
      });
      return launchMatch(ctx.api, chatId, starterId, starterName, catKey, diffKey, 5, false);
    }

    if (catKey) {
      const gameId = crypto.randomUUID().slice(0, 8);
      const catMeta = QUIZ_CATEGORIES[catKey];
      const sent = await ctx.reply(
        `<b>${catMeta.emoji} ${catMeta.label}</b> — Choose difficulty:`,
        { parse_mode: 'HTML', reply_markup: buildDifficultyKeyboard(catKey, gameId) }
      );
      activeQuizGames.set(gameId, {
        gameId,
        chatId: String(chatId),
        messageId: sent.message_id,
        starterId,
        starterName,
        category: catKey,
        status: 'setup',
        scores: new Map(),
      });
      return;
    }
  }

  const gameId = crypto.randomUUID().slice(0, 8);
  const sent = await ctx.reply(renderSetupCard(starterName), {
    reply_markup: buildCategoryKeyboard(gameId),
    parse_mode: 'HTML',
  });

  activeQuizGames.set(gameId, {
    gameId,
    chatId: String(chatId),
    messageId: sent.message_id,
    starterId,
    starterName,
    category: null,
    status: 'setup',
    scores: new Map(),
  });
});

// 2. /quizblitz [count] [topic]
quizComposer.command('quizblitz', async (ctx) => {
  const chatId = ctx.chat.id;
  if (findActiveChatGame(chatId)) {
    return ctx.reply('⚠️ A Quiz session is already running here! Use /quizend to stop it.');
  }

  const parts = (ctx.match || '').trim().split(/\s+/).filter(Boolean);
  let count = 5;
  let catKey = 'mixed';

  for (const p of parts) {
    if (/^\d+$/.test(p)) {
      count = Math.max(1, Math.min(10, parseInt(p, 10)));
    } else {
      const resolved = resolveCategoryKey(p);
      if (resolved) catKey = resolved;
    }
  }

  const catMeta = QUIZ_CATEGORIES[catKey];
  await ctx.reply(
    `⚡ <b>Quiz Blitz Started!</b>\n${count} rapid-fire questions (${catMeta.emoji} ${catMeta.label} • 15s each). Get ready!`,
    { parse_mode: 'HTML' }
  );

  await launchMatch(
    ctx.api,
    chatId,
    ctx.from?.id,
    ctx.from?.first_name || ctx.from?.username || 'Player',
    catKey,
    'medium',
    count,
    true
  );
});

// 3. /quizend
quizComposer.command('quizend', async (ctx) => {
  const game = findActiveChatGame(ctx.chat.id);
  if (!game) {
    return ctx.reply('No active Quiz session in this chat.');
  }

  const isPrivate = ctx.chat?.type === 'private';
  const isStarter = ctx.from?.id === game.starterId;
  if (!isPrivate && !isStarter) {
    const admin = await isGroupAdmin(ctx.api, game.chatId, ctx.from?.id);
    if (!admin) {
      return ctx.reply('Only the quiz host or group admins can end the active round.');
    }
  }

  const needsRefund = game.isChallenge && (game.status === 'setup' || game.status === 'lobby' || game.status === 'loading');
  if (game.lobbyTimer) {
    clearTimeout(game.lobbyTimer);
    game.lobbyTimer = null;
  }
  game.status = 'cancelled';
  activeQuizGames.delete(game.gameId);
  cleanupGamePolls(game);

  if (needsRefund) {
    await refundChallengePool(game);
    return ctx.reply(`🛑 Quiz Challenge cancelled. All joined players were refunded <b>${game.entryFee} ⌬</b>.`, {
      parse_mode: 'HTML',
    });
  }
  await ctx.reply('🛑 Quiz session ended.');
});

// 3b. /quizchallenge <amount>
quizComposer.command('quizchallenge', async (ctx) => {
  if (ctx.chat?.type === 'private') {
    return ctx.reply('Sorry, /quizchallenge pools can only be started in group chats.');
  }

  const chatId = ctx.chat.id;
  if (findActiveChatGame(chatId)) {
    return ctx.reply('⚠️ A Quiz session is already running here! Use /quizend to stop it.');
  }

  const rawArg = (ctx.match || '').trim().split(/\s+/)[0];
  if (!rawArg || !/^\d+$/.test(rawArg)) {
    return ctx.reply('Usage: <code>/quizchallenge &lt;amount&gt;</code> (positive integer Bits entry fee)', {
      parse_mode: 'HTML',
    });
  }

  const amount = parseInt(rawArg, 10);
  if (!Number.isFinite(amount) || amount < 1) {
    return ctx.reply('Entry fee must be at least <b>1 ⌬</b>.', { parse_mode: 'HTML' });
  }

  const hostId = ctx.from?.id;
  const hostName = ctx.from?.first_name || ctx.from?.username || 'Player';
  const hostUsername = ctx.from?.username || '';

  const econ = await getUserEconomy(hostId);
  if (econ.bits < amount) {
    return ctx.reply(
      `❌ You need <b>${amount} ⌬</b> to start this challenge (your balance: <b>${econ.bits} ⌬</b>).`,
      { parse_mode: 'HTML' }
    );
  }

  const deducted = await deductBits(hostId, amount);
  if (!deducted) {
    return ctx.reply('❌ Could not lock your entry fee (insufficient balance). Please try again.');
  }

  const gameId = crypto.randomUUID().slice(0, 8);
  const setupText = [
    '<blockquote>',
    '<b>✦ QUIZ CHALLENGE SETUP ✦</b>',
    `Host: ${userLink(hostId, hostName)}`,
    `Entry Fee: <b>${amount} ⌬</b> (locked)`,
    '',
    'Choose a topic below:',
    '</blockquote>',
  ].join('\n');

  const sent = await ctx.reply(setupText, {
    parse_mode: 'HTML',
    reply_markup: buildCategoryKeyboard(gameId, 'qc_cat', 'qc_cancel'),
  });

  activeQuizGames.set(gameId, {
    gameId,
    chatId: String(chatId),
    messageId: sent.message_id,
    starterId: hostId,
    starterName: hostName,
    category: null,
    difficulty: 'medium',
    isBlitz: false,
    isChallenge: true,
    entryFee: amount,
    pot: amount,
    participants: [{ userId: hostId, username: hostUsername, name: hostName }],
    lobbyTimer: null,
    refunded: false,
    status: 'setup',
    scores: new Map(),
  });
});

// 4. /quizstats
quizComposer.command('quizstats', async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;

  const stats = await getQuizUserStats(userId);
  if (!stats || stats.total_answered === 0) {
    return ctx.reply('No quiz stats yet! Play a round with /quiz or /quizblitz.');
  }

  const accuracy = ((stats.correct_answers / stats.total_answered) * 100).toFixed(1);

  let strongestLabel = '—';
  let bestRatio = -1;
  let bestCorrect = -1;
  for (const [cat, cData] of Object.entries(stats.categoryStats || {})) {
    const ans = Number(cData.answered || 0);
    const cor = Number(cData.correct || 0);
    if (ans < 1) continue;
    const ratio = cor / ans;
    if (ratio > bestRatio || (ratio === bestRatio && cor > bestCorrect)) {
      bestRatio = ratio;
      bestCorrect = cor;
      const meta = QUIZ_CATEGORIES[cat];
      strongestLabel = meta ? `${meta.emoji} ${meta.label} (${(ratio * 100).toFixed(0)}%)` : cat;
    }
  }

  const text = [
    `<b>📊 Quiz Stats — ${escapeHtml(ctx.from.first_name || 'Player')}</b>`,
    '─────────────────────────────',
    `<b>Accuracy:</b> ${accuracy}% (${stats.correct_answers}/${stats.total_answered})`,
    `<b>Best Streak:</b> ${stats.best_streak}x`,
    `<b>Total Wins:</b> ${stats.games_won}`,
    `<b>Strongest Category:</b> ${strongestLabel}`,
  ].join('\n');

  await ctx.reply(text, { parse_mode: 'HTML' });
});

// 5. /quizlb
quizComposer.command('quizlb', async (ctx) => {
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

// ----------------- Callback Handlers -----------------

// Step 1 -> Step 2: Category picked -> show Difficulty picker
quizComposer.callbackQuery(/^quiz_cat:([a-z_]+):(.+)$/, async (ctx) => {
  const categoryKey = ctx.match[1];
  const gameId = ctx.match[2];
  const game = activeQuizGames.get(gameId);

  if (!game || game.status !== 'setup') {
    return ctx.answerCallbackQuery({ text: '⚠️ This quiz setup has expired.', show_alert: true });
  }

  const isPrivate = ctx.chat?.type === 'private';
  const isStarter = ctx.from.id === game.starterId;
  if (!isPrivate && !isStarter && !(await isGroupAdmin(ctx.api, game.chatId, ctx.from.id))) {
    return ctx.answerCallbackQuery({ text: '⚠️ Only the host or admins can choose!', show_alert: true });
  }

  const meta = QUIZ_CATEGORIES[categoryKey] || QUIZ_CATEGORIES.general;
  await ctx.answerCallbackQuery();
  await ctx
    .editMessageText(`<b>${meta.emoji} ${meta.label}</b> — Choose difficulty:`, {
      parse_mode: 'HTML',
      reply_markup: buildDifficultyKeyboard(categoryKey, gameId),
    })
    .catch(() => {});
});

// Back to Topics
quizComposer.callbackQuery(/^quiz_topics:(.+)$/, async (ctx) => {
  const gameId = ctx.match[1];
  const game = activeQuizGames.get(gameId);
  if (!game || game.status !== 'setup') {
    return ctx.answerCallbackQuery({ text: '⚠️ This quiz setup has expired.', show_alert: true });
  }
  await ctx.answerCallbackQuery();
  await ctx
    .editMessageText(renderSetupCard(game.starterName), {
      parse_mode: 'HTML',
      reply_markup: buildCategoryKeyboard(gameId),
    })
    .catch(() => {});
});

// Step 2: Difficulty picked -> launch question immediately
quizComposer.callbackQuery(/^quiz_diff:([a-z_]+):(easy|medium|hard):(.+)$/, async (ctx) => {
  const categoryKey = ctx.match[1];
  const difficulty = ctx.match[2];
  const gameId = ctx.match[3];
  const game = activeQuizGames.get(gameId);

  if (!game || game.status !== 'setup') {
    return ctx.answerCallbackQuery({ text: '⚠️ This quiz setup has expired.', show_alert: true });
  }

  const isPrivate = ctx.chat?.type === 'private';
  const isStarter = ctx.from.id === game.starterId;
  if (!isPrivate && !isStarter && !(await isGroupAdmin(ctx.api, game.chatId, ctx.from.id))) {
    return ctx.answerCallbackQuery({ text: '⚠️ Only the host or admins can choose!', show_alert: true });
  }

  game.category = categoryKey;
  game.difficulty = difficulty;
  game.isBlitz = false;
  game.status = 'loading';
  game.currentRoundAnswered = new Set();
  game.currentRoundCorrect = new Set();

  const meta = QUIZ_CATEGORIES[categoryKey] || QUIZ_CATEGORIES.general;
  const diffMeta = DIFFICULTY_CONFIG[difficulty] || DIFFICULTY_CONFIG.medium;

  await ctx.answerCallbackQuery({ text: 'Starting...' });
  await ctx
    .editMessageText(
      `<blockquote><b>✦ QUIZ ARENA ✦</b>\nCategory: <b>${meta.emoji} ${meta.label}</b>\nDifficulty: <b>${diffMeta.emoji} ${diffMeta.label}</b>\nPreparing 5 questions...</blockquote>`,
      { parse_mode: 'HTML' }
    )
    .catch(() => {});

  game.questions = await fetchQuestionsForCategory(categoryKey, game.chatId, 5, difficulty);
  if (!game.questions || game.questions.length === 0) {
    await handleUnavailableQuestions(game, ctx.api);
    return;
  }
  if (game.status !== 'loading') {
    cleanupGamePolls(game);
    return;
  }
  runQuizMatch(game, ctx.api).catch((err) => {
    console.error('Error running quiz match:', err.message);
    cleanupGamePolls(game);
    activeQuizGames.delete(gameId);
  });
});

// Cancel setup
quizComposer.callbackQuery(/^quiz_cancel:(.+)$/, async (ctx) => {
  const gameId = ctx.match[1];
  const game = activeQuizGames.get(gameId);
  if (!game) {
    return ctx.answerCallbackQuery({ text: '⚠️ Setup not found.', show_alert: true });
  }
  const isPrivate = ctx.chat?.type === 'private';
  const isStarter = ctx.from.id === game.starterId;
  if (!isPrivate && !isStarter && !(await isGroupAdmin(ctx.api, game.chatId, ctx.from.id))) {
    return ctx.answerCallbackQuery({ text: '⚠️ Only the host or admins can cancel!', show_alert: true });
  }
  activeQuizGames.delete(gameId);
  await ctx.answerCallbackQuery({ text: 'Cancelled.' });
  await ctx
    .editMessageText('<blockquote><b>✦ QUIZ ARENA ✦</b>\n🚫 Quiz cancelled.</blockquote>', { parse_mode: 'HTML' })
    .catch(() => {});
});

// One-tap Replay: Play Again (5 Qs, Standard Quiz)
quizComposer.callbackQuery(/^quiz_next:([a-z_]+):(easy|medium|hard)$/, async (ctx) => {
  const categoryKey = ctx.match[1];
  const difficulty = ctx.match[2];
  await ctx.answerCallbackQuery({ text: 'Loading 5 questions...' });
  if (findActiveChatGame(ctx.chat.id)) {
    return ctx.reply('⚠️ A Quiz session is already running here!');
  }
  await launchMatch(
    ctx.api,
    ctx.chat.id,
    ctx.from.id,
    ctx.from.first_name || ctx.from.username || 'Player',
    categoryKey,
    difficulty,
    5,
    false
  );
});

// One-tap Replay: Play Blitz Again
quizComposer.callbackQuery(/^quiz_blitz_again:([a-z_]+):(\d+)$/, async (ctx) => {
  const categoryKey = ctx.match[1];
  const count = Math.max(1, Math.min(10, parseInt(ctx.match[2], 10) || 5));
  await ctx.answerCallbackQuery({ text: 'Starting fresh Blitz round...' });
  if (findActiveChatGame(ctx.chat.id)) {
    return ctx.reply('⚠️ A Quiz session is already running here!');
  }
  const catMeta = QUIZ_CATEGORIES[categoryKey] || QUIZ_CATEGORIES.mixed;
  await ctx.reply(
    `⚡ <b>Quiz Blitz Started!</b>\n${count} rapid-fire questions (${catMeta.emoji} ${catMeta.label} • 15s each). Get ready!`,
    { parse_mode: 'HTML' }
  );
  await launchMatch(
    ctx.api,
    ctx.chat.id,
    ctx.from.id,
    ctx.from.first_name || ctx.from.username || 'Player',
    categoryKey,
    'medium',
    count,
    true
  );
});

// ----------------- Challenge Pool Callback Handlers -----------------

// Step 1 -> Step 2: Challenge topic picked -> show Mode/Difficulty picker
quizComposer.callbackQuery(/^qc_cat:([a-z_]+):(.+)$/, async (ctx) => {
  const categoryKey = ctx.match[1];
  const gameId = ctx.match[2];
  const game = activeQuizGames.get(gameId);

  if (!game || game.status !== 'setup' || !game.isChallenge) {
    return ctx.answerCallbackQuery({ text: '⚠️ This challenge setup has expired.', show_alert: true });
  }

  const isStarter = ctx.from.id === game.starterId;
  if (!isStarter && !(await isGroupAdmin(ctx.api, game.chatId, ctx.from.id))) {
    return ctx.answerCallbackQuery({ text: '⚠️ Only the host or admins can choose!', show_alert: true });
  }

  game.category = categoryKey;
  const meta = QUIZ_CATEGORIES[categoryKey] || QUIZ_CATEGORIES.mixed;
  await ctx.answerCallbackQuery();
  await ctx
    .editMessageText(
      `<blockquote><b>✦ QUIZ CHALLENGE SETUP ✦</b>\nTopic: <b>${meta.emoji} ${meta.label}</b>\nEntry Fee: <b>${game.entryFee} ⌬</b>\n\nChoose mode / difficulty:</blockquote>`,
      { parse_mode: 'HTML', reply_markup: buildChallengeModeKeyboard(categoryKey, gameId) }
    )
    .catch(() => {});
});

// Back to challenge topics
quizComposer.callbackQuery(/^qc_topics:(.+)$/, async (ctx) => {
  const gameId = ctx.match[1];
  const game = activeQuizGames.get(gameId);
  if (!game || game.status !== 'setup' || !game.isChallenge) {
    return ctx.answerCallbackQuery({ text: '⚠️ This challenge setup has expired.', show_alert: true });
  }
  const isStarter = ctx.from.id === game.starterId;
  if (!isStarter && !(await isGroupAdmin(ctx.api, game.chatId, ctx.from.id))) {
    return ctx.answerCallbackQuery({ text: '⚠️ Only the host or admins can choose!', show_alert: true });
  }
  await ctx.answerCallbackQuery();
  await ctx
    .editMessageText(
      `<blockquote><b>✦ QUIZ CHALLENGE SETUP ✦</b>\nHost: ${userLink(game.starterId, game.starterName)}\nEntry Fee: <b>${game.entryFee} ⌬</b> (locked)\n\nChoose a topic below:</blockquote>`,
      { parse_mode: 'HTML', reply_markup: buildCategoryKeyboard(gameId, 'qc_cat', 'qc_cancel') }
    )
    .catch(() => {});
});

// Step 2: Challenge mode picked -> open 2-minute join lobby
quizComposer.callbackQuery(/^qc_mode:([a-z_]+):(easy|medium|hard|blitz):(.+)$/, async (ctx) => {
  const categoryKey = ctx.match[1];
  const mode = ctx.match[2];
  const gameId = ctx.match[3];
  const game = activeQuizGames.get(gameId);

  if (!game || game.status !== 'setup' || !game.isChallenge) {
    return ctx.answerCallbackQuery({ text: '⚠️ This challenge setup has expired.', show_alert: true });
  }

  const isStarter = ctx.from.id === game.starterId;
  if (!isStarter && !(await isGroupAdmin(ctx.api, game.chatId, ctx.from.id))) {
    return ctx.answerCallbackQuery({ text: '⚠️ Only the host or admins can choose!', show_alert: true });
  }

  game.category = categoryKey;
  game.isBlitz = mode === 'blitz';
  game.difficulty = mode === 'blitz' ? 'medium' : mode;
  game.status = 'lobby';

  await ctx.answerCallbackQuery({ text: 'Lobby opened! (2 min timer)' });
  await ctx
    .editMessageText(renderChallengeLobbyCard(game), {
      parse_mode: 'HTML',
      reply_markup: buildChallengeLobbyKeyboard(game),
    })
    .catch(() => {});

  game.lobbyTimer = setTimeout(async () => {
    const live = activeQuizGames.get(gameId);
    if (!live || live.status !== 'lobby') return;
    if (live.participants.length >= 2) {
      await startChallengeMatch(live, ctx.api);
    } else {
      live.status = 'cancelled';
      activeQuizGames.delete(gameId);
      await refundChallengePool(live);
      await ctx.api
        .editMessageText(
          live.chatId,
          live.messageId,
          `<blockquote><b>✦ QUIZ CHALLENGE CANCELLED ✦</b>\nNot enough players joined within 2 minutes.\nHost has been refunded <b>${live.entryFee} ⌬</b>.</blockquote>`,
          { parse_mode: 'HTML' }
        )
        .catch(() => {});
    }
  }, CHALLENGE_LOBBY_TIMEOUT_MS);
});

// Join challenge lobby
quizComposer.callbackQuery(/^qc_join:(.+)$/, async (ctx) => {
  const gameId = ctx.match[1];
  const game = activeQuizGames.get(gameId);
  if (!game || game.status !== 'lobby' || !game.isChallenge) {
    return ctx.answerCallbackQuery({ text: '⚠️ This lobby is closed.', show_alert: true });
  }

  const userId = ctx.from.id;
  if (game.participants.some((p) => p.userId === userId)) {
    return ctx.answerCallbackQuery({ text: 'You have already joined this challenge!', show_alert: true });
  }

  const econ = await getUserEconomy(userId);
  if (econ.bits < game.entryFee) {
    return ctx.answerCallbackQuery({
      text: `You need ${game.entryFee} ⌬ (balance: ${econ.bits} ⌬).`,
      show_alert: true,
    });
  }

  const deducted = await deductBits(userId, game.entryFee);
  if (!deducted) {
    return ctx.answerCallbackQuery({ text: 'Insufficient Bits balance.', show_alert: true });
  }

  game.participants.push({
    userId,
    username: ctx.from.username || '',
    name: ctx.from.first_name || ctx.from.username || 'Player',
  });
  game.pot += game.entryFee;

  await ctx.answerCallbackQuery({ text: `Joined! -${game.entryFee} ⌬ locked in pot.` });
  await ctx
    .editMessageText(renderChallengeLobbyCard(game), {
      parse_mode: 'HTML',
      reply_markup: buildChallengeLobbyKeyboard(game),
    })
    .catch(() => {});
});

// Start challenge immediately (host or admin, >= 2 players)
quizComposer.callbackQuery(/^qc_start:(.+)$/, async (ctx) => {
  const gameId = ctx.match[1];
  const game = activeQuizGames.get(gameId);
  if (!game || game.status !== 'lobby' || !game.isChallenge) {
    return ctx.answerCallbackQuery({ text: '⚠️ This lobby is closed.', show_alert: true });
  }

  const isStarter = ctx.from.id === game.starterId;
  if (!isStarter && !(await isGroupAdmin(ctx.api, game.chatId, ctx.from.id))) {
    return ctx.answerCallbackQuery({ text: '⚠️ Only the host or admins can start!', show_alert: true });
  }

  if (game.participants.length < 2) {
    return ctx.answerCallbackQuery({ text: 'Need at least 2 players to start!', show_alert: true });
  }

  await ctx.answerCallbackQuery({ text: 'Starting challenge!' });
  await startChallengeMatch(game, ctx.api);
});

// Cancel challenge (host or admin) -> auto-refund all joined players
quizComposer.callbackQuery(/^qc_cancel:(.+)$/, async (ctx) => {
  const gameId = ctx.match[1];
  const game = activeQuizGames.get(gameId);
  if (!game || !game.isChallenge || (game.status !== 'setup' && game.status !== 'lobby')) {
    return ctx.answerCallbackQuery({ text: '⚠️ Challenge not found or already started.', show_alert: true });
  }

  const isStarter = ctx.from.id === game.starterId;
  if (!isStarter && !(await isGroupAdmin(ctx.api, game.chatId, ctx.from.id))) {
    return ctx.answerCallbackQuery({ text: '⚠️ Only the host or admins can cancel!', show_alert: true });
  }

  game.status = 'cancelled';
  activeQuizGames.delete(gameId);
  await refundChallengePool(game);

  await ctx.answerCallbackQuery({ text: 'Cancelled & refunded.' });
  await ctx
    .editMessageText(
      `<blockquote><b>✦ QUIZ CHALLENGE CANCELLED ✦</b>\nCancelled by ${escapeHtml(ctx.from.first_name || 'Host')}.\nAll joined players have been refunded <b>${game.entryFee} ⌬</b>.</blockquote>`,
      { parse_mode: 'HTML' }
    )
    .catch(() => {});
});

// Leaderboard open button
quizComposer.callbackQuery(/^quiz_lb_open:(.+)$/, async (ctx) => {
  const chatId = ctx.match[1];
  const isPrivate = ctx.chat?.type === 'private';
  await ctx.answerCallbackQuery();
  const { text, keyboard } = await renderQuizLeaderboardCard(chatId, isPrivate ? 'world' : 'group');
  await ctx.reply(text, {
    reply_markup: keyboard,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    disable_web_page_preview: true,
  });
});

// Leaderboard view toggle
quizComposer.callbackQuery(/^quiz_lb:(group|world):(.+)$/, async (ctx) => {
  const viewMode = ctx.match[1];
  const targetChatId = ctx.match[2];
  await ctx.answerCallbackQuery();
  const { text, keyboard } = await renderQuizLeaderboardCard(targetChatId, viewMode);
  await ctx
    .editMessageText(text, {
      reply_markup: keyboard,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    })
    .catch(() => {});
});

// ----------------- Poll Answer Handler -----------------
quizComposer.on('poll_answer', async (ctx, next) => {
  const pollAnswer = ctx.pollAnswer;
  if (!pollAnswer || !pollAnswer.poll_id) return next();

  const mapping = pollToGameMap.get(String(pollAnswer.poll_id));
  if (!mapping) return next();

  const game = activeQuizGames.get(mapping.gameId);
  if (!game || game.status !== 'playing') return;

  const user = pollAnswer.user;
  if (!user || !user.id) return;

  const userId = user.id;
  if (game.currentRoundAnswered?.has(userId)) return;
  game.currentRoundAnswered?.add(userId);

  const displayName = user.first_name || user.username || 'Player';
  const username = user.username || '';

  if (!game.scores.has(userId)) {
    game.scores.set(userId, {
      userId,
      name: displayName,
      username,
      answeredCount: 0,
      correctCount: 0,
      points: 0,
      bitsEarned: 0,
      currentStreak: 0,
      bestStreak: 0,
    });
  }

  const record = game.scores.get(userId);
  record.answeredCount += 1;

  const chosenOption = pollAnswer.option_ids?.[0];
  const isCorrect = chosenOption === mapping.correctIndex;

  if (isCorrect) {
    game.currentRoundCorrect?.add(userId);
    record.correctCount += 1;
    record.currentStreak += 1;
    if (record.currentStreak > record.bestStreak) {
      record.bestStreak = record.currentStreak;
    }

    const diffMeta = DIFFICULTY_CONFIG[game.difficulty] || DIFFICULTY_CONFIG.medium;
    let pts = diffMeta.basePoints;

    // Per-question ⌬ Bits reward for every correct answer
    const qBits = diffMeta.perQuestionBits || 5;
    record.bitsEarned = (record.bitsEarned || 0) + qBits;
    addBits(userId, username, displayName, qBits).catch(() => {});

    // Tiered speed bonus based on response time since poll was sent
    const elapsedSec = Math.max(0, (Date.now() - (mapping.questionSentAt || Date.now())) / 1000);
    if (elapsedSec <= 4) {
      pts += 5;
    } else if (elapsedSec <= 8) {
      pts += 3;
    } else if (elapsedSec <= 12) {
      pts += 1;
    }

    // Fastest-correct bonus (+5 to the first player to answer correctly)
    if (!mapping.fastestCorrectUserId) {
      mapping.fastestCorrectUserId = userId;
      pts += SPEED_BONUS_PTS;
    }

    // Streak bonus (+5 for 2x, +10 for 3x, etc.)
    if (record.currentStreak >= 2) {
      pts += (record.currentStreak - 1) * 5;
    }

    record.points += pts;
  } else {
    record.currentStreak = 0;
  }
});
