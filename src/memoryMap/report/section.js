import { idWords } from '../core/schema.js';

/**
 * The "Story memory" report section (decision D14), built from a two-pass
 * run's final map: who and where the story is about, threads still open at
 * the end, set-ups that were never returned to, and continuity notes from the
 * reviews.
 *
 * @param {{mm: object, repository: () => import('../storage/repository.js').MemoryMapRepository, strategyName: string}} deps
 *   `repository` is a getter: the repository exists once the app has built its store
 * @returns {import('../../runs/runService.js').ReportSectionBuilder}
 */
export function storyMemorySection({ mm, repository, strategyName }) {
  const { config, schema } = mm;
  const size = config.report.listSize;

  return ({ run, store }) => {
    if (run.strategy !== strategyName) return null;
    const map = repository().getMap(run.id);
    if (!map) return null;
    const end = map.span?.[1] ?? 0;
    const ranked = (kindName) => Object.entries(map[kindName] ?? {})
      .sort(([a, x], [b, y]) => (y.imp ?? 0) - (x.imp ?? 0) || (y.ch?.[2] ?? 0) - (x.ch?.[2] ?? 0) || a.localeCompare(b));
    const described = ([id, e]) => `${nameOf(id, e)}${e.desc ? `: ${e.desc}` : ''}`;

    const people = (kindName) => ranked(kindName).slice(0, size).map((entry) => `${described(entry)} (${span(entry[1].ch)})`);

    const open = schema.kinds.filter((k) => k.resolvable).flatMap((kind) => ranked(kind.name)
      .filter(([, e]) => e.status !== schema.resolvedStatus)
      .map(([id, e]) => `${nameOf(id, e)} (${e.status ?? 'open'}; since chapter ${e.ch[0]}, last touched in chapter ${e.ch[1]})`))
      .slice(0, size);

    const { kinds: plantedKinds, minImportance } = config.view.planted;
    const unpaid = plantedKinds.flatMap((kindName) => ranked(kindName)
      .filter(([, e]) => (e.imp ?? 0) >= minImportance && e.ch?.[2] === 1 && e.ch[1] < end)
      .map((entry) => `${described(entry)} (introduced in chapter ${entry[1].ch[0]}, never mentioned again)`))
      .slice(0, size);

    const titles = new Map(store.find('chapters', { manuscriptId: run.manuscriptId }).map((c) => [c.id, c.title]));
    const notes = store.find('splitResults', { runId: run.id })
      .sort((a, b) => a.globalIndex - b.globalIndex)
      .flatMap((r) => r.review.issues
        .filter((i) => i.type === 'continuity' || i.type === 'callback')
        .map((i) => `${titles.get(r.chapterId) ?? 'Unknown chapter'}: ${i.type}: ${i.suggestion}`))
      .slice(0, size);

    const blocks = [
      { heading: 'Characters', items: people(config.summary.characters) },
      { heading: 'Places', items: people(config.summary.places) },
      { heading: 'Threads still open at the end', items: open },
      { heading: 'Set-ups never paid off', items: unpaid },
      { heading: 'Continuity notes', items: notes },
    ].filter((block) => block.items.length);
    return blocks.length ? { id: 'story-memory', title: 'Story memory', blocks } : null;
  };
}

function nameOf(id, entity) {
  return entity.name ?? idWords(id).replace(/\b\p{L}/gu, (c) => c.toUpperCase());
}

function span([first, last, seen]) {
  return first === last ? `chapter ${first}` : `chapters ${first}-${last}, in ${seen}`;
}
