import { Composer, InlineKeyboard } from 'grammy';
import {
  getRecentKmkTargetIds,
  getRandomGroupMember,
  saveKmkPoll,
  getKmkPoll,
  upsertKmkVote,
  deleteKmkVote,
  getKmkLeaderboard,
} from '../db.js';
import { scheduleDebouncedBackup } from '../admin/backup.js';

const kmkComposer = new Composer();

const KMK_OPTIONS = [
  { key: 'kiss', label: 'Kiss', emoji: '💋', customEmojiId: process.env.KMK_EMOJI_KISS || null },
  { key: 'marry', label: 'Marry', emoji: '💍', customEmojiId: process.env.KMK_EMOJI_MARRY || null },
  { key: 'kill', label: 'Kill', emoji: '💀', customEmojiId: process.env.KMK_EMOJI_KILL || null },
];

const KMK_META = new Map(KMK_OPTIONS.map((o) => [o.key, o]));

function escapeHtml(text) {
  if (!text) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function buildPollOptions() {
  return KMK_OPTIONS.map((opt) => {
    const text = `${opt.label} ${opt.emoji}`;
    if (opt.customEmojiId) {
      const emojiStart = text.indexOf(opt.emoji);
      return {
        text,
        text_entities: [
          {
            type: 'custom_emoji',
            offset: emojiStart,
            length: opt.emoji.length,
            custom_emoji_id: opt.customEmojiId,
          },
        ],
      };
    }
    return text;
  });
}

function buildLeaderboardKeyboard(chatId, activeChoice) {
  const btnLabel = (opt) =>
    activeChoice === opt.key ? `✅ ${opt.emoji} ${opt.label}` : `${opt.emoji} ${opt.label}`;

  return new InlineKeyboard()
    .text(btnLabel(KMK_OPTIONS[0]), `kmk:board:${chatId}:kiss`)
    .text(btnLabel(KMK_OPTIONS[1]), `kmk:board:${chatId}:marry`)
    .text(btnLabel(KMK_OPTIONS[2]), `kmk:board:${chatId}:kill`);
}

async function renderKmkLeaderboard(chatId, choice = 'kiss') {
  const activeChoice = KMK_META.has(choice) ? choice : 'kiss';
  const meta = KMK_META.get(activeChoice);
  const rows = await getKmkLeaderboard(chatId, activeChoice, 10);
  const keyboard = buildLeaderboardKeyboard(chatId, activeChoice);

  if (!rows || rows.length === 0) {
    const text = [
      `<b>${meta.emoji} ${meta.label} Leaderboard</b>`,
      '─────────────────────────────',
      `No <b>${meta.label}</b> votes recorded in this group yet.`,
      '',
      'Start a round with /kmk!',
    ].join('\n');
    return { text, keyboard };
  }

  const medals = ['🥇', '🥈', '🥉'];
  const lines = rows.map((r, idx) => {
    const prefix = medals[idx] || `${idx + 1}.`;
    const nameLink = `<a href="tg://user?id=${r.target_user_id}">${escapeHtml(r.target_name)}</a>`;
    const voteWord = r.votes === 1 ? 'vote' : 'votes';
    return `${prefix} ${nameLink} — <b>${r.votes}</b> ${voteWord}`;
  });

  const text = [
    `<b>${meta.emoji} ${meta.label} Leaderboard</b>`,
    '─────────────────────────────',
    ...lines,
  ].join('\n');

  return { text, keyboard };
}

export function registerKmkFeature(bot) {
  // /kmk (Group chats only)
  kmkComposer.command('kmk', async (ctx) => {
    if (ctx.chat?.type !== 'group' && ctx.chat?.type !== 'supergroup') {
      return ctx.reply('🎮 /kmk and /kmkboard only work inside group chats!');
    }

    const chatId = String(ctx.chat.id);
    const requesterId = ctx.from?.id ? String(ctx.from.id) : null;
    const recentTargets = await getRecentKmkTargetIds(chatId, 5);
    const target = await getRandomGroupMember(chatId, requesterId, recentTargets);

    if (!target) {
      return ctx.reply("I haven't seen enough members chat in this group yet! Talk a bit and try again.");
    }

    const mention = target.username
      ? `@${escapeHtml(target.username)} (<a href="tg://user?id=${target.user_id}">${escapeHtml(target.first_name)}</a>)`
      : `<a href="tg://user?id=${target.user_id}">${escapeHtml(target.first_name)}</a>`;

    await ctx.reply(`Target: ${mention}`, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });

    const sent = await ctx.replyWithPoll('🦋 Kiss, Marry or Kill?', buildPollOptions(), {
      is_anonymous: false,
      allows_multiple_answers: false,
    });

    if (sent?.poll?.id) {
      await saveKmkPoll({
        pollId: sent.poll.id,
        chatId,
        targetUserId: target.user_id,
        targetName: target.first_name,
        targetUsername: target.username,
        createdBy: requesterId,
      });
      scheduleDebouncedBackup(bot);
    }
  });

  // /kmkboard (Group chats only)
  kmkComposer.command('kmkboard', async (ctx) => {
    if (ctx.chat?.type !== 'group' && ctx.chat?.type !== 'supergroup') {
      return ctx.reply('🎮 /kmk and /kmkboard only work inside group chats!');
    }

    const chatId = String(ctx.chat.id);
    const { text, keyboard } = await renderKmkLeaderboard(chatId, 'kiss');

    await ctx.reply(text, {
      parse_mode: 'HTML',
      reply_markup: keyboard,
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  });

  // Inline switcher for /kmkboard
  kmkComposer.callbackQuery(/^kmk:board:([^:]+):(kiss|marry|kill)$/, async (ctx) => {
    const chatId = ctx.match[1];
    const choice = ctx.match[2];

    await ctx.answerCallbackQuery();
    const { text, keyboard } = await renderKmkLeaderboard(chatId, choice);

    await ctx.editMessageText(text, {
      parse_mode: 'HTML',
      reply_markup: keyboard,
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    }).catch((err) => {
      if (!err.message?.includes('message is not modified')) {
        console.warn('[kmk] Failed to edit leaderboard:', err.message);
      }
    });
  });

  // Vote capture (calls next() for non-KMK polls)
  kmkComposer.on('poll_answer', async (ctx, next) => {
    const pollAnswer = ctx.pollAnswer;
    if (!pollAnswer || !pollAnswer.poll_id || !pollAnswer.user?.id) {
      return next();
    }

    const poll = await getKmkPoll(pollAnswer.poll_id);
    if (!poll) {
      return next();
    }

    const voterId = String(pollAnswer.user.id);
    if (!Array.isArray(pollAnswer.option_ids) || pollAnswer.option_ids.length === 0) {
      await deleteKmkVote(pollAnswer.poll_id, voterId);
      scheduleDebouncedBackup(bot);
      return;
    }

    const idx = Number(pollAnswer.option_ids[0]);
    const opt = KMK_OPTIONS[idx];
    if (!opt) return;

    await upsertKmkVote({
      pollId: pollAnswer.poll_id,
      voterId,
      chatId: poll.chat_id,
      targetUserId: poll.target_user_id,
      choice: opt.key,
    });
    scheduleDebouncedBackup(bot);
  });

  bot.use(kmkComposer);
}
