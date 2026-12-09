const DEFAULT_OPTIONS = {
  maxParagraphLength: 250,
  maxConsecutiveSentenceEndings: 3,
};

const SENTENCE_ENDINGS = ['ませんでした', 'ました', 'でした', 'ません', 'です', 'ます', 'した'];
const CLOSING_CLICHE_RE = /参考になれば[*_\s]*(?:幸い|嬉しい|うれしい)[*_\s]*です/g;
const FULLWIDTH_COLON_RE = /：/g;
const ZENN_CONTAINER_LINE_RE = /^:::.*$/gm;
const ZENN_CONTAINER_KEYWORD_RE = /^:{3,}(?:message(?:[ \t]+alert)?|details)?/gm;
const ZENN_EMBED_LINE_RE = /^@\[[a-z0-9_-]+\]\([^\n]+\)[ \t]*$/gm;
const BARE_URL_RE = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/g;
const FRONT_MATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const ARTICLE_PATH_RE = /(?:^|[\\/])articles[\\/][^\\/]+\.md$/;
const PUBLISHED_AT_RE = /^(\d{4})-(\d{2})-(\d{2})(?:\s(\d{2}):(\d{2}))?$/;
const BLOCK_SCALAR_HEADER_RE = /^([|>])(?:([+-])(\d+)?|(\d+)([+-])?)?$/;
const INVALID_TOPIC_CHAR_RE = /[ -/:-@[-`{-~]/;
const PUBLICATION_NAME_RE = /^[0-9a-z_]{2,15}$/;
const YAML_NUMBER_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const RGI_EMOJI_RE = /^\p{RGI_Emoji}$/v;
const GRAPHEME_SEGMENTER = new Intl.Segmenter('und', { granularity: 'grapheme' });

const BRACKET_GROUP_BY_OPEN = new Map([
  ['「', 'kagi'],
  ['『', 'double-kagi'],
  ['（', 'paren'],
  ['(', 'paren'],
  ['【', 'sumi'],
]);
const BRACKET_GROUP_BY_CLOSE = new Map([
  ['」', 'kagi'],
  ['』', 'double-kagi'],
  ['）', 'paren'],
  [')', 'paren'],
  ['】', 'sumi'],
]);
const SENTENCE_DELIMITERS = new Set(['。', '！', '？', '!', '?']);
const TRAILING_SENTENCE_DELIMITERS = new Set(['。', '！', '？', '!', '?']);

function trimTrailingUnbalancedParens(url) {
  let end = url.length;
  let balance = 0;
  for (const ch of url) {
    if (ch === '(') balance++;
    else if (ch === ')') balance--;
  }
  while (end > 0 && balance < 0) {
    let cursor = end;
    while (cursor > 0 && /[.,:;!?]/.test(url[cursor - 1])) {
      cursor--;
    }
    if (cursor > 0 && url[cursor - 1] === ')') {
      end = cursor - 1;
      balance++;
    } else {
      break;
    }
  }
  return url.slice(0, end);
}

function maskRange(chars, start, end) {
  for (let i = Math.max(0, start); i < Math.min(chars.length, end); i++) {
    if (chars[i] !== '\n') {
      chars[i] = ' ';
    }
  }
}

function maskPattern(chars, text, regex) {
  for (const match of text.matchAll(regex)) {
    maskRange(chars, match.index, match.index + match[0].length);
  }
}

function maskBareUrls(chars, text) {
  for (const match of text.matchAll(BARE_URL_RE)) {
    const trimmed = trimTrailingUnbalancedParens(match[0]);
    maskRange(chars, match.index, match.index + trimmed.length);
  }
}

function walkChildren(node, visitor) {
  if (!node || !Array.isArray(node.children)) return;
  for (const child of node.children) {
    visitor(child);
    walkChildren(child, visitor);
  }
}

function getMatchRanges(text, regex) {
  return [...text.matchAll(regex)].map((match) => [match.index, match.index + match[0].length]);
}

function stripRangesFromText(text, rangeStart, excludedRanges) {
  let result = '';
  for (let i = 0; i < text.length; i++) {
    const offset = rangeStart + i;
    const excluded = excludedRanges.some(([start, end]) => offset >= start && offset < end);
    if (!excluded) result += text[i];
  }
  return result;
}

function stripExcludedLines(value, rawSlice, rangeStart, excludedRanges) {
  if (excludedRanges.length === 0) return value;
  const rawLines = rawSlice.split('\n');
  const valueLines = value.split('\n');
  if (rawLines.length !== valueLines.length) {
    return stripRangesFromText(value, rangeStart, excludedRanges);
  }
  let offset = rangeStart;
  const kept = [];
  for (let i = 0; i < rawLines.length; i++) {
    const lineEnd = offset + rawLines[i].length;
    const excluded =
      rawLines[i].length > 0 &&
      excludedRanges.some(([start, end]) => offset >= start && lineEnd <= end);
    if (!excluded) kept.push(valueLines[i]);
    offset = lineEnd + 1;
  }
  return kept.join('\n');
}

function buildMaskedProse(node, raw) {
  const chars = raw.split('');
  const baseStart = node.range[0];

  maskPattern(chars, raw, ZENN_CONTAINER_KEYWORD_RE);
  maskPattern(chars, raw, ZENN_EMBED_LINE_RE);

  walkChildren(node, (child) => {
    if (
      child.type === 'Code' ||
      child.type === 'Html' ||
      child.type === 'Image' ||
      child.type === 'footnoteReference'
    ) {
      maskRange(chars, child.range[0] - baseStart, child.range[1] - baseStart);
      return;
    }
    if (child.type === 'Link' && Array.isArray(child.children)) {
      const linkStart = child.range[0] - baseStart;
      const linkEnd = child.range[1] - baseStart;
      const lastChild = child.children[child.children.length - 1];
      const textEnd = lastChild ? lastChild.range[1] - baseStart : linkStart;
      maskRange(chars, textEnd, linkEnd);
    }
  });

  maskBareUrls(chars, chars.join(''));

  return chars.join('');
}

function collectVisibleParagraphText(node, raw) {
  const baseStart = node.range[0];
  const excludedRanges = [
    ...getMatchRanges(raw, ZENN_EMBED_LINE_RE),
    ...getMatchRanges(raw, ZENN_CONTAINER_LINE_RE),
  ];
  const parts = [];

  function isWithinExcluded(start, end) {
    return excludedRanges.some(([exStart, exEnd]) => start >= exStart && end <= exEnd);
  }

  function visit(current) {
    if (current.type === 'Html' || current.type === 'Image') return;
    if (current.type === 'Break') {
      parts.push('\n');
      return;
    }
    if (current.type === 'Str' || current.type === 'Code') {
      const value = current.value ?? '';
      const relStart = current.range[0] - baseStart;
      const relEnd = current.range[1] - baseStart;
      if (current.type === 'Str') {
        parts.push(
          stripExcludedLines(value, raw.slice(relStart, relEnd), relStart, excludedRanges),
        );
      } else if (!isWithinExcluded(relStart, relEnd)) {
        parts.push(value);
      }
      return;
    }
    if (Array.isArray(current.children)) {
      for (const child of current.children) {
        visit(child);
      }
    }
  }

  visit(node);

  return parts
    .join('')
    .replace(BARE_URL_RE, (match) => match.slice(trimTrailingUnbalancedParens(match).length))
    .replace(/\s+/g, '');
}

function splitSentences(text) {
  const sentences = [];
  const bracketStack = [];
  let start = 0;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const openGroup = BRACKET_GROUP_BY_OPEN.get(ch);
    const closeGroup = BRACKET_GROUP_BY_CLOSE.get(ch);
    if (openGroup) {
      bracketStack.push(openGroup);
    } else if (closeGroup) {
      const idx = bracketStack.lastIndexOf(closeGroup);
      if (idx !== -1) bracketStack.length = idx;
    } else if (bracketStack.length === 0 && SENTENCE_DELIMITERS.has(ch)) {
      while (i + 1 < text.length && TRAILING_SENTENCE_DELIMITERS.has(text[i + 1])) {
        i++;
      }
      const slice = text.slice(start, i + 1);
      if (slice.trim().length > 0) {
        sentences.push({ text: slice, startIndex: start });
      }
      start = i + 1;
    }
  }

  const rest = text.slice(start);
  if (rest.trim().length > 0) {
    sentences.push({ text: rest, startIndex: start });
  }

  return sentences;
}

function stripTrailingParentheticals(text) {
  let result = text;
  while (result.length > 0) {
    const trimmed = result.replace(/\s+$/, '');
    const last = trimmed[trimmed.length - 1];
    const open = last === '）' ? '（' : last === ')' ? '(' : null;
    if (!open) break;
    let depth = 0;
    let matchStart = -1;
    for (let i = trimmed.length - 1; i >= 0; i--) {
      if (trimmed[i] === last) depth++;
      else if (trimmed[i] === open) {
        depth--;
        if (depth === 0) {
          matchStart = i;
          break;
        }
      }
    }
    if (matchStart <= 0) break;
    result = trimmed.slice(0, matchStart);
  }
  return result;
}

function extractSentenceEnding(sentence) {
  let normalized = sentence
    .trim()
    .replace(/[。！？!?…\s」』\]*_~\p{Extended_Pictographic}️]+$/u, '');
  normalized = stripTrailingParentheticals(normalized).replace(/[。！？!?…\s」』）)\]*_~]+$/, '');
  for (const ending of SENTENCE_ENDINGS) {
    if (normalized.endsWith(ending)) {
      return ending;
    }
  }
  return null;
}

function firstNonWhitespaceIndex(text, offset) {
  const match = text.match(/\S/);
  return match ? offset + match.index : offset;
}

function findHeadingStructureErrors(headings) {
  const errors = [];

  for (let i = 0; i < headings.length; i++) {
    // 最初の見出しは記事タイトル（H1）の次として比べる
    const prevDepth = headings[i - 1]?.depth ?? 1;
    const current = headings[i];
    if (current.depth - prevDepth >= 2) {
      errors.push({
        node: current.node,
        message: `H${prevDepth} の次に H${current.depth} があり、見出しの段が飛んでいます。H${prevDepth + 1} にしてください。`,
      });
    }
  }

  const childrenByParent = new Map();
  const ancestors = [];
  for (const heading of headings) {
    while (ancestors.length > 0 && ancestors[ancestors.length - 1].depth >= heading.depth) {
      ancestors.pop();
    }
    const parent = ancestors[ancestors.length - 1] ?? null;
    if (heading.depth <= 4 && heading.depth === (parent?.depth ?? 1) + 1) {
      if (!childrenByParent.has(parent)) childrenByParent.set(parent, []);
      childrenByParent.get(parent).push(heading);
    }
    ancestors.push(heading);
  }

  for (const [parent, children] of childrenByParent) {
    if (children.length !== 1) continue;
    const [child] = children;
    const owner = parent ? `H${parent.depth}「${parent.text}」の下` : '記事';
    errors.push({
      node: child.node,
      message: `${owner}の H${child.depth} が 1 つだけです。見出しを外して本文に続けるか、同じ段の見出しを増やしてください。`,
    });
  }

  return errors;
}

function stripYamlComment(text) {
  const trimmedStart = text.trimStart();
  if (trimmedStart.length === 0) return { text: '', unterminated: false };
  const first = trimmedStart[0];

  if (first === "'" || first === '"') {
    for (let i = 1; i < trimmedStart.length; i++) {
      const ch = trimmedStart[i];
      if (first === "'") {
        if (ch === "'" && trimmedStart[i + 1] === "'") {
          i++;
        } else if (ch === "'") {
          const rest = trimmedStart.slice(i + 1).trim();
          if (rest.length > 0 && !rest.startsWith('#')) {
            return { text: '', unterminated: true };
          }
          return { text: trimmedStart.slice(0, i + 1), unterminated: false };
        }
      } else {
        if (ch === '\\') {
          i++;
        } else if (ch === '"') {
          const rest = trimmedStart.slice(i + 1).trim();
          if (rest.length > 0 && !rest.startsWith('#')) {
            return { text: '', unterminated: true };
          }
          return { text: trimmedStart.slice(0, i + 1), unterminated: false };
        }
      }
    }
    return { text: '', unterminated: true };
  }

  for (let i = 0; i < trimmedStart.length; i++) {
    if (trimmedStart[i] === '#' && (i === 0 || /\s/.test(trimmedStart[i - 1]))) {
      return { text: trimmedStart.slice(0, i).trim(), unterminated: false };
    }
  }
  return { text: trimmedStart.trim(), unterminated: false };
}

function stripFlowLineComment(text) {
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote === "'") {
      if (ch === "'" && text[i + 1] === "'") {
        i++;
      } else if (ch === "'") {
        quote = null;
      }
    } else if (quote === '"') {
      if (ch === '\\') {
        i++;
      } else if (ch === '"') {
        quote = null;
      }
    } else if ((ch === "'" || ch === '"') && (i === 0 || /[\s,[]/.test(text[i - 1]))) {
      quote = ch;
    } else if (ch === '#' && (i === 0 || /\s/.test(text[i - 1]))) {
      return text.slice(0, i).trim();
    }
  }
  return text.trim();
}

function findFlowArrayCloseIndex(text) {
  let quote = null;
  for (let i = 1; i < text.length; i++) {
    const ch = text[i];
    if (quote === "'") {
      if (ch === "'" && text[i + 1] === "'") {
        i++;
      } else if (ch === "'") {
        quote = null;
      }
    } else if (quote === '"') {
      if (ch === '\\') {
        i++;
      } else if (ch === '"') {
        quote = null;
      }
    } else if ((ch === "'" || ch === '"') && (i === 0 || /[\s,[]/.test(text[i - 1]))) {
      quote = ch;
    } else if (ch === ']') {
      return i;
    }
  }
  return -1;
}

function parseYamlScalar(rawValue) {
  const { text: cleaned, unterminated } = stripYamlComment(rawValue);
  if (unterminated) return { kind: 'invalid', value: null };
  if (cleaned.length === 0) return { kind: 'empty', value: '' };
  if (cleaned.startsWith("'") && cleaned.endsWith("'") && cleaned.length >= 2) {
    return { kind: 'string', value: cleaned.slice(1, -1).replace(/''/g, "'") };
  }
  if (cleaned.startsWith('"') && cleaned.endsWith('"') && cleaned.length >= 2) {
    try {
      return { kind: 'string', value: JSON.parse(cleaned) };
    } catch {
      return { kind: 'invalid', value: null };
    }
  }
  if (cleaned === 'null' || cleaned === '~') {
    return { kind: 'null', value: null };
  }
  if (cleaned === 'true' || cleaned === 'false') {
    return { kind: 'boolean', value: cleaned === 'true' };
  }
  if (YAML_NUMBER_RE.test(cleaned)) {
    return { kind: 'number', value: Number(cleaned) };
  }
  return { kind: 'string', value: cleaned };
}

function splitYamlInlineArray(inner) {
  const items = [];
  let current = '';
  let quote = null;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote === "'") {
      current += ch;
      if (ch === "'" && inner[i + 1] === "'") {
        current += inner[++i];
      } else if (ch === "'") {
        quote = null;
      }
    } else if (quote === '"') {
      current += ch;
      if (ch === '\\' && i + 1 < inner.length) {
        current += inner[++i];
      } else if (ch === '"') {
        quote = null;
      }
    } else if ((ch === "'" || ch === '"') && current.trim().length === 0) {
      quote = ch;
      current += ch;
    } else if (ch === ',') {
      items.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (quote !== null) {
    return null;
  }
  if (current.trim().length > 0) {
    items.push(current.trim());
  }
  return items;
}

function parseBlockScalar(lines, startIndex, startOffset, headerMatch, lineByteLength) {
  const style = headerMatch[1];
  const chomp = headerMatch[2] ?? headerMatch[5] ?? '';
  const explicitIndent = headerMatch[3] ?? headerMatch[4];
  let indent = explicitIndent ? Number(explicitIndent) : null;

  const rawBlockLines = [];
  let lookahead = startIndex;
  let nextOffset = startOffset;
  let lastConsumedIndex = startIndex - 1;
  let lastConsumedOffset = startOffset;

  while (lookahead < lines.length) {
    const line = lines[lookahead];
    const stepOffset = nextOffset + lineByteLength(line, nextOffset);
    const leadingSpaces = line.match(/^ */)[0].length;
    const isBlank = leadingSpaces === line.length;

    if (isBlank) {
      rawBlockLines.push({ blank: true, text: line });
      lastConsumedIndex = lookahead;
      lastConsumedOffset = stepOffset;
      nextOffset = stepOffset;
      lookahead++;
      continue;
    }

    if (indent === null) {
      if (leadingSpaces === 0) break;
      indent = leadingSpaces;
    }
    if (leadingSpaces < indent) break;

    rawBlockLines.push({ blank: false, text: line.slice(indent) });
    lastConsumedIndex = lookahead;
    lastConsumedOffset = stepOffset;
    nextOffset = stepOffset;
    lookahead++;
  }

  let trailingBlanks = 0;
  while (rawBlockLines.length > 0 && rawBlockLines[rawBlockLines.length - 1].blank) {
    rawBlockLines.pop();
    trailingBlanks++;
  }

  let content = '';
  if (rawBlockLines.length > 0) {
    if (style === '|') {
      content = rawBlockLines.map((l) => (l.blank ? '' : l.text)).join('\n');
    } else {
      let result = '';
      let prevWasContent = false;
      let pendingBlanks = 0;
      for (const entry of rawBlockLines) {
        if (entry.blank) {
          pendingBlanks++;
        } else {
          if (pendingBlanks > 0) {
            result += '\n'.repeat(pendingBlanks);
            pendingBlanks = 0;
          } else if (prevWasContent) {
            result += ' ';
          }
          result += entry.text;
          prevWasContent = true;
        }
      }
      content = result;
    }
    if (chomp === '') {
      content += '\n';
    } else if (chomp === '+') {
      content += '\n'.repeat(1 + trailingBlanks);
    }
  } else if (chomp === '+' && trailingBlanks > 0) {
    content = '\n'.repeat(trailingBlanks);
  }

  return {
    value: content,
    lastConsumedIndex,
    lastConsumedOffset,
  };
}

function parseFrontMatter(source) {
  const match = source.match(FRONT_MATTER_RE);
  if (!match) return null;
  const openLen = source.indexOf('\n') + 1;
  const body = match[1];
  const lines = body.split(/\r?\n/);
  const fields = new Map();
  const syntaxErrors = [];
  let offset = openLen;

  const lineByteLength = (line, startOffset) =>
    line.length + (source[startOffset + line.length] === '\r' ? 2 : 1);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineStart = offset;
    offset += lineByteLength(line, lineStart);

    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue;

    const missingSpaceMatch = line.match(/^([A-Za-z0-9_]+):[^\s]/);
    if (missingSpaceMatch) {
      syntaxErrors.push({
        index: lineStart,
        message: `front matter の「${missingSpaceMatch[1]}:」の直後に半角スペースを入れてください。`,
      });
      fields.set(missingSpaceMatch[1], { kind: 'syntax-error', value: null, index: lineStart });
      continue;
    }

    const keyMatch = line.match(/^([A-Za-z0-9_]+):(?:\s+(.*)|\s*)$/);
    if (!keyMatch) continue;

    const [, key, rawRest = ''] = keyMatch;
    const trimmedRest = rawRest.trimStart();

    if (trimmedRest.startsWith('[')) {
      let combined = stripFlowLineComment(trimmedRest);
      let closeIdx = findFlowArrayCloseIndex(combined);
      let lookahead = i + 1;
      let nextOffset = offset;
      while (closeIdx === -1 && lookahead < lines.length) {
        const nextLine = lines[lookahead];
        const nextFragment = stripFlowLineComment(nextLine);
        if (nextFragment.length > 0) {
          combined += ` ${nextFragment}`;
          closeIdx = findFlowArrayCloseIndex(combined);
        }
        nextOffset += lineByteLength(nextLine, nextOffset);
        lookahead++;
      }
      if (closeIdx === -1) {
        fields.set(key, { kind: 'invalid', value: null, index: lineStart });
      } else {
        const trailing = combined.slice(closeIdx + 1).trim();
        const inner = combined.slice(1, closeIdx).trim();
        const rawItems = inner.length === 0 ? [] : splitYamlInlineArray(inner);
        if (trailing.length > 0 || rawItems === null) {
          fields.set(key, { kind: 'invalid', value: null, index: lineStart });
        } else {
          const items = rawItems.map((item) => parseYamlScalar(item));
          fields.set(key, { kind: 'array', value: items, index: lineStart });
        }
      }
      i = lookahead - 1;
      offset = nextOffset;
      continue;
    }

    const { text: cleanedRest } = stripYamlComment(rawRest);
    const blockHeaderMatch = cleanedRest.match(BLOCK_SCALAR_HEADER_RE);
    if (blockHeaderMatch) {
      const parsed = parseBlockScalar(lines, i + 1, offset, blockHeaderMatch, lineByteLength);
      fields.set(key, { kind: 'string', value: parsed.value, index: lineStart });
      i = parsed.lastConsumedIndex;
      offset = parsed.lastConsumedOffset;
      continue;
    }

    if (cleanedRest.length === 0) {
      const blockItems = [];
      let lookahead = i + 1;
      let nextOffset = offset;
      let lastConsumedIndex = i;
      let lastConsumedOffset = offset;
      while (lookahead < lines.length) {
        const nextLine = lines[lookahead];
        const nextTrimmed = nextLine.trim();
        const stepOffset = nextOffset + lineByteLength(nextLine, nextOffset);
        if (nextTrimmed.length === 0 || nextTrimmed.startsWith('#')) {
          nextOffset = stepOffset;
          lookahead++;
          continue;
        }
        const itemMatch = nextLine.match(/^\s*-(?:\s+(.*)|\s*)$/);
        if (!itemMatch) break;
        const itemValue = itemMatch[1] ?? '';
        blockItems.push(
          itemValue.length === 0 ? { kind: 'null', value: null } : parseYamlScalar(itemValue),
        );
        lastConsumedIndex = lookahead;
        lastConsumedOffset = stepOffset;
        nextOffset = stepOffset;
        lookahead++;
      }
      if (blockItems.length > 0) {
        fields.set(key, { kind: 'array', value: blockItems, index: lineStart });
        i = lastConsumedIndex;
        offset = lastConsumedOffset;
        continue;
      }
    }

    const scalar = parseYamlScalar(rawRest);
    fields.set(key, { ...scalar, index: lineStart });
  }

  return { fields, syntaxErrors };
}

function isSingleEmoji(value) {
  const segments = [...GRAPHEME_SEGMENTER.segment(value)].map((s) => s.segment);
  if (segments.length !== 1) return false;
  return RGI_EMOJI_RE.test(segments[0]) || /\p{Extended_Pictographic}/u.test(segments[0]);
}

function parsePublishedAtDate(value) {
  const match = value.match(PUBLISHED_AT_RE);
  if (!match) return null;
  const [, y, m, d, hh = '00', mm = '00'] = match;
  const year = Number(y);
  const month = Number(m);
  const day = Number(d);
  const hour = Number(hh);
  const minute = Number(mm);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) {
    return null;
  }
  const calendarCheck = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day ||
    calendarCheck.getUTCHours() !== hour ||
    calendarCheck.getUTCMinutes() !== minute
  ) {
    return null;
  }
  return new Date(Date.UTC(year, month - 1, day, hour - 9, minute));
}

function findFrontMatterErrors(source, filePath) {
  const parsed = parseFrontMatter(source);
  if (!parsed) {
    if (filePath && ARTICLE_PATH_RE.test(filePath)) {
      return [{ index: 0, message: '記事の先頭に Zenn の front matter を記述してください。' }];
    }
    return [];
  }

  const { fields, syntaxErrors } = parsed;
  const errors = [...syntaxErrors];
  const push = (index, message) => errors.push({ index, message });

  const title = fields.get('title');
  if (title?.kind !== 'syntax-error') {
    if (!title || title.kind !== 'string' || title.value.length === 0) {
      push(title?.index ?? 0, 'title（タイトル）を文字列で入力してください。');
    } else if (title.value.length > 70) {
      push(title.index, `タイトルは 70 字以内にしてください（現在 ${title.value.length} 字）。`);
    }
  }

  const emoji = fields.get('emoji');
  if (emoji?.kind !== 'syntax-error') {
    if (!emoji || emoji.kind !== 'string' || emoji.value.length === 0) {
      push(emoji?.index ?? 0, 'アイキャッチとなる emoji（絵文字）を指定してください。');
    } else if (!isSingleEmoji(emoji.value)) {
      push(emoji.index, '絵文字（emoji）は 1 つだけ指定してください。');
    }
  }

  const type = fields.get('type');
  if (type?.kind !== 'syntax-error') {
    if (!type || type.kind !== 'string' || (type.value !== 'tech' && type.value !== 'idea')) {
      push(type?.index ?? 0, 'type には tech もしくは idea を指定してください。');
    }
  }

  const tags = fields.get('tags') ?? fields.get('tag');
  if (tags && tags.kind !== 'syntax-error') {
    push(tags.index, 'tags ではなく topics を使ってください。');
  }

  const topics = fields.get('topics');
  if (topics && topics.kind !== 'syntax-error') {
    if (topics.kind !== 'array') {
      push(topics.index, 'topics は配列で指定してください。');
    } else {
      if (topics.value.length > 5) {
        push(
          topics.index,
          `topics は最大 5 つまで指定できます（現在 ${topics.value.length} つ）。`,
        );
      }
      const nonStringOrEmpty = topics.value.some(
        (item) => item.kind !== 'string' || item.value.length === 0,
      );
      if (nonStringOrEmpty) {
        push(topics.index, 'topics はすべて空でない文字列で指定してください。');
      } else {
        const tooLong = topics.value.find((item) => item.value.length > 18);
        if (tooLong) {
          push(
            topics.index,
            `topics は 18 字以内にしてください（「${tooLong.value}」は ${tooLong.value.length} 字）。`,
          );
        }
        const invalidChar = topics.value.find((item) => INVALID_TOPIC_CHAR_RE.test(item.value));
        if (invalidChar) {
          push(topics.index, `topics に記号やスペースは使えません（「${invalidChar.value}」）。`);
        }
      }
    }
  }

  const published = fields.get('published');
  if (published?.kind !== 'syntax-error') {
    if (!published || published.kind !== 'boolean') {
      push(published?.index ?? 0, 'published はクォートなしの true か false で指定してください。');
    }
  }

  const publishedAt = fields.get('published_at');
  if (
    publishedAt &&
    publishedAt.kind !== 'syntax-error' &&
    publishedAt.kind !== 'empty' &&
    publishedAt.kind !== 'null'
  ) {
    const parsedDate =
      publishedAt.kind === 'string' ? parsePublishedAtDate(publishedAt.value) : null;
    if (!parsedDate) {
      push(
        publishedAt.index,
        'published_at は実在する YYYY-MM-DD または YYYY-MM-DD hh:mm で指定してください。',
      );
    } else if (
      published?.kind === 'boolean' &&
      !published.value &&
      parsedDate.getTime() > Date.now()
    ) {
      push(
        publishedAt.index,
        'published_at に未来の日時を指定する場合は published: true にしてください。',
      );
    }
  }

  const publicationName = fields.get('publication_name');
  if (
    publicationName &&
    publicationName.kind !== 'syntax-error' &&
    publicationName.kind !== 'empty' &&
    publicationName.kind !== 'null'
  ) {
    if (publicationName.kind !== 'string' || !PUBLICATION_NAME_RE.test(publicationName.value)) {
      push(
        publicationName.index,
        'publication_name は小文字の半角英数字とアンダースコア 2〜15 字で指定してください。',
      );
    }
  }

  return errors;
}

function parseCodeBlockLang(raw) {
  const firstLine = raw.split(/\r?\n/, 1)[0] ?? '';
  const match = firstLine.match(/^ {0,3}(?:`{3,}|~{3,})([^\r\n]*)/);
  if (!match) return '';
  const info = match[1].trim();
  if (info.length === 0) return '';
  const separatorIndex = info.indexOf(':');
  const langInfo = separatorIndex > -1 ? info.slice(0, separatorIndex) : info;
  const langNames = langInfo.split(' ').filter((name) => name.length > 0);
  const hasDiff = langNames.includes('diff');
  const langName = hasDiff ? langNames.find((name) => name !== 'diff') : langNames[0];
  return (langName ?? '').toLowerCase();
}

export default function zennProseRule(context, userOptions = {}) {
  const { Syntax, RuleError, report, getSource, getFilePath } = context;
  const options = { ...DEFAULT_OPTIONS, ...userOptions };
  let blockquoteDepth = 0;
  const headings = [];

  function checkProhibitedExpressions(node, maskedText) {
    const raw = getSource(node);
    const quotedLinkTitleRanges = [];
    walkChildren(node, (child) => {
      const start = child.range[0] - node.range[0];
      // 裸の URL も Link になり、後ろの全角文字まで範囲に含むので、[...](...) の形だけにする
      if (child.type === 'Link' && raw[start] === '[') {
        quotedLinkTitleRanges.push([start, child.range[1] - node.range[0]]);
      }
    });

    for (const match of maskedText.matchAll(FULLWIDTH_COLON_RE)) {
      const isInQuotedLinkTitle = quotedLinkTitleRanges.some(
        ([start, end]) => match.index >= start && match.index < end,
      );
      if (isInQuotedLinkTitle) continue;
      report(
        node,
        new RuleError('全角コロン「：」ではなく半角コロン「:」を使ってください。', {
          index: match.index,
        }),
      );
    }

    for (const match of maskedText.matchAll(CLOSING_CLICHE_RE)) {
      report(
        node,
        new RuleError(
          `定型クロージング「${match[0]}」は避け、具体的な次の一歩や問いかけを書いてください。`,
          { index: match.index },
        ),
      );
    }
  }

  return {
    [Syntax.Document](node) {
      for (const { index, message } of findFrontMatterErrors(getSource(node), getFilePath())) {
        report(node, new RuleError(message, { index }));
      }
    },
    [Syntax.BlockQuote]() {
      blockquoteDepth++;
    },
    [`${Syntax.BlockQuote}:exit`]() {
      blockquoteDepth--;
    },
    [`${Syntax.Document}:exit`]() {
      for (const { node, message } of findHeadingStructureErrors(headings)) {
        report(node, new RuleError(message));
      }
    },
    [Syntax.Header](node) {
      if (blockquoteDepth > 0) return;

      headings.push({
        node,
        depth: node.depth,
        text: getSource(node).replace(/^#+\s*/, ''),
      });

      if (node.depth >= 5) {
        report(
          node,
          new RuleError(`H${node.depth} 見出しは使わず、H2〜H4 の階層に整理してください。`),
        );
      }

      const masked = buildMaskedProse(node, getSource(node));
      checkProhibitedExpressions(node, masked);
    },
    [Syntax.Paragraph](node) {
      if (blockquoteDepth > 0) return;

      const raw = getSource(node);
      const visibleLength = [...collectVisibleParagraphText(node, raw)].length;
      if (visibleLength > options.maxParagraphLength) {
        report(
          node,
          new RuleError(
            `1 段落が ${visibleLength} 字あります（上限 ${options.maxParagraphLength} 字）。段落を分割してください。`,
          ),
        );
      }

      const masked = buildMaskedProse(node, raw);
      checkProhibitedExpressions(node, masked);

      const sentences = splitSentences(masked);
      const zennBlockBoundaries = getMatchRanges(raw, ZENN_CONTAINER_LINE_RE);
      let prevEnding = null;
      let streak = 0;

      for (const sentence of sentences) {
        const sentenceEnd = sentence.startIndex + sentence.text.length;
        const boundary = zennBlockBoundaries.find(
          ([start]) => start >= sentence.startIndex && start < sentenceEnd,
        );
        if (boundary) {
          prevEnding = null;
          streak = 0;
          const isDetailsTitle = masked.slice(boundary[1], sentenceEnd).trim() === '';
          if (isDetailsTitle) continue;
        }
        const ending = extractSentenceEnding(sentence.text);
        if (ending && ending === prevEnding) {
          streak++;
        } else if (ending) {
          prevEnding = ending;
          streak = 1;
        } else {
          prevEnding = null;
          streak = 0;
        }

        if (streak >= options.maxConsecutiveSentenceEndings) {
          report(
            node,
            new RuleError(
              `文末「${ending}」が ${streak} 回連続しています。語尾に変化をつけてください。`,
              { index: firstNonWhitespaceIndex(sentence.text, sentence.startIndex) },
            ),
          );
        }
      }
    },
    [Syntax.TableCell](node) {
      if (blockquoteDepth > 0) return;
      const masked = buildMaskedProse(node, getSource(node));
      checkProhibitedExpressions(node, masked);
    },
    [Syntax.CodeBlock](node) {
      if (blockquoteDepth > 0 || !node.lang) return;
      if (parseCodeBlockLang(getSource(node)) === 'mermaid') {
        report(
          node,
          new RuleError(
            'Mermaid コードブロックはダークモード時に視認性が落ちるため、archify の light テーマ PNG 画像に置き換えてください。',
          ),
        );
      }
    },
  };
}
