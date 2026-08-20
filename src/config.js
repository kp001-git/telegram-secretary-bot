import 'dotenv/config';

export const config = {
    telegramToken: process.env.TELEGRAM_BOT_TOKEN,
    groqApiKey: process.env.GROQ_API_KEY,
    tavilyApiKey: process.env.TAVILY_API_KEY,
    modelName: 'openai/gpt-oss-120b',
    maxContextMessages: 12,
};