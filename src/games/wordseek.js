import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { Composer, InlineKeyboard } from 'grammy';
import { recordWordSeekWinAtomic, recordWordSeekWin, getWordSeekLeaderboard, addBits } from '../db.js';
import { config } from '../config.js';

export const wordSeekComposer = new Composer();

// In-memory active game storage: chatId -> session
export const activeWordGames = new Map();

// 15-minute idle safeguard: cleanup abandoned matches
const IDLE_TIMEOUT_MS = 15 * 60 * 1000;

function resetWordSeekIdleTimer(session) {
  if (!session) return;
  if (session.idleTimer) {
    clearTimeout(session.idleTimer);
  }
  session.idleTimer = setTimeout(() => {
    activeWordGames.delete(session.chatId);
  }, IDLE_TIMEOUT_MS);
}

const DEV_FOOTER = 'dev: <a href="https://t.me/souldumpp">Soul</a>';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load comprehensive English dictionary for validation
let VALID_WORDS_4 = new Set();
let VALID_WORDS_5 = new Set();
let VALID_WORDS_6 = new Set();

try {
  const dictPath = path.join(__dirname, 'data', 'dictionary.json');
  if (fs.existsSync(dictPath)) {
    const raw = fs.readFileSync(dictPath, 'utf8');
    const parsed = JSON.parse(raw);
    VALID_WORDS_4 = new Set(parsed.words4 || []);
    VALID_WORDS_5 = new Set(parsed.words5 || []);
    VALID_WORDS_6 = new Set(parsed.words6 || []);
  }
} catch (err) {
  console.warn('[WordSeek] Failed to load external dictionary.json, falling back to embedded words:', err.message);
}

// Embedded comprehensive dictionaries of common English words
const WORDS_4 = [
  'ACID', 'AGED', 'ALLY', 'ALSO', 'ARCH', 'AREA', 'ARMY', 'AWAY', 'BABY', 'BACK',
  'BAKE', 'BALL', 'BAND', 'BANK', 'BASE', 'BATH', 'BEAM', 'BEAN', 'BEAR', 'BEAT',
  'BEER', 'BELL', 'BELT', 'BEND', 'BENT', 'BEST', 'BILL', 'BIRD', 'BLOW', 'BLUE',
  'BOAT', 'BODY', 'BOMB', 'BOND', 'BONE', 'BOOK', 'BOOM', 'BORN', 'BOSS', 'BOTH',
  'BOWL', 'BULK', 'BURN', 'BUSH', 'BUSY', 'CALL', 'CALM', 'CAMP', 'CARD', 'CARE',
  'CASE', 'CASH', 'CAST', 'CELL', 'CHAT', 'CHEF', 'CITY', 'CLUB', 'COAL', 'COAT',
  'CODE', 'COLD', 'COME', 'COOK', 'COOL', 'COPE', 'COPY', 'CORE', 'COST', 'CREW',
  'CROP', 'DARK', 'DATA', 'DATE', 'DAWN', 'DEAD', 'DEAL', 'DEAR', 'DEBT', 'DEEP',
  'DESK', 'DIET', 'DISK', 'DOOR', 'DOSE', 'DOWN', 'DRAW', 'DROP', 'DRUG', 'DUAL',
  'DUKE', 'DUST', 'DUTY', 'EACH', 'EARN', 'EAST', 'EASY', 'EDGE', 'ELSE', 'EVEN',
  'EVER', 'FACE', 'FACT', 'FAIR', 'FALL', 'FARM', 'FAST', 'FATE', 'FEAR', 'FEED',
  'FEEL', 'FILE', 'FILL', 'FILM', 'FIND', 'FINE', 'FIRE', 'FIRM', 'FISH', 'FIVE',
  'FLAT', 'FLOW', 'FOOD', 'FOOT', 'FORT', 'FOUR', 'FREE', 'FROM', 'FUEL', 'FULL',
  'FUND', 'GAIN', 'GAME', 'GATE', 'GEAR', 'GENE', 'GIFT', 'GIRL', 'GIVE', 'GLAD',
  'GOAL', 'GOLD', 'GOOD', 'GRAB', 'GRAY', 'GREW', 'GROW', 'GULF', 'HAIR', 'HALF',
  'HALL', 'HAND', 'HANG', 'HARD', 'HARM', 'HATE', 'HAVE', 'HEAD', 'HEAR', 'HEAT',
  'HELD', 'HELL', 'HELP', 'HERO', 'HIGH', 'HILL', 'HIRE', 'HOLD', 'HOLE', 'HOLY',
  'HOME', 'HOPE', 'HOST', 'HOUR', 'HUGE', 'HUNG', 'HUNT', 'HURT', 'IDEA', 'INCH',
  'INTO', 'IRON', 'ITEM', 'JOIN', 'JUMP', 'JURY', 'JUST', 'KEEN', 'KEEP', 'KICK',
  'KILL', 'KIND', 'KING', 'KNEE', 'KNOW', 'LACK', 'LADY', 'LAID', 'LAKE', 'LAND',
  'LANE', 'LAST', 'LATE', 'LEAD', 'LEFT', 'LESS', 'LIFE', 'LIFT', 'LIKE', 'LINE',
  'LINK', 'LION', 'LIST', 'LIVE', 'LOAD', 'LOAN', 'LOCK', 'LOGO', 'LONG', 'LOOK',
  'LORD', 'LOSE', 'LOSS', 'LOST', 'LOVE', 'LUCK', 'MADE', 'MAIL', 'MAIN', 'MAKE',
  'MALE', 'MANY', 'MARK', 'MASS', 'MEAL', 'MEAN', 'MEAT', 'MEET', 'MENU', 'MERE',
  'MILE', 'MILK', 'MILL', 'MIND', 'MINE', 'MISS', 'MODE', 'MOOD', 'MOON', 'MORE',
  'MOST', 'MOVE', 'MUCH', 'NAME', 'NAVY', 'NEAR', 'NECK', 'NEED', 'NEWS', 'NEXT',
  'NICE', 'NICK', 'NINE', 'NODE', 'NONE', 'NOSE', 'NOTE', 'OKAY', 'ONCE', 'ONLY',
  'ONTO', 'OPEN', 'ORAL', 'OVER', 'PACE', 'PACK', 'PAGE', 'PAID', 'PAIN', 'PAIR',
  'PALM', 'PARK', 'PART', 'PASS', 'PAST', 'PATH', 'PEAK', 'PEER', 'PICK', 'PILE',
  'PINK', 'PIPE', 'PLAN', 'PLAY', 'PLOT', 'PLUG', 'PLUS', 'POEM', 'POET', 'POLL',
  'POOL', 'POOR', 'PORT', 'POST', 'POUR', 'PRAY', 'PULL', 'PURE', 'PUSH', 'RACE',
  'RAID', 'RAIN', 'RANK', 'RARE', 'RATE', 'READ', 'REAL', 'REAR', 'RELY', 'RENT',
  'REST', 'RICE', 'RICH', 'RIDE', 'RING', 'RISE', 'RISK', 'ROAD', 'ROCK', 'ROLE',
  'ROLL', 'ROOF', 'ROOM', 'ROOT', 'ROPE', 'ROSE', 'RULE', 'RUSH', 'SAFE', 'SAID',
  'SAKE', 'SALE', 'SALT', 'SAME', 'SAND', 'SAVE', 'SEAT', 'SEED', 'SEEK', 'SEEM',
  'SEEN', 'SELF', 'SELL', 'SEND', 'SENT', 'SHIP', 'SHOE', 'SHOP', 'SHOT', 'SHOW',
  'SHUT', 'SICK', 'SIDE', 'SIGN', 'SILK', 'SITE', 'SIZE', 'SKIN', 'SLIP', 'SLOW',
  'SNOW', 'SOAP', 'SOFT', 'SOIL', 'SOLD', 'SOLE', 'SOME', 'SONG', 'SOON', 'SOUL',
  'SOUP', 'SPAN', 'SPOT', 'STAR', 'STAY', 'STEP', 'STOP', 'SUCH', 'SUIT', 'SURE',
  'TAKE', 'TALE', 'TALK', 'TALL', 'TANK', 'TAPE', 'TASK', 'TEAM', 'TELL', 'TEND',
  'TERM', 'TEST', 'TEXT', 'THAT', 'THEM', 'THEN', 'THEY', 'THIN', 'THIS', 'THOU',
  'TIDE', 'TIEU', 'TIME', 'TINY', 'TIRE', 'TOLL', 'TONE', 'TOOK', 'TOOL', 'TOUR',
  'TOWN', 'TREE', 'TRIP', 'TRUE', 'TUBE', 'TURN', 'TWIN', 'TYPE', 'UNIT', 'UPON',
  'USED', 'USER', 'VARY', 'VAST', 'VERY', 'VIEW', 'VOTE', 'WAGE', 'WAIT', 'WAKE',
  'WALK', 'WALL', 'WANT', 'WARD', 'WARM', 'WASH', 'WAVE', 'WEAK', 'WEAR', 'WEEK',
  'WELL', 'WENT', 'WEST', 'WHAT', 'WHEN', 'WHOM', 'WIDE', 'WIFE', 'WILD', 'WILL',
  'WIND', 'WINE', 'WING', 'WIRE', 'WISE', 'WISH', 'WITH', 'WOOD', 'WORD', 'WORK',
  'YARD', 'YEAH', 'YEAR', 'YOUR', 'ZERO', 'ZONE',
];

const WORDS_5 = [
  'ABOUT', 'ABOVE', 'ABUSE', 'ACTOR', 'ACUTE', 'ADMIT', 'ADOPT', 'ADULT', 'AFTER', 'AGAIN',
  'AGENT', 'AGREE', 'AHEAD', 'ALARM', 'ALBUM', 'ALERT', 'ALIKE', 'ALIVE', 'ALLOW', 'ALONE',
  'ALONG', 'ALTER', 'AMONG', 'ANGER', 'ANGLE', 'ANGRY', 'APART', 'APPLE', 'APPLY', 'ARENA',
  'ARGUE', 'ARISE', 'ARRAY', 'ASIDE', 'ASSET', 'AUDIO', 'AUDIT', 'AVOID', 'AWARD', 'AWARE',
  'BADLY', 'BAKER', 'BASES', 'BASIC', 'BASIS', 'BEACH', 'BEGAN', 'BEGIN', 'BEGUN', 'BEING',
  'BELOW', 'BENCH', 'BILLY', 'BIRTH', 'BLACK', 'BLAME', 'BLIND', 'BLOCK', 'BLOOD', 'BOARD',
  'BOOST', 'BOOTH', 'BOUND', 'BRAIN', 'BRAND', 'BREAD', 'BREAK', 'BREED', 'BRIEF', 'BRING',
  'BROAD', 'BROKE', 'BROWN', 'BUILD', 'BUILT', 'BUYER', 'CABLE', 'CALIF', 'CARRY', 'CATCH',
  'CAUSE', 'CHAIN', 'CHAIR', 'CHART', 'CHASE', 'CHEAP', 'CHECK', 'CHEST', 'CHIEF', 'CHILD',
  'CHINA', 'CHOSE', 'CIVIL', 'CLAIM', 'CLASS', 'CLEAN', 'CLEAR', 'CLICK', 'CLOCK', 'CLOSE',
  'COACH', 'COAST', 'COULD', 'COUNT', 'COURT', 'COVER', 'CRAFT', 'CRASH', 'CREAM', 'CRIME',
  'CROSS', 'CROWD', 'CROWN', 'CURVE', 'CYCLE', 'DAILY', 'DANCE', 'DATED', 'DEALT', 'DEATH',
  'DEBUT', 'DELAY', 'DEPTH', 'DOING', 'DOUBT', 'DOZEN', 'DRAFT', 'DRAMA', 'DRANK', 'DRAWN',
  'DREAM', 'DRESS', 'DRILL', 'DRINK', 'DRIVE', 'DROVE', 'DYING', 'EAGER', 'EARLY', 'EARTH',
  'EIGHT', 'ELITE', 'EMPTY', 'ENEMY', 'ENJOY', 'ENTER', 'ENTRY', 'EQUAL', 'ERROR', 'EVENT',
  'EVERY', 'EXACT', 'EXIST', 'EXTRA', 'FAITH', 'FALSE', 'FAULT', 'FIBER', 'FIELD', 'FIFTH',
  'FIFTY', 'FIGHT', 'FINAL', 'FIRST', 'FIXED', 'FLASH', 'FLEET', 'FLOOR', 'FLUID', 'FOCUS',
  'FORCE', 'FORTH', 'FORTY', 'FORUM', 'FOUND', 'FRAME', 'FRANK', 'FRAUD', 'FRESH', 'FRONT',
  'FRUIT', 'FULLY', 'FUNNY', 'GIANT', 'GIVEN', 'GLASS', 'GLOBE', 'GOING', 'GRACE', 'GRADE',
  'GRAND', 'GRANT', 'GRASS', 'GREAT', 'GREEN', 'GROSS', 'GROUP', 'GROWN', 'GUARD', 'GUESS',
  'GUEST', 'GUIDE', 'HAPPY', 'HARRY', 'HEART', 'HEAVY', 'HENCE', 'HENRY', 'HORSE', 'HOTEL',
  'HOUSE', 'HUMAN', 'IDEAL', 'IMAGE', 'INDEX', 'INNER', 'INPUT', 'ISSUE', 'JAPAN', 'JIMMY',
  'JOINT', 'JONES', 'JUDGE', 'KNOWN', 'LABEL', 'LARGE', 'LASER', 'LATER', 'LAUGH', 'LAYER',
  'LEARN', 'LEASE', 'LEAST', 'LEAVE', 'LEGAL', 'LEVEL', 'LEWIS', 'LIGHT', 'LIMIT', 'LINKS',
  'LIVES', 'LOCAL', 'LOGIC', 'LOOSE', 'LOWER', 'LUCKY', 'LUNCH', 'LYING', 'MAGIC', 'MAJOR',
  'MAKER', 'MARCH', 'MARIA', 'MATCH', 'MAYBE', 'MAYOR', 'MEANT', 'MEDIA', 'METAL', 'MIGHT',
  'MINOR', 'MINUS', 'MIXED', 'MODEL', 'MONEY', 'MONTH', 'MORAL', 'MOTOR', 'MOUNT', 'MOUSE',
  'MOUTH', 'MOVIE', 'MUSIC', 'NEEDS', 'NEVER', 'NEWLY', 'NIGHT', 'NOISE', 'NORTH', 'NOTED',
  'NOVEL', 'NURSE', 'OCCUR', 'OCEAN', 'OFFER', 'OFTEN', 'ORDER', 'OTHER', 'OUGHT', 'PAINT',
  'PANEL', 'PAPER', 'PARTY', 'PEACE', 'PETER', 'PHASE', 'PHONE', 'PHOTO', 'PIECE', 'PILOT',
  'PITCH', 'PLACE', 'PLAIN', 'PLANE', 'PLANT', 'PLATE', 'POINT', 'POUND', 'POWER', 'PRESS',
  'PRICE', 'PRIDE', 'PRIME', 'PRINT', 'PRIOR', 'PRIZE', 'PROOF', 'PROUD', 'PROVE', 'QUEEN',
  'QUICK', 'QUIET', 'QUITE', 'RADIO', 'RAISE', 'RANGE', 'RAPID', 'RATIO', 'REACH', 'READY',
  'REFER', 'RIGHT', 'RIVAL', 'RIVER', 'ROBIN', 'ROGER', 'ROMAN', 'ROUGH', 'ROUND', 'ROUTE',
  'ROYAL', 'RURAL', 'SCALE', 'SCENE', 'SCOPE', 'SCORE', 'SENSE', 'SERVE', 'SEVEN', 'SHALL',
  'SHAPE', 'SHARE', 'SHARP', 'SHEET', 'SHELF', 'SHELL', 'SHIFT', 'SHIRT', 'SHOCK', 'SHOOT',
  'SHORT', 'SHOWN', 'SIGHT', 'SINCE', 'SIXTH', 'SIXTY', 'SIZED', 'SKILL', 'SLEEP', 'SLIDE',
  'SMALL', 'SMART', 'SMILE', 'SMITH', 'SMOKE', 'SOLID', 'SOLVE', 'SORRY', 'SOUND', 'SOUTH',
  'SPACE', 'SPARE', 'SPEAK', 'SPEED', 'SPEND', 'SPENT', 'SPLIT', 'SPOKE', 'SPORT', 'STAFF',
  'STAGE', 'STAKE', 'STAND', 'START', 'STATE', 'STEAM', 'STEEL', 'STICK', 'STILL', 'STOCK',
  'STONE', 'STOOD', 'STORE', 'STORM', 'STORY', 'STRIP', 'STUCK', 'STUDY', 'STUFF', 'STYLE',
  'SUGAR', 'SUITE', 'SUPER', 'SWEET', 'TABLE', 'TAKEN', 'TASTE', 'TAXES', 'TEACH', 'TEETH',
  'TERRY', 'TEXAS', 'THANK', 'THEFT', 'THEIR', 'THEME', 'THERE', 'THESE', 'THICK', 'THING',
  'THINK', 'THIRD', 'THOSE', 'THREE', 'THREW', 'THROW', 'TIGHT', 'TIMES', 'TIRED', 'TITLE',
  'TODAY', 'TOPIC', 'TOTAL', 'TOUCH', 'TOUGH', 'TOWER', 'TRACK', 'TRADE', 'TRAIN', 'TREAT',
  'TREND', 'TRIAL', 'TRIED', 'TRIES', 'TRUCK', 'TRULY', 'TRUST', 'TRUTH', 'TWICE', 'UNDER',
  'UNDUE', 'UNION', 'UNITY', 'UNTIL', 'UPPER', 'UPSET', 'URBAN', 'USAGE', 'USUAL', 'VALID',
  'VALUE', 'VIDEO', 'VIRUS', 'VISIT', 'VITAL', 'VOICE', 'WASTE', 'WATCH', 'WATER', 'WHEEL',
  'WHERE', 'WHICH', 'WHILE', 'WHITE', 'WHOLE', 'WHOSE', 'WOMAN', 'WOMEN', 'WORLD', 'WORRY',
  'WORSE', 'WORST', 'WORTH', 'WOULD', 'WOUND', 'WRITE', 'WRONG', 'WROTE', 'YIELD', 'YOUNG',
];

const WORDS_6 = [
  'ACTION', 'AFRAID', 'AGENCY', 'ALMOST', 'ALWAYS', 'AMOUNT', 'ANIMAL', 'ANNUAL', 'ANSWER', 'ANYONE',
  'APPEAL', 'APPEAR', 'AROUND', 'ARRIVE', 'ARTIST', 'ASPECT', 'ATTACK', 'AUTHOR', 'AVENUE', 'BACKED',
  'BARELY', 'BATTLE', 'BEAUTY', 'BECOME', 'BEFORE', 'BEHIND', 'BELIEF', 'BELONG', 'BERLIN', 'BETTER',
  'BEYOND', 'BISHOP', 'BORDER', 'BOTTLE', 'BOTTOM', 'BOUGHT', 'BRANCH', 'BREATH', 'BRIDGE', 'BRIGHT',
  'BROKEN', 'BUDGET', 'BURDEN', 'BUREAU', 'BUTTON', 'CAMERA', 'CANCER', 'CANDID', 'CANNOT', 'CARBON',
  'CAREER', 'CASTLE', 'CASUAL', 'CAUGHT', 'CENTER', 'CENTRE', 'CHANCE', 'CHANGE', 'CHARGE', 'CHOICE',
  'CHURCH', 'CIRCLE', 'CLIENT', 'CLOSED', 'CLOSER', 'COFFEE', 'COLUMN', 'COMBAT', 'COMMON', 'COMPLY',
  'COPPER', 'CORNER', 'COSTLY', 'COUNTY', 'COUPLE', 'COURSE', 'COVERS', 'CREATE', 'CREDIT', 'CRISIS',
  'CUSTOM', 'DAMAGE', 'DANGER', 'DEALER', 'DECIDE', 'DECREE', 'DEFEAT', 'DEFEND', 'DEFENSE', 'DEGREE',
  'DEMAND', 'DEPEND', 'DEPUTY', 'DESERT', 'DESIGN', 'DESIRE', 'DETAIL', 'DETECT', 'DEVICE', 'DIFFER',
  'DINNER', 'DIRECT', 'DOCTOR', 'DOLLAR', 'DOMAIN', 'DOUBLE', 'DRIVEN', 'DRIVER', 'DURING', 'EASILY',
  'EATING', 'EDITOR', 'EFFECT', 'EFFORT', 'EIGHTH', 'EITHER', 'ELEVEN', 'EMERGE', 'EMPIRE', 'EMPLOY',
  'ENABLE', 'ENDING', 'ENERGY', 'ENGAGE', 'ENGINE', 'ENOUGH', 'ENSURE', 'ENTIRE', 'ENTITY', 'EQUITY',
  'ESCAPE', 'ESTATE', 'ETHICS', 'EXCEED', 'EXCEPT', 'EXCUSE', 'EXPAND', 'EXPECT', 'EXPERT', 'EXPORT',
  'EXTEND', 'EXTENT', 'FABRIC', 'FACTOR', 'FAILED', 'FAIRLY', 'FALLEN', 'FAMILY', 'FAMOUS', 'FATHER',
  'FELLOW', 'FEMALE', 'FIGURE', 'FILING', 'FINGER', 'FINISH', 'FISCAL', 'FLIGHT', 'FLYING', 'FOLLOW',
  'FORCED', 'FOREST', 'FORGET', 'FORMAL', 'FORMAT', 'FORMER', 'FOSTER', 'FOUGHT', 'FOURTH', 'FRENCH',
  'FRIEND', 'FUTURE', 'GARDEN', 'GATHER', 'GENDER', 'GERMAN', 'GLOBAL', 'GOLDEN', 'GROUND', 'GROWTH',
  'GUILTY', 'HANDED', 'HANDLE', 'HAPPEN', 'HARDLY', 'HEADED', 'HEALTH', 'HEARING', 'HEIGHT', 'HIDDEN',
  'HOLDER', 'HONEST', 'IMPACT', 'IMPORT', 'INCOME', 'INDEED', 'INJURY', 'INSIDE', 'INTEND', 'INTENT',
  'INVEST', 'ISLAND', 'ITSELF', 'JERSEY', 'JOSEPH', 'JUNIOR', 'KILLED', 'LABOUR', 'LACKED', 'LATEST',
  'LATTER', 'LAUNCH', 'LAWYER', 'LEADER', 'LEAGUE', 'LEAVES', 'LEGACY', 'LENGTH', 'LESSON', 'LETTER',
  'LIGHTS', 'LIKELY', 'LINKED', 'LIQUID', 'LISTEN', 'LITTLE', 'LIVING', 'LOCATE', 'LONDON', 'LONGER',
  'LOVELY', 'LUXURY', 'MAINLY', 'MAKING', 'MANAGE', 'MANNER', 'MANUAL', 'MARGIN', 'MARINE', 'MARKED',
  'MARKET', 'MARTIN', 'MASTER', 'MATTER', 'MATURE', 'MEDIUM', 'MEMBER', 'MEMORY', 'MENTAL', 'MERELY',
  'MERGER', 'METHOD', 'MIDDLE', 'MILLER', 'MINING', 'MINUTE', 'MIRROR', 'MOBILE', 'MODERN', 'MODEST',
  'MODULE', 'MOMENT', 'MORRIS', 'MOSTLY', 'MOTHER', 'MOTION', 'MOVING', 'MURDER', 'MUSEUM', 'MUTUAL',
  'MYSELF', 'NATION', 'NATIVE', 'NATURE', 'NEARBY', 'NEARLY', 'NEEDLE', 'NINETY', 'NOBODY', 'NORMAL',
  'NOTICE', 'NOTION', 'NUMBER', 'OBJECT', 'OBTAIN', 'OFFICE', 'OFFSET', 'ONLINE', 'OPTION', 'ORANGE',
  'ORIGIN', 'OUTPUT', 'OXFORD', 'PACKED', 'PALACE', 'PARENT', 'PARTLY', 'PATENT', 'PEOPLE', 'PERIOD',
  'PERMIT', 'PERSON', 'PHRASE', 'PICKED', 'PLANET', 'PLAYER', 'PLEASE', 'PLENTY', 'POCKET', 'POLICE',
  'POLICY', 'PREFER', 'PRETTY', 'PRINCE', 'PRISON', 'PROFIT', 'PROPER', 'PROVEN', 'PUBLIC', 'PURSUE',
  'RAISED', 'RANDOM', 'RARELY', 'RATHER', 'RATING', 'READER', 'REALLY', 'REASON', 'RECALL', 'RECENT',
  'RECORD', 'REDUCE', 'REFORM', 'REGARD', 'REGIME', 'REGION', 'RELATE', 'RELIEF', 'REMAIN', 'REMOTE',
  'REMOVE', 'REPAIR', 'REPEAT', 'REPLAY', 'REPORT', 'RESCUE', 'RESIGN', 'RESORT', 'RESULT', 'RETAIL',
  'RETAIN', 'RETURN', 'REVEAL', 'REVIEW', 'REWARD', 'RIDING', 'RISING', 'ROBUST', 'ROLLER', 'RUBBER',
  'SAFETY', 'SALARY', 'SAMPLE', 'SAVING', 'SCHEME', 'SCHOOL', 'SCREEN', 'SEARCH', 'SEASON', 'SECOND',
  'SECRET', 'SECTOR', 'SECURE', 'SEEING', 'SELDOM', 'SELECT', 'SELLER', 'SENIOR', 'SERIES', 'SERVER',
  'SETTLE', 'SEVERE', 'SEXUAL', 'SHOULD', 'SIGNAL', 'SIGNED', 'SILENT', 'SILVER', 'SIMPLE', 'SIMPLY',
  'SINGLE', 'SISTER', 'SLIGHT', 'SMOOTH', 'SOCIAL', 'SOLELY', 'SOUGHT', 'SOURCE', 'SOVIET', 'SPEECH',
  'SPIRIT', 'SPOKEN', 'SPREAD', 'SPRING', 'SQUARE', 'STABLE', 'STATUS', 'STEADY', 'STOLEN', 'STRAIN',
  'STREAM', 'STREET', 'STRESS', 'STRICT', 'STRIKE', 'STRING', 'STRONG', 'STRUCK', 'STUDIO', 'SUBMIT',
  'SUDDEN', 'SUFFER', 'SUMMER', 'SUMMIT', 'SUPPLY', 'SURELY', 'SURVEY', 'SWITCH', 'SYMBOL', 'SYSTEM',
  'TAKING', 'TALENT', 'TARGET', 'TAUGHT', 'TENANT', 'TENDER', 'TENNIS', 'THANKS', 'THEORY', 'THIRTY',
  'THOUGH', 'THREAT', 'THROWN', 'TIMING', 'TISSUE', 'TITLED', 'TOBACCO', 'TONIGHT', 'TOWARD', 'TRACKS',
  'TRADED', 'TRAVEL', 'TREATY', 'TRIBAL', 'TRIPOD', 'TROPHY', 'TURNED', 'TWELVE', 'TWENTY', 'UNABLE',
  'UNIQUE', 'UNITED', 'UNLESS', 'UNLIKE', 'UPDATE', 'URGENT', 'USEFUL', 'VALLEY', 'VARIED', 'VENDOR',
  'VICTIM', 'VISION', 'VISUAL', 'VOLUME', 'WALKER', 'WEALTH', 'WEEKLY', 'WEIGHT', 'WINDOW', 'WINNER',
  'WINTER', 'WISDOM', 'WITHIN', 'WONDER', 'WORKER', 'WRITER', 'YELLOW',
];

// Merge embedded target lists into valid word sets so targets are always recognized
for (const w of WORDS_4) VALID_WORDS_4.add(w);
for (const w of WORDS_5) VALID_WORDS_5.add(w);
for (const w of WORDS_6) VALID_WORDS_6.add(w);

/**
 * Check if a word is in the recognized English dictionary for its length.
 */
export function isValidEnglishWord(word, length) {
  const upper = String(word || '').toUpperCase().trim();
  if (length === 4) return VALID_WORDS_4.has(upper);
  if (length === 5) return VALID_WORDS_5.has(upper);
  if (length === 6) return VALID_WORDS_6.has(upper);
  return false;
}

/**
 * Escape HTML special chars.
 */
function escapeHtml(text) {
  if (!text) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Clickable Telegram user link.
 */
function userLink(userId, name) {
  const safeName = escapeHtml(name || 'Player');
  if (!userId) return safeName;
  return `<a href="tg://user?id=${userId}">${safeName}</a>`;
}

/**
 * Standard Wordle Two-Pass Letter Feedback Evaluation.
 * 🟩 Exact Match (Correct letter & spot)
 * 🟨 Wrong Position (Letter in word, wrong spot)
 * 🟥 Absent (Letter not in word)
 */
export function evaluateWordleGuess(guessWord, targetWord) {
  const g = guessWord.toUpperCase().split('');
  const t = targetWord.toUpperCase().split('');
  const len = t.length;

  const result = new Array(len).fill('🟥'); // default Absent (Red)
  const targetUsed = new Array(len).fill(false);

  // Pass 1: Exact matches (Green)
  for (let i = 0; i < len; i++) {
    if (g[i] === t[i]) {
      result[i] = '🟩';
      targetUsed[i] = true;
    }
  }

  // Pass 2: Present in wrong position (Yellow)
  for (let i = 0; i < len; i++) {
    if (result[i] === '🟩') continue;
    for (let j = 0; j < len; j++) {
      if (!targetUsed[j] && g[i] === t[j]) {
        result[i] = '🟨';
        targetUsed[j] = true;
        break;
      }
    }
  }

  const tiles = result.join(' ');
  const formattedWord = g.join(' ');
  const rowDisplay = `${tiles}  ${formattedWord}`;

  return {
    result,
    tiles,
    formattedWord,
    rowDisplay,
  };
}

/**
 * Format active game board:
 *
 * {N}-letter mode
 * {guessCount}/30 guesses
 * {rows}
 */
function renderWordSeekBoard(session) {
  const header = `${session.length}-letter mode\n${session.guessCount}/30 guesses`;
  if (!session.history || session.history.length === 0) {
    return header;
  }

  const rows = session.history.map((h) => h.rowDisplay).join('\n');
  return `${header}\n${rows}`;
}

/**
 * Build Word Seek Leaderboard Card with Mode & Scope Filters.
 * Layout:
 * Format: wslb:<scope>:<mode>
 * <scope>: 'chat' | 'global'
 * <mode>: 'all' | '4' | '5' | '6'
 */
export async function renderWordSeekLeaderboard({ chatId = null, scope = 'chat', mode = 'all' } = {}) {
  const isChatScope = scope === 'chat' && chatId && chatId !== 'global';
  const effectiveChatId = isChatScope ? chatId : null;

  const rows = await getWordSeekLeaderboard({
    mode,
    chatId: effectiveChatId,
    limit: 10,
  });

  const scopeLabel = isChatScope ? 'This Chat' : 'Global';
  const modeLabel = mode === 'all' ? 'Overall' : `${mode} Letters`;

  // Row 1: Scope & Refresh
  const isThisChatActive = scope === 'chat';
  const isGlobalActive = scope === 'global';

  const keyboard = new InlineKeyboard()
    .text(isThisChatActive ? '• This Chat •' : 'This Chat', `wslb:chat:${mode}`)
    .text(isGlobalActive ? '• Global •' : 'Global', `wslb:global:${mode}`)
    .text('🔄 Refresh', `wslb:${scope}:${mode}`)
    .row();

  // Row 2: Modes (All, 4 Letters, 5 Letters, 6 Letters)
  const isAll = mode === 'all';
  const is4 = mode === '4';
  const is5 = mode === '5';
  const is6 = mode === '6';

  keyboard
    .text(isAll ? '• All •' : 'All', `wslb:${scope}:all`)
    .text(is4 ? '• 4 Letters •' : '4 Letters', `wslb:${scope}:4`)
    .text(is5 ? '• 5 Letters •' : '5 Letters', `wslb:${scope}:5`)
    .text(is6 ? '• 6 Letters •' : '6 Letters', `wslb:${scope}:6`);

  let contentBody = '';
  if (!rows || rows.length === 0) {
    contentBody = '<i>No scores recorded yet for this filter.</i>';
  } else {
    contentBody = rows
      .map((r, i) => {
        const name = r.full_name || (r.username ? `@${r.username}` : 'Player');
        const uLink = userLink(r.user_id, name);
        const pts = Number(r.points || 0).toLocaleString();
        const wins = Number(r.wins || 0);
        const winWord = wins === 1 ? 'win' : 'wins';
        return `${i + 1}. ${uLink} — ${pts} pts (${wins} ${winWord})`;
      })
      .join('\n');
  }

  const cardText = [
    '<b>WORD SEEK LEADERBOARD</b>',
    '─────────────────────────────',
    `<b>Filter:</b> ${scopeLabel} · ${modeLabel}`,
    '',
    contentBody,
    '',
    DEV_FOOTER,
  ].join('\n');

  return { text: cardText, keyboard };
}

/**
 * Start a new Word Seek game in a chat.
 */
export async function startWordSeekGame(ctx, length = 5) {
  const chatId = String(ctx.chat.id);

  if (activeWordGames.has(chatId)) {
    await ctx.reply('A Word Seek game is already active in this chat. Guess the word to finish it.', {
      reply_parameters: { message_id: ctx.message?.message_id },
    });
    return;
  }

  let pool = WORDS_5;
  if (length === 4) pool = WORDS_4;
  if (length === 6) pool = WORDS_6;

  const targetWord = pool[Math.floor(Math.random() * pool.length)];
  const starterId = ctx.from?.id || null;

  const session = {
    chatId,
    length,
    targetWord,
    starterId,
    guessCount: 0,
    history: [], // { guess, tilesRow, colorsRow, userId, playerName }
    guessedWords: new Set(),
    createdAt: Date.now(),
    idleTimer: null,
  };

  resetWordSeekIdleTimer(session);
  activeWordGames.set(chatId, session);

  // Exact Start Message format: Game started! Guess the {N}-letter word!
  await ctx.reply(`Game started! Guess the ${length}-letter word!`, {
    reply_parameters: { message_id: ctx.message?.message_id },
  });
}

/**
 * Handle incoming guess from text messages in groups/DMs.
 * Returns true if the message was consumed as a Word Seek guess.
 */
export async function handleWordSeekGuess(ctx) {
  const message = ctx.message;
  if (!message || !message.text) return false;
  if (message.from?.is_bot) return false;

  const chatId = String(message.chat.id);
  const session = activeWordGames.get(chatId);
  if (!session) return false;

  const rawText = message.text.trim();

  // 1. Must not be a command or contain spaces
  if (rawText.startsWith('/') || /\s/.test(rawText)) return false;

  // 2. Only consider clean single alphabetical words
  if (!/^[a-zA-Z]+$/.test(rawText)) return false;

  // 3. Strict Length Rule: If length !== session.length, silently ignore (do not spam)
  if (rawText.length !== session.length) return false;

  const guess = rawText.toUpperCase();

  if (!session.guessedWords) {
    session.guessedWords = new Set();
  }

  // 4. Duplicate Guess Check
  if (session.guessedWords.has(guess)) {
    await ctx.reply(`${rawText} has already been guessed in this round.`, {
      reply_parameters: { message_id: message.message_id },
    });
    return true;
  }

  // 5. Recognized English Dictionary Validation (matches length N, but not in dictionary)
  if (!isValidEnglishWord(guess, session.length)) {
    await ctx.reply(`${rawText} is not a valid ${session.length}-letter word.`, {
      reply_parameters: { message_id: message.message_id },
    });
    return true;
  }

  // Record valid new guess & refresh idle timer
  resetWordSeekIdleTimer(session);
  session.guessedWords.add(guess);
  session.guessCount++;

  const evalResult = evaluateWordleGuess(guess, session.targetWord);
  const playerName = message.from?.first_name || message.from?.username || 'Player';
  const fullName = [message.from?.first_name, message.from?.last_name].filter(Boolean).join(' ') || playerName;
  const username = message.from?.username || '';
  const userId = message.from?.id;

  session.history.push({
    guess,
    result: evalResult.result,
    tiles: evalResult.tiles,
    rowDisplay: evalResult.rowDisplay,
    userId,
    playerName,
  });

  // 1. Win Condition
  if (guess === session.targetWord) {
    if (session.idleTimer) clearTimeout(session.idleTimer);
    activeWordGames.delete(chatId);

    // Bot Telegram Reaction on the winning message
    try {
      await ctx.react('🎉').catch(() => {});
    } catch {}

    // Dynamic scoring: 30 - session.history.length + 1 (e.g. 1st guess = 30 pts, 5th guess = 26 pts)
    const pointsWon = Math.max(1, 30 - session.history.length + 1);
    const bitsReward = pointsWon * 2;

    // Persist stats and reward bits atomically (passing session.length as mode)
    await recordWordSeekWinAtomic({
      userId,
      chatId,
      username,
      fullName,
      points: pointsWon,
      bits: bitsReward,
      mode: session.length,
    });

    const winCard = [
      'Congrats! You guessed it correctly.',
      `Correct Word: ${session.targetWord.toLowerCase()}`,
      `Added ${pointsWon} to the leaderboard (+${bitsReward} ⌬ Bits).`,
      `Start with /new${session.length}`,
    ].join('\n');

    await ctx.reply(winCard, {
      parse_mode: 'HTML',
      reply_parameters: { message_id: message.message_id },
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
    return true;
  }

  // 2. Loss Condition (Reached 30 guesses)
  if (session.guessCount >= 30) {
    if (session.idleTimer) clearTimeout(session.idleTimer);
    activeWordGames.delete(chatId);

    const lossCard = [
      'Game over! 30/30 guesses reached.',
      `Correct Word: ${session.targetWord.toLowerCase()}`,
      `Start with /new${session.length}`,
    ].join('\n');

    await ctx.reply(lossCard, {
      parse_mode: 'HTML',
      reply_parameters: { message_id: message.message_id },
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
    return true;
  }

  // 3. In-Progress Guess: Send Live Board with Letter Tiles
  const boardText = renderWordSeekBoard(session);

  await ctx.reply(boardText, {
    reply_parameters: { message_id: message.message_id },
  });

  return true;
}

/**
 * Check whether a user is authorized to end a Word Seek game:
 * 1. Group administrator / creator
 * 2. Game session starter (host)
 * 3. Bot owner (ashenliving / OWNER_ID)
 */
async function canEndWordSeek(ctx, session) {
  const userId = ctx.from?.id;
  const username = (ctx.from?.username || '').toLowerCase();
  const ownerId = Number(process.env.OWNER_ID) || null;

  // 1. Bot owner
  if (username === 'ashenliving' || (ownerId && userId === ownerId)) {
    return true;
  }

  // 2. Game starter / host
  if (session.starterId && userId === session.starterId) {
    return true;
  }

  // 3. In private chats, the player can end their own game
  if (ctx.chat?.type === 'private') {
    return true;
  }

  // 4. Group administrator / creator check
  try {
    const member = await ctx.getChatMember(userId);
    return member.status === 'creator' || member.status === 'administrator';
  } catch (err) {
    return false;
  }
}

/**
 * End an ongoing Word Seek game.
 */
export async function endWordSeekGame(ctx) {
  const chatId = String(ctx.chat.id);
  const session = activeWordGames.get(chatId);

  if (!session) {
    await ctx.reply('No active Word Seek game in this chat.', {
      reply_parameters: { message_id: ctx.message?.message_id },
    });
    return;
  }

  const allowed = await canEndWordSeek(ctx, session);
  if (!allowed) {
    await ctx.reply('Only admins or the game host can end the match.', {
      reply_parameters: { message_id: ctx.message?.message_id },
    });
    return;
  }

  const correctWord = session.targetWord;
  if (session.idleTimer) clearTimeout(session.idleTimer);
  activeWordGames.delete(chatId);

  await ctx.reply(`Game ended. The correct word was: <b>${escapeHtml(correctWord)}</b>.`, {
    parse_mode: 'HTML',
    reply_parameters: { message_id: ctx.message?.message_id },
  });
}

// ----------------- Command & Callback Handlers -----------------

wordSeekComposer.command(['endwordseek', 'endws', 'stopws'], async (ctx) => {
  await endWordSeekGame(ctx);
});

wordSeekComposer.command('new4', async (ctx) => {
  await startWordSeekGame(ctx, 4);
});

wordSeekComposer.command('new5', async (ctx) => {
  await startWordSeekGame(ctx, 5);
});

wordSeekComposer.command('new6', async (ctx) => {
  await startWordSeekGame(ctx, 6);
});

wordSeekComposer.command(['seeklb', 'wsboard'], async (ctx) => {
  const chatId = ctx.chat?.id ? String(ctx.chat.id) : null;
  const isPrivate = ctx.chat?.type === 'private';
  const defaultScope = isPrivate ? 'global' : 'chat';

  const { text, keyboard } = await renderWordSeekLeaderboard({
    chatId,
    scope: defaultScope,
    mode: 'all',
  });

  await ctx.reply(text, {
    reply_markup: keyboard,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    disable_web_page_preview: true,
  });
});

// Interactive Leaderboard Mode & Scope Filter Toggle (wslb:<scope>:<mode>)
wordSeekComposer.callbackQuery(/^wslb:(chat|global):(all|4|5|6)$/, async (ctx) => {
  const scope = ctx.match[1];
  const mode = ctx.match[2];
  const chatId = ctx.chat?.id ? String(ctx.chat.id) : null;

  await ctx.answerCallbackQuery().catch(() => {});

  const { text, keyboard } = await renderWordSeekLeaderboard({
    chatId,
    scope,
    mode,
  });

  try {
    await ctx.editMessageText(text, {
      reply_markup: keyboard,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_web_page_preview: true,
    });
  } catch (err) {
    if (!err.message?.includes('message is not modified')) {
      console.error('Failed to update Word Seek leaderboard view:', err.message);
    }
  }
});

// Intercept Word Seek text guesses before conversational AI or Quiet Mode filters
wordSeekComposer.on('message:text', async (ctx, next) => {
  const consumed = await handleWordSeekGuess(ctx);
  if (consumed) return;
  return next();
});

