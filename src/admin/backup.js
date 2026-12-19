import { Composer, InputFile } from 'grammy';
import { config } from '../config.js';
import {
  upsertTrackedUser,
  insertActivityLog,
  loadAllTrackedUsers,
  loadRecentActivityLogs,
  getKaelAnalyticsSummary,
  exportTursoTablesForBackup,
  restoreTursoTablesFromBackup,
} from '../db.js';

export const ADMIN_ID = Number(process.env.ADMIN_ID || 8082384129);
export const BACKUP_CHANNEL_ID = String(process.env.BACKUP_CHANNEL_ID || '-1004221944434');
const MASTER_INDEX_FILENAME = 'all_bots_db_index.json';
const MAX_ACTIVITY_LOGS = 1000;
const DEBOUNCE_DELAY_MS = 300_000; // 5 minutes (preserves Render bandwidth)

// In-memory analytics store
export const analyticsState = {
  users: new Map(), // userId (number) -> { user_id, first_name, username, joined_at, last_active, last_active_ms, total_actions }
  activity_logs: [], // capped at 1000 FIFO
  hydrated: false,
};

let debounceTimer = null;
let backupInFlight = false;
let resolvedBotUsername = null;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function escapeHtml(text) {
  if (!text) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Standardized IST timestamp formatter (Asia/Kolkata, UTC+05:30).
 * Format: YYYY-MM-DD hh:mm:ss AM/PM IST
 */
export function formatIST(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const target = isNaN(d.getTime()) ? new Date() : d;
  const istMs = target.getTime() + (5 * 60 + 30) * 60 * 1000;
  const ist = new Date(istMs);

  const year = ist.getUTCFullYear();
  const month = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const day = String(ist.getUTCDate()).padStart(2, '0');

  let hours = ist.getUTCHours();
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12;
  if (hours === 0) hours = 12;
  const hh = String(hours).padStart(2, '0');
  const mm = String(ist.getUTCMinutes()).padStart(2, '0');
  const ss = String(ist.getUTCSeconds()).padStart(2, '0');

  return `${year}-${month}-${day} ${hh}:${mm}:${ss} ${ampm} IST`;
}

/**
 * Resolve lowercase bot username dynamically via bot.botInfo or getMe().
 */
export async function resolveBotUsername(bot) {
  if (resolvedBotUsername) return resolvedBotUsername;
  if (bot?.botInfo?.username) {
    resolvedBotUsername = bot.botInfo.username.toLowerCase();
    return resolvedBotUsername;
  }
  try {
    if (bot?.api) {
      const me = await bot.api.getMe();
      if (me?.username) {
        resolvedBotUsername = me.username.toLowerCase();
        return resolvedBotUsername;
      }
    }
  } catch (err) {
    console.warn('[Backup] Could not resolve bot username via getMe():', err.message);
  }
  resolvedBotUsername = (config.botUsername || 'kaelg_bot').toLowerCase();
  return resolvedBotUsername;
}

/**
 * Download and parse a JSON document from Telegram by file_id.
 */
async function downloadTelegramFileJson(api, fileId) {
  const file = await api.getFile(fileId);
  if (!file?.file_path) {
    throw new Error('Telegram file_path missing from getFile response.');
  }
  const url = `https://api.telegram.org/file/bot${config.telegramToken}/${file.file_path}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to download Telegram file (${res.status} ${res.statusText})`);
  }
  const text = await res.text();
  return JSON.parse(text);
}

/**
 * Hydrate in-memory analytics from Turso tables.
 */
export async function initAnalyticsFromDb() {
  if (analyticsState.hydrated) return;
  try {
    const [users, logs] = await Promise.all([
      loadAllTrackedUsers(),
      loadRecentActivityLogs(MAX_ACTIVITY_LOGS),
    ]);

    for (const u of users) {
      analyticsState.users.set(Number(u.user_id), u);
    }
    analyticsState.activity_logs = logs.slice(-MAX_ACTIVITY_LOGS);
    analyticsState.hydrated = true;
    console.log(`[Tracking] Loaded ${analyticsState.users.size} users and ${analyticsState.activity_logs.length} activity logs from Turso.`);
  } catch (err) {
    console.error('[Tracking] Failed to hydrate analytics from Turso:', err.message);
  }
}

/**
 * Apply a backup JSON payload to in-memory analytics and Turso.
 */
async function applyBackupPayload(payload, overwriteTurso = false) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Invalid backup payload structure.');
  }

  let restoredUsers = 0;
  let restoredLogs = 0;

  if (payload.analytics?.users && typeof payload.analytics.users === 'object') {
    const entries = Object.values(payload.analytics.users);
    for (const u of entries) {
      const uid = Number(u?.user_id);
      if (!uid || isNaN(uid)) continue;
      const existing = analyticsState.users.get(uid);
      if (!existing || (u.total_actions || 0) > (existing.total_actions || 0)) {
        analyticsState.users.set(uid, {
          user_id: uid,
          first_name: u.first_name || existing?.first_name || 'User',
          username: u.username ?? existing?.username ?? null,
          joined_at: existing?.joined_at || u.joined_at || formatIST(),
          last_active: u.last_active || existing?.last_active || formatIST(),
          last_active_ms: Number(u.last_active_ms || existing?.last_active_ms || Date.now()),
          total_actions: Math.max(Number(u.total_actions || 0), Number(existing?.total_actions || 0)),
        });
        await upsertTrackedUser(analyticsState.users.get(uid));
        restoredUsers++;
      }
    }
  }

  if (Array.isArray(payload.analytics?.activity_logs) && payload.analytics.activity_logs.length > 0) {
    if (analyticsState.activity_logs.length === 0 || overwriteTurso) {
      analyticsState.activity_logs = payload.analytics.activity_logs.slice(-MAX_ACTIVITY_LOGS);
      restoredLogs = analyticsState.activity_logs.length;
    }
  }

  let restoredDbRows = 0;
  if (payload.turso_tables && typeof payload.turso_tables === 'object') {
    restoredDbRows = await restoreTursoTablesFromBackup(payload.turso_tables, overwriteTurso);
  }

  return { restoredUsers, restoredLogs, restoredDbRows };
}

/**
 * Execute an immediate multi-bot-safe JSON backup to BACKUP_CHANNEL_ID.
 */
export async function runBackupNow(bot) {
  if (backupInFlight) {
    return { skipped: true, reason: 'Backup already in progress.' };
  }
  backupInFlight = true;

  try {
    const botUsername = await resolveBotUsername(bot);
    const exportedAt = formatIST();
    const tursoTables = await exportTursoTablesForBackup();

    const usersObj = {};
    for (const [uid, u] of analyticsState.users.entries()) {
      usersObj[String(uid)] = u;
    }

    const payload = {
      meta: {
        bot_username: botUsername,
        exported_at_ist: exportedAt,
        version: 1,
      },
      analytics: {
        users: usersObj,
        activity_logs: analyticsState.activity_logs.slice(-MAX_ACTIVITY_LOGS),
      },
      turso_tables: tursoTables,
    };

    const backupFilename = `${botUsername}_backup.json`;
    const backupBuffer = Buffer.from(JSON.stringify(payload, null, 2), 'utf8');

    // 1. Inspect channel pinned message for master index to find this bot's previous backup
    let oldBotMessageId = null;
    try {
      const initialChat = await bot.api.getChat(BACKUP_CHANNEL_ID);
      const initialPinned = initialChat?.pinned_message;
      if (initialPinned?.document?.file_name === MASTER_INDEX_FILENAME && initialPinned.document?.file_id) {
        const initialIndex = await downloadTelegramFileJson(bot.api, initialPinned.document.file_id);
        if (initialIndex && typeof initialIndex === 'object' && !Array.isArray(initialIndex)) {
          oldBotMessageId = initialIndex[botUsername]?.message_id || null;
        }
      }
    } catch (err) {
      console.warn('[Backup] Could not inspect initial master index:', err.message);
    }

    // 2. Upload this bot's backup JSON document
    const newBackupMsg = await bot.api.sendDocument(
      BACKUP_CHANNEL_ID,
      new InputFile(backupBuffer, backupFilename),
      {
        caption: `#${botUsername}_db\nUpdated: ${exportedAt}`,
        disable_notification: true,
      }
    );

    const newBackupMsgId = newBackupMsg.message_id;
    const newBackupFileId = newBackupMsg.document?.file_id;

    // 3. Delete ONLY this bot's previous backup message if recorded in the index
    if (oldBotMessageId && oldBotMessageId !== newBackupMsgId) {
      await bot.api.deleteMessage(BACKUP_CHANNEL_ID, oldBotMessageId).catch(() => {});
    }

    // 4. Re-fetch chat.pinned_message right before writing all_bots_db_index.json
    // so concurrent updates from other bots sharing BACKUP_CHANNEL_ID are never overwritten
    let indexData = {};
    let oldIndexMessageId = null;
    try {
      const freshChat = await bot.api.getChat(BACKUP_CHANNEL_ID);
      const freshPinned = freshChat?.pinned_message;
      if (freshPinned?.document?.file_name === MASTER_INDEX_FILENAME && freshPinned.document?.file_id) {
        oldIndexMessageId = freshPinned.message_id;
        const parsed = await downloadTelegramFileJson(bot.api, freshPinned.document.file_id);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          indexData = parsed;
        }
      }
    } catch (err) {
      console.warn('[Backup] Could not re-fetch master index before write, using fresh map:', err.message);
    }

    // 5. Update this bot's entry while preserving all other bots' entries untouched
    indexData[botUsername] = {
      message_id: newBackupMsgId,
      file_id: newBackupFileId,
      updated_at_ist: exportedAt,
    };

    // 6. Upload new master index, pin it silently, and delete the old index message
    const indexBuffer = Buffer.from(JSON.stringify(indexData, null, 2), 'utf8');
    const newIndexMsg = await bot.api.sendDocument(
      BACKUP_CHANNEL_ID,
      new InputFile(indexBuffer, MASTER_INDEX_FILENAME),
      {
        caption: `#all_bots_db_index\nLast updated by @${botUsername} at ${exportedAt}`,
        disable_notification: true,
      }
    );

    await bot.api.pinChatMessage(BACKUP_CHANNEL_ID, newIndexMsg.message_id, {
      disable_notification: true,
    }).catch((err) => {
      console.warn('[Backup] Failed to pin master index:', err.message);
    });

    if (oldIndexMessageId && oldIndexMessageId !== newIndexMsg.message_id) {
      await bot.api.deleteMessage(BACKUP_CHANNEL_ID, oldIndexMessageId).catch(() => {});
    }

    console.log(`[Backup] Uploaded ${backupFilename} (msg ${newBackupMsgId}) & updated ${MASTER_INDEX_FILENAME}.`);
    return {
      skipped: false,
      messageId: newBackupMsgId,
      fileId: newBackupFileId,
      exportedAt,
      botUsername,
    };
  } catch (err) {
    console.error('[Backup] runBackupNow failed:', err.message);
    throw err;
  } finally {
    backupInFlight = false;
  }
}

/**
 * Schedule a 5-second debounced backup so bursts batch into a single upload.
 */
export function scheduleDebouncedBackup(bot) {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
  }
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    runBackupNow(bot).catch((err) => {
      console.error('[Backup] Debounced backup failed:', err.message);
    });
  }, DEBOUNCE_DELAY_MS);
}

/**
 * Startup auto-restore from BACKUP_CHANNEL_ID master index before polling starts.
 */
export async function restoreFromBackupChannel(bot) {
  await initAnalyticsFromDb();

  try {
    const botUsername = await resolveBotUsername(bot);
    const chat = await bot.api.getChat(BACKUP_CHANNEL_ID);
    const pinned = chat?.pinned_message;

    if (!pinned || pinned.document?.file_name !== MASTER_INDEX_FILENAME || !pinned.document?.file_id) {
      console.log('[Backup] No master index pinned in backup channel yet. Skipping startup channel restore.');
      return false;
    }

    const indexData = await downloadTelegramFileJson(bot.api, pinned.document.file_id);
    const botEntry = indexData?.[botUsername];
    if (!botEntry?.file_id) {
      console.log(`[Backup] No entry for '${botUsername}' in ${MASTER_INDEX_FILENAME}.`);
      return false;
    }

    const payload = await downloadTelegramFileJson(bot.api, botEntry.file_id);
    const result = await applyBackupPayload(payload, false);
    console.log(
      `[Backup] Startup auto-restore complete for @${botUsername} (users: ${result.restoredUsers}, logs: ${result.restoredLogs}, dbRows: ${result.restoredDbRows}).`
    );
    return true;
  } catch (err) {
    console.warn('[Backup] Startup auto-restore skipped/failed (non-fatal):', err.message);
    return false;
  }
}

/**
 * Classify update action type and detail for activity logging.
 */
function classifyUpdateAction(ctx) {
  if (ctx.callbackQuery) {
    return {
      action_type: 'callback',
      detail: String(ctx.callbackQuery.data || '').slice(0, 80),
    };
  }
  const msg = ctx.message || ctx.editedMessage;
  if (msg?.text) {
    const trimmed = msg.text.trim();
    if (trimmed.startsWith('/')) {
      return {
        action_type: 'command',
        detail: trimmed.split(/\s+/)[0].slice(0, 64),
      };
    }
    return {
      action_type: 'text',
      detail: trimmed.slice(0, 60),
    };
  }
  if (msg?.photo || msg?.video || msg?.sticker || msg?.document || msg?.voice || msg?.audio || msg?.animation) {
    const mediaType = msg.sticker
      ? 'sticker'
      : msg.photo
      ? 'photo'
      : msg.video
      ? 'video'
      : msg.voice
      ? 'voice'
      : msg.audio
      ? 'audio'
      : msg.animation
      ? 'animation'
      : 'document';
    return {
      action_type: 'media',
      detail: mediaType,
    };
  }
  if (ctx.inlineQuery) {
    return {
      action_type: 'inline_query',
      detail: String(ctx.inlineQuery.query || '').slice(0, 60),
    };
  }
  if (ctx.chosenInlineResult) {
    return {
      action_type: 'chosen_inline_result',
      detail: String(ctx.chosenInlineResult.result_id || '').slice(0, 60),
    };
  }
  return { action_type: 'text', detail: '' };
}

/**
 * Passive non-blocking user tracking & rolling activity log middleware.
 */
export function trackingMiddleware(bot) {
  return async (ctx, next) => {
    // 1. Immediately ignore channel posts, edited channel posts, and channel chats
    if (
      ctx.channelPost ||
      ctx.editedChannelPost ||
      ctx.update?.channel_post ||
      ctx.update?.edited_channel_post ||
      ctx.chat?.type === 'channel'
    ) {
      await next();
      return;
    }

    // 2. Immediately ignore any update originating from BACKUP_CHANNEL_ID
    const chatIdStr = ctx.chat?.id ? String(ctx.chat.id) : null;
    if (chatIdStr === String(BACKUP_CHANNEL_ID)) {
      await next();
      return;
    }

    // 3. Immediately ignore pin service notifications
    if (ctx.message?.pinned_message || ctx.update?.message?.pinned_message) {
      await next();
      return;
    }

    // 4. Immediately ignore updates with no user or from bots
    const user = ctx.from;
    if (!user || user.is_bot) {
      await next();
      return;
    }

    try {

      const now = new Date();
        const nowMs = now.getTime();
        const nowIst = formatIST(now);
        const uid = Number(user.id);
        const firstName = user.first_name || 'User';
        const username = user.username || null;

        const existing = analyticsState.users.get(uid);
        const userRecord = {
          user_id: uid,
          first_name: firstName,
          username,
          joined_at: existing?.joined_at || nowIst,
          last_active: nowIst,
          last_active_ms: nowMs,
          total_actions: (existing?.total_actions || 0) + 1,
        };
        analyticsState.users.set(uid, userRecord);

        const { action_type, detail } = classifyUpdateAction(ctx);
        const logEntry = {
          timestamp: nowIst,
          user_id: uid,
          username,
          first_name: firstName,
          chat_id: ctx.chat?.id ? String(ctx.chat.id) : null,
          chat_type: ctx.chat?.type || null,
          action_type,
          detail,
          created_at_ms: nowMs,
        };

        analyticsState.activity_logs.push(logEntry);
        if (analyticsState.activity_logs.length > MAX_ACTIVITY_LOGS) {
          analyticsState.activity_logs.splice(0, analyticsState.activity_logs.length - MAX_ACTIVITY_LOGS);
        }

        // Fire-and-forget DB persistence & debounced channel backup
        Promise.all([
          upsertTrackedUser(userRecord),
          insertActivityLog(logEntry),
        ]).catch(() => {});

        scheduleDebouncedBackup(bot);
    } catch (err) {
      // Never block downstream handlers on tracking error
    }

    return next();
  };
}

/**
 * Strict Admin Gate (silently ignores non-admins).
 */
function isBackupAdmin(ctx) {
  return Number(ctx.from?.id) === ADMIN_ID;
}

/**
 * Hidden Admin-Only Commands Composer (/broadcast, /stats, /backup, /restore).
 */
export function adminBackupComposer(bot) {
  const composer = new Composer();

  composer.command('stats', async (ctx) => {
    if (!isBackupAdmin(ctx)) return;

    const nowMs = Date.now();
    const cutoff24h = nowMs - 24 * 60 * 60 * 1000;
    const allUsers = Array.from(analyticsState.users.values());
    const active24h = allUsers.filter((u) => (u.last_active_ms || 0) >= cutoff24h).length;

    const summary = await getKaelAnalyticsSummary();
    const recentLogs = analyticsState.activity_logs.slice(-10).reverse();

    const logLines = recentLogs.length > 0
      ? recentLogs.map((l) => {
          const handle = l.username ? `@${escapeHtml(l.username)}` : escapeHtml(l.first_name);
          const detailText = l.detail ? ` (${escapeHtml(l.detail)})` : '';
          return `• <code>${escapeHtml(l.timestamp)}</code> — ${handle} [${escapeHtml(l.action_type)}]${detailText}`;
        })
      : ['• No recent actions recorded yet.'];

    const text = [
      '<b>KAEL ADMIN ANALYTICS</b>',
      '─────────────────────────────',
      `<b>Total Tracked Users:</b> ${allUsers.length}`,
      `<b>Active (Last 24h IST):</b> ${active24h}`,
      `<b>Activity Log Buffer:</b> ${analyticsState.activity_logs.length} / ${MAX_ACTIVITY_LOGS}`,
      '',
      '<b>SYSTEM &amp; GAME METRICS</b>',
      `• Bits in Circulation: <b>${summary.totalBits.toLocaleString()}</b> (${summary.economyUsers} wallets)`,
      `• UNO Wins Recorded: <b>${summary.unoGames}</b>`,
      `• WordSeek Wins: <b>${summary.wordSeekWins}</b>`,
      `• Keynes Wins: <b>${summary.keynesWins}</b>`,
      `• Quiz Wins: <b>${summary.quizWins}</b>`,
      `• Couple / Shipping Rolls: <b>${summary.dailyCouples}</b> daily / <b>${summary.shippingRolls}</b> total`,
      '',
      '<b>LAST 10 USER ACTIONS (IST)</b>',
      ...logLines,
    ].join('\n');

    await ctx.reply(text, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  });

  composer.command('backup', async (ctx) => {
    if (!isBackupAdmin(ctx)) return;

    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }

    try {
      const result = await runBackupNow(bot);
      if (result.skipped) {
        return ctx.reply('Backup already in progress. Please try again in a moment.');
      }
      await ctx.reply(
        [
          '<b>Backup Complete</b>',
          `Bot: <code>${escapeHtml(result.botUsername)}</code>`,
          `Message ID: <code>${result.messageId}</code>`,
          `Exported At: <code>${escapeHtml(result.exportedAt)}</code>`,
        ].join('\n'),
        { parse_mode: 'HTML' }
      );
    } catch (err) {
      await ctx.reply(`Backup failed: ${escapeHtml(err.message)}`, { parse_mode: 'HTML' });
    }
  });

  composer.command('restore', async (ctx) => {
    if (!isBackupAdmin(ctx)) return;

    try {
      let fileId = null;

      // Option 1: Replied to a JSON document directly
      const repliedDoc = ctx.message?.reply_to_message?.document;
      if (repliedDoc?.file_id) {
        fileId = repliedDoc.file_id;
      } else {
        // Option 2: /restore <message_id> from BACKUP_CHANNEL_ID
        const rawArg = (ctx.match || '').trim();
        const msgId = Number(rawArg);
        if (!rawArg || isNaN(msgId) || msgId <= 0) {
          return ctx.reply('Usage: /restore <message_id> (from backup channel) or reply to a backup JSON document.');
        }

        const forwarded = await bot.api.forwardMessage(ADMIN_ID, BACKUP_CHANNEL_ID, msgId);
        fileId = forwarded.document?.file_id || null;
        await bot.api.deleteMessage(ADMIN_ID, forwarded.message_id).catch(() => {});
      }

      if (!fileId) {
        return ctx.reply('No JSON document found in the specified message.');
      }

      const payload = await downloadTelegramFileJson(bot.api, fileId);
      const { restoredUsers, restoredLogs, restoredDbRows } = await applyBackupPayload(payload, true);

      await ctx.reply(
        [
          '<b>Restore Complete</b>',
          `Source Exported At: <code>${escapeHtml(payload.meta?.exported_at_ist || 'Unknown')}</code>`,
          `Users Restored: <b>${restoredUsers}</b>`,
          `Activity Logs Restored: <b>${restoredLogs}</b>`,
          `Turso Rows Upserted: <b>${restoredDbRows}</b>`,
        ].join('\n'),
        { parse_mode: 'HTML' }
      );
    } catch (err) {
      await ctx.reply(`Restore failed: ${escapeHtml(err.message)}`, { parse_mode: 'HTML' });
    }
  });

  composer.command('broadcast', async (ctx) => {
    if (!isBackupAdmin(ctx)) return;

    const replyText = ctx.message?.reply_to_message?.text || ctx.message?.reply_to_message?.caption || '';
    const argText = (ctx.match || '').trim();
    const broadcastText = argText || replyText;

    if (!broadcastText) {
      return ctx.reply('Usage: /broadcast <message> or reply to a message with /broadcast.');
    }

    const userIds = Array.from(analyticsState.users.keys());
    if (userIds.length === 0) {
      return ctx.reply('No tracked users available to broadcast to.');
    }

    await ctx.reply(`Starting broadcast to ${userIds.length} tracked users...`);

    let delivered = 0;
    let failed = 0;

    for (const uid of userIds) {
      try {
        await bot.api.sendMessage(uid, broadcastText, {
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
          disable_web_page_preview: true,
        });
        delivered++;
      } catch (err) {
        const retryAfter = err?.parameters?.retry_after;
        if (err?.error_code === 429 && retryAfter) {
          await sleep((Number(retryAfter) + 1) * 1000);
          try {
            await bot.api.sendMessage(uid, broadcastText, {
              parse_mode: 'HTML',
              link_preview_options: { is_disabled: true },
              disable_web_page_preview: true,
            });
            delivered++;
          } catch {
            failed++;
          }
        } else {
          failed++;
        }
      }

      await sleep(50);
    }

    await ctx.reply(`Broadcast complete — Delivered: ${delivered} | Failed: ${failed}`);
  });

  return composer;
}
