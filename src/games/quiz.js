import crypto from 'crypto';
import { Composer, InlineKeyboard } from 'grammy';
import {
  recordQuizResult,
  getQuizLeaderboard,
  addBits,
  getRandomQuizQuestions,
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
  LITERATURE_BANK,
} from './data/quizBanks.js';

export const quizComposer = new Composer();

const DEV_FOOTER = 'dev: <a href="https://t.me/souldumpp">Soul</a>';

// ----------------- Standalone Category Definitions -----------------
export const QUIZ_CATEGORIES = {
  geography:    { label: 'Geography', emoji: '🌍', opentdbId: 22 },
  flags:        { label: 'Flags', emoji: '🚩' },
  science:      { label: 'Science', emoji: '🔬', opentdbId: 17 },
  nature:       { label: 'Nature', emoji: '🌿' },
  history:      { label: 'History', emoji: '🏛️', opentdbId: 23 },
  books:        { label: 'Books', emoji: '📚', opentdbId: 10 },
  movies:       { label: 'Movies', emoji: '🎬', opentdbId: 11 },
  tv:           { label: 'TV Shows', emoji: '📺', opentdbId: 14 },
  music:        { label: 'Music', emoji: '🎵', opentdbId: 12 },
  general:      { label: 'General Knowledge', emoji: '🧠', opentdbId: 9 },
  accounting:   { label: 'Accounting', emoji: '📊' },
  microbiology: { label: 'Microbiology', emoji: '🦠' },
  immunology:   { label: 'Immunology', emoji: '🛡️' },
  literature:   { label: 'Literature', emoji: '🪶' },
  mixed:        { label: 'Mixed', emoji: '🎲' },
};

const CATEGORY_KEYS = Object.keys(QUIZ_CATEGORIES);

const DIFFICULTY_CONFIG = {
  easy:   { label: 'Easy', emoji: '🟢', basePoints: 10, winBits: 15 },
  medium: { label: 'Medium', emoji: '🟡', basePoints: 15, winBits: 25 },
  hard:   { label: 'Hard', emoji: '🔴', basePoints: 25, winBits: 40 },
};

const SPEED_BONUS_PTS = 5;

// ----------------- State Management -----------------
// activeQuizGames: gameId -> GameState
export const activeQuizGames = new Map();
// pollToGameMap: pollId -> { gameId, roundIndex, correctIndex, chatId, questionSentAt, fastestCorrectUserId }
export const pollToGameMap = new Map();
// recentQuizQuestions: `${chatId}:${category}` -> string[] (last ~30 question keys/hashes)
const recentQuizQuestions = new Map();
const MAX_RECENT_QUESTIONS = 30;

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

function filterAndRememberQuestions(chatId, categoryKey, candidates, count) {
  const cacheKey = `${chatId}:${categoryKey}`;
  const allKey = `${chatId}:__all__`;
  const catRecentSet = new Set(recentQuizQuestions.get(cacheKey) || []);
  const allRecentSet = new Set(recentQuizQuestions.get(allKey) || []);

  // Prefer questions not seen in this category OR across any category in this chat
  let fresh = candidates.filter((q) => {
    const fp = questionFingerprint(q);
    return !catRecentSet.has(fp) && !allRecentSet.has(fp);
  });

  // Fallback 1: avoid only this category's recent list
  if (fresh.length < count) {
    fresh = candidates.filter((q) => !catRecentSet.has(questionFingerprint(q)));
  }

  // Fallback 2: reset category history when exhausted
  if (fresh.length < count) {
    recentQuizQuestions.delete(cacheKey);
    fresh = [...candidates];
  }

  const picked = shuffle(fresh).slice(0, count);
  const pickedFps = picked.map(questionFingerprint).filter(Boolean);

  recentQuizQuestions.set(
    cacheKey,
    [...(recentQuizQuestions.get(cacheKey) || []), ...pickedFps].slice(-MAX_RECENT_QUESTIONS)
  );
  recentQuizQuestions.set(
    allKey,
    [...(recentQuizQuestions.get(allKey) || []), ...pickedFps].slice(-MAX_RECENT_QUESTIONS)
  );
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
    return filterAndRememberQuestions(chatId, 'flags', buildFlagQuestions(), count);
  }

  if (categoryKey === 'nature') {
    return filterAndRememberQuestions(chatId, 'nature', NATURE_BANK, count);
  }

  if (categoryKey === 'literature') {
    const byDiff = LITERATURE_BANK.filter((q) => q.difficulty === difficulty);
    const pool = byDiff.length >= count ? byDiff : LITERATURE_BANK;
    return filterAndRememberQuestions(chatId, 'literature', pool, count);
  }

  if (categoryKey === 'accounting') {
    try {
      const dbQs = await getRandomQuizQuestions('accountancy', Math.max(count, 6), []);
      if (dbQs && dbQs.length >= count) {
        return filterAndRememberQuestions(chatId, 'accounting', dbQs, count);
      }
    } catch {}
    return filterAndRememberQuestions(chatId, 'accounting', ACCOUNTING_BANK, count);
  }

  if (categoryKey === 'microbiology') {
    try {
      const dbQs = await getRandomQuizQuestions('micro_immuno', 15, []);
      const filtered = (dbQs || []).filter((q) =>
        !/immunoglob|IgG|IgA|IgM|IgE|MHC|T cell|B cell|complement|hypersens|cytokine|antibody|lymphocyte/i.test(q.question)
      );
      if (filtered.length >= count) {
        return filterAndRememberQuestions(chatId, 'microbiology', filtered, count);
      }
    } catch {}
    return filterAndRememberQuestions(chatId, 'microbiology', MICROBIOLOGY_BANK, count);
  }

  if (categoryKey === 'immunology') {
    try {
      const dbQs = await getRandomQuizQuestions('micro_immuno', 15, []);
      const filtered = (dbQs || []).filter((q) =>
        /immunoglob|IgG|IgA|IgM|IgE|MHC|T cell|B cell|complement|hypersens|cytokine|antibody|lymphocyte|neutrophil|macrophage/i.test(q.question)
      );
      if (filtered.length >= count) {
        return filterAndRememberQuestions(chatId, 'immunology', filtered, count);
      }
    } catch {}
    return filterAndRememberQuestions(chatId, 'immunology', IMMUNOLOGY_BANK, count);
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
      ...LITERATURE_BANK.slice(0, 6),
    ];
    const apiQs = await fetchOpenTdbQuestions(9, Math.min(count, 6), difficulty);
    return filterAndRememberQuestions(chatId, 'mixed', [...apiQs, ...pool], count);
  }

  if (catMeta.opentdbId) {
    let apiQs = await fetchOpenTdbQuestions(catMeta.opentdbId, Math.max(count + 2, 6), difficulty);
    if (apiQs.length < count) {
      // Retry without difficulty filter if OpenTDB pool is small
      apiQs = await fetchOpenTdbQuestions(catMeta.opentdbId, Math.max(count + 2, 6), null);
    }
    if (apiQs.length >= count) {
      return filterAndRememberQuestions(chatId, categoryKey, apiQs, count);
    }
  }

  // Reliable local fallbacks per standalone category
  if (categoryKey === 'geography') {
    return filterAndRememberQuestions(chatId, 'geography', GEOGRAPHY_BANK, count);
  }
  if (categoryKey === 'science') {
    return filterAndRememberQuestions(chatId, 'science', SCIENCE_BANK, count);
  }
  return filterAndRememberQuestions(chatId, categoryKey, [...GEOGRAPHY_BANK, ...SCIENCE_BANK, ...NATURE_BANK], count);
}

// ----------------- UI Renderers -----------------

function renderSetupCard(starterName) {
  return [
    '<blockquote>',
    '<b>✦ KAEL QUIZ ARENA ✦</b>',
    `Starter: ${escapeHtml(starterName)}`,
    'Choose a standalone category below:',
    '</blockquote>',
  ].join('\n');
}

function buildCategoryKeyboard(gameId) {
  const kb = new InlineKeyboard();
  CATEGORY_KEYS.forEach((key, idx) => {
    const meta = QUIZ_CATEGORIES[key];
    kb.text(`${meta.emoji} ${meta.label}`, `quiz_cat:${key}:${gameId}`);
    if ((idx + 1) % 2 === 0) kb.row();
  });
  if (CATEGORY_KEYS.length % 2 !== 0) kb.row();
  kb.text('❌ Cancel', `quiz_cancel:${gameId}`);
  return kb;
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
    if (String(g.chatId) === idStr && (g.status === 'setup' || g.status === 'playing' || g.status === 'loading')) {
      return g;
    }
  }
  return null;
}

// ----------------- Core Match Runner -----------------

async function runQuizMatch(game, api) {
  game.status = 'playing';
  const totalQuestions = game.questions.length;
  const openPeriod = game.isBlitz ? 15 : 25;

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

    // Post brief 1-line explanation + live scoreboard between questions (skip empty/placeholder explanations)
    const rawExp = String(pollPayload?.explanation || '').trim();
    const hasRealExplanation = rawExp.length > 0 && !/^the correct answer is[:\s]/i.test(rawExp);
    const explanationLine = hasRealExplanation
      ? `<b>Why / Fun fact:</b> ${escapeHtml(rawExp)}`
      : null;

    if (roundIndex < totalQuestions - 1) {
      const lines = [];
      if (explanationLine) lines.push(explanationLine);
      if (game.isBlitz && game.scores.size > 0) {
        const sorted = Array.from(game.scores.values()).sort((a, b) => b.points - a.points || b.correctCount - a.correctCount);
        const topLines = sorted.slice(0, 5).map((p, i) => `${i + 1}. ${escapeHtml(p.name)} — <b>${p.points} pts</b>`);
        if (lines.length > 0) lines.push('');
        lines.push('<b>Live Blitz Scoreboard:</b>', ...topLines);
      }
      if (lines.length > 0) {
        await api.sendMessage(game.chatId, lines.join('\n'), { parse_mode: 'HTML' }).catch(() => {});
      }
      await sleep(1500);
    } else if (explanationLine) {
      await api.sendMessage(game.chatId, explanationLine, { parse_mode: 'HTML' }).catch(() => {});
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

  const players = Array.from(game.scores.values()).sort(
    (a, b) => b.points - a.points || b.correctCount - a.correctCount
  );

  const totalQuestions = game.questions.length || 1;
  const maxPoints = players.length > 0 ? players[0].points : 0;
  const diffMeta = DIFFICULTY_CONFIG[game.difficulty] || DIFFICULTY_CONFIG.medium;

  const preparedStats = players.map((p) => ({
    userId: p.userId,
    username: p.username || '',
    fullName: p.name || 'Anonymous',
    answeredCount: p.answeredCount || 0,
    correctCount: p.correctCount || 0,
    bestStreak: p.bestStreak || 0,
    isWinner: p.points > 0 && p.points === maxPoints,
  }));

  try {
    await Promise.all([
      recordQuizResult(game.chatId, preparedStats),
      updateQuizUserStats(preparedStats, game.category),
    ]);
  } catch (err) {
    console.error('Failed to save Quiz results to Turso:', err.message);
  }

  // Balanced Bits (⌬) rewards
  const uniqueScores = [...new Set(players.map((p) => p.points).filter((s) => s > 0))];
  const bitsRewardMap = new Map();
  const firstReward = game.isBlitz ? 50 : diffMeta.winBits;

  if (uniqueScores.length > 0) {
    for (const p of players.filter((pl) => pl.points === uniqueScores[0])) {
      bitsRewardMap.set(p.userId, firstReward);
      addBits(p.userId, p.username, p.name, firstReward).catch(() => {});
    }
  }
  if (game.isBlitz && players.length >= 2 && uniqueScores.length >= 2) {
    for (const p of players.filter((pl) => pl.points === uniqueScores[1])) {
      bitsRewardMap.set(p.userId, 20);
      addBits(p.userId, p.username, p.name, 20).catch(() => {});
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
            const bitsTag = bitsRewardMap.has(p.userId) ? ` (+${bitsRewardMap.get(p.userId)} ⌬)` : '';
            return `${medal} <b>${userLink(p.userId, p.name)}</b> — <b>${p.points} pts</b> (${p.correctCount}/${totalQuestions}${streakTag})${bitsTag}`;
          })
          .join('\n');

  const title = game.isBlitz ? '⚡ <b>✦ QUIZ BLITZ PODIUM ✦</b>' : '🏆 <b>✦ QUIZ ARENA RESULTS ✦</b>';
  const resultsCard = [
    '<blockquote>',
    title,
    `Category: ${catMeta.emoji} ${catMeta.label} • ${diffMeta.emoji} ${diffMeta.label}`,
    `Questions: ${totalQuestions}`,
    '',
    scoreLines,
    '</blockquote>',
    '',
    DEV_FOOTER,
  ].join('\n');

  const keyboard = new InlineKeyboard()
    .text(
      game.isBlitz ? '⚡ Play Blitz Again' : '🔁 Next Question',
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
    const winWord = row.wins === 1 ? 'Win' : 'Wins';
    return `${rankPrefix} ${userLink(row.user_id, name)} — <b>${row.correct_answers} Correct</b> (${row.wins} ${winWord} • ${row.games_played} games)`;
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

  if (game.status !== 'loading') return;
  runQuizMatch(game, api).catch((err) => {
    console.error('Error running quiz match:', err.message);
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
      return launchMatch(ctx.api, chatId, starterId, starterName, catKey, diffKey, 1, false);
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

  game.status = 'cancelled';
  activeQuizGames.delete(game.gameId);
  await ctx.reply('🛑 Quiz session ended.');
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
      `<blockquote><b>✦ QUIZ ARENA ✦</b>\nCategory: <b>${meta.emoji} ${meta.label}</b>\nDifficulty: <b>${diffMeta.emoji} ${diffMeta.label}</b>\nPreparing question...</blockquote>`,
      { parse_mode: 'HTML' }
    )
    .catch(() => {});

  game.questions = await fetchQuestionsForCategory(categoryKey, game.chatId, 1, difficulty);
  if (game.status !== 'loading') return;
  runQuizMatch(game, ctx.api).catch((err) => {
    console.error('Error running quiz match:', err.message);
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

// One-tap Replay: Next Question (Standard Quiz)
quizComposer.callbackQuery(/^quiz_next:([a-z_]+):(easy|medium|hard)$/, async (ctx) => {
  const categoryKey = ctx.match[1];
  const difficulty = ctx.match[2];
  await ctx.answerCallbackQuery({ text: 'Loading next question...' });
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
    1,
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

    // Speed bonus (+5 to fastest correct answer)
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
