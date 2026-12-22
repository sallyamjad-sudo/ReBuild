import { describe, it, expect } from 'vitest';
import { visibleWorkspaces, workspacePermissions } from './workspace-access.js';

describe('planning workspace visibility', () => {
  it('does not infer receipt access from a seed or unrelated role', () => {
    expect(workspacePermissions).toContain('procurement.receive');
    expect(visibleWorkspaces([])).toEqual([]);
    expect(visibleWorkspaces([{ code: 'inventory_stock.read' }])).toEqual(['inventory']);
    expect(visibleWorkspaces([{ code: 'procurement.receive' }])).toEqual(['procurement']);
  });
  it('keeps simulation execution distinct from read-only optimization', () => {
    expect(visibleWorkspaces([{code:'optimization.read'}])).toEqual(['optimization']);
    expect(visibleWorkspaces([{code:'optimization.run'}])).toEqual(['optimization','what-if']);
  });
});
