import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Common 3-letter words + 7–12 letter words to complement dictionary.json (which covers 4–6 letters).
const EXTRA_WORDS = [
  // Common 3-letter words
  'ace','act','add','age','ago','aid','aim','air','ale','all','and','ant','any','ape','apt','arc','are','ark','arm','art','ash','ask','ate','awe',
  'bad','bag','ban','bar','bat','bay','bed','bee','beg','bet','bid','big','bin','bit','boa','bog','boo','bow','box','boy','bud','bug','bun','bus','but','buy',
  'cab','cad','can','cap','car','cat','cob','cod','cog','con','cop','cot','cow','coy','cry','cub','cud','cue','cup','cur','cut',
  'dab','dad','dam','day','den','dew','did','die','dig','dim','din','dip','doe','dog','don','dot','dry','dub','dud','due','dug','duo','dye',
  'ear','eat','ebb','eel','egg','ego','elf','elk','elm','emu','end','eon','era','ere','err','eve','ewe','eye',
  'fad','fan','far','fat','fed','fee','fen','few','fib','fig','fin','fir','fit','fix','flu','fly','fob','foe','fog','for','fox','fry','fun','fur',
  'gag','gap','gas','gay','gel','gem','get','gig','gin','gnu','gob','god','got','gum','gun','gut','guy','gym',
  'had','hag','ham','has','hat','hay','hem','hen','her','hew','hex','hey','hid','him','hip','his','hit','hob','hod','hoe','hog','hop','hot','how','hub','hue','hug','hum','hut',
  'ice','icy','ilk','ill','imp','ink','inn','ion','ire','irk','its','ivy',
  'jab','jag','jam','jar','jaw','jay','jet','jig','job','jog','jot','joy','jug','jut',
  'keg','ken','key','kid','kin','kit',
  'lab','lac','lad','lag','lap','law','lax','lay','lea','led','leg','let','lid','lie','lip','lit','lob','log','lop','lot','low','lug','lye',
  'mad','man','map','mar','mat','maw','may','men','met','mid','mix','mob','mod','mom','moo','mop','mow','mud','mug','mum',
  'nab','nag','nap','nay','net','new','nib','nil','nip','nit','nod','nor','not','now','nub','nun','nut',
  'oak','oar','oat','odd','ode','off','oft','ohm','oil','old','one','opt','orb','ore','our','out','ova','owe','owl','own',
  'pad','pal','pan','pap','par','pat','paw','pay','pea','peg','pen','pep','per','pet','pew','pie','pig','pin','pip','pit','ply','pod','pop','pot','pow','pro','pry','pub','pug','pun','pup','pus','put',
  'rad','rag','ram','ran','rap','rat','raw','ray','red','ref','rib','rid','rig','rim','rip','rob','rod','roe','rot','row','rub','rug','rum','run','rut','rye',
  'sad','sag','sap','sat','saw','say','sea','see','set','sew','she','shy','sin','sip','sir','sis','sit','six','ski','sky','sly','sob','sod','son','sop','sot','sow','soy','spa','spy','sty','sub','sue','sum','sun','sup',
  'tab','tad','tag','tan','tap','tar','tat','tax','tea','tee','ten','the','thy','tic','tie','tin','tip','toe','tog','ton','too','top','tot','tow','toy','try','tub','tug','tun','two',
  'urn','use',
  'van','vat','vet','vex','via','vie','vim','vow',
  'wad','wag','wan','war','was','wax','way','web','wed','wee','wet','who','why','wig','win','wit','woe','wok','won','woo','wow','wry',
  'yak','yam','yap','yaw','yea','yes','yet','yew','yin','yip','yon','you','yow',
  'zap','zed','zen','zig','zip','zoo',

  // Common 7–12 letter words
  'ability','absence','account','achieve','acquire','actions','address','advance','against','airline','airport','already','ancient','animals','another','answers','anxiety','anybody','anymore','appears','applied','arrange','arrival','article','artists','assault','assumed','assured','attempt','attract','auction','average','awesome',
  'balance','balloon','banking','barrier','battery','bearing','beating','because','becomes','bedroom','believe','beneath','benefit','besides','between','billion','binding','biology','blanket','blossom','booking','bottles','bracket','breadth','breathe','bridges','briefly','brought','brother','browser','builder','burning',
  'cabinet','caliber','calling','capable','capital','captain','capture','careful','carrier','catalog','causing','ceiling','central','century','certain','chamber','channel','chapter','charity','charter','cheaper','checked','chicken','chronic','circuit','citizen','classic','clearly','climate','closest','closing','clothes','cluster','coastal','collect','college','combine','comfort','command','comment','company','compare','compete','compile','complex','concept','concern','concert','conduct','confirm','connect','consent','consist','contact','contain','content','contest','context','control','convert','correct','council','counter','country','coupled','courage','courses','covered','creates','creator','cricket','crimson','crowded','crucial','crystal','culture','curious','current','cushion','customs','cutting',
  'dancing','dealers','dealing','decades','decided','decline','default','defense','deficit','deliver','density','depends','deposit','derived','desktop','despite','destroy','details','develop','devoted','diagram','diamond','digital','dilemma','dining','diploma','directs','discuss','disease','display','dispute','distant','diverse','divided','doctors','domains','doubles','drawing','dressed','drivers','driving','durable','dynamic',
  'earlier','earning','eastern','economy','edition','editing','edition','editors','effects','efforts','elected','elegant','element','elevate','embrace','emerald','emotion','empathy','emperor','enabled','endless','enforce','engaged','engines','enhance','enjoyed','enormous','enquiry','ensures','entered','entries','episode','equally','erosion','essence','eternal','evening','evident','exactly','examine','example','excited','exclude','execute','exhaust','exhibit','existed','expand','expects','expense','experts','explain','explore','express','extends','extract','extreme',
  'factory','faculty','failing','failure','fairness','fantasy','farmers','farming','fashion','fastest','fathers','feature','federal','feeding','feeling','fiction','fifteen','fighter','figures','filling','filters','finally','finance','finding','fingers','fishing','fitness','fitting','fixture','flights','flowers','focused','folding','follows','footage','foreign','forever','forgive','formats','forming','formula','fortune','forward','founder','framing','freedom','freight','friends','funding','funeral','further',
  'gallery','garbage','garment','gateway','general','generic','genetic','genuine','gesture','getting','glacier','glimpse','glucose','goodbye','grammar','grandma','granted','graphic','gravity','greater','greatly','grocery','grounds','growing','guarded',
  'habitat','hallway','handled','handler','happens','happily','harbors','harmony','harvest','headers','heading','healthy','hearing','heavily','heights','helpful','helping','herself','highway','himself','history','holding','holiday','honesty','horizon','hosting','housing','however','hundred','hunting','husband',
  'illness','imagine','imaging','impacts','implies','imposed','improve','include','indexes','indians','induced','initial','inquiry','insight','inspire','install','instant','instead','intense','interim','involve','islands','isolate','issuing',
  'journey','joyfully','justice','justify',
  'keeping','kitchen','knowing',
  'landing','lantern','largely','lasting','lateral','laughing','leading','learned','leather','leaving','lecture','legends','leisure','lending','lengths','lessons','letters','liberty','library','license','lighter','limited','linking','literal','loading','locally','located','locking','logical','longest','looking','lovable','loyalty',
  'machine','magical','magnets','mailing','managed','manager','mandate','mansion','margins','markers','markets','marking','married','massive','masters','matched','matches','matters','maximum','meaning','measure','medical','meeting','melody','members','mention','mercury','message','methods','midday','million','mineral','minimal','minimum','minutes','miracle','missing','mission','mistake','mixture','mobiles','modern','modular','monitor','monthly','morning','mothers','mounted','muscles','musical','mystery',
  'natural','nearest','neither','nervous','network','neutral','nightly','nominee','notable','nothing','notices','novelty','nowhere','nuclear','numbers','numeric','nurture',
  'objects','observe','obvious','offense','offered','officer','offline','opening','operate','opinion','optimal','options','orbital','ordered','organic','origins','outdoor','outline','outlook','outputs','outside','overall','overlap','oversee',
  'package','painted','painter','palaces','parking','partial','parties','partner','passage','passing','passion','passive','patient','pattern','payable','payment','penalty','pending','percent','perfect','perform','perhaps','periods','permits','persist','persons','phoenix','phrases','picture','pioneer','pitcher','placing','planned','planner','plastic','players','playing','pleased','pleasure','pointer','popular','portion','possess','posters','pottery','poverty','powered','premier','premium','prepare','present','pressed','prevail','prevent','primary','printer','privacy','private','problem','proceed','process','produce','product','profile','program','project','promise','promote','protect','protein','protest','provide','publish','purpose','pushing',
  'qualify','quality','quantum','quarter','queries','quickest','quickly','quieter','quietly',
  'radical','railway','rainbow','raising','randoms','ranking','rapidly','reached','readers','reading','reality','realize','reasons','receipt','receive','recipes','records','recover','reduced','reflect','refresh','refusal','regular','related','release','remains','remarks','removal','removed','renewal','replied','reports','request','require','reserve','resolve','respect','respond','restore','results','retired','returns','revenue','reverse','reviews','revised','rewards','rhythm','roadway','rolling','romance','rooftop','roughly','routing','running','rural',
  'sailing','samples','savings','scandal','scanner','scholar','schools','science','scratch','screens','scripts','seasons','seconds','section','secrets','sectors','seeking','segment','seizing','selected','sellers','selling','sending','seniors','sensors','serious','servant','service','serving','session','setting','settled','several','shadows','shallow','shaping','sharing','shelter','shifted','shining','shipped','shortly','showing','silence','silicon','similar','simpler','singing','sitting','skilled','smaller','smiling','smoking','society','soldier','solving','someone','sources','speaker','special','species','spinner','spirits','sponsor','spotted','spreads','springs','squeeze','stadium','staging','started','starter','stating','station','statues','staying','steward','storage','stories','strange','streams','streets','stretch','strikes','strings','student','studies','subject','sublime','success','suggest','summary','sunrise','support','suppose','supreme','surface','surgery','surplus','survive','suspect','sustain','sweater','symbols','systems',
  'tactics','talking','targets','teacher','teaches','telling','tenders','tension','terrace','testing','texture','theater','therapy','thereby','thermal','thought','threads','through','tickets','tighten','timeless','timeline','tonight','tooltip','totally','touched','touring','tourism','towards','tracker','trading','traffic','trained','trainer','transit','treated','trouble','trusted','turning','typical',
  'unaware','unclear','undergo','uniform','unknown','unusual','updates','upgrade','upwards','urgency','utility','utilize',
  'vacancy','vaccine','valleys','variety','various','vehicle','venture','version','veteran','vibrant','victory','viewing','village','vintage','violent','virtual','viruses','visible','visions','visitor','vitamin','volcano','volumes',
  'waiting','walking','wanting','warming','warning','warrant','washing','watcher','weather','website','wedding','weekend','welcome','welfare','western','whereas','whether','willing','windows','winners','winning','wishes','without','witness','wonders','working','worried','worship','wrinkle','writing','written',
  'younger','yourself',

  // High-value 8–12 letter words
  'abstract','academic','accident','accurate','achieved','activity','actually','addition','adequate','adjusted','advanced','advocate','affected','affordable','agreement','algorithm','allocate','allowance','although','aluminum','analysis','anchored','announce','anywhere','apparent','approach','approval','archived','argument','arranged','artistic','assembly','assigned','assisted','assuming','atlantic','attached','attained','attitude','audience','auditing','authentic','authored','automate','autonomy','available','awareness',
  'backbone','balanced','bathroom','becoming','behavior','believed','belonging','benchmark','birthday','blessing','bookmark','boundary','brilliant','broadway','building','business',
  'calendar','campaign','capacity','carriage','category','celebrate','centered','ceremony','chairman','challenge','champion','changing','chapters','character','chemical','children','choosing','circular','citation','civilian','claiming','clarinet','clarity','climbing','clinical','clothing','coaching','collapse','colorful','combined','comeback','comforts','commerce','committing','commoner','commonly','communal','compared','competed','complete','composed','compound','computer','concepts','conclude','concrete','conflict','confused','connected','consider','constant','consumer','contains','continue','contract','contrast','convince','corridor','coverage','creating','creation','creative','credible','criminal','critical','crossing','cultural','currency','customer',
  'database','daughter','deadline','debugger','December','decision','declared','decrease','dedicated','defeated','defender','definite','delegate','delicate','delivery','demanded','democracy','describe','designed','designer','detailed','detected','developer','diagonal','dialogue','diameter','dictated','different','difficulty','dinosaur','directed','direction','directly','director','disabled','disagree','disaster','discount','discover','discrete','disorder','dispatch','disposal','distance','distinct','district','dividend','division','doctrine','document','domestic','dominant','donating','download','dramatic','dropdown','duration','dynamics',
  'earnings','ecological','economic','education','effective','efficient','election','electric','electronic','elements','elevator','eligible','emission','emotions','emphasis','employed','employee','empower','enabling','encoding','enduring','engineer','enormous','ensemble','entering','entirely','entrance','envelope','equality','equation','equipped','estimate','ethernet','evaluate','eventual','everyday','everyone','evidence','examples','exchange','exciting','excluded','exercise','existing','expanded','expected','explicit','explorer','exporting','extended','external',
  'facility','familiar','favorite','featured','February','feedback','festival','filename','filtered','finalize','financial','finished','firewall','firmware','floating','follower','football','forecast','foremost','formerly','fountain','fraction','fragment','framework','frontend','function','furthermore',
  'gatherer','generate','generous','geometry','glancing','glossary','goodness','graduate','graphics','grateful','greatest','grounded','grouping','guidance',
  'handbook','handling','hardware','harmonic','headline','heritage','historic','homeland','homepage','hospital','humanity','humidity','hundreds','hydrogen',
  'identify','identity','illusion','imagined','imminent','imperial','implicit','imported','improved','incident','included','incoming','increase','indicate','indirect','industry','infinite','informal','informed','inherent','initials','injustice','innocent','inserted','insights','inspired','instance','instinct','integral','interact','interest','interior','internal','internet','interval','intimate','invented','investor','isolated','iteration',
  'keyboard','kindness','knowledge',
  'landform','landmark','language','launched','launcher','learning','lifetime','lighting','likeness','limiting','listener','literary','location','logic',
  'magazine','magnetic','maintain','majority','managing','manifest','marginal','markdown','marriage','matching','material','maximize','measured','mechanic','medicine','memories','membrane','merchant','metadata','midnight','military','minimize','minister','minority','mobility','modeling','moderate','modified','moisture','molecule','momentum','monetary','monument','moreover','mortgage','mountain','movement','multiple','mutation',
  'narrative','national','navigate','negative','neighbor','northern','notebook','November','numerous',
  'objective','observer','obstacle','obtained','occasion','occupied','occurred','offering','official','operator','opponent','opposite','optional','ordering','ordinary','organism','organize','original','ornament','outcome','outlined','overhead','overlook','overview',
  'painting','parallel','parental','particle','password','patience','peaceful','perceived','periodic','personal','persuade','physical','pipeline','planning','platform','pleasant','pleasing','pointing','polished','politics','portrait','position','positive','possible','possibly','postpone','powerful','practice','precious','prepared','presence','preserve','pressing','pressure','previous','printing','priority','probable','probably','proceeds','produced','producer','progress','projects','promised','properly','property','proposal','proposed','prospect','protocol','provider','province','publicly','purchase','pursuing',
  'qualities','quantity','quarterly','question','quotient',
  'rainfall','rational','reaction','readable','recently','received','recovery','redirect','reducing','referral','referred','regional','register','regulate','rejected','relation','relative','released','relevant','reliable','reliance','relieved','religion','remember','reminder','rendered','repeated','replaced','reporter','required','research','reserved','resident','resigned','resource','response','restored','restrict','resulting','returned','revealed','reversal','reviewed','revision','romantic','rotation',
  'sanction','sandwich','saturday','scenario','schedule','scientific','scramble','seasonal','security','segments','selected','selector','sentence','separate','sequence','settings','severity','shipping','shopping','shortcut','shoulder','showcase','sickness','sideways','signal','signature','silently','simplicity','singular','skeleton','slightly','snapshot','software','solitary','solution','somebody','somehow','somewhat','southern','speakers','specific','spectrum','spending','standard','standing','starting','stations','strategy','strength','strictly','struggle','stunning','sublevel','submitted','suddenly','suitable','superior','supplied','supposed','surprise','surround','survival','switched','symbolic','symmetry','syndrome','synthesis',
  'tangible','teaching','teamwork','template','temporal','tendency','terminal','terrific','textbook','thankful','thinking','thorough','thousand','throwing','Thursday','timeline','together','tomorrow','tonight','touching','tracking','transfer','transmit','treasure','triangle','tropical','tutorial','twilight',
  'ultimate','umbrella','uncommon','underlay','undertake','universe','unlocked','unsigned','upcoming','updating','upgraded','username',
  'validate','validity','valuable','variable','variance','velocity','vertical','vibrancy','viewpoint','violated','volatile','volcanic',
  'wanderer','warranty','watchdog','watering','weakness','weighted','whatever','whenever','wherever','wildlife','wireless','withhold','wonderful','workshop','worldwide','wrapping','wrestling',
];

function loadSpellingBeeDictionary() {
  const dict = new Set();

  // 1. Load existing 52,981-word local dictionary (4, 5, 6 letters)
  try {
    const dictPath = path.join(__dirname, 'dictionary.json');
    const raw = JSON.parse(fs.readFileSync(dictPath, 'utf8'));
    for (const bucket of [raw.words4, raw.words5, raw.words6]) {
      if (!Array.isArray(bucket)) continue;
      for (const w of bucket) {
        const clean = String(w || '').trim().toLowerCase();
        if (clean.length >= 3 && clean.length <= 12 && /^[a-z]+$/.test(clean)) {
          dict.add(clean);
        }
      }
    }
  } catch (err) {
    console.error('[SpellingBee] Failed to load dictionary.json:', err.message);
  }

  // 2. Supplement with 3-letter & 7–12-letter English words
  for (const w of EXTRA_WORDS) {
    const clean = String(w || '').trim().toLowerCase();
    if (clean.length >= 3 && clean.length <= 12 && /^[a-z]+$/.test(clean)) {
      dict.add(clean);
    }
  }

  return dict;
}

export const SPELLING_BEE_DICT = loadSpellingBeeDictionary();
export const SPELLING_BEE_WORDS = Array.from(SPELLING_BEE_DICT);
