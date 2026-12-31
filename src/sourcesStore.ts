import { createStore, type Store } from "./store";
import { engine } from "./engineLink";
import type { Rpc } from "./services/envelope";
import type { ProviderCategory, ProviderInfo } from "./types";

/**
 * The addon sources (`providers.list`) and their categories
 * (`addons.getCategories`), shared by Get Addons and Options and kept at
 * module scope: a remount (every modal and menu, guide G4) renders the last
 * list at once while a fresh load is on its way, and a source turned off in
 * Options is off in Get Addons too. Reference data: another installation
 * keeps it.
 */
export interface SourcesState {
  /** Null until a load has succeeded (Options then offers Try again). */
  providers: ProviderInfo[] | null;
  /** A load has ended, answered or not: the capability decision is final. */
  loaded: boolean;
  /**
   * The categories by source id. A source that answered with none —
   * unsupported (null) or an empty list — is kept as `[]`: it is not
   * category-capable, and Popular's Category segment stays away (ADR 0002).
   */
  categories: Readonly<Record<string, ProviderCategory[]>>;
}

const initial = (): SourcesState => ({ providers: null, loaded: false, categories: {} });

export interface SourcesStore extends Pick<Store<SourcesState>, "get" | "subscribe"> {
  /**
   * Read the sources again; a failure keeps the last list (engine not ready),
   * and so does an answer a toggle made out of date.
   */
  load(): Promise<void>;
  /**
   * Turn a source on or off (Options only, ADR 0002): shown at once, then the
   * engine's answer once no other toggle is out. A refusal reads the list
   * again and is rethrown for the caller to report.
   */
  setEnabled(providerId: string, enabled: boolean): Promise<void>;
  /** Ask for a source's categories, once; a failed ask is not kept, so the next one asks again. */
  loadCategories(installationId: string, providerId: string): Promise<void>;
  /** Back to nothing loaded (tests). */
  reset(): void;
}

export function createSourcesStore(deps: { rpc: Rpc }): SourcesStore {
  const { rpc } = deps;
  const store = createStore<SourcesState>(initial());
  /** Category lookups on their way, so a source is asked once. */
  const asking = new Set<string>();

  /**
   * Toggles sent, and those not answered yet. Every answer is the whole list
   * as it was when the engine sent it, and the engine answers a toggle only
   * once the source is on, so a slow one can answer after a later one. Only
   * an answer that comes with no toggle out has them all; any other is
   * dropped, since the toggle still out answers with a newer list.
   */
  let sent = 0;
  let out = 0;

  async function load(): Promise<void> {
    const before = sent;
    try {
      const { providers } = await rpc("providers.list");
      const current = out === 0 && sent === before;
      store.patch({ ...(current && { providers }), loaded: true });
    } catch {
      store.patch({ loaded: true });
    }
  }

  return {
    get: store.get,
    subscribe: store.subscribe,
    load,
    async setEnabled(providerId, enabled) {
      const { providers } = store.get();
      store.patch({
        providers: providers?.map((p) => (p.id === providerId ? { ...p, enabled } : p)) ?? null,
      });
      sent++;
      out++;
      try {
        const { providers: next } = await rpc("providers.setEnabled", { providerId, enabled });
        out--;
        if (out === 0) store.patch({ providers: next });
      } catch (e) {
        out--;
        await load();
        throw e;
      }
    },
    async loadCategories(installationId, providerId) {
      if (store.get().categories[providerId] || asking.has(providerId)) {
        return;
      }
      asking.add(providerId);
      try {
        const { categories } = await rpc("addons.getCategories", { installationId, providerId });
        store.patch({
          categories: { ...store.get().categories, [providerId]: categories ?? [] },
        });
      } catch {
        // not kept: asked again on the next sources change or remount
      } finally {
        asking.delete(providerId);
      }
    },
    reset() {
      asking.clear();
      store.set(initial());
    },
  };
}

/** The one sources store, wired to the engine. */
export const sourcesStore = createSourcesStore({ rpc: engine.rpc });
