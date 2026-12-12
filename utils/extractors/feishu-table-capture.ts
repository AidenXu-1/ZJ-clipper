
/** Feishu keeps table cells mounted while recycling the content inside them. */
const TABLE_OWNER = '[data-block-type="table"][data-block-id]';
const PLACEHOLDER = '.bear-virtual-renderUnit-placeholder';

export function feishuTableOwner(element: Element): HTMLElement | null {
  return element.closest('td, th')?.closest('table')?.closest<HTMLElement>(TABLE_OWNER) || null;
}

function indexedRows(owner: Element): Map<number, Element> | null {
  const tables = owner.matches('table') ? [owner] : Array.from(owner.querySelectorAll('table')).filter(
    (table) => !table.classList.contains('sticky-row-wrapper') && table.closest(TABLE_OWNER) === owner,
  );
  if (tables.length !== 1) return null;
  const table = tables[0];
  const rows = new Map<number, Element>();
  for (const row of table.querySelectorAll('tr[data-index]')) {
    if (row.closest('table') !== table) continue;
    const rawIndex = row.getAttribute('data-index') || '';
    if (!/^\d+$/.test(rawIndex)) return null;
    const index = Number(rawIndex);
    if (!Number.isInteger(index) || index < 0 || rows.has(index)) return null;
    rows.set(index, row);
  }
  return rows.size ? rows : null;
}

function contentWrapper(cell: Element): Element | undefined {
  return Array.from(cell.children).find((element) => element.classList.contains('render-unit-wrapper'));
}

function cellElements(row: Element): Element[] {
  return Array.from(row.children).filter(
    (cell) => /^(TD|TH)$/.test(cell.tagName) && cell.hasAttribute('data-block-id'),
  );
}

function units(wrapper: Element): Array<{ id: string; element: Element }> | null {
  if (Array.from(wrapper.childNodes).some((node) => node.nodeType === 3 && node.textContent?.trim())) return null;
  const items: Array<{ id: string; element: Element }> = [];
  const seen = new Set<string>();
  for (const element of wrapper.children) {
    if (element.matches(PLACEHOLDER)) continue;
    const id = element.getAttribute('data-block-id');
    // Keep the original structure when the editor uses a wrapper we do not recognize.
    if (!id || seen.has(id)) return null;
    items.push({ id, element });
    seen.add(id);
  }
  return items;
}

function contentScore(element: Element): number {
  const text = (element.textContent || '').replace(/[\s\u200B-\u200F\uFEFF]/g, '').length;
  const media = element.querySelectorAll('img[src], img[data-src], iframe[src], video[src]').length;
  return text + 1000 * media;
}

type Unit = { node: Element; score: number; offset: number };
type Cell = { order: string[]; blocks: Map<string, Unit> };
type Table = { rows: Map<number, Element>; cells: Map<string, Cell> };

function collectCell(wrapper: Element, cell: Cell): void {
  const mounted = units(wrapper);
  if (!mounted?.length) return;
  let wrapperTop: number | undefined;
  let previous: string | undefined;

  for (const [index, { id, element }] of mounted.entries()) {
    const recorded = cell.blocks.get(id);
    const score = contentScore(element);
    if (recorded) {
      if (score > recorded.score) {
        recorded.node = element.cloneNode(true) as Element;
        recorded.score = score;
      }
    } else {
      wrapperTop ??= wrapper.getBoundingClientRect().top;
      const offset = element.getBoundingClientRect().top - wrapperTop;
      const next = mounted.slice(index + 1).find((unit) => cell.blocks.has(unit.id));
      const previousIndex = previous ? cell.order.indexOf(previous) : -1;
      const before = next
        ? cell.order.indexOf(next.id)
        : cell.order.findIndex((key, i) => i > previousIndex && cell.blocks.get(key)!.offset > offset);
      cell.order.splice(before < 0 ? cell.order.length : before, 0, id);
      cell.blocks.set(id, { node: element.cloneNode(true) as Element, score, offset });
    }
    previous = id;
  }
}

function restoreCell(wrapper: Element, cell: Cell): boolean {
  const mounted = units(wrapper);
  if (!mounted || !cell.order.length) return false;
  if (mounted.length === cell.order.length && mounted.every(({ id, element }, index) =>
    id === cell.order[index] && contentScore(element) >= cell.blocks.get(id)!.score
  )) return false;
  const existing = new Map(mounted.map(({ id, element }) => [id, element]));
  // Do not discard a block from a captured snapshot when the live replay did not see it.
  if (mounted.some(({ id }) => !cell.blocks.has(id))) return false;
  wrapper.replaceChildren(...cell.order.map((id) => {
    const original = existing.get(id);
    const recorded = cell.blocks.get(id)!;
    return original && contentScore(original) >= recorded.score
      ? original : recorded.node.cloneNode(true);
  }));
  return true;
}

export class FeishuTableCapture {
  private readonly byId = new Map<string, Table>();

  collect(root: Element): void {
    for (const owner of root.querySelectorAll(TABLE_OWNER)) {
      const rows = indexedRows(owner);
      if (!rows) continue;
      const id = owner.getAttribute('data-block-id')!;
      const state: Table = this.byId.get(id) || { rows: new Map(), cells: new Map() };
      this.byId.set(id, state);
      for (const [index, row] of rows) {
        if (!state.rows.has(index)) state.rows.set(index, row.cloneNode(true) as Element);
        for (const cell of cellElements(row)) {
          const wrapper = contentWrapper(cell);
          if (!wrapper) continue;
          const key = index + ':' + cell.getAttribute('data-block-id');
          const contents = state.cells.get(key) || { order: [], blocks: new Map() };
          collectCell(wrapper, contents);
          if (contents.order.length) state.cells.set(key, contents);
        }
      }
    }
  }

  restore(html: string): string {
    if (!html || !this.byId.size) return html;
    const doc = new DOMParser().parseFromString('<html><body>' + html + '</body></html>', 'text/html');
    let changed = false;
    for (const owner of doc.querySelectorAll(TABLE_OWNER)) {
      const state = this.byId.get(owner.getAttribute('data-block-id')!);
      const rows = indexedRows(owner);
      if (!state || !rows) continue;
      for (const [index, saved] of [...state.rows].sort(([a], [b]) => a - b)) {
        let row = rows.get(index);
        if (!row) {
          const reference = [...rows].find(([other]) => other > index)?.[1];
          const section = (reference || [...rows.values()].at(-1))?.parentElement;
          if (!section?.matches('tbody, table')) continue;
          row = saved.cloneNode(true) as Element;
          section.insertBefore(row, reference || null);
          rows.set(index, row);
          changed = true;
        }
        for (const cell of cellElements(row)) {
          const wrapper = contentWrapper(cell);
          const contents = state.cells.get(index + ':' + cell.getAttribute('data-block-id'));
          if (wrapper && contents && restoreCell(wrapper, contents)) changed = true;
        }
      }
    }
    return changed ? doc.body.innerHTML : html;
  }
}
