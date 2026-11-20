import crypto from 'crypto';
import { Composer, InlineKeyboard } from 'grammy';
import {
  getUserEconomy,
  addBits,
  awardDuelPot,
  lockUnoPotEscrow,
  refundUnoWagers,
  recordUnoResult,
} from '../db.js';

export const unoComposer = new Composer();

// Active games: chatId -> UnoGameSession
export const activeUnoGames = new Map();

// Quick lookup: userId -> chatId (so inline query can locate the player's active game instantly)
export const userUnoGameMap = new Map();

const DEV_FOOTER = 'dev: <a href="https://t.me/souldumpp">Soul</a>';
const CASUAL_WINNER_PRIZE = 50; // Bits awarded to winner of a free/casual match
const MIN_PLAYERS = 2;
const MAX_PLAYERS = 8;
const TURN_TIMEOUT_SEC = 60;
const LOBBY_IDLE_TIMEOUT_MS = 15 * 60 * 1000; // 15 mins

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

/**
 * Format card name and emoji
 */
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
    // Wild heavy deck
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
    // Lots of wild cards
    for (let i = 0; i < 8; i++) {
      deck.push({ color: 'wild', value: 'wild' });
      deck.push({ color: 'wild', value: 'wild4' });
    }
  } else if (mode === 'fast') {
    // Action heavy, fewer number cards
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
    // Classic 108 card deck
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

/**
 * Check if a card is legally playable on the current discard pile
 */
export function isCardPlayable(card, topCard, activeColor) {
  if (!card || !topCard) return false;
  if (card.color === 'wild') return true;
  if (card.color === activeColor) return true;
  if (card.value === topCard.value) return true;
  return false;
}

/**
 * Check whether a user is an administrator or creator in a specific chat.
 */
async function isAdmin(ctx, chatId, userId) {
  if (!chatId || !userId) return false;
  try {
    const member = await ctx.api.getChatMember(chatId, userId);
    return member.status === 'creator' || member.status === 'administrator';
  } catch (err) {
    return false;
  }
}

/**
 * Clean up game session and user lookups
 */
function cleanupUnoSession(session) {
  if (!session) return;
  if (session.idleTimer) clearTimeout(session.idleTimer);
  if (session.turnTimer) clearTimeout(session.turnTimer);

  for (const p of session.players) {
    userUnoGameMap.delete(p.id);
  }
  activeUnoGames.delete(session.chatId);
}

// ----------------- Lobby Rendering -----------------

function renderLobbyCard(session) {
  const { mode, wager, players, host } = session;
  const pot = wager * players.length;
  const entryText = wager > 0 ? `${wager} Bits each (<b>Pot:</b> ${pot} Bits)` : `Free (<b>+${CASUAL_WINNER_PRIZE} Bits Prize</b>)`;

  const playerLines = players.map((p, idx) => {
    const isH = p.id === host.id ? ' <i>(Host)</i>' : '';
    return `${idx + 1}. ${userMentionLink(p.id, p.name)}${isH}`;
  }).join('\n');

  const text = [
    '<b>UNO CARD GAME — LOBBY</b>',
    '─────────────────────────────',
    `<b>Mode:</b> ${mode.toUpperCase()}`,
    `<b>Entry Fee:</b> ${entryText}`,
    `<b>Host:</b> ${userMentionLink(host.id, host.name)}`,
    '',
    `<b>Players (${players.length}/${MAX_PLAYERS}):</b>`,
    playerLines || '<i>No players yet</i>',
    '',
    '<i>Tap <b>Join Game</b> to enter. Host or admin can start when 2+ players join.</i>',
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

// ----------------- Game Board Rendering -----------------

export function renderGameBoard(session) {
  const { mode, pot, wager, topCard, activeColor, players, currentPlayerIndex, direction, pendingWildPlayerId } = session;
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
    `<b>Turn:</b> ${userMentionLink(currentPlayer.id, currentPlayer.name)} (60s)`,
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

  // Play / View hand button via inline query
  keyboard.switchInlineQueryCurrentChat('🃏 Play / View Hand', '');

  // UNO / Catch buttons if any player has 1 card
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

/**
 * Advance turn by step count, handling direction
 */
export function advanceTurn(session, steps = 1) {
  const numPlayers = session.players.length;
  session.currentPlayerIndex = (session.currentPlayerIndex + (session.direction * steps) % numPlayers + numPlayers) % numPlayers;
  session.hasDrawnThisTurn = false;
  session.pendingWildPlayerId = null;
}

/**
 * Draw cards from deck, reshuffling discard pile if empty
 */
export function drawCards(session, count = 1) {
  const drawn = [];
  for (let i = 0; i < count; i++) {
    if (session.deck.length === 0) {
      if (session.discardPile.length <= 1) {
        // Discard pile only has top card, cannot reshuffle
        break;
      }
      const top = session.discardPile.pop();
      const rest = session.discardPile;
      session.discardPile = [top];
      // Shuffle rest into deck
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

/**
 * Start or reset 60-second AFK timer
 */
function resetTurnTimer(session, api) {
  if (session.turnTimer) {
    clearTimeout(session.turnTimer);
    session.turnTimer = null;
  }

  session.turnTimer = setTimeout(async () => {
    const s = activeUnoGames.get(session.chatId);
    if (!s || s.status !== 'playing') return;

    const currentP = s.players[s.currentPlayerIndex];
    if (!currentP) return;

    // AFK logic: auto draw 1 card, advance turn
    currentP.afkCount = (currentP.afkCount || 0) + 1;
    const drawn = drawCards(s, 1);
    if (drawn.length > 0) {
      currentP.hand.push(...drawn);
    }

    s.lastActionText = `⏰ ${escapeHtml(currentP.name)} timed out! Auto-drew 1 card. (Strike ${currentP.afkCount}/3)`;

    if (currentP.afkCount >= 3) {
      // Auto-kick player
      s.lastActionText = `🚪 ${escapeHtml(currentP.name)} was kicked for 3 AFK strikes!`;
      userUnoGameMap.delete(currentP.id);
      s.players.splice(s.currentPlayerIndex, 1);

      if (s.players.length < 2) {
        // Game ends! Remaining player wins
        const winner = s.players[0];
        await handleUnoVictory(s, winner, api, 'Opponents all disconnected or timed out.');
        return;
      }

      // Re-adjust index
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
  }, TURN_TIMEOUT_SEC * 1000);
}

/**
 * Handle game victory, pay out pot or casual reward, update stats
 */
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
 * /uno [wager]
 */
unoComposer.command('uno', async (ctx) => {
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

    // Check host balance if wager game
    if (wager > 0) {
      const eco = await getUserEconomy(hostUser.id);
      if ((eco?.bits || 0) < wager) {
        return ctx.reply(`You don't have enough Bits to host a ${wager} Bits UNO game (Balance: <b>${eco?.bits || 0} ⌬</b>).`, {
          parse_mode: 'HTML',
          reply_parameters: { message_id: ctx.message.message_id },
        });
      }
    }

    const hostName = [hostUser.first_name, hostUser.last_name].filter(Boolean).join(' ') || hostUser.first_name || 'Host';

    const session = {
      chatId,
      messageId: null,
      host: { id: hostUser.id, name: hostName, username: hostUser.username || null },
      mode: 'classic', // 'classic' | 'fast' | 'wild'
      wager,
      pot: wager,
      status: 'lobby', // 'lobby' | 'playing' | 'finished'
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
      pendingWildPlayerId: null,
      pendingWildValue: null,
      lastActionText: '',
      turnTimer: null,
      idleTimer: null,
      createdAt: Date.now(),
    };

    activeUnoGames.set(chatId, session);
    userUnoGameMap.set(hostUser.id, chatId);

    // 15-minute lobby idle auto-cancel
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
  } catch (err) {
    console.error('[Uno] /uno error:', err);
    ctx.reply('Failed to open UNO lobby. Please try again.');
  }
});

/**
 * /startuno
 */
unoComposer.command('startuno', async (ctx) => {
  const chatId = String(ctx.chat.id);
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
 * /enduno
 */
unoComposer.command('enduno', async (ctx) => {
  const chatId = String(ctx.chat.id);
  const session = activeUnoGames.get(chatId);

  if (!session) {
    return ctx.reply('No active UNO lobby or match running in this chat.', {
      reply_parameters: ctx.message?.message_id ? { message_id: ctx.message.message_id } : undefined,
    });
  }

  const userId = ctx.from?.id;
  const isHost = userId === session.host.id;
  const authorized = isHost || (await isAdmin(ctx, chatId, userId));

  if (!authorized) {
    return ctx.reply('⚠️ Only the host or a group administrator can cancel or end this UNO game.', {
      reply_parameters: { message_id: ctx.message.message_id },
    });
  }

  // Refund if wager game in progress
  if (session.wager > 0 && session.status === 'playing') {
    await refundUnoWagers(session.players, session.wager);
  }

  cleanupUnoSession(session);

  try {
    if (session.messageId) {
      await ctx.api.editMessageText(
        chatId,
        session.messageId,
        '<b>UNO MATCH TERMINATED</b>\n─────────────────────────────\n<i>Game ended by host/admin. Any escrowed buy-ins have been refunded.</i>',
        { parse_mode: 'HTML' }
      );
    }
  } catch {}

  await ctx.reply('UNO match has been ended and cleared.', {
    reply_parameters: { message_id: ctx.message.message_id },
  });
});

// ----------------- Lobby Callback Handlers -----------------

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

  // Wager check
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

  // Clear idle timer
  if (session.idleTimer) {
    clearTimeout(session.idleTimer);
    session.idleTimer = null;
  }

  // Escrow buy-ins if wager > 0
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

  // Build deck & deal cards
  session.deck = createDeck(session.mode);
  const startingCards = session.mode === 'fast' ? 5 : 7;

  for (const player of session.players) {
    player.hand = session.deck.splice(0, startingCards);
    player.calledUno = false;
    player.afkCount = 0;
  }

  // Draw initial top card (non-wild preferred for smooth start)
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

  // Render board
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

/**
 * Wild Color Selection
 */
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

  // If wild +4, next player draws 4 cards and is skipped!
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

  // Check win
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

/**
 * Say UNO!
 */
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

/**
 * Catch! (Penalty for not calling UNO)
 */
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

  // Find any player with 1 card who forgot to call UNO
  const caughtPlayer = session.players.find((p) => p.id !== ctx.from.id && p.hand.length === 1 && !p.calledUno);

  if (!caughtPlayer) {
    return ctx.answerCallbackQuery({ text: 'No one forgot to call UNO right now.', show_alert: true });
  }

  // Penalty: draw 2 cards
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

// ----------------- Telegram Inline Query & ChosenInlineResult Engine -----------------

/**
 * Handle inline queries: shows the player's personal hand
 */
export async function handleUnoInlineQuery(ctx) {
  const userId = ctx.from?.id;
  const chatId = userUnoGameMap.get(userId);
  const session = chatId ? activeUnoGames.get(chatId) : null;

  // If player is not currently in an active game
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
  const activeColorEmoji = COLORS[activeColor]?.emoji || '🌈';
  const results = [];
  const nonce = Date.now();

  // 1. Status / Info Header Card
  const topCardText = formatCard(topCard);
  const turnOwner = session.players[session.currentPlayerIndex];
  const turnLabel = isMyTurn ? '👉 YOUR TURN!' : `Waiting for ${turnOwner?.name || 'Player'}`;

  results.push({
    type: 'article',
    id: `uno:info:${session.chatId}:${nonce}`,
    title: `Top Card: ${topCardText} (${activeColorEmoji})`,
    description: `${turnLabel} • You have ${player.hand.length} cards`,
    input_message_content: {
      message_text: `Current top card in UNO: ${topCardText} (${activeColorEmoji})`,
    },
  });

  // 2. Action Buttons (When it's the player's turn and not waiting for wild color pick)
  if (isMyTurn && !session.pendingWildPlayerId) {
    if (!session.hasDrawnThisTurn) {
      results.push({
        type: 'article',
        id: `uno:draw:${session.chatId}:${nonce}`,
        title: '📥 Draw a Card',
        description: 'Draw 1 card from the deck',
        input_message_content: {
          message_text: `🃏 ${escapeHtml(player.name)} drew a card from the deck.`,
        },
      });
    } else {
      results.push({
        type: 'article',
        id: `uno:pass:${session.chatId}:${nonce}`,
        title: '⏭ Pass Turn',
        description: 'Pass turn to next player',
        input_message_content: {
          message_text: `🃏 ${escapeHtml(player.name)} passed their turn.`,
        },
      });
    }
  }

  // 3. Player's Hand Cards
  player.hand.forEach((card, index) => {
    const playable = isMyTurn && !session.pendingWildPlayerId && isCardPlayable(card, topCard, activeColor);
    const cardTitle = formatCard(card);
    const prefix = playable ? '✅ ' : '❌ ';

    results.push({
      type: 'article',
      id: `uno:play:${session.chatId}:${index}:${nonce}`,
      title: `${prefix}${cardTitle}`,
      description: playable ? 'Tap to play this card' : (isMyTurn ? 'Cannot play this card on current top' : 'Not your turn'),
      input_message_content: {
        message_text: `🃏 ${escapeHtml(player.name)} played ${cardTitle}!`,
      },
    });
  });

  return ctx.answerInlineQuery(results, {
    cache_time: 0,
    is_personal: true,
  });
}

/**
 * Handle chosen inline results: strictly verifies turn & executes game logic
 */
export async function handleUnoChosenInlineResult(ctx) {
  const resultId = ctx.chosenInlineResult?.result_id || '';
  if (!resultId.startsWith('uno:')) return;

  const parts = resultId.split(':');
  const action = parts[1]; // 'info' | 'draw' | 'pass' | 'play'
  const chatId = parts[2];
  const session = activeUnoGames.get(chatId);

  if (!session || session.status !== 'playing') return;

  const userId = ctx.from?.id;
  const currentP = session.players[session.currentPlayerIndex];

  // Ignore info clicks
  if (action === 'info') return;

  // Turn security check
  if (!currentP || currentP.id !== userId) {
    // Reject action if not current player
    return;
  }

  // Disallow card play while waiting for wild color pick
  if (session.pendingWildPlayerId) {
    return;
  }

  currentP.afkCount = 0; // reset AFK counter on player action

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
      return; // Invalid play
    }

    // Play card: remove from hand and add to discard pile
    currentP.hand.splice(cardIdx, 1);
    session.discardPile.push(card);
    session.topCard = card;

    const cardDisplay = formatCard(card);

    // If player now has 1 card, reset calledUno flag
    if (currentP.hand.length === 1) {
      currentP.calledUno = false;
    }

    // Check immediate win condition (if not wild needing color)
    if (currentP.hand.length === 0 && card.color !== 'wild') {
      await handleUnoVictory(session, currentP, ctx.api);
      return;
    }

    // Execute card action effects
    const numPlayers = session.players.length;

    if (card.color === 'wild') {
      // Prompt wild color picker
      session.pendingWildPlayerId = currentP.id;
      session.pendingWildValue = card.value; // 'wild' or 'wild4'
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
          // Official UNO rules: Reverse acts as Skip in 2-player games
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
        // Standard number card
        session.lastActionText = `🃏 <b>${escapeHtml(currentP.name)} played ${cardDisplay}!</b>`;
        advanceTurn(session, 1);
      }
    }

    // Update board message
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
