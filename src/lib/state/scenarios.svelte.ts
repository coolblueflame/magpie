/**
 * The What If scenarios: hypothetical changes kept apart from the budget. They live under one key
 * of the device-only table, so they never sync and never enter a backup. This store is handed
 * only that key's read and write, so no path from a scenario leads to a real row.
 */
import { nanoid } from 'nanoid';
import type { Scenario } from '../domain/whatIf';
import { UndoStack } from './undo.svelte';

/** The device key scenarios are stored under. */
export const SCENARIOS_KEY = 'whatIfScenarios';

type Edit = (list: Scenario[]) => Scenario[];

export interface ScenarioStorage {
  read(): Promise<Scenario[] | undefined>;
  /** Read, change and write in one step, so another tab's scenarios and edits are not lost. Resolves to what is now stored. */
  update(edit: Edit): Promise<Scenario[]>;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const without = (id: string): Edit => (list) => list.filter((s) => s.id !== id);
/** Back where it was in the list, or as it was if it is still there. */
const inserted = (scenario: Scenario, at: number): Edit => (list) =>
  list.some((s) => s.id === scenario.id) ? list.map((s) => (s.id === scenario.id ? scenario : s)) : [...list.slice(0, at), scenario, ...list.slice(at)];
/** Only the fields given, so another tab's edit to the rest stays; a scenario deleted meanwhile stays deleted. */
const patched = (id: string, patch: Partial<Scenario>): Edit => (list) => list.map((s) => (s.id === id ? { ...s, ...patch } : s));

export class ScenarioStore {
  scenarios = $state<Scenario[]>([]);
  /** Apart from the budget's history, so Ctrl+Z on the What If screen can't undo a real edit. */
  readonly undo = new UndoStack();
  /** The scenarios as last saved: a slider being dragged shows in `scenarios` before it is. */
  private saved: Scenario[] = [];
  private storage!: ScenarioStorage;
  private writing = 0;

  async open(storage: ScenarioStorage): Promise<void> {
    this.storage = storage;
    this.show((await storage.read()) ?? []);
    this.undo.clear();
  }

  /** Pick up what another tab saved. */
  async refresh(): Promise<void> {
    this.adopt((await this.storage.read()) ?? []);
  }

  /** @returns The new scenario's id. */
  async create(name: string): Promise<string> {
    const scenario: Scenario = { id: nanoid(), name, changes: [] };
    await this.commit(`new scenario ${name}`, inserted(scenario, Infinity), without(scenario.id));
    return scenario.id;
  }

  /** Save a scenario's name or changes as one undo step; a save that changes nothing makes none. */
  async update(id: string, patch: Partial<Omit<Scenario, 'id'>>): Promise<void> {
    const before = this.saved.find((s) => s.id === id);
    if (!before) return;
    const next = $state.snapshot(patch) as Partial<Scenario>;
    const prior = Object.fromEntries(Object.keys(next).map((k) => [k, before[k as keyof Scenario]])) as Partial<Scenario>;
    if (same(next, prior)) return;
    await this.commit(`edit ${next.name ?? before.name}`, patched(id, next), patched(id, prior));
  }

  async remove(id: string): Promise<void> {
    const at = this.saved.findIndex((s) => s.id === id);
    if (at >= 0) await this.commit(`delete ${this.saved[at]!.name}`, without(id), inserted(this.saved[at]!, at));
  }

  /** Show changes without saving them (a slider mid-drag); the `update` that follows is the undo step. */
  preview(id: string, changes: Scenario['changes']): void {
    const s = this.scenarios.find((x) => x.id === id);
    if (s) s.changes = changes;
  }

  private commit(label: string, apply: Edit, revert: Edit): Promise<void> {
    this.undo.push(label, () => this.write(revert), () => this.write(apply));
    return this.write(apply);
  }

  /** Shown before it is stored, so an edit made while a write is in flight builds on this one. */
  private async write(edit: Edit): Promise<void> {
    this.show(edit(this.saved));
    this.writing++;
    let stored: Scenario[];
    try { stored = await this.storage.update(edit); } finally { this.writing--; }
    this.adopt(stored);
  }

  /** Take what is stored, unless a newer edit is on its way there or it is what is held already (a drag may be showing). */
  private adopt(stored: Scenario[]): void {
    if (!this.writing && !same(stored, this.saved)) this.show(stored);
  }

  private show(list: Scenario[]): void {
    this.saved = list;
    this.scenarios = structuredClone(list);
  }
}
