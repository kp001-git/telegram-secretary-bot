export const WORDHUNT_THEMES = {
  sports: {
    label: 'Sports',
    words: [
      'SOCCER', 'TENNIS', 'CRICKET', 'HOCKEY', 'BOXING', 'GOLF', 'RUGBY',
      'SPRINT', 'TRACK', 'MEDAL', 'TROPHY', 'GOALIE', 'STRIKE', 'SERVE',
      'RACKET', 'HELMET', 'STADIUM', 'LEAGUE', 'COACH', 'REFEREE', 'PASS',
      'SHOOT', 'SCORE', 'PITCH', 'COURT', 'ARENA', 'RELAY', 'HURDLE',
    ],
  },
  space: {
    label: 'Space',
    words: [
      'PLANET', 'GALAXY', 'NEBULA', 'COMET', 'METEOR', 'ROCKET', 'ORBIT',
      'SATURN', 'JUPITER', 'MARS', 'VENUS', 'URANUS', 'PLUTO', 'ECLIPSE',
      'COSMOS', 'QUASAR', 'PULSAR', 'LUNAR', 'SOLAR', 'STAR', 'VOID',
      'SHUTTLE', 'ROVER', 'CRATER', 'GRAVITY', 'ASTEROID', 'PHOTON',
    ],
  },
  pets: {
    label: 'Cats & Dogs',
    words: [
      'PUPPY', 'KITTEN', 'BEAGLE', 'POODLE', 'HUSKY', 'CORGI', 'BOXER',
      'TABBY', 'SIAMESE', 'PERSIAN', 'CALICO', 'COLLAR', 'LEASH', 'TREAT',
      'FETCH', 'BARK', 'MEOW', 'PURR', 'WHISKER', 'PAWS', 'TAIL',
      'KENNEL', 'GROOM', 'SNOUT', 'TERRIER', 'SPANIEL', 'BENGAL',
    ],
  },
  movies: {
    label: 'Movies',
    words: [
      'CINEMA', 'ACTOR', 'SCRIPT', 'DIRECTOR', 'CAMERA', 'SCENE', 'TRAILER',
      'SEQUEL', 'COMEDY', 'HORROR', 'THRILLER', 'DRAMA', 'ACTION', 'SCIFI',
      'OSCAR', 'STUDIO', 'TICKET', 'POPCORN', 'SCREEN', 'CREDITS', 'POSTER',
      'STUNT', 'CASTING', 'PREMIERE', 'FANTASY', 'MUSICAL', 'REMAKE',
    ],
  },
  food: {
    label: 'Food',
    words: [
      'PIZZA', 'BURGER', 'PASTA', 'SUSHI', 'TACOS', 'RAMEN', 'CURRY',
      'STEAK', 'SALAD', 'BREAD', 'CHEESE', 'BUTTER', 'HONEY', 'APPLE',
      'MANGO', 'BANANA', 'COOKIE', 'MUFFIN', 'WAFFLE', 'PANCAKE', 'NOODLE',
      'SOUP', 'ROAST', 'BACON', 'DONUT', 'PRETZEL', 'BAGEL',
    ],
  },
  tech: {
    label: 'Tech',
    words: [
      'SERVER', 'CODING', 'PYTHON', 'SCRIPT', 'CLOUD', 'ROUTER', 'MODEM',
      'LAPTOP', 'SCREEN', 'PIXEL', 'BINARY', 'MEMORY', 'CACHE', 'KERNEL',
      'SOCKET', 'DOCKER', 'GITHUB', 'COMMIT', 'BRANCH', 'DEPLOY', 'DEBUG',
      'SYNTAX', 'VECTOR', 'SIGNAL', 'CYBER', 'CRYPTO', 'DEVICE',
    ],
  },
  nature: {
    label: 'Nature',
    words: [
      'FOREST', 'RIVER', 'OCEAN', 'DESERT', 'CANYON', 'VALLEY', 'GLACIER',
      'SUMMIT', 'MEADOW', 'JUNGLE', 'ISLAND', 'CORAL', 'STREAM', 'WATER',
      'BREEZE', 'THUNDER', 'STORM', 'AUTUMN', 'SPRING', 'WINTER', 'SUMMER',
      'FLOWER', 'WILLOW', 'CEDAR', 'MAPLE', 'PEBBLE', 'CLIFF',
    ],
  },
  countries: {
    label: 'Countries',
    words: [
      'INDIA', 'JAPAN', 'BRAZIL', 'FRANCE', 'SPAIN', 'ITALY', 'CANADA',
      'MEXICO', 'GERMANY', 'EGYPT', 'GREECE', 'TURKEY', 'NORWAY', 'SWEDEN',
      'POLAND', 'KENYA', 'CHILE', 'PERU', 'KOREA', 'CHINA', 'NEPAL',
      'BHUTAN', 'IRELAND', 'BELGIUM', 'AUSTRIA', 'VIETNAM', 'MOROCCO',
    ],
  },
  music: {
    label: 'Music',
    words: [
      'GUITAR', 'PIANO', 'DRUMS', 'VIOLIN', 'FLUTE', 'CELLO', 'TRUMPET',
      'MELODY', 'RHYTHM', 'CHORD', 'TEMPO', 'LYRICS', 'CHORUS', 'VERSE',
      'CONCERT', 'ALBUM', 'SINGLE', 'REMIX', 'SINGER', 'BAND', 'STAGE',
      'TREBLE', 'BASS', 'SONATA', 'BALLAD', 'ENCORE', 'STUDIO',
    ],
  },
  anime: {
    label: 'Anime',
    words: [
      'NARUTO', 'BLEACH', 'GOKU', 'LUFFY', 'ZORO', 'SASUKE', 'ITACHI',
      'GOJO', 'SUKUNA', 'LEVI', 'EREN', 'MIKASA', 'TANJIRO', 'NEZUKO',
      'SAITAMA', 'GENOS', 'KILLUA', 'HISOKA', 'LIGHT', 'SHINJI', 'ASUKA',
      'MANGA', 'SHONEN', 'SENSEI', 'CHAKRA', 'BANKAI', 'TITAN',
    ],
  },
};

export const THEME_KEYS = Object.keys(WORDHUNT_THEMES);

export function resolveTheme(input) {
  if (!input) {
    const key = THEME_KEYS[Math.floor(Math.random() * THEME_KEYS.length)];
    return { key, ...WORDHUNT_THEMES[key] };
  }
  const norm = String(input).trim().toLowerCase();
  if (WORDHUNT_THEMES[norm]) {
    return { key: norm, ...WORDHUNT_THEMES[norm] };
  }
  // Fuzzy match by key or label
  for (const k of THEME_KEYS) {
    if (k.includes(norm) || WORDHUNT_THEMES[k].label.toLowerCase().includes(norm)) {
      return { key: k, ...WORDHUNT_THEMES[k] };
    }
  }
  return null;
}
