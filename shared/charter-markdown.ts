function normalizeTitleCompare(value: string): string {
  return value
    .replace(/^#{1,6}\s+/, '')
    .replace(/\*\*/g, '')
    .replace(/__+/g, '')
    .replace(/[:：]\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Normalizes synced Feishu charter markdown so container-depth indentation
 * cannot turn prose or lists into CommonMark code blocks, and removes a
 * redundant leading line when it merely repeats the chapter title.
 */
export function normalizeCharterMarkdown(raw: string, title?: string): string {
  const normalized = (raw || '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const output: string[] = [];
  let inFence = false;
  let fenceMarker = '';
  const listIndentStack: number[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    const fence = trimmed.match(/^(`{3,}|~{3,})/);
    if (fence) {
      if (!inFence) {
        inFence = true;
        fenceMarker = fence[1][0];
      } else if (trimmed.startsWith(fenceMarker.repeat(3))) {
        inFence = false;
        fenceMarker = '';
      }
      listIndentStack.length = 0;
      output.push(line);
      continue;
    }

    if (inFence) {
      output.push(line);
      continue;
    }

    if (!trimmed) {
      output.push('');
      continue;
    }

    const leading = line.match(/^([ \t]+)/)?.[1] ?? '';
    const indent = leading.replace(/\t/g, '  ').length;
    const isList = /^([-*+]\s|\d+\.\s)/.test(trimmed);

    if (isList) {
      while (listIndentStack.length && indent <= listIndentStack[listIndentStack.length - 1]) {
        listIndentStack.pop();
      }
      const level = Math.min(listIndentStack.length, 3);
      listIndentStack.push(indent);
      output.push('  '.repeat(level) + trimmed);
      continue;
    }

    listIndentStack.length = 0;
    output.push(trimmed);
  }

  if (title) {
    const target = normalizeTitleCompare(title);
    const firstNonEmpty = output.findIndex((line) => line.trim().length > 0);
    if (firstNonEmpty >= 0) {
      const candidate = normalizeTitleCompare(output[firstNonEmpty]);
      const hasMoreContent = output.slice(firstNonEmpty + 1).some((line) => line.trim().length > 0);
      if (target && candidate === target && hasMoreContent) {
        output.splice(firstNonEmpty, 1);
      }
    }
  }

  return output.join('\n').replace(/^\n+/, '').replace(/\n{3,}/g, '\n\n').trim();
}
