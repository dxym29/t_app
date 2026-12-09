const STRONG_PATTERNS = [
  { pattern: /\b(?:sexual intercourse|explicit sexual|oral sex|anal sex|sexual penetration)\b/iu, weight: 5 },
  { pattern: /\b(?:masturbat\w*|orgasm\w*|intercourse|genitals?|pornograph\w*|ejaculat\w*|penetrat\w*)\b/iu, weight: 4 },
  { pattern: /\b(?:sexually explicit|sexual act|sexual activity|having sex)\b/iu, weight: 4 },
  { pattern: /(?:性交|做爱|做愛|性爱|性愛|自慰|高潮|阴茎|陰莖|阴道|陰道|生殖器|性器官)/u, weight: 4 }
];

const SUPPORTING_PATTERNS = [
  { pattern: /\bnude\b/iu, weight: 1.5 },
  { pattern: /\bnaked\b/iu, weight: 1.5 },
  { pattern: /\berotic\b/iu, weight: 1.5 },
  { pattern: /\baroused\b/iu, weight: 1.5 },
  { pattern: /\bundress(?:ing)?\b/iu, weight: 1.5 },
  { pattern: /\bmoan(?:ed|ing)?\b/iu, weight: 1.5 },
  { pattern: /\bbreasts?\b/iu, weight: 1.5 },
  { pattern: /裸体/u, weight: 1.5 },
  { pattern: /裸體/u, weight: 1.5 },
  { pattern: /裸露/u, weight: 1.5 },
  { pattern: /呻吟/u, weight: 1.5 },
  { pattern: /挑逗/u, weight: 1.5 },
  { pattern: /乳房/u, weight: 1.5 },
  { pattern: /胸部/u, weight: 1.5 }
];

export function scoreParagraph(text) {
  let score = 0;
  let hasStrongSignal = false;
  let supporting = 0;
  for (const item of STRONG_PATTERNS) {
    if (item.pattern.test(text)) {
      score += item.weight;
      hasStrongSignal = true;
    }
  }
  for (const item of SUPPORTING_PATTERNS) {
    if (item.pattern.test(text)) {
      score += item.weight;
      supporting++;
    }
  }
  if (supporting === 1 && !hasStrongSignal) score = 0;
  return { score, risk: score >= 3, level: score >= 4 ? 'high' : score >= 3 ? 'medium' : 'low' };
}

export function scanNsfwParagraphs(source) {
  const raw = String(source ?? '');
  const split = raw.split(/(\r?\n[ \t]*\r?\n+)/);
  let id = 0;
  const parts = split.map((text, index) => {
    if (index % 2 === 1) return { type: 'separator', text };
    if (!text.trim()) return { type: 'raw', text };
    return { type: 'paragraph', id: ++id, text, ...scoreParagraph(text) };
  });
  return { parts, paragraphs: parts.filter(part => part.type === 'paragraph') };
}
