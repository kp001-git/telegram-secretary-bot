import crypto from 'crypto';
import { Composer, InlineKeyboard } from 'grammy';
import {
  getUserEconomy,
  findUserEconomy,
  lockDuelEscrow,
  awardDuelPot,
  addBits,
} from '../db.js';

export const duelComposer = new Composer();

// Active duel invitations & running duels: duelId -> DuelSession
export const activeDuels = new Map();

// User active duel locks: userId -> duelId (prevents overlapping challenges / double escrow)
export const userDuelLocks = new Map();

const DEV_FOOTER = 'dev: <a href="https://t.me/souldumpp">Soul</a>';
const CHALLENGE_EXPIRY_MS = 60 * 1000; // 60 seconds
const MIN_WAGER = 10;
const MAX_WAGER = 100000;
const CHAMBER_DELAY_MS = 2000;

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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clearDuelLocks(session) {
  if (!session) return;
  if (session.challenger?.id) {
    userDuelLocks.delete(Number(session.challenger.id));
  }
  if (session.opponent?.id) {
    userDuelLocks.delete(Number(session.opponent.id));
  }
  if (session.expiryTimer) {
    clearTimeout(session.expiryTimer);
    session.expiryTimer = null;
  }
  activeDuels.delete(session.duelId);
}

/**
 * Command: /roulette [@username] <amount> or /roulette <amount> (in reply to target)
 * Alias: /rr
 */
duelComposer.command(['roulette', 'rr'], async (ctx) => {
  // 1. Group Chats Only
  if (ctx.chat?.type === 'private') {
    return ctx.reply('Sorry, Russian Roulette duels can only be fought in group chats.', {
      reply_parameters: ctx.message?.message_id ? { message_id: ctx.message.message_id } : undefined,
    });
  }

  const chatId = String(ctx.chat.id);
  const challengerUser = ctx.from;
  if (!challengerUser) return;
  const challengerId = challengerUser.id;

  // Active Duel Lock Check for Challenger
  if (userDuelLocks.has(challengerId)) {
    return ctx.reply('You already have a duel pending or in progress! Finish or cancel it first.', {
      reply_parameters: { message_id: ctx.message.message_id },
    });
  }

  const rawText = (ctx.message?.text || '').trim();
  const parts = rawText.split(/\s+/).slice(1); // remove command

  let targetUser = null;
  let wagerAmount = null;

  // Case A: Reply to someone's message
  if (ctx.message?.reply_to_message?.from) {
    targetUser = ctx.message.reply_to_message.from;
    // The first argument should be amount
    if (parts.length > 0) {
      wagerAmount = parseInt(parts[0], 10);
    }
  } else {
    // Case B: Mentions username or ID -> /roulette @username 100 or /roulette 100 @username
    if (parts.length >= 2) {
      const p0 = parts[0];
      const p1 = parts[1];

      if (/^\d+$/.test(p0) && !/^\d+$/.test(p1)) {
        wagerAmount = parseInt(p0, 10);
        targetUser = await resolveTargetUser(ctx, p1);
      } else if (!/^\d+$/.test(p0) && /^\d+$/.test(p1)) {
        targetUser = await resolveTargetUser(ctx, p0);
        wagerAmount = parseInt(p1, 10);
      }
    }
  }

  if (!targetUser) {
    return ctx.reply(
      'Usage:\n• Reply to a user with <code>/roulette &lt;amount&gt;</code>\n• Or type <code>/roulette @username &lt;amount&gt;</code> (or <code>/rr</code>)',
      {
        parse_mode: 'HTML',
        reply_parameters: { message_id: ctx.message.message_id },
      }
    );
  }

  // Self or Bot Check
  if (targetUser.id === challengerId) {
    return ctx.reply('You cannot challenge yourself to a duel.', {
      reply_parameters: { message_id: ctx.message.message_id },
    });
  }
  if (targetUser.is_bot) {
    return ctx.reply('Bots cannot participate in Russian Roulette duels.', {
      reply_parameters: { message_id: ctx.message.message_id },
    });
  }

  // Active Duel Lock Check for Opponent
  if (userDuelLocks.has(targetUser.id)) {
    return ctx.reply(`${targetUser.first_name || 'Opponent'} is already engaged in an active duel.`, {
      reply_parameters: { message_id: ctx.message.message_id },
    });
  }

  // Wager Validation
  if (isNaN(wagerAmount) || wagerAmount < MIN_WAGER) {
    return ctx.reply(`Minimum wager is ${MIN_WAGER} ⌬ Bits.`, {
      reply_parameters: { message_id: ctx.message.message_id },
    });
  }
  if (wagerAmount > MAX_WAGER) {
    return ctx.reply(`Maximum wager is ${MAX_WAGER} ⌬ Bits.`, {
      reply_parameters: { message_id: ctx.message.message_id },
    });
  }

  // Balance Check for Challenger & Opponent
  const [challengerEco, opponentEco] = await Promise.all([
    getUserEconomy(challengerId),
    getUserEconomy(targetUser.id),
  ]);

  if ((challengerEco.bits || 0) < wagerAmount) {
    return ctx.reply(
      `You don't have enough Bits for this wager! Your balance: <b>${challengerEco.bits || 0} ⌬</b>`,
      {
        parse_mode: 'HTML',
        reply_parameters: { message_id: ctx.message.message_id },
      }
    );
  }

  if ((opponentEco.bits || 0) < wagerAmount) {
    return ctx.reply(
      `${escapeHtml(targetUser.first_name || 'Opponent')} does not have enough Bits (${opponentEco.bits || 0} ⌬) for this wager.`,
      {
        parse_mode: 'HTML',
        reply_parameters: { message_id: ctx.message.message_id },
      }
    );
  }

  // Setup Duel Session
  const duelId = crypto.randomUUID().slice(0, 8);
  const challengerName = [challengerUser.first_name, challengerUser.last_name].filter(Boolean).join(' ') || challengerUser.first_name || 'Challenger';
  const opponentName = [targetUser.first_name, targetUser.last_name].filter(Boolean).join(' ') || targetUser.first_name || 'Opponent';

  const session = {
    duelId,
    chatId,
    messageId: null,
    amount: wagerAmount,
    pot: wagerAmount * 2,
    status: 'pending', // 'pending' | 'active' | 'finished' | 'cancelled'
    challenger: {
      id: challengerId,
      name: challengerName,
      username: challengerUser.username || null,
    },
    opponent: {
      id: targetUser.id,
      name: opponentName,
      username: targetUser.username || null,
    },
    bulletChamber: Math.floor(Math.random() * 6), // 0 to 5
    firstShooter: Math.random() < 0.5 ? 'challenger' : 'opponent',
    expiryTimer: null,
    createdAt: Date.now(),
  };

  activeDuels.set(duelId, session);
  userDuelLocks.set(challengerId, duelId);
  userDuelLocks.set(targetUser.id, duelId);

  // 60-Second Expiry Timer
  session.expiryTimer = setTimeout(async () => {
    const d = activeDuels.get(duelId);
    if (d && d.status === 'pending') {
      clearDuelLocks(d);
      try {
        await ctx.api.editMessageText(
          d.chatId,
          d.messageId,
          `<b>RUSSIAN ROULETTE DUEL</b>\n─────────────────────────────\n<i>Duel expired — opponent didn't show up.</i>`,
          { parse_mode: 'HTML' }
        );
      } catch {}
    }
  }, CHALLENGE_EXPIRY_MS);

  const challengerMention = userMentionLink(challengerId, challengerName);
  const opponentMention = userMentionLink(targetUser.id, opponentName);

  const cardText = [
    '<b>RUSSIAN ROULETTE DUEL</b>',
    '─────────────────────────────',
    `<b>Challenger:</b> ${challengerMention}`,
    `<b>Opponent:</b> ${opponentMention}`,
    `<b>Wager:</b> ${wagerAmount} Bits each (<b>Pot:</b> ${wagerAmount * 2} Bits)`,
    '',
    `<i>${opponentMention}, you have 60s to accept or back down.</i>`,
    '─────────────────────────────',
    DEV_FOOTER,
  ].join('\n');

  const keyboard = new InlineKeyboard()
    .text('Accept Duel', `duel_accept:${duelId}`)
    .text('Decline', `duel_decline:${duelId}`);

  const sent = await ctx.reply(cardText, {
    parse_mode: 'HTML',
    reply_markup: keyboard,
    link_preview_options: { is_disabled: true },
    disable_web_page_preview: true,
  });

  session.messageId = sent.message_id;
});

/**
 * Resolve target user from @username or text entity
 */
async function resolveTargetUser(ctx, identifier) {
  const clean = String(identifier || '').trim().replace(/^@/, '');
  if (!clean) return null;

  // Check if message has mention entities with user objects
  if (ctx.message?.entities) {
    for (const ent of ctx.message.entities) {
      if (ent.type === 'text_mention' && ent.user) {
        return ent.user;
      }
    }
  }

  // Search economy DB for user info
  const found = await findUserEconomy(clean);
  if (found && found.userId) {
    return {
      id: Number(found.userId),
      first_name: found.fullName || found.username || 'Opponent',
      username: found.username || null,
      is_bot: false,
    };
  }

  return null;
}

/**
 * Callback: duel_decline:<duelId>
 */
duelComposer.callbackQuery(/^duel_decline:(.+)$/, async (ctx) => {
  const duelId = ctx.match[1];
  const session = activeDuels.get(duelId);

  if (!session || session.status !== 'pending') {
    return ctx.answerCallbackQuery({ text: 'Duel invitation is no longer active.', show_alert: true });
  }

  const clickerId = ctx.from?.id;
  if (clickerId !== session.opponent.id && clickerId !== session.challenger.id) {
    return ctx.answerCallbackQuery({ text: 'Only the challenger or opponent can decline.', show_alert: true });
  }

  clearDuelLocks(session);
  await ctx.answerCallbackQuery({ text: 'Duel declined.' });

  const declinerName = clickerId === session.opponent.id ? session.opponent.name : session.challenger.name;
  const declineText = [
    '<b>RUSSIAN ROULETTE DUEL</b>',
    '─────────────────────────────',
    `<i>Duel was declined by ${escapeHtml(declinerName)}. No Bits were deducted.</i>`,
  ].join('\n');

  try {
    await ctx.editMessageText(declineText, { parse_mode: 'HTML' });
  } catch {}
});

/**
 * Callback: duel_accept:<duelId>
 */
duelComposer.callbackQuery(/^duel_accept:(.+)$/, async (ctx) => {
  const duelId = ctx.match[1];
  const session = activeDuels.get(duelId);

  if (!session || session.status !== 'pending') {
    return ctx.answerCallbackQuery({ text: 'Duel invitation is no longer active.', show_alert: true });
  }

  const clickerId = ctx.from?.id;
  // ONLY opponent can accept
  if (clickerId !== session.opponent.id) {
    return ctx.answerCallbackQuery({
      text: '⚠️ Only the challenged opponent can accept this duel!',
      show_alert: true,
    });
  }

  if (session.expiryTimer) {
    clearTimeout(session.expiryTimer);
    session.expiryTimer = null;
  }

  session.status = 'active';
  await ctx.answerCallbackQuery({ text: 'Duel accepted! Spinning cylinder...' });

  // Atomic Escrow deduction from both players
  const escrowOk = await lockDuelEscrow(session.challenger.id, session.opponent.id, session.amount);
  if (!escrowOk) {
    clearDuelLocks(session);
    try {
      await ctx.editMessageText(
        '<b>RUSSIAN ROULETTE DUEL</b>\n─────────────────────────────\n<i>Duel cancelled — one of the players has insufficient Bits balance.</i>',
        { parse_mode: 'HTML' }
      );
    } catch {}
    return;
  }

  // Run Live 6-Chamber Russian Roulette Animation Sequence
  runDuelSequence(session, ctx.api).catch((err) => {
    console.error(`[Duel] Error executing duel ${session.duelId}:`, err);
    clearDuelLocks(session);
  });
});

/**
 * Sequence runner with live single-message chamber edits
 */
async function runDuelSequence(session, api) {
  const { chatId, messageId, pot, amount, bulletChamber, challenger, opponent } = session;

  // Step 0: Cylinder spinning
  try {
    await api.editMessageText(
      chatId,
      messageId,
      [
        `<b>RUSSIAN ROULETTE — POT: ${pot} BITS</b>`,
        '─────────────────────────────',
        '<i>Spinning the 6-chamber cylinder...</i>',
        '<i>Click... click... click...</i>',
      ].join('\n'),
      { parse_mode: 'HTML' }
    );
  } catch {}

  await sleep(CHAMBER_DELAY_MS);

  // Turn alternation: if firstShooter is challenger, p1 is challenger, p2 is opponent
  const shooterA = session.firstShooter === 'challenger' ? challenger : opponent;
  const shooterB = session.firstShooter === 'challenger' ? opponent : challenger;

  for (let chamberIdx = 0; chamberIdx <= bulletChamber; chamberIdx++) {
    const isLiveRound = chamberIdx === bulletChamber;
    const currentShooter = chamberIdx % 2 === 0 ? shooterA : shooterB;
    const nextShooter = chamberIdx % 2 === 0 ? shooterB : shooterA;

    const currentMention = userMentionLink(currentShooter.id, currentShooter.name);
    const nextMention = userMentionLink(nextShooter.id, nextShooter.name);

    if (!isLiveRound) {
      // Empty chamber (*CLICK*)
      const chamberText = [
        `<b>RUSSIAN ROULETTE — POT: ${pot} BITS</b>`,
        '─────────────────────────────',
        `Chamber ${chamberIdx + 1}/6 — ${currentMention} pulls the trigger...`,
        '<b>*CLICK*</b> — Empty chamber. Survived.',
        '',
        `<i>Passing the revolver to ${nextMention}...</i>`,
        '─────────────────────────────',
        DEV_FOOTER,
      ].join('\n');

      try {
        await api.editMessageText(chatId, messageId, chamberText, {
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
          disable_web_page_preview: true,
        });
      } catch (err) {
        if (!err.message?.includes('message is not modified')) {
          console.warn('[Duel] Edit chamber warn:', err.message);
        }
      }

      await sleep(CHAMBER_DELAY_MS);
    } else {
      // Live round (*BANG!*)
      const survivor = nextShooter;
      const eliminated = currentShooter;

      // Award pot to survivor
      await awardDuelPot(survivor.id, survivor.username, survivor.name, pot);

      const survivorMention = userMentionLink(survivor.id, survivor.name);
      const eliminatedMention = userMentionLink(eliminated.id, eliminated.name);

      const finalBangText = [
        `<b>RUSSIAN ROULETTE — POT: ${pot} BITS</b>`,
        '─────────────────────────────',
        `Chamber ${chamberIdx + 1}/6 — ${eliminatedMention} pulls the trigger...`,
        '<b>*BANG!*</b>',
        '',
        `<b>Winner:</b> ${survivorMention} (+${pot} Bits)`,
        `<b>Eliminated:</b> ${eliminatedMention} (-${amount} Bits)`,
        '─────────────────────────────',
        DEV_FOOTER,
      ].join('\n');

      try {
        await api.editMessageText(chatId, messageId, finalBangText, {
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
          disable_web_page_preview: true,
        });
      } catch (err) {
        console.error('[Duel] Final edit error:', err.message);
      }

      // Cleanup
      clearDuelLocks(session);
      break;
    }
  }
}

