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

// Handler for both standard messages and Telegram Business messages
async function handleIncomingMessage(ctx, isBusiness = false) {
  const message = isBusiness ? ctx.businessMessage : ctx.message;
  if (!message || !message.text) return;

  const chatId = message.chat.id;
  const isGroup = message.chat.type === 'group' || message.chat.type === 'supergroup';
  const text = message.text;
  const senderName = message.from?.first_name || 'User';

  // Prevent Kael from replying to messages sent BY YOU in Business mode
  if (isBusiness && message.from.id === ctx.me.id) {
    return;
  }

  const formattedUserMessage = isGroup ? `${senderName}: ${text}` : text;
  saveMessage(chatId, 'user', formattedUserMessage);

  // Group trigger filtering (if in standard group mode)
  if (isGroup && !isBusiness) {
    const isMentioned = text.includes(`@${ctx.me.username}`);
    const isReplyToBot = message.reply_to_message?.from?.id === ctx.me.id;
    const nameMentioned = /\bkael\b/i.test(text);

    if (!isMentioned && !isReplyToBot && !nameMentioned) return;
  }

  // Brief delay to give you a window to manually reply first
  await new Promise((resolve) => setTimeout(resolve, 3000));

  await ctx.replyWithChatAction('typing');

  const history = getChatHistory(chatId, config.maxContextMessages);

  try {
    const aiReply = await generateResponse(history);
    saveMessage(chatId, 'assistant', aiReply);

    const replyOptions = {};
    if (isBusiness && message.business_connection_id) {
      replyOptions.business_connection_id = message.business_connection_id;
    }

    // Attempt to reply with quote parameter first
    try {
      await ctx.api.sendMessage(chatId, aiReply, {
        ...replyOptions,
        reply_parameters: { message_id: message.message_id },
      });
    } catch (replyError) {
      // Fallback if the original message was deleted/missing
      console.warn('Quote reply failed, sending standard message instead.');
      await ctx.api.sendMessage(chatId, aiReply, replyOptions);
    }
  } catch (error) {
    console.error('LLM Error:', error);
  }
} // <--- Added missing closing bracket here

// Standard bot listener (DMs & Groups)
bot.on('message:text', (ctx) => handleIncomingMessage(ctx, false));

// Telegram Business account listener (Personal Auto-Responder)
bot.on('business_message', (ctx) => handleIncomingMessage(ctx, true));

// Dummy HTTP server for Render port checks
const port = process.env.PORT || 10000;
http.createServer((req, res) => res.end('Kael Secretary Engine Active')).listen(port);

bot.start();
console.log('Kael is up and running on Telegram...');