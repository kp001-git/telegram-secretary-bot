import OpenAI from 'openai';
import { config } from './config.js';
import { SYSTEM_PROMPT } from './systemPrompt.js';

const groq = new OpenAI({
  apiKey: config.groqApiKey,
  baseURL: 'https://api.groq.com/openai/v1',
});

export async function generateResponse(chatHistory) {
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    ...chatHistory
  ];

  const completion = await groq.chat.completions.create({
    model: config.modelName,
    messages: messages,
    temperature: 0.85,
    max_tokens: 300,
  });

  return completion.choices[0].message.content || "...";
}