import OpenAI from 'openai';
import { config } from './config.js';
import { SYSTEM_PROMPT } from './systemPrompt.js';

const groq = new OpenAI({
  apiKey: config.groqApiKey,
  baseURL: 'https://api.groq.com/openai/v1',
});

// In-memory diagnostic metrics tracked across the bot lifecycle
export const botMetrics = {
  tavilySearchCount: 0,
  lastGroqLatencyMs: 0,
  totalLLMCalls: 0,
};

// Helper to determine if a message needs real-time facts/search
function requiresWebSearch(text) {
  if (!text || typeof text !== 'string') return false;
  const searchKeywords = [
    'score', 'match', 'cricket', 'ipl', 'movie', 'actor', 'imdb', 'rating',
    'attack', 'terrorist', 'history', 'case', 'incident', 'news', 'latest',
    'who is', 'what happened', 'stats', 'released', 'today', 'yesterday'
  ];
  const lowerText = text.toLowerCase();
  return searchKeywords.some((keyword) => lowerText.includes(keyword));
}

// Perform web search using Tavily REST API with an explicit 8s AbortController timeout
async function fetchTavilySearch(query) {
  if (!config.tavilyApiKey) return '';

  botMetrics.tavilySearchCount++;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8000);

  try {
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

    if (!response.ok) {
      console.error(`Tavily Search HTTP error: ${response.status} ${response.statusText}`);
      return '';
    }

    const data = await response.json();
    if (data.results && data.results.length > 0) {
      return data.results
        .map((r) => `Title: ${r.title}\nFact: ${r.content}`)
        .join('\n---\n');
    }
  } catch (err) {
    console.error('Tavily Search Skipped/Failed:', err.name === 'AbortError' ? 'Search Timed Out (8s limit reached)' : err.message);
  } finally {
    clearTimeout(timeoutId);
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

  const startTime = Date.now();
  try {
    const completion = await groq.chat.completions.create({
      model: config.modelName || 'openai/gpt-oss-120b',
      messages: contextMessages,
      temperature: 0.7,
      max_tokens: 800,
    });

    botMetrics.lastGroqLatencyMs = Date.now() - startTime;
    botMetrics.totalLLMCalls++;

    return completion.choices[0]?.message?.content || '...';
  } catch (error) {
    botMetrics.lastGroqLatencyMs = Date.now() - startTime;
    console.error('Groq API Error:', error.message);
    throw error;
  }
}