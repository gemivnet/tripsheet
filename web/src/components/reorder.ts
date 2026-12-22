import type { Item } from '../api.js';
import { compareInDay } from './shared.js';

/**
 * Where a drop on `target` lands, counted among the day's real items. The arrival and
 * online check-in markers shown between them cannot be reordered and do not count.
 */
export function dropIndex(shown: Item[], target: Item): number {
  return shown
    .slice(0, shown.indexOf(target))
    .filter((it) => !it._arrivalShadow && !it._checkInOpen).length;
}

/**
 * New `sort_order` per item id after moving the `fromIdx`-th item of a day to `toIdx`.
 * Both indexes count the day's items as the timeline shows them, so the list is put in
 * that order first: `items` is in load order, and using it as is moved a different item.
 */
export function reorderDay(
  items: Item[],
  date: string,
  fromIdx: number,
  toIdx: number,
): Map<number, number> {
  const dayItems = items.filter((it) => it.day_date === date).sort(compareInDay);
  const [moved] = dayItems.splice(fromIdx, 1);
  if (!moved) return new Map();
  dayItems.splice(toIdx, 0, moved);
  return new Map(dayItems.map((it, i) => [it.id, i]));
}
