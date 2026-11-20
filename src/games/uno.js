import crypto from 'crypto';
import { Composer, InlineKeyboard } from 'grammy';
import {
  getUserEconomy,
  addBits,
  awardDuelPot,
  lockUnoPotEscrow,
  refundUnoWagers,
  recordUnoResult,
  getGroupUnoLeaderboard,
  toggleUnoNotification,
  getUnoSubscribers,
  getUnoGroupSettings,
  setUnoGroupSettings,
} from '../db.js';

export const unoComposer = new Composer();

// Active games: chatId -> UnoGameSession
export const activeUnoGames = new Map();

// Quick lookup: userId -> chatId
export const userUnoGameMap = new Map();

const DEV_FOOTER = 'dev: <a href="https://t.me/souldumpp">Soul</a>';
const CASUAL_WINNER_PRIZE = 50; // Bits awarded to winner of a free/casual match
const MIN_PLAYERS = 2;
const MAX_PLAYERS = 8;
const LOBBY_IDLE_TIMEOUT_MS = 15 * 60 * 1000; // 15 mins
export const UNO_STICKER_SET_NAME = 'clone_8082384129_snite_by_ChanchalStkBot';

/**
 * Global Sticker Map: card key -> sticker file_id
 * Order in classic UNO set (54 bright cards, 54 greyed cards, then special action stickers):
 */
export const CARD_KEYS_ORDER = [
  'b_0', 'b_1', 'b_2', 'b_3', 'b_4', 'b_5', 'b_6', 'b_7', 'b_8', 'b_9', 'b_draw', 'b_skip', 'b_reverse',
  'g_0', 'g_1', 'g_2', 'g_3', 'g_4', 'g_5', 'g_6', 'g_7', 'g_8', 'g_9', 'g_draw', 'g_skip', 'g_reverse',
  'r_0', 'r_1', 'r_2', 'r_3', 'r_4', 'r_5', 'r_6', 'r_7', 'r_8', 'r_9', 'r_draw', 'r_skip', 'r_reverse',
  'y_0', 'y_1', 'y_2', 'y_3', 'y_4', 'y_5', 'y_6', 'y_7', 'y_8', 'y_9', 'y_draw', 'y_skip', 'y_reverse',
  'draw_four', 'colorchooser'
];

export const unoStickers = {
  loaded: false,
  bright: new Map(), // cardKey -> file_id
  dimmed: new Map(), // cardKey -> file_id
  draw: null,        // file_id
  pass: null,        // file_id
  info: null,        // file_id
};

/**
 * Initialize and cache UNO stickers from the Telegram sticker set.
 */
export async function initUnoStickers(api) {
  if (unoStickers.loaded) return true;
  try {
    const set = await api.getStickerSet(UNO_STICKER_SET_NAME);
    if (!set || !set.stickers || set.stickers.length < 108) {
      console.warn(`[Uno Stickers] Sticker set ${UNO_STICKER_SET_NAME} has unexpected count: ${set?.stickers?.length}`);
      return false;
    }

    // 0..53: Bright normal cards
    for (let i = 0; i < 54; i++) {
      const key = CARD_KEYS_ORDER[i];
      unoStickers.bright.set(key, set.stickers[i].file_id);
    }

    // 54..107: Dimmed unplayable cards
    for (let i = 0; i < 54; i++) {
      const key = CARD_KEYS_ORDER[i];
      unoStickers.dimmed.set(key, set.stickers[54 + i].file_id);
    }

    // Special stickers (108..118)
    // 108: ? Info icon
    unoStickers.info = set.stickers[108]?.file_id || set.stickers[0]?.file_id;
    // 111 (or 110): Action stickers (Draw & Pass)
    unoStickers.draw = set.stickers[110]?.file_id || set.stickers[112]?.file_id || set.stickers[108]?.file_id;
    unoStickers.pass = set.stickers[111]?.file_id || set.stickers[109]?.file_id;

    unoStickers.loaded = true;
    console.log(`[Uno Stickers] Loaded ${set.stickers.length} stickers from ${UNO_STICKER_SET_NAME} successfully.`);
    return true;
  } catch (err) {
    console.warn(`[Uno Stickers] Could not load sticker set ${UNO_STICKER_SET_NAME}: ${err.message}`);
    return false;
  }
}

/**
 * Helper to get a card's key string (e.g. 'r_7', 'b_skip', 'colorchooser', 'draw_four')
 */
export function getCardKey(card) {
  if (!card) return 'colorchooser';
  if (card.color === 'wild') {
    return card.value === 'wild4' ? 'draw_four' : 'colorchooser';
  }
  const colorPrefix = card.color[0]; // 'r', 'g', 'b', 'y'
  if (card.value === 'draw2') return `${colorPrefix}_draw`;
  if (card.value === 'skip') return `${colorPrefix}_skip`;
  if (card.value === 'reverse') return `${colorPrefix}_reverse`;
  return `${colorPrefix}_${card.value}`;
}

export function getCardSticker(card, isPlayable = true) {
  const key = getCardKey(card);
  if (isPlayable) {
    return unoStickers.bright.get(key) || null;
  }
  return unoStickers.dimmed.get(key) || unoStickers.bright.get(key) || null;
}

// UNO Colors & Emojis
export const COLORS = {
  red: { name: 'Red', emoji: '🟥' },
  yellow: { name: 'Yellow', emoji: '🟨' },
  green: { name: 'Green', emoji: '🟩' },
  blue: { name: 'Blue', emoji: '🟦' },
  wild: { name: 'Wild', emoji: '🌈' },
};

export const VALUE_EMOJIS = {
  skip: '🚫',
  reverse: '🔄',
  draw2: '+2',
  wild: '🌈',
  wild4: '🔥+4',
};

function escapeHtml(text) {
  if (!text) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function userMentionLink(userId, name) {
  const safeName = escapeHtml(name || 'Player');
  if (!userId) return safeName;
  return `<a href="tg://user?id=${userId}">${safeName}</a>`;
}

export function formatCard(card) {
  if (!card) return 'None';
  const cInfo = COLORS[card.color] || COLORS.wild;
  const valStr = VALUE_EMOJIS[card.value] || card.value;
  if (card.color === 'wild') {
    return card.value === 'wild4' ? '🔥 Wild +4' : '🌈 Wild';
  }
  return `${cInfo.emoji} ${cInfo.name} ${valStr}`;
}

/**
 * Deck Builder based on mode: 'classic', 'fast', 'wild'
 */
function createDeck(mode = 'classic') {
  const deck = [];
  const standardColors = ['red', 'yellow', 'green', 'blue'];

  if (mode === 'wild') {
    for (const color of standardColors) {
      deck.push({ color, value: '0' });
      for (let n = 1; n <= 9; n++) {
        deck.push({ color, value: String(n) });
      }
      deck.push({ color, value: 'skip' });
      deck.push({ color, value: 'reverse' });
      deck.push({ color, value: 'draw2' });
      deck.push({ color, value: 'draw2' });
    }
    for (let i = 0; i < 8; i++) {
      deck.push({ color: 'wild', value: 'wild' });
      deck.push({ color: 'wild', value: 'wild4' });
    }
  } else if (mode === 'fast') {
    for (const color of standardColors) {
      deck.push({ color, value: '0' });
      for (let n = 1; n <= 5; n++) {
        deck.push({ color, value: String(n) });
      }
      for (let i = 0; i < 2; i++) {
        deck.push({ color, value: 'skip' });
        deck.push({ color, value: 'reverse' });
        deck.push({ color, value: 'draw2' });
      }
    }
    for (let i = 0; i < 4; i++) {
      deck.push({ color: 'wild', value: 'wild' });
      deck.push({ color: 'wild', value: 'wild4' });
    }
  } else {
    for (const color of standardColors) {
      deck.push({ color, value: '0' });
      for (let n = 1; n <= 9; n++) {
        deck.push({ color, value: String(n) });
        deck.push({ color, value: String(n) });
      }
      for (let i = 0; i < 2; i++) {
        deck.push({ color, value: 'skip' });
        deck.push({ color, value: 'reverse' });
        deck.push({ color, value: 'draw2' });
      }
    }
    for (let i = 0; i < 4; i++) {
      deck.push({ color: 'wild', value: 'wild' });
      deck.push({ color: 'wild', value: 'wild4' });
    }
  }

  // Shuffle Fisher-Yates
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }

  return deck;
}

export function isCardPlayable(card, topCard, activeColor) {
  if (!card || !topCard) return false;
  if (card.color === 'wild') return true;
  if (card.color === activeColor) return true;
  if (card.value === topCard.value) return true;
  return false;
}

async function isAdmin(ctx, chatId, userId) {
  if (!chatId || !userId) return false;
  try {
    const member = await ctx.api.getChatMember(chatId, userId);
    return member.status === 'creator' || member.status === 'administrator';
  } catch (err) {
    return false;
  }
}

function cleanupUnoSession(session) {
  if (!session) return;
  if (session.idleTimer) clearTimeout(session.idleTimer);
  if (session.turnTimer) clearTimeout(session.turnTimer);

  for (const p of session.players) {
    userUnoGameMap.delete(p.id);
  }
  activeUnoGames.delete(session.chatId);
}

// ----------------- Lobby & Board Rendering -----------------

function renderLobbyCard(session) {
  const { mode, wager, players, host, joinOpen } = session;
  const pot = wager * players.length;
  const entryText = wager > 0 ? `${wager} Bits each (<b>Pot:</b> ${pot} Bits)` : `Free (<b>+${CASUAL_WINNER_PRIZE} Bits Prize</b>)`;
  const joinStatus = joinOpen ? '🟢 Open' : '🔴 Closed';

  const playerLines = players.map((p, idx) => {
    const isH = p.id === host.id ? ' <i>(Host)</i>' : '';
    return `${idx + 1}. ${userMentionLink(p.id, p.name)}${isH}`;
  }).join('\n');

  const text = [
    '<b>UNO CARD GAME — LOBBY</b>',
    '─────────────────────────────',
    `<b>Mode:</b> ${mode.toUpperCase()}  |  <b>Joins:</b> ${joinStatus}`,
    `<b>Entry Fee:</b> ${entryText}`,
    `<b>Host:</b> ${userMentionLink(host.id, host.name)}`,
    '',
    `<b>Players (${players.length}/${MAX_PLAYERS}):</b>`,
    playerLines || '<i>No players yet</i>',
    '',
    '<i>Tap <b>Join Game</b> below or type /joinuno. Host or admin can start with 2+ players.</i>',
    '─────────────────────────────',
    DEV_FOOTER,
  ].join('\n');

  const keyboard = new InlineKeyboard()
    .text('🃏 Join Game', `uno_join:${session.chatId}`)
    .text('Leave', `uno_leave:${session.chatId}`)
    .row()
    .text(`⚙️ Mode: ${mode.toUpperCase()}`, `uno_mode:${session.chatId}`)
    .text('▶️ Start Game', `uno_start:${session.chatId}`)
    .text('❌ Cancel', `uno_cancel:${session.chatId}`);

  return { text, keyboard };
}

export function renderGameBoard(session) {
  const { mode, pot, wager, topCard, activeColor, players, currentPlayerIndex, direction, pendingWildPlayerId, turnTimeout } = session;
  const currentPlayer = players[currentPlayerIndex];
  const activeColorObj = COLORS[activeColor] || COLORS.red;
  const activeColorEmoji = activeColorObj.emoji;

  const potText = wager > 0 ? `POT: ${pot} BITS` : `CASUAL (+${CASUAL_WINNER_PRIZE} BITS)`;
  const dirArrow = direction === 1 ? '➡️ Clockwise' : '⬅️ Counter-Clockwise';

  const playerStatusLines = players.map((p, idx) => {
    const isTurn = idx === currentPlayerIndex ? '👉 ' : '   ';
    const unoTag = p.hand.length === 1 ? (p.calledUno ? ' <i>[UNO! 📣]</i>' : ' <i>[🚨 1 CARD!]</i>') : '';
    return `${isTurn}<b>${escapeHtml(p.name)}</b> — ${p.hand.length} cards${unoTag}`;
  }).join('\n');

  const lines = [
    `<b>UNO — ${mode.toUpperCase()} (${potText})</b>`,
    '─────────────────────────────',
    `<b>Top Card:</b> ${formatCard(topCard)}`,
    `<b>Active Color:</b> ${activeColorEmoji} ${activeColorObj.name} (${dirArrow})`,
    `<b>Turn:</b> ${userMentionLink(currentPlayer.id, currentPlayer.name)} (${turnTimeout || 60}s)`,
    '',
    '<b>Players:</b>',
    playerStatusLines,
  ];

  if (session.lastActionText) {
    lines.push('');
    lines.push(`<i>${session.lastActionText}</i>`);
  }

  lines.push('─────────────────────────────');
  lines.push(DEV_FOOTER);

  const keyboard = new InlineKeyboard();

  // If waiting for wild color choice from current player
  if (pendingWildPlayerId) {
    keyboard
      .text('🟥 Red', `uno_pickcolor:${session.chatId}:red`)
      .text('🟨 Yellow', `uno_pickcolor:${session.chatId}:yellow`)
      .row()
      .text('🟩 Green', `uno_pickcolor:${session.chatId}:green`)
      .text('🟦 Blue', `uno_pickcolor:${session.chatId}:blue`)
      .row();
  }

  // Telegram native Make your choice! inline switcher
  keyboard.switchInlineQueryCurrentChat('Make your choice!', '');

  // UNO / Catch buttons
  const hasOneCardUncalled = players.some((p) => p.hand.length === 1 && !p.calledUno);
  const hasOneCardAny = players.some((p) => p.hand.length === 1);

  if (hasOneCardAny) {
    keyboard.row();
    keyboard.text('📣 Say UNO!', `uno_call:${session.chatId}`);
    if (hasOneCardUncalled) {
      keyboard.text('🚨 Catch!', `uno_catch:${session.chatId}`);
    }
  }

  return { text: lines.join('\n'), keyboard };
}

export function advanceTurn(session, steps = 1) {
  const numPlayers = session.players.length;
  session.currentPlayerIndex = (session.currentPlayerIndex + (session.direction * steps) % numPlayers + numPlayers) % numPlayers;
  session.hasDrawnThisTurn = false;
  session.pendingWildPlayerId = null;
}

export function drawCards(session, count = 1) {
  const drawn = [];
  for (let i = 0; i < count; i++) {
    if (session.deck.length === 0) {
      if (session.discardPile.length <= 1) {
        break;
      }
      const top = session.discardPile.pop();
      const rest = session.discardPile;
      session.discardPile = [top];
      for (let j = rest.length - 1; j > 0; j--) {
        const k = Math.floor(Math.random() * (j + 1));
        [rest[j], rest[k]] = [rest[k], rest[j]];
      }
      session.deck = rest;
    }
    if (session.deck.length > 0) {
      drawn.push(session.deck.pop());
    }
  }
  return drawn;
}

function resetTurnTimer(session, api) {
  if (session.turnTimer) {
    clearTimeout(session.turnTimer);
    session.turnTimer = null;
  }

  const timeoutMs = (session.turnTimeout || 60) * 1000;

  session.turnTimer = setTimeout(async () => {
    const s = activeUnoGames.get(session.chatId);
    if (!s || s.status !== 'playing') return;

    const currentP = s.players[s.currentPlayerIndex];
    if (!currentP) return;

    currentP.afkCount = (currentP.afkCount || 0) + 1;
    const drawn = drawCards(s, 1);
    if (drawn.length > 0) {
      currentP.hand.push(...drawn);
    }

    s.lastActionText = `⏰ ${escapeHtml(currentP.name)} timed out! Auto-drew 1 card. (Strike ${currentP.afkCount}/3)`;

    if (currentP.afkCount >= 3) {
      s.lastActionText = `🚪 ${escapeHtml(currentP.name)} was kicked for 3 AFK strikes!`;
      userUnoGameMap.delete(currentP.id);
      s.players.splice(s.currentPlayerIndex, 1);

      if (s.players.length < 2) {
        const winner = s.players[0];
        await handleUnoVictory(s, winner, api, 'Opponents all disconnected or timed out.');
        return;
      }

      s.currentPlayerIndex = s.currentPlayerIndex % s.players.length;
      s.hasDrawnThisTurn = false;
    } else {
      advanceTurn(s, 1);
    }

    const { text, keyboard } = renderGameBoard(s);
    try {
      await api.editMessageText(s.chatId, s.messageId, text, {
        parse_mode: 'HTML',
        reply_markup: keyboard,
        link_preview_options: { is_disabled: true },
        disable_web_page_preview: true,
      });
    } catch {}

    resetTurnTimer(s, api);
  }, timeoutMs);
}

async function handleUnoVictory(session, winner, api, reason = '') {
  session.status = 'finished';
  if (session.turnTimer) clearTimeout(session.turnTimer);

  const { chatId, messageId, pot, wager, players, mode } = session;
  const isWagerGame = wager > 0;
  const totalPrize = isWagerGame ? pot : CASUAL_WINNER_PRIZE;

  try {
    if (isWagerGame) {
      await awardDuelPot(winner.id, winner.username, winner.name, totalPrize);
    } else {
      await addBits(winner.id, totalPrize);
    }
    await recordUnoResult(chatId, winner, players);
  } catch (err) {
    console.error('[Uno] Failed to award payout:', err);
  }

  const winnerMention = userMentionLink(winner.id, winner.name);
  const winText = [
    `<b>🏆 UNO MATCH CONCLUDED — ${mode.toUpperCase()}</b>`,
    '─────────────────────────────',
    `👑 <b>Winner:</b> ${winnerMention}`,
    `💰 <b>Prize Awarded:</b> +${totalPrize} Bits!`,
    reason ? `<i>${reason}</i>` : `<i>${escapeHtml(winner.name)} played their last card!</i>`,
    '',
    '<b>Final Standings:</b>',
    ...players.map((p) => `• ${escapeHtml(p.name)} (${p.hand.length} cards remaining)`),
    '─────────────────────────────',
    DEV_FOOTER,
  ].join('\n');

  try {
    await api.editMessageText(chatId, messageId, winText, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  } catch {}

  cleanupUnoSession(session);
}

// ----------------- Command Handlers -----------------

/**
 * /uno [wager] or /newuno [wager]
 */
unoComposer.command(['uno', 'newuno'], async (ctx) => {
  try {
    if (ctx.chat?.type === 'private') {
      return ctx.reply('Sorry, UNO matches can only be played in group chats.', {
        reply_parameters: ctx.message?.message_id ? { message_id: ctx.message.message_id } : undefined,
      });
    }

    const chatId = String(ctx.chat.id);
    const hostUser = ctx.from;
    if (!hostUser) return;

    if (activeUnoGames.has(chatId)) {
      return ctx.reply('There is already an active UNO game or lobby in this chat!', {
        reply_parameters: { message_id: ctx.message.message_id },
      });
    }

    await initUnoStickers(ctx.api);

    let wager = 0;
    const match = (ctx.match || '').trim();
    if (match) {
      const parsed = parseInt(match, 10);
      if (!isNaN(parsed) && parsed > 0) {
        if (parsed < 10) {
          return ctx.reply('Minimum wager for an UNO match is 10 Bits (or leave blank for casual play).', {
            reply_parameters: { message_id: ctx.message.message_id },
          });
        }
        wager = parsed;
      }
    }

    if (wager > 0) {
      const eco = await getUserEconomy(hostUser.id);
      if ((eco?.bits || 0) < wager) {
        return ctx.reply(`You don't have enough Bits to host a ${wager} Bits UNO game (Balance: <b>${eco?.bits || 0} ⌬</b>).`, {
          parse_mode: 'HTML',
          reply_parameters: { message_id: ctx.message.message_id },
        });
      }
    }

    const groupSettings = await getUnoGroupSettings(chatId);
    const hostName = [hostUser.first_name, hostUser.last_name].filter(Boolean).join(' ') || hostUser.first_name || 'Host';

    const session = {
      chatId,
      messageId: null,
      host: { id: hostUser.id, name: hostName, username: hostUser.username || null },
      mode: groupSettings.mode || 'classic',
      joinOpen: groupSettings.joinOpen !== false,
      turnTimeout: groupSettings.turnTimeout || 60,
      wager,
      pot: wager,
      status: 'lobby',
      players: [
        { id: hostUser.id, name: hostName, username: hostUser.username || null, hand: [], calledUno: false, afkCount: 0 }
      ],
      deck: [],
      discardPile: [],
      topCard: null,
      activeColor: null,
      currentPlayerIndex: 0,
      direction: 1,
      hasDrawnThisTurn: false,
      pendingWildPlayerId: null,
      pendingWildValue: null,
      lastActionText: '',
      turnTimer: null,
      idleTimer: null,
      createdAt: Date.now(),
    };

    activeUnoGames.set(chatId, session);
    userUnoGameMap.set(hostUser.id, chatId);

    session.idleTimer = setTimeout(async () => {
      const s = activeUnoGames.get(chatId);
      if (s && s.status === 'lobby') {
        cleanupUnoSession(s);
        try {
          await ctx.api.editMessageText(
            chatId,
            s.messageId,
            '<b>UNO LOBBY CANCELLED</b>\n─────────────────────────────\n<i>Lobby closed due to 15 minutes of inactivity.</i>',
            { parse_mode: 'HTML' }
          );
        } catch {}
      }
    }, LOBBY_IDLE_TIMEOUT_MS);

    const { text, keyboard } = renderLobbyCard(session);
    const sent = await ctx.reply(text, {
      parse_mode: 'HTML',
      reply_markup: keyboard,
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });

    session.messageId = sent.message_id;

    // Notify opted-in subscribers
    getUnoSubscribers(chatId).then(async (subs) => {
      if (!subs || subs.length === 0) return;
      const otherSubs = subs.filter((s) => s.userId !== hostUser.id);
      if (otherSubs.length === 0) return;
      const mentions = otherSubs.map((s) => userMentionLink(s.userId, s.fullName || 'Player')).join(' ');
      await ctx.reply(`📢 <b>UNO Game Created!</b>\n${mentions}\nA new UNO match has been opened! Join with /joinuno`, {
        parse_mode: 'HTML',
      }).catch(() => {});
    }).catch(() => {});
  } catch (err) {
    console.error('[Uno] /uno error:', err);
    ctx.reply('Failed to open UNO lobby. Please try again.');
  }
});

/**
 * /joinuno
 */
unoComposer.command('joinuno', async (ctx) => {
  const chatId = String(ctx.chat?.id);
  const session = activeUnoGames.get(chatId);

  if (!session) {
    return ctx.reply('No active UNO lobby in this chat. Start one with /uno!', {
      reply_parameters: ctx.message?.message_id ? { message_id: ctx.message.message_id } : undefined,
    });
  }

  const user = ctx.from;
  if (!user || user.is_bot) return;

  if (session.status !== 'lobby' && !session.joinOpen) {
    return ctx.reply('This UNO lobby is currently closed to new joins.', {
      reply_parameters: { message_id: ctx.message.message_id },
    });
  }

  if (session.players.some((p) => p.id === user.id)) {
    return ctx.reply('You are already in this UNO game!', {
      reply_parameters: { message_id: ctx.message.message_id },
    });
  }

  if (session.players.length >= MAX_PLAYERS) {
    return ctx.reply('This UNO game is already full (8/8 players).', {
      reply_parameters: { message_id: ctx.message.message_id },
    });
  }

  if (session.wager > 0) {
    const eco = await getUserEconomy(user.id);
    if ((eco?.bits || 0) < session.wager) {
      return ctx.reply(`Insufficient Bits! You need ${session.wager} Bits to join.`, {
        reply_parameters: { message_id: ctx.message.message_id },
      });
    }
  }

  const pName = [user.first_name, user.last_name].filter(Boolean).join(' ') || user.first_name || 'Player';
  const newPlayer = {
    id: user.id,
    name: pName,
    username: user.username || null,
    hand: [],
    calledUno: false,
    afkCount: 0,
  };

  // If game is already playing and join is open, deal cards immediately
  if (session.status === 'playing') {
    const cardCount = session.mode === 'fast' ? 5 : 7;
    newPlayer.hand = drawCards(session, cardCount);
  }

  session.players.push(newPlayer);
  userUnoGameMap.set(user.id, chatId);

  if (session.status === 'lobby') {
    const { text, keyboard } = renderLobbyCard(session);
    try {
      await ctx.api.editMessageText(chatId, session.messageId, text, {
        parse_mode: 'HTML',
        reply_markup: keyboard,
        link_preview_options: { is_disabled: true },
        disable_web_page_preview: true,
      });
    } catch {}
  }

  await ctx.reply(`🃏 ${userMentionLink(user.id, pName)} joined the UNO game!`, {
    parse_mode: 'HTML',
    reply_parameters: { message_id: ctx.message.message_id },
  });
});

/**
 * /startuno
 */
unoComposer.command('startuno', async (ctx) => {
  const chatId = String(ctx.chat?.id);
  const session = activeUnoGames.get(chatId);

  if (!session || session.status !== 'lobby') {
    return ctx.reply('No pending UNO lobby in this chat to start.', {
      reply_parameters: ctx.message?.message_id ? { message_id: ctx.message.message_id } : undefined,
    });
  }

  const userId = ctx.from?.id;
  const isHost = userId === session.host.id;
  const authorized = isHost || (await isAdmin(ctx, chatId, userId));

  if (!authorized) {
    return ctx.reply('⚠️ Only the lobby host or a group administrator can start the game.', {
      reply_parameters: { message_id: ctx.message.message_id },
    });
  }

  await startGameSession(session, ctx.api, ctx);
});

/**
 * /leaveuno
 */
unoComposer.command('leaveuno', async (ctx) => {
  const chatId = String(ctx.chat?.id);
  const session = activeUnoGames.get(chatId);

  if (!session) {
    return ctx.reply('No active UNO game in this chat.', {
      reply_parameters: ctx.message?.message_id ? { message_id: ctx.message.message_id } : undefined,
    });
  }

  const userId = ctx.from?.id;
  const pIdx = session.players.findIndex((p) => p.id === userId);

  if (pIdx === -1) {
    return ctx.reply('You are not currently in this UNO game.', {
      reply_parameters: { message_id: ctx.message.message_id },
    });
  }

  if (session.status === 'lobby' && userId === session.host.id) {
    return ctx.reply('The host cannot leave a pending lobby. Use /killuno to cancel.', {
      reply_parameters: { message_id: ctx.message.message_id },
    });
  }

  const leavingPlayer = session.players[pIdx];
  session.players.splice(pIdx, 1);
  userUnoGameMap.delete(userId);

  if (session.status === 'lobby') {
    const { text, keyboard } = renderLobbyCard(session);
    try {
      await ctx.api.editMessageText(chatId, session.messageId, text, {
        parse_mode: 'HTML',
        reply_markup: keyboard,
        link_preview_options: { is_disabled: true },
        disable_web_page_preview: true,
      });
    } catch {}
  } else if (session.status === 'playing') {
    if (session.players.length < 2) {
      const winner = session.players[0];
      await handleUnoVictory(session, winner, ctx.api, `${escapeHtml(leavingPlayer.name)} left the game.`);
      return;
    }
    session.currentPlayerIndex = session.currentPlayerIndex % session.players.length;
    session.hasDrawnThisTurn = false;
    session.lastActionText = `🚪 ${escapeHtml(leavingPlayer.name)} left the match.`;
    const { text, keyboard } = renderGameBoard(session);
    try {
      await ctx.api.editMessageText(chatId, session.messageId, text, {
        parse_mode: 'HTML',
        reply_markup: keyboard,
        link_preview_options: { is_disabled: true },
        disable_web_page_preview: true,
      });
    } catch {}
    resetTurnTimer(session, ctx.api);
  }

  await ctx.reply(`👋 ${escapeHtml(leavingPlayer.name)} left the UNO match.`, {
    reply_parameters: { message_id: ctx.message.message_id },
  });
});

/**
 * /closeuno & /openuno
 */
unoComposer.command('closeuno', async (ctx) => {
  const chatId = String(ctx.chat?.id);
  const session = activeUnoGames.get(chatId);
  if (!session) return ctx.reply('No active UNO game in this chat.');

  const userId = ctx.from?.id;
  const authorized = userId === session.host.id || (await isAdmin(ctx, chatId, userId));
  if (!authorized) return ctx.reply('⚠️ Only the host or admin can close the lobby.');

  session.joinOpen = false;
  ctx.reply('🔒 UNO lobby has been closed to new joins.');
});

unoComposer.command('openuno', async (ctx) => {
  const chatId = String(ctx.chat?.id);
  const session = activeUnoGames.get(chatId);
  if (!session) return ctx.reply('No active UNO game in this chat.');

  const userId = ctx.from?.id;
  const authorized = userId === session.host.id || (await isAdmin(ctx, chatId, userId));
  if (!authorized) return ctx.reply('⚠️ Only the host or admin can open the lobby.');

  session.joinOpen = true;
  ctx.reply('🔓 UNO lobby has been reopened for joins.');
});

/**
 * /killuno
 */
unoComposer.command('killuno', async (ctx) => {
  const chatId = String(ctx.chat?.id);
  const session = activeUnoGames.get(chatId);

  if (!session) {
    return ctx.reply('No active UNO match running in this chat.', {
      reply_parameters: ctx.message?.message_id ? { message_id: ctx.message.message_id } : undefined,
    });
  }

  const userId = ctx.from?.id;
  const authorized = userId === session.host.id || (await isAdmin(ctx, chatId, userId));

  if (!authorized) {
    return ctx.reply('⚠️ Only the host or a group administrator can kill this UNO game.', {
      reply_parameters: { message_id: ctx.message.message_id },
    });
  }

  if (session.wager > 0 && session.status === 'playing') {
    await refundUnoWagers(session.players, session.wager);
  }

  cleanupUnoSession(session);

  try {
    if (session.messageId) {
      await ctx.api.editMessageText(
        chatId,
        session.messageId,
        '<b>UNO MATCH TERMINATED</b>\n─────────────────────────────\n<i>Game killed by host/admin. Any escrowed buy-ins have been refunded.</i>',
        { parse_mode: 'HTML' }
      );
    }
  } catch {}

  await ctx.reply('UNO match has been terminated and cleared.', {
    reply_parameters: { message_id: ctx.message.message_id },
  });
});

/**
 * /kickuno (reply or @username)
 */
unoComposer.command('kickuno', async (ctx) => {
  const chatId = String(ctx.chat?.id);
  const session = activeUnoGames.get(chatId);
  if (!session) return ctx.reply('No active UNO game in this chat.');

  const senderId = ctx.from?.id;
  const authorized = senderId === session.host.id || (await isAdmin(ctx, chatId, senderId));
  if (!authorized) return ctx.reply('⚠️ Only the host or admin can kick players.');

  let targetId = null;
  const replyMsg = ctx.message?.reply_to_message;
  if (replyMsg && replyMsg.from) {
    targetId = replyMsg.from.id;
  } else {
    const rawTarget = (ctx.match || '').trim().replace(/^@/, '');
    if (rawTarget) {
      const found = session.players.find((p) => p.username?.toLowerCase() === rawTarget.toLowerCase() || String(p.id) === rawTarget);
      if (found) targetId = found.id;
    }
  }

  if (!targetId) {
    return ctx.reply('Usage: Reply to a player with /kickuno or type /kickuno @username');
  }

  const pIdx = session.players.findIndex((p) => p.id === targetId);
  if (pIdx === -1) {
    return ctx.reply('Target player is not in this UNO game.');
  }

  const kicked = session.players[pIdx];
  session.players.splice(pIdx, 1);
  userUnoGameMap.delete(targetId);

  if (session.status === 'playing') {
    if (session.players.length < 2) {
      const winner = session.players[0];
      await handleUnoVictory(session, winner, ctx.api, `${escapeHtml(kicked.name)} was kicked.`);
      return;
    }
    session.currentPlayerIndex = session.currentPlayerIndex % session.players.length;
    session.hasDrawnThisTurn = false;
    session.lastActionText = `👢 ${escapeHtml(kicked.name)} was kicked by admin.`;
    const { text, keyboard } = renderGameBoard(session);
    try {
      await ctx.api.editMessageText(chatId, session.messageId, text, {
        parse_mode: 'HTML',
        reply_markup: keyboard,
        link_preview_options: { is_disabled: true },
        disable_web_page_preview: true,
      });
    } catch {}
    resetTurnTimer(session, ctx.api);
  }

  await ctx.reply(`👢 ${escapeHtml(kicked.name)} was kicked from the UNO match.`);
});

/**
 * /skipuno
 */
unoComposer.command('skipuno', async (ctx) => {
  const chatId = String(ctx.chat?.id);
  const session = activeUnoGames.get(chatId);
  if (!session || session.status !== 'playing') {
    return ctx.reply('No active UNO match currently in progress.');
  }

  const senderId = ctx.from?.id;
  const authorized = senderId === session.host.id || (await isAdmin(ctx, chatId, senderId));
  if (!authorized) {
    return ctx.reply('⚠️ Only the host or admin can force-skip turns.');
  }

  const skipped = session.players[session.currentPlayerIndex];
  const drawn = drawCards(session, 1);
  if (drawn.length > 0) skipped.hand.push(...drawn);

  session.lastActionText = `⏩ ${escapeHtml(skipped.name)} was force-skipped by admin!`;
  advanceTurn(session, 1);

  const { text, keyboard } = renderGameBoard(session);
  try {
    await ctx.api.editMessageText(chatId, session.messageId, text, {
      parse_mode: 'HTML',
      reply_markup: keyboard,
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  } catch {}
  resetTurnTimer(session, ctx.api);
  await ctx.reply(`⏩ Skipped turn of ${escapeHtml(skipped.name)}.`);
});

/**
 * /unomodes
 */
unoComposer.command('unomodes', async (ctx) => {
  const modesText = [
    '<b>UNO GAME MODES</b>',
    '─────────────────────────────',
    '• <b>Classic:</b> Standard 108-card deck with numbers 0–9, Skip, Reverse, Draw +2, Wild, and Wild +4. 7 starting cards.',
    '• <b>Fast:</b> 5 starting cards and higher ratio of action cards for rapid gameplay.',
    '• <b>Wild:</b> Chaos mode with extra Wild and Wild +4 cards for dramatic reversals.',
    '─────────────────────────────',
    DEV_FOOTER,
  ].join('\n');

  await ctx.reply(modesText, {
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    disable_web_page_preview: true,
  });
});

/**
 * /unosettings
 */
unoComposer.command('unosettings', async (ctx) => {
  if (ctx.chat?.type === 'private') {
    return ctx.reply('UNO settings are configured per group chat.');
  }
  const chatId = String(ctx.chat.id);
  const authorized = await isAdmin(ctx, chatId, ctx.from?.id);
  if (!authorized) {
    return ctx.reply('⚠️ Only chat administrators can configure UNO settings.');
  }

  const s = await getUnoGroupSettings(chatId);
  const text = [
    '<b>UNO GROUP SETTINGS</b>',
    '─────────────────────────────',
    `Default Mode: <b>${s.mode.toUpperCase()}</b>`,
    `Mid-Game Joins: <b>${s.joinOpen ? 'Allowed' : 'Disabled'}</b>`,
    `Turn Timeout: <b>${s.turnTimeout}s</b>`,
    '',
    '<i>Toggle settings using the buttons below:</i>',
    '─────────────────────────────',
    DEV_FOOTER,
  ].join('\n');

  const kb = new InlineKeyboard()
    .text(`Mode: ${s.mode.toUpperCase()}`, `uno_set_mode:${chatId}`)
    .text(`Joins: ${s.joinOpen ? 'Open' : 'Closed'}`, `uno_set_join:${chatId}`)
    .row()
    .text(`Timeout: ${s.turnTimeout}s`, `uno_set_time:${chatId}`);

  await ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb });
});

unoComposer.callbackQuery(/^uno_set_(mode|join|time):(.+)$/, async (ctx) => {
  const action = ctx.match[1];
  const chatId = ctx.match[2];
  const authorized = await isAdmin(ctx, chatId, ctx.from?.id);
  if (!authorized) {
    return ctx.answerCallbackQuery({ text: 'Only administrators can change settings.', show_alert: true });
  }

  const current = await getUnoGroupSettings(chatId);
  if (action === 'mode') {
    const modes = ['classic', 'fast', 'wild'];
    const idx = modes.indexOf(current.mode);
    current.mode = modes[(idx + 1) % modes.length];
  } else if (action === 'join') {
    current.joinOpen = !current.joinOpen;
  } else if (action === 'time') {
    const times = [30, 45, 60, 90];
    const idx = times.indexOf(current.turnTimeout);
    current.turnTimeout = times[(idx + 1) % times.length];
  }

  await setUnoGroupSettings(chatId, current);
  await ctx.answerCallbackQuery({ text: 'Setting updated!' });

  const text = [
    '<b>UNO GROUP SETTINGS</b>',
    '─────────────────────────────',
    `Default Mode: <b>${current.mode.toUpperCase()}</b>`,
    `Mid-Game Joins: <b>${current.joinOpen ? 'Allowed' : 'Disabled'}</b>`,
    `Turn Timeout: <b>${current.turnTimeout}s</b>`,
    '',
    '<i>Toggle settings using the buttons below:</i>',
    '─────────────────────────────',
    DEV_FOOTER,
  ].join('\n');

  const kb = new InlineKeyboard()
    .text(`Mode: ${current.mode.toUpperCase()}`, `uno_set_mode:${chatId}`)
    .text(`Joins: ${current.joinOpen ? 'Open' : 'Closed'}`, `uno_set_join:${chatId}`)
    .row()
    .text(`Timeout: ${current.turnTimeout}s`, `uno_set_time:${chatId}`);

  try {
    await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: kb });
  } catch {}
});

/**
 * /unonotify
 */
unoComposer.command('unonotify', async (ctx) => {
  if (ctx.chat?.type === 'private') {
    return ctx.reply('Use /unonotify in a group to toggle UNO lobby alerts for that chat.');
  }

  const chatId = String(ctx.chat.id);
  const user = ctx.from;
  if (!user) return;

  const fullName = [user.first_name, user.last_name].filter(Boolean).join(' ') || user.first_name || 'Player';
  const result = await toggleUnoNotification(chatId, user.id, user.username, fullName);

  if (result.subscribed) {
    await ctx.reply(`🔔 <b>UNO Alerts Enabled!</b> You will be notified when a new UNO match opens in this group.`, {
      parse_mode: 'HTML',
      reply_parameters: { message_id: ctx.message.message_id },
    });
  } else {
    await ctx.reply(`🔕 <b>UNO Alerts Disabled.</b> You will no longer receive notifications for new UNO matches here.`, {
      parse_mode: 'HTML',
      reply_parameters: { message_id: ctx.message.message_id },
    });
  }
});

/**
 * /unolb — Group-only Leaderboard strictly scoped to chat_id
 */
unoComposer.command('unolb', async (ctx) => {
  if (ctx.chat?.type === 'private') {
    return ctx.reply('The UNO leaderboard is only available inside group chats.', {
      reply_parameters: ctx.message?.message_id ? { message_id: ctx.message.message_id } : undefined,
    });
  }

  const chatId = String(ctx.chat.id);
  const chatTitle = escapeHtml(ctx.chat.title || 'Group');
  const rows = await getGroupUnoLeaderboard(chatId, 10);

  if (!rows || rows.length === 0) {
    const emptyCard = [
      `<b>UNO LEADERBOARD — ${chatTitle}</b>`,
      '─────────────────────────────',
      'No recorded UNO games in this group yet. Start one with /uno!',
      '─────────────────────────────',
      DEV_FOOTER,
    ].join('\n');

    return ctx.reply(emptyCard, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  }

  const medals = ['🥇', '🥈', '🥉'];
  const lines = rows.map((r, idx) => {
    const medal = medals[idx] || `${idx + 1}.`;
    const name = r.fullName || (r.username ? `@${r.username}` : 'Player');
    return `${medal} <b>${escapeHtml(name)}</b> — ${r.wins} Wins (${r.winPct}% • ${r.gamesPlayed} games)`;
  });

  const card = [
    `<b>UNO LEADERBOARD — ${chatTitle}</b>`,
    '─────────────────────────────',
    ...lines,
    '─────────────────────────────',
    DEV_FOOTER,
  ].join('\n');

  await ctx.reply(card, {
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    disable_web_page_preview: true,
  });
});

// ----------------- Inline Lobby Handlers -----------------

unoComposer.callbackQuery(/^uno_join:(.+)$/, async (ctx) => {
  const chatId = ctx.match[1];
  const session = activeUnoGames.get(chatId);

  if (!session || session.status !== 'lobby') {
    return ctx.answerCallbackQuery({ text: 'Lobby is no longer accepting players.', show_alert: true });
  }

  const user = ctx.from;
  if (!user || user.is_bot) {
    return ctx.answerCallbackQuery({ text: 'Bots cannot play UNO.', show_alert: true });
  }

  if (session.players.some((p) => p.id === user.id)) {
    return ctx.answerCallbackQuery({ text: 'You are already in this lobby!', show_alert: true });
  }

  if (session.players.length >= MAX_PLAYERS) {
    return ctx.answerCallbackQuery({ text: 'Lobby is full (8/8 players).', show_alert: true });
  }

  if (session.wager > 0) {
    const eco = await getUserEconomy(user.id);
    if ((eco?.bits || 0) < session.wager) {
      return ctx.answerCallbackQuery({
        text: `Insufficient Bits! You need ${session.wager} Bits to join.`,
        show_alert: true,
      });
    }
  }

  const pName = [user.first_name, user.last_name].filter(Boolean).join(' ') || user.first_name || 'Player';
  session.players.push({
    id: user.id,
    name: pName,
    username: user.username || null,
    hand: [],
    calledUno: false,
    afkCount: 0,
  });
  userUnoGameMap.set(user.id, chatId);

  await ctx.answerCallbackQuery({ text: 'Joined the UNO lobby!' });

  const { text, keyboard } = renderLobbyCard(session);
  try {
    await ctx.editMessageText(text, {
      parse_mode: 'HTML',
      reply_markup: keyboard,
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  } catch {}
});

unoComposer.callbackQuery(/^uno_leave:(.+)$/, async (ctx) => {
  const chatId = ctx.match[1];
  const session = activeUnoGames.get(chatId);

  if (!session || session.status !== 'lobby') {
    return ctx.answerCallbackQuery({ text: 'Lobby is no longer open.', show_alert: true });
  }

  const userId = ctx.from?.id;
  const pIdx = session.players.findIndex((p) => p.id === userId);

  if (pIdx === -1) {
    return ctx.answerCallbackQuery({ text: 'You are not in this lobby.', show_alert: true });
  }

  if (userId === session.host.id) {
    return ctx.answerCallbackQuery({ text: 'The host cannot leave. Use Cancel Game instead.', show_alert: true });
  }

  session.players.splice(pIdx, 1);
  userUnoGameMap.delete(userId);

  await ctx.answerCallbackQuery({ text: 'Left the lobby.' });

  const { text, keyboard } = renderLobbyCard(session);
  try {
    await ctx.editMessageText(text, {
      parse_mode: 'HTML',
      reply_markup: keyboard,
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  } catch {}
});

unoComposer.callbackQuery(/^uno_mode:(.+)$/, async (ctx) => {
  const chatId = ctx.match[1];
  const session = activeUnoGames.get(chatId);

  if (!session || session.status !== 'lobby') {
    return ctx.answerCallbackQuery({ text: 'Lobby is no longer open.', show_alert: true });
  }

  const userId = ctx.from?.id;
  const isHost = userId === session.host.id;
  const authorized = isHost || (await isAdmin(ctx, chatId, userId));

  if (!authorized) {
    return ctx.answerCallbackQuery({ text: 'Only the host or admin can toggle modes.', show_alert: true });
  }

  const modes = ['classic', 'fast', 'wild'];
  const curIdx = modes.indexOf(session.mode);
  session.mode = modes[(curIdx + 1) % modes.length];

  await ctx.answerCallbackQuery({ text: `Mode switched to ${session.mode.toUpperCase()}` });

  const { text, keyboard } = renderLobbyCard(session);
  try {
    await ctx.editMessageText(text, {
      parse_mode: 'HTML',
      reply_markup: keyboard,
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  } catch {}
});

unoComposer.callbackQuery(/^uno_start:(.+)$/, async (ctx) => {
  const chatId = ctx.match[1];
  const session = activeUnoGames.get(chatId);

  if (!session || session.status !== 'lobby') {
    return ctx.answerCallbackQuery({ text: 'Lobby is no longer open.', show_alert: true });
  }

  const userId = ctx.from?.id;
  const isHost = userId === session.host.id;
  const authorized = isHost || (await isAdmin(ctx, chatId, userId));

  if (!authorized) {
    return ctx.answerCallbackQuery({ text: 'Only host or admin can start the game.', show_alert: true });
  }

  if (session.players.length < MIN_PLAYERS) {
    return ctx.answerCallbackQuery({ text: `Need at least ${MIN_PLAYERS} players to start!`, show_alert: true });
  }

  await ctx.answerCallbackQuery({ text: 'Starting UNO match...' });
  await startGameSession(session, ctx.api, ctx);
});

unoComposer.callbackQuery(/^uno_cancel:(.+)$/, async (ctx) => {
  const chatId = ctx.match[1];
  const session = activeUnoGames.get(chatId);

  if (!session || session.status !== 'lobby') {
    return ctx.answerCallbackQuery({ text: 'Lobby is no longer open.', show_alert: true });
  }

  const userId = ctx.from?.id;
  const isHost = userId === session.host.id;
  const authorized = isHost || (await isAdmin(ctx, chatId, userId));

  if (!authorized) {
    return ctx.answerCallbackQuery({ text: 'Only host or admin can cancel the lobby.', show_alert: true });
  }

  cleanupUnoSession(session);
  await ctx.answerCallbackQuery({ text: 'Lobby cancelled.' });

  try {
    await ctx.editMessageText('<b>UNO LOBBY CANCELLED</b>\n─────────────────────────────\n<i>Lobby was cancelled by host/admin.</i>', {
      parse_mode: 'HTML',
    });
  } catch {}
});

// ----------------- Game Launch Logic -----------------

async function startGameSession(session, api, ctx) {
  if (session.players.length < MIN_PLAYERS) {
    if (ctx?.reply) {
      return ctx.reply(`Need at least ${MIN_PLAYERS} players to start UNO.`);
    }
    return;
  }

  await initUnoStickers(api);

  if (session.idleTimer) {
    clearTimeout(session.idleTimer);
    session.idleTimer = null;
  }

  if (session.wager > 0) {
    const escrowOk = await lockUnoPotEscrow(session.players, session.wager);
    if (!escrowOk) {
      cleanupUnoSession(session);
      try {
        await api.editMessageText(
          session.chatId,
          session.messageId,
          '<b>UNO LOBBY CANCELLED</b>\n─────────────────────────────\n<i>One or more players have insufficient Bits to pay the entry wager.</i>',
          { parse_mode: 'HTML' }
        );
      } catch {}
      return;
    }
    session.pot = session.wager * session.players.length;
  }

  session.deck = createDeck(session.mode);
  const startingCards = session.mode === 'fast' ? 5 : 7;

  for (const player of session.players) {
    player.hand = session.deck.splice(0, startingCards);
    player.calledUno = false;
    player.afkCount = 0;
  }

  let initialTop = session.deck.pop();
  while (initialTop.color === 'wild' && session.deck.length > 0) {
    session.deck.unshift(initialTop);
    initialTop = session.deck.pop();
  }

  session.discardPile = [initialTop];
  session.topCard = initialTop;
  session.activeColor = initialTop.color === 'wild' ? 'red' : initialTop.color;
  session.currentPlayerIndex = 0;
  session.direction = 1;
  session.status = 'playing';
  session.lastActionText = `Game started! ${startingCards} cards dealt. Top card is ${formatCard(initialTop)}.`;

  // Send top card sticker to the group chat
  const topSticker = getCardSticker(initialTop, true);
  if (topSticker) {
    try {
      await api.sendSticker(session.chatId, topSticker);
    } catch (err) {
      console.warn('[Uno] sendSticker error:', err.message);
    }
  }

  const { text, keyboard } = renderGameBoard(session);
  try {
    await api.editMessageText(session.chatId, session.messageId, text, {
      parse_mode: 'HTML',
      reply_markup: keyboard,
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  } catch (err) {
    console.error('[Uno] Failed to render initial game board:', err);
  }

  resetTurnTimer(session, api);
}

// ----------------- In-Game Action Handlers (Color Picker, UNO Call, Catch) -----------------

unoComposer.callbackQuery(/^uno_pickcolor:(.+):(red|yellow|green|blue)$/, async (ctx) => {
  const chatId = ctx.match[1];
  const chosenColor = ctx.match[2];
  const session = activeUnoGames.get(chatId);

  if (!session || session.status !== 'playing') {
    return ctx.answerCallbackQuery({ text: 'Game is not active.', show_alert: true });
  }

  if (session.pendingWildPlayerId !== ctx.from.id) {
    return ctx.answerCallbackQuery({ text: '⚠️ Only the player who played the Wild card can select the color!', show_alert: true });
  }

  session.activeColor = chosenColor;
  const isWild4 = session.pendingWildValue === 'wild4';
  const player = session.players.find((p) => p.id === ctx.from.id);
  const colorEmoji = COLORS[chosenColor].emoji;

  session.pendingWildPlayerId = null;
  session.pendingWildValue = null;

  await ctx.answerCallbackQuery({ text: `Color set to ${chosenColor.toUpperCase()}!` });

  if (isWild4) {
    const numPlayers = session.players.length;
    const targetIdx = (session.currentPlayerIndex + session.direction % numPlayers + numPlayers) % numPlayers;
    const victim = session.players[targetIdx];
    const drawn = drawCards(session, 4);
    victim.hand.push(...drawn);
    session.lastActionText = `🌈 ${escapeHtml(player.name)} chose ${colorEmoji} ${chosenColor.toUpperCase()}! 🔥 ${escapeHtml(victim.name)} drew 4 cards and was skipped!`;
    advanceTurn(session, 2);
  } else {
    session.lastActionText = `🌈 ${escapeHtml(player.name)} chose ${colorEmoji} ${chosenColor.toUpperCase()}!`;
    advanceTurn(session, 1);
  }

  if (player && player.hand.length === 0) {
    await handleUnoVictory(session, player, ctx.api);
    return;
  }

  const { text, keyboard } = renderGameBoard(session);
  try {
    await ctx.editMessageText(text, {
      parse_mode: 'HTML',
      reply_markup: keyboard,
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  } catch {}

  resetTurnTimer(session, ctx.api);
});

unoComposer.callbackQuery(/^uno_call:(.+)$/, async (ctx) => {
  const chatId = ctx.match[1];
  const session = activeUnoGames.get(chatId);

  if (!session || session.status !== 'playing') {
    return ctx.answerCallbackQuery({ text: 'Game is not active.', show_alert: true });
  }

  const userId = ctx.from?.id;
  const player = session.players.find((p) => p.id === userId);

  if (!player) {
    return ctx.answerCallbackQuery({ text: 'You are not in this game.', show_alert: true });
  }

  if (player.hand.length !== 1) {
    return ctx.answerCallbackQuery({ text: 'You can only call UNO when you have exactly 1 card!', show_alert: true });
  }

  if (player.calledUno) {
    return ctx.answerCallbackQuery({ text: 'You have already called UNO!', show_alert: true });
  }

  player.calledUno = true;
  await ctx.answerCallbackQuery({ text: '📣 UNO called successfully!' });

  session.lastActionText = `📣 <b>${escapeHtml(player.name)} shouted "UNO!"</b> (1 card left!)`;
  const { text, keyboard } = renderGameBoard(session);
  try {
    await ctx.editMessageText(text, {
      parse_mode: 'HTML',
      reply_markup: keyboard,
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  } catch {}
});

unoComposer.callbackQuery(/^uno_catch:(.+)$/, async (ctx) => {
  const chatId = ctx.match[1];
  const session = activeUnoGames.get(chatId);

  if (!session || session.status !== 'playing') {
    return ctx.answerCallbackQuery({ text: 'Game is not active.', show_alert: true });
  }

  const catcher = session.players.find((p) => p.id === ctx.from.id);
  if (!catcher) {
    return ctx.answerCallbackQuery({ text: 'Only players in this match can catch opponents!', show_alert: true });
  }

  const caughtPlayer = session.players.find((p) => p.id !== ctx.from.id && p.hand.length === 1 && !p.calledUno);

  if (!caughtPlayer) {
    return ctx.answerCallbackQuery({ text: 'No one forgot to call UNO right now.', show_alert: true });
  }

  const penaltyCards = drawCards(session, 2);
  caughtPlayer.hand.push(...penaltyCards);
  caughtPlayer.calledUno = false;

  await ctx.answerCallbackQuery({ text: `🚨 Caught ${caughtPlayer.name}! They drew 2 penalty cards.` });

  session.lastActionText = `🚨 <b>${escapeHtml(catcher.name)} caught ${escapeHtml(caughtPlayer.name)}!</b> ${escapeHtml(caughtPlayer.name)} drew 2 penalty cards!`;
  const { text, keyboard } = renderGameBoard(session);
  try {
    await ctx.editMessageText(text, {
      parse_mode: 'HTML',
      reply_markup: keyboard,
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  } catch {}
});

// ----------------- Sticker-Based Inline Query & ChosenInlineResult Engine -----------------

/**
 * Handle inline queries using InlineQueryResultCachedSticker
 */
export async function handleUnoInlineQuery(ctx) {
  const userId = ctx.from?.id;
  const chatId = userUnoGameMap.get(userId);
  const session = chatId ? activeUnoGames.get(chatId) : null;

  await initUnoStickers(ctx.api);

  // If user is not currently in an active playing game
  if (!session || session.status !== 'playing') {
    return ctx.answerInlineQuery([
      {
        type: 'article',
        id: `uno_no_game_${Date.now()}`,
        title: 'No active UNO game found',
        description: 'Start or join an UNO match in a group with /uno',
        input_message_content: {
          message_text: 'I am not currently in an active UNO match. Start one in a group with /uno!',
        },
      },
    ], {
      cache_time: 0,
      is_personal: true,
    });
  }

  const player = session.players.find((p) => p.id === userId);
  if (!player) {
    return ctx.answerInlineQuery([], { cache_time: 0, is_personal: true });
  }

  const isMyTurn = session.players[session.currentPlayerIndex]?.id === userId;
  const topCard = session.topCard;
  const activeColor = session.activeColor;
  const results = [];
  const nonce = Date.now();

  // 1. If it IS the player's turn:
  if (isMyTurn && !session.pendingWildPlayerId) {
    // Action sticker (Draw or Pass)
    if (!session.hasDrawnThisTurn) {
      if (unoStickers.draw) {
        results.push({
          type: 'sticker',
          id: `uno:draw:${session.chatId}:${nonce}`,
          sticker_file_id: unoStickers.draw,
        });
      }
    } else {
      if (unoStickers.pass) {
        results.push({
          type: 'sticker',
          id: `uno:pass:${session.chatId}:${nonce}`,
          sticker_file_id: unoStickers.pass,
        });
      }
    }

    // Hand cards: playable -> bright sticker; unplayable -> dimmed sticker
    player.hand.forEach((card, index) => {
      const playable = isCardPlayable(card, topCard, activeColor);
      const stickerFileId = getCardSticker(card, playable);
      if (stickerFileId) {
        results.push({
          type: 'sticker',
          id: playable ? `uno:play:${session.chatId}:${index}:${nonce}` : `uno:noop:${session.chatId}:${index}:${nonce}`,
          sticker_file_id: stickerFileId,
        });
      }
    });

    // Info (?) sticker
    if (unoStickers.info) {
      results.push({
        type: 'sticker',
        id: `uno:info:${session.chatId}:${nonce}`,
        sticker_file_id: unoStickers.info,
      });
    }
  } else {
    // Not my turn: show all cards as dimmed so player can peek without triggering a move
    player.hand.forEach((card, index) => {
      const stickerFileId = getCardSticker(card, false);
      if (stickerFileId) {
        results.push({
          type: 'sticker',
          id: `uno:noop:${session.chatId}:${index}:${nonce}`,
          sticker_file_id: stickerFileId,
        });
      }
    });

    if (unoStickers.info) {
      results.push({
        type: 'sticker',
        id: `uno:info:${session.chatId}:${nonce}`,
        sticker_file_id: unoStickers.info,
      });
    }
  }

  return ctx.answerInlineQuery(results, {
    cache_time: 0,
    is_personal: true,
  });
}

/**
 * Handle chosen inline results: stickers tapped by the player
 */
export async function handleUnoChosenInlineResult(ctx) {
  const resultId = ctx.chosenInlineResult?.result_id || '';
  if (!resultId.startsWith('uno:')) return;

  const parts = resultId.split(':');
  const action = parts[1]; // 'play' | 'draw' | 'pass' | 'info' | 'noop'
  const chatId = parts[2];
  const session = activeUnoGames.get(chatId);

  if (!session || session.status !== 'playing') return;

  const userId = ctx.from?.id;
  const currentP = session.players[session.currentPlayerIndex];

  // Ignore noop clicks
  if (action === 'noop') return;

  // If info tapped, send game info
  if (action === 'info') {
    const topCardText = formatCard(session.topCard);
    const activeColorObj = COLORS[session.activeColor] || COLORS.red;
    const playerCounts = session.players.map((p) => `${p.name}: ${p.hand.length}`).join(' • ');
    await ctx.api.sendMessage(chatId, `ℹ️ <b>UNO Info:</b> Top Card: ${topCardText} (${activeColorObj.emoji})\nPlayers: ${playerCounts}`, {
      parse_mode: 'HTML',
    }).catch(() => {});
    return;
  }

  // Turn security check
  if (!currentP || currentP.id !== userId) return;
  if (session.pendingWildPlayerId) return;

  currentP.afkCount = 0;

  if (action === 'draw') {
    if (session.hasDrawnThisTurn) return;
    const drawn = drawCards(session, 1);
    if (drawn.length > 0) {
      currentP.hand.push(...drawn);
    }
    session.hasDrawnThisTurn = true;
    session.lastActionText = `📥 <b>${escapeHtml(currentP.name)} drew a card.</b>`;

    const { text, keyboard } = renderGameBoard(session);
    try {
      await ctx.api.editMessageText(session.chatId, session.messageId, text, {
        parse_mode: 'HTML',
        reply_markup: keyboard,
        link_preview_options: { is_disabled: true },
        disable_web_page_preview: true,
      });
    } catch {}
    resetTurnTimer(session, ctx.api);
    return;
  }

  if (action === 'pass') {
    if (!session.hasDrawnThisTurn) return;
    session.lastActionText = `⏭ <b>${escapeHtml(currentP.name)} passed turn.</b>`;
    advanceTurn(session, 1);

    const { text, keyboard } = renderGameBoard(session);
    try {
      await ctx.api.editMessageText(session.chatId, session.messageId, text, {
        parse_mode: 'HTML',
        reply_markup: keyboard,
        link_preview_options: { is_disabled: true },
        disable_web_page_preview: true,
      });
    } catch {}
    resetTurnTimer(session, ctx.api);
    return;
  }

  if (action === 'play') {
    const cardIdx = parseInt(parts[3], 10);
    if (isNaN(cardIdx) || cardIdx < 0 || cardIdx >= currentP.hand.length) {
      return;
    }

    const card = currentP.hand[cardIdx];
    if (!isCardPlayable(card, session.topCard, session.activeColor)) {
      return;
    }

    currentP.hand.splice(cardIdx, 1);
    session.discardPile.push(card);
    session.topCard = card;

    const cardDisplay = formatCard(card);
    const playedSticker = getCardSticker(card, true);

    // Send the played card sticker to the group chat
    if (playedSticker) {
      try {
        await ctx.api.sendSticker(session.chatId, playedSticker);
      } catch (err) {
        console.warn('[Uno] Played sendSticker warn:', err.message);
      }
    }

    if (currentP.hand.length === 1) {
      currentP.calledUno = false;
    }

    if (currentP.hand.length === 0 && card.color !== 'wild') {
      await handleUnoVictory(session, currentP, ctx.api);
      return;
    }

    const numPlayers = session.players.length;

    if (card.color === 'wild') {
      session.pendingWildPlayerId = currentP.id;
      session.pendingWildValue = card.value;
      session.lastActionText = `🌈 <b>${escapeHtml(currentP.name)} played ${cardDisplay}!</b> Choosing color...`;
    } else {
      session.activeColor = card.color;

      if (card.value === 'skip') {
        const victimIdx = (session.currentPlayerIndex + session.direction % numPlayers + numPlayers) % numPlayers;
        const victim = session.players[victimIdx];
        session.lastActionText = `🚫 <b>${escapeHtml(currentP.name)} played Skip!</b> ${escapeHtml(victim.name)} skipped!`;
        advanceTurn(session, 2);
      } else if (card.value === 'reverse') {
        if (numPlayers === 2) {
          session.lastActionText = `🔄 <b>${escapeHtml(currentP.name)} played Reverse (acts as Skip in 2P)!</b>`;
          advanceTurn(session, 2);
        } else {
          session.direction *= -1;
          const dirWord = session.direction === 1 ? 'Clockwise' : 'Counter-Clockwise';
          session.lastActionText = `🔄 <b>${escapeHtml(currentP.name)} reversed direction (${dirWord})!</b>`;
          advanceTurn(session, 1);
        }
      } else if (card.value === 'draw2') {
        const victimIdx = (session.currentPlayerIndex + session.direction % numPlayers + numPlayers) % numPlayers;
        const victim = session.players[victimIdx];
        const drawn = drawCards(session, 2);
        victim.hand.push(...drawn);
        session.lastActionText = `💥 <b>${escapeHtml(currentP.name)} played Draw +2!</b> ${escapeHtml(victim.name)} drew 2 cards and skipped!`;
        advanceTurn(session, 2);
      } else {
        session.lastActionText = `🃏 <b>${escapeHtml(currentP.name)} played ${cardDisplay}!</b>`;
        advanceTurn(session, 1);
      }
    }

    const { text, keyboard } = renderGameBoard(session);
    try {
      await ctx.api.editMessageText(session.chatId, session.messageId, text, {
        parse_mode: 'HTML',
        reply_markup: keyboard,
        link_preview_options: { is_disabled: true },
        disable_web_page_preview: true,
      });
    } catch {}

    resetTurnTimer(session, ctx.api);
  }
}
