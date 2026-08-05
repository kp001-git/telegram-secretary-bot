import http from 'http';
import { Bot } from 'grammy';
import { config } from './config.js';
import { saveMessage, getChatHistory } from './db.js';
import { generateResponse } from './llm.js';

if (!config.telegramToken || !config.groqApiKey) {
  console.error("Error: Missing API keys in .env file.");
  process.exit(1);
}

const bot = new Bot(config.telegramToken);

bot.on('message:text', async (ctx) => {
  const chatId = ctx.chat.id;
  const isGroup = ctx.chat.type === 'group' || ctx.chat.type === 'supergroup';
  const text = ctx.message.text;
  const senderName = ctx.from?.first_name || 'User';

  const formattedUserMessage = isGroup ? `${senderName}: ${text}` : text;
  saveMessage(chatId, 'user', formattedUserMessage);

  if (isGroup) {
    const botInfo = await ctx.api.getMe();
    const isMentioned = text.includes(`@${botInfo.username}`);
    const isReplyToBot = ctx.message.reply_to_message?.from?.id === botInfo.id;
    const nameMentioned = /\bkael\b/i.test(text);

    if (!isMentioned && !isReplyToBot && !nameMentioned) return;
  }

  await ctx.replyWithChatAction('typing');

  const history = getChatHistory(chatId, config.maxContextMessages);

  try {
    const aiReply = await generateResponse(history);
    saveMessage(chatId, 'assistant', aiReply);

    await ctx.reply(aiReply, {
      reply_parameters: { message_id: ctx.message.message_id },
    });
  } catch (error) {
    console.error('LLM Error:', error);
    await ctx.reply('curious... API had a small kerfuffle. try again in a sec.', {
      reply_parameters: { message_id: ctx.message.message_id },
    });
  }
});

// Start a dummy HTTP server to satisfy Render's port check
const port = process.env.PORT || 10000;
http.createServer((req, res) => res.end('Kael is alive!')).listen(port);

bot.start();
console.log('Kael is up and running on Telegram...');