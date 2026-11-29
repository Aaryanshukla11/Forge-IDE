import { describe, expect, it } from 'vitest';
import {
  GLOBAL_MIGRATIONS,
  openSqliteDatabase,
  runMigrations,
  WorkspaceRepo,
} from '../src/index.js';

describe('core-persistence: WorkspaceRepo', () => {
  function setupRepo() {
    const db = openSqliteDatabase(':memory:');
    runMigrations(db, GLOBAL_MIGRATIONS);
    const repo = new WorkspaceRepo(db);
    return { db, repo };
  }

  it('mints canonical lowercase UUIDv4 on registration', () => {
    const { db, repo } = setupRepo();
    try {
      const ws = repo.registerOrOpen({
        rootPath: 'C:\\Users\\Developer\\Projects\\MyProject',
        name: 'MyProject',
        vcsType: 'git',
        permissionMode: 'standard',
      });

      // UUIDv4 format check
      expect(ws.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      expect(ws.name).toBe('MyProject');
      expect(ws.vcsType).toBe('git');
      expect(ws.permissionMode).toBe('standard');
      expect(ws.lastOpenedAt).toBeGreaterThan(0);
      expect(ws.createdAt).toBe(ws.lastOpenedAt);
    } finally {
      db.close();
    }
  });

  it('deduplicates case-variant paths on Windows and updates lastOpenedAt', () => {
    const { db, repo } = setupRepo();
    try {
      const ws1 = repo.registerOrOpen({
        rootPath: 'C:\\Users\\Developer\\Projects\\Alpha',
        name: 'Alpha',
      });

      // Re-opening with lower-case path
      const ws2 = repo.registerOrOpen({
        rootPath: 'c:\\users\\developer\\projects\\alpha',
      });

      expect(ws2.id).toBe(ws1.id);
      expect(ws2.createdAt).toBe(ws1.createdAt);
      expect(ws2.lastOpenedAt).toBeGreaterThanOrEqual(ws1.lastOpenedAt);

      const list = repo.listRecent();
      expect(list).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it('relocates workspace preserving UUID, and blocks conflicting target paths', () => {
    const { db, repo } = setupRepo();
    try {
      const wsA = repo.registerOrOpen({
        rootPath: 'C:\\Projects\\WorkspaceA',
        name: 'Workspace A',
      });

      const wsB = repo.registerOrOpen({
        rootPath: 'C:\\Projects\\WorkspaceB',
        name: 'Workspace B',
      });
      expect(wsB.id).toBeDefined();

      // Relocate Workspace A to a fresh path
      const relocatedA = repo.relocate({
        id: wsA.id,
        newRootPath: 'C:\\Projects\\WorkspaceA_Renamed',
        newName: 'Workspace A Renamed',
      });

      expect(relocatedA.id).toBe(wsA.id);
      expect(relocatedA.name).toBe('Workspace A Renamed');

      // Attempting to relocate A onto Workspace B's path must throw RESOURCE_CONFLICT
      expect(() => {
        repo.relocate({
          id: wsA.id,
          newRootPath: 'C:\\Projects\\WorkspaceB',
        });
      }).toThrow(/RESOURCE_CONFLICT/);
    } finally {
      db.close();
    }
  });

  it('updates permission mode and deletes workspace record', () => {
    const { db, repo } = setupRepo();
    try {
      const ws = repo.registerOrOpen({
        rootPath: 'C:\\Projects\\StrictProject',
        permissionMode: 'standard',
      });

      repo.setPermissionMode(ws.id, 'strict');
      const updated = repo.get(ws.id);
      expect(updated?.permissionMode).toBe('strict');

      repo.delete(ws.id);
      expect(repo.get(ws.id)).toBeNull();
      expect(repo.listRecent()).toHaveLength(0);
    } finally {
      db.close();
    }
  });
});
