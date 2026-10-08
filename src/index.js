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

// Track muted chats: chatId -> muteExpiryTimestamp
const mutedChats = new Map();

function isChatMuted(chatId) {
  const expiry = mutedChats.get(chatId);
  if (!expiry) return false;
  if (Date.now() > expiry) {
    mutedChats.delete(chatId);
    return false;
  }
  return true;
}

// Split text into safe chunks under Telegram's 4096-char ceiling
function splitMessage(text, maxLength = 4000) {
  if (text.length <= maxLength) return [text];

  const chunks = [];
  let remaining = text;

  while (remaining.length > 0) {
    if (remaining.length <= maxLength) {
      chunks.push(remaining);
      break;
    }

    // Attempt to break at the nearest natural line break or space
    let sliceIndex = remaining.lastIndexOf('\n', maxLength);
    if (sliceIndex === -1 || sliceIndex < maxLength * 0.7) {
      sliceIndex = remaining.lastIndexOf(' ', maxLength);
    }
    if (sliceIndex === -1) {
      sliceIndex = maxLength;
    }

    chunks.push(remaining.slice(0, sliceIndex).trim());
    remaining = remaining.slice(sliceIndex).trim();
  }

  return chunks;
}

// Handler for both standard messages and Telegram Business messages
async function handleIncomingMessage(ctx, isBusiness = false) {
  const message = isBusiness ? ctx.businessMessage : ctx.message;
  if (!message || !message.text) return;

  const chatId = message.chat.id;
  const isGroup = message.chat.type === 'group' || message.chat.type === 'supergroup';
  const text = message.text.trim();
  const senderName = message.from?.first_name || 'User';

  // Manual Mute Controls
  if (text === '/mute') {
    mutedChats.set(chatId, Date.now() + 30 * 60 * 1000);
    await ctx.reply('Kael auto-responder paused for 30 minutes.');
    return;
  }
  if (text === '/unmute') {
    mutedChats.delete(chatId);
    await ctx.reply('Kael auto-responder resumed.');
    return;
  }

  if (isChatMuted(chatId)) return;

  // Prevent replying to own outgoing business messages
  if (isBusiness && message.from.id === ctx.me.id) {
    return;
  }

  const formattedUserMessage = isGroup ? `${senderName}: ${text}` : text;
  saveMessage(chatId, 'user', formattedUserMessage);

  if (isGroup && !isBusiness) {
    const isMentioned = text.includes(`@${ctx.me.username}`);
    const isReplyToBot = message.reply_to_message?.from?.id === ctx.me.id;
    const nameMentioned = /\bkael\b/i.test(text);

    if (!isMentioned && !isReplyToBot && !nameMentioned) return;
  }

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

    const chunks = splitMessage(aiReply, 4000);

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      const isFirst = i === 0;

      const currentOptions = {
        ...replyOptions,
        ...(isFirst ? { reply_parameters: { message_id: message.message_id } } : {}),
      };

      try {
        await ctx.api.sendMessage(chatId, chunk, currentOptions);
      } catch (replyError) {
        // Fallback without reply_parameters if the original message was deleted/missing
        await ctx.api.sendMessage(chatId, chunk, replyOptions);
      }
    }
  } catch (error) {
    console.error('LLM Error:', error);
  }
}

bot.on('message:text', (ctx) => handleIncomingMessage(ctx, false));
bot.on('business_message', (ctx) => handleIncomingMessage(ctx, true));

// Hardened HTTP server for UptimeRobot
const port = process.env.PORT || 10000;
http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('Kael Secretary Engine Active');
}).listen(port, '0.0.0.0');

bot.start();
console.log('Kael is up and running on Telegram...');