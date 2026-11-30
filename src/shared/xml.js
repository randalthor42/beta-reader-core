/**
 * Small helpers for pulling text out of the XML/XHTML found inside DOCX and
 * EPUB files. This is not a general XML parser: it handles well-formed
 * documents produced by word processors and e-book tools, which is all the
 * manuscript readers need.
 */

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  mdash: '—', ndash: '–', hellip: '…', lsquo: '‘', rsquo: '’',
  ldquo: '“', rdquo: '”', copy: '©', shy: '',
};

/**
 * Decodes named, decimal and hexadecimal character references.
 *
 * @param {string} text
 * @returns {string}
 */
export function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, ref) => {
    if (ref[0] === '#') {
      const code = ref[1].toLowerCase() === 'x' ? Number.parseInt(ref.slice(2), 16) : Number.parseInt(ref.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    const named = NAMED_ENTITIES[ref.toLowerCase()];
    return named === undefined ? match : named;
  });
}

/**
 * Removes comments, CDATA markers, processing instructions and DOCTYPE.
 *
 * @param {string} xml
 * @returns {string}
 */
export function stripProlog(xml) {
  return xml
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!DOCTYPE[^>[]*(\[[\s\S]*?\])?>/gi, '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, data) => escapeXml(data));
}

/**
 * Reads one attribute from the source text of a start tag.
 *
 * @param {string} tag e.g. `<item id="c1" href="c1.xhtml"/>`
 * @param {string} name attribute name, with prefix if any (e.g. "w:val")
 * @returns {string|null}
 */
export function getAttribute(tag, name) {
  const pattern = new RegExp(`\\s${escapeRegExp(name)}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
  const match = tag.match(pattern);
  if (!match) return null;
  return decodeEntities(match[1] ?? match[2]);
}

/**
 * Finds every start (or self-closing) tag with a given name.
 *
 * @param {string} xml
 * @param {string} name tag name including any prefix; matching ignores case
 * @returns {string[]} the tags' source text
 */
export function findTags(xml, name) {
  const pattern = new RegExp(`<${escapeRegExp(name)}(?=[\\s/>])[^>]*>`, 'gi');
  return xml.match(pattern) ?? [];
}

/**
 * Returns the inner content of the first element with a given name.
 *
 * @param {string} xml
 * @param {string} name
 * @returns {string|null}
 */
export function firstElementText(xml, name) {
  const pattern = new RegExp(`<${escapeRegExp(name)}(?=[\\s>])[^>]*>([\\s\\S]*?)</${escapeRegExp(name)}>`, 'i');
  const match = xml.match(pattern);
  return match ? decodeEntities(match[1].replace(/<[^>]+>/g, '')).trim() : null;
}

/**
 * Escapes text for inclusion in XML.
 *
 * @param {string} text
 * @returns {string}
 */
export function escapeXml(text) {
  return String(text).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[ch]);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
