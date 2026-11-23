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
 * EXACT Sticker Map for clone_8082384129_snite_by_ChanchalStkBot:
 * Indices 0..12: Blue (0..9, draw, skip, reverse)
 * Index 13: colorchooser (Wild)
 * Index 14: draw_four (Wild Draw Four)
 * Indices 15..27: Green (0..9, draw, skip, reverse)
 * Indices 28..40: Red (0..9, draw, skip, reverse)
 * Indices 41..53: Yellow (0..9, draw, skip, reverse)
 * Indices 54..107: Dimmed/greyed counterparts of 0..53 (exactly +54)
 * Index 108: ? Info icon
 * Index 110: Draw card action sticker
 * Index 111: Pass action sticker
 */
export const VERIFIED_CARD_KEYS_ORDER = [
  // 0..12: Blue
  'b_0', 'b_1', 'b_2', 'b_3', 'b_4', 'b_5', 'b_6', 'b_7', 'b_8', 'b_9', 'b_draw', 'b_skip', 'b_reverse',
  // 13..14: Specials
  'colorchooser', 'draw_four',
  // 15..27: Green
  'g_0', 'g_1', 'g_2', 'g_3', 'g_4', 'g_5', 'g_6', 'g_7', 'g_8', 'g_9', 'g_draw', 'g_skip', 'g_reverse',
  // 28..40: Red
  'r_0', 'r_1', 'r_2', 'r_3', 'r_4', 'r_5', 'r_6', 'r_7', 'r_8', 'r_9', 'r_draw', 'r_skip', 'r_reverse',
  // 41..53: Yellow
  'y_0', 'y_1', 'y_2', 'y_3', 'y_4', 'y_5', 'y_6', 'y_7', 'y_8', 'y_9', 'y_draw', 'y_skip', 'y_reverse',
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
      const key = VERIFIED_CARD_KEYS_ORDER[i];
      unoStickers.bright.set(key, set.stickers[i].file_id);
    }

    // 54..107: Dimmed unplayable cards (+54 offset)
    for (let i = 0; i < 54; i++) {
      const key = VERIFIED_CARD_KEYS_ORDER[i];
      unoStickers.dimmed.set(key, set.stickers[54 + i].file_id);
    }

    // Special action stickers
    unoStickers.info = set.stickers[108]?.file_id || set.stickers[0]?.file_id;
    unoStickers.draw = set.stickers[110]?.file_id || set.stickers[112]?.file_id || set.stickers[108]?.file_id;
    unoStickers.pass = set.stickers[111]?.file_id || set.stickers[109]?.file_id;

    unoStickers.loaded = true;
    console.log(`[Uno Stickers] Loaded ${set.stickers.length} stickers from ${UNO_STICKER_SET_NAME} successfully with verified layout.`);
    return true;
  } catch (err) {
    console.warn(`[Uno Stickers] Could not load sticker set ${UNO_STICKER_SET_NAME}: ${err.message}`);
    return false;
  }
}

/**
 * Get internal key for card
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

export function formatTopCardLabel(card) {
  if (!card) return 'Card';
  if (card.value === 'draw2') return '+2';
  if (card.value === 'skip') return 'Skip';
  if (card.value === 'reverse') return 'Reverse';
  if (card.value === 'wild') return 'Wild';
  if (card.value === 'wild4') return '+4';
  return String(card.value);
}

export function getCardSticker(card, isPlayable = true) {
  const key = getCardKey(card);
  if (isPlayable) {
    return unoStickers.bright.get(key) || null;
  }
  return unoStickers.dimmed.get(key) || unoStickers.bright.get(key) || null;
}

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

/**
 * Deck Builder: Standard 108 cards per unorules.com
 */
function createDeck() {
  const deck = [];
  const colors = ['red', 'yellow', 'green', 'blue'];
  let cardSeq = 1;

  for (const color of colors) {
    // One 0
    deck.push({ id: `c_${cardSeq++}`, color, value: '0' });
    // Two each of 1..9
    for (let n = 1; n <= 9; n++) {
      deck.push({ id: `c_${cardSeq++}`, color, value: String(n) });
      deck.push({ id: `c_${cardSeq++}`, color, value: String(n) });
    }
    // Two skip, two reverse, two draw2
    for (let i = 0; i < 2; i++) {
      deck.push({ id: `c_${cardSeq++}`, color, value: 'skip' });
      deck.push({ id: `c_${cardSeq++}`, color, value: 'reverse' });
      deck.push({ id: `c_${cardSeq++}`, color, value: 'draw2' });
    }
  }

  // Four wild and four wild4
  for (let i = 0; i < 4; i++) {
    deck.push({ id: `c_${cardSeq++}`, color: 'wild', value: 'wild' });
    deck.push({ id: `c_${cardSeq++}`, color: 'wild', value: 'wild4' });
  }

  // Fisher-Yates shuffle
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }

  return deck;
}

/**
 * Legality per universal unorules.com
 */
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

/**
 * Step turn index by offset in current direction
 */
function getNextIndex(session, steps = 1) {
  const n = session.players.length;
  return (session.currentPlayerIndex + (session.direction * steps) % n + n) % n;
}

export function advanceTurn(session, steps = 1) {
  session.currentPlayerIndex = getNextIndex(session, steps);
  session.hasDrawnThisTurn = false;
  session.awaitingColorFrom = null;
  session.pendingWildType = null;
}

export function drawCards(session, count = 1) {
  const drawn = [];
  for (let i = 0; i < count; i++) {
    if (session.deck.length === 0) {
      if (session.discardPile.length <= 1) break;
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

// ----------------- Sleek 3-Button Lobby -----------------

function renderLobbyCard(session) {
  const { wager, players } = session;
  const wagerText = wager > 0 ? `${wager} Bits` : 'Free';

  const playerLines = players.map((p, idx) => {
    return `${idx + 1}. ${userMentionLink(p.id, p.name)}`;
  }).join('\n');

  const text = [
    `<b>UNO Lobby</b> | ${wagerText}`,
    playerLines || 'No players yet',
  ].join('\n');

  // Single-row, 3-button lobby keyboard: Join, Start, Cancel
  const keyboard = new InlineKeyboard()
    .text('Join', `uno_join:${session.chatId}`)
    .text('Start', `uno_start:${session.chatId}`)
    .text('Cancel', `uno_cancel:${session.chatId}`);

  return { text, keyboard };
}

// ----------------- Turn Prompt Sender (Zero Emojis, Minimal) -----------------

export async function sendTurnPrompt(api, session, isFirstTurn = false) {
  try {
    const currentPlayer = session.players[session.currentPlayerIndex];
    if (!currentPlayer) return;

    const playerLink = currentPlayer.username
      ? `${escapeHtml(currentPlayer.name)} (@${escapeHtml(currentPlayer.username)})`
      : userMentionLink(currentPlayer.id, currentPlayer.name);

    const prefix = isFirstTurn ? 'First' : 'Next';
    const colorText = (session.activeColor || 'RED').toUpperCase();
    const cardLabel = formatTopCardLabel(session.topCard);

    const text = `${prefix}: ${playerLink} | ${cardLabel} (${colorText})`;

    const keyboard = new InlineKeyboard();
    keyboard.switchInlineCurrent('Make your choice!', '');

    // Show Call UNO! and Catch! only when a player has 1 card left
    const hasOneCardUncalled = session.players.some((p) => p.hand.length === 1 && !p.calledUno);
    const hasOneCardAny = session.players.some((p) => p.hand.length === 1);
    if (hasOneCardAny) {
      keyboard.row();
      keyboard.text('Call UNO!', `uno_call:${session.chatId}`);
      if (hasOneCardUncalled) {
        keyboard.text('Catch!', `uno_catch:${session.chatId}`);
      }
    }

    const sent = await api.sendMessage(session.chatId, text, {
      parse_mode: 'HTML',
      reply_markup: keyboard,
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });

    session.turnPromptMessageId = sent.message_id;
  } catch (err) {
    console.error('[uno] sendTurnPrompt failed:', err);
  }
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

    await api.sendMessage(s.chatId, `${escapeHtml(currentP.name)} timed out. Auto-drew 1 card. (Strike ${currentP.afkCount}/3)`, {
      parse_mode: 'HTML',
    }).catch(() => {});

    if (currentP.afkCount >= 3) {
      await api.sendMessage(s.chatId, `${escapeHtml(currentP.name)} was kicked for 3 AFK strikes.`, {
        parse_mode: 'HTML',
      }).catch(() => {});

      userUnoGameMap.delete(currentP.id);
      s.players.splice(s.currentPlayerIndex, 1);

      if (s.players.length < 2) {
        const winner = s.players[0];
        await handleUnoVictory(s, winner, api, 'Opponent disconnected or timed out.');
        return;
      }

      s.currentPlayerIndex = s.currentPlayerIndex % s.players.length;
      s.hasDrawnThisTurn = false;
    } else {
      advanceTurn(s, 1);
    }

    await sendTurnPrompt(api, s, false);
    resetTurnTimer(s, api);
  }, timeoutMs);
}

async function handleUnoVictory(session, winner, api, reason = '') {
  session.status = 'finished';
  if (session.turnTimer) clearTimeout(session.turnTimer);

  const { chatId, pot, wager, players } = session;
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
    '<b>UNO Match Concluded</b>',
    '─────────────────────────────',
    `Winner: <b>${winnerMention}</b> (+${totalPrize} Bits)`,
    reason ? `<i>${reason}</i>` : `<i>${escapeHtml(winner.name)} played their last card.</i>`,
    '',
    'Standings:',
    ...players.map((p) => `- ${escapeHtml(p.name)}: ${p.hand.length} cards remaining`),
    '─────────────────────────────',
    DEV_FOOTER,
  ].join('\n');

  try {
    await api.sendMessage(chatId, winText, {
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
      return ctx.reply('UNO matches can only be played in group chats.', {
        reply_parameters: ctx.message?.message_id ? { message_id: ctx.message.message_id } : undefined,
      });
    }

    const chatId = String(ctx.chat.id);
    const hostUser = ctx.from;
    if (!hostUser) return;

    if (activeUnoGames.has(chatId)) {
      return ctx.reply('There is already an active UNO game or lobby in this chat.', {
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
          return ctx.reply('Minimum wager for an UNO match is 10 Bits (or leave blank for free play).', {
            reply_parameters: { message_id: ctx.message.message_id },
          });
        }
        wager = parsed;
      }
    }

    if (wager > 0) {
      const eco = await getUserEconomy(hostUser.id);
      if ((eco?.bits || 0) < wager) {
        return ctx.reply(`You do not have enough Bits to host a ${wager} Bits UNO game (Balance: <b>${eco?.bits || 0} Bits</b>).`, {
          parse_mode: 'HTML',
          reply_parameters: { message_id: ctx.message.message_id },
        });
      }
    }

    const groupSettings = await getUnoGroupSettings(chatId);
    const hostName = [hostUser.first_name, hostUser.last_name].filter(Boolean).join(' ') || hostUser.first_name || 'Host';

    const session = {
      chatId,
      lobbyMessageId: null,
      turnPromptMessageId: null,
      host: { id: hostUser.id, name: hostName, username: hostUser.username || null },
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
      direction: 1, // 1 clockwise, -1 counter-clockwise
      hasDrawnThisTurn: false,
      awaitingColorFrom: null,
      pendingWildType: null,
      turnTimer: null,
      idleTimer: null,
      createdAt: Date.now(),
    };

    activeUnoGames.set(chatId, session);
    userUnoGameMap.set(hostUser.id, chatId);

    session.idleTimer = setTimeout(async () => {
      const s = activeUnoGames.get(chatId);
      if (s && s.status === 'lobby') {
        if (s.lobbyMessageId) {
          await ctx.api.deleteMessage(chatId, s.lobbyMessageId).catch(() => {});
        }
        cleanupUnoSession(s);
        try {
          await ctx.reply('UNO lobby cancelled due to 15 minutes of inactivity.');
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

    session.lobbyMessageId = sent.message_id;

    // Notify opted-in subscribers
    getUnoSubscribers(chatId).then(async (subs) => {
      if (!subs || subs.length === 0) return;
      const otherSubs = subs.filter((s) => s.userId !== hostUser.id);
      if (otherSubs.length === 0) return;
      const mentions = otherSubs.map((s) => userMentionLink(s.userId, s.fullName || 'Player')).join(' ');
      await ctx.reply(`UNO Game Created: ${mentions}\nJoin using /joinuno or tap Join above.`, {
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
    return ctx.reply('No active UNO lobby in this chat. Start one with /uno.', {
      reply_parameters: ctx.message?.message_id ? { message_id: ctx.message.message_id } : undefined,
    });
  }

  const user = ctx.from;
  if (!user || user.is_bot) return;

  if (session.status !== 'lobby' && !session.joinOpen) {
    return ctx.reply('This UNO lobby is closed to new joins.', {
      reply_parameters: { message_id: ctx.message.message_id },
    });
  }

  if (session.players.some((p) => p.id === user.id)) {
    return ctx.reply('You are already in this UNO game.', {
      reply_parameters: { message_id: ctx.message.message_id },
    });
  }

  if (session.players.length >= MAX_PLAYERS) {
    return ctx.reply('This UNO game is full (8/8 players).', {
      reply_parameters: { message_id: ctx.message.message_id },
    });
  }

  if (session.wager > 0) {
    const eco = await getUserEconomy(user.id);
    if ((eco?.bits || 0) < session.wager) {
      return ctx.reply(`Insufficient Bits. You need ${session.wager} Bits to join.`, {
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

  if (session.status === 'playing') {
    newPlayer.hand = drawCards(session, 7);
  }

  session.players.push(newPlayer);
  userUnoGameMap.set(user.id, chatId);

  if (session.status === 'lobby' && session.lobbyMessageId) {
    const { text, keyboard } = renderLobbyCard(session);
    try {
      await ctx.api.editMessageText(chatId, session.lobbyMessageId, text, {
        parse_mode: 'HTML',
        reply_markup: keyboard,
        link_preview_options: { is_disabled: true },
        disable_web_page_preview: true,
      });
    } catch {}
  }

  await ctx.reply(`${userMentionLink(user.id, pName)} joined the UNO game.`, {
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
    return ctx.reply('Only the lobby host or a group administrator can start the game.', {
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
    return ctx.reply('You are not in this UNO game.', {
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
    if (session.lobbyMessageId) {
      const { text, keyboard } = renderLobbyCard(session);
      try {
        await ctx.api.editMessageText(chatId, session.lobbyMessageId, text, {
          parse_mode: 'HTML',
          reply_markup: keyboard,
          link_preview_options: { is_disabled: true },
          disable_web_page_preview: true,
        });
      } catch {}
    }
  } else if (session.status === 'playing') {
    if (session.players.length < 2) {
      const winner = session.players[0];
      await handleUnoVictory(session, winner, ctx.api, `${escapeHtml(leavingPlayer.name)} left the game.`);
      return;
    }
    session.currentPlayerIndex = session.currentPlayerIndex % session.players.length;
    session.hasDrawnThisTurn = false;
    await sendTurnPrompt(ctx.api, session, false);
    resetTurnTimer(session, ctx.api);
  }

  await ctx.reply(`${escapeHtml(leavingPlayer.name)} left the UNO match.`, {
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
  if (!authorized) return ctx.reply('Only the host or admin can close the lobby.');

  session.joinOpen = false;
  ctx.reply('UNO lobby closed to new joins.');
});

unoComposer.command('openuno', async (ctx) => {
  const chatId = String(ctx.chat?.id);
  const session = activeUnoGames.get(chatId);
  if (!session) return ctx.reply('No active UNO game in this chat.');

  const userId = ctx.from?.id;
  const authorized = userId === session.host.id || (await isAdmin(ctx, chatId, userId));
  if (!authorized) return ctx.reply('Only the host or admin can open the lobby.');

  session.joinOpen = true;
  ctx.reply('UNO lobby reopened for joins.');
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
    return ctx.reply('Only the host or a group administrator can kill this UNO game.', {
      reply_parameters: { message_id: ctx.message.message_id },
    });
  }

  if (session.wager > 0 && session.status === 'playing') {
    await refundUnoWagers(session.players, session.wager);
  }

  if (session.lobbyMessageId) {
    await ctx.api.deleteMessage(chatId, session.lobbyMessageId).catch(() => {});
  }

  cleanupUnoSession(session);

  await ctx.reply('UNO match has been terminated and cleared. Any escrowed buy-ins were refunded.', {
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
  if (!authorized) return ctx.reply('Only the host or admin can kick players.');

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
    await sendTurnPrompt(ctx.api, session, false);
    resetTurnTimer(session, ctx.api);
  }

  await ctx.reply(`${escapeHtml(kicked.name)} was kicked from the UNO match.`);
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
    return ctx.reply('Only the host or admin can force-skip turns.');
  }

  const skipped = session.players[session.currentPlayerIndex];
  const drawn = drawCards(session, 1);
  if (drawn.length > 0) skipped.hand.push(...drawn);

  advanceTurn(session, 1);
  await ctx.reply(`Skipped turn of ${escapeHtml(skipped.name)}.`);
  await sendTurnPrompt(ctx.api, session, false);
  resetTurnTimer(session, ctx.api);
});

/**
 * /unomodes
 */
unoComposer.command('unomodes', async (ctx) => {
  const modesText = [
    '<b>UNO Game Rules</b>',
    '─────────────────────────────',
    'Standard 108-card deck per official unorules.com:',
    '- Numbers 0-9: Match color or number.',
    '- Skip: Next player loses their turn. In 2-player, you play again immediately.',
    '- Reverse: Reverses direction. In 2-player, acts like Skip (you play again immediately).',
    '- Draw Two: Next player draws 2 cards and is skipped. In 2-player, you play again.',
    '- Wild: Choose any of the 4 colors.',
    '- Wild Draw Four: Choose color, next player draws 4 cards and is skipped.',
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
    return ctx.reply('Only chat administrators can configure UNO settings.');
  }

  const s = await getUnoGroupSettings(chatId);
  const text = [
    '<b>UNO Group Settings</b>',
    '─────────────────────────────',
    `Mid-Game Joins: <b>${s.joinOpen ? 'Allowed' : 'Disabled'}</b>`,
    `Turn Timeout: <b>${s.turnTimeout}s</b>`,
    '─────────────────────────────',
    DEV_FOOTER,
  ].join('\n');

  const kb = new InlineKeyboard()
    .text(`Joins: ${s.joinOpen ? 'Open' : 'Closed'}`, `uno_set_join:${chatId}`)
    .text(`Timeout: ${s.turnTimeout}s`, `uno_set_time:${chatId}`);

  await ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb });
});

unoComposer.callbackQuery(/^uno_set_(join|time):(.+)$/, async (ctx) => {
  const action = ctx.match[1];
  const chatId = ctx.match[2];
  const authorized = await isAdmin(ctx, chatId, ctx.from?.id);
  if (!authorized) {
    return ctx.answerCallbackQuery({ text: 'Only administrators can change settings.', show_alert: true });
  }

  const current = await getUnoGroupSettings(chatId);
  if (action === 'join') {
    current.joinOpen = !current.joinOpen;
  } else if (action === 'time') {
    const times = [30, 45, 60, 90];
    const idx = times.indexOf(current.turnTimeout);
    current.turnTimeout = times[(idx + 1) % times.length];
  }

  await setUnoGroupSettings(chatId, current);
  await ctx.answerCallbackQuery({ text: 'Setting updated.' });

  const text = [
    '<b>UNO Group Settings</b>',
    '─────────────────────────────',
    `Mid-Game Joins: <b>${current.joinOpen ? 'Allowed' : 'Disabled'}</b>`,
    `Turn Timeout: <b>${current.turnTimeout}s</b>`,
    '─────────────────────────────',
    DEV_FOOTER,
  ].join('\n');

  const kb = new InlineKeyboard()
    .text(`Joins: ${current.joinOpen ? 'Open' : 'Closed'}`, `uno_set_join:${chatId}`)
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
    await ctx.reply('UNO alerts enabled for this group.', {
      reply_parameters: { message_id: ctx.message.message_id },
    });
  } else {
    await ctx.reply('UNO alerts disabled for this group.', {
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
      `<b>UNO Leaderboard | ${chatTitle}</b>`,
      '─────────────────────────────',
      'No recorded UNO games in this group yet. Start one with /uno.',
      '─────────────────────────────',
      DEV_FOOTER,
    ].join('\n');

    return ctx.reply(emptyCard, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  }

  const lines = rows.map((r, idx) => {
    const name = r.fullName || (r.username ? `@${r.username}` : 'Player');
    return `${idx + 1}. <b>${escapeHtml(name)}</b> - ${r.wins} Wins (${r.winPct}% | ${r.gamesPlayed} games)`;
  });

  const card = [
    `<b>UNO Leaderboard | ${chatTitle}</b>`,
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
    return ctx.answerCallbackQuery({ text: 'You are already in this lobby.', show_alert: true });
  }

  if (session.players.length >= MAX_PLAYERS) {
    return ctx.answerCallbackQuery({ text: 'Lobby is full (8/8 players).', show_alert: true });
  }

  if (session.wager > 0) {
    const eco = await getUserEconomy(user.id);
    if ((eco?.bits || 0) < session.wager) {
      return ctx.answerCallbackQuery({
        text: `Insufficient Bits. You need ${session.wager} Bits to join.`,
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

  await ctx.answerCallbackQuery({ text: 'Joined the UNO lobby.' });

  if (session.lobbyMessageId) {
    const { text, keyboard } = renderLobbyCard(session);
    try {
      await ctx.editMessageText(text, {
        parse_mode: 'HTML',
        reply_markup: keyboard,
        link_preview_options: { is_disabled: true },
        disable_web_page_preview: true,
      });
    } catch {}
  }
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
    return ctx.answerCallbackQuery({ text: 'Only the host or admin can start the game.', show_alert: true });
  }

  if (session.players.length < MIN_PLAYERS) {
    return ctx.answerCallbackQuery({ text: `Need at least ${MIN_PLAYERS} players to start.`, show_alert: true });
  }

  await ctx.answerCallbackQuery({ text: 'Starting UNO match.' });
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
    return ctx.answerCallbackQuery({ text: 'Only the host or admin can cancel the lobby.', show_alert: true });
  }

  if (session.lobbyMessageId) {
    await ctx.api.deleteMessage(chatId, session.lobbyMessageId).catch(() => {});
  }

  cleanupUnoSession(session);
  await ctx.answerCallbackQuery({ text: 'Lobby cancelled.' });

  try {
    await ctx.reply('UNO lobby cancelled by host/admin.');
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
      if (session.lobbyMessageId) {
        await api.deleteMessage(session.chatId, session.lobbyMessageId).catch(() => {});
      }
      cleanupUnoSession(session);
      try {
        await api.sendMessage(
          session.chatId,
          'UNO lobby cancelled: One or more players have insufficient Bits to pay the wager.',
          { parse_mode: 'HTML' }
        );
      } catch {}
      return;
    }
    session.pot = session.wager * session.players.length;
  }

  // Auto-delete lobby message when match starts
  if (session.lobbyMessageId) {
    await api.deleteMessage(session.chatId, session.lobbyMessageId).catch(() => {});
    session.lobbyMessageId = null;
  }

  session.deck = createDeck();

  for (const player of session.players) {
    player.hand = session.deck.splice(0, 7);
    player.calledUno = false;
    player.afkCount = 0;
  }

  // Draw initial top card per official unorules.com:
  // If wild4: return to draw pile, reshuffle, draw another
  let initialTop = session.deck.pop();
  while (initialTop.value === 'wild4') {
    session.deck.unshift(initialTop);
    for (let i = session.deck.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [session.deck[i], session.deck[j]] = [session.deck[j], session.deck[i]];
    }
    initialTop = session.deck.pop();
  }

  session.discardPile = [initialTop];
  session.topCard = initialTop;
  session.activeColor = initialTop.color === 'wild' ? 'red' : initialTop.color;
  session.currentPlayerIndex = 0;
  session.direction = 1;
  session.status = 'playing';

  // 1. Send starting top card sticker ONLY ONCE to group chat
  const topSticker = getCardSticker(initialTop, true);
  if (topSticker) {
    try {
      await api.sendSticker(session.chatId, topSticker);
    } catch (err) {
      console.warn('[Uno] initial sendSticker error:', err.message);
    }
  }

  // Handle initial card special effects per unorules.com:
  // - Wild: First player chooses starting color
  // - Skip: First player is skipped; second player starts
  // - Reverse: Direction becomes -1; in 2-player, first player skipped, second starts
  // - Draw 2: First player draws 2 cards and is skipped
  const firstPlayer = session.players[0];

  if (initialTop.value === 'wild') {
    session.awaitingColorFrom = firstPlayer.id;
    session.pendingWildType = 'wild';
    await sendColorPicker(api, session, firstPlayer);
    resetTurnTimer(session, api);
    return;
  }

  if (initialTop.value === 'skip') {
    await api.sendMessage(session.chatId, `${escapeHtml(firstPlayer.name)} was skipped by the starting card.`, { parse_mode: 'HTML' }).catch(() => {});
    advanceTurn(session, 1);
  } else if (initialTop.value === 'reverse') {
    session.direction = -1;
    if (session.players.length === 2) {
      await api.sendMessage(session.chatId, `Reverse starting card: ${escapeHtml(firstPlayer.name)} was skipped.`, { parse_mode: 'HTML' }).catch(() => {});
      advanceTurn(session, 1);
    }
  } else if (initialTop.value === 'draw2') {
    const drawn = drawCards(session, 2);
    firstPlayer.hand.push(...drawn);
    await api.sendMessage(session.chatId, `${escapeHtml(firstPlayer.name)} drew 2 cards and was skipped by the starting card.`, { parse_mode: 'HTML' }).catch(() => {});
    advanceTurn(session, 1);
  }

  // 2. Post turn prompt with Make your choice! button
  await sendTurnPrompt(api, session, true);
  resetTurnTimer(session, api);
}

// ----------------- Color Picker (Private Inline Prompt, Zero Emojis) -----------------

export async function sendColorPicker(api, session, player) {
  const playerMention = userMentionLink(player.id, player.name);
  const keyboard = new InlineKeyboard().switchInlineCurrent('Make your choice!', '');

  await api.sendMessage(session.chatId, `${playerMention}, choose a color.`, {
    parse_mode: 'HTML',
    reply_markup: keyboard,
    link_preview_options: { is_disabled: true },
    disable_web_page_preview: true,
  });
}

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
    return ctx.answerCallbackQuery({ text: 'You can only call UNO when you have exactly 1 card.', show_alert: true });
  }

  if (player.calledUno) {
    return ctx.answerCallbackQuery({ text: 'You have already called UNO.', show_alert: true });
  }

  player.calledUno = true;
  await ctx.answerCallbackQuery({ text: 'UNO called successfully.' });
  await ctx.reply(`<b>${escapeHtml(player.name)} called UNO!</b> (1 card left)`, { parse_mode: 'HTML' });
});

unoComposer.callbackQuery(/^uno_catch:(.+)$/, async (ctx) => {
  const chatId = ctx.match[1];
  const session = activeUnoGames.get(chatId);

  if (!session || session.status !== 'playing') {
    return ctx.answerCallbackQuery({ text: 'Game is not active.', show_alert: true });
  }

  const catcher = session.players.find((p) => p.id === ctx.from.id);
  if (!catcher) {
    return ctx.answerCallbackQuery({ text: 'Only players in this match can catch opponents.', show_alert: true });
  }

  const caughtPlayer = session.players.find((p) => p.id !== ctx.from.id && p.hand.length === 1 && !p.calledUno);

  if (!caughtPlayer) {
    return ctx.answerCallbackQuery({ text: 'No one forgot to call UNO right now.', show_alert: true });
  }

  const penaltyCards = drawCards(session, 2);
  caughtPlayer.hand.push(...penaltyCards);
  caughtPlayer.calledUno = false;

  await ctx.answerCallbackQuery({ text: `Caught ${caughtPlayer.name}! They drew 2 penalty cards.` });
  await ctx.reply(`<b>${escapeHtml(catcher.name)} caught ${escapeHtml(caughtPlayer.name)}!</b> ${escapeHtml(caughtPlayer.name)} drew 2 penalty cards.`, { parse_mode: 'HTML' });
});

// ----------------- Sticker-Based Inline Query Engine -----------------

export async function handleUnoInlineQuery(ctx) {
  const userId = ctx.from?.id;
  const chatId = userUnoGameMap.get(userId);
  const session = chatId ? activeUnoGames.get(chatId) : null;

  await initUnoStickers(ctx.api);

  if (!session || session.status !== 'playing') {
    return ctx.answerInlineQuery([
      {
        type: 'article',
        id: `uno_no_game_${Date.now()}`,
        title: 'No active UNO game found',
        description: 'Start or join an UNO match in a group with /uno',
        input_message_content: {
          message_text: 'Not in an active UNO match. Start one in a group with /uno.',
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

  // If session is awaiting color choice from this user:
  if (session.awaitingColorFrom === userId) {
    const redCount = player.hand.filter((c) => c.color === 'red').length;
    const yellowCount = player.hand.filter((c) => c.color === 'yellow').length;
    const greenCount = player.hand.filter((c) => c.color === 'green').length;
    const blueCount = player.hand.filter((c) => c.color === 'blue').length;

    const colorResults = [
      {
        type: 'article',
        id: `uno:color:${session.chatId}:red:${nonce}`,
        title: `Red (${redCount})`,
        input_message_content: { message_text: 'Color: RED' },
      },
      {
        type: 'article',
        id: `uno:color:${session.chatId}:yellow:${nonce}`,
        title: `Yellow (${yellowCount})`,
        input_message_content: { message_text: 'Color: YELLOW' },
      },
      {
        type: 'article',
        id: `uno:color:${session.chatId}:green:${nonce}`,
        title: `Green (${greenCount})`,
        input_message_content: { message_text: 'Color: GREEN' },
      },
      {
        type: 'article',
        id: `uno:color:${session.chatId}:blue:${nonce}`,
        title: `Blue (${blueCount})`,
        input_message_content: { message_text: 'Color: BLUE' },
      },
    ];

    return ctx.answerInlineQuery(colorResults, {
      cache_time: 0,
      is_personal: true,
    });
  }

  // If it IS player's turn:
  if (isMyTurn && !session.awaitingColorFrom) {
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
    player.hand.forEach((card) => {
      const playable = isCardPlayable(card, topCard, activeColor);
      const stickerFileId = getCardSticker(card, playable);
      if (stickerFileId) {
        results.push({
          type: 'sticker',
          id: playable ? `uno:play:${session.chatId}:${card.id}:${nonce}` : `uno:noop:${session.chatId}:${card.id}:${nonce}`,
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
  } else {
    // Not my turn: show all cards dimmed
    player.hand.forEach((card) => {
      const stickerFileId = getCardSticker(card, false);
      if (stickerFileId) {
        results.push({
          type: 'sticker',
          id: `uno:noop:${session.chatId}:${card.id}:${nonce}`,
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

// ----------------- ChosenInlineResult Handler (NO Duplicate sendSticker) -----------------

export async function handleUnoChosenInlineResult(ctx) {
  const resultId = ctx.chosenInlineResult?.result_id || '';
  if (!resultId.startsWith('uno:')) return;

  const parts = resultId.split(':');
  const action = parts[1]; // 'play' | 'draw' | 'pass' | 'info' | 'noop' | 'color'
  const chatId = parts[2];
  const session = activeUnoGames.get(chatId);

  if (!session || session.status !== 'playing') return;

  const userId = ctx.from?.id;

  // Out-of-turn selection notice
  if (action === 'noop') {
    const playerMention = userMentionLink(userId, ctx.from?.first_name || 'Player');
    await ctx.api.sendMessage(chatId, `${playerMention}, it is not your turn.`, {
      parse_mode: 'HTML',
    }).catch(() => {});
    return;
  }

  if (action === 'info') {
    const topCardText = `${(session.topCard?.color || '').toUpperCase()} ${session.topCard?.value}`;
    const playerCounts = session.players.map((p) => `${p.name}: ${p.hand.length}`).join(' | ');
    await ctx.api.sendMessage(chatId, `UNO Info: Top Card: ${topCardText} (${(session.activeColor || '').toUpperCase()})\nPlayers: ${playerCounts}`, {
      parse_mode: 'HTML',
    }).catch(() => {});
    return;
  }

  // Handle inline private color selection
  if (action === 'color') {
    if (session.awaitingColorFrom !== userId) {
      const playerMention = userMentionLink(userId, ctx.from?.first_name || 'Player');
      await ctx.api.sendMessage(chatId, `${playerMention}, it is not your turn.`, {
        parse_mode: 'HTML',
      }).catch(() => {});
      return;
    }

    const chosenColor = parts[3]; // 'red' | 'yellow' | 'green' | 'blue'
    if (!['red', 'yellow', 'green', 'blue'].includes(chosenColor)) return;

    session.activeColor = chosenColor;
    const isWild4 = session.pendingWildType === 'wild4';
    const player = session.players.find((p) => p.id === userId);

    session.awaitingColorFrom = null;
    session.pendingWildType = null;

    const colorUpper = chosenColor.toUpperCase();

    if (isWild4) {
      const victimIndex = getNextIndex(session, 1);
      const victim = session.players[victimIndex];
      const drawn = drawCards(session, 4);
      victim.hand.push(...drawn);

      await ctx.api.sendMessage(
        session.chatId,
        `${escapeHtml(player.name)} chose ${colorUpper}. ${escapeHtml(victim.name)} drew 4 cards and was skipped.`,
        { parse_mode: 'HTML' }
      ).catch(() => {});

      // Advance turn by 2 (skip victim)
      advanceTurn(session, 2);
    } else {
      await ctx.api.sendMessage(
        session.chatId,
        `${escapeHtml(player.name)} chose ${colorUpper}.`,
        { parse_mode: 'HTML' }
      ).catch(() => {});

      // Advance turn by 1
      advanceTurn(session, 1);
    }

    if (player && player.hand.length === 0) {
      await handleUnoVictory(session, player, ctx.api);
      return;
    }

    await sendTurnPrompt(ctx.api, session, false);
    resetTurnTimer(session, ctx.api);
    return;
  }

  const currentP = session.players[session.currentPlayerIndex];
  if (!currentP || currentP.id !== userId) {
    const playerMention = userMentionLink(userId, ctx.from?.first_name || 'Player');
    await ctx.api.sendMessage(chatId, `${playerMention}, it is not your turn.`, {
      parse_mode: 'HTML',
    }).catch(() => {});
    return;
  }

  if (session.awaitingColorFrom) return;

  currentP.afkCount = 0;

  if (action === 'draw') {
    if (session.hasDrawnThisTurn) return;
    const drawn = drawCards(session, 1);
    if (drawn.length > 0) {
      currentP.hand.push(...drawn);
    }
    session.hasDrawnThisTurn = true;
    await ctx.api.sendMessage(chatId, `${escapeHtml(currentP.name)} drew 1 card.`, { parse_mode: 'HTML' }).catch(() => {});
    // Re-prompt so player can play the drawn card or pass
    await sendTurnPrompt(ctx.api, session, false);
    resetTurnTimer(session, ctx.api);
    return;
  }

  if (action === 'pass') {
    if (!session.hasDrawnThisTurn) return;
    session.hasDrawnThisTurn = false;
    await ctx.api.sendMessage(chatId, `${escapeHtml(currentP.name)} passed turn.`, { parse_mode: 'HTML' }).catch(() => {});
    advanceTurn(session, 1);
    await sendTurnPrompt(ctx.api, session, false);
    resetTurnTimer(session, ctx.api);
    return;
  }

  if (action === 'play') {
    const cardId = parts[3];
    const cardIdx = currentP.hand.findIndex((c) => c.id === cardId);
    if (cardIdx === -1) return;

    const card = currentP.hand[cardIdx];
    if (!isCardPlayable(card, session.topCard, session.activeColor)) {
      return; // Not legal
    }

    // Play card: remove from hand and add to discard pile
    currentP.hand.splice(cardIdx, 1);
    session.discardPile.push(card);
    session.topCard = card;

    // NOTE: Telegram automatically sent the sticker into chat via chosen_inline_result!
    // Do NOT call api.sendSticker again.

    if (currentP.hand.length === 1) {
      currentP.calledUno = false;
    }

    // Victory check
    if (currentP.hand.length === 0 && card.color !== 'wild') {
      await handleUnoVictory(session, currentP, ctx.api);
      return;
    }

    const n = session.players.length;

    // Strict Universal UNO Rules (unorules.com)
    if (card.color === 'wild') {
      session.awaitingColorFrom = currentP.id;
      session.pendingWildType = card.value; // 'wild' or 'wild4'
      await sendColorPicker(ctx.api, session, currentP);
      return;
    }

    session.activeColor = card.color;

    if (card.value === 'skip') {
      const victimIndex = getNextIndex(session, 1);
      const victim = session.players[victimIndex];
      await ctx.api.sendMessage(session.chatId, `${escapeHtml(victim.name)} was skipped.`, { parse_mode: 'HTML' }).catch(() => {});
      // In 2-player (n === 2), advancing by 2 brings the turn right back to current player
      advanceTurn(session, 2);
    } else if (card.value === 'reverse') {
      session.direction *= -1;
      if (n === 2) {
        // Silent 2-player handoff: keep turn on the player who played Reverse
        session.hasDrawnThisTurn = false;
        session.awaitingColorFrom = null;
        session.pendingWildType = null;
      } else {
        const dirWord = session.direction === 1 ? 'clockwise' : 'counter-clockwise';
        await ctx.api.sendMessage(session.chatId, `Direction reversed (${dirWord}).`, { parse_mode: 'HTML' }).catch(() => {});
        advanceTurn(session, 1);
      }
    } else if (card.value === 'draw2') {
      const victimIndex = getNextIndex(session, 1);
      const victim = session.players[victimIndex];
      const drawn = drawCards(session, 2);
      victim.hand.push(...drawn);
      await ctx.api.sendMessage(session.chatId, `${escapeHtml(victim.name)} drew 2 cards and was skipped.`, { parse_mode: 'HTML' }).catch(() => {});
      // In 2-player (n === 2), advancing by 2 brings the turn right back to current player
      advanceTurn(session, 2);
    } else {
      // Normal number card (0..9)
      advanceTurn(session, 1);
    }

    await sendTurnPrompt(ctx.api, session, false);
    resetTurnTimer(session, ctx.api);
  }
}
