import { Composer, InlineKeyboard } from 'grammy';
import {
  addBits,
  recordSpellingBeeWord,
  recordSpellingBeeWin,
  getSpellingBeeLeaderboard,
} from '../db.js';
import { scheduleDebouncedBackup } from '../admin/backup.js';
import { SPELLING_BEE_DICT, SPELLING_BEE_WORDS } from './data/spellingBeeWords.js';

const beeComposer = new Composer();

const TARGET_WORDS = 20;
const POOL_SIZE = 8;
const VOWELS = 'AEIOU';
const CONSONANTS = 'BCDFGHJKLMNPQRSTVWXYZ';
const WEIGHTED_CONSONANTS = 'RSTLNCDMPBGHFWKYV';

// Active games: chatId (string) -> GameState
const activeBeeGames = new Map();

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

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function scoreForLength(len) {
  if (len <= 2) return 0;
  if (len === 3) return 1;
  if (len === 4) return 2;
  if (len === 5) return 4;
  if (len === 6) return 7;
  if (len === 7) return 12;
  return 20; // 8–12 letters
}

function canBuildFromPool(word, poolSet) {
  for (let i = 0; i < word.length; i++) {
    if (!poolSet.has(word[i])) return false;
  }
  return true;
}

function countValidWords(letters) {
  const poolSet = new Set(letters.map((c) => c.toLowerCase()));
  let count = 0;
  for (const w of SPELLING_BEE_WORDS) {
    if (w.length < 3 || w.length > 12) continue;
    if (canBuildFromPool(w, poolSet)) {
      count++;
      if (count >= 25) return count;
    }
  }
  return count;
}

function generateLetterPool() {
  for (let attempt = 0; attempt < 60; attempt++) {
    const chosen = new Set();
    const vowelCount = Math.random() < 0.5 ? 2 : 3;

    const shuffledVowels = shuffle(VOWELS.split(''));
    for (let i = 0; i < vowelCount; i++) {
      chosen.add(shuffledVowels[i]);
    }

    const shuffledWeighted = shuffle(WEIGHTED_CONSONANTS.split(''));
    for (const c of shuffledWeighted) {
      if (chosen.size >= POOL_SIZE - 1) break;
      chosen.add(c);
    }

    const shuffledAllCons = shuffle(CONSONANTS.split(''));
    for (const c of shuffledAllCons) {
      if (chosen.size >= POOL_SIZE) break;
      chosen.add(c);
    }

    const letters = shuffle(Array.from(chosen));
    if (countValidWords(letters) >= 20) {
      return letters;
    }
  }

  // Guaranteed rich fallback pool
  return shuffle(['A', 'E', 'I', 'R', 'S', 'T', 'L', 'N']);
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

function renderGameBoard(game, lastEntry = null) {
  const lettersLine = game.letters.map((l) => `<b>${l}</b>`).join('  ');
  const lines = [
    '<b>🐝 SPELLING BEE</b>',
    '─────────────────────────────',
    `Letters:  ${lettersLine}`,
    `Total: <b>${game.foundWords.size}/${TARGET_WORDS}</b>`,
    '',
    '<i>Send any 3–12 letter word using only these letters (repeats allowed).</i>',
  ];

  if (lastEntry) {
    lines.splice(
      4,
      0,
      `Latest: <b>${lastEntry.word.toUpperCase()}</b> by ${userLink(lastEntry.userId, lastEntry.name)} (+${lastEntry.pts} ⌬)`
    );
  }

  return lines.join('\n');
}

function renderRecap(game, endedEarly = false) {
  const players = Array.from(game.scores.values()).sort(
    (a, b) => b.points - a.points || b.words - a.words
  );
  const medals = ['🥇', '🥈', '🥉'];
  const scoreLines =
    players.length === 0
      ? ['<i>No words were found this round.</i>']
      : players.slice(0, 10).map((p, idx) => {
          const prefix = medals[idx] || `${idx + 1}.`;
          const wWord = p.words === 1 ? 'word' : 'words';
          return `${prefix} ${userLink(p.userId, p.name)} — <b>${p.points} pts</b> (${p.words} ${wWord})`;
        });

  const title = endedEarly ? '<b>🐝 SPELLING BEE ENDED</b>' : '<b>🐝 SPELLING BEE COMPLETE!</b>';
  const longestLine = game.longestWord
    ? `<b>Longest Word:</b> ${game.longestWord.toUpperCase()} (${game.longestWord.length} letters) — ${userLink(game.longestBy?.userId, game.longestBy?.name)}`
    : '<b>Longest Word:</b> —';

  return [
    title,
    '─────────────────────────────',
    `<b>Letters:</b> ${game.letters.join(' ')}`,
    `<b>Words Found:</b> ${game.foundWords.size}/${TARGET_WORDS}`,
    longestLine,
    '',
    '<b>Top Scorers:</b>',
    ...scoreLines,
    '',
    '<i>Start another round with /bee or check /beelb!</i>',
  ].join('\n');
}

async function finishGame(game, api, bot, endedEarly = false) {
  if (!game || game.ended) return;
  game.ended = true;
  activeBeeGames.delete(game.chatId);

  const players = Array.from(game.scores.values()).sort(
    (a, b) => b.points - a.points || b.words - a.words
  );

  if (players.length > 0 && players[0].points > 0) {
    const topScore = players[0].points;
    const winners = players.filter((p) => p.points === topScore);
    await Promise.all(
      winners.map((w) =>
        recordSpellingBeeWin({
          chatId: game.chatId,
          userId: w.userId,
          username: w.username,
          firstName: w.name,
        }).catch(() => {})
      )
    );
    scheduleDebouncedBackup(bot);
  }

  await api
    .sendMessage(game.chatId, renderRecap(game, endedEarly), {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    })
    .catch((err) => console.error('[SpellingBee] Failed to send recap:', err.message));
}

function buildBoardMessageUrl(chat, messageId) {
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

function buildLeaderboardKeyboard(chatId, activeView = 'group') {
  const isGroup = activeView === 'group';
  const target = chatId || 'global';
  return new InlineKeyboard()
    .text(isGroup ? '• 👥 Group •' : '👥 Group', `bee:lb:group:${target}`)
    .text(!isGroup ? '• 🌍 Global •' : '🌍 Global', `bee:lb:global:${target}`);
}

async function renderBeeLeaderboard(chatId, viewMode = 'group') {
  const isGroup = viewMode === 'group' && chatId && chatId !== 'global' && String(chatId).startsWith('-');
  const rows = await getSpellingBeeLeaderboard(isGroup ? chatId : null, 10);
  const scopeLabel = isGroup ? 'GROUP' : 'GLOBAL';
  const keyboard = buildLeaderboardKeyboard(chatId, isGroup ? 'group' : 'global');

  if (!rows || rows.length === 0) {
    return {
      text: [
        `<b>🐝 SPELLING BEE LEADERBOARD — ${scopeLabel}</b>`,
        '─────────────────────────────',
        'No Spelling Bee stats recorded yet. Start a round with /bee!',
      ].join('\n'),
      keyboard,
    };
  }

  const medals = ['🥇', '🥈', '🥉'];
  const lines = rows.map((r, idx) => {
    const prefix = medals[idx] || `${idx + 1}.`;
    const name = r.first_name || (r.username ? `@${r.username}` : 'Player');
    const best = r.best_word ? ` • Best: ${escapeHtml(String(r.best_word).toUpperCase())}` : '';
    return `${prefix} ${userLink(r.user_id, name)} — <b>${r.points} pts</b> (${r.words_found} words${best})`;
  });

  return {
    text: [
      `<b>🐝 SPELLING BEE LEADERBOARD — ${scopeLabel}</b>`,
      '─────────────────────────────',
      ...lines,
    ].join('\n'),
    keyboard,
  };
}

export function registerSpellingBeeFeature(bot) {
  // /spellingbee (alias /bee) — works in both DMs and groups
  beeComposer.command(['spellingbee', 'bee'], async (ctx) => {
    const chatId = String(ctx.chat.id);
    if (activeBeeGames.has(chatId)) {
      return ctx.reply('⚠️ A Spelling Bee round is already active here! Use /spellingbeeend (/beeend) to stop it.');
    }

    const letters = generateLetterPool();
    const game = {
      chatId,
      chatUsername: ctx.chat?.username || null,
      starterId: ctx.from?.id,
      letters,
      poolSet: new Set(letters.map((c) => c.toLowerCase())),
      foundWords: new Set(),
      scores: new Map(), // userId -> { userId, name, username, points, words }
      longestWord: '',
      longestBy: null,
      messageId: null,
      ended: false,
    };

    activeBeeGames.set(chatId, game);
    const sent = await ctx.reply(renderGameBoard(game), { parse_mode: 'HTML' });
    game.messageId = sent.message_id;
  });

  // /spellingbeeend (alias /beeend)
  beeComposer.command(['spellingbeeend', 'beeend'], async (ctx) => {
    const chatId = String(ctx.chat?.id || '');
    const game = activeBeeGames.get(chatId);
    if (!game) {
      return ctx.reply('No active Spelling Bee round in this chat.');
    }

    const isPrivate = ctx.chat?.type === 'private';
    const isStarter = ctx.from?.id === game.starterId;
    if (!isPrivate && !isStarter) {
      const admin = await isGroupAdmin(ctx.api, chatId, ctx.from?.id);
      if (!admin) {
        return ctx.reply('Only the game starter or group admins can end the active round.');
      }
    }

    await finishGame(game, ctx.api, bot, true);
  });

  // /spellingbeeleaderboard (alias /beelb)
  beeComposer.command(['spellingbeeleaderboard', 'beelb'], async (ctx) => {
    const chatId = ctx.chat?.id ? String(ctx.chat.id) : null;
    const isPrivate = ctx.chat?.type === 'private';
    const { text, keyboard } = await renderBeeLeaderboard(chatId, isPrivate ? 'global' : 'group');
    await ctx.reply(text, {
      parse_mode: 'HTML',
      reply_markup: keyboard,
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  });

  // /spellingbeerules (alias /beerules)
  beeComposer.command(['spellingbeerules', 'beerules'], async (ctx) => {
    const text = [
      '<b>🐝 Spelling Bee Rules</b>',
      '─────────────────────────────',
      '• Each round gives <b>8 letters</b> (2–3 vowels guaranteed).',
      '• Send any <b>3–12 letter</b> English word using only those letters (letter repetition allowed!).',
      `• Round ends automatically when <b>${TARGET_WORDS}</b> valid words are found (or via /spellingbeeend).`,
      '',
      '<b>Scoring &amp; Bits (⌬):</b>',
      '• 3 letters: <b>1</b>  |  4 letters: <b>2</b>',
      '• 5 letters: <b>4</b>  |  6 letters: <b>7</b>',
      '• 7 letters: <b>12</b>  |  8–12 letters: <b>20</b>',
      '',
      '<i>Start with /spellingbee (/bee) • Leaderboard: /beelb</i>',
    ].join('\n');
    await ctx.reply(text, { parse_mode: 'HTML' });
  });

  // Leaderboard toggle callback
  beeComposer.callbackQuery(/^bee:lb:(group|global):(.+)$/, async (ctx) => {
    const view = ctx.match[1];
    const target = ctx.match[2];
    await ctx.answerCallbackQuery();
    const { text, keyboard } = await renderBeeLeaderboard(target, view);
    await ctx
      .editMessageText(text, {
        parse_mode: 'HTML',
        reply_markup: keyboard,
        link_preview_options: { is_disabled: true },
        disable_web_page_preview: true,
      })
      .catch(() => {});
  });

  // Plain-text guess listener (works in both DMs and groups; runs before AI chat handler)
  beeComposer.on('message:text', async (ctx, next) => {
    if (!ctx.from || ctx.from.is_bot) {
      return next();
    }

    const chatId = String(ctx.chat.id);
    const game = activeBeeGames.get(chatId);
    if (!game || game.ended) {
      return next();
    }

    const raw = ctx.message.text.trim();
    if (!raw || raw.startsWith('/') || /\s/.test(raw) || !/^[a-zA-Z]+$/.test(raw)) {
      return next();
    }

    const word = raw.toLowerCase();
    if (word.length < 3 || word.length > 12) {
      return next();
    }

    // Invalid letters outside pool or not in local dictionary -> silently ignore
    if (!canBuildFromPool(word, game.poolSet) || !SPELLING_BEE_DICT.has(word)) {
      return next();
    }

    // Valid word already found this round
    if (game.foundWords.has(word)) {
      await ctx.reply(`⚠️ "${word.toUpperCase()}" was already found.`, {
        reply_parameters: { message_id: ctx.message.message_id },
      }).catch(() => {});
      return;
    }

    // Valid new word!
    game.foundWords.add(word);
    const pts = scoreForLength(word.length);
    const userId = ctx.from.id;
    const name = ctx.from.first_name || ctx.from.username || 'Player';
    const username = ctx.from.username || '';

    if (!game.scores.has(userId)) {
      game.scores.set(userId, { userId, name, username, points: 0, words: 0 });
    }
    const rec = game.scores.get(userId);
    rec.points += pts;
    rec.words += 1;

    if (word.length > game.longestWord.length) {
      game.longestWord = word;
      game.longestBy = { userId, name };
    }

    // Credit Bits (⌬) & Spelling Bee leaderboard stats asynchronously
    addBits(userId, username, name, pts).catch(() => {});
    recordSpellingBeeWord({
      chatId,
      userId,
      username,
      firstName: name,
      points: pts,
      word,
    }).catch(() => {});
    scheduleDebouncedBackup(bot);

    // Update live game message
    const lastEntry = { word, userId, name, pts };
    if (game.messageId) {
      await ctx.api
        .editMessageText(chatId, game.messageId, renderGameBoard(game, lastEntry), {
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
          disable_web_page_preview: true,
        })
        .catch(() => {});
    }

    // Reply directly to the player's guess with a jump-back button to the board (groups only)
    const boardUrl = buildBoardMessageUrl(
      { id: ctx.chat.id, type: ctx.chat.type, username: game.chatUsername || ctx.chat.username },
      game.messageId
    );
    const replyMarkup = boardUrl
      ? new InlineKeyboard().url('🔤 View Letters', boardUrl)
      : undefined;

    await ctx
      .reply(
        `✅ <b>${word.toUpperCase()}</b> — +${pts} pts (+${pts} ⌬ Bits) • ${game.foundWords.size}/${TARGET_WORDS}`,
        {
          parse_mode: 'HTML',
          reply_markup: replyMarkup,
          reply_parameters: { message_id: ctx.message.message_id },
        }
      )
      .catch(() => {});

    // Auto-end when 20/20 words found
    if (game.foundWords.size >= TARGET_WORDS) {
      await finishGame(game, ctx.api, bot, false);
    }
  });

  bot.use(beeComposer);
}
