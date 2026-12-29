import { Composer } from 'grammy';
import { getRandomGroupMember } from '../db.js';

const sopComposer = new Composer();

const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const FAILURE_BACKOFF_MS = 5 * 60 * 1000; // 5 minutes
const GROUP_COOLDOWN_SIZE = 5;
const REQUEST_TIMEOUT_MS = 8000;

const animeCache = { items: [], fetchedAt: 0, lastFailedAt: 0, loading: null };
const actorCache = { items: [], fetchedAt: 0, lastFailedAt: 0, loading: null };
const recentGroupTargets = new Map(); // chatId -> string[] (last 5 user IDs)
const recentPoolPicks = new Map(); // `${chatId}:${source}` -> { seen: Set<string>, last: string | null }

function normalizeName(name) {
  return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function formatErr(err) {
  return err?.cause?.message || err?.cause?.code || err?.message || String(err);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pickRandom(arr) {
  if (!arr || arr.length === 0) return null;
  return arr[Math.floor(Math.random() * arr.length)];
}

/**
 * Pick a random item from `arr` without repeating until the full pool for
 * `${chatId}:${source}` is exhausted, then reset for a fresh cycle.
 */
export function pickWithoutRepeat(arr, chatId, source) {
  if (!arr || arr.length === 0) return null;

  // Deduplicate by normalized name as a safety net
  const dedupSeen = new Set();
  const pool = [];
  for (const item of arr) {
    const key = normalizeName(item?.name);
    if (!key || dedupSeen.has(key)) continue;
    dedupSeen.add(key);
    pool.push(item);
  }
  if (pool.length === 0) return null;

  const stateKey = `${chatId}:${source}`;
  let state = recentPoolPicks.get(stateKey);
  if (!state) {
    state = { seen: new Set(), last: null };
    recentPoolPicks.set(stateKey, state);
  }

  let candidates = pool.filter((item) => !state.seen.has(normalizeName(item.name)));

  // Full pool exhausted -> reset cycle (and avoid repeating the immediately preceding item if pool > 1)
  if (candidates.length === 0) {
    state.seen.clear();
    candidates = pool.length > 1 && state.last
      ? pool.filter((item) => normalizeName(item.name) !== state.last)
      : pool;
  }

  const picked = pickRandom(candidates);
  const pickedKey = normalizeName(picked.name);
  state.seen.add(pickedKey);
  state.last = pickedKey;
  return picked;
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } catch (err) {
    clearTimeout(timer);
    throw err;
  }
}

async function fetchAniListCharacters(seen, collected) {
  const query = `
    query ($page: Int, $perPage: Int) {
      Page(page: $page, perPage: $perPage) {
        characters(sort: FAVOURITES_DESC) {
          name { full }
          image { large }
        }
      }
    }
  `;

  for (let page = 1; page <= 3; page++) {
    try {
      const data = await fetchJsonWithTimeout('https://graphql.anilist.co', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ query, variables: { page, perPage: 50 } }),
      });
      const list = Array.isArray(data?.data?.Page?.characters)
        ? data.data.Page.characters
        : [];
      for (const ch of list) {
        const name = String(ch?.name?.full || '').trim();
        const imageUrl = String(ch?.image?.large || '').trim();
        const key = name.toLowerCase();
        if (!name || !imageUrl || seen.has(key)) continue;
        seen.add(key);
        collected.push({ name, imageUrl });
      }
    } catch (err) {
      console.warn(`[sop] AniList page ${page} fetch failed:`, formatErr(err));
    }
  }
}

async function fetchJikanCharacters(seen, collected) {
  for (let page = 1; page <= 5; page++) {
    try {
      const data = await fetchJsonWithTimeout(
        `https://api.jikan.moe/v4/top/characters?page=${page}&limit=25`
      );
      const list = Array.isArray(data?.data) ? data.data : [];
      for (const ch of list) {
        const name = String(ch?.name || '').trim();
        const imageUrl = ch?.images?.jpg?.image_url || ch?.images?.webp?.image_url || '';
        const key = name.toLowerCase();
        if (!name || !imageUrl || seen.has(key)) continue;
        seen.add(key);
        collected.push({ name, imageUrl });
      }
    } catch (err) {
      console.warn(`[sop] Jikan page ${page} fetch failed:`, formatErr(err));
    }
    if (page < 5) await sleep(450);
  }
}

async function loadAnimePool(force = false) {
  const now = Date.now();
  if (!force && animeCache.items.length > 0 && now - animeCache.fetchedAt < CACHE_TTL_MS) {
    return animeCache.items;
  }
  if (!force && animeCache.items.length === 0 && now - animeCache.lastFailedAt < FAILURE_BACKOFF_MS) {
    return [];
  }
  if (animeCache.loading) {
    return animeCache.loading;
  }

  animeCache.loading = (async () => {
    const seen = new Set();
    const collected = [];

    try {
      // 1. Primary: AniList GraphQL (fast, no auth, reliable on Render)
      await fetchAniListCharacters(seen, collected);

      // 2. Fallback: Jikan v4 only if AniList returned nothing
      if (collected.length === 0) {
        console.warn('[sop] AniList returned 0 characters; falling back to Jikan v4.');
        await fetchJikanCharacters(seen, collected);
      }

      if (collected.length > 0) {
        animeCache.items = collected;
        animeCache.fetchedAt = Date.now();
        animeCache.lastFailedAt = 0;
        console.log(`[sop] Cached ${collected.length} anime characters.`);
      } else {
        animeCache.lastFailedAt = Date.now();
        console.warn('[sop] Both AniList and Jikan returned 0 characters. Backing off for 5m.');
      }
    } finally {
      animeCache.loading = null;
    }

    return animeCache.items;
  })();

  return animeCache.loading;
}

async function loadActorPool(force = false) {
  const apiKey = (process.env.TMDB_API_KEY || '').trim();
  if (!apiKey) return [];

  const now = Date.now();
  if (!force && actorCache.items.length > 0 && now - actorCache.fetchedAt < CACHE_TTL_MS) {
    return actorCache.items;
  }
  if (!force && actorCache.items.length === 0 && now - actorCache.lastFailedAt < FAILURE_BACKOFF_MS) {
    return [];
  }
  if (actorCache.loading) {
    return actorCache.loading;
  }

  actorCache.loading = (async () => {
    const seen = new Set();
    const collected = [];
    const pushPerson = (p) => {
      const name = String(p?.name || '').trim();
      const profilePath = p?.profile_path;
      const key = name.toLowerCase();
      if (!name || !profilePath || seen.has(key)) return;
      if (p?.adult === true) return;
      seen.add(key);
      collected.push({
        name,
        imageUrl: `https://image.tmdb.org/t/p/w500${profilePath}`,
      });
    };

    try {
      // 1. Popular global actors (Hollywood / international)
      for (let page = 1; page <= 3; page++) {
        try {
          const data = await fetchJsonWithTimeout(
            `https://api.themoviedb.org/3/person/popular?api_key=${encodeURIComponent(apiKey)}&page=${page}`
          );
          const list = Array.isArray(data?.results) ? data.results : [];
          for (const person of list) {
            if (person?.known_for_department === 'Acting') {
              pushPerson(person);
            }
          }
        } catch (err) {
          console.warn(`[sop] TMDB popular page ${page} failed:`, formatErr(err));
        }
      }

      // 2. Popular Bollywood & South Indian cinema casts (Hindi, Tamil, Telugu, Malayalam)
      const langs = ['hi', 'ta', 'te', 'ml'];
      for (const lang of langs) {
        try {
          const disc = await fetchJsonWithTimeout(
            `https://api.themoviedb.org/3/discover/movie?api_key=${encodeURIComponent(apiKey)}&with_original_language=${lang}&sort_by=popularity.desc&include_adult=false&page=1`
          );
          const movies = Array.isArray(disc?.results) ? disc.results.slice(0, 3) : [];
          for (const m of movies) {
            if (!m?.id) continue;
            try {
              const credits = await fetchJsonWithTimeout(
                `https://api.themoviedb.org/3/movie/${m.id}/credits?api_key=${encodeURIComponent(apiKey)}`
              );
              const cast = Array.isArray(credits?.cast) ? credits.cast.slice(0, 8) : [];
              for (const member of cast) {
                pushPerson(member);
              }
            } catch (err) {
              console.warn(`[sop] TMDB credits (${m.id}) failed:`, formatErr(err));
            }
          }
        } catch (err) {
          console.warn(`[sop] TMDB discover (${lang}) failed:`, formatErr(err));
        }
      }

      if (collected.length > 0) {
        actorCache.items = collected;
        actorCache.fetchedAt = Date.now();
        actorCache.lastFailedAt = 0;
        console.log(`[sop] Cached ${collected.length} actors from TMDB.`);
      } else {
        actorCache.lastFailedAt = Date.now();
      }
    } finally {
      actorCache.loading = null;
    }

    return actorCache.items;
  })();

  return actorCache.loading;
}

function chooseSource(isGroup, hasTmdbKey) {
  const r = Math.random();
  if (isGroup) {
    if (hasTmdbKey) {
      if (r < 0.4) return 'anime';
      if (r < 0.8) return 'actor';
      return 'group';
    }
    return r < 0.8 ? 'anime' : 'group';
  }
  if (hasTmdbKey) {
    return r < 0.5 ? 'anime' : 'actor';
  }
  return 'anime';
}

function recordGroupCooldown(chatId, userId) {
  const prev = recentGroupTargets.get(chatId) || [];
  const next = [String(userId), ...prev.filter((id) => id !== String(userId))].slice(0, GROUP_COOLDOWN_SIZE);
  recentGroupTargets.set(chatId, next);
}

async function handleSmashOrPass(ctx) {
  const isGroup = ctx.chat?.type === 'group' || ctx.chat?.type === 'supergroup';
  const chatId = String(ctx.chat.id);
  const requesterId = ctx.from?.id ? String(ctx.from.id) : null;
  const hasTmdbKey = Boolean((process.env.TMDB_API_KEY || '').trim());

  let source = chooseSource(isGroup, hasTmdbKey);
  let groupTarget = null;

  // Resolve group member if selected (fall back cleanly if none available)
  if (source === 'group') {
    const cooldownIds = recentGroupTargets.get(chatId) || [];
    groupTarget = await getRandomGroupMember(chatId, requesterId, cooldownIds);
    if (!groupTarget && cooldownIds.length > 0) {
      recentGroupTargets.delete(chatId);
      groupTarget = await getRandomGroupMember(chatId, requesterId, []);
    }
    if (!groupTarget) {
      source = hasTmdbKey ? (Math.random() < 0.5 ? 'anime' : 'actor') : 'anime';
    } else {
      recordGroupCooldown(chatId, groupTarget.user_id);
    }
  }

  // Group output: strictly text only (no profile photo)
  if (source === 'group' && groupTarget) {
    const label = groupTarget.username
      ? `${groupTarget.first_name} (@${groupTarget.username})`
      : String(groupTarget.first_name || 'Member');

    await ctx.reply(label, {
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });

    await ctx.replyWithPoll('Smash or Pass?', ['🔥 Smash', '⏭️ Pass'], {
      is_anonymous: false,
      allows_multiple_answers: false,
      allows_revoting: false,
    });
    return;
  }

  // Anime or Actor output: strictly photo with name caption only (with automatic cross-source fallback)
  let subject = null;
  if (source === 'actor') {
    subject = pickWithoutRepeat(await loadActorPool(), chatId, 'actor');
    if (!subject) {
      source = 'anime';
    }
  }
  if (source === 'anime') {
    subject = pickWithoutRepeat(await loadAnimePool(), chatId, 'anime');
    // Cross-source fallback: if anime fails and TMDB is configured, try actor pool
    if (!subject && hasTmdbKey) {
      subject = pickWithoutRepeat(await loadActorPool(), chatId, 'actor');
      if (subject) source = 'actor';
    }
  }

  // Final fallback: in group chats, fall back to a group member before giving up
  if (!subject && isGroup) {
    const cooldownIds = recentGroupTargets.get(chatId) || [];
    let fallbackTarget = await getRandomGroupMember(chatId, requesterId, cooldownIds);
    if (!fallbackTarget && cooldownIds.length > 0) {
      recentGroupTargets.delete(chatId);
      fallbackTarget = await getRandomGroupMember(chatId, requesterId, []);
    }
    if (fallbackTarget) {
      recordGroupCooldown(chatId, fallbackTarget.user_id);
      const label = fallbackTarget.username
        ? `${fallbackTarget.first_name} (@${fallbackTarget.username})`
        : String(fallbackTarget.first_name || 'Member');
      await ctx.reply(label, {
        link_preview_options: { is_disabled: true },
        disable_web_page_preview: true,
      });
      await ctx.replyWithPoll('Smash or Pass?', ['🔥 Smash', '⏭️ Pass'], {
        is_anonymous: false,
        allows_multiple_answers: false,
        allows_revoting: false,
      });
      return;
    }
  }

  if (!subject) {
    return ctx.reply('Could not fetch a character right now. Please try again in a moment.');
  }

  try {
    await ctx.replyWithPhoto(subject.imageUrl, { caption: subject.name });
  } catch (err) {
    console.warn(`[sop] Failed to send photo for "${subject.name}":`, err.message);
    await ctx.reply(subject.name);
  }

  await ctx.replyWithPoll('Smash or Pass?', ['🔥 Smash', '⏭️ Pass'], {
    is_anonymous: false,
    allows_multiple_answers: false,
    allows_revoting: false,
  });
}

export function registerSmashOrPassFeature(bot) {
  sopComposer.command(['smashorpass', 'sop'], async (ctx) => {
    try {
      await handleSmashOrPass(ctx);
    } catch (err) {
      console.error('[sop] command error:', err.message);
      await ctx.reply('Failed to run Smash or Pass right now. Please try again.').catch(() => {});
    }
  });

  bot.use(sopComposer);
}
