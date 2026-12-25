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

export interface ScenarioStorage {
  read(): Promise<Scenario[] | undefined>;
  /** Read, change and write in one step, so a scenario made in another tab is not lost. */
  update(change: (now: Scenario[]) => Scenario[]): Promise<void>;
}

/** The list with one scenario set or taken out; one that is not in it goes in at `at`, or last. */
function withScenario(list: Scenario[], id: string, value: Scenario | null, at = list.length): Scenario[] {
  if (!value) return list.filter((s) => s.id !== id);
  if (list.some((s) => s.id === id)) return list.map((s) => (s.id === id ? value : s));
  return [...list.slice(0, at), value, ...list.slice(at)];
}

export class ScenarioStore {
  scenarios = $state<Scenario[]>([]);
  /** Apart from the budget's history, so Ctrl+Z on the What If screen can't undo a real edit. */
  readonly undo = new UndoStack();
  /** The scenarios as last saved: a slider being dragged shows in `scenarios` before it is. */
  private saved: Scenario[] = [];
  private storage!: ScenarioStorage;

  async open(storage: ScenarioStorage): Promise<void> {
    this.storage = storage;
    this.saved = (await storage.read()) ?? [];
    this.scenarios = structuredClone(this.saved);
    this.undo.clear();
  }

  /** @returns The new scenario's id. */
  async create(name: string): Promise<string> {
    const scenario: Scenario = { id: nanoid(), name, changes: [] };
    await this.commit(`new scenario ${name}`, scenario.id, scenario);
    return scenario.id;
  }

  /** Save a scenario's name or changes as one undo step; a save that changes nothing makes none. */
  async update(id: string, patch: Partial<Omit<Scenario, 'id'>>): Promise<void> {
    const before = this.saved.find((s) => s.id === id);
    if (!before) return;
    const next = { ...before, ...$state.snapshot(patch) } as Scenario;
    if (JSON.stringify(next) === JSON.stringify(before)) return;
    await this.commit(`edit ${next.name}`, id, next);
  }

  async remove(id: string): Promise<void> {
    const before = this.saved.find((s) => s.id === id);
    if (before) await this.commit(`delete ${before.name}`, id, null);
  }

  /** Show changes without saving them (a slider mid-drag); the `update` that follows is the undo step. */
  preview(id: string, changes: Scenario['changes']): void {
    const s = this.scenarios.find((x) => x.id === id);
    if (s) s.changes = changes;
  }

  private commit(label: string, id: string, next: Scenario | null): Promise<void> {
    const at = this.saved.findIndex((s) => s.id === id);
    const before = this.saved[at] ?? null;
    this.undo.push(label, () => this.write(id, before, at), () => this.write(id, next));
    return this.write(id, next);
  }

  /** Shown before it is stored, so an edit made while a write is in flight builds on this one. */
  private async write(id: string, value: Scenario | null, at?: number): Promise<void> {
    this.saved = withScenario(this.saved, id, value, at);
    this.scenarios = structuredClone(this.saved);
    await this.storage.update((now) => withScenario(now, id, value, at));
  }
}
