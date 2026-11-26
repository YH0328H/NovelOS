import { strToU8, zipSync } from 'fflate';

export type PublishChapter = {
  id: string;
  order: number | null;
  title: string;
  content: string;
};

export type WebNovelValidation = {
  shortChapters: { title: string; chars: number }[];
  totalChapters: number;
  totalChars: number;
};

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function safeFileSegment(value: string, fallback: string): string {
  const cleaned = value.replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ').trim();
  return cleaned.slice(0, 60) || fallback;
}

function countNonSpace(text: string): number {
  return text.replace(/\s+/g, '').length;
}

/**
 * Normalizes a chapter into web-novel TXT format: single newline between non-empty paragraphs, no blank lines.
 */
export function formatWebNovelTxt(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join('\n');
}

export function validateWebNovelChapters(
  chapters: readonly PublishChapter[],
  minChars = 1000,
): WebNovelValidation {
  const shortChapters: { title: string; chars: number }[] = [];
  let totalChars = 0;
  for (const ch of chapters) {
    const chars = countNonSpace(ch.content);
    totalChars += chars;
    if (chars < minChars) {
      shortChapters.push({ title: ch.title, chars });
    }
  }
  return {
    shortChapters,
    totalChapters: chapters.length,
    totalChars,
  };
}

/**
 * Packages ordered chapters as single-newline web-novel TXT files + checklist inside a ZIP archive.
 */
export function buildWebNovelTxtZip(
  bookTitle: string,
  chapters: readonly PublishChapter[],
): { bytes: Uint8Array; validation: WebNovelValidation } {
  const validation = validateWebNovelChapters(chapters);
  const files: Record<string, Uint8Array> = {};

  chapters.forEach((ch, idx) => {
    const num = String(ch.order ?? idx + 1).padStart(3, '0');
    const name = `${num}-${safeFileSegment(ch.title, `第${idx + 1}章`)}.txt`;
    const body = `${ch.title}\n${formatWebNovelTxt(ch.content)}\n`;
    files[name] = strToU8(body);
  });

  const warnings =
    validation.shortChapters.length > 0
      ? validation.shortChapters
          .map((item) => `- ${item.title}（${item.chars} 字，低于 1000 字建议阈值）`)
          .join('\n')
      : '- 全部章节字数均达到 1000 字以上。';

  const manifest = [
    `作品：${bookTitle}`,
    `导出格式：网文分章 TXT（单换行无空行）`,
    `章节数：${validation.totalChapters}`,
    `总字数（不含空白）：${validation.totalChars}`,
    `私密隔离声明：仅包含当前分支授权正文，不含 Creative Advisor 私有对话。`,
    '',
    '字数检查：',
    warnings,
    '',
  ].join('\n');

  files['000-导出检查清单.txt'] = strToU8(manifest);
  return { bytes: zipSync(files, { level: 6 }), validation };
}

/**
 * Generates a standards-compliant OOXML (.docx) manuscript directly in-browser via fflate (zero heavy deps).
 */
export function buildStandardDocxBytes(
  bookTitle: string,
  chapters: readonly PublishChapter[],
): Uint8Array {
  const paragraphs: string[] = [];

  // Book title
  paragraphs.push(
    `<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:after="360"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="44"/></w:rPr><w:t>${escapeXml(bookTitle)}</w:t></w:r></w:p>`,
  );

  chapters.forEach((ch, idx) => {
    const pageBreak = idx > 0 ? '<w:pageBreakBefore/>' : '';
    paragraphs.push(
      `<w:p><w:pPr>${pageBreak}<w:spacing w:before="240" w:after="180"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="32"/></w:rPr><w:t>${escapeXml(ch.title)}</w:t></w:r></w:p>`,
    );
    const lines = ch.content
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    for (const line of lines) {
      paragraphs.push(
        `<w:p><w:pPr><w:ind w:firstLineChars="200"/><w:spacing w:line="360" w:lineRule="auto" w:after="120"/></w:pPr><w:r><w:rPr><w:sz w:val="24"/></w:rPr><w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`,
      );
    }
  });

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${paragraphs.join('\n    ')}
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>
    </w:sectPr>
  </w:body>
</w:document>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  return zipSync(
    {
      '[Content_Types].xml': strToU8(contentTypesXml),
      '_rels/.rels': strToU8(relsXml),
      'word/document.xml': strToU8(documentXml),
    },
    { level: 6 },
  );
}

/**
 * Generates a standards-compliant EPUB 3 (.epub) package with uncompressed mimetype entry.
 */
export function buildEpub3Bytes(
  bookTitle: string,
  chapters: readonly PublishChapter[],
  modifiedIso = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
): Uint8Array {
  const files: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {
    // EPUB 3 spec requires mimetype to be stored uncompressed (level 0)
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`),
    'OEBPS/style.css': strToU8(
      `body { font-family: serif; line-height: 1.85; margin: 1.2em; } h1 { font-size: 1.35em; margin-bottom: 1em; } p { text-indent: 2em; margin: 0 0 0.7em; }`,
    ),
  };

  const manifestItems: string[] = [
    '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
    '<item id="css" href="style.css" media-type="text/css"/>',
  ];
  const spineItems: string[] = [];
  const navLinks: string[] = [];

  chapters.forEach((ch, idx) => {
    const id = `ch${idx + 1}`;
    const href = `chapter-${String(idx + 1).padStart(3, '0')}.xhtml`;
    manifestItems.push(`<item id="${id}" href="${href}" media-type="application/xhtml+xml"/>`);
    spineItems.push(`<itemref idref="${id}"/>`);
    navLinks.push(`<li><a href="${href}">${escapeXml(ch.title)}</a></li>`);

    const bodyHtml = ch.content
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .map((line) => `<p>${escapeXml(line)}</p>`)
      .join('\n    ');

    files[`OEBPS/${href}`] = strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN">
<head>
  <meta charset="utf-8"/>
  <title>${escapeXml(ch.title)}</title>
  <link rel="stylesheet" type="text/css" href="style.css"/>
</head>
<body>
  <h1>${escapeXml(ch.title)}</h1>
  ${bodyHtml || '<p>（空白章节）</p>'}
</body>
</html>`);
  });

  files['OEBPS/nav.xhtml'] = strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-CN">
<head>
  <meta charset="utf-8"/>
  <title>目录 · ${escapeXml(bookTitle)}</title>
</head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>${escapeXml(bookTitle)}</h1>
    <ol>
      ${navLinks.join('\n      ')}
    </ol>
  </nav>
</body>
</html>`);

  files['OEBPS/content.opf'] = strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="zh-CN">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:novelos:${escapeXml(safeFileSegment(bookTitle, 'book'))}</dc:identifier>
    <dc:title>${escapeXml(bookTitle)}</dc:title>
    <dc:language>zh-CN</dc:language>
    <meta property="dcterms:modified">${modifiedIso}</meta>
  </metadata>
  <manifest>
    ${manifestItems.join('\n    ')}
  </manifest>
  <spine>
    ${spineItems.join('\n    ')}
  </spine>
</package>`);

  return zipSync(files, { level: 6 });
}
