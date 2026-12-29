import { Composer, InlineKeyboard, InputFile } from 'grammy';
import { WORDHUNT_THEMES, THEME_KEYS, resolveTheme } from './data/wordhuntThemes.js';
import { SPELLING_BEE_WORDS } from './data/spellingBeeWords.js';
import { renderWordHuntGridPng } from '../utils/wordhuntImage.js';
import {
  recordWordHuntResults,
  getWordHuntGroupLeaderboard,
  getWordHuntGlobalLeaderboard,
  getWordHuntPlayerStats,
  resetWordHuntGroupScores,
} from '../db.js';
import { scheduleDebouncedBackup, ADMIN_ID } from '../admin/backup.js';

const wordhuntComposer = new Composer();

// Active Word Hunt sessions: string(chatId) -> session
const activeWordHuntGames = new Map();

// Per-chat full-pool exhaustion trackers (mirrors smashOrPass.js recentPoolPicks)
// `${chatId}:${themeKey}` -> { seen: Set<string>, lastRound: Set<string> }
const recentPoolPicks = new Map();
// `${chatId}` -> { seen: Set<string>, last: string | null }
const recentThemesByChat = new Map();

// Massive local 4–7 letter uppercase pool for /wordhunt random / mixed rounds
const MIXED_DICT_POOL = SPELLING_BEE_WORDS
  .filter((w) => w.length >= 4 && w.length <= 7 && /^[a-z]+$/.test(w))
  .map((w) => w.toUpperCase());

function fisherYatesShuffle(arr) {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function pickNextThemeForChat(chatId) {
  let state = recentThemesByChat.get(chatId);
  if (!state) {
    state = { seen: new Set(), last: null };
    recentThemesByChat.set(chatId, state);
  }
  let candidates = THEME_KEYS.filter((k) => !state.seen.has(k));
  if (candidates.length === 0) {
    state.seen.clear();
    candidates = THEME_KEYS.length > 1 && state.last
      ? THEME_KEYS.filter((k) => k !== state.last)
      : [...THEME_KEYS];
  }
  const pickedKey = fisherYatesShuffle(candidates)[0];
  state.seen.add(pickedKey);
  state.last = pickedKey;
  return { key: pickedKey, ...WORDHUNT_THEMES[pickedKey] };
}

function getCandidateWordsForRound(chatId, themeKey, fullPool, minNeeded = 12) {
  const dedupPool = Array.from(
    new Set(
      fullPool
        .map((w) => String(w || '').trim().toUpperCase())
        .filter((w) => w.length >= 4 && w.length <= 8 && /^[A-Z]+$/.test(w))
    )
  );
  const stateKey = `${chatId}:${themeKey}`;
  let state = recentPoolPicks.get(stateKey);
  if (!state) {
    state = { seen: new Set(), lastRound: new Set() };
    recentPoolPicks.set(stateKey, state);
  }

  let unseen = dedupPool.filter((w) => !state.seen.has(w));
  if (unseen.length < minNeeded) {
    // Cycle exhausted: reset seen history, but still exclude the immediately preceding round
    state.seen.clear();
    const freshExcludingLast = dedupPool.filter((w) => !state.lastRound.has(w));
    unseen = freshExcludingLast.length >= minNeeded ? freshExcludingLast : dedupPool;
  }

  // For huge dictionary pools (MIXED_DICT_POOL), pre-sample a manageable shuffled slice
  return unseen.length > 250 ? fisherYatesShuffle(unseen).slice(0, 250) : fisherYatesShuffle(unseen);
}

function recordUsedRoundWords(chatId, themeKey, usedWords) {
  const stateKey = `${chatId}:${themeKey}`;
  let state = recentPoolPicks.get(stateKey);
  if (!state) {
    state = { seen: new Set(), lastRound: new Set() };
    recentPoolPicks.set(stateKey, state);
  }
  const upper = usedWords.map((w) => String(w || '').toUpperCase());
  for (const w of upper) state.seen.add(w);
  state.lastRound = new Set(upper);
}

const GRID_SIZE = 10;
const ROUND_DURATION_SEC = 400;
const WARNING_AT_SEC = 100;

const EASY_DIRS = [
  [0, 1],  // right
  [1, 0],  // down
];

const HARD_DIRS = [
  [0, 1],   // right
  [0, -1],  // left
  [1, 0],   // down
  [-1, 0],  // up
  [1, 1],   // diag down-right
  [1, -1],  // diag down-left
  [-1, 1],  // diag up-right
  [-1, -1], // diag up-left
];

function escapeHtml(text) {
  if (!text) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function isGroupAdmin(ctx) {
  if (ctx.chat?.type !== 'group' && ctx.chat?.type !== 'supergroup') return false;
  const userId = ctx.from?.id;
  if (!userId) return false;
  if (Number(userId) === Number(ADMIN_ID)) return true;
  if (ctx.senderChat && ctx.senderChat.id === ctx.chat.id) return true;
  try {
    const member = await ctx.getChatMember(userId);
    return member.status === 'creator' || member.status === 'administrator';
  } catch {
    return false;
  }
}

function buildGridMessageUrl(chat, messageId) {
  if (!chat || !messageId) return null;
  if (chat.type !== 'group' && chat.type !== 'supergroup') return null;
  if (chat.username) {
    return `https://t.me/${chat.username}/${messageId}`;
  }
  const idStr = String(chat.id);
  if (idStr.startsWith('-100')) {
    return `https://t.me/c/${idStr.slice(4)}/${messageId}`;
  }
  return null;
}

/**
 * Generate a 10x10 word search grid with 10-15 placed words.
 */
function generateWordHuntBoard(wordPool, hardMode = false) {
  const grid = Array.from({ length: GRID_SIZE }, () => Array(GRID_SIZE).fill(null));
  const dirs = hardMode ? HARD_DIRS : EASY_DIRS;

  // Fisher-Yates shuffle word pool & directions
  const shuffled = fisherYatesShuffle(wordPool.filter((w) => w.length >= 4 && w.length <= 8));

  const targetCount = 12; // 10-15 range
  const placedWords = [];

  for (const rawWord of shuffled) {
    if (placedWords.length >= targetCount) break;
    const word = rawWord.toUpperCase();
    let placed = false;

    const shuffledDirs = fisherYatesShuffle(dirs);
    for (let attempt = 0; attempt < 60 && !placed; attempt++) {
      const [dr, dc] = shuffledDirs[attempt % shuffledDirs.length];
      const r0 = Math.floor(Math.random() * GRID_SIZE);
      const c0 = Math.floor(Math.random() * GRID_SIZE);

      const rEnd = r0 + dr * (word.length - 1);
      const cEnd = c0 + dc * (word.length - 1);
      if (rEnd < 0 || rEnd >= GRID_SIZE || cEnd < 0 || cEnd >= GRID_SIZE) continue;

      let canPlace = true;
      const cells = [];
      for (let k = 0; k < word.length; k++) {
        const rr = r0 + dr * k;
        const cc = c0 + dc * k;
        const existing = grid[rr][cc];
        if (existing !== null && existing !== word[k]) {
          canPlace = false;
          break;
        }
        cells.push({ r: rr, c: cc });
      }

      if (canPlace) {
        cells.forEach((cell, k) => {
          grid[cell.r][cell.c] = word[k];
        });
        placedWords.push({
          word,
          cells,
          foundBy: null,
          foundByName: null,
          revealedIndices: new Set([0, word.length - 1]),
        });
        placed = true;
      }
    }
  }

  // Fill remaining empty cells with random uppercase letters
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  for (let r = 0; r < GRID_SIZE; r++) {
    for (let c = 0; c < GRID_SIZE; c++) {
      if (grid[r][c] === null) {
        grid[r][c] = alphabet[Math.floor(Math.random() * alphabet.length)];
      }
    }
  }

  return { grid, words: placedWords };
}

function formatMaskedWord(w) {
  if (w.foundBy) {
    return `✅ <b>${w.word}</b> <i>(${escapeHtml(w.foundByName)})</i>`;
  }
  const chars = w.word
    .split('')
    .map((ch, idx) => (w.revealedIndices.has(idx) ? ch : '_'))
    .join(' ');
  return `<code>${chars}</code> (${w.word.length})`;
}

function buildGridCaption(session) {
  const remainingSec = Math.max(0, Math.ceil((session.endsAt - Date.now()) / 1000));
  const foundCount = session.words.filter((w) => w.foundBy).length;
  const modeLabel = session.hardMode ? 'Hard' : 'Easy';

  const wordLines = session.words.map((w) => formatMaskedWord(w));

  return [
    `<b>WORD HUNT</b> — ${escapeHtml(session.themeLabel)} (${modeLabel})`,
    `Found: <b>${foundCount}/${session.words.length}</b> • Time left: <b>${remainingSec}s</b>`,
    '─────────────────────────────',
    ...wordLines,
  ].join('\n');
}

function clearSessionTimers(session) {
  if (session.endTimer) clearTimeout(session.endTimer);
  if (session.warnTimer) clearTimeout(session.warnTimer);
  session.endTimer = null;
  session.warnTimer = null;
}

async function finishWordHuntGame(bot, chatId, reason = 'time') {
  const session = activeWordHuntGames.get(chatId);
  if (!session) return;

  clearSessionTimers(session);
  activeWordHuntGames.delete(chatId);

  const playerResults = Array.from(session.scores.values()).sort(
    (a, b) => b.points - a.points || b.wordsFound - a.wordsFound
  );

  const winner = playerResults[0] || null;
  if (playerResults.length > 0) {
    await recordWordHuntResults(chatId, playerResults, winner?.userId || null).catch(() => {});
    scheduleDebouncedBackup(bot);
  }

  const foundCount = session.words.filter((w) => w.foundBy).length;
  const unfoundWords = session.words.filter((w) => !w.foundBy).map((w) => w.word);

  const header =
    reason === 'all_found'
      ? '🏆 <b>All Words Found — Game Over!</b>'
      : reason === 'ended'
      ? '🛑 <b>Word Hunt Ended Early</b>'
      : '⏰ <b>Time Up — Game Over!</b>';

  const scoreLines =
    playerResults.length > 0
      ? playerResults.map(
          (p, i) => `${i + 1}. <b>${escapeHtml(p.displayName)}</b> — ${p.points} pts (${p.wordsFound} words)`
        )
      : ['No words were found this round.'];

  const lines = [
    header,
    `Theme: <b>${escapeHtml(session.themeLabel)}</b> (${foundCount}/${session.words.length} found)`,
    '─────────────────────────────',
    ...scoreLines,
  ];

  if (unfoundWords.length > 0) {
    lines.push('', `<b>Missed words:</b> ${unfoundWords.join(', ')}`);
  }

  const keyboard = new InlineKeyboard()
    .text('🏆 Leaderboard', `wh:board:${chatId}`)
    .text('🎮 New Game', `wh:new:${session.hardMode ? 'hard' : 'easy'}`);

  await bot.api
    .sendMessage(chatId, lines.join('\n'), {
      parse_mode: 'HTML',
      reply_markup: keyboard,
    })
    .catch(() => {});
}

async function startWordHuntRound(ctx, bot, themeInput, hardMode = false) {
  const chatType = ctx.chat?.type;
  if (chatType !== 'group' && chatType !== 'supergroup' && chatType !== 'private') {
    return ctx.reply('🎮 Word Hunt can only be played in group chats or private DM!');
  }

  const chatId = String(ctx.chat.id);
  if (activeWordHuntGames.has(chatId)) {
    return ctx.reply('A Word Hunt game is already active in this chat! Use /wordhuntend to stop it first.');
  }

  let theme;
  const normInput = String(themeInput || '').trim().toLowerCase();
  if (!normInput) {
    // Rotate through themes per chat without back-to-back repeats
    theme = pickNextThemeForChat(chatId);
  } else if (normInput === 'mixed' || normInput === 'random' || normInput === 'dict') {
    theme = { key: 'mixed', label: 'Mixed Dictionary', words: MIXED_DICT_POOL };
  } else {
    theme = resolveTheme(themeInput);
  }

  if (!theme) {
    return ctx.reply('Unknown theme. Use /wordhuntthemes to browse available themes (or try <code>/wordhunt mixed</code>).', {
      parse_mode: 'HTML',
    });
  }

  // Per-chat exhaustion anti-repeat selection
  const candidateWords = getCandidateWordsForRound(chatId, theme.key, theme.words, 12);

  const { grid, words } = generateWordHuntBoard(candidateWords, hardMode);
  if (words.length < 4) {
    return ctx.reply('Could not generate a grid right now. Please try again.');
  }

  recordUsedRoundWords(chatId, theme.key, words.map((w) => w.word));

  const endsAt = Date.now() + ROUND_DURATION_SEC * 1000;
  const session = {
    chatId,
    startedBy: ctx.from?.id ? String(ctx.from.id) : null,
    chatObj: ctx.chat,
    themeKey: theme.key,
    themeLabel: theme.label,
    hardMode,
    grid,
    words,
    scores: new Map(), // userId -> { userId, displayName, points, wordsFound }
    lastFinderId: null,
    comboCount: 0,
    gridMessageId: null,
    endsAt,
    warnTimer: null,
    endTimer: null,
  };

  activeWordHuntGames.set(chatId, session);

  const pngBuffer = await renderWordHuntGridPng({
    grid: session.grid,
    themeLabel: session.themeLabel,
    words: session.words,
  });

  const sent = await ctx.replyWithPhoto(new InputFile(pngBuffer, 'wordhunt.png'), {
    caption: buildGridCaption(session),
    parse_mode: 'HTML',
  });

  session.gridMessageId = sent.message_id;

  session.warnTimer = setTimeout(() => {
    if (activeWordHuntGames.has(chatId)) {
      bot.api
        .sendMessage(chatId, '⏳ <b>100s left!</b> Keep hunting!', { parse_mode: 'HTML' })
        .catch(() => {});
    }
  }, (ROUND_DURATION_SEC - WARNING_AT_SEC) * 1000);

  session.endTimer = setTimeout(() => {
    finishWordHuntGame(bot, chatId, 'time');
  }, ROUND_DURATION_SEC * 1000);
}

function buildThemesKeyboard() {
  const keyboard = new InlineKeyboard();
  THEME_KEYS.forEach((key, idx) => {
    keyboard.text(WORDHUNT_THEMES[key].label, `wh:theme:${key}`);
    if ((idx + 1) % 2 === 0) keyboard.row();
  });
  return keyboard;
}

export function registerWordHuntFeature(bot) {
  wordhuntComposer.command('wordhunt', async (ctx) => {
    const arg = (ctx.match || '').trim();
    await startWordHuntRound(ctx, bot, arg || null, false);
  });

  wordhuntComposer.command('wordhunthard', async (ctx) => {
    const arg = (ctx.match || '').trim();
    await startWordHuntRound(ctx, bot, arg || null, true);
  });

  wordhuntComposer.command('wordhuntthemes', async (ctx) => {
    await ctx.reply('<b>Choose a Word Hunt Theme:</b>', {
      parse_mode: 'HTML',
      reply_markup: buildThemesKeyboard(),
    });
  });

  wordhuntComposer.command('wordhunthint', async (ctx) => {
    const chatId = String(ctx.chat.id);
    const session = activeWordHuntGames.get(chatId);
    if (!session) {
      return ctx.reply('No active Word Hunt game in this chat.');
    }

    let revealedAny = false;
    for (const w of session.words) {
      if (w.foundBy) continue;
      const unrevealed = [];
      for (let i = 0; i < w.word.length; i++) {
        if (!w.revealedIndices.has(i)) unrevealed.push(i);
      }
      if (unrevealed.length > 0) {
        const pick = unrevealed[Math.floor(Math.random() * unrevealed.length)];
        w.revealedIndices.add(pick);
        revealedAny = true;
      }
    }

    if (!revealedAny) {
      return ctx.reply('All letters are already revealed!');
    }

    if (session.gridMessageId) {
      await ctx.api
        .editMessageCaption(chatId, session.gridMessageId, {
          caption: buildGridCaption(session),
          parse_mode: 'HTML',
        })
        .catch(() => {});
    }
    await ctx.reply('💡 Hint revealed on the grid caption!');
  });

  wordhuntComposer.command('wordhuntend', async (ctx) => {
    const chatId = String(ctx.chat.id);
    const session = activeWordHuntGames.get(chatId);
    if (!session) {
      return ctx.reply('No active Word Hunt game in this chat.');
    }

    const isPrivate = ctx.chat?.type === 'private';
    const isHost = session.startedBy && String(ctx.from?.id) === session.startedBy;
    if (!isPrivate && !isHost) {
      const allowed = await isGroupAdmin(ctx);
      if (!allowed) {
        return ctx.reply('Only the game host or group admins can end a Word Hunt round early.');
      }
    }
    await finishWordHuntGame(bot, chatId, 'ended');
  });

  wordhuntComposer.command('wordhuntlb', async (ctx) => {
    if (ctx.chat?.type === 'private') {
      const rows = await getWordHuntGlobalLeaderboard(10);
      if (!rows || rows.length === 0) {
        return ctx.reply('No global Word Hunt scores recorded yet.');
      }
      const lines = rows.map(
        (r, i) => `${i + 1}. <b>${escapeHtml(r.display_name || 'Player')}</b> — ${r.points} pts (${r.words_found} words, ${r.games_won} wins)`
      );
      return ctx.reply(
        ['<b>🌍 Word Hunt Global Leaderboard</b>', '<i>(Group leaderboard is shown when run inside a group)</i>', '─────────────────────────────', ...lines].join('\n'),
        { parse_mode: 'HTML' }
      );
    }
    const rows = await getWordHuntGroupLeaderboard(ctx.chat.id, 10);
    if (!rows || rows.length === 0) {
      return ctx.reply('No Word Hunt scores recorded in this group yet.');
    }
    const lines = rows.map(
      (r, i) => `${i + 1}. <b>${escapeHtml(r.display_name || 'Player')}</b> — ${r.points} pts (${r.words_found} words, ${r.games_won} wins)`
    );
    await ctx.reply(['<b>🏆 Word Hunt Group Leaderboard</b>', '─────────────────────────────', ...lines].join('\n'), {
      parse_mode: 'HTML',
    });
  });

  wordhuntComposer.command('wordhuntglobal', async (ctx) => {
    const rows = await getWordHuntGlobalLeaderboard(10);
    if (!rows || rows.length === 0) {
      return ctx.reply('No global Word Hunt scores recorded yet.');
    }
    const lines = rows.map(
      (r, i) => `${i + 1}. <b>${escapeHtml(r.display_name || 'Player')}</b> — ${r.points} pts (${r.words_found} words, ${r.games_won} wins)`
    );
    await ctx.reply(['<b>🌍 Word Hunt Global Leaderboard</b>', '─────────────────────────────', ...lines].join('\n'), {
      parse_mode: 'HTML',
    });
  });

  wordhuntComposer.command('wordhuntstats', async (ctx) => {
    const userId = ctx.from?.id;
    if (!userId) return;
    const stats = await getWordHuntPlayerStats(ctx.chat.id, userId);
    const lines = [
      `<b>📊 Word Hunt Stats — ${escapeHtml(ctx.from.first_name || 'Player')}</b>`,
      '─────────────────────────────',
      `<b>This Chat:</b> ${stats.group.points} pts • ${stats.group.words_found} words • ${stats.group.games_won} wins`,
      `<b>Global:</b> ${stats.global.points} pts • ${stats.global.words_found} words • ${stats.global.games_won} wins`,
    ];
    await ctx.reply(lines.join('\n'), { parse_mode: 'HTML' });
  });

  wordhuntComposer.command('wordhuntreset', async (ctx) => {
    if (ctx.chat?.type !== 'group' && ctx.chat?.type !== 'supergroup') return;
    const allowed = await isGroupAdmin(ctx);
    if (!allowed) {
      return ctx.reply('Only group admins can reset Word Hunt scores.');
    }
    await resetWordHuntGroupScores(ctx.chat.id);
    scheduleDebouncedBackup(bot);
    await ctx.reply('Word Hunt scores for this group have been reset.');
  });

  // Inline callbacks: Two-step Theme -> Mode Picker
  wordhuntComposer.callbackQuery(/^wh:theme:([a-z0-9_]+)$/, async (ctx) => {
    const themeKey = ctx.match[1];
    const theme = WORDHUNT_THEMES[themeKey];
    if (!theme) {
      return ctx.answerCallbackQuery({ text: 'Theme not found.', show_alert: true });
    }

    await ctx.answerCallbackQuery();
    const keyboard = new InlineKeyboard()
      .text('🟢 Easy', `wh:start:${themeKey}:easy`)
      .text('🔴 Hard', `wh:start:${themeKey}:hard`)
      .row()
      .text('⬅️ Back to Themes', 'wh:themes');

    await ctx
      .editMessageText(`<b>Theme: ${escapeHtml(theme.label)}</b> — Choose difficulty:`, {
        parse_mode: 'HTML',
        reply_markup: keyboard,
      })
      .catch(() => {});
  });

  wordhuntComposer.callbackQuery('wh:themes', async (ctx) => {
    await ctx.answerCallbackQuery();
    await ctx
      .editMessageText('<b>Choose a Word Hunt Theme:</b>', {
        parse_mode: 'HTML',
        reply_markup: buildThemesKeyboard(),
      })
      .catch(() => {});
  });

  wordhuntComposer.callbackQuery(/^wh:start:([a-z0-9_]+):(easy|hard)$/, async (ctx) => {
    const themeKey = ctx.match[1];
    const hardMode = ctx.match[2] === 'hard';
    await ctx.answerCallbackQuery();
    await ctx.deleteMessage().catch(() => {});
    await startWordHuntRound(ctx, bot, themeKey, hardMode);
  });

  wordhuntComposer.callbackQuery(/^wh:new:(easy|hard)$/, async (ctx) => {
    const hardMode = ctx.match[1] === 'hard';
    await ctx.answerCallbackQuery();
    await startWordHuntRound(ctx, bot, null, hardMode);
  });

  wordhuntComposer.callbackQuery(/^wh:board:(.+)$/, async (ctx) => {
    const targetChatId = ctx.match[1];
    await ctx.answerCallbackQuery();

    if (ctx.chat?.type === 'private' || Number(targetChatId) > 0) {
      const rows = await getWordHuntGlobalLeaderboard(10);
      if (!rows || rows.length === 0) {
        return ctx.reply('No global Word Hunt scores recorded yet.');
      }
      const lines = rows.map(
        (r, i) => `${i + 1}. <b>${escapeHtml(r.display_name || 'Player')}</b> — ${r.points} pts (${r.words_found} words, ${r.games_won} wins)`
      );
      return ctx.reply(['<b>🌍 Word Hunt Global Leaderboard</b>', '─────────────────────────────', ...lines].join('\n'), {
        parse_mode: 'HTML',
      });
    }

    const rows = await getWordHuntGroupLeaderboard(targetChatId, 10);
    if (!rows || rows.length === 0) {
      return ctx.reply('No Word Hunt scores recorded in this group yet.');
    }
    const lines = rows.map(
      (r, i) => `${i + 1}. <b>${escapeHtml(r.display_name || 'Player')}</b> — ${r.points} pts (${r.words_found} words)`
    );
    await ctx.reply(['<b>🏆 Word Hunt Group Leaderboard</b>', '─────────────────────────────', ...lines].join('\n'), {
      parse_mode: 'HTML',
    });
  });

  // Plain-text word guess listener for active group or DM rounds
  wordhuntComposer.on('message:text', async (ctx, next) => {
    const chatType = ctx.chat?.type;
    if (chatType !== 'group' && chatType !== 'supergroup' && chatType !== 'private') {
      return next();
    }
    if (ctx.from?.is_bot) return next();

    const chatId = String(ctx.chat.id);
    const session = activeWordHuntGames.get(chatId);
    if (!session) return next();

    const raw = ctx.message.text.trim();
    if (!raw || raw.startsWith('/') || !/^[a-zA-Z]{4,8}$/.test(raw)) {
      return next();
    }

    const guess = raw.toUpperCase();
    const match = session.words.find((w) => w.word === guess);

    if (!match) {
      // Not in the word list: ignore silently and let downstream handlers continue
      return next();
    }

    if (match.foundBy) {
      await ctx.reply(`<b>${escapeHtml(guess)}</b> was already found by ${escapeHtml(match.foundByName)}!`, {
        parse_mode: 'HTML',
        reply_parameters: { message_id: ctx.message.message_id },
      });
      return;
    }

    const finderId = String(ctx.from.id);
    const finderName = ctx.from.first_name || ctx.from.username || 'Player';

    if (session.lastFinderId === finderId) {
      session.comboCount += 1;
    } else {
      session.lastFinderId = finderId;
      session.comboCount = 1;
    }

    const rawBase = guess.length * 10;
    const basePts = session.hardMode ? Math.round(rawBase * 1.25) : rawBase;
    const comboBonus = session.comboCount > 1 ? (session.comboCount - 1) * 5 : 0;
    const totalPts = basePts + comboBonus;

    match.foundBy = finderId;
    match.foundByName = finderName;

    const prev = session.scores.get(finderId) || {
      userId: finderId,
      displayName: finderName,
      points: 0,
      wordsFound: 0,
    };
    prev.displayName = finderName;
    prev.points += totalPts;
    prev.wordsFound += 1;
    session.scores.set(finderId, prev);

    const comboBadge = session.comboCount > 1 ? ` 🔥 <b>${session.comboCount}x Combo!</b>` : '';
    const gridUrl = buildGridMessageUrl(ctx.chat, session.gridMessageId);
    const replyMarkup = gridUrl
      ? new InlineKeyboard().url('🔎 Go to Grid', gridUrl)
      : undefined;

    await ctx.reply(
      `⭐ <b>${escapeHtml(finderName)}</b> found <b>${guess}</b>! +${totalPts} pts${comboBadge}`,
      {
        parse_mode: 'HTML',
        reply_markup: replyMarkup,
        reply_parameters: { message_id: ctx.message.message_id },
      }
    );

    // Update grid image & caption
    try {
      const updatedPng = await renderWordHuntGridPng({
        grid: session.grid,
        themeLabel: session.themeLabel,
        words: session.words,
      });

      await ctx.api.editMessageMedia(
        chatId,
        session.gridMessageId,
        {
          type: 'photo',
          media: new InputFile(updatedPng, 'wordhunt.png'),
          caption: buildGridCaption(session),
          parse_mode: 'HTML',
        }
      );
    } catch (err) {
      console.warn('[wordhunt] Failed to update grid media:', err.message);
    }

    // Check if all words have been found
    if (session.words.every((w) => w.foundBy)) {
      await finishWordHuntGame(bot, chatId, 'all_found');
    }
  });

  bot.use(wordhuntComposer);
}
