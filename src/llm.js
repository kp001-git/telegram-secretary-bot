import OpenAI from 'openai';
import { config } from './config.js';
import { SYSTEM_PROMPT } from './systemPrompt.js';

const groq = new OpenAI({
  apiKey: config.groqApiKey,
  baseURL: 'https://api.groq.com/openai/v1',
});

// Helper to determine if a message needs real-time facts/search
function requiresWebSearch(text) {
  const searchKeywords = [
    'score', 'match', 'cricket', 'ipl', 'movie', 'actor', 'imdb', 'rating',
    'attack', 'terrorist', 'history', 'case', 'incident', 'news', 'latest',
    'who is', 'what happened', 'stats', 'released'
  ];
  return searchKeywords.some((keyword) => text.toLowerCase().includes(keyword));
}

// Perform web search using Tavily REST API directly
async function fetchTavilySearch(query) {
  if (!config.tavilyApiKey) return '';

  try {
    const response = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        api_key: config.tavilyApiKey,
        query: query,
        max_results: 3,
      }),
    });

    const data = await response.json();
    if (data.results && data.results.length > 0) {
      return data.results
        .map((r) => `Title: ${r.title}\nFact: ${r.content}`)
        .join('\n---\n');
    }
  } catch (err) {
    console.error('Tavily Fetch Error:', err);
  }
  return '';
}

export async function generateResponse(chatHistory) {
  const lastUserMessage = chatHistory[chatHistory.length - 1]?.content || '';
  let webSearchData = '';

  if (requiresWebSearch(lastUserMessage)) {
    webSearchData = await fetchTavilySearch(lastUserMessage);
  }

  const contextMessages = [
    { role: 'system', content: SYSTEM_PROMPT },
    ...chatHistory,
  ];

  if (webSearchData) {
    contextMessages.push({
      role: 'system',
      content: `[REAL-TIME SEARCH FACTS (Use these facts to be accurate, but stay strictly in character as Kael)]:\n${webSearchData}`,
    });
  }

  const completion = await groq.chat.completions.create({
    model: config.modelName,
    messages: contextMessages,
    temperature: 0.8,
    max_tokens: 350,
  });

  return completion.choices[0].message.content || '...';
}