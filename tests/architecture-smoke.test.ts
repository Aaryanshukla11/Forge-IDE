import { describe, expect, it } from 'vitest';
import { PROTOCOL_VERSION } from '../packages/protocol/src/index.js';
import { TARGET_PROTOCOL_VERSION as PERSISTENCE_VER } from '../packages/core-persistence/src/index.js';
import { TARGET_PROTOCOL_VERSION as SECURITY_VER } from '../packages/core-security/src/index.js';
import { TARGET_PROTOCOL_VERSION as MODELS_VER } from '../packages/core-models/src/index.js';
import { TARGET_PROTOCOL_VERSION as WORKSPACE_VER } from '../packages/core-workspace/src/index.js';
import { TARGET_PROTOCOL_VERSION as TERMINAL_VER } from '../packages/core-terminal/src/index.js';
import { TARGET_PROTOCOL_VERSION as BROWSER_VER } from '../packages/core-browser/src/index.js';
import { TARGET_PROTOCOL_VERSION as TOOLS_VER } from '../packages/core-tools/src/index.js';
import { TARGET_PROTOCOL_VERSION as AGENT_VER } from '../packages/core-agent/src/index.js';
import { TARGET_PROTOCOL_VERSION as EXT_VER } from '../packages/extension-host/src/index.js';
import { TARGET_PROTOCOL_VERSION as DAEMON_VER } from '../apps/daemon/src/index.js';
import { TARGET_PROTOCOL_VERSION as DESKTOP_VER } from '../apps/desktop/src/index.js';
import { TARGET_PROTOCOL_VERSION as UI_VER } from '../apps/ui/src/index.js';

describe('Monorepo Phase 0 workspace scaffold', () => {
  it('aligns every workspace package and app with PROTOCOL_VERSION', () => {
    const versions = [
      PERSISTENCE_VER,
      SECURITY_VER,
      MODELS_VER,
      WORKSPACE_VER,
      TERMINAL_VER,
      BROWSER_VER,
      TOOLS_VER,
      AGENT_VER,
      EXT_VER,
      DAEMON_VER,
      DESKTOP_VER,
      UI_VER,
    ];
    for (const ver of versions) {
      expect(ver).toBe(PROTOCOL_VERSION);
    }
  });
});
