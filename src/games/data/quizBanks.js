// Standalone curated quiz question banks (used directly or as reliable fallbacks).

export const FLAG_BANK = [
  { country: 'Japan', emoji: '🇯🇵', capital: 'Tokyo', distractors: ['South Korea', 'China', 'Singapore'] },
  { country: 'Canada', emoji: '🇨🇦', capital: 'Ottawa', distractors: ['United States', 'Australia', 'New Zealand'] },
  { country: 'Brazil', emoji: '🇧🇷', capital: 'Brasília', distractors: ['Argentina', 'Colombia', 'Portugal'] },
  { country: 'Germany', emoji: '🇩🇪', capital: 'Berlin', distractors: ['Belgium', 'Austria', 'Netherlands'] },
  { country: 'India', emoji: '🇮🇳', capital: 'New Delhi', distractors: ['Pakistan', 'Bangladesh', 'Nepal'] },
  { country: 'France', emoji: '🇫🇷', capital: 'Paris', distractors: ['Italy', 'Spain', 'Switzerland'] },
  { country: 'Egypt', emoji: '🇪🇬', capital: 'Cairo', distractors: ['Morocco', 'Saudi Arabia', 'Jordan'] },
  { country: 'South Africa', emoji: '🇿🇦', capital: 'Pretoria', distractors: ['Kenya', 'Nigeria', 'Ghana'] },
  { country: 'Argentina', emoji: '🇦🇷', capital: 'Buenos Aires', distractors: ['Uruguay', 'Chile', 'Brazil'] },
  { country: 'Norway', emoji: '🇳🇴', capital: 'Oslo', distractors: ['Sweden', 'Denmark', 'Finland'] },
  { country: 'Greece', emoji: '🇬🇷', capital: 'Athens', distractors: ['Cyprus', 'Turkey', 'Italy'] },
  { country: 'South Korea', emoji: '🇰🇷', capital: 'Seoul', distractors: ['Japan', 'Taiwan', 'Thailand'] },
  { country: 'Mexico', emoji: '🇲🇽', capital: 'Mexico City', distractors: ['Spain', 'Peru', 'Guatemala'] },
  { country: 'Australia', emoji: '🇦🇺', capital: 'Canberra', distractors: ['New Zealand', 'United Kingdom', 'Fiji'] },
  { country: 'Italy', emoji: '🇮🇹', capital: 'Rome', distractors: ['Ireland', 'Hungary', 'Mexico'] },
  { country: 'Sweden', emoji: '🇸🇪', capital: 'Stockholm', distractors: ['Norway', 'Finland', 'Iceland'] },
  { country: 'Spain', emoji: '🇪🇸', capital: 'Madrid', distractors: ['Portugal', 'Andorra', 'Italy'] },
  { country: 'Portugal', emoji: '🇵🇹', capital: 'Lisbon', distractors: ['Spain', 'Brazil', 'Morocco'] },
  { country: 'Switzerland', emoji: '🇨🇭', capital: 'Bern', distractors: ['Austria', 'Denmark', 'Poland'] },
  { country: 'Turkey', emoji: '🇹🇷', capital: 'Ankara', distractors: ['Tunisia', 'Pakistan', 'Greece'] },
  { country: 'Nigeria', emoji: '🇳🇬', capital: 'Abuja', distractors: ['Ghana', 'Kenya', 'Senegal'] },
  { country: 'Thailand', emoji: '🇹🇭', capital: 'Bangkok', distractors: ['Vietnam', 'Malaysia', 'Cambodia'] },
  { country: 'Vietnam', emoji: '🇻🇳', capital: 'Hanoi', distractors: ['China', 'Thailand', 'Laos'] },
  { country: 'Ireland', emoji: '🇮🇪', capital: 'Dublin', distractors: ['Italy', 'Ivory Coast', 'Scotland'] },
  { country: 'Netherlands', emoji: '🇳🇱', capital: 'Amsterdam', distractors: ['Luxembourg', 'Russia', 'France'] },
];

export const GEOGRAPHY_BANK = [
  {
    question: 'What is the longest river in the world by most measurements?',
    options: ['Nile', 'Amazon', 'Yangtze', 'Mississippi'],
    correctIndex: 0,
    explanation: 'The Nile flows roughly 6,650 km north through northeastern Africa to the Mediterranean Sea.',
  },
  {
    question: 'Which continent has the largest number of sovereign countries?',
    options: ['Africa', 'Europe', 'Asia', 'South America'],
    correctIndex: 0,
    explanation: 'Africa has 54 recognized sovereign countries, more than any other continent.',
  },
  {
    question: 'What is the capital city of Australia?',
    options: ['Canberra', 'Sydney', 'Melbourne', 'Perth'],
    correctIndex: 0,
    explanation: 'Canberra was chosen as a compromise capital between Sydney and Melbourne in 1908.',
  },
  {
    question: 'Which mountain range separates Europe from Asia?',
    options: ['Ural Mountains', 'Alps', 'Andes', 'Carpathians'],
    correctIndex: 0,
    explanation: 'The Ural Mountains run roughly north-to-south through western Russia.',
  },
  {
    question: 'Which desert is the largest hot desert in the world?',
    options: ['Sahara', 'Gobi', 'Kalahari', 'Arabian'],
    correctIndex: 0,
    explanation: 'The Sahara spans about 9.2 million square kilometers across North Africa.',
  },
  {
    question: 'What is the deepest known point in Earth’s oceans?',
    options: ['Challenger Deep', 'Tonga Trench', 'Puerto Rico Trench', 'Java Trench'],
    correctIndex: 0,
    explanation: 'Challenger Deep in the Mariana Trench reaches nearly 10,984 meters deep.',
  },
  {
    question: 'Which country has the most time zones (including territories)?',
    options: ['France', 'Russia', 'United States', 'United Kingdom'],
    correctIndex: 0,
    explanation: 'Because of its overseas territories, France spans 12 time zones.',
  },
  {
    question: 'What is the smallest independent country in the world by area?',
    options: ['Vatican City', 'Monaco', 'Nauru', 'San Marino'],
    correctIndex: 0,
    explanation: 'Vatican City covers just 0.49 square kilometers inside Rome, Italy.',
  },
  {
    question: 'Which river flows through the city of Budapest?',
    options: ['Danube', 'Rhine', 'Seine', 'Thames'],
    correctIndex: 0,
    explanation: 'The Danube divides the historic Buda and Pest sides of Budapest.',
  },
  {
    question: 'Which strait separates Europe from Africa at its narrowest point?',
    options: ['Strait of Gibraltar', 'Bosphorus Strait', 'Strait of Hormuz', 'Strait of Dover'],
    correctIndex: 0,
    explanation: 'The Strait of Gibraltar is only about 14 km wide between Spain and Morocco.',
  },
  {
    question: 'What is the capital of Canada?',
    options: ['Ottawa', 'Toronto', 'Vancouver', 'Montreal'],
    correctIndex: 0,
    explanation: 'Ottawa sits in Ontario along the Ottawa River, bordering Quebec.',
  },
  {
    question: 'Which landlocked country lies between India and China in the Himalayas?',
    options: ['Nepal', 'Laos', 'Mongolia', 'Kazakhstan'],
    correctIndex: 0,
    explanation: 'Nepal is home to Mount Everest along its northern border with China.',
  },
];

export const SCIENCE_BANK = [
  {
    question: 'What is the chemical symbol for Tungsten?',
    options: ['W', 'Tu', 'Tg', 'Tn'],
    correctIndex: 0,
    explanation: 'W comes from wolfram, Tungsten’s alternate name derived from wolframite ore.',
  },
  {
    question: 'Which planet has the shortest day (fastest rotation) in our Solar System?',
    options: ['Jupiter', 'Mercury', 'Saturn', 'Mars'],
    correctIndex: 0,
    explanation: 'Jupiter rotates once in under 10 hours despite being the largest planet.',
  },
  {
    question: 'What is the approximate speed of light in a vacuum?',
    options: ['300,000 km/s', '150,000 km/s', '30,000 km/s', '1,000,000 km/s'],
    correctIndex: 0,
    explanation: 'Light travels at 299,792 km per second in a vacuum.',
  },
  {
    question: 'Which subatomic particle carries a negative electric charge?',
    options: ['Electron', 'Proton', 'Neutron', 'Positron'],
    correctIndex: 0,
    explanation: 'Electrons orbit the nucleus and carry a charge of -1.',
  },
  {
    question: 'What is the pH value of pure water at 25°C?',
    options: ['7', '5', '9', '1'],
    correctIndex: 0,
    explanation: 'A pH of 7 is neutral — neither acidic nor basic.',
  },
  {
    question: 'Which element has the atomic number 6?',
    options: ['Carbon', 'Oxygen', 'Nitrogen', 'Boron'],
    correctIndex: 0,
    explanation: 'Carbon has 6 protons and forms the backbone of all organic chemistry.',
  },
  {
    question: 'Which law states that force equals mass times acceleration?',
    options: ['Newton’s Second Law', 'Ohm’s Law', 'Boyle’s Law', 'Hooke’s Law'],
    correctIndex: 0,
    explanation: 'F = ma is the cornerstone of classical mechanics.',
  },
  {
    question: 'What metal is liquid at standard room temperature?',
    options: ['Mercury', 'Gallium', 'Sodium', 'Lead'],
    correctIndex: 0,
    explanation: 'Mercury remains liquid down to -38.8°C.',
  },
  {
    question: 'What unit is used to measure electrical resistance?',
    options: ['Ohm', 'Watt', 'Volt', 'Ampere'],
    correctIndex: 0,
    explanation: 'Resistance is measured in Ohms (Ω), named after Georg Simon Ohm.',
  },
  {
    question: 'Which gas makes up roughly 78% of Earth’s atmosphere?',
    options: ['Nitrogen', 'Oxygen', 'Carbon dioxide', 'Argon'],
    correctIndex: 0,
    explanation: 'Earth’s dry air is ~78% nitrogen and ~21% oxygen.',
  },
];

export const NATURE_BANK = [
  {
    question: 'What is the largest living land animal on Earth?',
    options: ['African Bush Elephant', 'White Rhinoceros', 'Hippopotamus', 'Giraffe'],
    correctIndex: 0,
    explanation: 'Adult African bush elephants can weigh over 6,000 kg.',
  },
  {
    question: 'Which pigment gives plants their green color and absorbs sunlight?',
    options: ['Chlorophyll', 'Carotene', 'Melanin', 'Hemoglobin'],
    correctIndex: 0,
    explanation: 'Chlorophyll absorbs blue and red light and reflects green.',
  },
  {
    question: 'What is a group of crows commonly called?',
    options: ['A murder', 'A pack', 'A school', 'A gaggle'],
    correctIndex: 0,
    explanation: 'Traditional collective nouns dub a flock of crows a murder.',
  },
  {
    question: 'Which bird is capable of flying backward?',
    options: ['Hummingbird', 'Albatross', 'Falcon', 'Penguin'],
    correctIndex: 0,
    explanation: 'Hummingbirds rotate their wings in a figure-eight to hover and fly backward.',
  },
  {
    question: 'Which rainforest produces the largest share of terrestrial biodiversity?',
    options: ['Amazon Rainforest', 'Congo Basin', 'Daintree', 'Taiga'],
    correctIndex: 0,
    explanation: 'The Amazon harbors roughly 10% of all known species on Earth.',
  },
  {
    question: 'What type of cloud is most associated with thunderstorms?',
    options: ['Cumulonimbus', 'Cirrus', 'Stratus', 'Altostratus'],
    correctIndex: 0,
    explanation: 'Cumulonimbus clouds tower vertically and generate lightning and heavy rain.',
  },
  {
    question: 'Which marine mammal is known for having the longest migration?',
    options: ['Gray Whale', 'Bottle-nose Dolphin', 'Manatee', 'Sea Otter'],
    correctIndex: 0,
    explanation: 'Gray whales migrate up to 20,000 km round-trip each year.',
  },
  {
    question: 'How many hearts does an octopus have?',
    options: ['Three', 'One', 'Two', 'Four'],
    correctIndex: 0,
    explanation: 'Two branchial hearts pump blood to the gills, and one systemic heart pumps to the body.',
  },
  {
    question: 'What tree produces acorns?',
    options: ['Oak', 'Maple', 'Pine', 'Birch'],
    correctIndex: 0,
    explanation: 'Acorns are the nut fruits of oak trees (genus Quercus).',
  },
  {
    question: 'What is the fastest land animal in short sprints?',
    options: ['Cheetah', 'Pronghorn', 'Lion', 'Greyhound'],
    correctIndex: 0,
    explanation: 'Cheetahs can reach speeds around 100–112 km/h in brief bursts.',
  },
];

export const MICROBIOLOGY_BANK = [
  {
    question: 'What is the primary mechanism of action of penicillin antibiotics?',
    options: ['Inhibition of cell wall synthesis', 'Disruption of 30S ribosomes', 'Inhibition of DNA gyrase', 'Inhibition of folic acid synthesis'],
    correctIndex: 0,
    explanation: 'Beta-lactams inhibit transpeptidase enzymes, blocking peptidoglycan cross-linking.',
  },
  {
    question: 'Which stain differentiates bacteria into Gram-positive and Gram-negative groups?',
    options: ['Gram stain', 'Ziehl-Neelsen stain', 'India ink', 'Silver stain'],
    correctIndex: 0,
    explanation: 'Gram-positive bacteria retain crystal violet in their thick peptidoglycan layer.',
  },
  {
    question: 'Which bacterium is commonly associated with peptic ulcer disease?',
    options: ['Helicobacter pylori', 'Escherichia coli', 'Vibrio cholerae', 'Bacillus subtilis'],
    correctIndex: 0,
    explanation: 'H. pylori produces urease to survive stomach acid and damage gastric mucosa.',
  },
  {
    question: 'Which structure allows some bacteria to survive extreme heat and desiccation?',
    options: ['Endospore', 'Flagellum', 'Pilus', 'Capsule'],
    correctIndex: 0,
    explanation: 'Genera like Bacillus and Clostridium form resilient endospores.',
  },
  {
    question: 'Which organism is a classic dimorphic fungus ("mold in the cold, yeast in the heat")?',
    options: ['Histoplasma capsulatum', 'Candida albicans', 'Aspergillus niger', 'Trichophyton'],
    correctIndex: 0,
    explanation: 'Histoplasma grows as mold at ~25°C and converts to yeast at 37°C.',
  },
  {
    question: 'What type of genetic material does HIV carry?',
    options: ['Single-stranded RNA', 'Double-stranded DNA', 'Single-stranded DNA', 'Circular plasmid DNA'],
    correctIndex: 0,
    explanation: 'HIV is a retrovirus containing two copies of positive-sense ssRNA.',
  },
  {
    question: 'Which acid-fast organism is the causative agent of tuberculosis?',
    options: ['Mycobacterium tuberculosis', 'Streptococcus pneumoniae', 'Listeria monocytogenes', 'Pseudomonas aeruginosa'],
    correctIndex: 0,
    explanation: 'Mycolic acids in its cell wall make it acid-fast on Ziehl-Neelsen staining.',
  },
  {
    question: 'Which bacterial toxin blocks acetylcholine release to cause flaccid paralysis?',
    options: ['Botulinum toxin', 'Tetanospasmin', 'Cholera toxin', 'Shiga toxin'],
    correctIndex: 0,
    explanation: 'Clostridium botulinum toxin cleaves SNARE proteins at the neuromuscular junction.',
  },
];

export const IMMUNOLOGY_BANK = [
  {
    question: 'Which immunoglobulin is most abundant in human blood serum and crosses the placenta?',
    options: ['IgG', 'IgA', 'IgM', 'IgE'],
    correctIndex: 0,
    explanation: 'IgG accounts for ~75–80% of serum antibodies and provides passive fetal immunity.',
  },
  {
    question: 'Which immunoglobulin is primarily found in mucosal secretions like saliva and breast milk?',
    options: ['IgA', 'IgG', 'IgM', 'IgD'],
    correctIndex: 0,
    explanation: 'Secretory IgA forms dimers that protect mucosal surfaces.',
  },
  {
    question: 'Which antibody class is the first produced during a primary immune response?',
    options: ['IgM', 'IgG', 'IgE', 'IgA'],
    correctIndex: 0,
    explanation: 'Pentameric IgM appears early and strongly activates complement.',
  },
  {
    question: 'Which cells mature in the thymus and mediate cellular immunity?',
    options: ['T lymphocytes', 'B lymphocytes', 'Mast cells', 'Eosinophils'],
    correctIndex: 0,
    explanation: 'T cells undergo positive and negative selection inside the thymus.',
  },
  {
    question: 'Which immunoglobulin mediates Type I hypersensitivity (allergic) reactions?',
    options: ['IgE', 'IgG', 'IgM', 'IgD'],
    correctIndex: 0,
    explanation: 'IgE binds FcεRI receptors on mast cells and basophils, triggering histamine release.',
  },
  {
    question: 'Which MHC class presents endogenous intracellular antigens to CD8+ T cells?',
    options: ['MHC Class I', 'MHC Class II', 'MHC Class III', 'CD1'],
    correctIndex: 0,
    explanation: 'All nucleated cells express MHC Class I to present peptides to cytotoxic CD8+ T cells.',
  },
  {
    question: 'Which white blood cell is the most abundant phagocyte in acute bacterial infection?',
    options: ['Neutrophil', 'Basophil', 'Eosinophil', 'Monocyte'],
    correctIndex: 0,
    explanation: 'Neutrophils respond rapidly to acute inflammation and ingest bacteria.',
  },
  {
    question: 'What is the main function of the complement system?',
    options: ['Opsonization, chemotaxis, and cell lysis', 'Transporting oxygen', 'Synthesizing insulin', 'Storing calcium'],
    correctIndex: 0,
    explanation: 'Complement cascades tag pathogens and form the membrane attack complex (MAC).',
  },
];

export const ACCOUNTANCY_BANK = [
  {
    question: 'According to the Golden Rules of Accounting, what is the rule for Personal Accounts?',
    options: ['Debit the receiver, credit the giver', 'Debit what comes in, credit what goes out', 'Debit all expenses, credit all incomes', 'Debit asset, credit liability'],
    correctIndex: 0,
    explanation: 'For Personal Accounts: Debit the receiver, credit the giver.',
  },
  {
    question: 'What is the fundamental accounting balance sheet equation?',
    options: ['Assets = Liabilities + Capital', 'Assets = Liabilities - Capital', 'Capital = Assets + Liabilities', 'Liabilities = Assets + Capital'],
    correctIndex: 0,
    explanation: 'Assets always equal Liabilities plus Owner’s Capital (Equity).',
  },
  {
    question: 'Under the Straight Line Method (SLM), how is depreciation calculated each year?',
    options: ['Fixed percentage on original cost', 'Percentage on written down value', 'Based on market value changes', 'Equal to annual net profit'],
    correctIndex: 0,
    explanation: 'SLM charges a fixed percentage of the original asset cost annually.',
  },
  {
    question: 'What is the Golden Rule of Accounting for Real Accounts?',
    options: ['Debit what comes in, credit what goes out', 'Debit the receiver, credit the giver', 'Debit all expenses, credit all incomes', 'Debit capital, credit drawing'],
    correctIndex: 0,
    explanation: 'For Real Accounts: Debit what comes in, credit what goes out.',
  },
  {
    question: 'What is the Golden Rule of Accounting for Nominal Accounts?',
    options: ['Debit all expenses & losses, credit all incomes & gains', 'Debit the receiver, credit the giver', 'Debit what comes in, credit what goes out', 'Debit liabilities, credit assets'],
    correctIndex: 0,
    explanation: 'For Nominal Accounts: Debit all expenses & losses, credit all incomes & gains.',
  },
  {
    question: 'Which financial statement reflects financial position on a specific date?',
    options: ['Balance Sheet', 'Profit and Loss Account', 'Trading Account', 'Trial Balance'],
    correctIndex: 0,
    explanation: 'A Balance Sheet is a snapshot of assets, liabilities, and equity on a specific date.',
  },
  {
    question: 'Goodwill of a business is classified as which type of asset?',
    options: ['Intangible Real Asset', 'Tangible Fixed Asset', 'Current Asset', 'Fictitious Asset'],
    correctIndex: 0,
    explanation: 'Goodwill has no physical form and is an intangible real asset.',
  },
  {
    question: 'Which concept assumes a business enterprise will continue operating indefinitely?',
    options: ['Going Concern Concept', 'Money Measurement Concept', 'Accounting Period Concept', 'Matching Concept'],
    correctIndex: 0,
    explanation: 'Going Concern assumes the business won’t liquidate in the foreseeable future.',
  },
  {
    question: 'What type of account is the Drawings Account of a sole proprietor?',
    options: ['Personal Account', 'Real Account', 'Nominal Account', 'Valuation Account'],
    correctIndex: 0,
    explanation: 'Drawings represents withdrawals by the owner — a Personal Account.',
  },
  {
    question: 'Which book of original entry records credit purchases of merchandise?',
    options: ['Purchases Book', 'Journal Proper', 'Cash Book', 'Sales Book'],
    correctIndex: 0,
    explanation: 'Credit purchases of goods for resale go into the Purchases Book.',
  },
];
