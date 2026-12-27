import crypto from 'crypto';
import { Composer, InlineKeyboard } from 'grammy';
import {
  getBroadcastTargets,
  markBroadcastUnreachable,
  updateMigratedGroupId,
} from '../db.js';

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

async function attemptSend(api, targetId, payload) {
  if (payload.kind === 'copy') {
    await api.copyMessage(targetId, payload.fromChatId, payload.messageId);
  } else {
    await api.sendMessage(targetId, payload.text, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  }
}

async function deliverToTarget(api, targetId, targetType, payload, stats) {
  try {
    await attemptSend(api, targetId, payload);
    if (targetType === 'dm') stats.dmSent++;
    else stats.grpSent++;
    return;
  } catch (err) {
    // 1. Handle supergroup migration (migrate_to_chat_id)
    const migratedId = err?.parameters?.migrate_to_chat_id;
    if (migratedId && targetType === 'group') {
      const newChatId = String(migratedId);
      await updateMigratedGroupId(targetId, newChatId);
      try {
        await attemptSend(api, newChatId, payload);
        stats.grpSent++;
        stats.grpMigrated++;
        return;
      } catch {
        stats.grpOther++;
        return;
      }
    }

    // 2. Handle 429 rate limit
    const retryAfter = err?.parameters?.retry_after;
    if (err?.error_code === 429 && retryAfter) {
      await sleep((Number(retryAfter) + 1) * 1000);
      try {
        await attemptSend(api, targetId, payload);
        if (targetType === 'dm') stats.dmSent++;
        else stats.grpSent++;
        return;
      } catch (retryErr) {
        err = retryErr;
      }
    }

    // 3. Classify permanent failures & auto-prune
    const desc = String(err?.description || err?.message || '').toLowerCase();

    if (desc.includes("bot can't initiate conversation")) {
      await markBroadcastUnreachable(targetId, targetType, 'no_dm');
      stats.dmNeverStarted++;
      stats.prunedCount++;
    } else if (desc.includes('bot was blocked')) {
      await markBroadcastUnreachable(targetId, targetType, 'blocked');
      stats.dmBlocked++;
      stats.prunedCount++;
    } else if (desc.includes('user is deactivated') || desc.includes('chat not found')) {
      await markBroadcastUnreachable(targetId, targetType, 'deactivated');
      if (targetType === 'dm') stats.dmDeactivated++;
      else stats.grpNotFound++;
      stats.prunedCount++;
    } else if (
      desc.includes('bot was kicked') ||
      desc.includes('not a member') ||
      desc.includes('group chat was deleted') ||
      desc.includes('not enough rights')
    ) {
      await markBroadcastUnreachable(targetId, targetType, 'kicked');
      stats.grpKicked++;
      stats.prunedCount++;
    } else {
      console.warn(`[Broadcast] Error sending to ${targetType} ${targetId}: ${err?.description || err?.message}`);
      if (targetType === 'dm') stats.dmOther++;
      else stats.grpOther++;
    }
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
      return ctx.reply('No reachable target DMs or groups found in database.');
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
    const stats = {
      dmSent: 0,
      dmNeverStarted: 0,
      dmBlocked: 0,
      dmDeactivated: 0,
      dmOther: 0,
      grpSent: 0,
      grpKicked: 0,
      grpNotFound: 0,
      grpMigrated: 0,
      grpOther: 0,
      prunedCount: 0,
    };

    for (const uid of entry.userIds) {
      await deliverToTarget(bot.api, uid, 'dm', entry, stats);
      await sleep(50);
    }

    for (const gid of entry.groupIds) {
      await deliverToTarget(bot.api, gid, 'group', entry, stats);
      await sleep(50);
    }

    const dmFailed = stats.dmNeverStarted + stats.dmBlocked + stats.dmDeactivated + stats.dmOther;
    const grpFailed = stats.grpKicked + stats.grpNotFound + stats.grpOther;
    const elapsedSec = ((Date.now() - startMs) / 1000).toFixed(1);

    await ctx.editMessageText(
      [
        '<b>Broadcast Complete</b>',
        '─────────────────────────────',
        `<b>DMs:</b> ${stats.dmSent} sent / ${dmFailed} failed`,
        `  • Blocked: ${stats.dmBlocked} | Never started DM: ${stats.dmNeverStarted}`,
        `  • Deactivated: ${stats.dmDeactivated} | Other: ${stats.dmOther}`,
        '',
        `<b>Groups:</b> ${stats.grpSent} sent / ${grpFailed} failed`,
        `  • Kicked / No rights: ${stats.grpKicked} | Not found: ${stats.grpNotFound}`,
        `  • Migrated &amp; retried: ${stats.grpMigrated} | Other: ${stats.grpOther}`,
        '',
        `<b>Auto-pruned:</b> ${stats.prunedCount} targets skipped in future broadcasts`,
        `<b>Time Taken:</b> ${elapsedSec}s`,
      ].join('\n'),
      { parse_mode: 'HTML' }
    ).catch(() => {});
  });

  bot.use(broadcastComposer);
}
