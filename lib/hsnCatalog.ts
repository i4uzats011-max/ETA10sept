// Comprehensive Indian GST HSN Directory & Smart Inference Engine
// Covers imported goods, toys, baby care, plastics, garments, electronics, footwear, etc.

export interface HsnItem {
  hsnCode: string;
  itemName: string;
  category: string;
  gstRate: number;
  description: string;
  keywords: string[];
}

export const MASTER_HSN_CATALOG: HsnItem[] = [
  // Baby Products & Infant Care
  {
    hsnCode: '39269099',
    itemName: 'BABY FEEDING BOTTLE',
    category: 'Baby Care & Feeding',
    gstRate: 18,
    description: 'Baby feeding bottles, nipples, silicone teether and feeding accessories of plastics',
    keywords: ['feeding bottle', 'baby bottle', 'nipple', 'sipper', 'milk bottle', 'feeder', 'bottle'],
  },
  {
    hsnCode: '39269099',
    itemName: 'TEETHER & PACIFIER',
    category: 'Baby Care & Feeding',
    gstRate: 18,
    description: 'Baby soother, teether, pacifier, chewable toys made of silicone / plastic',
    keywords: ['teether', 'pacifier', 'soother', 'chewer', 'silicone teether', 'baby chew'],
  },
  {
    hsnCode: '39269099',
    itemName: 'SILICONE BIBS',
    category: 'Baby Care & Feeding',
    gstRate: 18,
    description: 'Silicone waterproof baby bibs with food catcher pocket',
    keywords: ['silicone bib', 'baby bib', 'waterproof bib', 'food catcher', 'bib'],
  },
  {
    hsnCode: '62092090',
    itemName: 'MUSLIN BIBS / COTTON BIBS',
    category: 'Baby Care & Clothing',
    gstRate: 5,
    description: 'Babies garments and clothing accessories of cotton / muslin',
    keywords: ['muslin bib', 'cotton bib', 'cloth bib', 'baby cotton bib'],
  },
  {
    hsnCode: '82141090',
    itemName: 'NAIL GROOMING SET / BABY NAIL CLIPPER',
    category: 'Baby Care & Grooming',
    gstRate: 18,
    description: 'Manicure or pedicure sets, baby nail clippers, nail scissors and files',
    keywords: ['nail grooming', 'nail clipper', 'baby nail cutter', 'manicure set', 'scissors', 'grooming kit'],
  },
  {
    hsnCode: '33079090',
    itemName: 'BABY WIPES / WET WIPES',
    category: 'Baby Care & Toiletries',
    gstRate: 18,
    description: 'Wet wipes, baby cleansing wet tissues, perfumed / non-perfumed wipes',
    keywords: ['baby wipes', 'wet wipes', 'cleansing wipes', 'wet tissue', 'wipes'],
  },
  {
    hsnCode: '87150000',
    itemName: 'BABY STROLLER / PRAM / BUGGY',
    category: 'Baby Transport',
    gstRate: 18,
    description: 'Baby carriages, strollers, prams and parts thereof',
    keywords: ['stroller', 'pram', 'baby stroller', 'baby carriage', 'buggy', 'walker', 'baby walker'],
  },
  {
    hsnCode: '94032090',
    itemName: 'BABY COT / HIGH CHAIR / CRADLE',
    category: 'Baby Furniture',
    gstRate: 18,
    description: 'Baby cribs, cots, high chairs, boosters and metal/plastic furniture',
    keywords: ['baby cot', 'crib', 'high chair', 'cradle', 'baby bed', 'booster chair'],
  },

  // Toys & Games
  {
    hsnCode: '95030030',
    itemName: 'PLASTIC TOYS',
    category: 'Toys & Games',
    gstRate: 12,
    description: 'Plastic toys, building blocks, rattle, pull-along toys, friction toys',
    keywords: ['plastic toy', 'toy', 'toys', 'building blocks', 'rattle', 'friction car', 'action figure', 'doll'],
  },
  {
    hsnCode: '95030010',
    itemName: 'ELECTRONIC & BATTERY OPERATED TOYS',
    category: 'Toys & Games',
    gstRate: 18,
    description: 'Battery operated toys, RC remote control cars, drones, musical toys',
    keywords: ['electronic toy', 'rc car', 'remote car', 'battery toy', 'drone', 'musical toy', 'robot toy'],
  },
  {
    hsnCode: '95030020',
    itemName: 'PLUSH & SOFT TOYS',
    category: 'Toys & Games',
    gstRate: 12,
    description: 'Stuffed plush toys, teddy bears, animal soft toys',
    keywords: ['soft toy', 'plush toy', 'teddy bear', 'stuffed toy'],
  },
  {
    hsnCode: '95030090',
    itemName: 'EDUCATIONAL TOYS & PUZZLES',
    category: 'Toys & Games',
    gstRate: 12,
    description: 'Jigsaw puzzles, educational board games, STEM learning toys',
    keywords: ['puzzle', 'educational toy', 'board game', 'stem toy', 'learning toy', 'brain game'],
  },
  {
    hsnCode: '95044000',
    itemName: 'PLAYING CARDS',
    category: 'Toys & Games',
    gstRate: 18,
    description: 'Playing cards of paper or plastics',
    keywords: ['playing cards', 'cards', 'uno cards', 'poker cards'],
  },

  // Plastic & Household Articles
  {
    hsnCode: '39241090',
    itemName: 'PLASTIC TABLEWARE & KITCHENWARE',
    category: 'Plastics & Household',
    gstRate: 18,
    description: 'Plastic plates, cups, lunch boxes, bowls, food containers',
    keywords: ['lunch box', 'plastic plate', 'plastic cup', 'food container', 'plastic bowl', 'tableware'],
  },
  {
    hsnCode: '39249090',
    itemName: 'PLASTIC HOUSEHOLD ARTICLES',
    category: 'Plastics & Household',
    gstRate: 18,
    description: 'Plastic buckets, dustbins, hangers, organizers, bathroom accessories',
    keywords: ['bucket', 'dustbin', 'hanger', 'organizer', 'storage box', 'basket', 'plastic container'],
  },
  {
    hsnCode: '39269099',
    itemName: 'OTHER ARTICLES OF PLASTICS',
    category: 'Plastics & Household',
    gstRate: 18,
    description: 'General articles of plastics not elsewhere specified',
    keywords: ['plastic article', 'plastic goods', 'silicone product', 'plastic mold', 'plastic parts'],
  },

  // Stainless Steel, Metal & Kitchenware
  {
    hsnCode: '73239390',
    itemName: 'STAINLESS STEEL UTENSILS & KITCHENWARE',
    category: 'Kitchenware & Utensils',
    gstRate: 12,
    description: 'Stainless steel tableware, kitchenware, pots, pans, thermos, flask',
    keywords: ['stainless steel', 'steel bottle', 'thermos', 'flask', 'cookware', 'pan', 'pot', 'steel utensil'],
  },
  {
    hsnCode: '70133700',
    itemName: 'GLASSWARE / GLASS TUMBLERS / MUGS',
    category: 'Kitchenware & Glass',
    gstRate: 18,
    description: 'Glass drinking tumblers, mugs, jars, storage bottles',
    keywords: ['glassware', 'glass cup', 'glass mug', 'tumbler', 'glass bottle', 'jar'],
  },

  // Electronics & Mobile Accessories
  {
    hsnCode: '85183000',
    itemName: 'HEADPHONES & EARPHONES',
    category: 'Consumer Electronics',
    gstRate: 18,
    description: 'Earphones, headphones, TWS earbuds, Bluetooth headsets',
    keywords: ['headphone', 'earphone', 'airpod', 'earbuds', 'tws', 'bluetooth headset', 'handsfree'],
  },
  {
    hsnCode: '85182100',
    itemName: 'BLUETOOTH SPEAKERS',
    category: 'Consumer Electronics',
    gstRate: 18,
    description: 'Single or multiple loudspeakers, wireless Bluetooth speakers',
    keywords: ['speaker', 'bluetooth speaker', 'wireless speaker', 'soundbar'],
  },
  {
    hsnCode: '85044090',
    itemName: 'MOBILE CHARGER & POWER ADAPTER',
    category: 'Mobile Accessories',
    gstRate: 18,
    description: 'Mobile phone battery chargers, power adapters, USB adapters',
    keywords: ['charger', 'mobile charger', 'adapter', 'fast charger', 'power adapter', 'wall charger'],
  },
  {
    hsnCode: '85444299',
    itemName: 'USB CABLE & DATA CABLES',
    category: 'Mobile Accessories',
    gstRate: 18,
    description: 'Insulated electric conductors fitted with connectors, USB cables, Type C cables',
    keywords: ['data cable', 'usb cable', 'charging cable', 'type c cable', 'lightning cable'],
  },
  {
    hsnCode: '85076000',
    itemName: 'POWER BANK (LITHIUM-ION)',
    category: 'Mobile Accessories',
    gstRate: 18,
    description: 'Lithium-ion accumulators, power banks for mobile phones and gadgets',
    keywords: ['power bank', 'portable charger', 'external battery'],
  },
  {
    hsnCode: '91021200',
    itemName: 'SMART WATCH / DIGITAL WATCH',
    category: 'Consumer Electronics',
    gstRate: 18,
    description: 'Wrist watches with opto-electronic display, smartwatches, fitness bands',
    keywords: ['smart watch', 'smartwatch', 'fitness band', 'digital watch', 'wrist watch', 'watch'],
  },
  {
    hsnCode: '39269099',
    itemName: 'MOBILE COVER / CASE / TEMPERED GLASS',
    category: 'Mobile Accessories',
    gstRate: 18,
    description: 'Mobile phone back covers, TPU cases, tempered glass screen protectors',
    keywords: ['mobile cover', 'phone case', 'back cover', 'tempered glass', 'screen guard'],
  },

  // Lighting & Electricals
  {
    hsnCode: '94054090',
    itemName: 'LED LIGHTS & FIXTURES',
    category: 'Lighting & Electricals',
    gstRate: 18,
    description: 'LED lights, downlights, strip lights, decorative lights, lamps',
    keywords: ['led light', 'strip light', 'light bulb', 'lamp', 'ceiling light', 'flood light'],
  },
  {
    hsnCode: '85366910',
    itemName: 'ELECTRICAL PLUGS & SOCKETS',
    category: 'Lighting & Electricals',
    gstRate: 18,
    description: 'Plugs, sockets, extension boards, electrical switches',
    keywords: ['plug', 'socket', 'extension board', 'switch', 'power strip'],
  },

  // Footwear
  {
    hsnCode: '64029990',
    itemName: 'FOOTWEAR / SLIPPERS / SANDALS (RUBBER / PLASTIC)',
    category: 'Footwear',
    gstRate: 12,
    description: 'Footwear with outer soles and uppers of rubber or plastics, casual slippers, clogs, flip-flops',
    keywords: ['shoes', 'footwear', 'slippers', 'sandals', 'flip flops', 'clogs', 'crocs', 'sneakers'],
  },
  {
    hsnCode: '64039990',
    itemName: 'LEATHER FOOTWEAR',
    category: 'Footwear',
    gstRate: 12,
    description: 'Footwear with outer soles of rubber/plastics and uppers of leather',
    keywords: ['leather shoes', 'formal shoes', 'leather boots'],
  },

  // Garments & Textiles
  {
    hsnCode: '61091000',
    itemName: 'T-SHIRTS & VESTS (KNITTED COTTON)',
    category: 'Apparel & Garments',
    gstRate: 5,
    description: 'T-shirts, singlets and other vests, knitted or crocheted, of cotton',
    keywords: ['t-shirt', 'tshirt', 'cotton shirt', 'vest', 'top', 'round neck'],
  },
  {
    hsnCode: '62034200',
    itemName: 'JEANS & TROUSERS (MEN / BOYS)',
    category: 'Apparel & Garments',
    gstRate: 5,
    description: 'Men or boys trousers, bib and brace overalls, breeches and shorts, of cotton / denim',
    keywords: ['jeans', 'trousers', 'pants', 'cargo pants', 'shorts', 'denim'],
  },
  {
    hsnCode: '62044200',
    itemName: 'LADIES DRESSES & KURTIS',
    category: 'Apparel & Garments',
    gstRate: 5,
    description: 'Women or girls suits, ensembles, jackets, dresses, skirts, of cotton / synthetic',
    keywords: ['dress', 'kurti', 'gown', 'skirt', 'ladies suit', 'lehenga'],
  },
  {
    hsnCode: '63026000',
    itemName: 'TOWELS & BED LINEN',
    category: 'Home Textiles',
    gstRate: 12,
    description: 'Toilet linen and kitchen linen, of terry towelling or similar terry fabrics, bedsheets',
    keywords: ['towel', 'bath towel', 'bedsheet', 'blanket', 'pillow cover', 'linen'],
  },

  // Bags, Luggage & Accessories
  {
    hsnCode: '42022290',
    itemName: 'HANDBAGS & LADIES PURSES',
    category: 'Bags & Luggage',
    gstRate: 18,
    description: 'Handbags, with outer surface of plastic sheeting or textile materials',
    keywords: ['handbag', 'purse', 'ladies bag', 'clutch', 'tote bag', 'sling bag'],
  },
  {
    hsnCode: '42021290',
    itemName: 'BACKPACKS & SCHOOL BAGS',
    category: 'Bags & Luggage',
    gstRate: 18,
    description: 'Backpacks, rucksacks, school bags with outer surface of plastic sheeting or textiles',
    keywords: ['backpack', 'school bag', 'college bag', 'travel bag', 'rucksack'],
  },
  {
    hsnCode: '42021220',
    itemName: 'TROLLEY BAGS & SUITCASES',
    category: 'Bags & Luggage',
    gstRate: 18,
    description: 'Suitcases, executive cases, trolley luggage of plastics or vulcanized fibre',
    keywords: ['trolley bag', 'suitcase', 'luggage', 'travel trolley', 'cabin bag'],
  },

  // Cosmetics, Beauty & Personal Care
  {
    hsnCode: '33049990',
    itemName: 'COSMETICS & SKIN CARE PRODUCTS',
    category: 'Cosmetics & Beauty',
    gstRate: 18,
    description: 'Beauty or make-up preparations, creams, lotions, powders, skincare',
    keywords: ['cosmetics', 'makeup', 'face cream', 'lotion', 'lipstick', 'foundation', 'skincare'],
  },
  {
    hsnCode: '33051090',
    itemName: 'HAIR SHAMPOO & HAIR CARE',
    category: 'Cosmetics & Beauty',
    gstRate: 18,
    description: 'Shampoos, hair conditioners, hair oils, styling gels',
    keywords: ['shampoo', 'conditioner', 'hair oil', 'hair serum', 'hair care'],
  },
  {
    hsnCode: '96151100',
    itemName: 'HAIR CLIPS & HAIR ACCESSORIES',
    category: 'Cosmetics & Beauty',
    gstRate: 18,
    description: 'Combs, hair-slides, hairpins, curling pins of hard rubber or plastics',
    keywords: ['hair clip', 'rubber band', 'hair accessory', 'hair band', 'comb', 'hair pin'],
  },

  // Stationery & Office Supplies
  {
    hsnCode: '96081019',
    itemName: 'BALLPOINT PENS & GEL PENS',
    category: 'Stationery & Office',
    gstRate: 18,
    description: 'Ballpoint pens, felt tipped pens, marker pens, gel pens',
    keywords: ['pen', 'ball pen', 'gel pen', 'marker', 'highlighter', 'stationery'],
  },
  {
    hsnCode: '48201090',
    itemName: 'NOTEBOOKS & DIARIES',
    category: 'Stationery & Office',
    gstRate: 12,
    description: 'Registers, account books, notebooks, order books, receipt books, diaries',
    keywords: ['notebook', 'diary', 'register', 'notepad', 'sketchbook'],
  },
  {
    hsnCode: '82141010',
    itemName: 'PAPER CUTTERS & PENCIL SHARPENERS',
    category: 'Stationery & Office',
    gstRate: 18,
    description: 'Paper knives, letter openers, erasing knives, pencil sharpeners and blades',
    keywords: ['cutter', 'paper cutter', 'sharpener', 'scissors', 'ruler'],
  },

  // Hardware & Tools
  {
    hsnCode: '73181500',
    itemName: 'SCREWS, BOLTS & FASTENERS',
    category: 'Hardware & Tools',
    gstRate: 18,
    description: 'Threaded screws, bolts, nuts, coach screws, screw hooks of iron or steel',
    keywords: ['screws', 'bolts', 'nuts', 'fasteners', 'hardware'],
  },
  {
    hsnCode: '82055990',
    itemName: 'HAND TOOLS & HARDWARE',
    category: 'Hardware & Tools',
    gstRate: 18,
    description: 'Hand tools (including spanners, pliers, screwdrivers, hammers, drills)',
    keywords: ['screwdriver', 'hammer', 'pliers', 'wrench', 'tool kit', 'hand tool'],
  },

  // Auto Parts & Accessories
  {
    hsnCode: '87082900',
    itemName: 'AUTO ACCESSORIES & BODY PARTS',
    category: 'Automotive',
    gstRate: 28,
    description: 'Parts and accessories of the motor vehicles, body parts, car mats, sun shades',
    keywords: ['car accessories', 'car mat', 'auto parts', 'sun shade', 'car cover', 'seat cover'],
  },
  {
    hsnCode: '87141090',
    itemName: 'TWO WHEELER / MOTORCYCLE ACCESSORIES',
    category: 'Automotive',
    gstRate: 18,
    description: 'Parts and accessories of motorcycles and mopeds, helmet locks, bike covers',
    keywords: ['bike cover', 'helmet', 'bike accessories', 'two wheeler parts'],
  },

  // General Commercial Cargo
  {
    hsnCode: '85414300',
    itemName: 'SOLAR PHOTOVOLTAIC PANELS & PV MODULES',
    category: 'Solar & Clean Energy',
    gstRate: 12,
    description: 'Assembled solar photovoltaic panels, PV modules, solar cells and silicon wafers',
    keywords: ['solar panel', 'solar', 'photovoltaic', 'pv panel', 'pv module', 'solar module', 'silicon wafer'],
  },
  {
    hsnCode: '85076000',
    itemName: 'LITHIUM-ION BATTERY & ENERGY CELLS',
    category: 'Batteries & Energy Storage',
    gstRate: 18,
    description: 'Lithium-ion rechargeable batteries, LiFePO4 cells, power banks and energy storage packs',
    keywords: ['lithium battery', 'lithium', 'li-ion', 'battery cell', 'lifepo4', 'power bank', 'jump starter', 'energy storage'],
  },
  {
    hsnCode: '85044090',
    itemName: 'LED DRIVER / SMPS / POWER ADAPTER',
    category: 'Electronics & Power Supply',
    gstRate: 18,
    description: 'LED drivers, static converters, SMPS power supplies, chargers and power adapters',
    keywords: ['led driver', 'smps', 'power supply', 'adapter', 'charger', 'inverter', 'converter', '8504'],
  },
  {
    hsnCode: '84821010',
    itemName: 'BALL BEARINGS & MECHANICAL SPARES',
    category: 'Machinery & Auto Spares',
    gstRate: 18,
    description: 'Industrial ball bearings, roller bearings, valves, and precision mechanical spare parts',
    keywords: ['bearing', 'ball bearing', 'mechanical bearing', 'spare parts', 'machine part', 'auto spare'],
  },
  {
    hsnCode: '9997',
    itemName: 'COMMERCIAL GOODS & MISCELLANEOUS CARGO',
    category: 'General Cargo',
    gstRate: 18,
    description: 'General commercial cargo, consolidation freight and miscellaneous goods',
    keywords: ['commercial goods', 'general goods', 'cargo', 'miscellaneous', 'goods', 'general cargo'],
  },
];

// Helper: Smart lookup by query or item name
export function findHsnSuggestions(query: string): HsnItem[] {
  const cleanQ = query.trim().toLowerCase();
  if (!cleanQ) return MASTER_HSN_CATALOG.slice(0, 15);

  const words = cleanQ.split(/\s+/).filter(Boolean);

  const scored = MASTER_HSN_CATALOG.map((item) => {
    let score = 0;
    const nameLower = item.itemName.toLowerCase();
    const code = item.hsnCode.toLowerCase();
    const descLower = item.description.toLowerCase();
    const catLower = item.category.toLowerCase();

    // Exact HSN match
    if (code.startsWith(cleanQ)) score += 50;

    // Exact or prefix name match
    if (nameLower === cleanQ) score += 40;
    else if (nameLower.includes(cleanQ)) score += 25;

    // Check individual keyword matches
    item.keywords.forEach((kw) => {
      const kwLower = kw.toLowerCase();
      if (kwLower === cleanQ) score += 30;
      else if (kwLower.includes(cleanQ) || cleanQ.includes(kwLower)) score += 15;
    });

    // Check individual query words
    words.forEach((w) => {
      if (nameLower.includes(w)) score += 10;
      if (descLower.includes(w)) score += 5;
      if (catLower.includes(w)) score += 5;
      item.keywords.forEach((kw) => {
        if (kw.toLowerCase().includes(w)) score += 8;
      });
    });

    return { item, score };
  });

  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((s) => s.item)
    .slice(0, 15);
}

const _hsnMemoCache = new Map<string, HsnItem | null>();

// Helper: Fast memoized single inference for an item name
export function inferHsnByItemName(itemName: string): HsnItem | null {
  const key = String(itemName || '').trim().toUpperCase();
  if (!key) return null;
  if (_hsnMemoCache.has(key)) return _hsnMemoCache.get(key) ?? null;
  const matches = findHsnSuggestions(key);
  const res = matches.length > 0 ? matches[0] : null;
  if (_hsnMemoCache.size > 5000) _hsnMemoCache.clear();
  _hsnMemoCache.set(key, res);
  return res;
}

export interface HsnTaxProfile {
  hsnCode: string;
  hsChapter: string;
  indiaImportTax: {
    bcdPct: number;
    swsPct: number; // 10% on BCD
    effectiveSwsOnCifPct: number;
    igstPct: number;
    totalEffectivePct: number;
    taxType: string;
    rateBasis: string; // '% of CIF Value' | 'Higher of % CIF or Specific (INR/kg / Pair / MT)'
    additionalLevy: string;
    summaryLine: string;
  };
  chinaExportTax: {
    exportDutyPct: number;
    vatRebatePct: number;
    rebateCutPct: number;
    taxType: string;
    rateBasis: string;
    effectiveSince: string;
    noticeRef: string;
    summaryLine: string;
  };
  /** 8-dim normalized vector for ML cross-model customs/tax alignment */
  taxVector: [number, number, number, number, number, number, number, number];
}

/**
 * HS-Code-indexed India Import Duty (BCD + SWS + IGST + ADD/Specific parameters) &
 * China Export Duty / VAT Rebate Profile for item-wise remark tagging and vector storage.
 */
export function getHsnTaxProfile(hsnCodeRaw: string, itemTextRaw?: string): HsnTaxProfile {
  const cleanHsn = String(hsnCodeRaw || '9997').replace(/\D/g, '') || '9997';
  const ch = cleanHsn.slice(0, 2);
  const upper = `${cleanHsn} ${String(itemTextRaw || '').toUpperCase()}`;

  // Determine IGST from catalog if matching code
  const catItem =
    MASTER_HSN_CATALOG.find((h) => cleanHsn.startsWith(h.hsnCode.slice(0, 4))) ||
    inferHsnByItemName(itemTextRaw || '');
  const igstPct = catItem?.gstRate ?? 18;

  // India Import Duty Matrix by HS Chapter + specific commodity parameters
  let bcdPct = 10;
  let rateBasis = '% of Assessable CIF Value';
  let taxType = 'BCD + SWS (10% on BCD) + IGST';
  let additionalLevy = 'None (Standard CBIC Tariff)';

  if (ch === '95') {
    bcdPct = /PLAYING CARD|BOARD GAME/.test(upper) ? 20 : 70;
    taxType = bcdPct === 70 ? 'BCD (Toys High-Protection 70%) + SWS 10% + IGST' : 'BCD + SWS 10% + IGST';
    additionalLevy = bcdPct === 70 ? 'BIS IS-9873 + LMPC MRP mandatory' : 'Standard Toys Tariff';
  } else if (ch === '64') {
    bcdPct = 35;
    rateBasis = '% of CIF Value (Per Pair Retail MRP Valuation)';
    taxType = 'BCD (Footwear QCO 35%) + SWS 10% + IGST';
    additionalLevy = 'BIS IS-17043 / IS-15844 Footwear QCO';
  } else if (ch === '85') {
    if (/SOLAR|PHOTOVOLTAIC|PV/.test(upper) || cleanHsn.startsWith('8541')) {
      bcdPct = /CELL/.test(upper) ? 25 : 40;
      taxType = 'BCD (Solar 25%-40%) + SWS 10% + IGST + ALMM';
      additionalLevy = 'Solar Cell 25% / Module 40% BCD';
    } else if (/BATTERY|LITHIUM|CELL|8507/.test(upper) || cleanHsn.startsWith('8507')) {
      bcdPct = /PACK|POWER BANK/.test(upper) ? 20 : 15;
      taxType = 'BCD (Li-Ion Battery 15%-20%) + SWS 10% + IGST';
      additionalLevy = 'UN38.3 DG + BIS IS-16046';
    } else if (/LED|LAMP|DRIVER|SMPS|ADAPTER|CHARGER/.test(upper)) {
      bcdPct = 20;
      taxType = 'BCD (Electronics/LED 20%) + SWS 10% + IGST';
      additionalLevy = 'BIS CRS R-No (IS 62368 / IS 15885)';
    } else {
      bcdPct = 15;
      taxType = 'BCD (Electrical/Electronics 15%) + SWS 10% + IGST';
    }
  } else if (ch === '33') {
    bcdPct = 20;
    taxType = 'BCD (Cosmetics 20%) + SWS 10% + IGST';
    additionalLevy = 'CDSCO Cosmetic NOC / Form 43';
  } else if (ch === '42') {
    bcdPct = 15;
    taxType = 'BCD (Bags/Luggage 15%) + SWS 10% + IGST';
  } else if (ch === '60' || ch === '61' || ch === '62' || ch === '63') {
    bcdPct = 20;
    rateBasis = 'Higher of 20% CIF or Specific INR/kg (Knitted/Apparel Floor)';
    taxType = 'BCD (20% Ad-Valorem or Specific/kg Floor) + SWS 10% + IGST';
    additionalLevy = 'Specific weight floor USD 3.5/kg check on knitted fabrics (Ch.60/61)';
  } else if (ch === '72' || ch === '73' || ch === '74' || ch === '76') {
    bcdPct = ch === '76' ? 10 : 7.5;
    rateBasis = '% of CIF Value + Weight/MT Basis for Anti-Dumping/Safeguard';
    taxType = `BCD (${bcdPct}%) + SWS 10% + IGST + Safeguard/ADD per MT`;
    additionalLevy = 'Steel/Aluminum Foil & Flat-Rolled ADD/Safeguard Watch (USD/MT)';
  } else if (ch === '84' || ch === '87') {
    bcdPct = cleanHsn.startsWith('8715') ? 10 : 7.5;
    taxType = `BCD (${bcdPct}% Machinery/Auto Parts) + SWS 10% + IGST`;
  } else if (ch === '39') {
    bcdPct = 15;
    rateBasis = '% of CIF Value (Resin/Polymer ADD Watch per kg/MT)';
    taxType = 'BCD (Plastics 15%) + SWS 10% + IGST';
  } else if (ch === '94' || ch === '90' || ch === '96') {
    bcdPct = ch === '94' ? 25 : 10;
    taxType = `BCD (${bcdPct}%) + SWS 10% + IGST`;
  }

  const swsPct = 10;
  const effectiveSwsOnCifPct = Number(((bcdPct * swsPct) / 100).toFixed(2));
  const landedPreIgst = 1 + (bcdPct + effectiveSwsOnCifPct) / 100;
  const totalEffectivePct = Number((((landedPreIgst * (1 + igstPct / 100)) - 1) * 100).toFixed(1));

  // China Export Tax & Export VAT Rebate Matrix (MOF/SAT Announcement No. 15 of 2024 + Mode 1039/0110)
  let exportDutyPct = 0;
  let vatRebatePct = 13;
  let rebateCutPct = 0;
  let cnTaxType = '0% Export Duty • Mode 1039 Exempt / General 13% VAT Rebate';
  let cnBasis = '% of FOB Value';
  let cnSince = '';
  let cnNotice = 'GACC Standard Mode 1039 / 0110';

  if (/\b(SOLAR|PHOTOVOLTAIC|PV\s*PANEL|PV\s*MODULE|SILICON\s*WAFER)\b/.test(upper) || cleanHsn.startsWith('8541')) {
    vatRebatePct = 9;
    rebateCutPct = 4;
    cnTaxType = 'Export VAT Rebate Cut (13% -> 9%, +4% exporter cost)';
    cnSince = '2024-12-01';
    cnNotice = 'China MOF/SAT Announcement No. 15 of 2024';
  } else if (/\b(LITHIUM|LI-ION|LIFEPO4|BATTERY\s*CELL|ENERGY\s*STORAGE|GRAPHITE)\b/.test(upper) || cleanHsn.startsWith('8507')) {
    vatRebatePct = 9;
    rebateCutPct = 4;
    cnTaxType = 'Export VAT Rebate Cut (13% -> 9%) + UN38.3 DG Fee';
    cnSince = '2024-12-01';
    cnNotice = 'China MOF/SAT Announcement No. 15 of 2024 + MOFCOM Graphite Control';
  } else if (/\b(ALUMINUM\s*INGOT|ALUMINIUM\s*BILLET|COPPER\s*ROD|BRASS\s*BILLET|STEEL\s*BILLET|FERRO|RARE\s*EARTH|GALLIUM|GERMANIUM|ANTIMONY|TUNGSTEN)\b/.test(upper)) {
    exportDutyPct = /INGOT|BILLET|FERRO|RARE\s*EARTH/.test(upper) ? 15 : 0;
    vatRebatePct = 0;
    rebateCutPct = 13;
    cnBasis = '% of FOB Value + Weight (MT/kg) Export Control';
    cnTaxType = exportDutyPct > 0
      ? `Export Duty (${exportDutyPct}% FOB) + 13% VAT Rebate Cancelled (0%)`
      : '13% Export VAT Rebate Cancelled (0% Rebate, +13% Cost)';
    cnSince = '2024-12-01';
    cnNotice = 'China MOF/SAT Announcement No. 15 of 2024';
  } else if (/\b(FERTILIZER|UREA|PHOSPHATE|POTASH|BIODIESEL|USED\s*COOKING\s*OIL)\b/.test(upper)) {
    exportDutyPct = /UREA|FERTILIZER/.test(upper) ? 10 : 0;
    vatRebatePct = 0;
    rebateCutPct = 13;
    cnBasis = 'Weight (MT/kg) CIQ Inspection Quota + % FOB';
    cnTaxType = '13% Export VAT Rebate Cancelled (0%) + CIQ/Export Duty';
    cnSince = '2024-12-01';
    cnNotice = 'China MOF/SAT Announcement No. 15 of 2024 / GACC CIQ';
  }

  const indiaSummary = `IN Import Tax (HS ${cleanHsn}): BCD ${bcdPct}% + SWS 10% (${effectiveSwsOnCifPct}%) + IGST ${igstPct}% [Total ~${totalEffectivePct}% on ${rateBasis}]`;
  const chinaSummary = `CN Export Tax: Duty ${exportDutyPct}% + VAT Rebate ${vatRebatePct}%${rebateCutPct > 0 ? ` (Cut -${rebateCutPct}% since ${cnSince})` : ''} on ${cnBasis}`;

  const taxVector: [number, number, number, number, number, number, number, number] = [
    Number((bcdPct / 100).toFixed(4)),
    Number((effectiveSwsOnCifPct / 100).toFixed(4)),
    Number((igstPct / 100).toFixed(4)),
    Number((totalEffectivePct / 150).toFixed(4)),
    Number((exportDutyPct / 100).toFixed(4)),
    Number((vatRebatePct / 100).toFixed(4)),
    Number((rebateCutPct / 100).toFixed(4)),
    rateBasis.toLowerCase().includes('kg') || rateBasis.toLowerCase().includes('mt') ? 1 : 0,
  ];

  return {
    hsnCode: cleanHsn,
    hsChapter: ch,
    indiaImportTax: {
      bcdPct,
      swsPct,
      effectiveSwsOnCifPct,
      igstPct,
      totalEffectivePct,
      taxType,
      rateBasis,
      additionalLevy,
      summaryLine: indiaSummary,
    },
    chinaExportTax: {
      exportDutyPct,
      vatRebatePct,
      rebateCutPct,
      taxType: cnTaxType,
      rateBasis: cnBasis,
      effectiveSince: cnSince || 'Standard',
      noticeRef: cnNotice,
      summaryLine: chinaSummary,
    },
    taxVector,
  };
}
