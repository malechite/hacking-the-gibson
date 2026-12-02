/** Word-wraps text to a column width. Blank runs collapse to one blank line. */
export function wrap(text: string, cols: number): string[] {
  const out: string[] = [];
  for (const raw of text.replace(/\r/g, '').replace(/\t/g, '  ').split('\n')) {
    let line = raw.replace(/\s+$/, '');
    if (!line) {
      if (out.length && out[out.length - 1] !== '') out.push('');
      continue;
    }
    while (line.length > cols) {
      let cut = line.lastIndexOf(' ', cols);
      if (cut < cols * 0.5) cut = cols;
      out.push(line.slice(0, cut));
      line = line.slice(cut).replace(/^ /, '');
    }
    out.push(line);
  }
  while (out.length && out[out.length - 1] === '') out.pop();
  return out;
}

/** Wraps and limits to `maxRows`, marking a cut with an ellipsis row. */
export function wrapClamped(text: string, cols: number, maxRows: number): string[] {
  const rows = wrap(text, cols);
  if (rows.length <= maxRows) return rows;
  return [...rows.slice(0, maxRows - 1), '…'];
}
