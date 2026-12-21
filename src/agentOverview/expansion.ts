// Host-owned overview expansion state. ONLY
// explicit user collapses are stored — an absent (rootChatId, childId) entry
// means EXPANDED, so new child branches start expanded by construction and
// no incoming update can re-expand a user-collapsed branch (publishes only
// read the record; they never write it). Never module scope: the coordinator
// holds one instance (associations.ts pure-module style); the renderer has
// no expansion authority — it posts overview/toggle-expand and the next
// snapshot is the sole truth.

export type ExpansionState = {
  /** Record/forget one explicit user collapse. Returns the collapsed-after
   * state; toggling an absent (expanded) branch records the collapse,
   * toggling a recorded one forgets it. */
  toggle(rootChatId: string, childId: string): boolean;
  /** Is this branch explicitly user-collapsed? Absent = expanded. */
  isCollapsed(rootChatId: string, childId: string): boolean;
  /** The root's collapsed branch ids (snapshot projection input). */
  collapsedOf(rootChatId: string): readonly string[];
  /** Drop the whole per-root record (coordinator.retire call site). */
  retire(rootChatId: string): void;
};

export function createExpansionState(): ExpansionState {
  // Instance-scoped only: two coordinators never share collapses.
  const collapsed = new Map<string, Set<string>>();
  return {
    toggle(rootChatId, childId) {
      let ids = collapsed.get(rootChatId);
      if (ids === undefined) {
        ids = new Set();
        collapsed.set(rootChatId, ids);
      }
      if (ids.has(childId)) {
        ids.delete(childId);
        return false;
      }
      ids.add(childId);
      return true;
    },
    isCollapsed(rootChatId, childId) {
      return collapsed.get(rootChatId)?.has(childId) === true;
    },
    collapsedOf(rootChatId) {
      const ids = collapsed.get(rootChatId);
      return ids === undefined ? [] : [...ids];
    },
    retire(rootChatId) {
      collapsed.delete(rootChatId);
    },
  };
}

// Host-owned IDLE-GROUP expansion state — the INVERTED
// twin of the per-child store above. Groups start COLLAPSED: an absent
// (rootChatId, parentKey) record means collapsed, and a record is written
// ONLY by the user toggle intent (user-expanded or user-recollapsed — the
// record survives regrouping and is never touched by publishes, which only
// read it). parentKey scheme (one scheme, both write and read paths derive
// it from the same projection): the parent branch's childId when the parent
// is itself a child; the literal "root" when the parent is the root chat.

export type IdleGroupExpansionState = {
  /** User-toggle one parent's group. Returns the expanded-after state;
   * toggling an absent (collapsed) group records the expansion, toggling
   * a recorded group flips the record (user-recollapsed). */
  toggle(rootChatId: string, parentKey: string): boolean;
  /** Is this parent's group user-expanded? Absent record = collapsed. */
  isExpanded(rootChatId: string, parentKey: string): boolean;
  /** Drop the whole per-root record (coordinator.retire call site). */
  retire(rootChatId: string): void;
};

export function createIdleGroupExpansionState(): IdleGroupExpansionState {
  // Instance-scoped only (mirroring the per-child store): two
  // coordinators never share group records. INVERTED default: the map holds
  // user-toggle records (the parent's CURRENT expanded truth), and an absent
  // entry reads collapsed — a fresh group never needs a write to be closed.
  const records = new Map<string, Set<string>>();
  return {
    toggle(rootChatId, parentKey) {
      let keys = records.get(rootChatId);
      if (keys === undefined) {
        keys = new Set();
        records.set(rootChatId, keys);
      }
      const was = keys.has(parentKey); // absent = collapsed (inverted default)
      if (was) keys.delete(parentKey);
      else keys.add(parentKey);
      return !was; // the expanded-after state
    },
    isExpanded(rootChatId, parentKey) {
      return records.get(rootChatId)?.has(parentKey) === true;
    },
    retire(rootChatId) {
      records.delete(rootChatId);
    },
  };
}
