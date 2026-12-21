import crypto from 'crypto';
import { Composer, InlineKeyboard } from 'grammy';
import { getBroadcastTargets } from '../db.js';

const broadcastComposer = new Composer();

// Pending broadcast payloads: token -> { kind, text, fromChatId, messageId, userIds, groupIds, expiresAt }
const pendingBroadcasts = new Map();
const BROADCAST_TTL_MS = 5 * 60 * 1000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isBroadcastAdmin(ctx) {
  const adminId = String(process.env.ADMIN_ID || '8082384129');
  return String(ctx.from?.id) === adminId;
}

function cleanupExpiredBroadcasts() {
  const now = Date.now();
  for (const [token, item] of pendingBroadcasts.entries()) {
    if (now > item.expiresAt) {
      pendingBroadcasts.delete(token);
    }
  }
}

async function sendToTarget(api, targetId, payload) {
  const attempt = async () => {
    if (payload.kind === 'copy') {
      await api.copyMessage(targetId, payload.fromChatId, payload.messageId);
    } else {
      await api.sendMessage(targetId, payload.text, {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        disable_web_page_preview: true,
      });
    }
  };

  try {
    await attempt();
    return true;
  } catch (err) {
    const retryAfter = err?.parameters?.retry_after;
    if (err?.error_code === 429 && retryAfter) {
      await sleep((Number(retryAfter) + 1) * 1000);
      try {
        await attempt();
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }
}

export function registerBroadcastFeature(bot) {
  broadcastComposer.command('broadcast', async (ctx) => {
    if (!isBroadcastAdmin(ctx)) return;

    cleanupExpiredBroadcasts();

    let rawArgs = (ctx.match || '').trim();
    let scope = 'all'; // 'all' | 'dm' | 'groups'

    if (/(?:^|\s)--dm(?:\s|$)/.test(rawArgs)) {
      scope = 'dm';
      rawArgs = rawArgs.replace(/(?:^|\s)--dm(?=\s|$)/g, ' ').trim();
    } else if (/(?:^|\s)--groups(?:\s|$)/.test(rawArgs)) {
      scope = 'groups';
      rawArgs = rawArgs.replace(/(?:^|\s)--groups(?=\s|$)/g, ' ').trim();
    }

    const repliedMsg = ctx.message?.reply_to_message;
    let payloadMeta;

    if (repliedMsg) {
      payloadMeta = {
        kind: 'copy',
        fromChatId: ctx.chat.id,
        messageId: repliedMsg.message_id,
        text: null,
      };
    } else if (rawArgs) {
      payloadMeta = {
        kind: 'text',
        fromChatId: null,
        messageId: null,
        text: rawArgs,
      };
    } else {
      return ctx.reply(
        [
          '<b>Broadcast Usage</b>',
          '• <code>/broadcast &lt;message&gt;</code>',
          '• Reply to any message with <code>/broadcast</code>',
          '',
          'Optional flags: <code>--dm</code> (DMs only) | <code>--groups</code> (groups only)',
        ].join('\n'),
        { parse_mode: 'HTML' }
      );
    }

    const { userIds, groupIds } = await getBroadcastTargets();
    const targetUsers = scope === 'groups' ? [] : userIds;
    const targetGroups = scope === 'dm' ? [] : groupIds;

    if (targetUsers.length === 0 && targetGroups.length === 0) {
      return ctx.reply('No target DMs or groups found in database.');
    }

    const token = crypto.randomBytes(4).toString('hex');
    pendingBroadcasts.set(token, {
      ...payloadMeta,
      userIds: targetUsers,
      groupIds: targetGroups,
      expiresAt: Date.now() + BROADCAST_TTL_MS,
    });

    const modeLabel = payloadMeta.kind === 'copy' ? 'Copy replied message' : 'HTML text';
    const keyboard = new InlineKeyboard()
      .text('✅ Send Broadcast', `bc:send:${token}`)
      .text('❌ Cancel', `bc:cancel:${token}`);

    await ctx.reply(
      [
        '<b>Confirm Broadcast</b>',
        '─────────────────────────────',
        `<b>Mode:</b> ${modeLabel}`,
        `<b>Target DMs:</b> ${targetUsers.length}`,
        `<b>Target Groups:</b> ${targetGroups.length}`,
        '',
        '<i>Expires in 5 minutes.</i>',
      ].join('\n'),
      { parse_mode: 'HTML', reply_markup: keyboard }
    );
  });

  broadcastComposer.callbackQuery(/^bc:(send|cancel):([a-f0-9]+)$/, async (ctx) => {
    if (!isBroadcastAdmin(ctx)) return;

    const action = ctx.match[1];
    const token = ctx.match[2];

    cleanupExpiredBroadcasts();
    const entry = pendingBroadcasts.get(token);

    if (!entry) {
      await ctx.answerCallbackQuery({ text: 'Broadcast expired or already handled.', show_alert: true });
      return ctx.editMessageText('Broadcast expired or already handled.').catch(() => {});
    }

    pendingBroadcasts.delete(token);

    if (action === 'cancel') {
      await ctx.answerCallbackQuery({ text: 'Cancelled.' });
      return ctx.editMessageText('Broadcast cancelled.').catch(() => {});
    }

    await ctx.answerCallbackQuery({ text: 'Starting broadcast...' });
    await ctx.editMessageText(
      `Broadcasting to ${entry.userIds.length} DMs and ${entry.groupIds.length} groups...`
    ).catch(() => {});

    const startMs = Date.now();
    let dmSent = 0;
    let dmFailed = 0;
    let grpSent = 0;
    let grpFailed = 0;

    for (const uid of entry.userIds) {
      const ok = await sendToTarget(bot.api, uid, entry);
      if (ok) dmSent++;
      else dmFailed++;
      await sleep(50);
    }

    for (const gid of entry.groupIds) {
      const ok = await sendToTarget(bot.api, gid, entry);
      if (ok) grpSent++;
      else grpFailed++;
      await sleep(50);
    }

    const elapsedSec = ((Date.now() - startMs) / 1000).toFixed(1);

    await ctx.editMessageText(
      [
        '<b>Broadcast Complete</b>',
        '─────────────────────────────',
        `<b>DMs:</b> ${dmSent} sent / ${dmFailed} failed`,
        `<b>Groups:</b> ${grpSent} sent / ${grpFailed} failed`,
        `<b>Time Taken:</b> ${elapsedSec}s`,
      ].join('\n'),
      { parse_mode: 'HTML' }
    ).catch(() => {});
  });

  bot.use(broadcastComposer);
}
