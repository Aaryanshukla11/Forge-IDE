import type Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PathGuard } from './path-guard.js';

export interface ProtectedBaselineRow {
  relative_path: string;
  baseline_sha256: string | null;
  observed_sha256: string | null;
  state: 'clean' | 'drift_detected' | 'pending_reconciliation';
  detected_by: string | null;
  last_run_id: string | null;
  updated_at: number;
}

export function computeSha256(content: Buffer | string): string {
  return createHash('sha256').update(content).digest('hex');
}

export function hashFileOnDisk(filePath: string): string | null {
  try {
    if (fs.existsSync(filePath)) {
      const buffer = fs.readFileSync(filePath);
      return computeSha256(buffer);
    }
  } catch {
    // inaccessible or missing
  }
  return null;
}

export class ProtectedManifestGuard {
  constructor(private readonly db: Database.Database) {}

  /**
   * Initializes or updates cryptographic hash baselines for protected manifests.
   * Proves change detection baseline only—does NOT grant execution trust (AUD-002).
   */
  initializeBaselineForFile(workspaceRoot: string, relativePath: string, runId?: string): void {
    const fullPath = path.resolve(workspaceRoot, relativePath);
    const hash = hashFileOnDisk(fullPath);
    const now = Date.now();

    this.db
      .prepare(
        `INSERT INTO protected_manifest_baselines (
          relative_path, baseline_sha256, observed_sha256, state, detected_by, last_run_id, updated_at
        ) VALUES (?, ?, ?, 'clean', 'user_save', ?, ?)
        ON CONFLICT(relative_path) DO UPDATE SET
          baseline_sha256 = excluded.baseline_sha256,
          observed_sha256 = excluded.observed_sha256,
          state = 'clean',
          detected_by = 'user_save',
          last_run_id = excluded.last_run_id,
          updated_at = excluded.updated_at`,
      )
      .run(relativePath, hash, hash, runId ?? null, now);
  }

  /**
   * Scans workspace root and registers all found protected manifest files.
   */
  scanAndInitializeBaselines(workspaceRoot: string, runId?: string): void {
    const walk = (dir: string): string[] => {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      const files: string[] = [];
      for (const entry of entries) {
        if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist') {
          continue;
        }
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          files.push(...walk(full));
        } else if (entry.isFile()) {
          const rel = path.relative(workspaceRoot, full).replace(/\\/g, '/');
          if (PathGuard.isProtectedManifestPath(rel)) {
            files.push(rel);
          }
        }
      }
      return files;
    };

    if (fs.existsSync(workspaceRoot)) {
      const protectedFiles = walk(workspaceRoot);
      for (const rel of protectedFiles) {
        this.initializeBaselineForFile(workspaceRoot, rel, runId);
      }
    }
  }

  /**
   * Performs synchronous pre-execution hash check.
   */
  checkPreExecution(workspaceRoot: string): { clean: boolean; driftedFiles: string[] } {
    return this.verifyBaselines(workspaceRoot, 'pre_exec_hash');
  }

  /**
   * Performs synchronous post-execution hash check immediately after command exits.
   */
  checkPostExecution(workspaceRoot: string): { clean: boolean; driftedFiles: string[] } {
    return this.verifyBaselines(workspaceRoot, 'post_exec_hash');
  }

  private verifyBaselines(
    workspaceRoot: string,
    detectedBy: 'pre_exec_hash' | 'post_exec_hash',
  ): { clean: boolean; driftedFiles: string[] } {
    const rows = this.db
      .prepare('SELECT * FROM protected_manifest_baselines')
      .all() as ProtectedBaselineRow[];

    const drifted: string[] = [];
    const now = Date.now();

    const updateStmt = this.db.prepare(
      `UPDATE protected_manifest_baselines
       SET observed_sha256 = ?, state = 'drift_detected', detected_by = ?, updated_at = ?
       WHERE relative_path = ?`,
    );

    for (const row of rows) {
      const fullPath = path.resolve(workspaceRoot, row.relative_path);
      const diskHash = hashFileOnDisk(fullPath);

      if (diskHash !== row.baseline_sha256) {
        updateStmt.run(diskHash, detectedBy, now, row.relative_path);
        drifted.push(row.relative_path);
      }
    }

    return {
      clean: drifted.length === 0,
      driftedFiles: drifted,
    };
  }

  /**
   * User explicitly accepts new baseline for drifted file.
   */
  acceptBaseline(relativePath: string): void {
    const row = this.db
      .prepare('SELECT * FROM protected_manifest_baselines WHERE relative_path = ?')
      .get(relativePath) as ProtectedBaselineRow | undefined;

    if (!row) {
      throw new Error(`Baseline not found for: ${relativePath}`);
    }

    const now = Date.now();
    this.db
      .prepare(
        `UPDATE protected_manifest_baselines
         SET baseline_sha256 = observed_sha256, state = 'clean', updated_at = ?
         WHERE relative_path = ?`,
      )
      .run(now, relativePath);
  }

  /**
   * User explicitly reverts drifted file to baseline.
   */
  revertBaseline(relativePath: string): void {
    const now = Date.now();
    this.db
      .prepare(
        `UPDATE protected_manifest_baselines
         SET observed_sha256 = baseline_sha256, state = 'clean', updated_at = ?
         WHERE relative_path = ?`,
      )
      .run(now, relativePath);
  }

  /**
   * Returns all baselines currently in drift or pending reconciliation.
   */
  getDriftedBaselines(): ProtectedBaselineRow[] {
    return this.db
      .prepare(
        `SELECT * FROM protected_manifest_baselines
         WHERE state IN ('drift_detected', 'pending_reconciliation')`,
      )
      .all() as ProtectedBaselineRow[];
  }
}
