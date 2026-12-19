'use strict';
/* Minimal markdown for assistant replies — builds DOM nodes only, never
   innerHTML with model text. Supported: paragraphs, **bold**, *emphasis*
   (rendered as bold — the brand ships no italics), `inline code`, fenced
   code blocks with a hover Copy, ordered/unordered lists (2-space-indent
   nesting), and [links](https://…) with rel=noopener target=_blank.
   javascript:/data: schemes are dropped to plain text. */
(function () {
  const FENCE = /^```/;
  const ORDERED = /^\s*\d+[.)]\s+/;
  const BULLET = /^\s*[-*•]\s+/;
  const LIST_ITEM = /^(\s*)(?:(\d+)[.)]|[-*•])\s+(.*)$/;
  const HEADING = /^(#{1,6})\s+(.*)$/;
  const INLINE_SRC = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)|(\[[^\]\n]+\]\([^)\n\s]+\))/.source;
  const SAFE_LINK = /^(https?:|mailto:)/i;

  function appendInline(text, parent, doc) {
    // Fresh regex per call — recursion into bold/em must not share lastIndex.
    const re = new RegExp(INLINE_SRC, 'g');
    let last = 0;
    let m;
    while ((m = re.exec(text))) {
      if (m.index > last) parent.append(doc.createTextNode(text.slice(last, m.index)));
      const tok = m[0];
      if (m[1]) {
        const code = doc.createElement('code');
        code.className = 'md-code';
        code.textContent = tok.slice(1, -1);
        parent.append(code);
      } else if (m[2]) {
        const strong = doc.createElement('strong');
        appendInline(tok.slice(2, -2), strong, doc);
        parent.append(strong);
      } else if (m[3]) {
        // *emphasis* renders as bold weight — Porcelain ships no italics.
        const strong = doc.createElement('strong');
        strong.className = 'md-em';
        appendInline(tok.slice(1, -1), strong, doc);
        parent.append(strong);
      } else if (m[4]) {
        const label = tok.slice(1, tok.indexOf(']'));
        const href = tok.slice(tok.indexOf(']') + 2, -1);
        if (SAFE_LINK.test(href)) {
          const a = doc.createElement('a');
          a.setAttribute('href', href);
          a.setAttribute('target', '_blank');
          a.setAttribute('rel', 'noopener noreferrer');
          a.className = 'md-link';
          a.textContent = label;
          parent.append(a);
        } else {
          parent.append(doc.createTextNode(label));
        }
      }
      last = m.index + tok.length;
    }
    if (last < text.length) parent.append(doc.createTextNode(text.slice(last)));
  }

  function codeBlock(lines, doc) {
    const wrap = doc.createElement('div');
    wrap.className = 'md-block';
    const pre = doc.createElement('pre');
    const code = doc.createElement('code');
    code.textContent = lines.join('\n');
    pre.append(code);
    const copy = doc.createElement('button');
    copy.type = 'button';
    copy.className = 'code-copy';
    copy.textContent = 'Copy';
    copy.addEventListener('click', () => {
      try {
        const write = (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText)
          ? navigator.clipboard.writeText(code.textContent)
          : Promise.reject(new Error('clipboard unavailable'));
        Promise.resolve(write).then(
          () => { copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = 'Copy'; }, 1400); },
          () => {}
        );
      } catch {}
    });
    wrap.append(pre, copy);
    return wrap;
  }

  function render(text, doc) {
    doc = doc || document;
    const frag = doc.createDocumentFragment();
    const lines = String(text == null ? '' : text).split('\n');
    let para = null;
    const closePara = () => { para = null; };
    const pushParaLine = (line) => {
      if (!para) { para = doc.createElement('p'); para.className = 'md-p'; frag.append(para); }
      if (para.childNodes && para.childNodes.length) para.append(doc.createTextNode('\n'));
      appendInline(line, para, doc);
    };
    // List stack: [{indent, el}] — deeper indent opens a nested list.
    let listStack = [];
    const closeLists = () => { listStack = []; };
    const i = { n: 0 };
    while (i.n < lines.length) {
      const line = lines[i.n];
      if (FENCE.test(line)) {
        closePara(); closeLists();
        i.n += 1;
        const body = [];
        while (i.n < lines.length && !FENCE.test(lines[i.n])) { body.push(lines[i.n]); i.n += 1; }
        if (i.n < lines.length) i.n += 1; // consume closing fence
        frag.append(codeBlock(body, doc));
        continue;
      }
      if (!line.trim()) { closePara(); closeLists(); i.n += 1; continue; }
      const item = LIST_ITEM.exec(line);
      if (item) {
        closePara();
        const indent = item[1].replace(/\t/g, '  ').length;
        const ordered = !!item[2];
        while (listStack.length && indent < listStack.at(-1).indent) listStack.pop();
        if (listStack.length && indent === listStack.at(-1).indent && ordered !== listStack.at(-1).ordered) listStack.pop();
        if (!listStack.length || indent > listStack.at(-1).indent) {
          const list = doc.createElement(ordered ? 'ol' : 'ul');
          list.className = 'md-list';
          const parentItem = listStack.length ? listStack.at(-1).el.lastChild : null;
          if (parentItem && parentItem.append) parentItem.append(list);
          else frag.append(list);
          listStack.push({ indent, el: list, ordered });
        }
        const li = doc.createElement('li');
        appendInline(item[3], li, doc);
        listStack.at(-1).el.append(li);
        i.n += 1;
        continue;
      }
      closeLists();
      const head = HEADING.exec(line);
      if (head) {
        closePara();
        const p = doc.createElement('p');
        p.className = 'md-p md-heading';
        const strong = doc.createElement('strong');
        appendInline(head[2], strong, doc);
        p.append(strong);
        frag.append(p);
        i.n += 1;
        continue;
      }
      pushParaLine(line);
      i.n += 1;
    }
    return frag;
  }

  window.JuwelMarkdown = { render, appendInline };
})();
