import fs from 'fs';
import path from 'path';

// Set the target directory from the first argument or BANYAN_STYLE_SRC; never hard-code a
// machine-specific path in a tracked script.
const targetDir = process.argv[2] ?? process.env.BANYAN_STYLE_SRC ?? path.join(process.cwd(), 'styles');
const count = 10;

const styleTemplate = (
  styleId,
  title,
  updated,
  index
) => [
  '/**',
  ' * Example Style Script',
  ` * id: ${styleId}`,
  ' */',
  'const INFO = {',
  `  id: "${styleId}",`,
  `  title: "${title}",`,
  '  description: "示例样式脚本",',
  '  citationType: "intext-citation",',
  '  creator: [{ type: "author", name: "Your Name" }],',
  '  tags: ["example"],',
  '  documentation: [],',
  '  license: "MIT",',
  `  updated: "${updated}",`,
  '};',
  'const CITATION_PARAMS = [',
  '    {',
  '      id: "param1",',
  '      kind: "value",',
  '      defaultValue: "",',
  `      label: "参数1（样式${index}）",`,
  '    }',
  '    ,',
  '    {',
  '      id: "select1",',
  '      kind: "state",',
  '      defaultValue: "a",',
  `      label: "下拉参数（样式${index}）",`,
  '      states: {',
  `        a: "选项A-${index}",`,
  `        b: "选项B-${index}"`,
  '      }',
  '    }',
  '  ];',
  'const CITE_PARAMS = [',
  '    {',
  '      id: "citeText1",',
  '      kind: "value",',
  '      defaultValue: "",',
  `      label: "逐条参数（样式${index}）",`,
  '    }',
  '    ,',
  '    {',
  '      id: "citeSelect1",',
  '      kind: "state",',
  '      applicable: (cite) =>',
  '        cite.item.itemType === "book" || cite.item.itemType === "journalArticle",',
  '      defaultValue: "a",',
  `      label: "逐条下拉（样式${index}）",`,
  '      states: {',
  `        a: "逐条选项A-${index}",`,
  `        b: "逐条选项B-${index}"`,
  '      }',
  '    }',
  '    ,',
  '    {',
  '      id: "suppressAuthor",',
  '      kind: "state",',
  '      defaultValue: false,',
  `      label: "不显示作者（样式${index}）",`,
  '    }',
  '  ];',
  'function getSourceContexts() {',
  '  return Array.isArray(contexts) ? contexts : [];',
  '}',
  '',
  'function getItemIdentity(item) {',
  '  if (!item || typeof item !== "object") return "unknown";',
  '  if (item["z:uri"]) return String(item["z:uri"]);',
  '  if (typeof item.id === "string" && item.id) return item.id;',
  '  return JSON.stringify({',
  '    title: item.title || "",',
  '    year: item.year || item.date || "",',
  '    firstCreator: item.firstCreator || "",',
  '  });',
  '}',
  '',
  'function getItemLabel(item) {',
  '  if (!item || typeof item !== "object") return "unknown";',
  '  return item.title || item["z:uri"] || String(item.id || "unknown");',
  '}',
  '',
  'function generate() {',
  '  const sourceContexts = getSourceContexts();',
  '  const citations = sourceContexts.map(function(context) {',
  '    const cites = Array.isArray(context && context.cites) ? context.cites : [];',
  '    const itemText = cites',
  '      .map(function(cite) {',
  '        return getItemLabel(cite && cite.item);',
  '      })',
  '      .join("; ");',
  '    const pageText = context && context.page != null ? String(context.page) : "";',
  `    const citationText = pageText ? "[${title}] [" + pageText + "] " + itemText : "[${title}] " + itemText;`,
  '    return {',
  '      id: context.id,',
  '      type: "intext-citation",',
  `      content: citationText,`,
  '    };',
  '  });',
  '  const uniqueItems = new Map();',
  '  sourceContexts.forEach(function(context) {',
  '    const cites = Array.isArray(context && context.cites) ? context.cites : [];',
  '    cites.forEach(function(cite) {',
  '      const item = cite && cite.item;',
  '      const key = getItemIdentity(item);',
  '      if (!uniqueItems.has(key)) uniqueItems.set(key, item || {});',
  '    });',
  '  });',
  '  const bibliography = Array.from(uniqueItems.entries()).map(function(entry) {',
  '    const key = entry[0];',
  '    const item = entry[1];',
  '    const titleText = getItemLabel(item);',
  '    const creatorText = item.firstCreator || "Unknown";',
  '    return {',
  '      id: key,',
  '      type: "bibliography-entry",',
  `      content: "[${title}] " + creatorText + ". " + titleText + ".",`,
  '    };',
  '  });',
  '  return { citations: citations, bibliography: bibliography };',
  '}',
].join('\n');

function pad(value) {
  return String(value).padStart(2, '0');
}

function formatUpdatedTime(date) {
  const offsetMinutes = -date.getTimezoneOffset();
  const offsetSign = offsetMinutes >= 0 ? '+' : '-';
  const offsetAbs = Math.abs(offsetMinutes);
  const datePart = [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
  ].join('-');
  const timePart = [
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join(':');
  const offsetPart = [
    pad(Math.floor(offsetAbs / 60)),
    pad(offsetAbs % 60),
  ].join(':');
  return `${datePart}T${timePart}${offsetSign}${offsetPart}`;
}

function genStyleScript(styleId, title) {
  const m = String(styleId).match(/(\d+)$/);
  const index = m ? Number(m[1]) : 0;
  return styleTemplate(styleId, title, formatUpdatedTime(new Date()), index);
}

function createStyleScripts(targetDir, count) {
  if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });
  for (let i = 0; i < count; i++) {
    const styleId = `test-style-${i}`;
    const title = `test-title-${i}`;
    const filePath = path.join(targetDir, `${styleId}.js`);
    fs.writeFileSync(filePath, genStyleScript(styleId, title), 'utf8');
    console.log(`Style script created: ${filePath}`);
  }
}

// 直接运行，无需命令行参数
createStyleScripts(targetDir, count);
