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
    'who is', 'what happened', 'stats', 'released', 'today', 'yesterday'
  ];
  return searchKeywords.some((keyword) => text.toLowerCase().includes(keyword));
}

// Perform web search using Tavily REST API with an explicit 8s timeout
async function fetchTavilySearch(query) {
  if (!config.tavilyApiKey) return '';

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);

    const response = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: config.tavilyApiKey,
        query: query.replace(/[?!]/g, '').trim(),
        max_results: 3,
        search_depth: 'basic',
      }),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    const data = await response.json();
    if (data.results && data.results.length > 0) {
      return data.results
        .map((r) => `Title: ${r.title}\nFact: ${r.content}`)
        .join('\n---\n');
    }
  } catch (err) {
    console.error('Tavily Search Skipped/Failed:', err.name === 'AbortError' ? 'Search Timed Out' : err.message);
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
      content: `[REAL-TIME VERIFIED FACTS (Integrate naturally, stay in character as Kael)]:\n${webSearchData}`,
    });
  }

  const completion = await groq.chat.completions.create({
    model: config.modelName,
    messages: contextMessages,
    temperature: 0.7,
    max_tokens: 800,
  });

  return completion.choices[0]?.message?.content || '...';
}