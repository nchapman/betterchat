import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { AUTH_E2E_DATA_DIR } from './auth-e2e-constants';

rmSync(resolve(AUTH_E2E_DATA_DIR), { recursive: true, force: true });
